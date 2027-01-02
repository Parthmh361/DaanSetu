import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHmac } from 'node:crypto';

const MEDIA_DIR = fileURLToPath(new URL('../.tmp/app-test', import.meta.url));
Object.assign(process.env, {
  DB_PATH: ':memory:', MEDIA_DIR, UPI_VPA: 'ngo@bank', PAN_KEY: 'ab'.repeat(32), PUBLIC_URL: 'https://donate.example.org', ORG_NAME: 'UPAY', ORG_80G_NO: 'TEST80G',
  RAZORPAY_WEBHOOK_SECRET: 'rzp', WHATSAPP_APP_SECRET: 'meta', WHATSAPP_VERIFY_TOKEN: 'hello', SMS_WEBHOOK_KEY: 'sms', BANK_SMS_SENDERS: 'CENTBK', ALERT_WORKER_SECRET: 'worker',
});
const { app } = await import('../src/app.js');
const { get, run, istDay, saveSetting } = await import('../src/db.js');
const { transport } = await import('../src/whatsapp.js');
const { ensureAdmin, saveStaff } = await import('../src/auth.js');
const { totp, openPan } = await import('../src/secure.js');
const sent = [];
transport.send = async (to, msg) => { sent.push(msg.text); return { id: `m-${sent.length}` }; };
const server = app.listen(0), base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.close(); rmSync(MEDIA_DIR, { recursive: true, force: true }); });

const call = async (path, { cookie, body, method = body === undefined ? 'GET' : 'POST', headers = {} } = {}) => {
  const text = typeof body === 'string' || body instanceof Uint8Array;
  const r = await fetch(base + path, { method, redirect: 'manual', headers: { ...(cookie && { cookie }), ...(body !== undefined && !text && { 'content-type': 'application/json' }), ...(body instanceof Uint8Array && { 'content-type': 'image/jpeg' }), ...headers }, body: body === undefined || text ? body : JSON.stringify(body) });
  const raw = await r.text();
  let data = raw;
  try { data = JSON.parse(raw); } catch {}
  return { status: r.status, data, headers: r.headers };
};
const signIn = async (login, password, code) => { const r = await call('/api/login', { body: { login, password, code } }); return { ...r, cookie: r.headers.get('set-cookie')?.split(';')[0] }; };

