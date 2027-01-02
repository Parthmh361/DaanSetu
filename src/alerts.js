// Automatic payment confirmation from the bank's own credit SMS (works for any Indian bank:
// RBI requires an SMS alert for every electronic credit). An Android phone holding the bank-registered
// SIM runs the open-source "SMS Gateway for Android" app, which forwards each SMS as a signed webhook.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { toPaise } from './payments.js';

export const alerts = { sms: { status: 'off', lastAt: null, lastPing: null } };

// Background jobs that fail. One bad answer is normal; after 15 minutes without success the admin hears about it once, and it stays on the page Today until it works again.
export const broken = new Map();
export async function watched(name, job, tell, now = Date.now()) {
  try { await job(); broken.delete(name); } catch (e) {
    console.error(`${name} failed:`, e.message);
    const b = broken.get(name) ?? { since: now, told: false };
    broken.set(name, b);
    if (b.told || now - b.since < 15 * 60e3) return;
    b.told = true;
    await tell(`The job “${name}” has been failing for a while: ${e.message}`);
  }
}

const CREDIT = /\b(credited|received|deposited|credit of)\b/i;
const REJECT = /\b(debited|withdrawn|spent|will be credited|otp|one time password|requested)\b/i;
const AMOUNT = /(?:rs[.:]?|inr|₹)\s*([\d,]+(?:\.\d{1,2})?)/gi;
const BALANCE = /(bal|balance|avl|avbl|limit)[\s.:a-z]*$/i;
export const looksLikeOtp = (t) => /\b(otp|one time password|verification code|passcode)\b/i.test(t);

function accountPattern(last4) {
  const l4 = last4.replace(/\D/g, '');
  // "A/c XXXXXX5450", "A/cX5450", "A/c no. XX5450", "Acct XX450" (some banks show 3 digits), "a/c ending 5450", "A/c ...5450"
  return new RegExp(`(?:a/?c|acct|account)(?:\\s*no\\.?)?[\\s:.]*(?:ending\\s*(?:with\\s*)?)?[x*.]*\\d*(?:${l4}|(?<=[x*.])${l4.slice(-3)})\\b`, 'i');
}

export function parseBankAlert(text) {
  const t = String(text).replace(/\s+/g, ' ').trim();
  const k = t.search(CREDIT);
  if (k < 0 || REJECT.test(t)) return null;
  // Guards against alerts for someone else's account (e.g. a forwarded genuine alert).
  const last = process.env.BANK_ACCOUNT_LAST4;
  if (last && !accountPattern(last).test(t)) return null;
  let best = null;
  for (const m of t.matchAll(AMOUNT)) {
    if (BALANCE.test(t.slice(Math.max(0, m.index - 20), m.index))) continue; // skip "Avl Bal Rs ..."
    const dist = Math.abs(m.index - k);
    if (!best || dist < best.dist) best = { dist, v: m[1] };
  }
  // Some banks omit the currency: "credited by 500.00"
  const v = best?.v ?? t.match(/credited\s*(?:by|with|for)?\s*([\d,]+\.\d{1,2})\b/i)?.[1];
  const amount_paise = toPaise(v ?? '');
  if (!amount_paise) return null;
  return { amount_paise, utr: t.match(/(?<!\d)\d{12}(?!\d)/)?.[0] ?? null, narration: t.slice(0, 500) };
}

// Looks like a credit SMS but could not be parsed: worth showing to the admin (format change).
export const looksLikeCredit = (t) => CREDIT.test(t) && !REJECT.test(t) && !looksLikeOtp(t);

// SMS Gateway signs HMAC-SHA256(key, rawBody + X-Timestamp) as hex.
export function verifySmsSignature(raw, sig, ts, key, now = Date.now()) {
  if (!key || !sig || !/^\d+$/.test(ts || '') || Math.abs(now / 1000 - Number(ts)) > 300) return false;
  const want = createHmac('sha256', key).update(raw + ts).digest();
  const got = Buffer.from(String(sig).trim().toLowerCase(), 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

// Banks use alphanumeric DLT sender IDs (e.g. JD-CENTBK-S); plain phone numbers are never trusted.
export const isBankSender = (sender) => {
  const ids = (process.env.BANK_SMS_SENDERS || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  return !!sender && /[a-z]/i.test(sender) && ids.some((s) => sender.toUpperCase().includes(s));
};

// Registers the phone's webhooks. Must run from a machine that can reach the phone (same Wi-Fi):
// at startup on the laptop demo, or once via `npm run register-phone` for a VPS.
export async function registerSmsWebhook() {
  const { SMS_GATEWAY_URL: url, SMS_GATEWAY_USER: u, SMS_GATEWAY_PASS: p, PUBLIC_URL } = process.env;
  if (!url) return false;
  if (!PUBLIC_URL?.startsWith('https://')) throw new Error('PUBLIC_URL must be https:// (the phone only posts to HTTPS)');
  for (const [id, event] of [['daansetu-sms', 'sms:received'], ['daansetu-ping', 'system:ping']]) {
    const r = await fetch(`${url.replace(/\/$/, '')}/webhooks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64') },
      body: JSON.stringify({ id, url: `${PUBLIC_URL}/api/sms-webhook`, event }),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error(`SMS phone rejected webhook ${event}: HTTP ${r.status}`);
  }
  alerts.sms.status = 'listening';
  console.log(`SMS phone: webhooks registered → ${PUBLIC_URL}/api/sms-webhook`);
  return true;
}

// Phone is "online" if it pinged or forwarded an SMS recently.
export function phoneSilentMinutes(now = Date.now()) {
  const last = Math.max(...[alerts.sms.lastPing, alerts.sms.lastAt].map((d) => (d ? Date.parse(d) : 0)));
  return last ? (now - last) / 60000 : Infinity;
}
