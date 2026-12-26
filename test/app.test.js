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
const { get, run, istDay } = await import('../src/db.js');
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

test('every staff route refuses a visitor who is not signed in', async () => {
  const open = ['/api/config', '/api/donate', '/api/donate/:token', '/api/donate/:token/pan', '/api/login', '/api/logout', '/api/razorpay/webhook', '/api/whatsapp/webhook', '/api/sms-webhook', '/api/bank-alert'];
  const routes = app.router.stack.filter((l) => l.route).flatMap((l) => [l.route.path].flat().map((path) => ({ path, method: Object.keys(l.route.methods)[0].toUpperCase() }))).filter((r) => /^\/(api|admin\/)/.test(r.path) && !open.includes(r.path));
  assert.ok(routes.length > 50);
  for (const { path, method } of routes) assert.equal((await call(path.replace(/:\w+/g, '1'), { method, ...(method === 'POST' && { body: {} }) })).status, 401, `${method} ${path}`);
});

test('each role reaches only its own pages', async () => {
  const allowed = {
    '/api/today': ['admin', 'fund', 'accounts'], '/api/donations': ['admin', 'fund', 'accounts'], '/api/donors': ['admin', 'fund', 'accounts'], '/api/duplicates': ['admin', 'fund', 'accounts'],
    '/api/insights': ['admin', 'fund', 'accounts'], '/api/growth': ['admin', 'fund', 'accounts'], '/api/requests': ['admin', 'fund', 'accounts'],
    '/api/imports': ['admin', 'accounts'], '/api/imports/counts': ['admin', 'accounts'], '/api/export/donations.csv': ['admin', 'accounts'], '/api/export/year.csv?from=2026': ['accounts'],
    '/api/activities': ['admin', 'sunita'], '/api/reports': ['admin', 'fund'], '/api/settings': ['admin'],
    '/api/money': ['admin', 'fund', 'accounts'], '/api/money/2026-12': ['admin', 'fund', 'accounts'], '/api/expenses/1': ['admin', 'fund', 'accounts'], '/api/documents/use': ['admin', 'fund', 'accounts'], '/api/news': ['admin', 'fund'],
  };
  for (const [path, who] of Object.entries(allowed)) for (const role of ['admin', 'fund', 'accounts', 'sunita']) assert.equal((await call(path, { cookie: as[role] })).status, who.includes(role) ? 200 : 403, `${role} ${path}`);
  const actions = { '/api/intents/1/paid': 'fund', '/api/donations/1/correct': 'fund', '/api/imports': 'fund', '/api/reports': 'accounts', '/api/appeals': 'accounts', '/api/rules': 'accounts', '/api/children': 'fund', '/api/media/1': 'fund', '/api/staff': 'accounts', '/api/settings': 'fund', '/api/activities': 'fund', '/api/merge': 'sunita', '/api/money/2026-12/tell': 'accounts', '/api/expenses/1': 'fund', '/api/wishes': 'fund', '/api/news/1': 'accounts', '/api/website': 'fund' };
  for (const [path, role] of Object.entries(actions)) assert.equal((await call(path, { cookie: as[role], body: {} })).status, 403, `${role} ${path}`);
});

