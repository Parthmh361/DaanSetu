// Razorpay payment links: create one, trust only signed webhooks, and ask Razorpay directly when a webhook is late.
import { all, get, run, tx, addTask, setting, saveSetting } from './db.js';
import { hmac, safeEq } from './secure.js';
import { createIntent, settle, recordRefund, inr, UserError } from './payments.js';
import { recordPayment } from './imports.js';

const env = process.env;
export const razorpayOn = () => !!(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);
export const razorpayTest = () => !/^rzp_live_/.test(env.RAZORPAY_KEY_ID ?? '');

async function api(path, body) {
  const r = await fetch('https://api.razorpay.com/v1' + path, {
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal: AbortSignal.timeout(10000),
    headers: { authorization: 'Basic ' + Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64'), ...(body && { 'content-type': 'application/json' }) },
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Razorpay ${r.status}: ${data.error?.description ?? 'no details'}`);
  return data;
}

// A Razorpay link when its keys are set; UPI straight to the NGO otherwise, or while Razorpay is down.
export async function requestPayment(details) {
  if (!razorpayOn()) return createIntent({ ...details, rail: 'upi' });
  const i = createIntent({ ...details, rail: 'razorpay' }), donor = get('SELECT phone FROM donor WHERE id = ?', i.donor_id);
  try {
    const link = await api('/payment_links', {
      amount: i.payable_paise, currency: 'INR', reference_id: i.ref_code, expire_by: Math.floor(Date.now() / 1000) + 24 * 3600,
      description: `Donation to ${env.ORG_NAME || 'UPAY'}${i.purpose ? ` for ${i.purpose}` : ''}`,
      customer: { ...(i.donor_name && { name: i.donor_name }), ...(donor.phone && { contact: '+' + donor.phone }) },
      notify: { sms: false, email: false }, reminder_enable: false, // we confirm and remind on WhatsApp ourselves
      ...(env.PUBLIC_URL?.startsWith('https://') && { callback_url: `${env.PUBLIC_URL}/p/${i.token}`, callback_method: 'get' }),
    });
    run('UPDATE intent SET link_id = ?, link_url = ? WHERE id = ?', link.id, link.short_url, i.id);
    return { ...i, link_id: link.id, link_url: link.short_url };
  } catch (e) {
    console.error('Payment link failed:', e.message);
    run("UPDATE intent SET status = 'expired' WHERE id = ?", i.id);
    if (env.UPI_VPA) return createIntent({ ...details, rail: 'upi' });
    throw new UserError('The payment page is not available right now. Please try again in a few minutes.');
  }
}

const METHOD = { upi: 'upi', card: 'card', emi: 'card', netbanking: 'netbanking', wallet: 'wallet' };
function linkPaid(linkId, p) {
  const i = get('SELECT * FROM intent WHERE link_id = ?', linkId);
  if (!i || p.status !== 'captured') return null;
  if (p.currency !== 'INR' || p.amount !== i.payable_paise) {
    addTask('Check payment', i.donor_id, `Razorpay payment ${p.id} is ${p.currency} ${p.amount / 100}, but the request was ${inr(i.payable_paise)}`);
    return null;
  }
  // Someone else's UPI ID or card may have paid; the donation stays with the donor who asked for the link.
  return tx(() => settle(i.id, { ref: p.id, by: 'razorpay', method: METHOD[p.method] ?? 'other', payer: p.vpa ?? p.card?.name ?? null }));
}

export const verifyWebhook = (raw, sig) => !!env.RAZORPAY_WEBHOOK_SECRET && safeEq(hmac(env.RAZORPAY_WEBHOOK_SECRET, raw), sig ?? '');

const linkOf = (p) => `plink_${String(p.description ?? '').match(/^#(\w+)$/)?.[1]}`; // Razorpay writes the link's own number there
// Returns what is new, so the caller can tell the donor. A repeated event returns {}.
export function applyEvent({ event, payload }) {
  const p = payload?.payment?.entity, link = payload?.payment_link?.entity;
  if (event === 'payment_link.paid' && link && p) {
    const paid = linkPaid(link.id, p);
    return paid ? { paid } : {};
  }
  if (event === 'payment.captured' && p && !get('SELECT 1 FROM intent WHERE link_id = ?', linkOf(p))) { // paid on the NGO's own page; for our links the event above comes too
    const [paid] = recordPayment(p, 'razorpay');
    return paid ? { paid } : {};
  }
  if (event === 'payment.failed' && p) {
    const i = get("SELECT * FROM intent WHERE link_id = ? AND failed_at IS NULL AND status = 'created'", linkOf(p));
    if (!i) return {};
    run("UPDATE intent SET failed_at = datetime('now') WHERE id = ?", i.id);
    return { failed: i };
  }
  if (event === 'refund.processed' && p) {
    const refunded = tx(() => recordRefund(p.id, p.amount_refunded ?? 0, 'razorpay'));
    return refunded ? { refunded } : {};
  }
  return {};
}

// Asks Razorpay about one link. Returns the new donation, if the money has arrived and we did not know.
export async function checkPayment(i) {
  const link = await api('/payment_links/' + encodeURIComponent(i.link_id)), done = link.payments?.find((p) => p.status === 'captured');
  return done ? linkPaid(i.link_id, await api('/payments/' + encodeURIComponent(done.payment_id))) : null;
}

// Late or lost webhooks: look at new links often, and at all links of the last two days now and then.
export async function recheck(minutes) {
  if (!razorpayOn()) return [];
  const found = [];
  for (const i of all(`SELECT * FROM intent WHERE link_id IS NOT NULL AND status IN ('created','expired') AND created_at > datetime('now', ?) ORDER BY id DESC LIMIT 200`, `-${minutes} minutes`)) {
    try { const id = await checkPayment(i); if (id) found.push(id); } catch (e) { console.error('Payment check failed:', e.message); break; }
  }
  return found;
}

// Every night: all payments since the last look, straight from Razorpay, so a lost webhook loses no donation and nobody exports a file. The first time it reads the last five years.
// A payment has one ID, whichever way it comes, so nothing is counted twice; donors of older payments get no receipt again.
export const razorpay = { api }; // tests put a stand-in here
export async function readPayments(now = Date.now()) {
  if (!razorpayOn()) return { paid: [], refunded: [] };
  const to = Math.floor(now / 1000), last = setting('razorpayRead'), from = last ? last - 7 * 86400 : to - 5 * 365 * 86400, paid = [], refunded = [];
  for (let skip = 0; ; skip += 100) { // refunds found on the very first reading are old news and nobody is told
    const { items } = await razorpay.api(`/payments?from=${from}&to=${to}&count=100&skip=${skip}`);
    for (const p of items) {
      if (p.status !== 'captured' && p.status !== 'refunded') continue;
      const link = linkOf(p), ours = get('SELECT 1 FROM intent WHERE link_id = ?', link), known = get('SELECT 1 FROM donation WHERE gateway_id = ?', p.id);
      if (!known) paid.push(...(ours ? [linkPaid(link, p)].filter(Boolean) : recordPayment(p, 'razorpay')));
      if (p.amount_refunded > 0) { const g = tx(() => recordRefund(p.id, p.amount_refunded, 'razorpay')); if (g && last) refunded.push(g); }
    }
    if (items.length < 100) break;
  }
  saveSetting('razorpayRead', to); // only after the last page: if it breaks off, the next night begins at the same place
  return { paid, refunded };
}