ensureAdmin('admin-password');
const [nagpur, pune] = ['Nagpur', 'Pune'].map((n) => Number(run('INSERT INTO centre(name) VALUES (?)', n).lastInsertRowid));
for (const [login, role, centreId] of [['fund', 'fundraising'], ['accounts', 'accounts'], ['sunita', 'coordinator', nagpur], ['imran', 'coordinator', pune]]) saveStaff({ login, name: login, role, centreId, password: 'long-password' }, 'test');
const as = { admin: (await signIn('admin', 'admin-password')).cookie };
for (const who of ['fund', 'accounts', 'sunita', 'imran']) as[who] = (await signIn(who, 'long-password')).cookie;
const api = async (who, path, body, more) => { const r = await call(path, { cookie: as[who], body, ...more }); assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.data)}`); return r.data; };

saveSetting('autopilot', false); // here staff decide everything themselves

test('every staff route refuses a visitor who is not signed in', async () => {
  const open = ['/api/config', '/api/donate', '/api/donate/:token', '/api/donate/:token/pan', '/api/login', '/api/logout', '/api/razorpay/webhook', '/api/whatsapp/webhook', '/api/sms-webhook', '/api/bank-alert', '/api/donation/:token/tax', '/api/donation/:token/birthday'];
  const routes = app.router.stack.filter((l) => l.route).flatMap((l) => [l.route.path].flat().map((path) => ({ path, method: Object.keys(l.route.methods)[0].toUpperCase() }))).filter((r) => /^\/(api|admin\/)/.test(r.path) && !open.includes(r.path));
  assert.ok(routes.length > 50);
  for (const { path, method } of routes) assert.equal((await call(path.replace(/:\w+/g, '1'), { method, ...(method === 'POST' && { body: {} }) })).status, 401, `${method} ${path}`);
});

test('each role reaches only its own pages', async () => {
  const everybody = ['admin', 'fund', 'accounts', 'sunita'], office = ['admin', 'fund', 'accounts'], range = '?from=2026-01-01&to=2026-12-31';
  const allowed = {
    '/api/today': everybody, '/api/me': everybody, '/api/donors': office, '/api/documents/use': office, '/api/money/2026-12': office, '/api/expenses/1': office,
    [`/api/export/donations.csv${range}`]: ['admin', 'accounts'], '/api/export/year.csv?from=2026': ['accounts'], '/api/reports': ['admin', 'fund'], '/api/settings': ['admin'],
    '/api/quarter/2026-Q3': ['admin', 'fund'], '/api/groups': ['admin'], '/api/leads': ['admin', 'fund'],
  };
  for (const [path, who] of Object.entries(allowed)) for (const role of everybody) assert.equal((await call(path, { cookie: as[role] })).status, who.includes(role) ? 200 : 403, `${role} ${path}`);
  const actions = {
    '/api/intents/1/paid': 'fund', '/api/donations/1/correct': 'fund', '/api/donations/1/receive': 'fund', '/api/undo/1': 'fund', '/api/reports': 'accounts', '/api/children': 'fund', '/api/staff': 'accounts', '/api/settings': 'fund',
    '/api/activities/1/void': 'fund', '/api/donors/1/promise': 'sunita', '/api/merge': 'sunita', '/api/donors/1': 'sunita', '/api/donors/1/erase': 'accounts', '/api/expenses/1': 'fund', '/api/website': 'fund', '/api/groups': 'fund', '/api/quarter/2026-Q3': 'accounts',
  };
  for (const [path, role] of Object.entries(actions)) assert.equal((await call(path, { cookie: as[role], body: {} })).status, 403, `${role} ${path}`);
  for (const path of ['/api/donors/1/copy', '/api/documents/slides', '/api/documents/proposal']) assert.equal((await call(path, { cookie: as.accounts })).status, 403, path);
});

test('login: cookie flags, five wrong guesses, two-step code, sign-out, no requests from other sites', async () => {
  const ok = await signIn('fund', 'long-password');
  assert.match(ok.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  assert.equal((await call('/api/me', { cookie: ok.cookie })).data.role, 'fundraising');
  assert.equal((await call('/api/say', { cookie: as.fund, body: {}, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  await call('/api/logout', { cookie: ok.cookie, body: {} });
  assert.equal((await call('/api/me', { cookie: ok.cookie })).status, 401);

  const { secret, qr } = await api('imran', '/api/me/two-step', {});
  assert.match(qr, /^data:image/);
  assert.equal((await call('/api/me/two-step', { cookie: as.imran, body: { secret, code: '000000' } })).status, 400);
  await api('imran', '/api/me/two-step', { secret, code: totp(secret) });
  assert.equal((await signIn('imran', 'long-password')).data.needCode, true);
  assert.equal((await signIn('imran', 'long-password', totp(secret))).status, 200);
  // Lost phone: a new password from the admin switches the code off, and ends the old sessions.
  const imran = (await api('admin', '/api/settings')).staff.find((s) => s.login === 'imran');
  await api('admin', '/api/staff', { id: imran.id, name: 'Imran', role: 'coordinator', centreId: pune, password: 'another-password' });
  assert.equal((await call('/api/me', { cookie: as.imran })).status, 401);
  as.imran = (await signIn('imran', 'another-password')).cookie;
  assert.ok(as.imran);

  for (let k = 0; k < 5; k++) assert.equal((await signIn('accounts', 'wrong')).status, 401);
  assert.equal((await signIn('accounts', 'long-password')).status, 429);
});

test('donate page to receipt: nothing is paid without a signed bank message, and a repeat changes nothing', async () => {
  assert.equal((await call('/api/donate', { body: { amount: 500, name: 'Asha Rao', phone: '12', purpose: 'Education' } })).status, 400);
  const { token } = (await call('/api/donate', { body: { amount: 500, name: 'Asha <b>Rao</b>', phone: '9820000001', purpose: 'Education', updates: true } })).data;
  const status = async () => (await call(`/api/donate/${token}`)).data;
  assert.equal((await status()).status, 'created');
  assert.equal((await call(`/r/${token}`)).status, 404);
  assert.equal((await call('/api/donate/wrong-token')).status, 404);

  const sms = (message, key = 'sms', ts = String(Math.floor(Date.now() / 1000))) => {
    const body = JSON.stringify({ event: 'sms:received', payload: { sender: 'JD-CENTBK-S', message, receivedAt: new Date().toISOString() } });
    return call('/api/sms-webhook', { body, headers: { 'x-timestamp': ts, 'x-signature': createHmac('sha256', key).update(body + ts).digest('hex') } });
  };
  const { payable } = await status(), text = `Your A/c XX1234 is credited by Rs.${payable} on 24-12-26 by UPI ref no 612345678901. -Central Bank`;
  assert.equal((await sms(text, 'wrong key')).status, 401);
  assert.equal((await status()).status, 'created');
  const first = await sms(text);
  assert.equal(first.data.status, 'matched', JSON.stringify(first.data));
  assert.equal((await status()).status, 'paid');
  await sms(text);
  assert.equal(get('SELECT count(*) AS n FROM donation').n, 1);

  assert.equal((await call(`/api/donate/${token}/pan`, { body: { pan: 'nonsense' } })).status, 400);
  assert.equal((await call(`/api/donate/${token}/pan`, { body: { pan: 'ABCDE1234F' } })).status, 200);
  const receipt = (await call(`/r/${token}`)).data;
  assert.match(receipt, /Asha &#60;b&#62;Rao/);
  assert.match(receipt, /XXXXXX234F/);
  assert.ok(!receipt.includes('ABCDE1234F'));
  assert.ok(!get('SELECT donor_pan FROM intent').donor_pan.includes('ABCDE1234F'));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(sent.filter((t) => /received your donation/.test(t)).length, 1);
});

test('unsigned machine messages are refused', async () => {
  for (const [path, headers] of [['/api/razorpay/webhook', { 'x-razorpay-signature': 'x' }], ['/api/whatsapp/webhook', { 'x-hub-signature-256': 'sha256=x' }], ['/api/sms-webhook', {}], ['/api/bank-alert', { 'x-alert-secret': 'x', 'content-type': 'application/json' }]]) assert.equal((await call(path, { body: '{}', headers })).status, 401, path);
  assert.equal((await call('/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=7')).status, 403);
  assert.equal((await call('/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=hello&hub.challenge=7')).data, 7);
  const body = JSON.stringify({ event: 'something.else', payload: {} });
  assert.equal((await call('/api/razorpay/webhook', { body, headers: { 'x-razorpay-signature': createHmac('sha256', 'rzp').update(body).digest('hex') } })).status, 200);
});

test('PAN: only Accounts can open it, and each look is recorded', async () => {
  const d = Number(run("INSERT INTO donor(name, phone) VALUES ('=cmd()', '919820000009')").lastInsertRowid);
  assert.equal((await call(`/api/donors/${d}/pan`, { cookie: as.accounts, body: { pan: 'ABCDE1234F' } })).status, 200);
  assert.equal(openPan(get('SELECT pan_enc FROM donor WHERE id = ?', d).pan_enc), 'ABCDE1234F');
  for (const who of ['admin', 'fund', 'sunita']) assert.equal((await call(`/api/donors/${d}/pan`, { cookie: as[who] })).status, 403);
  assert.equal((await api('accounts', `/api/donors/${d}/pan`)).pan, 'ABCDE1234F');
  assert.equal(get("SELECT count(*) AS n FROM audit_log WHERE action = 'pan.view'").n, 1);
  const profile = await api('admin', `/api/donors/${d}`);
  assert.equal(profile.has_pan, true);
  assert.ok(!JSON.stringify(profile).includes('ABCDE1234F') && !('pan_enc' in profile));
});

test('a dropped file, corrections and the export', async () => {
  const csv = 'Payment ID,Amount,Currency,Status,Payment Method,Customer Email,Customer Contact,Created At,Amount Refunded,Description,International\npay_HTTPAAAAAAAA01,500,INR,captured,upi,=1+1@example.com,+919820000009,14/12/2026 10:00:00,0,Web donation,false\n';
  const ask = await call('/api/drop?file=x.csv', { cookie: as.accounts, body: csv });
  assert.deepEqual([ask.status, ask.data.ask], [409, 'unit']);
  for (const who of ['fund', 'sunita']) assert.match((await call('/api/drop?unit=rupees&file=x.csv', { cookie: as[who], body: csv })).data.error, /Only accounts/);
  assert.match((await api('accounts', '/api/drop?unit=rupees&file=x.csv', csv)).say, /1 lines read\. 1 found their donor by themselves\./);
  assert.match((await call('/api/drop', { cookie: as.accounts, body: '%PDF-1.7' })).data.error, /Excel or CSV/);
  const [person] = await api('fund', '/api/donors?q=pay_HTTPAAAAAAAA01'), donation = (await api('fund', `/api/donors/${person.id}`)).timeline.find((t) => t.kind === 'donation');
  assert.equal(donation.amount_paise, 50000);
  assert.equal((await call(`/api/donations/${donation.id}/correct`, { cookie: as.accounts, body: { amount: '400' } })).status, 400);
  const { id } = await api('accounts', `/api/donations/${donation.id}/correct`, { amount: '400', reason: 'typing mistake' });
  assert.equal(get('SELECT amount_paise FROM donation WHERE id = ?', id).amount_paise, 40000);
  const file = await call('/api/export/donations.csv?from=2026-12-14&to=2026-12-14', { cookie: as.accounts });
  assert.match(file.data, /"'=cmd\(\)"/, 'a name cannot run as a spreadsheet formula');
  assert.match(file.data, /"400\.00"/);
  assert.equal((await call('/api/export/donations.csv?from=x', { cookie: as.accounts })).status, 400);
});

test('year-end list: one line per donor and way of paying, with the PAN and what to check', async () => {
  const [d, joined, other] = ['Asha Rao', 'Asha R', 'Ravi Das'].map((n) => Number(run('INSERT INTO donor(name) VALUES (?)', n).lastInsertRowid));
  await api('accounts', `/api/donors/${joined}/pan`, { pan: 'PQRSX9876Z' });
  await api('fund', '/api/merge', { from: joined, to: d });
  const donation = (donor, rupees, method, at, more = {}) => run('INSERT INTO donation(donor_id, amount_paise, refunded_paise, method, channel, payer_name, status, received_at) VALUES (?,?,?,?,?,?,?,?)', donor, rupees * 100, (more.back ?? 0) * 100, method, more.channel ?? 'offline', more.payer ?? null, more.status ?? 'received', at);
  donation(d, 500, 'upi', '2025-03-31 18:29:00'); // 11:59 pm on 31 March in India: the year before
  donation(d, 1000, 'upi', '2025-03-31 18:31:00');
  donation(joined, 700, 'card', '2025-06-01 06:30:00', { back: 200, payer: 'Vikram Rao' });
  donation(d, 2500, 'cash', '2026-03-31 06:30:00');
  donation(d, 900, 'upi', '2025-07-01 06:30:00', { status: 'void' });
  donation(other, 300, 'upi', '2025-08-01 06:30:00', { channel: 'platform' });
  const { status, data } = await call('/api/export/year.csv?from=2025', { cookie: as.accounts });
  assert.equal(status, 200);
  assert.deepEqual(data.replace('\uFEFF', '').split('\r\n').slice(1), [
    `"${d}","Asha Rao","PQRSX9876Z","","","Electronic or cheque","2","1500.00","Address missing. Paid by Vikram Rao"`,
    `"${d}","Asha Rao","PQRSX9876Z","","","Cash","1","2500.00","Address missing. A cash donation above 2,000 rupees gives no tax deduction"`,
    `"${other}","Ravi Das","","","","Electronic or cheque","1","300.00","PAN missing. Address missing. Given through another website: check who issues the certificate"`,
  ]);
  assert.equal((await call('/api/export/year.csv?from=abc', { cookie: as.accounts })).status, 400);
  assert.ok(get("SELECT 1 FROM audit_log WHERE action = 'pan.export' AND target = 'year:2025'"));
});

test('Today shows the money of 14 days to the office and never to a coordinator, and what worked only to those who decide', async () => {
  const before = (await api('fund', '/api/today')).days;
  const donor = Number(run("INSERT INTO donor(name) VALUES ('Bar Test')").lastInsertRowid);
  run("INSERT INTO donation(donor_id, amount_paise, method, channel, cause, status, received_at) VALUES (?,70000,'upi','razorpay','Child Education','received',datetime('now')), (?,30000,'upi','razorpay','Child Education','received',datetime('now','-20 days'))", donor, donor);
  const { days, worked } = await api('fund', '/api/today'), last = days.at(-1);
  assert.deepEqual([days.length, last.day, last.paise - before.at(-1).paise], [14, istDay(), 70000]);
  assert.deepEqual(days.slice(0, -1), before.slice(0, -1)); // the donation of 20 days ago is outside
  assert.ok(Array.isArray(worked.posts) && Array.isArray(worked.asked));
  const [books, centre] = [await api('accounts', '/api/today'), await api('sunita', '/api/today')];
  assert.deepEqual([books.days.length, books.worked, centre.days, centre.worked, centre.today], [14, null, null, null, null]);
});

test('suggestions: a day for an event, a call that closes soon and a company, only for those who decide', async () => {
  const on = (n) => istDay(Date.now() + n * 864e5), add = (name, days) => run("INSERT INTO grant_call(name, giver, url, deadline, status) VALUES (?, 'Example Fund', 'https://example.org/' || ?, ?, 'open')", name, name, on(days));
  for (const [name, days] of [['Far call', 80], ['Near call', 12], ['Last day call', 0]]) add(name, days);
  run("INSERT INTO lead(name, kind, why) VALUES ('Example Steel', 'news', 'Gives for schools')");
  const { suggestions: s } = await api('fund', '/api/today'), funds = s.funds.map((x) => x.text);
  assert.ok(s.days.length > 0 && s.days.every((x) => x.text));
  assert.deepEqual(funds.slice(0, 2), ['“Last day call” closes today.', '“Near call” closes in 12 days.']);
  assert.ok(funds.includes('Ask Example Steel for support.') && !funds.some((t) => /Far call/.test(t)));
  assert.deepEqual([(await api('accounts', '/api/today')).suggestions, (await api('sunita', '/api/today')).suggestions], [null, null]);
  assert.equal((await call('/api/leads', { cookie: as.accounts })).status, 403);
  run("DELETE FROM grant_call WHERE giver = 'Example Fund'"); run("DELETE FROM lead WHERE name = 'Example Steel'");
});

test('a coordinator types what happened, answers what is missing, and sees only their own centre; photos open only with a signed link', async () => {
  const cards = async (who) => (await api(who, '/api/today')).cards, tap = (who, id, choice, more) => api(who, `/api/cards/${encodeURIComponent(id)}`, { choice, ...more });
  await api('sunita', '/api/say', { text: 'bachche aaye, maths test hua, Meena first' });
  await api('imran', '/api/say', { text: 'aaj 20 bachche aaye, english class' });
  const [mine] = await cards('sunita'), [theirs] = await cards('imran');
  assert.deepEqual([(await cards('sunita')).length, (await cards('imran')).length, mine.text], [1, 1, 'How many children came?']);
  assert.equal((await call(`/api/cards/${encodeURIComponent(theirs.id)}`, { cookie: as.sunita, body: { choice: 'save' } })).status, 400, 'another centre’s update is not theirs to answer');
  assert.equal((await call(`/api/cards/${encodeURIComponent(mine.id)}`, { cookie: as.sunita, body: { choice: 'n', text: 'many' } })).status, 400);
  await tap('sunita', mine.id, 'n', { text: '42' });
  assert.equal((await cards('sunita'))[0].text, 'Which day was this?');
  await tap('sunita', mine.id, '0');
  assert.match((await cards('sunita'))[0].text, /^Nagpur, .*: maths test, 42 children\. Save it\?$/);
  assert.match((await tap('sunita', mine.id, 'save')).say, /Saved/);

  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]), question = await call('/api/drop?file=a.jpg', { cookie: as.sunita, body: jpg });
  assert.deepEqual([question.status, question.data.ask], [409, 'consent']);
  await api('sunita', '/api/drop?file=a.jpg&consent=recorded', jpg);
  const photo = (await cards('admin')).find((c) => c.id.startsWith('photo:'));
  assert.equal((await call(photo.photo)).status, 200);
  assert.equal((await call(photo.photo.replace(/sig=./, 'sig=0').replace(/exp=1/, 'exp=2'))).status, 404);
  assert.equal((await call(photo.photo.split('?')[0])).status, 404);
  assert.equal((await call(`/api/cards/${encodeURIComponent(photo.id)}`, { cookie: as.sunita, body: { choice: 'consent' } })).status, 400);
  await tap('admin', photo.id, 'consent');
  assert.equal(get('SELECT approved FROM media').approved, 1);
});

test('report approval over the web: names of children stay hidden from fundraising', async () => {
  await api('admin', '/api/children', { code: 'NGP-1', first_name: 'Meena', centreId: nagpur, proof: 'form 12' });
  const { quarters } = await api('fund', '/api/reports'), cycle = quarters.find((q) => !q.over).cycle;
  assert.equal((await call('/api/reports', { cookie: as.fund, body: { centreId: nagpur, cycle: '2026-Q9' } })).status, 400);
  await api('fund', `/api/quarter/${cycle}`, {});
  const { id } = (await api('fund', `/api/quarter/${cycle}`)).parts.find((p) => p.donors);
  const asFund = await api('fund', `/api/reports/${id}`), asAdmin = await api('admin', `/api/reports/${id}`);
  assert.ok(!JSON.stringify(asFund.facts).includes('Meena'));
  assert.ok(JSON.stringify(asAdmin.facts).includes('Meena'));
  assert.equal(asFund.donors, 1);
  assert.equal(asFund.photos.length, 1);
  assert.match(asFund.sample.body, /Your donation of ₹500(\.\d\d)? on .* supported Education at UPAY/);
  const pdf = await fetch(`${base}/api/reports/${id}/pdf?donor=${asFund.sample.donor}`, { headers: { cookie: as.fund } });
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal((await api('fund', `/api/reports/${id}/decide`, { approve: true })).queued, 1);
  assert.equal((await call(`/api/reports/${id}/decide`, { cookie: as.fund, body: { approve: true } })).status, 400);
});

test('an Excel sheet asks what it does not say; then the donation page turns to "Used" and the month can be approved', async () => {
  const { xlsx } = await import('../scripts/xlsx.js'), { token } = (await call('/api/donate', { body: { amount: 300, name: 'Leela Nair', phone: '9820000077', purpose: 'Child Education', updates: true } })).data;
  await api('accounts', `/api/intents/${get('SELECT id FROM intent WHERE token = ?', token).id}/paid`, { ref: 'cash book 7' });
  const { donation_url } = (await call(`/api/donate/${token}`)).data;
  assert.match(donation_url, /^\/g\/[\w-]{22}$/);
  assert.match((await call(donation_url)).data, /Waiting/);
  assert.match((await call(`/r/${token}`)).data, /This donation<\/th><td>Waiting to be used/);
  assert.equal((await call('/g/not-a-donation')).status, 404);

  const sheet = xlsx({ Sheet1: [['S.No', 'Budget Head', 'Particulars', 'Voucher No', 'Amount'], [1, 'BH01 Center Operations', 'Room rent, Mr Ramesh 98200 12345', 'V1', 90000], [2, 'BH01 Center Operations', 'Tea', 'V2', 'free'], ['', '', 'Total', '', 90000]] });
  const send = (query, who = 'accounts') => call(`/api/drop?file=dec.xlsx${query}`, { cookie: as[who], method: 'POST', body: sheet, headers: { 'content-type': 'application/octet-stream' } });
  assert.equal((await send('', 'fund')).status, 400);
  const first = await send(''), second = await send(`&centre=${nagpur}`);
  assert.deepEqual([first.status, first.data.ask, second.status, second.data.ask], [409, 'centre', 409, 'month']);
  const month = istDay().slice(0, 7), done = await send(`&centre=${nagpur}&month=${month}`);
  assert.equal(done.status, 200);
  assert.match(done.data.say, /^1 expenses added, ₹90,000 in all\./);
  assert.ok(done.data.notes.some((n) => /Tea/.test(n)), 'what could not be read is said');
  assert.match((await send(`&centre=${nagpur}&month=${month}`)).data.say, /1 were known already/);

  const one = await api('fund', `/api/money/${month}`);
  assert.deepEqual([one.approved, one.lines.length, one.tell > 0, one.card.id], [null, 1, true, `used:${month}`]);
  assert.match((await call('/')).data, /href="\/donate"/); // the start page leads to the donate page
  assert.match((await call('/donate')).data, /id="purpose-wrap"/);
  assert.match((await call('/funds')).data, /The first list is being prepared/);
  assert.match((await api('fund', `/api/cards/${encodeURIComponent(one.card.id)}`, { choice: 'yes' })).say, /On its way to/);
  const donation = (await call(donation_url)).data, list = (await call('/funds')).data;
  assert.match(donation, /This donation has been used[\s\S]*Nagpur[\s\S]*room rent/);
  assert.match(list, /₹90,000/);
  const after = await api('fund', `/api/money/${month}`), donor = await api('fund', `/api/donors/${get('SELECT donor_id FROM donation WHERE view_token = ?', donation_url.slice(3)).donor_id}`), mine = donor.timeline.find((g) => g.url === donation_url);
  assert.deepEqual([after.tell, after.approved.by, 'view_token' in mine], [0, 'fund', false]);
  for (const page of [donation, list]) assert.doesNotMatch(page, /Leela|Ramesh|98200|₹300/);
  assert.match((await call(`/r/${token}`)).data, /<td>Used/);
  assert.ok((await api('fund', `/api/expenses/${one.lines[0].id}`)).donations > 0);
  assert.equal((await call(`/api/expenses/${one.lines[0].id}`, { cookie: as.accounts, body: { label: 'travel' } })).status, 400, 'a change needs a reason');
});

test('documents download as Word files, and settings keep websites and budget heads valid', async () => {
  const get2 = (path, who) => fetch(base + path, { headers: { cookie: as[who] } });
  const report = await get2('/api/documents/use', 'accounts');
  assert.match(report.headers.get('content-type'), /wordprocessingml/);
  assert.match(report.headers.get('content-disposition'), /UPAY donor utilisation report \w+ to \w+ \d{4}\.docx/);
  assert.equal(Buffer.from(await report.arrayBuffer()).subarray(0, 2).toString(), 'PK');
  assert.equal((await get2('/api/documents/proposal?cause=x', 'accounts')).status, 403);
  assert.equal((await get2('/api/documents/statement?donor=99999', 'accounts')).status, 400);

  const { causes, largeDonation, heads } = await api('admin', '/api/settings'), save = (more) => call('/api/settings', { cookie: as.admin, body: { causes, largeDonation, ...more } });
  assert.equal((await save({ causes: ['Education'] })).status, 400, 'there is always a "needed most" choice');
  assert.equal(heads.length, 12);
  assert.equal((await save({ websites: ['http://upayngo.org'] })).status, 400);
  assert.equal((await save({ heads: { BH01: 'Rockets' } })).status, 400);
  assert.equal((await save({ websites: ['https://upayngo.org/', ''], heads: { BH01: 'Child Education', BH04: null, XX: 'Child Education' } })).status, 200);
  const now = await api('admin', '/api/settings');
  assert.deepEqual([now.websites, now.heads.find((h) => h.code === 'BH04').cause, now.remindCentres], [['https://upayngo.org'], null, false]);
  assert.equal((await save({})).status, 200);
  assert.deepEqual((await api('admin', '/api/settings')).websites, ['https://upayngo.org'], 'leaving a field out does not empty it');
  assert.equal((await call('/api/centres', { cookie: as.admin, body: { id: nagpur, name: 'Nagpur', code: '201', children: 25 } })).status, 200);
  assert.equal(get('SELECT code FROM centre WHERE id = ?', nagpur).code, '0201');
  assert.equal((await call('/api/centres', { cookie: as.admin, body: { id: pune, name: 'Pune', code: '0201' } })).status, 400);
  await api('admin', '/api/centres', { id: nagpur, name: 'Nagpur', city: 'Nagpur' });
  assert.deepEqual({ ...get('SELECT code, children FROM centre WHERE id = ?', nagpur) }, { code: '0201', children: 25 }, 'what a form does not send stays');

  const part = (body) => call('/api/settings', { cookie: as.admin, body });
  assert.equal((await part({ prices: ['Child Education: ₹5,000 pays for a month of school', ''] })).status, 200);
  assert.deepEqual((await call('/api/config')).data.prices, { 'Child Education': '₹5,000 pays for a month of school' });
  assert.equal((await part({ prices: ['Rockets: ₹1'] })).status, 400);
  assert.equal((await part({ remindCentres: true })).status, 200);
  const last = await api('admin', '/api/settings');
  assert.deepEqual([last.remindCentres, last.websites, last.causes], [true, ['https://upayngo.org'], causes], 'one card saves only its own part');
});

test('the PAN form on the donor’s own page: saved once, never shown, and only with a link that was sent', async () => {
  const d = Number(run("INSERT INTO donor(name, phone) VALUES ('Nisha Iyer', '919820000091')").lastInsertRowid), { donationToken } = await import('../src/ledger.js');
  const g = Number(run("INSERT INTO donation(donor_id, amount_paise, method, channel, cause, status, received_at) VALUES (?, 50000, 'upi', 'bank', 'Child Education', 'received', datetime('now'))", d).lastInsertRowid), token = donationToken(g);
  const page = (await call(`/g/${token}`)).data, send = (body, to = token) => call(`/api/donation/${to}/tax`, { body });
  assert.match(page, /Your tax certificate[\s\S]*name="pan"[\s\S]*name="address"/);
  assert.doesNotMatch(page, /Nisha/);
  assert.match((await send({ pan: 'ABCDE1234F' })).data.error, /address/);
  assert.equal((await send({ pan: 'nonsense', address: '1 Road' })).status, 400);
  assert.equal((await send({ pan: 'ABCDE1234F', address: '1 Road' }, 'x'.repeat(22))).status, 400);
  assert.equal((await send({ pan: 'ABCDE1234F', address: '1 MG Road, Nagpur', name: 'Somebody Else' })).status, 200);
  const saved = get('SELECT name, address, pan_enc FROM donor WHERE id = ?', d);
  assert.deepEqual([saved.name, saved.address, openPan(saved.pan_enc)], ['Nisha Iyer', '1 MG Road, Nagpur', 'ABCDE1234F']);
  assert.doesNotMatch((await call(`/g/${token}`)).data, /tax certificate|ABCDE1234F|MG Road/);
  assert.equal((await send({ pan: 'PQRSX9876Z', address: 'x' })).status, 400, 'a saved PAN is not replaced from here');
});

test('one box: a sentence about cash becomes a slip, a question gets a number, and a donor can be deleted on request', async () => {
  const { cash } = await api('sunita', '/api/say', { text: 'cash 500 Ramesh Gupta 9820000095 education' });
  assert.deepEqual([cash.amount, cash.name, cash.phone, cash.cause, cash.collected], [500, 'Ramesh Gupta', '919820000095', 'Child Education', 'sunita']);
  sent.length = 0;
  assert.match((await api('sunita', '/api/cash', cash)).say, /₹500 from Ramesh Gupta is noted\. The slip is on its way\./);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(sent.some((t) => /This is your slip/.test(t)));
  assert.equal((await api('sunita', '/api/cash', cash)).again, true, 'the same sentence twice is asked about');
  assert.match((await api('sunita', '/api/cash', { ...cash, second: true })).say, /noted|check/);
  assert.match((await api('fund', '/api/say', { text: 'who has the cash?' })).say, /not in the bank yet/);

  const [person] = await api('fund', '/api/donors?q=Ramesh Gupta');
  assert.equal((await call(`/api/donors/${person.id}/erase`, { cookie: as.admin, body: {} })).status, 400, 'how the donor asked must be written down');
  await api('admin', `/api/donors/${person.id}/erase`, { reason: 'email, 24 Dec' });
  assert.deepEqual([(await api('fund', '/api/donors?q=Ramesh Gupta')).length, (await api('fund', '/api/donors?q=9820000095')).length], [0, 0]);
  assert.ok(get('SELECT count(*) AS n FROM donation WHERE donor_id = ?', person.id).n > 0, 'the books stay complete');
  assert.ok(!JSON.stringify(get('SELECT group_concat(body) AS t FROM message')).includes('Ramesh'));
});