test('login: cookie flags, five wrong guesses, two-step code, sign-out, no requests from other sites', async () => {
  const ok = await signIn('fund', 'long-password');
  assert.match(ok.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  assert.equal((await call('/api/me', { cookie: ok.cookie })).data.role, 'fundraising');
  assert.equal((await call('/api/score', { cookie: as.fund, body: {}, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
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

test('imports, corrections and the export', async () => {
  const csv = 'Payment ID,Amount,Currency,Status,Payment Method,Customer Email,Customer Contact,Created At,Amount Refunded,Description,International\npay_HTTPAAAAAAAA01,500,INR,captured,upi,=1+1@example.com,+919820000009,14/12/2026 10:00:00,0,Web donation,false\n';
  const ask = await call('/api/imports?source=&file=x.csv', { cookie: as.accounts, body: csv });
  assert.deepEqual([ask.status, ask.data.ask], [409, 'unit']);
  assert.equal((await api('accounts', '/api/imports?unit=rupees&file=x.csv', csv)).matched, 1);
  const donation = (await api('fund', '/api/donations?q=pay_HTTPAAAAAAAA01'))[0];
  assert.equal(donation.amount_paise, 50000);
  assert.equal((await call(`/api/donations/${donation.id}/correct`, { cookie: as.accounts, body: { amount: '400' } })).status, 400);
  const { id } = await api('accounts', `/api/donations/${donation.id}/correct`, { amount: '400', reason: 'typing mistake' });
  assert.equal(get('SELECT amount_paise FROM donation WHERE id = ?', id).amount_paise, 40000);
  const file = await call('/api/export/donations.csv', { cookie: as.accounts });
  assert.match(file.data, /"'=cmd\(\)"/, 'a name cannot run as a spreadsheet formula');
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
    `"${d}","Asha Rao","PQRSX9876Z","","Electronic or cheque","2","1500.00","Paid by Vikram Rao"`,
    `"${d}","Asha Rao","PQRSX9876Z","","Cash","1","2500.00","A cash donation above 2,000 rupees gives no tax deduction"`,
    `"${other}","Ravi Das","","","Electronic or cheque","1","300.00","PAN missing. Given through another website: check who issues the certificate"`,
  ]);
  assert.equal((await call('/api/export/year.csv?from=abc', { cookie: as.accounts })).status, 400);
  assert.ok(get("SELECT 1 FROM audit_log WHERE action = 'pan.export' AND target = 'year:2025'"));
});

test('a coordinator sees and changes only their own centre; photos open only with a signed link', async () => {
  const mine = await api('sunita', '/api/activities', { text: 'aaj 42 bachche aaye, maths test hua, Meena first' });
  const theirs = await api('imran', '/api/activities', { centreId: nagpur, text: 'aaj 20 bachche aaye, english class' });
  assert.deepEqual([mine.centre_id, theirs.centre_id], [nagpur, pune], 'the centre comes from the login, not from the request');
  assert.deepEqual((await api('sunita', '/api/activities')).map((a) => a.id), [mine.id]);
  for (const path of ['', '/void', '/photo?consent=recorded']) assert.equal((await call(`/api/activities/${theirs.id}${path}`, { cookie: as.sunita, body: path.startsWith('/photo') ? Buffer.from([0xff, 0xd8, 0xff]) : {} })).status, 400, path);

  await api('sunita', `/api/activities/${mine.id}`, { date: istDay(), child_count: 42, type: 'maths test', summary: 'The maths test went well.' });
  assert.equal((await call(`/api/activities/${mine.id}/photo?consent=recorded`, { cookie: as.sunita, body: 'not a picture' })).status, 400);
  await api('sunita', `/api/activities/${mine.id}/photo?consent=recorded`, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]));
  const [photo] = (await api('sunita', '/api/activities'))[0].photos;
  assert.equal((await call(photo.url)).status, 200);
  assert.equal((await call(photo.url.replace(/sig=./, 'sig=0').replace(/exp=1/, 'exp=2'))).status, 404);
  assert.equal((await call(`/media/${photo.id}`)).status, 404);
  assert.equal((await call(`/api/media/${photo.id}`, { cookie: as.sunita, body: { approved: true } })).status, 403);
  await api('admin', `/api/media/${photo.id}`, { approved: true });
});

test('report approval over the web: names of children stay hidden from fundraising', async () => {
  await api('admin', '/api/children', { code: 'NGP-1', first_name: 'Meena', centreId: nagpur, proof: 'form 12' });
  const { cycle, centres } = await api('fund', '/api/reports');
  assert.equal(centres.find((c) => c.id === nagpur).records, 1);
  const { id } = await api('fund', '/api/reports', { centreId: nagpur, cycle });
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

test('growth and settings: the 30-day limit cannot be lowered', async () => {
  const { rules } = await api('fund', '/api/growth');
  assert.equal((await call('/api/rules', { cookie: as.fund, body: { ...rules, appealGapDays: 10 } })).status, 400);
  assert.ok((await api('fund', '/api/rules', { ...rules, appealGapDays: 45 })).donors > 0);
  const { growth } = await api('fund', '/api/insights');
  assert.equal(growth.months.length, 24);
  assert.equal((await call('/api/settings', { cookie: as.admin, body: { causes: ['Education'], largeDonation: 50000, messageCost: 1 } })).status, 400, 'there is always a "needed most" choice');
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
  const send = (query, who = 'accounts') => call(`/api/imports?file=dec.xlsx${query}`, { cookie: as[who], method: 'POST', body: sheet, headers: { 'content-type': 'application/octet-stream' } });
  assert.equal((await send('', 'fund')).status, 403);
  const first = await send(''), second = await send(`&centre=${nagpur}`);
  assert.deepEqual([first.status, first.data.ask, second.status, second.data.ask], [409, 'centre', 409, 'month']);
  const month = istDay().slice(0, 7), done = await send(`&centre=${nagpur}&month=${month}`);
  assert.deepEqual([done.status, done.data.source, done.data.added, done.data.paise, done.data.skipped.length], [200, 'expense', 1, 9000000, 1]);
  assert.equal((await send(`&centre=${nagpur}&month=${month}`)).data.repeated, 1);

  const money = await api('fund', '/api/money'), one = await api('fund', `/api/money/${month}`);
  assert.deepEqual([money.months[0].month, money.months[0].approved, one.lines.length, one.tell + one.hold > 0], [month, null, 1, true]);
  assert.match((await call('/funds')).data, /The first list is being prepared/);
  await api('fund', `/api/money/${month}/tell`, {});
  const donation = (await call(donation_url)).data, list = (await call('/funds')).data;
  assert.match(donation, /This donation has been used[\s\S]*Nagpur[\s\S]*room rent/);
  assert.match(list, /₹90,000/);
  const { sent: out } = await api('fund', `/api/money/${month}`), donor = await api('fund', `/api/donors/${get('SELECT donor_id FROM donation WHERE view_token = ?', donation_url.slice(3)).donor_id}`), mine = donor.donations.find((g) => g.donation_url === donation_url);
  assert.equal((out.queued ?? 0) + (out.held ?? 0), one.tell + one.hold, 'the month says who was told and who was left out by chance');
  assert.deepEqual([mine.used_paise, 'view_token' in mine], [mine.amount_paise, false]);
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

  const { causes, largeDonation, messageCost, heads } = await api('admin', '/api/settings'), save = (more) => call('/api/settings', { cookie: as.admin, body: { causes, largeDonation, messageCost, ...more } });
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
