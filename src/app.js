// All web routes. Public pages and signed webhooks first, then the staff API, where every route names the permission it needs.
import express from 'express';
import QRCode from 'qrcode';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { all, get, run, tx, audit, addTask, setting, saveSetting, istDay, DEMO } from './db.js';
import { safeEq, openPan, canStorePan, signLink, checkLink, newTotpSecret, checkTotp } from './secure.js';
import { redact, niceDate } from './text.js';
import { markPaid, reject, requireContact, intentByToken, normalPhone, sealedPan, toPaise, upiLink, rupees, inWords, clean, UserError } from './payments.js';
import { recordCredit } from './imports.js';
import { requestPayment, checkPayment, verifyWebhook, applyEvent, razorpayOn, razorpayTest } from './razorpay.js';
import { wa, cloudOn, cloudWebhook, verifyMeta } from './whatsapp.js';
import { thank, thankAll, tellFailed, tellRefund, notifyAdmin } from './chat.js';
import { emailOn } from './outbox.js';
import { addDonor, setConsent, stopOutreach, resumeOutreach, mergeDonors, undoMerge, correctDonation, receiveCash, yearList } from './donors.js';
import { FIND, searchPeople, theDonor, onePerson, savePerson, erasePerson } from './people.js';
import { cards, everyCard, answer, doneAlone, takeBack, forgetCards, soon, writeTo, addNote } from './cards.js';
import { say, saveCash, drop } from './box.js';
import { EXAMPLES, worked, lastDays } from './ask.js';
import { suggestions } from './suggest.js';
import { childNames, MEDIA_DIR } from './activities.js';
import { LABELS, HEADS, headCauses, donationToken } from './ledger.js';
import { usedAudience, usedMessage, monthFacts, approvedMonths, correctExpense, usedBy } from './notice.js';
import { readWebsite, feed } from './website.js';
import { allLeads } from './leads.js';
import { startMonthly, promise } from './dues.js';
import { liveGroups, saveGroups } from './groups.js';
import { utilisationReport, quarterSlides, statement, proposal, cashLog, donorCopy } from './documents.js';
import { esc, donationPage, fundsPage, donationLine, saveTax, saveOwnBirthday } from './pages.js';
import { purposeName, cycleOf, lastCycle, cycleName, draftReport, getReport, editReport, decideReport, pauseReport, correctReport, audience, personal, personalPdf, prepareQuarter, quarterParts, sources } from './reports.js';
import { instagramState } from './instagram.js';
import { goingOut, stopOne, sendNow, goesAlone } from './autopilot.js';
import { login, logout, need, can, abilities, saveStaff } from './auth.js';
import { alerts, parseBankAlert, looksLikeCredit, verifySmsSignature, isBankSender, phoneSilentMinutes, broken } from './alerts.js';
import { ai } from './ai.js';

const env = process.env, ORG = env.ORG_NAME || 'UPAY';
const page = (name) => fileURLToPath(new URL(`../public/${name}`, import.meta.url));
const istTime = (utc) => new Date(utc.replace(' ', 'T') + 'Z').toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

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
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', ...(env.PUBLIC_URL?.startsWith('https://') && { 'Strict-Transport-Security': 'max-age=31536000' }),
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'",
  });
  next();
});

// ---------- Public: no login ----------
app.get('/', (_req, res) => res.sendFile(page('index.html')));
app.get(['/donate', '/p/:token'], (_req, res) => res.sendFile(page('donate.html')));
app.get(['/style.css', '/icon.svg', '/start.css', '/start.js'], (req, res) => res.sendFile(page(req.path.slice(1))));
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
    if (paid) { soon(thank(paid)); i = intentByToken(req.params.token); }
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
app.post('/api/donation/:token/birthday', rateLimit(20), express.json({ limit: '2kb' }), (req, res) => { saveOwnBirthday(req.params.token, req.body ?? {}); res.json({ ok: true }); });
app.post('/api/donation/:token/tax', rateLimit(20), express.json({ limit: '2kb' }), (req, res) => { saveTax(req.params.token, req.body ?? {}); res.json({ ok: true }); });
app.get('/funds', (req, res) => res.send(fundsPage(req.query.month)));

