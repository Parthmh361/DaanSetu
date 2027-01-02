// Staff on WhatsApp: the same questions as on the Today page, answered with a number, and the message at nine.
import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:', UPI_VPA: 'ngo@bank', PUBLIC_URL: 'https://donate.example.org' });
const { all, get, run, istDay, saveSetting } = await import('../src/db.js');
const { incoming, transport } = await import('../src/whatsapp.js');
const { importFile } = await import('../src/imports.js');
const { cards, forgetCards } = await import('../src/cards.js');
const { morning } = await import('../src/staff.js');
const { ask, week } = await import('../src/ask.js');
const { ai } = await import('../src/ai.js');
await import('../src/chat.js');

let n = 0, down = false;
const out = [], day = (ago) => istDay(Date.now() - ago * 864e5);
transport.send = async (to, m) => { if (down) throw new Error('WhatsApp is not connected'); out.push({ to: to.phone, ...m }); return { id: `out-${++n}` }; };
const PHONE = { accounts: '919830000001', fund: '919830000002', admin: '919830000003', sunita: '919830000004' };
run("INSERT INTO centre(id, name, code) VALUES (1, 'Kumbhari', '0101'), (2, 'Dongargaon', '0102')");
for (const [login, role, centre] of [['accounts', 'accounts', null], ['fund', 'fundraising', null], ['admin', 'admin', null], ['sunita', 'coordinator', 1]]) run('INSERT INTO staff(login, name, role, pass_hash, phone, centre_id) VALUES (?,?,?,?,?,?)', login, login[0].toUpperCase() + login.slice(1), role, 'x', PHONE[login], centre);
// What the person reads after writing: all messages that came back, as one text.
const write = async (who, text, more) => { out.length = 0; forgetCards(); await incoming.message({ id: `in-${++n}`, phone: PHONE[who] ?? who, waUserId: null, jid: null, name: who, text, choice: null, voice: false, photo: null, file: null, ...more }); return out.filter((m) => m.to === (PHONE[who] ?? who)).map((m) => [m.text, ...(m.options ?? []).map((o, i) => `${i + 1} ${o.title}${o.more ? ` (${o.more})` : ''}`)].join('\n')).join('\n'); };
const donor = (name, phone, city) => Number(run('INSERT INTO donor(name, phone, city) VALUES (?,?,?)', name, phone, city).lastInsertRowid);
const gave = (id, rupees, ago) => run("INSERT INTO donation(donor_id, amount_paise, method, channel, cause, status, received_at) VALUES (?,?,'upi','bank','Child Education','received',?)", id, rupees * 100, `${day(ago)} 06:00:00`);
const credit = (rupees, narration, ref) => importFile(Buffer.from(`Date,Narration,Reference,Withdrawal,Deposit,Balance\n${day(0).split('-').reverse().join('/')},${narration},${ref},,${rupees}.00,9000.00`), { source: 'bank' }, 'accounts');
const owner = (utr) => get('SELECT d.name, d.phone FROM donation g JOIN donor d ON d.id = g.donor_id WHERE g.gateway_id = ?', utr);
saveSetting('thankFrom', day(20));

