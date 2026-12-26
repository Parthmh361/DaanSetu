// The questions on the Today page, the one box, and the answers to typed questions.
import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:', UPI_VPA: 'ngo@bank', PAN_KEY: 'ab'.repeat(32), PUBLIC_URL: 'https://donate.example.org', ORG_80G_NO: 'TEST80G' });
const { all, get, run, addTask, istDay, saveSetting } = await import('../src/db.js');
const { transport } = await import('../src/whatsapp.js');
const { recordCredit, recordCash } = await import('../src/imports.js');
const { cards, answer, doneAlone, takeBack, putOff, forgetCards } = await import('../src/cards.js');
const { say, saveCash } = await import('../src/box.js');
const { ask } = await import('../src/ask.js');
const { savePerson, onePerson, searchPeople } = await import('../src/people.js');
const { paymentRef } = await import('../src/screenshot.js');
const { UserError } = await import('../src/payments.js');

let n = 0;
const sent = [];
transport.send = async (to, m) => { sent.push({ to: to.phone, text: m.text }); return { id: `out-${++n}` }; };
const day = (ago) => istDay(Date.now() - ago * 864e5), wait = () => new Promise((r) => setTimeout(r, 30));
const donor = (name, phone, city = 'Nagpur') => Number(run('INSERT INTO donor(name, phone, city) VALUES (?,?,?)', name, phone, city).lastInsertRowid);
const gave = (id, rupees, ago, more = {}) => Number(run("INSERT INTO donation(donor_id, amount_paise, method, channel, cause, status, received_at) VALUES (?,?,?,?,?,'received',?)", id, rupees * 100, more.method ?? 'upi', more.channel ?? 'razorpay', more.cause ?? 'Child Education', `${day(ago)} 06:30:00`).lastInsertRowid);
const [admin, fund, accounts] = [['admin', 'admin'], ['fund', 'fundraising'], ['accounts', 'accounts']].map(([login, role], i) => ({ id: i + 1, login, name: login, role, centre_id: null }));
for (const s of [admin, fund, accounts]) run('INSERT INTO staff(id, login, name, role, pass_hash) VALUES (?,?,?,?,?)', s.id, s.login, s.name, s.role, 'x');
const first = (staff, id) => { forgetCards(); return cards(staff).find((c) => c.id.startsWith(id)); }, tap = (staff, card, choice, b = {}) => answer(card.id, choice, b, staff);
saveSetting('thankFrom', day(20));

saveSetting('autopilot', false); // here staff answer every question; what goes out alone is in autopilot.test.js
test('who paid: asked once, remembered, undone completely', async () => {
  const [pune, delhi] = [donor('Rakesh Sharma', '919820000001', 'Pune'), donor('Rakesh Sharma', '919820000002', 'Delhi')], bank = 'UPI/RAKESH SHARMA/rk.sharma@okhdfc/UPI';
  gave(pune, 2000, 30);
  for (const [ref, ago] of [['636000000001', 1], ['636000000002', 0]]) recordCredit({ amount_paise: 200000, narration: bank, utr: ref, txn_date: day(ago) }, 'sms-alert');
  const mine = cards(accounts).filter((c) => c.id.startsWith('pay:'));
  assert.equal(mine.length, 1, 'two payments from one UPI ID are one question');
  assert.match(mine[0].text, /^₹2,000 came on .* from Rakesh Sharma\. Who is it\?$/);
  assert.deepEqual(mine[0].options.map((o) => o.id), [`donor:${pune}`, `donor:${delhi}`, 'someone'], 'the usual amount and rhythm come first');
  assert.match(mine[0].options[0].more, /Pune, phone ends in 0001, last gave ₹2,000/);
  assert.equal(cards(fund).some((c) => c.id.startsWith('pay:')), false, 'only accounts sees money questions');

  const out = await tap(accounts, mine[0], `donor:${pune}`);
  assert.match(out.say, /^Saved for Rakesh Sharma, with 1 more payment from the same UPI ID\. The receipt is on its way\.$/);
  assert.equal(out.undo.length, 2);
  await assert.rejects(tap(accounts, mine[0], `donor:${pune}`), /answered this already/);
  recordCredit({ amount_paise: 50000, narration: bank, utr: '636000000003', txn_date: day(0) }, 'sms-alert');
  assert.equal(first(accounts, 'pay:'), undefined, 'this UPI ID is never asked about again');
  const alone = doneAlone(accounts)[0];
  assert.match(alone.text, /^2 payments found their donor$/);

  for (const id of [...out.undo, ...alone.list[0].undo]) takeBack(id, 'accounts');
  assert.equal(get("SELECT count(*) AS n FROM donation WHERE channel = 'bank' AND status = 'received'").n, 0);
  assert.deepEqual(first(accounts, 'pay:').options.map((o) => o.id), [`donor:${pune}`, `donor:${delhi}`, 'someone'], 'the same people are offered again');
  await tap(accounts, first(accounts, 'pay:'), 'someone', { name: 'Rakesh K Sharma', phone: '98200 00003' });
  assert.equal(get("SELECT count(*) AS n FROM donation g JOIN donor d ON d.id = g.donor_id WHERE d.phone = '919820000003' AND g.status = 'received'").n, 3);
});

