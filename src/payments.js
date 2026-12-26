// Every donation starts as an intent ("please pay") and counts only after a verified payment signal.
// Two rails: Razorpay links (exact amount), or UPI straight to the NGO's VPA, where a unique paise tag
// + ref code lets a bank credit (SMS alert or statement) map to exactly one intent.
import { randomInt, randomBytes } from 'node:crypto';
import { db, tx, all, get, run, audit, MINE } from './db.js';
import { canStorePan, sealPan, openPan } from './secure.js';

const OPEN = "status IN ('created','donor_reported')";
const MAX_RUPEES = 100000; // usual per-transaction UPI limit
const REF_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const SLOT_HOURS = 6; // a paise tag is not reused for this long after its intent was created
const EXPIRY_HOURS = { web: 2, whatsapp: 48, razorpay: 24 };
export const REF_RE = /DS[A-HJ-NP-Z2-9]{6}/;
export const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;

export class UserError extends Error {}

export const rupees = (p) => `${Math.floor(p / 100)}.${String(p % 100).padStart(2, '0')}`;
export const inr = (p) => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: p % 100 ? 2 : 0 });

export function toPaise(s) {
  const t = String(s).replace(/[₹,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [r, p = ''] = t.split('.');
  return Number(r) * 100 + Number(p.padEnd(2, '0'));
}

const refCode = () => 'DS' + Array.from({ length: 6 }, () => REF_CHARS[randomInt(REF_CHARS.length)]).join('');
export const clean = (v, max = 100) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
// Indian mobiles become 91XXXXXXXXXX; other countries keep their own code; anything else is not a phone number.
export function normalPhone(v) {
  const d = String(v ?? '').replace(/\D/g, '').replace(/^(?:0091|91|0)(?=[6-9]\d{9}$)/, '');
  return /^[6-9]\d{9}$/.test(d) ? '91' + d : /^[1-9]\d{10,14}$/.test(d) ? d : null;
}
export const normalEmail = (v) => { const e = clean(v, 254)?.toLowerCase(); return e && EMAIL_RE.test(e) ? e : null; };
export function sealedPan(v) {
  const pan = clean(v, 10)?.toUpperCase();
  if (!pan) return null;
  if (!PAN_RE.test(pan)) throw new UserError('PAN should look like ABCDE1234F.');
  if (!canStorePan()) throw new UserError('PAN cannot be saved yet. Please leave it empty; our team will help you.');
  return sealPan(pan);
}


export const expireOld = () =>
  db.prepare(`UPDATE intent SET status='expired' WHERE ${OPEN} AND expires_at < datetime('now')`).run();

export function findDonor({ phone, email, waUserId }) {
  const by = (col, v) => v && get(`SELECT coalesce(merged_into, id) AS id FROM donor WHERE ${col} = ? ORDER BY merged_into IS NOT NULL, id LIMIT 1`, v)?.id;
  return by('phone', phone) || by('wa_user_id', waUserId) || by('email', email) || null;
}

// An existing record is only ever completed, never overwritten: families share phones, and anyone can type a number on the web page.
export function upsertDonor({ phone = null, name = null, email = null, panEnc = null, jid = null, waUserId = null, trusted = false }) {
  const id = findDonor({ phone, email, waUserId });
  if (!id) {
    return Number(run('INSERT INTO donor(phone, name, email, pan_enc, jid, wa_user_id) VALUES (?,?,?,?,?,?)', phone, name, email, panEnc, jid, waUserId).lastInsertRowid);
  }
  run('UPDATE donor SET name = coalesce(name, ?), jid = coalesce(?, jid), wa_user_id = coalesce(?, wa_user_id) WHERE id = ?', name, jid, waUserId, id);
  if (trusted) run('UPDATE donor SET phone = coalesce(phone, ?), email = coalesce(email, ?), pan_enc = coalesce(pan_enc, ?) WHERE id = ?', phone, email, panEnc, id);
  return id;
}

// Web donors must leave a name and an Indian mobile: the receipt is sent there on WhatsApp.
export function requireContact({ name, phone }) {
  if ((clean(name) ?? '').length < 2) throw new UserError('Please enter your name.');
  const m = normalPhone(phone);
  if (!/^91[6-9]\d{9}$/.test(m ?? '')) throw new UserError('Please enter a valid 10-digit mobile number.');
  return m;
}

export function createIntent({ amount, phone, name, email, pan, jid, waUserId, purpose, centreId, campaignId, dedication, wants, channel = 'web', rail = 'upi' }) {
  if (!Number.isInteger(amount) || amount < 1 || amount > MAX_RUPEES)
    throw new UserError(`Please choose a whole amount between ₹1 and ₹${MAX_RUPEES}.`);
  const tel = normalPhone(phone), mail = normalEmail(email), panEnc = sealedPan(pan);
  if (clean(phone) && !tel) throw new UserError('Please enter a valid mobile number.');
  if (clean(email, 254) && !mail) throw new UserError('Please enter a valid email address.');
  return tx(() => {
    expireOld();
    const donorId = upsertDonor({ phone: tel, name: clean(name), email: mail, panEnc, jid, waUserId, trusted: channel === 'whatsapp' });
    const base = amount * 100;
    let tag = 0;
    if (rail === 'upi') {
      // Tags stay taken while open and for SLOT_HOURS after creation, so a late or repeated alert
      // for an earlier intent can never match a newer intent that reused the same amount.
      const used = new Set(all(`SELECT payable_paise - ? AS p FROM intent
        WHERE rail = 'upi' AND (${OPEN} OR created_at > datetime('now', ?)) AND payable_paise BETWEEN ? AND ?`,
        base, `-${SLOT_HOURS} hours`, base + 1, base + 99).map((r) => r.p));
      // shortcut: 99 donors per rupee amount per 6h; add per-window slots (spec §15) if a campaign ever needs more
      const free = [];
      for (let p = 1; p <= 99; p++) if (!used.has(p)) free.push(p);
      if (!free.length) throw new UserError(`So many people are giving ₹${amount} right now! Please choose ₹${amount + 1} instead.`);
      tag = free[randomInt(free.length)];
    }
    const token = randomBytes(16).toString('base64url');
    run(`INSERT INTO intent(token, ref_code, donor_id, donor_name, donor_pan, channel, rail, purpose, centre_id, campaign_id, dedication, wants, amount_paise, payable_paise, expires_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, datetime('now', ?))`,
      token, refCode(), donorId, clean(name), panEnc, channel, rail, clean(purpose, 80), centreId ?? null, campaignId ?? null, clean(dedication, 120), wants ?? null,
      base, base + tag, `+${EXPIRY_HOURS[rail === 'razorpay' ? rail : channel]} hours`);
    return get('SELECT * FROM intent WHERE token = ?', token);
  });
}

export function intentByToken(token) {
  if (!TOKEN_RE.test(String(token))) return null;
  expireOld();
  const i = get(`SELECT i.*, i.donor_name AS name, d.phone, g.id AS donation_id, g.status AS donation_status, g.amount_paise AS donation_paise, g.refunded_paise, g.method
    FROM intent i JOIN donor d ON d.id = i.donor_id LEFT JOIN donation g ON g.id = (SELECT max(id) FROM donation WHERE intent_id = i.id) WHERE i.token = ?`, token);
  return i ? { ...i, pan: openPan(i.donor_pan) } : null;
}

export function upiLink(i) {
  const e = encodeURIComponent;
  // pa is left unencoded: several UPI apps reject %40 in the VPA (validated at startup).
  return `upi://pay?pa=${process.env.UPI_VPA}&pn=${e(process.env.ORG_NAME || 'UPAY')}&am=${rupees(i.payable_paise)}` +
    `&cu=INR&tr=${i.ref_code}&tn=${e('Donation ' + i.ref_code)}`;
}

// The donor-reported UTR is only a hint for matching; it never marks anything paid.
export function reportUtr(donorId, utr) {
  const i = openIntent(donorId, 'upi');
  if (i) run(`UPDATE intent SET reported_utr = ?, status = 'donor_reported' WHERE id = ?`, utr, i.id);
  return i ?? null;
}
export const openIntent = (donorId, rail) => get(`SELECT * FROM intent WHERE donor_id ${MINE} AND ${OPEN} AND (? IS NULL OR rail = ?) ORDER BY id DESC LIMIT 1`, donorId, donorId, rail ?? null, rail ?? null);

export function nextReceiptNo() {
  const d = new Date(Date.now() + 330 * 60000); // IST, whatever the server's timezone
  const y = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; // Indian FY starts 1 April
  const fy = `${String(y % 100).padStart(2, '0')}-${String((y + 1) % 100).padStart(2, '0')}`;
  const { last } = db.prepare(`INSERT INTO receipt_seq(fy, last) VALUES (?, 1)
    ON CONFLICT(fy) DO UPDATE SET last = last + 1 RETURNING last`).get(fy);
  return `${process.env.RECEIPT_PREFIX || 'UPAY'}/${fy}/${String(last).padStart(6, '0')}`;
}

// Runs inside the caller's transaction. Returns the new donation's id, or null when this intent is already paid.
export function settle(id, { ref = null, by, method = 'upi', payer = null }) {
  const i = get('SELECT * FROM intent WHERE id = ?', id);
  if (!i || i.status === 'paid') return null;
  const gatewayId = ref ?? i.reported_utr;
  const known = gatewayId && get('SELECT id, amount_paise, intent_id, receipt_no FROM donation WHERE gateway_id = ?', gatewayId);
  if (known && (known.intent_id || known.amount_paise !== i.payable_paise))
    throw new UserError(`Payment reference ${gatewayId} is already used by another donation (${known.receipt_no ?? 'no receipt'}).`);
  const receipt = known?.receipt_no ?? nextReceiptNo();
  run(`UPDATE intent SET status = 'paid', utr = ?, receipt_no = ?, verified_by = ?, paid_at = datetime('now') WHERE id = ?`, gatewayId, receipt, by, id);
  // The same payment may already be here from an imported file; then the request is only linked to it.
  if (known) run('UPDATE donation SET intent_id = ?, receipt_no = ? WHERE id = ?', id, receipt, known.id);
  const donationId = known?.id ?? Number(run(`INSERT INTO donation(donor_id, amount_paise, method, channel, cause, centre_id, campaign_id, dedication, status,
      gateway_id, received_at, payer_name, receipt_no, intent_id, confirmed_by) VALUES (?,?,?,?,?,?,?,?, 'received', ?, datetime('now'), ?,?,?,?)`,
    i.donor_id, i.payable_paise, method, i.channel, i.purpose, i.centre_id, i.campaign_id, i.dedication, gatewayId, payer, receipt, id, by).lastInsertRowid);
  audit(by, 'intent.paid', `intent:${id}`, { ref: gatewayId });
  return donationId;
}

export const markPaid = (id, { ref, by }) => tx(() => (get('SELECT status FROM intent WHERE id = ?', id)?.status === 'rejected' ? null : settle(id, { ref, by })));

export function reject(id, by) {
  const r = db.prepare(`UPDATE intent SET status = 'rejected' WHERE id = ? AND status != 'paid'`).run(id);
  if (r.changes) audit(by, 'intent.rejected', `intent:${id}`);
  return r.changes > 0;
}

// Razorpay reports the total refunded so far, so repeating the same event changes nothing.
export function recordRefund(gatewayId, refundedPaise, by) {
  const g = get('SELECT id, amount_paise, refunded_paise FROM donation WHERE gateway_id = ?', gatewayId);
  if (!g || !(refundedPaise > g.refunded_paise)) return null;
  const total = Math.min(refundedPaise, g.amount_paise);
  run(`UPDATE donation SET refunded_paise = ?, status = CASE WHEN status = 'received' AND ? = amount_paise THEN 'refunded' ELSE status END WHERE id = ?`, total, total, g.id);
  audit(by, 'donation.refund', `donation:${g.id}`, { refunded: total });
  return g.id;
}

// Only the UPI rail is matched by amount: its paise tag is unique. Razorpay payments are matched by link or payment ID.
export function findIntent({ amount_paise, narration = '', utr }) {
  const q = (where, ...args) => get(`SELECT * FROM intent WHERE rail = 'upi' AND payable_paise = ? AND status != 'rejected'
    AND ${where} ORDER BY id DESC LIMIT 1`, amount_paise, ...args);
  const ref = (narration ?? '').toUpperCase().match(REF_RE)?.[0];
  return (ref && q('ref_code = ?', ref))
    || (utr && q('(utr = ? OR reported_utr = ?)', utr, utr))
    || q(OPEN) // unique paise amount among open intents
    || q(`status = 'paid' AND created_at > datetime('now','-${SLOT_HOURS} hours')`) // repeated alert for a paid intent
    || null;
}

export const donorHistory = (donorId) => all(`SELECT g.*, i.token FROM donation g LEFT JOIN intent i ON i.id = g.intent_id
  WHERE g.donor_id ${MINE} AND g.status IN ('received','refunded') ORDER BY g.received_at DESC, g.id DESC LIMIT 5`, donorId, donorId);

export function requests() {
  expireOld();
  return all(`SELECT i.id, i.ref_code, i.channel, i.rail, i.purpose, i.payable_paise, i.status, i.reported_utr, i.created_at, i.expires_at, i.failed_at,
    i.donor_name AS name, i.donor_id, d.phone FROM intent i JOIN donor d ON d.id = i.donor_id
    WHERE i.status != 'paid' AND i.created_at > datetime('now', '-30 days') ORDER BY i.id DESC LIMIT 300`);
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const two = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]} ${ONES[n % 10]}`.trim());
const three = (n) => [n >= 100 && `${ONES[Math.floor(n / 100)]} Hundred`, two(n % 100)].filter(Boolean).join(' ');

// Indian numbering (lakh/crore) for receipts: 150037 -> "Rupees One Thousand Five Hundred and Thirty Seven Paise Only"
export function inWords(paise) {
  let r = Math.floor(paise / 100);
  const parts = [];
  for (const [unit, size] of [['Crore', 1e7], ['Lakh', 1e5], ['Thousand', 1e3]]) {
    if (r >= size) { parts.push(`${two(Math.floor(r / size))} ${unit}`); r %= size; }
  }
  if (r) parts.push(three(r));
  const p = paise % 100;
  return `Rupees ${parts.join(' ') || 'Zero'}${p ? ` and ${two(p)} Paise` : ''} Only`;
}
