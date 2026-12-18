// REHEARSAL ONLY: sends a correctly signed *fake* bank credit SMS to the local server, as the phone would.
// The message is marked "SIMULATED TEST SMS" and stays visible in the bank credits log.
import { createHmac, randomInt } from 'node:crypto';

const amount = process.argv[2];
if (!/^\d+\.\d{2}$/.test(amount || '')) {
  console.error('Usage: npm run simulate-sms -- 501.37   (the exact amount shown on the pay page)');
  process.exit(1);
}
const { SMS_WEBHOOK_KEY: key, BANK_ACCOUNT_LAST4: last4 = '0000', BANK_SMS_SENDERS: senders = 'BANK', PORT = 3000 } = process.env;
if (!key) { console.error('Set SMS_WEBHOOK_KEY in .env first.'); process.exit(1); }

const date = new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' });
const body = JSON.stringify({
  event: 'sms:received',
  id: 'sim-' + Date.now(),
  payload: {
    message: `Your A/c XXXXXX${last4} is credited by Rs.${amount} on ${date} by UPI Ref No ${randomInt(1e11, 1e12)} (SIMULATED TEST SMS)`,
    sender: `JD-${senders.split(',')[0].trim()}-S`,
    receivedAt: new Date().toISOString(),
  },
});
const ts = String(Math.floor(Date.now() / 1000));
const r = await fetch(`http://localhost:${PORT}/api/sms-webhook`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-signature': createHmac('sha256', key).update(body + ts).digest('hex'), 'x-timestamp': ts },
  body,
});
console.log(r.status, await r.text());
