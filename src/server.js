// Starts the web app and the background jobs. Tests import app.js instead, so nothing starts by accident.
import { app } from './app.js';
import { backupNow, get, setting, saveSetting, istDay, tx, DEMO } from './db.js';
import { canStorePan, openPan } from './secure.js';
import { ensureAdmin } from './auth.js';
import { razorpayOn, recheck, readPayments } from './razorpay.js';
import { connect, cloudOn, wa } from './whatsapp.js';
import { thankAll, tellRefund, remindUnpaid, remindCentres, notifyAdmin } from './chat.js';
import { readInstagram } from './instagram.js';
import { preparePosts } from './posts.js';
import { closeInterrupted } from './outbox.js';
import { sendNext, prepareAppeals, prepareQuarter, teamReport } from './reports.js';
import { scoreDonors } from './growth.js';
import { allocate } from './ledger.js';
import { readWebsite } from './website.js';
import { findLeads } from './leads.js';
import { birthdaysAlone } from './birthdays.js';
import { runDues } from './dues.js';
import { morning } from './staff.js';
import { autopilot } from './autopilot.js';
import { alerts, registerSmsWebhook, phoneSilentMinutes, watched } from './alerts.js';

const { ADMIN_PASSWORD, UPI_VPA, SMS_WEBHOOK_KEY, PAN_KEY, PORT = 3000, WHATSAPP } = process.env;
if (!ADMIN_PASSWORD || ADMIN_PASSWORD.length < 8) throw new Error('Set ADMIN_PASSWORD (8+ chars) in .env');
if (UPI_VPA ? !/^[\w.-]+@[\w.-]+$/.test(UPI_VPA) : !razorpayOn()) throw new Error('Set UPI_VPA (e.g. ngo@sbi) or the Razorpay keys in .env');
if (PAN_KEY && !canStorePan()) throw new Error('PAN_KEY must be 64 letters 0-9/a-f. Make one with: node -e "console.log(crypto.randomBytes(32).toString(\'hex\'))"');
if (!PAN_KEY) console.warn('PAN_KEY is not set: the PAN fields stay hidden.');
try { openPan(get('SELECT pan_enc AS pan FROM donor WHERE pan_enc IS NOT NULL UNION ALL SELECT donor_pan FROM intent WHERE donor_pan IS NOT NULL LIMIT 1')?.pan); } catch { throw new Error('PAN_KEY is not the key the stored PANs were saved with. Put the old key back in .env'); }
ensureAdmin(ADMIN_PASSWORD);
if (!setting('thankFrom')) saveSetting('thankFrom', istDay()); // donors of older payments had their receipt long ago
closeInterrupted();

// Runs again only after it has finished, so slow jobs never pile up.
function every(seconds, name, job) {
  const loop = async () => { await watched(name, job, notifyAdmin); setTimeout(loop, seconds * 1000).unref(); };
  setTimeout(loop, Math.min(seconds, 5) * 1000).unref();
}
every(10, 'Payment check', async () => thankAll(await recheck(20)));
every(1800, 'Older payments', async () => thankAll(await recheck(2 * 24 * 60)));
every(600, 'Reminders', remindUnpaid);
every(6 * 3600, 'Centre reminders', () => setting('remindCentres') && remindCentres());
every(3600, 'Money used', () => { tx(allocate); }); // donations that came in after their expense
every(3600, 'Website', async () => {
  if (Date.now() - new Date(setting('websiteRead')?.at ?? 0) < 24 * 3600e3) return;
  const { problems } = await readWebsite();
  if (problems.length) console.warn('Website not read:', problems.join('; '));
});
every(3600, 'All payments', async () => {
  if (DEMO) return; // real donors never get into made-up data
  if (Date.now() / 1000 - (setting('razorpayRead') ?? 0) < 24 * 3600) return;
  const { paid, refunded } = await readPayments();
  await thankAll(paid);
  for (const id of refunded) await tellRefund(id);
});
every(3600, 'Instagram', async () => { if (Date.now() - (setting('instagramRead')?.at ?? 0) > 12 * 3600e3) await readInstagram(); });
every(3600, 'Posts', preparePosts);
every(3600, 'New funds', findLeads);
every(3600, 'Dues', () => runDues());
every(3600, 'Birthdays', birthdaysAlone);
every(600, 'Morning message', () => morning());
every(1800, 'Autopilot', () => autopilot()); // it counts every donor afresh: 3 seconds with 30,000
every(3600, 'Quarterly report', () => prepareQuarter()); // writes again only when new facts came in
every(3600, 'Team report', () => teamReport());
every(6 * 3600, 'Backup', () => { const f = backupNow(); if (f) console.log('Backup:', f); });
every(3600, 'Donor scores', async () => { if (Date.now() - new Date(setting('model')?.at ?? 0) > 12 * 3600e3) { scoreDonors(); await prepareAppeals(); } });
// A linked number that writes to many people quickly gets blocked by WhatsApp, so it goes slowly. The Cloud API is made for it.
every(cloudOn() ? 0.2 : 8, 'Sending', async () => { while (['simulated', 'skipped'].includes(await sendNext())) await new Promise((r) => setTimeout(r, 20)); }); // no gap when nobody was written to

const started = Date.now();
let phoneAlerted = false;
every(60, 'SMS phone check', () => {
  if (!SMS_WEBHOOK_KEY) return;
  const silent = phoneSilentMinutes();
  if (silent > 15 && Date.now() - started > 15 * 60e3) {
    alerts.sms.status = 'offline';
    if (!phoneAlerted) { phoneAlerted = true; return notifyAdmin('The SMS phone has been silent for 15+ minutes. Payments will not auto-confirm until it is back online.'); }
  } else if (silent <= 15) {
    alerts.sms.status = 'listening';
    if (phoneAlerted) { phoneAlerted = false; return notifyAdmin('The SMS phone is back online ✅'); }
  }
});

app.listen(PORT, () => {
  const base = process.env.PUBLIC_URL || `http://localhost:${PORT}`;
  console.log(`Start page:      ${base}/\nDonate page:     ${base}/donate\nStaff dashboard: ${base}/admin`);
});
registerSmsWebhook().catch((e) => { alerts.sms.status = 'error: ' + e.message; console.error('SMS phone:', e.message); });
const link = () => connect().catch((e) => { wa.status = 'error'; console.error('WhatsApp failed to start:', e.message); });
if (WHATSAPP !== 'off') link();
if (WHATSAPP !== 'off' && cloudOn()) every(300, 'WhatsApp', link); // a key can end, and the first try can fail; a linked number reconnects by itself
