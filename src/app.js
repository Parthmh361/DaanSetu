// All web routes. Public pages and signed webhooks first, then the staff API, where every route names the permission it needs.
import express from 'express';
import QRCode from 'qrcode';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { all, get, run, tx, audit, addTask, setting, saveSetting, istDay, MINE, DEMO } from './db.js';
import { safeEq, openPan, canStorePan, signLink, checkLink, newTotpSecret, checkTotp } from './secure.js';
import { redact, niceDate } from './text.js';
import { markPaid, reject, requests, requireContact, intentByToken, normalPhone, normalEmail, sealedPan, toPaise, upiLink, rupees, inr, inWords, clean, nextReceiptNo, UserError } from './payments.js';
import { importFile, recordCredit, listImports, waitingFor, resolveImport } from './imports.js';
import { requestPayment, checkPayment, verifyWebhook, applyEvent, razorpayOn, razorpayTest } from './razorpay.js';
import { wa, cloudOn, cloudWebhook, verifyMeta } from './whatsapp.js';
import { thank, tellFailed, tellRefund, notifyAdmin } from './chat.js';
import { queue, sendSaved, agreed, emailOn } from './outbox.js';
import { setConsent, stopOutreach, resumeOutreach, mergeDonors, undoMerge, correctDonation, yearList } from './donors.js';
import { newActivity, getActivity, setFields, withCause, confirmActivity, savePhoto, setPhotoConsent, childNames, MEDIA_DIR } from './activities.js';
import { funds, saveWish, LABELS, HEADS, headCauses, donationToken, start } from './ledger.js';
import { usedAudience, usedMessage, monthFacts, approvedMonths, months, tellUsed, correctExpense, usedBy, trial } from './notice.js';
import { readWebsite, news, useNews, feed } from './website.js';
import { utilisationReport, statement, proposal } from './documents.js';
import { esc, donationPage, fundsPage, donationLine } from './pages.js';
import { cycleOf, cycleName, draftReport, draftAppeal, getReport, editReport, decideReport, pauseReport, correctReport, audience, personal, personalPdf, PURPOSE } from './reports.js';
import { scoreDonors, segments, ACTIONS } from './growth.js';
import { insights, forget } from './insights.js';
import { login, logout, need, can, abilities, saveStaff } from './auth.js';
import { alerts, parseBankAlert, looksLikeCredit, verifySmsSignature, isBankSender, phoneSilentMinutes } from './alerts.js';
import { ai } from './ai.js';

const env = process.env, ORG = env.ORG_NAME || 'UPAY';
const page = (name) => fileURLToPath(new URL(`../public/${name}`, import.meta.url));
const istTime = (utc) => new Date(utc.replace(' ', 'T') + 'Z').toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const later = (job) => Promise.resolve(job).catch((e) => console.error('Background job failed:', e)); // a slow message must not hold up a webhook answer

// shortcut: in-memory per-IP limit, resets on restart; move to the DB if running several instances
const hits = new Map();
const rateLimit = (max) => (req, res, next) => {
  const now = Date.now(), key = `${req.path}|${req.ip}`, recent = (hits.get(key) || []).filter((t) => now - t < 3600e3);
  if (recent.length >= max) return res.status(429).json({ error: 'Too many attempts. Please try again in a while.' });
  if (hits.size > 20000) hits.clear();
  hits.set(key, [...recent, now]);
  next();
};

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // behind cloudflared (demo) or Caddy (VPS)
app.use((_req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'",
  });
  next();
});

// ---------- Public: no login ----------
app.get(['/', '/p/:token'], (_req, res) => res.sendFile(page('donate.html')));
app.get(['/style.css', '/icon.svg'], (req, res) => res.sendFile(page(req.path.slice(1))));
app.use('/fonts', express.static(page('fonts'), { maxAge: '30d' }));

app.get('/api/config', (_req, res) => res.json({
  org: ORG, demo: DEMO, vpa: razorpayOn() ? null : env.UPI_VPA, test: razorpayOn() && razorpayTest(), pan: canStorePan(),
  purposes: env.ORG_PURPOSES ? env.ORG_PURPOSES.split(',').map((s) => s.trim()).filter(Boolean) : setting('causes'), prices: setting('prices'),
  whatsapp: wa.status === 'connected' ? wa.number : null,
}));

app.post('/api/donate', rateLimit(60), express.json({ limit: '4kb' }), async (req, res) => {
  const b = req.body || {}, wants = [b.updates === true && 'updates', b.appeals === true && 'appeals'].filter(Boolean).join(',');
  const i = await requestPayment({ amount: Number(b.amount), name: b.name, phone: requireContact(b), email: b.email, pan: b.pan, purpose: b.purpose, dedication: b.dedication, wants, channel: 'web' });
  audit('web', 'intent.created', `intent:${i.id}`);
  res.json({ token: i.token });
});

const lastCheck = new Map();
app.get('/api/donate/:token', async (req, res) => {
  let i = intentByToken(req.params.token);
  if (!i) return res.status(404).json({ error: 'Donation not found.' });
  // The donor is looking at the page: ask Razorpay ourselves instead of waiting for its webhook.
  if (i.link_id && i.status === 'created' && Date.now() - (lastCheck.get(i.id) ?? 0) > 5000) {
    if (lastCheck.size > 5000) lastCheck.clear();
    lastCheck.set(i.id, Date.now());
    const paid = await checkPayment(i).catch((e) => { console.error('Payment check failed:', e.message); return null; });
    if (paid) { later(thank(paid)); i = intentByToken(req.params.token); }
  }
  const open = i.status === 'created' || i.status === 'donor_reported', upi = open && i.rail === 'upi' ? upiLink(i) : null;
  res.json({
    status: i.donation_status === 'refunded' || i.donation_status === 'void' ? i.donation_status : i.status, payable: rupees(i.donation_paise ?? i.payable_paise), ref: i.ref_code,
    receipt_no: i.receipt_no, vpa: env.UPI_VPA, pay_url: open ? i.link_url : null, needs_pan: i.status === 'paid' && !!env.ORG_80G_NO && !i.donor_pan && canStorePan(),
    donation_url: i.donation_status === 'received' ? `/g/${donationToken(i.donation_id)}` : null, qr: upi && req.query.qr ? await QRCode.toDataURL(upi, { width: 600, margin: 4 }) : undefined,
  });
});
app.post('/api/donate/:token/pan', rateLimit(10), express.json({ limit: '1kb' }), (req, res) => {
  const i = intentByToken(req.params.token), pan = sealedPan(req.body?.pan);
  if (!i || i.donor_pan) return res.status(409).json({ error: 'A PAN is already saved for this donation.' });
  if (!pan) throw new UserError('Please enter your PAN.');
  run('UPDATE intent SET donor_pan = ? WHERE id = ?', pan, i.id);
  if (i.channel === 'whatsapp') run('UPDATE donor SET pan_enc = coalesce(pan_enc, ?) WHERE id = ?', pan, i.donor_id); // this link was sent to the donor's own number
  audit('donor', 'pan.saved', `intent:${i.id}`);
  res.json({ ok: true });
});