// Private photos: the link itself is the key. It is signed and stops working after 30 minutes.
app.get('/media/:id', (req, res) => {
  const m = checkLink(req.path, req.query.exp, req.query.sig) && get("SELECT * FROM media WHERE id = ? AND consent != 'refused'", Number(req.params.id));
  if (!m || !existsSync(join(MEDIA_DIR, m.file))) return res.status(404).send('This link has expired.');
  res.set('Cache-Control', 'private, max-age=1800').type(m.mime).send(readFileSync(join(MEDIA_DIR, m.file)));
});

app.get('/bill/:id', (req, res) => {
  const b = checkLink(req.path, req.query.exp, req.query.sig) && get('SELECT file, mime FROM bill WHERE id = ? AND file IS NOT NULL', Number(req.params.id));
  if (!b || !existsSync(join(MEDIA_DIR, b.file))) return res.status(404).send('This link has expired.');
  res.set('Cache-Control', 'private, max-age=1800').type(b.mime).send(readFileSync(join(MEDIA_DIR, b.file)));
});

// ---------- Machines: every message is checked against its signature on the raw body ----------
const raw = (limit) => express.text({ type: '*/*', limit });
async function handleCredit(c, by) {
  const r = recordCredit(c, by);
  soon(thankAll(r.paid));
  return { status: r.status, receipt_no: r.paid.length ? get('SELECT receipt_no FROM donation WHERE id = ?', r.paid[0]).receipt_no : null };
}

app.post('/api/razorpay/webhook', raw('256kb'), (req, res) => {
  if (!verifyWebhook(String(req.body || ''), req.get('x-razorpay-signature'))) return res.sendStatus(401);
  const out = applyEvent(JSON.parse(req.body));
  if (out.paid) soon(thank(out.paid));
  if (out.failed) soon(tellFailed(out.failed));
  if (out.refunded) soon(tellRefund(out.refunded));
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
  soon(cloudWebhook(JSON.parse(req.body)));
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
      soon(notifyAdmin('A bank SMS looked like a payment but could not be read. It is a question on the Today page now.'));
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
  if (method === 'post') forgetCards(!/^\/api\/(?:cards|say|cash|undo|outgoing)\b/.test(path));
  if (!res.headersSent) res.json(out ?? { ok: true });
});
const who = (req) => req.staff.login, id = (req) => Number(req.params.id);

on('get', '/api/me', null, ({ staff }) => ({
  name: staff.name, login: staff.login, role: staff.role, can: abilities(staff), org: ORG, demo: DEMO, twoStep: !!staff.totp_secret, causes: setting('causes'), today: istDay(), examples: can(staff, 'donors') ? EXAMPLES : [],
  centres: all('SELECT id, name FROM centre WHERE ? IS NULL OR id = ? ORDER BY name', staff.centre_id, staff.centre_id), lists: Object.entries(FIND).map(([key, [name]]) => [key, name]),
}));
on('post', '/api/me/two-step', null, async ({ staff, body }) => {
  if (!body.code) { // step 1: show a new secret; it is stored only after a code from the app proves it works
    const secret = newTotpSecret();
    return { secret, qr: await QRCode.toDataURL(`otpauth://totp/${encodeURIComponent(ORG)}:${encodeURIComponent(staff.login)}?secret=${secret}&issuer=${encodeURIComponent(ORG)}`, { width: 300, margin: 2 }) };
  }
  if (!/^[A-Z2-7]{32}$/.test(body.secret ?? '') || !checkTotp(body.secret, String(body.code))) throw new UserError('That code is not right. Please try again.');
  run('UPDATE staff SET totp_secret = ? WHERE id = ?', body.secret, staff.id);
  audit(staff.login, 'staff.two_step', `staff:${staff.id}`);
});

