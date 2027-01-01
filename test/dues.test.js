// Dues: two messages at most, any payment closes them, STOP ends them, then a person calls.
import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:', UPI_VPA: 'ngo@bank', ORG_NAME: 'UPAY', SEND_ANY_TIME: '1' });
const { all, get, run, istDay, saveSetting } = await import('../src/db.js');
const { transport, incoming, wa } = await import('../src/whatsapp.js');
const { runDues, promise, nextMonth, startMonthly } = await import('../src/dues.js');
const { sendNext } = await import('../src/reports.js');
const { cards, answer, forgetCards } = await import('../src/cards.js');
const { recordCredit } = await import('../src/imports.js');
const { stopOutreach } = await import('../src/donors.js');
const { drop } = await import('../src/box.js');
const { xlsx } = await import('../scripts/xlsx.js');

const sent = [];
transport.send = async (to, m) => { sent.push({ to: to.phone, ...m }); return { id: `m${sent.length}` }; };
wa.status = 'connected';
saveSetting('thankFrom', istDay());
const fund = { id: 1, login: 'fund', name: 'Fund', role: 'fundraising', centre_id: null }, day = (n) => istDay(Date.now() + n * 864e5);
run("INSERT INTO staff(id, login, name, role, pass_hash) VALUES (1,'fund','Fund','fundraising','x')");
let n = 10;
const donor = (name, member = null) => Number(run('INSERT INTO donor(name, phone, member) VALUES (?,?,?)', name, `9198200000${++n}`, member).lastInsertRowid), phone = (id) => get('SELECT phone FROM donor WHERE id = ?', id).phone;
const gave = (id, rupees, ago, cause = 'Child Education') => Number(run("INSERT INTO donation(donor_id, amount_paise, method, channel, cause, status, received_at) VALUES (?,?,'upi','bank',?,'received',?)", id, rupees * 100, cause, `${day(-ago)} 06:00:00`).lastInsertRowid);
const flush = async () => { while (await sendNext()); }, due = (id) => ({ ...get('SELECT kind, status, told, donation_id AS paid FROM due WHERE donor_id = ? ORDER BY id DESC', id) }), mine = () => { forgetCards(); return cards(fund).filter((c) => /^(due|call):/.test(c.id)); };
const writes = (id, text, more) => incoming.message({ id: `in-${++n}`, phone: phone(id), waUserId: null, jid: null, name: 'X', text, choice: null, voice: false, photo: null, ...more });

saveSetting('autopilot', false); // here staff decide everything themselves

test('a monthly donor: message on the day, one reminder, then a call; never a third message', async () => {
  const asha = donor('Asha Rao');
  gave(asha, 500, 31);
  run("INSERT INTO subscription(donor_id, amount_paise, status, next_charge) VALUES (?, 50000, 'active', ?)", asha, day(0));
  assert.equal(runDues(day(-1)), 0);
  assert.equal(runDues(), 1);
  assert.equal(runDues(), 0, 'every hour, but one message');
  await flush();
  assert.match(sent.at(-1).text, /^Namaste Asha Rao,\n\ntoday is the day of your monthly donation of \*₹500\* for Child Education\.\n\nReply \*PAY\*/);
  assert.deepEqual([sent.at(-1).options[0].id, sent.at(-1).template.name], ['pay', 'reminder']);
  assert.equal(runDues(day(2)), 0);
  assert.equal(runDues(day(3)), 1);
  await flush();
  assert.match(sent.at(-1).text, /a small reminder: your monthly donation of \*₹500\* for Child Education was due on/);
  assert.equal(runDues(day(20)), 0);
  assert.deepEqual(mine(), []);
  run('UPDATE due SET told_at = ? WHERE donor_id = ?', day(-3), asha);
  const [card] = mine();
  assert.match(card.text, /^Asha Rao: the monthly donation of ₹500, due on .*, has not come\. Please call\.$/);
  assert.match(card.more, /\+9198200000/);
  await answer(card.id, 'end', { text: 'Lost her job' }, fund);
  assert.deepEqual([due(asha).status, get('SELECT status FROM subscription WHERE donor_id = ?', asha).status, mine().length], ['stopped', 'cancelled', 0]);
});

test('"PAY" brings the payment link, and a payment through any channel closes the due', async () => {
  const ravi = donor('Ravi Shah');
  gave(ravi, 700, 31);
  run("INSERT INTO subscription(donor_id, amount_paise, status, next_charge) VALUES (?, 70000, 'active', ?)", ravi, day(0));
  runDues(); await flush();
  await writes(ravi, 'pay');
  assert.match(sent.at(-1).text, /Please pay \*₹700/);
  recordCredit({ amount_paise: 70000, narration: `UPI/RAVI SHAH/${phone(ravi).slice(2)}@ybl/x`, utr: '636200000001', txn_date: day(0) }, 'sms-alert');
  if (!get("SELECT 1 FROM donation WHERE donor_id = ? AND amount_paise = 70000 AND received_at >= ?", ravi, day(0))) gave(ravi, 700, 0);
  runDues(day(3));
  assert.equal(due(ravi).status, 'paid');
  assert.ok(due(ravi).paid);
  assert.equal(due(ravi).told, 1, 'no reminder after the payment');
});

