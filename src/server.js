import express from 'express';
import QRCode from 'qrcode';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { db, audit, backupNow } from './db.js';
import {
  dashboard, markPaid, reject, recordCredit, statementCredits, createIntent, requireContact, intentByToken, toPaise, upiLink, rupees, inWords, UserError,
} from './payments.js';
import { startBot, notifyPaid, notifyAdmin, wa } from './bot.js';
import { alerts, parseBankAlert, looksLikeCredit, verifySmsSignature, isBankSender, registerSmsWebhook, phoneSilentMinutes } from './alerts.js';

const { ADMIN_PASSWORD, UPI_VPA, ALERT_WORKER_SECRET, SMS_WEBHOOK_KEY, PORT = 3000 } = process.env;
if (!ADMIN_PASSWORD || ADMIN_PASSWORD.length < 8) throw new Error('Set ADMIN_PASSWORD (8+ chars) in .env');
if (!/^[\w.-]+@[\w.-]+$/.test(UPI_VPA || '')) throw new Error('Set UPI_VPA (e.g. ngo@sbi) in .env');
const ORG = process.env.ORG_NAME || 'UPAY';

const safeEq = (a, b) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (name) => fileURLToPath(new URL(`../public/${name}`, import.meta.url));
const istDate = (utc) => new Date(utc.replace(' ', 'T') + 'Z').toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

async function handleCredit(c, by) {
  const r = recordCredit(c, by);
  if (r.paid) await notifyPaid(r.paid);
  return r;
}
const brief = (r) => ({ matched: !!r.matched, duplicate: !!r.duplicate, receipt_no: r.paid?.receipt_no ?? null });