// Today: one question at a time, what happened without staff, and one box for everything else
function troubles(staff) {
  const silent = env.SMS_WEBHOOK_KEY && can(staff, 'money') ? phoneSilentMinutes() : 0;
  return [
    env.WHATSAPP !== 'off' && cloudOn() && wa.status === 'error' && can(staff, 'donors') && { text: 'WhatsApp does not answer or refuses our key, so messages may not go out. I try again every five minutes.' },
    env.WHATSAPP !== 'off' && !cloudOn() && wa.status !== 'connected' && can(staff, 'donors') && { text: 'WhatsApp is not linked, so no message goes out.', go: can(staff, 'settings') ? 'settings' : undefined },
    silent > 15 && { text: `The phone that passes on the bank’s SMS ${Number.isFinite(silent) ? `has been silent for ${silent < 120 ? `${Math.round(silent)} minutes` : `${Math.round(silent / 60)} hours`}` : 'has not answered yet'}. Please check that it is on and online.` },
    ...(can(staff, 'settings') ? [...broken].filter(([, b]) => b.told).map(([name]) => ({ text: `The job “${name}” keeps failing. The log of the server says why.` })) : []),
  ].filter(Boolean);
}
on('get', '/api/today', null, ({ staff }) => ({
  cards: cards(staff), done: doneAlone(staff), problems: troubles(staff), next: can(staff, 'approve') ? goingOut() : null, worked: can(staff, 'approve') ? worked() : null, suggestions: can(staff, 'approve') ? suggestions(cards(staff)) : null, days: can(staff, 'donors') ? lastDays() : null,
  today: can(staff, 'donors') ? get("SELECT count(*) AS donations, coalesce(sum(paise), 0) AS paise FROM received_donation WHERE received_at >= ? AND date(received_at, '+330 minutes') = ?", istDay(Date.now() - 864e5), istDay()) : null, // the first condition only lets the index help
}));
on('post', '/api/cards/:id', null, (req) => answer(req.params.id, String(req.body.choice ?? ''), req.body, req.staff));
on('post', '/api/outgoing/:id/stop', 'approve', (req) => stopOne(id(req), who(req)));
on('post', '/api/outgoing/:id/send', 'approve', (req) => sendNow(id(req), who(req)));
on('post', '/api/undo/:id', 'money', (req) => takeBack(id(req), who(req)));
on('post', '/api/say', null, (req) => say(req.body.text, req.staff));
on('post', '/api/cash', null, (req) => saveCash(req.body, req.staff));
on('post', '/api/drop', null, (req) => drop(req.body, req.query, req.staff), express.raw({ type: '*/*', limit: '60mb' }));