app.get('/r/:token', (req, res) => {
  const i = intentByToken(req.params.token);
  if (!i || i.status !== 'paid') return res.status(404).send('Receipt not available yet.');
  const reg = [env.ORG_ADDRESS, env.ORG_PAN && `PAN ${env.ORG_PAN}`, env.ORG_80G_NO && `80G registration ${env.ORG_80G_NO}`].filter(Boolean).join(', ');
  const row = (k, v) => `<tr><th scope="row">${k}</th><td>${v}</td></tr>`, badge = { refunded: ['bad', 'Refunded'], void: ['bad', 'Cancelled'] }[i.donation_status] ?? ['ok', 'Paid'], pan = i.pan && `XXXXXX${i.pan.slice(6)}`;
  res.set('X-Robots-Tag', 'noindex').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Receipt ${esc(i.receipt_no)}</title><link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/style.css"></head>
<body><main class="receipt">${DEMO ? `<p class="status">${DEMO}</p>` : ''}<div class="paper">
<div class="top"><div><h1>${esc(ORG)}</h1><p class="mute">${esc(reg)}</p></div><span class="badge ${badge[0]}">${badge[1]}</span></div>
<h2>Donation receipt</h2>
<table class="num">
${row('Receipt number', `<b>${esc(i.receipt_no)}</b>`)}
${row('Date', esc(istTime(i.paid_at)))}
${row('Received from', esc(i.name || 'Anonymous donor'))}
${pan ? row('Donor PAN', esc(pan)) : ''}
${row('Amount', `<span class="sum">₹${rupees(i.donation_paise)}</span><br>${esc(inWords(i.donation_paise))}`)}
${i.refunded_paise ? row('Refunded', `₹${rupees(i.refunded_paise)}`) : ''}
${row('Paid by', esc(i.rail === 'razorpay' ? `${{ upi: 'UPI', card: 'Card', netbanking: 'Net banking', wallet: 'Wallet' }[i.method] ?? 'Online payment'} through Razorpay` : `UPI to ${env.UPI_VPA ?? ORG}`))}
${i.utr ? row('Payment reference', esc(i.utr)) : ''}
${row('Purpose', esc(i.purpose || 'General donation'))}
${i.dedication ? row('Dedication', esc(i.dedication)) : ''}
${i.donation_status === 'received' && donationLine(i.donation_id) ? row('This donation', `${donationLine(i.donation_id)}<span class="print">. <a href="/g/${donationToken(i.donation_id)}">See what it does</a></span>`) : ''}
</table>
<p class="fine">Computer-generated, no signature needed. This confirms that we received your donation.${env.ORG_80G_NO ? ' It is not the tax certificate: that one is issued after the financial year ends.' : ''}</p>
</div><p class="print"><button class="btn pri" onclick="print()">Print or save as PDF</button></p></main></body></html>`);
});

app.get('/g/:token', (req, res) => {
  const html = donationPage(req.params.token);
  res.status(html ? 200 : 404).set('X-Robots-Tag', 'noindex').send(html ?? 'This link is not known.');
});
app.get('/funds', (_req, res) => res.send(fundsPage()));

// Private photos: the link itself is the key. It is signed and stops working after 30 minutes.
app.get('/media/:id', (req, res) => {
  const m = checkLink(req.path, req.query.exp, req.query.sig) && get("SELECT * FROM media WHERE id = ? AND consent != 'refused'", Number(req.params.id));
  if (!m || !existsSync(join(MEDIA_DIR, m.file))) return res.status(404).send('This link has expired.');
  res.set('Cache-Control', 'private, max-age=1800').type(m.mime).send(readFileSync(join(MEDIA_DIR, m.file)));
});

// ---------- Machines: every message is checked against its signature on the raw body ----------
const raw = (limit) => express.text({ type: '*/*', limit });
async function handleCredit(c, by) {
  const r = recordCredit(c, by);
  if (r.paid) later(thank(r.paid));
  return { status: r.status, receipt_no: r.paid ? get('SELECT receipt_no FROM donation WHERE id = ?', r.paid).receipt_no : null };
}

app.post('/api/razorpay/webhook', raw('256kb'), (req, res) => {
  if (!verifyWebhook(String(req.body || ''), req.get('x-razorpay-signature'))) return res.sendStatus(401);
  const out = applyEvent(JSON.parse(req.body));
  if (out.paid) later(thank(out.paid));
  if (out.failed) later(tellFailed(out.failed));
  if (out.refunded) later(tellRefund(out.refunded));
  res.json({ ok: true });
});

app.get('/api/whatsapp/webhook', (req, res) => {
  const q = req.query;
  if (q['hub.mode'] !== 'subscribe' || !env.WHATSAPP_VERIFY_TOKEN || !safeEq(q['hub.verify_token'] ?? '', env.WHATSAPP_VERIFY_TOKEN)) return res.sendStatus(403);
  res.type('text').send(String(q['hub.challenge'] ?? ''));
});
app.post('/api/whatsapp/webhook', raw('1mb'), (req, res) => {
  if (!verifyMeta(String(req.body || ''), req.get('x-hub-signature-256'))) return res.sendStatus(401);
  res.sendStatus(200); // answer first: Meta repeats slow webhooks
  later(cloudWebhook(JSON.parse(req.body)));
});

// Bank SMS forwarded by "SMS Gateway for Android".
app.post('/api/sms-webhook', raw('64kb'), async (req, res) => {
  const body = String(req.body || '');
  if (!verifySmsSignature(body, req.get('x-signature'), req.get('x-timestamp'), env.SMS_WEBHOOK_KEY)) return res.sendStatus(401);
  let msg;
  try { msg = JSON.parse(body); } catch { return res.sendStatus(400); }
  const { event, payload } = msg, now = new Date().toISOString();
  alerts.sms.status = 'listening';
  if (event === 'system:ping') { alerts.sms.lastPing = now; return res.json({ ok: true }); }
  alerts.sms.lastAt = now;
  // Always 200 for anything irrelevant so the app does not keep retrying it.
  if (event !== 'sms:received' || !isBankSender(payload?.sender)) return res.json({ ignored: true });
  const text = String(payload.message || ''), c = parseBankAlert(text);
  if (!c) {
    if (looksLikeCredit(text)) {
      run('INSERT INTO sms_unparsed(sender, message, received_at) VALUES (?,?,?)', payload.sender, text.slice(0, 1000), payload.receivedAt ?? null);
      later(notifyAdmin('A bank SMS looked like a payment but could not be read. See "Unread bank SMS" on the Today page.'));
    }
    return res.json({ ignored: true });
  }
  res.json(await handleCredit({ txn_date: payload.receivedAt ?? null, ...c }, 'sms-alert'));
});

// Generic signed credit alert (other integrations).
app.post('/api/bank-alert', express.json(), async (req, res) => {
  if (!env.ALERT_WORKER_SECRET || !safeEq(req.get('x-alert-secret') || '', env.ALERT_WORKER_SECRET)) return res.sendStatus(401);
  const amount_paise = toPaise(req.body?.amount ?? '');
  if (!amount_paise) return res.status(400).json({ error: 'amount required' });
  const { narration = '', utr = null, date = null } = req.body;
  res.json(await handleCredit({ amount_paise, narration: String(narration), utr: utr && String(utr), txn_date: date }, 'bank-alert'));
});

// ---------- Staff ----------
app.get('/admin', (_req, res) => res.sendFile(page('admin.html')));
app.use('/ui', express.static(page('ui')));
app.post('/api/login', rateLimit(60), express.json({ limit: '2kb' }), login);
app.post('/api/logout', logout);

const json = express.json({ limit: '200kb' });
// fn returns the answer; nothing returned means { ok: true }.
const on = (method, path, what, fn, parse = json) => app[method](path, need(what), parse, async (req, res) => {
  req.body ??= {};
  const out = await fn(req, res);
  if (method === 'post') forget();
  if (!res.headersSent) res.json(out ?? { ok: true });
});
const who = (req) => req.staff.login, id = (req) => Number(req.params.id);

on('get', '/api/me', null, ({ staff }) => ({ name: staff.name, login: staff.login, role: staff.role, can: abilities(staff), org: ORG, demo: DEMO, twoStep: !!staff.totp_secret, centres: all('SELECT id, name FROM centre WHERE ? IS NULL OR id = ? ORDER BY name', staff.centre_id, staff.centre_id), causes: setting('causes'), today: istDay() }));
on('post', '/api/me/two-step', null, async ({ staff, body }) => {
  if (!body.code) { // step 1: show a new secret; it is stored only after a code from the app proves it works
    const secret = newTotpSecret();
    return { secret, qr: await QRCode.toDataURL(`otpauth://totp/${encodeURIComponent(ORG)}:${encodeURIComponent(staff.login)}?secret=${secret}&issuer=${encodeURIComponent(ORG)}`, { width: 300, margin: 2 }) };
  }
  if (!/^[A-Z2-7]{32}$/.test(body.secret ?? '') || !checkTotp(body.secret, String(body.code))) throw new UserError('That code is not right. Please try again.');
  run('UPDATE staff SET totp_secret = ? WHERE id = ?', body.secret, staff.id);
  audit(staff.login, 'staff.two_step', `staff:${staff.id}`);
});