// shortcut: in-memory per-IP limit, resets on restart; move to the DB if running several instances
const hits = new Map();
function rateLimit(req, res, next) {
  const now = Date.now(), recent = (hits.get(req.ip) || []).filter((t) => now - t < 3600e3);
  if (recent.length >= 10) return res.status(429).json({ error: 'Too many attempts. Please try again in a while.' });
  if (hits.size > 20000) hits.clear();
  hits.set(req.ip, [...recent, now]);
  next();
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // behind cloudflared (demo) or Caddy (VPS)

// ---------- Public: no login ----------
app.get(['/', '/p/:token'], (_req, res) => res.sendFile(page('donate.html')));

app.get('/style.css', (_req, res) => res.sendFile(page('style.css')));

app.get('/api/config', (_req, res) => res.json({
  org: ORG,
  vpa: UPI_VPA,
  purposes: (process.env.ORG_PURPOSES || '').split(',').map((s) => s.trim()).filter(Boolean),
  whatsapp: wa.status === 'connected' ? wa.number : null,
}));

app.post('/api/donate', rateLimit, express.json({ limit: '4kb' }), (req, res) => {
  const b = req.body || {};
  const i = createIntent({ amount: Number(b.amount), name: b.name, phone: requireContact(b), email: b.email, pan: b.pan, purpose: b.purpose, channel: 'web' });
  audit('web', 'intent.created', `intent:${i.id}`);
  res.json({ token: i.token });
});

app.get('/api/donate/:token', async (req, res) => {
  const i = intentByToken(req.params.token);
  if (!i) return res.status(404).json({ error: 'Donation not found.' });
  const open = i.status === 'created' || i.status === 'donor_reported';
  const upi = open ? upiLink(i) : null;
  res.json({
    status: i.status, payable: rupees(i.payable_paise), amount: rupees(i.amount_paise), ref: i.ref_code,
    receipt_no: i.receipt_no, created_at: i.created_at, expires_at: i.expires_at, vpa: UPI_VPA, org: ORG,
    upi, qr: upi && req.query.qr ? await QRCode.toDataURL(upi, { width: 600, margin: 4 }) : undefined,
  });
});

app.get('/r/:token', (req, res) => {
  const i = intentByToken(req.params.token);
  if (!i || i.status !== 'paid') return res.status(404).send('Receipt not available yet.');
  const e = process.env;
  const reg = [e.ORG_ADDRESS, e.ORG_PAN && `PAN ${e.ORG_PAN}`, e.ORG_80G_NO && `80G registration ${e.ORG_80G_NO}`].filter(Boolean).join(', ');
  const row = (k, v) => `<tr><th scope="row">${k}</th><td>${v}</td></tr>`;
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Receipt ${esc(i.receipt_no)}</title><link rel="stylesheet" href="/style.css"></head>
<body><main class="receipt"><div class="paper">
<div class="top"><div><h1>${esc(ORG)}</h1><p class="mute">${esc(reg)}</p></div><span class="badge ok">Paid</span></div>
<h2>Donation receipt</h2>
<table class="num">
${row('Receipt number', `<b>${esc(i.receipt_no)}</b>`)}
${row('Date', esc(istDate(i.paid_at)))}
${row('Received from', esc(i.name || 'Anonymous donor'))}
${i.pan ? row('Donor PAN', esc(i.pan)) : ''}
${row('Amount', `<span class="sum">₹${rupees(i.payable_paise)}</span><br>${esc(inWords(i.payable_paise))}`)}
${row('Paid by', `UPI to ${esc(UPI_VPA)}`)}
${i.utr ? row('UPI reference (UTR)', esc(i.utr)) : ''}
${row('Purpose', esc(i.purpose || 'General donation'))}
</table>
<p class="fine">This receipt is computer-generated and needs no signature. ${e.ORG_80G_NO ? 'Donations are eligible for deduction under section 80G of the Income Tax Act, subject to its conditions.' : ''}</p>
</div><p class="print"><button class="btn pri" onclick="print()">Print or save as PDF</button></p></main></body></html>`);
});

// Machine: bank SMS forwarded by "SMS Gateway for Android". Signature is checked on the raw body.
app.post('/api/sms-webhook', express.text({ type: '*/*', limit: '64kb' }), async (req, res) => {
  const raw = String(req.body || '');
  if (!verifySmsSignature(raw, req.get('x-signature'), req.get('x-timestamp'), SMS_WEBHOOK_KEY)) return res.sendStatus(401);
  let msg;
  try { msg = JSON.parse(raw); } catch { return res.sendStatus(400); }
  const { event, payload } = msg;
  const now = new Date().toISOString();
  alerts.sms.status = 'listening';
  if (event === 'system:ping') { alerts.sms.lastPing = now; return res.json({ ok: true }); }
  alerts.sms.lastAt = now;
  // Always 200 for anything irrelevant so the app does not keep retrying it.
  if (event !== 'sms:received' || !isBankSender(payload?.sender)) return res.json({ ignored: true });
  const text = String(payload.message || '');
  const c = parseBankAlert(text);
  if (!c) {
    if (looksLikeCredit(text)) {
      db.prepare('INSERT INTO sms_unparsed(sender, message, received_at) VALUES (?,?,?)').run(payload.sender, text.slice(0, 1000), payload.receivedAt ?? null);
      await notifyAdmin('A bank SMS looked like a payment but could not be read. Check "Unread bank SMS" on the dashboard.');
    }
    return res.json({ ignored: true });
  }
  res.json(brief(await handleCredit({ source: 'alert', txn_date: payload.receivedAt ?? null, ...c }, 'sms-alert')));
});

// Machine: generic signed credit alert (other integrations).
app.post('/api/bank-alert', express.json(), async (req, res) => {
  if (!ALERT_WORKER_SECRET || !safeEq(String(req.get('x-alert-secret') || ''), ALERT_WORKER_SECRET)) return res.sendStatus(401);
  const amount_paise = toPaise(req.body?.amount ?? '');
  if (!amount_paise) return res.status(400).json({ error: 'amount required' });
  const { narration = '', utr = null, date = null } = req.body;
  res.json(brief(await handleCredit({ source: 'alert', amount_paise, narration: String(narration), utr: utr && String(utr), txn_date: date }, 'bank-alert')));
});

// ---------- Admin: everything below needs the password (HTTP Basic, any username) ----------
app.use((req, res, next) => {
  const raw = Buffer.from((req.get('authorization') || '').replace(/^Basic /, ''), 'base64').toString();
  if (safeEq(raw.slice(raw.indexOf(':') + 1), ADMIN_PASSWORD)) return next();
  res.set('WWW-Authenticate', 'Basic realm="DaanSetu admin"').status(401).send('Login required');
});

app.get('/admin', (_req, res) => res.sendFile(page('admin.html')));

app.get('/admin/poster', async (_req, res) => {
  const url = process.env.PUBLIC_URL;
  if (!url) return res.status(400).send('Set PUBLIC_URL first (npm run demo sets it automatically).');
  const qr = await QRCode.toDataURL(url, { width: 900, margin: 1, errorCorrectionLevel: 'M' });
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Donation poster</title><link rel="stylesheet" href="/style.css"><style>@page{size:A4;margin:0}</style></head>
<body><p class="printbar"><button class="btn pri" onclick="print()">Print poster</button></p>
<main class="poster"><header><h1>${esc(ORG)}</h1>Scan to donate</header>
<div class="mid"><img src="${qr}" alt="QR code that opens the donate page">
<p>Open your phone camera and point it here</p>
<p class="mute">Pay with any UPI app. No platform fee, and your receipt comes on WhatsApp.</p></div>
<footer>${esc(url.replace(/^https?:\/\//, ''))}</footer></main></body></html>`);
});