// People
on('get', '/api/donors', 'donors', ({ query }) => searchPeople(query));
on('post', '/api/donors', 'donors', (req) => ({ id: addDonor(req.body, who(req)) }));
on('get', '/api/donors/:id', 'donors', (req) => onePerson(id(req)));
on('post', '/api/donors/:id', 'donors', (req) => savePerson(id(req), req.body, who(req)));
on('get', '/api/donors/:id/pan', 'pan', (req) => { const d = theDonor(id(req)); audit(who(req), 'pan.view', `donor:${d.id}`); return { pan: openPan(d.pan_enc) }; });
on('post', '/api/donors/:id/pan', 'pan', (req) => { const d = theDonor(id(req)); run('UPDATE donor SET pan_enc = ? WHERE id = ?', sealedPan(req.body.pan), d.id); audit(who(req), 'pan.change', `donor:${d.id}`); });
on('post', '/api/donors/:id/consent', 'donors', (req) => {
  const d = theDonor(id(req)), proof = clean(req.body.proof, 200);
  if (!proof) throw new UserError('Please say how and when they agreed, for example "phone call, 24 Dec".');
  if (d.opted_out_at && (req.body.updates || req.body.appeals)) resumeOutreach(d.id, `${who(req)}: ${proof}`, who(req));
  setConsent(d.id, { updates: !!req.body.updates, appeals: !!req.body.appeals }, `${who(req)}: ${proof}`);
  audit(who(req), 'donor.consent', `donor:${d.id}`, req.body);
});
on('post', '/api/donors/:id/stop', 'donors', (req) => stopOutreach(theDonor(id(req)).id, 'Asked staff to stop', who(req)));
on('post', '/api/donors/:id/message', 'donors', (req) => writeTo(theDonor(id(req)).id, req.body.text, who(req)));
on('post', '/api/donors/:id/note', 'donors', (req) => addNote({ donorId: theDonor(id(req)).id }, req.body.text, who(req)));
on('post', '/api/donors/:id/erase', 'settings', (req) => erasePerson(id(req), req.body.reason, who(req)));
on('get', '/api/donors/:id/copy', 'settings', (req, res) => sendFile(req, res, donorCopy(theDonor(id(req)).id)));
on('post', '/api/donors/:id/promise', 'donors', (req) => promise(theDonor(id(req)).id, { paise: toPaise(req.body.amount ?? ''), on: req.body.on }, who(req)));
on('post', '/api/donors/:id/monthly', 'donors', (req) => {
  const d = theDonor(id(req)), paise = toPaise(req.body.amount ?? ''), status = ['active', 'failed', 'cancelled'].includes(req.body.status) ? req.body.status : null;
  if (!status || (!paise && !req.body.subscription)) throw new UserError('Please enter the monthly amount.');
  if (req.body.subscription) run('UPDATE subscription SET status = ? WHERE id = ? AND donor_id = ?', status, Number(req.body.subscription), d.id);
  else startMonthly(d.id, paise, who(req));
  if (status !== 'active') addTask('Monthly giving stopped', d.id, `The monthly donation is ${status}. Tell them politely and offer to restart, without pressure`);
  audit(who(req), 'donor.monthly', `donor:${d.id}`, req.body);
});
on('post', '/api/donors/:id/sponsor', 'child', (req) => {
  const d = theDonor(id(req));
  if (req.body.end) {
    run('UPDATE sponsorship SET ended_on = ? WHERE id = ? AND donor_id = ?', istDay(), Number(req.body.end), d.id);
    addTask('Sponsorship ended', d.id, 'Write to the donor personally, and ask how they would like the remaining support to be used');
  } else {
    if (!get('SELECT 1 FROM child WHERE code = ?', String(req.body.code ?? ''))) throw new UserError('There is no child with this code.');
    run('INSERT INTO sponsorship(donor_id, child_code, started_on) VALUES (?,?,?)', d.id, req.body.code, istDay());
  }
  audit(who(req), 'donor.sponsor', `donor:${d.id}`, req.body);
});
on('post', '/api/merge', 'donors', (req) => ({ id: mergeDonors(req.body.from, req.body.to, who(req)) }));
on('post', '/api/merges/:id/undo', 'donors', (req) => undoMerge(id(req), who(req)));
on('post', '/api/intents/:id/paid', 'money', (req) => {
  const paid = markPaid(id(req), { ref: clean(req.body.ref, 60), by: who(req) });
  if (!paid) throw new UserError('This request is already paid or was rejected.');
  soon(thank(paid));
});
on('post', '/api/intents/:id/reject', 'money', (req) => { if (!reject(id(req), who(req))) throw new UserError('This request is already paid.'); });
on('post', '/api/donations/:id/correct', 'money', (req) => ({ id: correctDonation(id(req), req.body, who(req)) }));
on('post', '/api/donations/:id/receive', 'money', (req) => { soon(thankAll(receiveCash([id(req)], req.body.reason, who(req)))); }); // cash counted by the office without a bank entry