const CHILD_TASKS = "('Centre concern','No centre update')";
on('get', '/api/today', 'donors', async ({ staff }) => {
  const n = (sql) => get(sql).n, money = can(staff, 'money'), approve = can(staff, 'approve'), child = can(staff, 'child');
  return {
    tasks: all(`SELECT t.*, d.name AS donor, d.phone FROM task t LEFT JOIN donor d ON d.id = t.donor_id WHERE t.closed_at IS NULL AND (? OR t.kind NOT IN ${CHILD_TASKS}) ORDER BY t.kind = 'Complaint' DESC, t.kind = 'Could not reach donor', t.id DESC LIMIT 100`, child ? 1 : 0),
    imports: money ? n("SELECT count(*) AS n FROM raw_import WHERE status IN ('review','unidentified')") : 0,
    drafts: approve ? n("SELECT count(*) AS n FROM report WHERE status = 'draft'") : 0, news: approve ? n("SELECT count(*) AS n FROM web_item WHERE status = 'new'") : 0,
    months: approve ? months().filter((m) => !m.approved || m.changed).map((m) => m.month) : [],
    photos: child ? n("SELECT count(*) AS n FROM media WHERE approved = 0 AND consent != 'refused'") : 0,
    waiting: n("SELECT count(*) AS n FROM donation WHERE status = 'pending'"),
    segments: segments(), actions: ACTIONS,
    unread: money ? all('SELECT * FROM sms_unparsed ORDER BY id DESC LIMIT 50') : [],
    today: get(`SELECT count(*) AS donations, coalesce(sum(paise), 0) AS paise FROM received_donation WHERE received_at >= ? AND date(received_at, '+330 minutes') = ?`, istDay(Date.now() - 864e5), istDay()), // the first condition only lets the index help
    status: {
      whatsapp: { mode: cloudOn() ? 'Cloud API' : 'Linked number', status: wa.status, number: wa.number, qr: wa.qr && can(staff, 'settings') ? await QRCode.toDataURL(wa.qr) : null },
      razorpay: razorpayOn() ? (razorpayTest() ? 'Test mode' : 'Live') : 'Off, using UPI QR', ai: ai.client ? 'On' : 'Off, using rules and templates', aiUse: ai.used, email: emailOn(),
      sms: env.SMS_WEBHOOK_KEY ? { ...alerts.sms, silent: Math.round(phoneSilentMinutes()) } : null, publicUrl: env.PUBLIC_URL || null,
    },
  };
});
on('post', '/api/tasks/:id/close', 'donors', (req) => {
  const t = get(`SELECT * FROM task WHERE id = ? AND closed_at IS NULL AND (? OR kind NOT IN ${CHILD_TASKS})`, id(req), can(req.staff, 'child') ? 1 : 0);
  if (!t) throw new UserError('This was already done.');
  run("UPDATE task SET closed_by = ?, closed_at = datetime('now') WHERE id = ?", who(req), t.id);
  audit(who(req), 'task.close', `task:${t.id}`, { kind: t.kind, donor: t.donor_id });
});
on('post', '/api/unparsed/:id/dismiss', 'money', (req) => { run('DELETE FROM sms_unparsed WHERE id = ?', id(req)); });

// Donations
on('get', '/api/requests', 'donors', () => requests());
on('post', '/api/intents/:id/paid', 'money', (req) => {
  const paid = markPaid(id(req), { ref: clean(req.body.ref, 60), by: who(req) });
  if (!paid) throw new UserError('This request is already paid or was rejected.');
  later(thank(paid));
});
on('post', '/api/intents/:id/reject', 'money', (req) => { if (!reject(id(req), who(req))) throw new UserError('This request is already paid.'); });