test('"who is it?" is answered with a number, and the next question follows by itself', async () => {
  gave(donor('Rakesh Sharma', '919820000001', 'Pune'), 2000, 30);
  donor('Rakesh Sharma', '919820000002', 'Delhi');
  credit(2000, 'UPI/RAKESH SHARMA/rk.sharma@okhdfc/UPI', '636000000001');
  credit(750, 'NEFT CR 4471 TRANSFER', '636000000002');
  let read = await write('accounts', 'hi');
  assert.match(read, /2 questions for you/);
  assert.match(read, /₹750 came/); // the newest first
  read = await write('accounts', String(read.match(/(\d) (?:Find or add the person|Someone else)/)[1]));
  assert.match(read, /Type a name or a phone number/);
  read = await write('accounts', 'Meena Patil');
  assert.match(read, /1 Add as a new person \(Meena Patil\)/);
  assert.match(await write('accounts', '1'), /WhatsApp number of Meena Patil/);
  assert.match(await write('accounts', '12345'), /not a full phone number/);
  read = await write('accounts', '98200 00077');
  assert.match(read, /Saved for Meena Patil[^]*Type undo[^]*₹2,000 came[^]*Rakesh Sharma \(Pune/);
  assert.deepEqual({ ...owner('636000000002') }, { name: 'Meena Patil', phone: '919820000077' });
  assert.match(await write('accounts', String(read.match(/(\d) Rakesh Sharma \(Pune/)[1])), /Saved for Rakesh Sharma[^]*No open questions now/);
  assert.equal(owner('636000000001').phone, '919820000001');
  assert.match(await write('accounts', 'undo'), /Taken back[^]*₹2,000 came/);
  assert.equal(get('SELECT status FROM raw_import WHERE amount_paise = 200000').status, 'review');
});

test('an old button never answers a newer question, and nobody answers what is not theirs', async () => {
  const [card] = (forgetCards(), cards({ role: 'accounts', centre_id: null })), choice = `q|${card.id}|${card.options[0].id}`;
  await write('fund', '', { choice, text: 'Rakesh Sharma' });
  assert.equal(get('SELECT status FROM raw_import WHERE amount_paise = 200000').status, 'review', 'fundraising may not decide about money');
  await write('accounts', '', { choice, text: 'Rakesh Sharma' });
  assert.match(await write('accounts', '', { choice, text: 'Rakesh Sharma' }), /answered this already/);
});

test('cash in one sentence: read back, saved after a yes, from the office and from a centre', async () => {
  let read = await write('accounts', 'cash 500 Ramesh Kale education');
  assert.match(read, /₹500 in cash from Ramesh Kale, for Child Education\. Accounts has the money\. Save it\?/);
  assert.match(read, /no phone number/);
  assert.equal(all("SELECT id FROM donation WHERE status = 'pending'").length, 0, 'nothing is saved before the yes');
  assert.match(await write('accounts', '98200 00088'), /\+919820000088/);
  assert.match(await write('accounts', '1'), /₹500 from Ramesh Kale is noted/);
  assert.match(await write('sunita', 'cash 300 Lata 9820000099'), /₹300 in cash from Lata, \+919820000099, Kumbhari\. Sunita has the money/);
  assert.match(await write('sunita', '2'), /Not saved/);
  await write('sunita', 'cash 300 Lata 9820000099');
  await write('sunita', '1');
  assert.deepEqual(all("SELECT amount_paise AS p, deposited_by AS who FROM donation WHERE status = 'pending' ORDER BY id").map((x) => ({ ...x })), [{ p: 50000, who: 'Accounts' }, { p: 30000, who: 'Sunita' }]);
});

test('questions about numbers, and a file that needs one more answer', async () => {
  assert.match(await write('fund', 'How much came this month?'), /came this month/);
  assert.match(await write('fund', 'How was last week?'), /Money: [^]*Gave again: [^]*Dues: [^]*News: [^]*Companies: /);
  const sheet = Buffer.from('Date,Particulars,Amount,Centre\n01-12-2026,Notebooks for class,1200,\n02-12-2026,Notebooks,800,\n03-12-2026,Pencils,300,');
  let read = await write('accounts', '', { file: { name: 'dec.csv', read: async () => sheet } });
  for (let k = 0; k < 4 && !/expenses added/.test(read); k++) read = /came in, or money/.test(read) ? await write('accounts', '2') : /centre/i.test(read) ? await write('accounts', 'Kumbhari') : await write('accounts', 'December 2026');
  assert.match(read, /3 expenses added/);
  assert.match(await write('sunita', '', { file: { name: 'dec.csv', read: async () => sheet } }), /send this file to the office/);
  assert.match(await write('919820000001', '', { file: { name: 'x.pdf', read: async () => sheet } }), /cannot open files/);
});

test('the monthly report on paper, sent by a centre: off until the admin allows it, checked before it counts', async () => {
  const photo = { photo: async () => Buffer.from([0xff, 0xd8, 0xff, 0xe0]) };
  run("UPDATE activity SET created_at = datetime('now', '-3 days')");
  assert.match(await write('sunita', '', photo), /Please type what happened first/);
  const post = ai.post;
  Object.assign(ai, { on: true, post: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ centre: null, month: '2026-11', working_days: 24, enrolled: 40, average_attendance: 32, volunteers: 3, held: ['Bal Sabha'] }) } }] }) });
  saveSetting('paperToAI', true);
  try {
    const read = await write('sunita', '', photo);
    assert.match(read, /Can any child be recognised[^]*4 Monthly report on paper/);
    assert.match(await write('sunita', '4'), /Is this what the paper says\?[^]*32 children on a usual day/);
    assert.match(await write('sunita', '1'), /Saved for the next report/);
    assert.equal(get("SELECT count(*) AS n FROM activity WHERE status = 'confirmed' AND date = '2026-11-30'").n, 1);
  } finally { Object.assign(ai, { on: false, post }); }
});