// Files made from the records
const cell = (v) => { const s = String(v ?? ''); return `"${(/^[=+@\t\r-]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; }; // a leading = would run as a formula in Excel
const sendCsv = (res, name, cols, rows) => res.type('csv').attachment(name).send('\uFEFF' + [cols, ...rows].map((r) => r.map(cell).join(',')).join('\r\n'));
const sendFile = (req, res, f) => { audit(who(req), 'document.make', null, { file: f.name }); res.type(f.type).attachment(f.name).send(f.data); };
const DAY = /^20\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/, MONTH = /^20\d\d-(?:0[1-9]|1[0-2])$/;
on('get', '/api/export/donations.csv', 'money', (req, res) => {
  const { from, to } = req.query;
  if (!DAY.test(from) || !DAY.test(to)) throw new UserError('Please choose the first and the last day.');
  audit(who(req), 'donations.export', null, { from, to });
  sendCsv(res, `donations-${from}-to-${to}.csv`, ['Day', 'Name', 'Phone', 'Email', 'Amount', 'Refunded', 'Status', 'Paid by', 'Came through', 'Cause', 'Centre', 'Campaign', 'Receipt', 'Bank or payment number', 'Payer in the bank', 'Collected by', 'Note'],
    all(`SELECT date(g.received_at, '+330 minutes') AS day, r.name, r.phone, r.email, g.amount_paise, g.refunded_paise, g.status, g.method, g.channel, g.cause, c.name AS centre, p.name AS campaign, g.receipt_no, g.gateway_id, g.payer_name, g.deposited_by, g.note
      FROM donation g JOIN donor d ON d.id = g.donor_id JOIN donor r ON r.id = coalesce(d.merged_into, d.id) LEFT JOIN centre c ON c.id = g.centre_id LEFT JOIN campaign p ON p.id = g.campaign_id WHERE date(g.received_at, '+330 minutes') BETWEEN ? AND ? ORDER BY g.received_at, g.id`, from, to)
      .map((g) => Object.entries(g).map(([k, v]) => (k.endsWith('_paise') ? rupees(v) : v))));
});
on('get', '/api/export/year.csv', 'pan', (req, res) => {
  const year = Number(req.query.from);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new UserError('Please choose a financial year.');
  audit(who(req), 'pan.export', `year:${year}`);
  sendCsv(res, `donors-${year}-${year + 1}.csv`, ['Donor number', 'Name', 'PAN', 'Address', 'City', 'Way of paying', 'Donations', 'Amount in rupees', 'Please check'], yearList(year));
});
on('get', '/api/documents/cash', 'money', (req, res) => sendFile(req, res, cashLog(String(req.query.month))));
on('get', '/api/documents/use', 'donors', (req, res) => sendFile(req, res, utilisationReport(String(req.query.cycle || cycleOf()))));
on('get', '/api/documents/slides', 'approve', (req, res) => sendFile(req, res, quarterSlides(String(req.query.cycle || lastCycle()))));
on('get', '/api/documents/statement', 'donors', (req, res) => sendFile(req, res, statement(req.query.donor)));
on('get', '/api/documents/proposal', 'approve', async (req, res) => sendFile(req, res, await proposal(req.query)));

// What a month's expense sheet says: read before it is published, and corrected line by line
on('get', '/api/money/:month', 'donors', (req) => {
  const { month } = req.params;
  if (!MONTH.test(month)) throw new UserError('Please choose the month.');
  const { tell, regular, silent } = usedAudience(month), approved = approvedMonths().find((m) => m.month === month), facts = monthFacts(month);
  return {
    month, facts, tell: tell.length, regular, silent, sample: tell[0] ? usedMessage(tell[0].donationId, tell[0].donorId).body : null, labels: LABELS, ...cardFor(req.staff, `used:${month}`),
    approved: approved ? { by: approved.decided_by, at: approved.decided_at, changed: approved.facts.paise !== facts.paise } : null,
    lines: all(`SELECT e.*, c.name AS centre FROM expense e LEFT JOIN centre c ON c.id = e.centre_id WHERE substr(e.spent_on, 1, 7) = ? ORDER BY e.status, e.amount_paise DESC, e.id LIMIT 50 OFFSET ?`, month, Math.max(0, Number(req.query.offset) || 0)),
  };
});
on('get', '/api/expenses/:id', 'donors', (req) => usedBy(id(req)));
on('post', '/api/expenses/:id', 'money', (req) => correctExpense(id(req), req.body, who(req)));

// Reports
const TOLD = '(SELECT count(*) FROM message WHERE report_id = r.id) AS messages';
on('get', '/api/reports', 'approve', ({ staff }) => ({
  quarters: [...new Set([0, 92, 184, 276].map((d) => cycleOf(istDay(Date.now() - d * 864e5))))].map((cycle) => {
    const texts = all(`SELECT r.status, ${TOLD} FROM report r WHERE r.id IN (SELECT max(id) FROM report WHERE kind = 'story' AND cycle = ? GROUP BY centre_id)`, cycle);
    return { cycle, name: cycleName(cycle), over: cycle < cycleOf(), open: texts.filter((r) => r.status === 'draft').length, sent: texts.reduce((n, r) => n + r.messages, 0), alone: cardFor(staff, `quarter:${cycle}`).alone };
  }),
  requests: all(`SELECT r.id, r.segment, r.status, r.decided_by, r.created_at, ${TOLD}, (SELECT count(*) FROM message WHERE report_id = r.id AND status IN ('queued','paused')) AS waiting FROM report r WHERE r.kind = 'appeal' AND r.status != 'draft' ORDER BY r.id DESC LIMIT 20`).map(({ segment, ...r }) => ({ ...r, name: purposeName(segment) })),
}));
// One quarter: every text that goes to donors, where each sentence comes from, and what one approval sends
// The question of one page, or alone: true when the autopilot takes care of it.
const cardFor = (staff, name) => { const c = everyCard(staff).find((x) => x.id === name) ?? null, alone = !!c && goesAlone(c); return { card: alone ? null : c, alone }; };
const cameFrom = (f) => ({ url: f.source_url, text: f.source_url ? `our ${/instagram\.com\//.test(f.source_url) ? 'Instagram' : 'website'}, ${niceDate(f.date)}` : f.id < 0 ? f.raw_text.replace(/^Added/, 'added') : `${f.source ?? 'the coordinator'}, ${niceDate(f.date)}` });
on('get', '/api/quarter/:cycle', 'approve', ({ params: { cycle }, staff }) => ({
  cycle, name: cycleName(cycle), over: cycle < cycleOf(), read: sources(cycle), ...cardFor(staff, `quarter:${cycle}`),
  parts: quarterParts(cycle).map((r) => ({ id: r.id, centre: r.centre, status: r.status, by: r.decided_by, ai: r.written_by === 'AI', donors: r.status === 'draft' ? r.to.length : Object.values(r.messages).reduce((a, b) => a + b, 0),
    sentences: r.sentences.map((s, i) => ({ ...s, problems: r.problems[i], from: r.facts.records.filter((f) => s.sources.includes(f.id)).map(cameFrom) })) })),
}));
on('post', '/api/quarter/:cycle', 'approve', ({ params: { cycle } }) => { cycleName(cycle); return prepareQuarter(cycle, false); }); // write it now instead of waiting for the night
on('post', '/api/reports', 'approve', async (req) => ({ id: await draftReport(req.body.centreId, String(req.body.cycle), who(req)) }));
on('get', '/api/reports/:id', 'approve', (req) => {
  const r = getReport(id(req)), hidden = can(req.staff, 'child') ? null : childNames(r.centre_id); // others see child codes only, never names
  const to = r.status === 'draft' ? audience(r) : [], sample = to[0] ?? get('SELECT donor_id FROM message WHERE report_id = ? LIMIT 1', r.id)?.donor_id;
  return {
    ...r, facts: { ...r.facts, records: r.facts.records.map((x) => ({ ...x, raw_text: hidden ? redact(x.raw_text, hidden) : x.raw_text })) }, donors: to.length,
    photos: r.facts.photos?.map((p) => signLink(`/media/${p}`)) ?? [], sample: sample ? { donor: sample, ...personal(r, sample) } : null,
  };
});
on('post', '/api/reports/:id/edit', 'approve', (req) => editReport(id(req), req.body.sentences, who(req)));
on('post', '/api/reports/:id/decide', 'approve', (req) => decideReport(id(req), { approve: req.body.approve, note: req.body.note, namesChecked: req.body.namesChecked }, who(req)));
on('post', '/api/reports/:id/pause', 'approve', (req) => ({ changed: pauseReport(id(req), !!req.body.on, who(req)) }));
on('post', '/api/reports/:id/correct', 'approve', (req) => ({ told: correctReport(id(req), req.body.text, who(req)) }));
on('get', '/api/reports/:id/pdf', 'approve', async (req, res) => {
  const r = getReport(id(req)), d = get('SELECT id FROM donor WHERE id = ?', Number(req.query.donor));
  if (!d || r.kind !== 'story') throw new UserError('There is no donor to show this report for yet.');
  const pdf = await personalPdf(r, d.id);
  res.type('pdf').set({ 'Content-Disposition': `inline; filename="${pdf.name}"`, 'X-Frame-Options': 'SAMEORIGIN' }).send(pdf.data);
});
on('post', '/api/activities/:id/void', 'child', (req) => { // a fact that turned out wrong
  if (get("SELECT 1 FROM report r, json_each(r.facts, '$.records') x WHERE r.status = 'approved' AND json_extract(x.value, '$.id') = ?", id(req))) throw new UserError('A report already uses this. Send a correction from the report instead.');
  run("UPDATE activity SET status = 'void' WHERE id = ?", id(req));
  audit(who(req), 'activity.void', `activity:${id(req)}`);
});

// Settings, for the admin only
on('get', '/api/settings', 'settings', async () => ({
  status: {
    whatsapp: { mode: cloudOn() ? 'Cloud API' : 'Linked number', status: wa.status, number: wa.number, qr: wa.qr ? await QRCode.toDataURL(wa.qr, { width: 300, margin: 2 }) : null },
    razorpay: razorpayOn() ? (razorpayTest() ? 'Test mode' : 'Live') : null, ai: ai.on ? ai.used : null, email: emailOn(), sms: env.SMS_WEBHOOK_KEY ? { ...alerts.sms, silent: Math.round(phoneSilentMinutes()) } : null, publicUrl: env.PUBLIC_URL || null,
  },
  groups: Object.values(setting('groups')).map((g) => g.name), paperToAI: setting('paperToAI'), autopilot: setting('autopilot'), instagram: instagramState(),
  causes: setting('causes'), largeDonation: setting('largeDonation'), memberFee: setting('memberFee'), panReady: canStorePan(), remindCentres: setting('remindCentres'),
  prices: setting('prices'), websites: setting('websites'), websiteRead: setting('websiteRead'), heads: Object.entries(headCauses()).map(([code, cause]) => ({ code, name: HEADS[code][0], cause })),
  staff: all('SELECT s.id, s.login, s.name, s.role, s.phone, s.centre_id, s.active, s.totp_secret IS NOT NULL AS two_step, c.name AS centre FROM staff s LEFT JOIN centre c ON c.id = s.centre_id ORDER BY s.active DESC, s.name'),
  centres: all('SELECT * FROM centre ORDER BY name'), campaigns: all('SELECT p.*, c.name AS centre FROM campaign p LEFT JOIN centre c ON c.id = p.centre_id ORDER BY p.id DESC'),
  facts: all('SELECT * FROM fact ORDER BY id'), children: all("SELECT k.*, c.name AS centre, EXISTS (SELECT 1 FROM consent WHERE child_code = k.code AND purpose = 'child name and photo' AND withdrawn_at IS NULL) AS consent FROM child k JOIN centre c ON c.id = k.centre_id ORDER BY k.code"),
  audit: all('SELECT * FROM audit_log ORDER BY id DESC LIMIT 100'),
}));
const EDITABLE = ['causes', 'prices', 'largeDonation', 'websites', 'heads', 'remindCentres', 'paperToAI', 'autopilot', 'memberFee'];
on('post', '/api/settings', 'settings', (req) => { // each card of the page sends only its own part
  const given = EDITABLE.filter((k) => req.body[k] !== undefined), b = { ...Object.fromEntries(EDITABLE.map((k) => [k, setting(k)])), ...req.body };
  const causes = [...new Set(b.causes.map((c) => clean(c, 24)).filter(Boolean))];
  if (!causes.length || causes.length > 10 || !causes.some((c) => /needed most/i.test(c))) throw new UserError('Keep 1 to 10 causes, and always one with "needed most" for donors who are not sure.');
  const prices = Array.isArray(b.prices) ? Object.fromEntries(b.prices.filter((l) => clean(l)).map((l) => { const at = l.indexOf(':'); return [l.slice(0, at).trim(), clean(l.slice(at + 1), 160)]; })) : b.prices, odd = given.includes('prices') && Object.keys(prices).find((c) => !causes.includes(c) || !prices[c]);
  if (odd !== undefined && odd !== false) throw new UserError('Each example needs one of the causes above, a colon, and what an amount pays for.');
  const websites = [...new Set(b.websites.map((w) => clean(w, 100)?.replace(/\/+$/, '')).filter(Boolean))], bad = websites.find((w) => !feed(w, 'pages')), heads = Object.fromEntries(Object.entries(b.heads).filter(([k]) => HEADS[k]).map(([k, v]) => [k, clean(v) ?? null]));
  if (websites.length > 5 || bad) throw new UserError(bad ? `"${bad}" is not a web address that starts with https://.` : 'Up to 5 websites, please.');
  if (given.includes('heads') && Object.values(heads).some((c) => c !== null && !causes.includes(c))) throw new UserError('Every budget head needs one of the causes above, or none.');
  if (![b.memberFee?.general, b.memberFee?.life].every((n) => Number.isInteger(Number(n)) && n >= 0 && n < 1e6)) throw new UserError('Please enter the member fees in whole rupees. 0 means that nobody is asked.');
  if (!(b.largeDonation >= 1000)) throw new UserError('A large donation starts at 1,000 rupees or more.');
  const next = { causes, prices, largeDonation: Number(b.largeDonation), websites, heads, remindCentres: !!b.remindCentres, paperToAI: !!b.paperToAI, autopilot: !!b.autopilot, memberFee: { general: Number(b.memberFee.general), life: Number(b.memberFee.life) } };
  for (const k of given) saveSetting(k, next[k]);
  audit(who(req), 'settings.change', null, Object.fromEntries(given.map((k) => [k, next[k]])));
});
on('post', '/api/website', 'settings', async (req) => { const out = await readWebsite({ add: true }, who(req)); await prepareQuarter(undefined, false); return out; });
on('get', '/api/leads', 'approve', allLeads);
on('get', '/api/groups', 'settings', () => liveGroups());
on('post', '/api/groups', 'settings', (req) => saveGroups(req.body.groups, who(req)));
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
  const url = env.PUBLIC_URL && `${env.PUBLIC_URL}/donate`;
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
  if (err instanceof UserError) return res.status(err.ask ? 409 : 400).json({ error: err.message, ask: err.ask, guess: err.guess });
  if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: err.type === 'entity.too.large' ? 'This file is too large.' : 'The request could not be read.' });
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});