app.get('/api/state', async (_req, res) => {
  const poster = wa.number && await QRCode.toDataURL(`https://wa.me/${wa.number}?text=Donate`, { width: 600, margin: 2 });
  res.json({
    ...dashboard(),
    alerts: { ...alerts, configured: !!SMS_WEBHOOK_KEY, silentMinutes: Math.round(phoneSilentMinutes()) },
    publicUrl: process.env.PUBLIC_URL || null,
    wa: { status: wa.status, number: wa.number, poster, qr: wa.qr && await QRCode.toDataURL(wa.qr) },
  });
});

app.post('/api/intents/:id/paid', express.json(), async (req, res) => {
  const utr = req.body?.utr ? String(req.body.utr).trim() : null;
  const i = markPaid(Number(req.params.id), { utr, by: 'admin' });
  if (!i) return res.status(409).json({ error: 'Already paid or rejected' });
  await notifyPaid(i);
  res.json({ receipt_no: i.receipt_no });
});

app.post('/api/intents/:id/reject', (req, res) => {
  res.status(reject(Number(req.params.id), 'admin') ? 200 : 409).json({});
});

app.post('/api/unparsed/:id/dismiss', (req, res) => {
  db.prepare('DELETE FROM sms_unparsed WHERE id = ?').run(Number(req.params.id));
  res.json({});
});

app.post('/api/statement', express.text({ type: '*/*', limit: '10mb' }), async (req, res) => {
  const credits = statementCredits(String(req.body || ''));
  const out = { credits: credits.length, matched: 0, paid: 0, duplicate: 0, unmatched: 0 };
  for (const c of credits) {
    const r = await handleCredit(c, 'statement');
    if (r.duplicate) out.duplicate++;
    else if (!r.matched) out.unmatched++;
    else { out.matched++; if (r.paid) out.paid++; }
  }
  audit('admin', 'statement.import', null, out);
  res.json(out);
});

app.use((err, _req, res, _next) => {
  if (err instanceof UserError) return res.status(400).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

// ---------- Background jobs ----------
const started = Date.now();
let phoneAlerted = false;
setInterval(() => {
  if (!SMS_WEBHOOK_KEY) return;
  const silent = phoneSilentMinutes();
  if (silent > 15 && Date.now() - started > 15 * 60e3) {
    alerts.sms.status = 'offline';
    if (!phoneAlerted) { phoneAlerted = true; notifyAdmin('The SMS phone has been silent for 15+ minutes. Payments will not auto-confirm until it is back online.'); }
  } else if (silent <= 15) {
    alerts.sms.status = 'listening';
    if (phoneAlerted) { phoneAlerted = false; notifyAdmin('The SMS phone is back online ✅'); }
  }
}, 60e3).unref();

const backup = () => { try { const f = backupNow(); if (f) console.log('Backup:', f); } catch (e) { console.error('Backup failed:', e.message); } };
backup();
setInterval(backup, 6 * 3600e3).unref();

app.listen(PORT, () => {
  console.log(`Donate page:     ${process.env.PUBLIC_URL || `http://localhost:${PORT}`}/`);
  console.log(`Admin dashboard: ${process.env.PUBLIC_URL || `http://localhost:${PORT}`}/admin`);
});
registerSmsWebhook().catch((e) => { alerts.sms.status = 'error: ' + e.message; console.error('SMS phone:', e.message); });
startBot().catch((e) => { wa.status = 'error'; console.error('WhatsApp failed to start:', e.message); });