test('collected cash: one bank entry for several donors, a volunteer who still has some, and an SMS nobody can read', async () => {
  for (const [name, rupees] of [['Meera Joshi', 500], ['Dev Patil', 1200]]) recordCash({ paise: rupees * 100, name, phone: `9198200001${rupees}`.slice(0, 12), collected: 'Rakesh Kumar', text: `cash ${rupees} ${name}` }, 'accounts');
  recordCredit({ amount_paise: 170000, narration: 'CASH DEP RAKESH KUMAR NAGPUR', txn_date: day(0) }, 'sms-alert');
  const which = first(accounts, 'pay:');
  assert.match(which.text, /Which cash is it\?/);
  assert.deepEqual(which.options[0].ticks.map((t) => t.on), [true, true], 'everything this volunteer collected is ticked already');
  const out = await tap(accounts, which, 'these', { ids: which.options[0].ticks.map((t) => t.id) });
  assert.match(out.say, /2 receipts on the way/);

  const { done } = recordCash({ paise: 30000, name: 'Sia Rao', phone: '919820000170', collected: 'Anita Rao', text: 'cash 300 Sia Rao' }, 'accounts');
  assert.equal(first(accounts, 'cash:'), undefined, 'not asked about on the first day');
  run('UPDATE donation SET received_at = ? WHERE id = ?', `${day(6)} 06:30:00`, done);
  const held = first(accounts, 'cash:Anita Rao');
  assert.match(held.text, /^Anita Rao has ₹300 from 1 donor since .*\. Is it in the bank\?$/);
  await assert.rejects(tap(accounts, held, 'yes', { text: ' ' }), /Number of the deposit slip/);
  await tap(accounts, held, 'no');
  assert.equal(first(accounts, 'cash:'), undefined);

  run("INSERT INTO sms_unparsed(sender, message, received_at) VALUES ('VM-BANK', 'INR 2,500 credited vide cheque no 004512', ?)", day(0));
  await tap(accounts, first(accounts, 'sms:'), 'yes', { text: '2500' });
  assert.equal(get('SELECT count(*) AS n FROM sms_unparsed').n, 0);
  assert.equal(get("SELECT amount_paise AS p FROM raw_import ORDER BY id DESC LIMIT 1").p, 250000);
});

test('people: a complaint comes first, a call becomes a note, two records become one, and "later" means tomorrow', async () => {
  const kavita = donor('Kavita Nair', '919820000201');
  addTask('Company donor', kavita, 'They wrote: "our company wants to give"');
  addTask('Complaint', kavita, 'They wrote: "no receipt since March"');
  const [c1] = cards(fund);
  assert.match(c1.text, /^Kavita Nair has a complaint\.$/);
  await assert.rejects(tap(fund, c1, 'called', { text: '' }), /What did they say\?/);
  await tap(fund, c1, 'called', { text: 'Receipt sent again, all fine' });
  assert.equal(onePerson(kavita).timeline.find((t) => t.kind === 'note').body, 'Receipt sent again, all fine');
  await tap(fund, first(fund, 'task:'), 'write', { text: 'Thank you, may I call you at 5?' });
  assert.ok(sent.some((m) => m.to === '919820000201' && /call you at 5/.test(m.text)));
  assert.equal(first(fund, 'task:'), undefined);

  const short = donor('K Nair', '919820000201');
  gave(kavita, 500, 40);
  const twin = first(fund, 'twin:');
  assert.match(twin.text, /Are they one person\?/);
  await tap(fund, twin, 'later');
  assert.equal(first(fund, 'twin:'), undefined);
  run('UPDATE later SET until = ?', day(1));
  putOff('nothing', 1);
  await tap(fund, first(fund, 'twin:'), 'yes');
  assert.equal(get('SELECT merged_into AS m FROM donor WHERE id = ?', short).m, kavita);

  savePerson(kavita, { name: 'Kavita Nair', phone: '98200 00299', address: '4 Lake Road', member: 'life', type: 'individual' }, 'fund');
  assert.deepEqual([searchPeople({ find: 'members' }).map((d) => d.id), onePerson(kavita).address], [[kavita], '4 Lake Road']);
  assert.throws(() => savePerson(kavita, { name: 'K', phone: '12' }, 'fund'), UserError);
});