const like = (q) => `%${String(q).replace(/[\\%_]/g, '\\$&')}%`, digits = (q) => { const d = String(q).replace(/\D/g, ''); return d.length >= 4 ? `%${d.slice(-10)}%` : null; };
function findDonations(q, limit) {
  const text = clean(q.q) ?? null;
  return all(`SELECT g.id, g.amount_paise, g.refunded_paise, g.method, g.channel, g.cause, g.status, g.received_at, g.receipt_no, g.gateway_id, g.payer_name, g.deposited_by, g.confirmed_by, g.note, g.dedication, c.name AS centre,
      coalesce(d.merged_into, d.id) AS donor_id, d.name, d.phone FROM donation g JOIN donor d ON d.id = g.donor_id LEFT JOIN centre c ON c.id = g.centre_id
    WHERE (? IS NULL OR g.status = ?) AND (? IS NULL OR g.channel = ?) AND (? IS NULL OR d.name LIKE ? ESCAPE '\\' OR g.receipt_no LIKE ? ESCAPE '\\' OR g.gateway_id = ? OR d.phone LIKE ?)
    ORDER BY g.received_at DESC, g.id DESC LIMIT ? OFFSET ?`,
    q.status || null, q.status || null, q.channel || null, q.channel || null, text, text && like(text), text && like(text), text, text && digits(text), limit, Math.max(0, Number(q.offset) || 0));
}
on('get', '/api/donations', 'donors', (req) => findDonations(req.query, 50));
const cell = (v) => { const s = String(v ?? ''); return `"${(/^[=+@\t\r-]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; }; // a leading = would run as a formula in Excel
const sendCsv = (res, name, cols, rows) => res.type('csv').attachment(name).send('\uFEFF' + [cols, ...rows].map((r) => r.map(cell).join(',')).join('\r\n'));
on('get', '/api/export/donations.csv', 'money', (req, res) => {
  const cols = ['id', 'received_at', 'status', 'name', 'phone', 'amount', 'refunded', 'method', 'channel', 'cause', 'centre', 'receipt_no', 'gateway_id', 'payer_name', 'deposited_by', 'note'];
  audit(who(req), 'donations.export');
  sendCsv(res, `donations-${istDay()}.csv`, cols, findDonations({ ...req.query, offset: 0 }, 1e6).map((g) => cols.map((c) => (c === 'amount' ? rupees(g.amount_paise) : c === 'refunded' ? rupees(g.refunded_paise) : g[c]))));
});
on('get', '/api/export/year.csv', 'pan', (req, res) => {
  const year = Number(req.query.from);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new UserError('Please choose a financial year.');
  audit(who(req), 'pan.export', `year:${year}`);
  sendCsv(res, `donors-${year}-${year + 1}.csv`, ['Donor number', 'Name', 'PAN', 'City', 'Way of paying', 'Donations', 'Amount in rupees', 'Please check'], yearList(year));
});
on('post', '/api/donations/:id/correct', 'money', (req) => ({ id: correctDonation(id(req), req.body, who(req)) }));
on('post', '/api/donations/:id/receive', 'money', (req) => { // cash counted by the office without a bank entry
  const g = get("SELECT * FROM donation WHERE id = ? AND status = 'pending'", id(req)), reason = clean(req.body.reason, 200);
  if (!g || !reason) throw new UserError(g ? 'Please say how you checked this money.' : 'This donation is not waiting any more.');
  tx(() => {
    run("UPDATE donation SET status = 'received', receipt_no = ?, confirmed_by = ?, note = ? WHERE id = ?", nextReceiptNo(), who(req), `Checked by staff: ${reason}`, g.id);
    audit(who(req), 'donation.receive', `donation:${g.id}`, { reason });
  });
  if (req.body.thank) later(thank(g.id));
});

// Donors
on('get', '/api/donors', 'donors', ({ query: q }) => {
  const text = clean(q.q) ?? null;
  return all(`SELECT d.id, d.name, d.phone, d.email, d.anonymous, d.opted_out_at, s.segment, s.action, s.probability, s.value_paise,
      (SELECT max(received_at) FROM donation WHERE status = 'received' AND donor_id IN (SELECT id FROM donor x WHERE x.id = d.id OR x.merged_into = d.id)) AS last_donation,
      (SELECT sum(amount_paise - refunded_paise) FROM donation WHERE status = 'received' AND donor_id IN (SELECT id FROM donor x WHERE x.id = d.id OR x.merged_into = d.id)) AS total
    FROM donor d LEFT JOIN score s ON s.donor_id = d.id
    WHERE d.merged_into IS NULL AND (? IS NULL OR s.segment = ?) AND (? IS NULL OR s.action = ?) AND (? IS NULL OR d.name LIKE ? ESCAPE '\\' OR d.email LIKE ? ESCAPE '\\' OR d.phone LIKE ?)
    ORDER BY s.value_paise DESC, d.id DESC LIMIT 50 OFFSET ?`,
    q.segment || null, q.segment || null, q.action || null, q.action || null, text, text && like(text), text && like(text), text && digits(text), Math.max(0, Number(q.offset) || 0));
});
const donor = (req) => get('SELECT * FROM donor WHERE id = (SELECT coalesce(merged_into, id) FROM donor WHERE id = ?)', id(req)) ?? (() => { throw new UserError('That donor was not found.'); })();
on('get', '/api/donors/:id', 'donors', (req) => {
  const { pan_enc, jid, ...d } = donor(req), two = [d.id, d.id];
  return {
    ...d, has_pan: !!pan_enc, score: get('SELECT * FROM score WHERE donor_id = ?', d.id) ?? null, action: ACTIONS,
    donations: tx(() => all(`SELECT g.*, c.name AS centre, coalesce((SELECT sum(paise) FROM used WHERE donation_id = g.id), 0) AS used_paise FROM donation g LEFT JOIN centre c ON c.id = g.centre_id WHERE g.donor_id ${MINE} ORDER BY g.received_at DESC, g.id DESC LIMIT 200`, ...two)
      .map(({ view_token, ...g }) => ({ ...g, donation_url: g.status === 'received' && istDay(Date.parse(`${g.received_at.replace(' ', 'T')}Z`)) >= start() ? `/g/${view_token ?? donationToken(g.id)}` : null }))),
    messages: all(`SELECT id, direction, category, body, status, detail, created_at FROM message WHERE donor_id ${MINE} ORDER BY id DESC LIMIT 60`, ...two),
    consents: all(`SELECT purpose, given_at, withdrawn_at, proof FROM consent WHERE donor_id ${MINE} ORDER BY id DESC`, ...two), updates: agreed(d.id, 'updates'), appeals: agreed(d.id, 'appeals'),
    tasks: all(`SELECT * FROM task WHERE donor_id ${MINE} AND closed_at IS NULL`, ...two), subscriptions: all(`SELECT * FROM subscription WHERE donor_id ${MINE}`, ...two),
    sponsorships: all(`SELECT s.id, s.child_code, s.started_on, s.ended_on, c.name AS centre FROM sponsorship s JOIN child k ON k.code = s.child_code JOIN centre c ON c.id = k.centre_id WHERE s.donor_id ${MINE}`, ...two),
    merges: all('SELECT m.*, d.name FROM merge_log m JOIN donor d ON d.id = m.from_id WHERE m.to_id = ? AND m.undone_at IS NULL ORDER BY m.id DESC', d.id),
    alike: all(`SELECT id, name, phone, email, city FROM donor WHERE id != ? AND merged_into IS NULL AND (phone = ? OR email = ? OR (anonymous = 0 AND lower(name) = lower(?)))
      ORDER BY phone IS ? DESC, email IS ? DESC, city IS ? DESC, id LIMIT 5`, d.id, d.phone, d.email, d.name, d.phone, d.email, d.city)
      .map((x) => ({ ...x, why: d.phone && x.phone === d.phone ? 'Same phone' : d.email && x.email === d.email ? 'Same email' : d.city && x.city === d.city ? 'Same name and city' : 'Same name only' })),
  };
});
on('post', '/api/donors/:id', 'donors', (req) => {
  const d = donor(req), b = req.body, phone = normalPhone(b.phone), email = normalEmail(b.email);
  if ((b.phone && !phone) || (b.email && !email)) throw new UserError(b.phone && !phone ? 'Please enter a valid phone number.' : 'Please enter a valid email address.');
  run('UPDATE donor SET name = ?, phone = ?, email = ?, city = ?, type = ?, anonymous = ?, jid = CASE WHEN phone IS ? THEN jid END WHERE id = ?', clean(b.name), phone, email, clean(b.city), b.type === 'corporate' ? 'corporate' : 'individual', b.anonymous ? 1 : 0, phone, d.id);
  audit(who(req), 'donor.edit', `donor:${d.id}`, { before: { name: d.name, phone: d.phone, email: d.email }, after: { name: clean(b.name), phone, email } });
});
on('get', '/api/donors/:id/pan', 'pan', (req) => { const d = donor(req); audit(who(req), 'pan.view', `donor:${d.id}`); return { pan: openPan(d.pan_enc) }; });
on('post', '/api/donors/:id/pan', 'pan', (req) => { const d = donor(req); run('UPDATE donor SET pan_enc = ? WHERE id = ?', sealedPan(req.body.pan), d.id); audit(who(req), 'pan.change', `donor:${d.id}`); });
on('post', '/api/donors/:id/consent', 'donors', (req) => {
  const d = donor(req), proof = clean(req.body.proof, 200);
  if (!proof) throw new UserError('Please say how and when the donor agreed, for example "phone call, 24 Dec".');
  if (d.opted_out_at && (req.body.updates || req.body.appeals)) resumeOutreach(d.id, `${who(req)}: ${proof}`, who(req));
  setConsent(d.id, { updates: !!req.body.updates, appeals: !!req.body.appeals }, `${who(req)}: ${proof}`);
  audit(who(req), 'donor.consent', `donor:${d.id}`, req.body);
});
on('post', '/api/donors/:id/stop', 'donors', (req) => stopOutreach(donor(req).id, 'Asked staff to stop', who(req)));
on('post', '/api/donors/:id/message', 'donors', async (req) => {
  const d = donor(req), text = clean(req.body.text, 1000);
  if (!text) throw new UserError('Please write a message.');
  const m = queue({ donorId: d.id, category: 'chat', body: text });
  audit(who(req), 'donor.message', `donor:${d.id}`, { message: m });
  await sendSaved(m);
  const { status, detail } = get('SELECT status, detail FROM message WHERE id = ?', m);
  if (status === 'failed') throw new UserError(`Not sent: ${detail}`);
});
on('post', '/api/donors/:id/monthly', 'donors', (req) => {
  const d = donor(req), paise = toPaise(req.body.amount ?? ''), status = ['active', 'failed', 'cancelled'].includes(req.body.status) ? req.body.status : null;
  if (!status || (!paise && !req.body.subscription)) throw new UserError('Please enter the monthly amount.');
  if (req.body.subscription) run('UPDATE subscription SET status = ? WHERE id = ? AND donor_id = ?', status, Number(req.body.subscription), d.id);
  else run('INSERT INTO subscription(donor_id, amount_paise, status) VALUES (?,?,?)', d.id, paise, status);
  if (status !== 'active') addTask('Monthly giving stopped', d.id, `The monthly donation is ${status}. Tell them politely and offer to restart, without pressure`);
  audit(who(req), 'donor.monthly', `donor:${d.id}`, req.body);
});
on('post', '/api/donors/:id/sponsor', 'child', (req) => {
  const d = donor(req);
  if (req.body.end) {
    run('UPDATE sponsorship SET ended_on = ? WHERE id = ? AND donor_id = ?', istDay(), Number(req.body.end), d.id);
    addTask('Sponsorship ended', d.id, 'Write to the donor personally, and ask how they would like the remaining support to be used');
  } else {
    if (!get('SELECT 1 FROM child WHERE code = ?', String(req.body.code ?? ''))) throw new UserError('There is no child with this code.');
    run('INSERT INTO sponsorship(donor_id, child_code, started_on) VALUES (?,?,?)', d.id, req.body.code, istDay());
  }
  audit(who(req), 'donor.sponsor', `donor:${d.id}`, req.body);
});
on('get', '/api/duplicates', 'donors', () => all(`SELECT a.id AS a, a.name AS a_name, a.phone AS a_phone, a.email AS a_email, b.id AS b, b.name AS b_name, b.phone AS b_phone, b.email AS b_email,
    CASE WHEN a.phone = b.phone THEN 'Same phone' ELSE 'Same email' END AS why FROM donor a JOIN donor b ON b.id > a.id AND (b.phone = a.phone OR b.email = a.email)
  WHERE a.merged_into IS NULL AND b.merged_into IS NULL ORDER BY a.id DESC LIMIT 100`));
on('post', '/api/merge', 'donors', (req) => ({ id: mergeDonors(req.body.from, req.body.to, who(req)) }));
on('post', '/api/merges/:id/undo', 'donors', (req) => undoMerge(id(req), who(req)));

// Imports
on('post', '/api/imports', 'money', (req, res) => {
  const { source, unit, banked, centre, month, file } = req.query;
  try {
    const { paid = [], ...out } = importFile(Buffer.isBuffer(req.body) ? req.body : '', { source: source || undefined, unit, banked: banked === '1', centre, month, file }, who(req));
    for (const g of paid) later(thank(g));
    return out;
  } catch (e) {
    if (!e.ask) throw e;
    res.status(409).json({ error: e.message, ask: e.ask });
  }
}, express.raw({ type: '*/*', limit: '25mb' }));
on('get', '/api/imports', 'money', (req) => listImports(['review', 'unidentified', 'duplicate', 'matched', 'ignored'].includes(req.query.status) ? req.query.status : 'review'));
on('get', '/api/imports/counts', 'money', () => all('SELECT status, count(*) AS n FROM raw_import GROUP BY status'));
on('get', '/api/imports/:id/waiting', 'money', (req) => waitingFor(id(req)));
on('post', '/api/imports/:id/resolve', 'money', (req) => {
  const ids = resolveImport(id(req), req.body, who(req));
  if (req.body.thank) for (const g of ids) later(thank(g));
});

// Money used
const MONTH = /^20\d\d-(?:0[1-9]|1[0-2])$/;
on('get', '/api/money', 'donors', () => ({
  ...funds(), trial: trial(), holdPercent: setting('rules').holdPercent, months: months(),
  sending: get("SELECT count(*) AS n FROM message m JOIN report r ON r.id = m.report_id WHERE r.kind = 'used' AND m.status = 'queued'").n,
}));
on('get', '/api/money/:month', 'donors', (req) => {
  const { month } = req.params;
  if (!MONTH.test(month)) throw new UserError('Please choose the month.');
  const { tell, hold, regular, silent } = usedAudience(month), approved = approvedMonths().find((m) => m.month === month), facts = monthFacts(month), first = tell[0] ?? hold[0];
  return {
    month, facts, tell: tell.length, hold: hold.length, regular, silent, cost: Math.round(tell.length * setting('messageCost') * 100), sample: first ? usedMessage(first.donationId, first.donorId).body : null, labels: LABELS, verdict: trial().verdict,
    sent: Object.fromEntries(all("SELECT m.status, count(*) AS n FROM message m JOIN report r ON r.id = m.report_id WHERE r.kind = 'used' AND r.cycle = ? GROUP BY m.status", month).map((m) => [m.status, m.n])),
    approved: approved ? { by: approved.decided_by, at: approved.decided_at, changed: JSON.stringify(approved.facts.causes) !== JSON.stringify(facts.causes) || JSON.stringify(approved.facts.centres) !== JSON.stringify(facts.centres) } : null,
    lines: all(`SELECT e.*, c.name AS centre, coalesce((SELECT sum(paise) FROM used WHERE expense_id = e.id), 0) AS covered FROM expense e LEFT JOIN centre c ON c.id = e.centre_id WHERE substr(e.spent_on, 1, 7) = ? ORDER BY e.status, e.amount_paise DESC, e.id LIMIT 50 OFFSET ?`, month, Math.max(0, Number(req.query.offset) || 0)),
  };
});
on('post', '/api/money/:month/tell', 'approve', (req) => tellUsed(req.params.month, req.body, who(req)));
on('get', '/api/expenses/:id', 'donors', (req) => usedBy(id(req)));
on('post', '/api/expenses/:id', 'money', (req) => correctExpense(id(req), req.body, who(req)));
on('post', '/api/wishes', 'money', (req) => saveWish(req.body.text, req.body.cause, who(req)));

// Field updates
const own = (req) => { // a coordinator only ever sees and changes their own centre
  const a = getActivity(id(req));
  if (!a || (req.staff.role === 'coordinator' && a.centre_id !== req.staff.centre_id)) throw new UserError('That update was not found.');
  return a;
};
const photosOf = (activityId, onlyApproved) => all(`SELECT id, consent, approved FROM media WHERE activity_id = ? AND consent != 'refused' AND (? = 0 OR approved = 1)`, activityId, onlyApproved ? 1 : 0).map((m) => ({ ...m, url: signLink(`/media/${m.id}`) }));
on('get', '/api/activities', 'updates', ({ staff, query }) => all(`SELECT a.*, c.name AS centre, s.name AS by FROM activity a LEFT JOIN centre c ON c.id = a.centre_id LEFT JOIN staff s ON s.id = a.staff_id
    WHERE a.status != 'void' AND (? IS NULL OR a.centre_id = ?) ORDER BY a.status = 'draft' DESC, a.concern IS NOT NULL DESC, a.date DESC, a.id DESC LIMIT 60 OFFSET ?`, staff.centre_id, staff.centre_id, Math.max(0, Number(query.offset) || 0))
  .map((a) => ({ ...a, photos: photosOf(a.id) })));
on('post', '/api/activities', 'updates', async ({ staff, body }) => {
  const centre = staff.role === 'coordinator' ? staff.centre_id : Number(body.centreId), text = clean(body.text, 2000);
  if (!get('SELECT 1 FROM centre WHERE id = ?', centre)) throw new UserError('Please choose a centre.');
  if (!text) throw new UserError('Please type what happened.');
  return newActivity(centre, staff.id, text);
});
on('post', '/api/activities/:id', 'updates', (req) => {
  const a = own(req), b = req.body, count = Number(b.child_count), type = clean(b.type, 60);
  if (a.status !== 'draft') throw new UserError('This update was already saved.');
  if (b.date && !/^\d{4}-\d\d-\d\d$/.test(b.date)) throw new UserError('Please choose a date.');
  setFields(a.id, { date: b.date || null, child_count: Number.isInteger(count) && count > 0 && count < 5000 ? count : null, ...(type ? withCause(type) : { type: null }), summary: clean(b.summary, 500) });
  return confirmActivity(a.id, who(req));
});
on('post', '/api/activities/:id/void', 'updates', (req) => {
  const a = own(req);
  if (a.status !== 'draft' && !can(req.staff, 'child')) throw new UserError('Only the admin can remove a saved update.');
  if (get("SELECT 1 FROM report r, json_each(r.facts, '$.records') x WHERE r.status = 'approved' AND json_extract(x.value, '$.id') = ?", a.id)) throw new UserError('A report already uses this update. Send a correction from the report instead.');
  run("UPDATE activity SET status = 'void' WHERE id = ?", a.id);
  audit(who(req), 'activity.void', `activity:${a.id}`);
});
on('post', '/api/activities/:id/clear', 'child', (req) => {
  const a = own(req);
  if (!clean(req.body.reason)) throw new UserError('Please say why this may be shown to donors.');
  run('UPDATE activity SET concern = NULL WHERE id = ?', a.id);
  audit(who(req), 'activity.clear', `activity:${a.id}`, { before: a.concern, reason: req.body.reason });
});
on('post', '/api/activities/:id/photo', 'updates', (req) => { const p = savePhoto(own(req).id, req.body); setPhotoConsent(p, String(req.query.consent), who(req)); }, express.raw({ type: '*/*', limit: '12mb' }));
on('post', '/api/media/:id', 'child', (req) => {
  if (req.body.consent) return setPhotoConsent(id(req), req.body.consent, who(req));
  const m = get('SELECT consent FROM media WHERE id = ?', id(req));
  if (req.body.approved && !['no child shown', 'recorded'].includes(m?.consent)) throw new UserError('This photo needs recorded consent first.');
  run('UPDATE media SET approved = ? WHERE id = ?', req.body.approved ? 1 : 0, id(req));
  audit(who(req), 'photo.approve', `photo:${id(req)}`, { approved: !!req.body.approved });
});

// Reports and appeals
on('get', '/api/reports', 'approve', ({ query }) => {
  const cycle = query.cycle || cycleOf(), cycles = [0, 92, 184, 276].map((d) => cycleOf(istDay(Date.now() - d * 864e5)));
  return {
    cycle, cycles: [...new Set(cycles)].map((c) => ({ id: c, name: cycleName(c) })),
    centres: [...all(`SELECT c.id, c.name, (SELECT count(*) FROM activity a WHERE a.centre_id = c.id AND a.status = 'confirmed' AND a.concern IS NULL AND a.date BETWEEN ? AND ?)
        + (SELECT count(*) FROM expense e WHERE e.centre_id = c.id AND e.status = 'counted' AND e.cause IS NOT NULL AND e.spent_on BETWEEN ? AND ?) AS records FROM centre c ORDER BY c.name`, ...cycleRange(cycle), ...cycleRange(cycle)), { id: null, name: 'All centres together', records: null }]
      .map((c) => ({ ...c, report: get("SELECT id, status, written_by FROM report WHERE kind = 'story' AND centre_id IS ? AND cycle = ? AND status != 'rejected' ORDER BY id DESC LIMIT 1", c.id, cycle) ?? null })),
    recent: all("SELECT r.id, r.kind, r.cycle, r.segment, r.cause, r.status, r.written_by, r.decided_by, r.created_at, c.name AS centre, (SELECT count(*) FROM message WHERE report_id = r.id) AS messages, (SELECT count(*) FROM message WHERE report_id = r.id AND status IN ('queued','paused')) AS waiting FROM report r LEFT JOIN centre c ON c.id = r.centre_id WHERE r.kind != 'used' ORDER BY r.status = 'draft' DESC, r.id DESC LIMIT 40"),
    purposes: Object.fromEntries(Object.entries(PURPOSE).map(([k, v]) => [k, { name: v.name, donors: get('SELECT count(*) AS n FROM score WHERE action = ?', k).n }])),
  };
});
const cycleRange = (c) => { const [y, q] = c.split('-Q').map(Number); return [`${y}-${String(q * 3 - 2).padStart(2, '0')}-01`, `${y}-${String(q * 3).padStart(2, '0')}-31`]; };
on('post', '/api/reports', 'approve', async (req) => ({ id: await draftReport(req.body.centreId, String(req.body.cycle), who(req)) }));
on('post', '/api/appeals', 'approve', async (req) => ({ id: await draftAppeal(req.body.purpose, req.body.cause, who(req)) }));
on('get', '/api/reports/:id', 'approve', (req) => {
  const r = getReport(id(req)), hidden = can(req.staff, 'child') ? null : childNames(r.centre_id); // others see child codes only, never names
  const to = r.status === 'draft' ? audience(r) : [], sample = to[0] ?? get('SELECT donor_id FROM message WHERE report_id = ? LIMIT 1', r.id)?.donor_id;
  return {
    ...r, facts: { ...r.facts, records: r.facts.records.map((x) => ({ ...x, raw_text: hidden ? redact(x.raw_text, hidden) : x.raw_text })) }, donors: to.length, cost: Math.round(to.length * setting('messageCost') * 100),
    photos: r.facts.photos?.map((p) => signLink(`/media/${p}`)) ?? [], sample: sample ? { donor: sample, ...personal(r, sample) } : null,
  };
});
on('post', '/api/reports/:id/edit', 'approve', (req) => editReport(id(req), req.body.sentences, who(req)));
on('post', '/api/reports/:id/decide', 'approve', (req) => decideReport(id(req), req.body, who(req)));
on('post', '/api/reports/:id/pause', 'approve', (req) => ({ changed: pauseReport(id(req), !!req.body.on, who(req)) }));
on('post', '/api/reports/:id/correct', 'approve', (req) => ({ told: correctReport(id(req), req.body.text, who(req)) }));
on('get', '/api/reports/:id/pdf', 'approve', async (req, res) => {
  const r = getReport(id(req)), d = get('SELECT id FROM donor WHERE id = ?', Number(req.query.donor));
  if (!d || r.kind !== 'story') throw new UserError('There is no donor to show this report for yet.');
  const pdf = await personalPdf(r, d.id);
  res.type('pdf').set({ 'Content-Disposition': `inline; filename="${pdf.name}"`, 'X-Frame-Options': 'SAMEORIGIN' }).send(pdf.data);
});

// Word documents
const sendFile = (req, res, f) => { audit(who(req), 'document.make', null, { file: f.name }); res.type(f.type).attachment(f.name).send(f.data); };
on('get', '/api/documents/use', 'donors', (req, res) => sendFile(req, res, utilisationReport(String(req.query.cycle || cycleOf()))));
on('get', '/api/documents/statement', 'donors', (req, res) => sendFile(req, res, statement(req.query.donor)));
on('get', '/api/documents/proposal', 'approve', async (req, res) => sendFile(req, res, await proposal(req.query)));

// News from the NGO's own website
on('get', '/api/news', 'approve', () => ({ items: news(), read: setting('websiteRead') }));
on('post', '/api/news/:id', 'approve', (req) => useNews(id(req), req.body, who(req)));
on('post', '/api/website', 'settings', (req) => readWebsite({ add: true }, who(req)));

// Insights and growth
on('get', '/api/insights', 'donors', () => insights());
const BACKTEST = fileURLToPath(new URL('../data/backtest.json', import.meta.url));
on('get', '/api/growth', 'donors', () => ({ segments: segments(), actions: ACTIONS, model: setting('model') ?? null, rules: setting('rules'), messageCost: setting('messageCost'), backtest: existsSync(BACKTEST) ? JSON.parse(readFileSync(BACKTEST, 'utf8')) : null }));
on('post', '/api/score', 'approve', () => ({ donors: scoreDonors() }));
on('post', '/api/rules', 'approve', (req) => {
  const before = setting('rules'), rules = Object.fromEntries(Object.keys(before).map((k) => [k, Number(req.body[k])]));
  if (Object.entries(rules).some(([k, v]) => (k === 'holdPercent' ? !(v >= 0 && v <= 50) : !(v > 0 && v < 5000)))) throw new UserError('Every limit must be a number above 0. The comparison group can be 0 to 50 of 100 donors.');
  if (rules.appealGapDays < 30) throw new UserError('Donors may be asked at most once in 30 days, so this limit cannot be lower.');
  saveSetting('rules', rules);
  audit(who(req), 'rules.change', null, { before, after: rules });
  return { donors: scoreDonors() };
});

// Settings
on('get', '/api/settings', 'settings', () => ({
  causes: setting('causes'), largeDonation: setting('largeDonation'), messageCost: setting('messageCost'), reportMinutesByHand: setting('reportMinutesByHand'), panReady: canStorePan(), remindCentres: setting('remindCentres'),
  prices: setting('prices'), websites: setting('websites'), websiteRead: setting('websiteRead'), heads: Object.entries(headCauses()).map(([code, cause]) => ({ code, name: HEADS[code][0], cause })),
  staff: all('SELECT s.id, s.login, s.name, s.role, s.phone, s.centre_id, s.active, s.totp_secret IS NOT NULL AS two_step, c.name AS centre FROM staff s LEFT JOIN centre c ON c.id = s.centre_id ORDER BY s.active DESC, s.name'),
  centres: all('SELECT * FROM centre ORDER BY name'), campaigns: all('SELECT p.*, c.name AS centre FROM campaign p LEFT JOIN centre c ON c.id = p.centre_id ORDER BY p.id DESC'),
  facts: all('SELECT * FROM fact ORDER BY id'), children: all("SELECT k.*, c.name AS centre, EXISTS (SELECT 1 FROM consent WHERE child_code = k.code AND purpose = 'child name and photo' AND withdrawn_at IS NULL) AS consent FROM child k JOIN centre c ON c.id = k.centre_id ORDER BY k.code"),
  audit: all('SELECT * FROM audit_log ORDER BY id DESC LIMIT 100'),
}));
const EDITABLE = ['causes', 'prices', 'largeDonation', 'messageCost', 'reportMinutesByHand', 'websites', 'heads', 'remindCentres'];
on('post', '/api/settings', 'settings', (req) => { // each card of the page sends only its own part
  const given = EDITABLE.filter((k) => req.body[k] !== undefined), b = { ...Object.fromEntries(EDITABLE.map((k) => [k, setting(k)])), ...req.body };
  const causes = [...new Set(b.causes.map((c) => clean(c, 24)).filter(Boolean))], minutes = b.reportMinutesByHand === null || b.reportMinutesByHand === '' ? null : Number(b.reportMinutesByHand);
  if (!causes.length || causes.length > 10 || !causes.some((c) => /needed most/i.test(c))) throw new UserError('Keep 1 to 10 causes, and always one with "needed most" for donors who are not sure.');
  const prices = Array.isArray(b.prices) ? Object.fromEntries(b.prices.filter((l) => clean(l)).map((l) => { const at = l.indexOf(':'); return [l.slice(0, at).trim(), clean(l.slice(at + 1), 160)]; })) : b.prices, odd = given.includes('prices') && Object.keys(prices).find((c) => !causes.includes(c) || !prices[c]);
  if (odd !== undefined && odd !== false) throw new UserError('Each example needs one of the causes above, a colon, and what an amount pays for.');
  const websites = [...new Set(b.websites.map((w) => clean(w, 100)?.replace(/\/+$/, '')).filter(Boolean))], bad = websites.find((w) => !feed(w, 'pages')), heads = Object.fromEntries(Object.entries(b.heads).filter(([k]) => HEADS[k]).map(([k, v]) => [k, clean(v) ?? null]));
  if (websites.length > 5 || bad) throw new UserError(bad ? `"${bad}" is not a web address that starts with https://.` : 'Up to 5 websites, please.');
  if (given.includes('heads') && Object.values(heads).some((c) => c !== null && !causes.includes(c))) throw new UserError('Every budget head needs one of the causes above, or none.');
  if (!(b.largeDonation >= 1000) || !(b.messageCost >= 0) || (minutes !== null && !(minutes > 0))) throw new UserError('Please check the numbers.');
  const next = { causes, prices, largeDonation: Number(b.largeDonation), messageCost: Number(b.messageCost), reportMinutesByHand: minutes, websites, heads, remindCentres: !!b.remindCentres };
  for (const k of given) saveSetting(k, next[k]);
  audit(who(req), 'settings.change', null, Object.fromEntries(given.map((k) => [k, next[k]])));
});
on('post', '/api/staff', 'settings', (req) => {
  const phone = normalPhone(req.body.phone);
  if (req.body.phone && !phone) throw new UserError('Please enter a valid phone number.');
  return { id: saveStaff({ ...req.body, phone, centreId: Number(req.body.centreId) || null }, who(req)) };
});
on('post', '/api/centres', 'settings', (req) => {
  const b = { ...(req.body.id && get('SELECT code, children FROM centre WHERE id = ?', Number(req.body.id))), ...req.body }, name = clean(b.name, 60), target = b.target ? toPaise(b.target) : null, code = b.code ? String(b.code).trim().padStart(4, '0') : null, children = b.children === '' || b.children == null ? null : Number(b.children);
  if (!name || (b.target && !target) || get('SELECT 1 FROM centre WHERE lower(name) = lower(?) AND id IS NOT ?', name, b.id ?? null)) throw new UserError('Please enter a new centre name and, if you like, a yearly target in rupees.');
  if (code && (!/^\d{4}$/.test(code) || get('SELECT 1 FROM centre WHERE code = ? AND id IS NOT ?', code, b.id ?? null))) throw new UserError('A centre code has four digits and belongs to one centre only.');
  if (children !== null && !(Number.isInteger(children) && children > 0 && children < 10000)) throw new UserError('Please check the number of children.');
  if (b.id) run('UPDATE centre SET name = ?, city = ?, target_paise = ?, code = ?, children = ? WHERE id = ?', name, clean(b.city), target, code, children, Number(b.id));
  else run('INSERT INTO centre(name, city, target_paise, code, children) VALUES (?,?,?,?,?)', name, clean(b.city), target, code, children);
  audit(who(req), 'centre.save', null, req.body);
});
on('post', '/api/campaigns', 'settings', (req) => {
  const b = req.body, name = clean(b.name, 80);
  if (!name || get('SELECT 1 FROM campaign WHERE lower(name) = lower(?)', name)) throw new UserError('Please enter a new campaign name.');
  run('INSERT INTO campaign(name, cause, centre_id, goal_paise, cost_paise, starts_on, ends_on) VALUES (?,?,?,?,?,?,?)', name, clean(b.cause), Number(b.centreId) || null, toPaise(b.goal ?? ''), toPaise(b.cost ?? '') ?? 0, clean(b.starts), clean(b.ends));
  audit(who(req), 'campaign.save', null, b);
});
on('post', '/api/facts', 'settings', (req) => {
  const b = req.body, [question, answer, source] = [clean(b.question, 72), clean(b.answer, 600), clean(b.source, 120)];
  if (b.remove) run('DELETE FROM fact WHERE id = ?', Number(b.remove));
  else if (!question || !answer || !source) throw new UserError('A verified answer needs a question, an answer and a source.');
  else if (b.id) run('UPDATE fact SET question = ?, answer = ?, source = ?, verified_by = ? WHERE id = ?', question, answer, source, b.verified ? who(req) : null, Number(b.id));
  else run('INSERT INTO fact(question, answer, source, verified_by) VALUES (?,?,?,?)', question, answer, source, b.verified ? who(req) : null);
  audit(who(req), 'fact.save', null, b);
});
on('post', '/api/children', 'child', (req) => {
  const b = req.body, code = clean(b.code, 20)?.toUpperCase(), name = clean(b.first_name, 40), proof = clean(b.proof, 200);
  if (!/^[A-Z0-9-]{3,20}$/.test(code ?? '') || !get('SELECT 1 FROM centre WHERE id = ?', Number(b.centreId))) throw new UserError('Please enter a child code (letters and numbers) and choose the centre.');
  if (name && !proof) throw new UserError('A first name may be stored only with recorded consent from the parent or guardian. Say where that consent is kept.');
  tx(() => {
    run('INSERT INTO child(code, first_name, centre_id) VALUES (?,?,?) ON CONFLICT(code) DO UPDATE SET first_name = excluded.first_name, centre_id = excluded.centre_id', code, name, Number(b.centreId));
    run("UPDATE consent SET withdrawn_at = datetime('now') WHERE child_code = ? AND withdrawn_at IS NULL", code);
    if (proof) run("INSERT INTO consent(child_code, purpose, proof) VALUES (?, 'child name and photo', ?)", code, proof);
    audit(who(req), 'child.save', `child:${code}`, { named: !!name, consent: !!proof });
  });
});

on('get', '/admin/poster', 'donors', async (_req, res) => {
  const url = env.PUBLIC_URL;
  if (!url) return res.status(400).send('Set PUBLIC_URL first (npm run demo sets it automatically).');
  const qr = await QRCode.toDataURL(url, { width: 900, margin: 1, errorCorrectionLevel: 'M' });
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Donation poster</title><link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/style.css"><style>@page{size:A4;margin:0}</style></head>
<body><p class="printbar"><button class="btn pri" onclick="print()">Print poster</button></p>
<main class="poster"><header><h1>${esc(ORG)}</h1>Scan to donate</header>
<div class="mid"><img src="${qr}" alt="QR code that opens the donate page">
<p>Open your phone camera and point it here</p>
<p class="mute">Your receipt comes on WhatsApp.</p></div>
<footer>${esc(url.replace(/^https?:\/\//, ''))}</footer></main></body></html>`);
});

app.use((err, _req, res, _next) => {
  if (err instanceof UserError) return res.status(400).json({ error: err.message });
  if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: err.type === 'entity.too.large' ? 'This file is too large.' : 'The request could not be read.' });
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});