test('a donor who writes "monthly" is asked the amount once, and STOP ends everything', async () => {
  const mina = donor('Mina Das');
  gave(mina, 250, 5);
  await writes(mina, 'monthly');
  assert.match(sent.at(-1).text, /payment link for \*₹250\*/);
  await writes(mina, 'Another amount');
  await writes(mina, '300');
  await writes(mina, 'haan');
  assert.match(sent.at(-1).text, /^Done, thank you! I write to you on /);
  assert.deepEqual({ ...get('SELECT amount_paise, status, next_charge FROM subscription WHERE donor_id = ?', mina) }, { amount_paise: 30000, status: 'active', next_charge: nextMonth(istDay()) });
  await writes(mina, 'STOP');
  assert.equal(get('SELECT status FROM subscription WHERE donor_id = ?', mina).status, 'cancelled');
  const other = donor('Other');
  promise(other, { paise: 100000, on: day(0) }, 'fund');
  stopOutreach(other, 'phone call');
  assert.deepEqual([runDues(), due(other).status], [0, 'stopped']);
});

test('members: from a dropped Excel list, asked in March only, and a paid fee is never asked for', async () => {
  const file = xlsx({ Members: [['Members of UPAY'], ['Member Name', 'Mobile', 'Email', 'Type of membership'], ['Old Friend', '98200 77001', '', 'Life Member'], ['New Friend', '98200 77002', '', 'General'], ['No Contact', '', '', 'General']] });
  const out = await drop(file, { file: 'members.xlsx' }, fund);
  assert.match(out.say, /^2 members saved: 1 general, 1 life\./);
  assert.deepEqual(out.notes, ['Left out: No Contact: no phone number or email.']);
  const id = (name) => get('SELECT id FROM donor WHERE name = ?', name).id, y = Number(istDay().slice(0, 4)) + 1;
  runDues(`${y}-02-28`);
  assert.equal(get("SELECT count(*) AS n FROM due WHERE kind = 'member'").n, 0);
  run("INSERT INTO donation(donor_id, amount_paise, method, channel, cause, status, received_at) VALUES (?, 150000, 'upi', 'bank', 'Membership fee', 'received', ?)", id('New Friend'), `${y}-01-20 06:00:00`);
  runDues(`${y}-03-01`);
  assert.equal(get("SELECT count(*) AS n FROM due WHERE kind = 'member' AND told = 1").n, 1);
  await flush();
  assert.match(sent.map((m) => m.text).join('\n'), /your yearly member fee of \*₹2,000\* is due by 31 Mar/);
  const asked = (on) => { runDues(on); return get("SELECT count(*) AS n FROM message WHERE donor_id = ? AND category = 'due'", id('Old Friend')).n; }; // others in this file have a monthly donation due in March too
  assert.deepEqual([asked(`${y}-03-14`), asked(`${y}-03-15`), asked(`${y}-03-31`)], [1, 2, 2]);
});

test('a promise from a call: "2000 on" a day is kept, and written about on that day', async () => {
  const big = donor('Big Giver');
  gave(big, 50000, 400);
  run("INSERT INTO score(donor_id, segment, action, reason, value_paise) VALUES (?, 'Lapsed', 'call', 'Gave a lot, nothing for a year', 9000000)", big);
  const card = mine().find((c) => c.id === `call:${big}`), on = day(5), [y, m, d] = on.split('-');
  await assert.rejects(answer(card.id, 'promise', { text: 'next week maybe' }, fund), /2000 on 5 January/);
  await answer(card.id, 'promise', { text: `2000 on ${d}/${m}/${y}` }, fund);
  assert.deepEqual({ ...get('SELECT kind, amount_paise, due_on, status FROM due WHERE donor_id = ?', big) }, { kind: 'promise', amount_paise: 200000, due_on: on, status: 'open' });
  assert.equal(mine().some((c) => c.id === card.id), false);
  assert.equal(runDues(day(4)), 0);
  assert.equal(runDues(on), 1);
  assert.throws(() => promise(big, { paise: 100, on: day(-1) }, 'fund'), /from today on/);
});

test('a donor who cannot be reached goes to a person at once; a complaint pauses everything', () => {
  const silent = Number(run("INSERT INTO donor(name) VALUES ('No Phone')").lastInsertRowid), angry = donor('Angry');
  promise(silent, { paise: 50000, on: day(0) }, 'fund'); promise(angry, { paise: 50000, on: day(0) }, 'fund');
  run("INSERT INTO task(kind, donor_id, note) VALUES ('Complaint', ?, 'x')", angry);
  assert.equal(runDues(), 0);
  assert.deepEqual([mine().some((c) => /^No Phone/.test(c.text)), due(angry).told], [true, 0]);
  assert.equal(nextMonth('2027-01-31'), '2027-02-28');
  assert.match(startMonthly(angry, 10000, 'fund'), /^\d{4}-\d\d-\d\d$/);
});
