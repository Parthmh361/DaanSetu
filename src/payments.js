// DaanPay core: no gateway. Donors pay UPI straight to the NGO's VPA; each intent gets a
// unique paise tag + ref code so a bank credit (SMS alert or statement) maps to exactly one intent.
import { randomInt, randomBytes, createHash } from 'node:crypto';
import { db, tx, audit } from './db.js';

const OPEN = "status IN ('created','donor_reported')";
const MAX_RUPEES = 100000; // usual per-transaction UPI limit
const REF_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const SLOT_HOURS = 6; // a paise tag is not reused for this long after its intent was created
const EXPIRY_HOURS = { web: 2, whatsapp: 48 };
export const REF_RE = /DS[A-HJ-NP-Z2-9]{6}/;
export const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;

export class UserError extends Error {}

export const rupees = (p) => `${Math.floor(p / 100)}.${String(p % 100).padStart(2, '0')}`;

export function toPaise(s) {
  const t = String(s).replace(/[₹,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [r, p = ''] = t.split('.');
  return Number(r) * 100 + Number(p.padEnd(2, '0'));
}

const refCode = () => 'DS' + Array.from({ length: 6 }, () => REF_CHARS[randomInt(REF_CHARS.length)]).join('');
const clean = (v, max = 100) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

export const expireOld = () =>
  db.prepare(`UPDATE intent SET status='expired' WHERE ${OPEN} AND expires_at < datetime('now')`).run();

function upsertDonor({ phone, name, email, pan, jid }) {
  if (phone) {
    db.prepare(`INSERT INTO donor(phone, name, email, pan, jid) VALUES (?,?,?,?,?)
      ON CONFLICT(phone) DO UPDATE SET name = coalesce(excluded.name, name), email = coalesce(excluded.email, email),
        pan = coalesce(excluded.pan, pan), jid = coalesce(excluded.jid, jid)`).run(phone, name, email, pan, jid);
    return db.prepare('SELECT id FROM donor WHERE phone = ?').get(phone).id;
  }
  const byEmail = email && db.prepare('SELECT id FROM donor WHERE email = ? ORDER BY id LIMIT 1').get(email);
  if (byEmail) {
    db.prepare('UPDATE donor SET name = coalesce(?, name), pan = coalesce(?, pan) WHERE id = ?').run(name, pan, byEmail.id);
    return byEmail.id;
  }
  return Number(db.prepare('INSERT INTO donor(name, email, pan) VALUES (?,?,?)').run(name, email, pan).lastInsertRowid);
}

// Web donors must leave a name and an Indian mobile: the receipt is sent there on WhatsApp.
export function requireContact({ name, phone }) {
  if ((clean(name) ?? '').length < 2) throw new UserError('Please enter your name.');
  const m = String(phone ?? '').replace(/\D/g, '').replace(/^(?:91|0)(?=\d{10}$)/, '');
  if (!/^[6-9]\d{9}$/.test(m)) throw new UserError('Please enter a valid 10-digit mobile number.');
  return m;
}

export function createIntent({ amount, phone, name, email, pan, jid, purpose, channel = 'web' }) {
  if (!Number.isInteger(amount) || amount < 1 || amount > MAX_RUPEES)
    throw new UserError(`Please choose a whole amount between ₹1 and ₹${MAX_RUPEES}.`);
  phone = clean(phone, 20)?.replace(/[^\d]/g, '') || null;
  if (phone && !/^\d{10,13}$/.test(phone)) throw new UserError('Please enter a valid mobile number.');
  if (phone?.length === 10) phone = '91' + phone;
  email = clean(email, 254)?.toLowerCase() ?? null;
  if (email && !EMAIL_RE.test(email)) throw new UserError('Please enter a valid email address.');
  pan = clean(pan, 10)?.toUpperCase() ?? null;
  if (pan && !PAN_RE.test(pan)) throw new UserError('PAN should look like ABCDE1234F.');
  return tx(() => {
    expireOld();
    const donorId = upsertDonor({ phone, name: clean(name), email, pan, jid: jid ?? null });
    const base = amount * 100;
    // Tags stay taken while open and for SLOT_HOURS after creation, so a late or repeated alert
    // for an earlier intent can never match a newer intent that reused the same amount.
    const used = new Set(db.prepare(`SELECT payable_paise - ? AS p FROM intent
      WHERE (${OPEN} OR created_at > datetime('now', ?)) AND payable_paise BETWEEN ? AND ?`)
      .all(base, `-${SLOT_HOURS} hours`, base + 1, base + 99).map((r) => r.p));
    // shortcut: 99 donors per rupee amount per 6h; add per-window slots (spec §15) if a campaign ever needs more
    const free = [];
    for (let p = 1; p <= 99; p++) if (!used.has(p)) free.push(p);
    if (!free.length) throw new UserError(`So many people are giving ₹${amount} right now! Please choose ₹${amount + 1} instead.`);
    const ref = refCode(), token = randomBytes(16).toString('base64url');
    db.prepare(`INSERT INTO intent(token, ref_code, donor_id, donor_name, donor_pan, channel, purpose, amount_paise, payable_paise, expires_at)
      VALUES (?,?,?,?,?,?,?,?,?, datetime('now', ?))`)
      .run(token, ref, donorId, clean(name), pan, channel, clean(purpose, 80), base, base + free[randomInt(free.length)], `+${EXPIRY_HOURS[channel]} hours`);
    return db.prepare('SELECT * FROM intent WHERE token = ?').get(token);
  });
}

export function intentByToken(token) {
  if (!TOKEN_RE.test(String(token))) return null;
  expireOld();
  return db.prepare(`SELECT i.*, i.donor_name AS name, i.donor_pan AS pan, d.phone FROM intent i
    JOIN donor d ON d.id = i.donor_id WHERE i.token = ?`).get(token) ?? null;
}

export function upiLink(i) {
  const e = encodeURIComponent;
  // pa is left unencoded: several UPI apps reject %40 in the VPA (validated at startup).
  return `upi://pay?pa=${process.env.UPI_VPA}&pn=${e(process.env.ORG_NAME || 'UPAY')}&am=${rupees(i.payable_paise)}` +
    `&cu=INR&tr=${i.ref_code}&tn=${e('Donation ' + i.ref_code)}`;
}

// The donor-reported UTR is only a hint for matching; it never marks anything paid.
export function reportUtr(phone, utr) {
  const i = db.prepare(`SELECT i.* FROM intent i JOIN donor d ON d.id = i.donor_id
    WHERE d.phone = ? AND i.${OPEN} ORDER BY i.id DESC LIMIT 1`).get(phone);
  if (i) db.prepare(`UPDATE intent SET reported_utr = ?, status = 'donor_reported' WHERE id = ?`).run(utr, i.id);
  return i ?? null;
}

function nextReceiptNo() {
  const d = new Date(Date.now() + 330 * 60000); // IST, whatever the server's timezone
  const y = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; // Indian FY starts 1 April
  const fy = `${String(y % 100).padStart(2, '0')}-${String((y + 1) % 100).padStart(2, '0')}`;
  const { last } = db.prepare(`INSERT INTO receipt_seq(fy, last) VALUES (?, 1)
    ON CONFLICT(fy) DO UPDATE SET last = last + 1 RETURNING last`).get(fy);
  return `${process.env.RECEIPT_PREFIX || 'UPAY'}/${fy}/${String(last).padStart(6, '0')}`;
}

const intentView = (id) => db.prepare(`SELECT i.*, i.donor_name AS name, d.phone, d.jid FROM intent i
  JOIN donor d ON d.id = i.donor_id WHERE i.id = ?`).get(id);

function settle(id, utr, by) {
  const i = db.prepare('SELECT status FROM intent WHERE id = ?').get(id);
  if (!i || i.status === 'paid' || i.status === 'rejected') return null;
  db.prepare(`UPDATE intent SET status = 'paid', utr = coalesce(?, reported_utr), receipt_no = ?, verified_by = ?,
    paid_at = datetime('now') WHERE id = ?`).run(utr ?? null, nextReceiptNo(), by, id);
  audit(by, 'intent.paid', `intent:${id}`, { utr });
  return intentView(id);
}

export const markPaid = (id, { utr, by }) => tx(() => settle(id, utr, by));

export function reject(id, by) {
  const r = db.prepare(`UPDATE intent SET status = 'rejected' WHERE id = ? AND status != 'paid'`).run(id);
  if (r.changes) audit(by, 'intent.rejected', `intent:${id}`);
  return r.changes > 0;
}

function findIntent({ amount_paise, narration = '', utr }) {
  const q = (where, ...args) => db.prepare(`SELECT * FROM intent WHERE payable_paise = ? AND status != 'rejected'
    AND ${where} ORDER BY id DESC LIMIT 1`).get(amount_paise, ...args);
  const ref = narration.toUpperCase().match(REF_RE)?.[0];
  return (ref && q('ref_code = ?', ref))
    || (utr && q('(utr = ? OR reported_utr = ?)', utr, utr))
    || q(OPEN) // unique paise amount among open intents
    || q(`status = 'paid' AND created_at > datetime('now','-${SLOT_HOURS} hours')`) // repeated alert for a paid intent
    || null;
}

// Idempotent: the same credit imported twice is ignored. A credit for an already-paid intent just confirms it.
export function recordCredit(c, by) {
  return tx(() => {
    const hash = createHash('sha256').update([c.source, c.txn_date, c.amount_paise, c.narration, c.utr].join('|')).digest('hex');
    const ins = db.prepare(`INSERT INTO bank_txn(raw_hash, source, txn_date, amount_paise, narration, utr)
      VALUES (?,?,?,?,?,?) ON CONFLICT(raw_hash) DO NOTHING`)
      .run(hash, c.source, c.txn_date ?? null, c.amount_paise, c.narration ?? null, c.utr ?? null);
    if (!ins.changes) return { duplicate: true };
    const i = findIntent(c);
    if (!i) return { matched: false };
    db.prepare('UPDATE bank_txn SET intent_id = ? WHERE id = ?').run(i.id, ins.lastInsertRowid);
    return { matched: true, intentId: i.id, paid: settle(i.id, c.utr, by) };
  });
}

export function parseCsv(text) {
  const rows = [];
  let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch !== '"') f += ch;
      else if (text[i + 1] === '"') { f += '"'; i++; }
      else q = false;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(f); f = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(f); rows.push(row); row = []; f = '';
    } else f += ch;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

// shortcut: generic column sniffing (Date / Narration / Credit|Deposit / UTR|Ref); add per-bank adapters once UPAY's bank is known
export function statementCredits(text) {
  const rows = parseCsv(text);
  const NAR = /narration|description|particulars|remarks/i;
  const h = rows.findIndex((r) => r.some((c) => NAR.test(c)) && r.some((c) => /credit|deposit|amount/i.test(c)));
  if (h < 0) throw new UserError('Header row not found: the CSV needs a Narration/Description column and a Credit/Deposit column.');
  const head = rows[h].map((c) => c.trim());
  const col = (re) => head.findIndex((c) => re.test(c));
  const iDate = col(/date/i), iNar = col(NAR), iUtr = col(/utr|ref/i);
  const iAmt = col(/credit|deposit/i) >= 0 ? col(/credit|deposit/i) : col(/amount/i);
  return rows.slice(h + 1).flatMap((r) => {
    const amount_paise = toPaise(r[iAmt] ?? '');
    if (!amount_paise) return []; // debit rows have an empty credit cell
    const narration = (r[iNar] ?? '').trim();
    const utr = (iUtr >= 0 && r[iUtr]?.trim()) || narration.match(/\b\d{12}\b/)?.[0] || null;
    return [{ source: 'statement', txn_date: iDate >= 0 ? r[iDate]?.trim() : null, amount_paise, narration, utr }];
  });
}

export function donorHistory(phone) {
  return db.prepare(`SELECT i.* FROM intent i JOIN donor d ON d.id = i.donor_id
    WHERE d.phone = ? ORDER BY i.id DESC LIMIT 5`).all(phone);
}

export function dashboard() {
  expireOld();
  const kpis = db.prepare(`SELECT
      coalesce(sum(CASE WHEN status = 'paid' THEN payable_paise END), 0) AS received_paise,
      coalesce(sum(CASE WHEN status = 'paid' AND date(paid_at, '+330 minutes') = date('now', '+330 minutes') THEN payable_paise END), 0) AS today_paise,
      count(CASE WHEN status = 'paid' THEN 1 END) AS paid,
      count(CASE WHEN ${OPEN} THEN 1 END) AS pending,
      count(DISTINCT CASE WHEN status = 'paid' THEN donor_id END) AS donors
    FROM intent`).get();
  kpis.unmatched = db.prepare('SELECT count(*) AS n FROM bank_txn WHERE intent_id IS NULL').get().n;
  return {
    kpis,
    intents: db.prepare(`SELECT i.id, i.ref_code, i.channel, i.amount_paise, i.payable_paise, i.status, i.reported_utr, i.utr,
      i.receipt_no, i.verified_by, i.created_at, i.paid_at, i.donor_name AS name, d.phone, d.email
      FROM intent i JOIN donor d ON d.id = i.donor_id ORDER BY i.id DESC LIMIT 300`).all(),
    unmatched: db.prepare('SELECT * FROM bank_txn WHERE intent_id IS NULL ORDER BY id DESC LIMIT 100').all(),
    unparsed: db.prepare('SELECT * FROM sms_unparsed ORDER BY id DESC LIMIT 50').all(),
  };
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
