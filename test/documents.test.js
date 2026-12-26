import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:', ORG_NAME: 'UPAY', PUBLIC_URL: 'https://donate.example.org' });
const { all, get, run, saveSetting, istDay, tx } = await import('../src/db.js');
const L = await import('../src/ledger.js');
const { utilisationReport, statement, proposal, realCost, cashLog, donorCopy } = await import('../src/documents.js');
const { recordCash, recordCredit, resolveImport } = await import('../src/imports.js');
const { cycleOf, range } = await import('../src/reports.js');
const { tellUsed } = await import('../src/notice.js');
const { ai } = await import('../src/ai.js');
const { unzip } = await import('../src/zip.js');
const { random } = await import('../scripts/random.js').then((m) => ({ random: m.random ?? m.default }));

const id = (r) => Number(r.lastInsertRowid), month = (back) => { const d = new Date(`${istDay().slice(0, 7)}-15T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - back); return d.toISOString().slice(0, 7); };
saveSetting('ledgerStart', `${month(7)}-01`);
const [kumbhari, wadoda] = [['Kumbhari', 50], ['Wadoda', 100]].map(([name, children]) => id(run('INSERT INTO centre(name, children, read_on) VALUES (?,?,?)', name, children, istDay())));
const donor = (name, type = 'individual') => id(run('INSERT INTO donor(name, type) VALUES (?,?)', name, type)), acme = donor('Acme Tools Ltd', 'corporate'), others = ['Asha Rao', 'Ravi Das'].map((n) => donor(n));
const donation = (d, rupees, cause, day, centre = null) => id(run("INSERT INTO donation(donor_id, amount_paise, method, channel, cause, centre_id, status, received_at) VALUES (?,?,'bank','bank',?,?,'received',?)", d, rupees * 100, cause, centre, `${day} 06:30:00`));
let voucher = 0;
const spend = (rupees, cause, centre, day, item = 'x', label = 'room rent') => run("INSERT INTO expense(row_hash, file, spent_on, centre_id, head, item, label, cause, amount_paise, voucher, created_by) VALUES (?,'dec.xlsx',?,?,'BH01 Center Operations',?,?,?,?,?,'accounts')", `h${++voucher}`, day, centre, item, label, cause, rupees * 100, `V-${voucher}`);

// Opens the document, checks that every part is closed XML, and returns its words.
function read(doc) {
  assert.match(doc.name, /^UPAY [\w ,.()-]+\.docx$/);
  const files = unzip(doc.data);
  for (const [name, open] of files) {
    const stack = [];
    for (const [, close, tag, , self] of open().matchAll(/<(\/?)([\w:]+)((?:\s[\w:]+="[^"<]*")*)\s*(\/?)>/g)) if (close) assert.equal(stack.pop(), tag, name); else if (!self) stack.push(tag);
    assert.deepEqual(stack, [], name);
    assert.doesNotMatch(open().replace(/<[^>]+>/g, ''), /[<>]|undefined|NaN|null/, name);
  }
  return files.get('word/document.xml')().replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '').replace(/&#(\d+);/g, (_, c) => String.fromCharCode(c));
}

test('opening + received − used = left, and each quarter starts where the last one ended', () => {
  const pick = random(7), causes = ['Child Education', 'Women Empowerment', 'Where needed most', 'Corpus', 'what my friend said'], day = () => `${month(Math.floor(pick() * 7) + 1)}-${String(1 + Math.floor(pick() * 27)).padStart(2, '0')}`;
  for (let k = 0; k < 150; k++) donation(others[k % 2], 10 + Math.floor(pick() * 900), causes[Math.floor(pick() * 5)], day(), pick() < 0.2 ? kumbhari : null);
  for (let k = 0; k < 90; k++) spend(5 + Math.floor(pick() * 700), [causes[0], causes[1], null][Math.floor(pick() * 3)], pick() < 0.5 ? kumbhari : wadoda, day(), 'Paid to Ramesh, 98200 12345');
  tx(L.allocate);
  const start = L.start(), cut = `${month(4)}-01`, before = new Date(Date.parse(cut) - 864e5).toISOString().slice(0, 10), whole = L.fundFlow(start, istDay()), first = L.fundFlow(start, before), second = L.fundFlow(cut, istDay());
  for (const f of whole) {
    const a = first.find((x) => x.wish === f.wish), b = second.find((x) => x.wish === f.wish), now = L.funds().funds.find((x) => x.wish === f.wish);
    assert.equal(f.opening, 0); assert.ok(f.left >= 0);
    assert.deepEqual([b.opening, b.left, (a?.used ?? 0) + b.used], [a?.left ?? 0, f.left, f.used]);
    assert.deepEqual([f.received, f.used], [now.received, now.used]);
  }
  assert.ok(whole.some((f) => f.used > 0));
  assert.equal(whole.find((f) => f.wish === '-').used, 0, 'money that is kept is never used');
});

test('the quarterly report adds up and holds no name, phone number or text from the sheet', () => {
  const cycle = cycleOf(`${month(1)}-15`), [from, to] = range(cycle), a = from < L.start() ? L.start() : from, text = read(utilisationReport(cycle)), spent = get("SELECT sum(amount_paise) AS p FROM expense WHERE spent_on BETWEEN ? AND ?", a, to).p;
  assert.match(text, /Donor Utilisation Report/);
  assert.ok(text.includes(`₹${(spent / 100).toLocaleString('en-IN')}`));
  assert.ok(text.includes('No month of this period is approved and public yet.'));
  assert.doesNotMatch(text, /Ramesh|98200|Asha|Ravi|Acme/);
  tellUsed(month(1), 'fund');
  assert.match(read(utilisationReport(cycle)), /are approved and public at donate\.example\.org\/funds\./);
  assert.throws(() => utilisationReport('2020-Q1'), /starts on/);
  assert.throws(() => utilisationReport('nonsense'), /period/);
});

test('a company gets every line with its voucher, only its own part, and never the word certificate as a claim', () => {
  assert.throws(() => statement(acme), /no donations since/);
  donation(acme, 1000, 'Health & Nutrition', `${month(2)}-10`); donation(others[0], 500, 'Health & Nutrition', `${month(2)}-11`);
  spend(1200, 'Health & Nutrition', wadoda, `${month(1)}-05`, 'Snacks', 'snacks and meals'); tx(L.allocate);
  const text = read(statement(acme));
  assert.match(text, /₹1,000 received, ₹1,000 used, ₹0 not used yet/);
  assert.ok(text.includes(`V-${voucher}`));
  assert.match(text, /snacks and meals/);
  assert.match(text, /This is not a certificate/);
  assert.doesNotMatch(text, /1,200|Asha|₹500|Ramesh/);
});

test('a proposal uses real costs: what was spent, divided by the children of centres that sent a sheet that month', async () => {
  const cause = 'Skill Development', ask = { cause, children: '10', months: '12', company: 'Acme <Tools> & Co' };
  await assert.rejects(proposal(ask), /no expense sheet for Skill Development/);
  spend(5000, cause, kumbhari, `${month(1)}-05`, 'x', 'skill training'); spend(5000, cause, kumbhari, `${month(2)}-05`, 'x', 'skill training'); spend(3000, cause, wadoda, `${month(1)}-05`, 'x', 'travel');
  spend(9999, cause, wadoda, istDay(), 'x', 'travel'); // this month is not over
  const cost = realCost(cause); // 13,000 rupees for 50 + 50 + 100 child-months
  assert.deepEqual([cost.centres, cost.months.length, cost.items.map((i) => [i.name, i.paise])], [2, 2, [['skill training', 5000], ['travel', 1500]]]);
  const text = read(await proposal(ask));
  assert.match(text, /₹7,800 for 10 children at our centres, for 12 months\. That is ₹65 per child and month\./); // 6,000 + 1,800
  assert.match(text, /to Acme <Tools> & Co/);
  assert.match(text, /UPAY teaches 150 children at 2 centres/);
  assert.match(read(await proposal({ ...ask, centreId: String(kumbhari) })), /₹12,000 for 10 children at the Kumbhari centre/);
  for (const bad of [{ children: '0' }, { months: '99' }, { cause: 'Rockets' }, { centreId: '999' }]) await assert.rejects(proposal({ ...ask, ...bad }));
});

test('what AI writes for a proposal is checked against the records like any report', async () => {
  let said = 'We taught 5,000 children to sew.';
  ai.on = true;
  ai.post = async ({ messages: [system, user] }) => { const { records } = JSON.parse(user.content); assert.match(system.content, /companies that may fund/); return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ sentences: [{ text: said, sources: [records[0].id] }] }) } }] }; };
  const ask = { cause: 'Skill Development', children: 10, months: 6 };
  assert.doesNotMatch(read(await proposal(ask)), /5,000 children|AI wrote/);
  said = 'The centres used this money for skill training.';
  assert.match(read(await proposal(ask)), /The centres used this money for skill training\.[\s\S]*AI wrote these sentences/);
  ai.on = false;
});

test('the cash book: one entry is in the daily log, in the deposit record and with the volunteer until the bank has it', () => {
  const now = istDay().slice(0, 7), cash = (rupees, name, phone) => recordCash({ paise: rupees * 100, name, phone, cause: 'Child Education', collected: 'Rakesh Kumar', text: `${rupees} ${name}` }, 'accounts');
  cash(500, 'Meera Shah', '919820000071'); cash(300, 'Kiran Bose', '919820000072');
  assert.match(read(cashLog(now)), /₹800 in cash and cheques came in\. ₹0 was deposited\. ₹800 was still with volunteers/);
  recordCredit({ amount_paise: 80000, narration: 'CASH DEP RAKESH KUMAR', txn_date: istDay() }, 'sms');
  resolveImport(get('SELECT max(id) AS id FROM raw_import').id, { action: 'confirm', donationIds: all("SELECT id FROM donation WHERE status = 'pending'").map((g) => g.id) }, 'accounts');
  const text = read(cashLog(now));
  assert.match(text, /₹800 was deposited\. Nothing was left with volunteers/);
  assert.match(text, /Meera Shah[\s\S]*Deposit record[\s\S]*Rakesh Kumar[\s\S]*₹800\n₹800/);
  assert.throws(() => cashLog('2020-01'), /No cash or cheque/);
});

test('a donor can have a copy of their data, without the PAN in it', () => {
  const d = get("SELECT id FROM donor WHERE phone = '919820000071'").id;
  run("INSERT INTO note(donor_id, text, by) VALUES (?, 'Likes a call on Sundays', 'fund')", d);
  const text = read(donorCopy(d));
  for (const part of ['Meera Shah', '+919820000071', 'Likes a call on Sundays', '₹500', 'You asked for a copy']) assert.ok(text.includes(part), part);
  assert.doesNotMatch(text, /Kiran/);
});