test('a wish in other words is placed once, for all its donations', async () => {
  saveSetting('ledgerStart', day(200));
  for (const ago of [3, 9]) gave(donor('Joy Das', null), 100, ago, { cause: 'Joy of Giving', channel: 'platform' });
  const wish = first(accounts, 'wish:');
  assert.match(wish.text, /^2 donations came with the wish “Joy of Giving”\. Which cause is it\?$/);
  await tap(accounts, wish, 'Child Education');
  assert.equal(first(accounts, 'wish:'), undefined);
});

test('donors without a PAN are asked together, once, with a link to their own page', async () => {
  const month = Number(istDay().slice(5, 7));
  const card = first(fund, 'pan');
  if (month > 5 && month < 12) return assert.equal(card, undefined); // asked only from December to May
  assert.match(card.sample, /https:\/\/donate\.example\.org\/g\/[\w-]{22}/);
  assert.match((await tap(fund, card, 'yes')).say, /On its way/);
  assert.equal(first(fund, 'pan'), undefined, 'nobody is asked twice');
});

test('the box: cash in one sentence, also from a collection box; the same sentence twice is asked about', async () => {
  const { cash } = await say('cash 750 Nitin Bose 98200 00301 food', accounts);
  assert.deepEqual([cash.amount, cash.name, cash.phone, cash.cause, cash.collected], [750, 'Nitin Bose', '919820000301', 'Health & Nutrition', 'accounts']);
  sent.length = 0;
  assert.match(saveCash(cash, accounts).say, /₹750 from Nitin Bose is noted\. The slip is on its way\./);
  await wait();
  assert.match(sent[0].text, /slip/);
  assert.equal(saveCash(cash, accounts).again, true);
  assert.match(saveCash({ amount: 410, method: 'cash', text: 'cash 410 box' }, accounts).say, /^₹410 is noted/);
  assert.throws(() => saveCash({ amount: '' }, accounts), /amount/);
  await assert.rejects(say('  ', accounts), UserError);
});

test('typed questions get numbers from the database, in English and Hinglish', () => {
  const month = day(0).slice(0, 7), total = get("SELECT sum(paise) AS p, count(*) AS n FROM received_donation WHERE strftime('%Y-%m', received_at, '+330 minutes') = ?", month), money = `₹${(total.p / 100).toLocaleString('en-IN')}`;
  for (const q of ['How much came this month?', 'is mahine kitna aaya?', 'total this month']) assert.ok(ask(q).say.startsWith(`${money} came this month: ${total.n} donation`), `${q}: ${ask(q).say}`);
  assert.match(ask('How often do people give?').table.heads[0], /How often/);
  assert.match(ask('This year by cause').table.rows.flat().join(), /Child Education/);
  assert.match(ask('who has the cash?').say, /in cash and cheques is not in the bank yet/);
  assert.match(ask('Kavita Nair').people?.[0].name ?? ask('Kavita Nair').say, /Kavita Nair/);
  assert.match(ask('blorb').say, /I did not find/);
});

test('a payment reference is found in what the screenshot reader returns, and nothing else is taken for one', () => {
  for (const [text, ref] of [['UPI transaction ID\n636012345678\nTo: UPAY', '636012345678'], ['UPI Ref No: 6360 5544 3322', '636055443322'], ['Transaction ID T2612261041234567890123\nUTR: 636098765432', '636098765432'],
    ['Call me on +91 98200 12345', null], ['Account 123456789012345', null], ['Merry Christmas', null]]) assert.equal(paymentRef(text), ref, text);
});