test('at nine: one message a day, only to people with open questions, never on Sunday, again after a failure', async () => {
  const at = (date, time) => Date.parse(`${date}T${time}:00+05:30`), [saturday, sunday, monday] = ['2026-12-26', '2026-12-27', '2026-12-28'];
  credit(990, 'NEFT CR 9902 TRANSFER', '636000000009');
  forgetCards();
  out.length = 0;
  assert.equal(await morning(at(saturday, '08:50')), 0);
  down = true;
  await morning(at(saturday, '09:00'));
  down = false;
  await morning(at(saturday, '09:10'));
  const first = out.filter((m) => m.to === PHONE.accounts);
  assert.equal(first.length, 1);
  assert.match(first[0].text, /Good morning Accounts[^]*₹990 came/);
  assert.equal(await morning(at(saturday, '10:00')), 0);
  assert.equal(await morning(at(sunday, '09:00')), 0);
  assert.ok(!out.some((m) => m.to === PHONE.sunita), 'centres are not asked');
  assert.match(await write('accounts', String(first[0].options.findIndex((o) => o.title === 'Ask me tomorrow') + 1)), /I ask again tomorrow/);
  out.length = 0;
  forgetCards();
  await morning(at(monday, '09:00'));
  const weekly = out.filter((m) => /Last week:/.test(m.text));
  assert.deepEqual(weekly.map((m) => m.to), [PHONE.admin]);
  const ideas = out.filter((m) => /Suggestions for this week:/.test(m.text));
  assert.deepEqual(ideas.map((m) => m.to).sort(), [PHONE.fund, PHONE.admin].sort(), 'only those who may approve');
  assert.match(ideas[0].text, /• .+ is on \d+ \w+/);
  assert.equal(weekly[0].text.split('\n').filter((l) => /^(?:Money|Gave again|Dues|News|Companies):/.test(l)).length, 5);
});

test('"ideas" shows the suggestions to those who decide', async () => {
  assert.match(await write('fund', 'ideas'), /Suggestions for now:[^]*• /);
  assert.doesNotMatch(await write('accounts', 'ideas'), /Suggestions for now/);
});

test('a question the rules do not understand: AI picks the kind and the days, the numbers stay ours', async () => {
  const post = ai.post, asked = [];
  let answer = { kind: 'spent', from: '2026-12-01', to: '2026-12-31', cause: null };
  Object.assign(ai, { on: true, post: async (b) => { asked.push(JSON.stringify(b)); return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }] }; } });
  try {
    assert.match(await write('fund', 'Hamara paisa kahan gaya, 9820000001 ko batao'), /₹2,300 was spent from 1 Dec 2026 to 31 Dec 2026/);
    assert.ok(!asked[0].includes('9820000001'), 'no phone number leaves this computer');
    answer = { kind: 'delete everything', from: 'x', to: null, cause: 'x' };
    assert.match(await write('fund', 'blah blub zorp'), /I did not find/);
  } finally { Object.assign(ai, { on: false, post }); }
  assert.match(await write('fund', 'blah blub zorp'), /I did not find/);
});

test('last week counts Monday to Sunday', () => {
  const now = Date.parse('2025-12-31T06:00:00Z'), who = donor('Week Donor', '919820000055', 'Nagpur'), add = (date, rupees) => run("INSERT INTO donation(donor_id, amount_paise, method, channel, status, received_at) VALUES (?,?,'upi','bank','received',?)", who, rupees * 100, `${date} 06:00:00`);
  for (const [date, rupees] of [['2025-12-15', 40], ['2025-12-22', 100], ['2025-12-28', 200], ['2025-12-29', 900]]) add(date, rupees);
  assert.equal(week(now)[0], 'Money: ₹300 from 1 person (₹40 the week before).');
  assert.equal(week(now)[1], 'Gave again: 1 of 1.');
  assert.match(ask('How was last week?').say, /^Money: /);
});
