import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:', UPI_VPA: 'ngo@bank', PAN_KEY: 'ab'.repeat(32) });
const { importFile, recordCredit, listImports, waitingFor, resolveImport, readFile } = await import('../src/imports.js');
const { all, get, run } = await import('../src/db.js');
const { UserError } = await import('../src/payments.js');
const { mergeDonors, undoMerge, correctDonation } = await import('../src/donors.js');

run("INSERT INTO centre(name, city) VALUES ('Nagpur', 'Nagpur')");
const total = () => get('SELECT coalesce(sum(paise), 0) AS s, count(*) AS n FROM received_donation');
const load = (csv, o = {}) => importFile(csv, o, 'accounts');

const FORM = `Timestamp,Donor name,Phone,Email,Amount,Mode,Cause,Centre,Collected by,Deposited by,Reference
10/12/2026 11:00:00,Meera Shah,9810000001,,500,Cash,Meals,Nagpur,Rakesh Kumar,Rakesh Kumar,
10/12/2026 11:05:00,Suresh Patil,9810000002,,700,Cash,Education,Nagpur,Rakesh Kumar,Rakesh Kumar,
10/12/2026 11:06:00,Kavita Joshi,,,300,Cash,Education,Pune,Anita Rao,Anita Rao,
10/12/2026 11:06:00,Kavita Joshi,,,300,Cash,Education,Pune,Anita Rao,Anita Rao,
`;

test('cash on the offline form waits for the bank entry, links to the real donor and stays cash', () => {
  const r = load(FORM);
  assert.deepEqual([r.source, r.matched, r.review], ['offline', 3, 1]); // the second Kavita has only a name, so staff decide
  assert.equal(total().n, 0, 'nothing counts as received yet');

  const bank = load('Date,Narration,Ref No,Debit,Credit\n12/12/2026,CASH DEP RAKESH KUMAR NAGPUR,,,500\n');
  assert.equal(bank.review, 1);
  const [line] = listImports('review');
  assert.equal(line.suggest_name, 'Meera Shah');
  assert.match(line.reason, /Cash from Meera Shah .*matches \(Rakesh Kumar\)/);
  const donation = line.suggest_donation_id;
  assert.equal(waitingFor(line.id)[0].id, donation);

  assert.deepEqual(resolveImport(line.id, { action: 'confirm', donationIds: [donation] }, 'accounts'), [donation]);
  const g = get('SELECT * FROM donation WHERE id = ?', donation);
  assert.deepEqual([g.status, g.method, g.deposited_by, g.confirmed_by, g.received_at.slice(0, 10)], ['received', 'cash', 'Rakesh Kumar', 'accounts', '2026-12-10']);
  assert.ok(g.receipt_no);
  assert.throws(() => resolveImport(line.id, { action: 'confirm', donationIds: [donation] }, 'accounts'), UserError);

  const kavita = listImports('review').find((x) => x.name === 'Kavita Joshi');
  assert.deepEqual(resolveImport(kavita.id, { action: 'donor', donorId: kavita.suggest_donor_id }, 'accounts'), []);
  const waits = get('SELECT status, receipt_no FROM donation ORDER BY id DESC LIMIT 1');
  assert.deepEqual([waits.status, waits.receipt_no], ['pending', null], 'no receipt number before the bank shows the money');
});

test('one deposit for several cash donations: the sum must match', () => {
  load('Timestamp,Donor name,Phone,Amount,Mode,Deposited by\n11/12/2026,Leela Nair,9810000011,200,Cash,Rakesh Kumar\n');
  load('Date,Narration,Ref No,Debit,Credit\n13/12/2026,CDM CASH RAKESH KUMAR,,,900\n');
  const [line] = listImports('review');
  assert.match(line.reason, /Equals the 2 donations waiting from Rakesh Kumar/);
  const mine = waitingFor(line.id).filter((g) => g.likely).map((g) => g.id);
  assert.throws(() => resolveImport(line.id, { action: 'confirm', donationIds: [mine[0]] }, 'accounts'), /add up to/);
  assert.equal(resolveImport(line.id, { action: 'confirm', donationIds: mine }, 'accounts').length, 2);
});

test('a bank entry with no clue is unidentified, never guessed; staff can record it as anonymous', () => {
  load('Date,Narration,Ref No,Debit,Credit\n14/12/2026,BY TRANSFER 0099,,,1234\n');
  const [line] = listImports('unidentified');
  assert.equal(line.suggest_donor_id, null);
  const before = total();
  const [id] = resolveImport(line.id, { action: 'donor', anonymous: true }, 'accounts');
  assert.equal(get('SELECT d.name FROM donation g JOIN donor d ON d.id = g.donor_id WHERE g.id = ?', id).name, 'Anonymous');
  assert.equal(total().s, before.s + 123400);
});

const RZP = (rows) => 'Payment ID,Amount,Currency,Status,Payment Method,Customer Email,Customer Contact,Created At,Amount Refunded,Description,International\n' + rows;
test('Razorpay export: asks for the unit, skips failed payments, keeps refunds, never counts a payment twice', () => {
  const csv = RZP(`pay_AAAAAAAAAAAA01,500,INR,captured,upi,asha@example.com,+919820000001,14/12/2026 10:00:00,0,Web donation,false
pay_AAAAAAAAAAAA02,800,INR,failed,card,x@example.com,+919820000002,14/12/2026 10:00:00,0,,false
pay_AAAAAAAAAAAA03,1000,INR,captured,card,ben@example.com,+14155550100,14/12/2026 10:00:00,0,,true
pay_AAAAAAAAAAAA04,900,INR,captured,upi,other@example.com,+919810000001,14/12/2026 10:00:00,0,,false
`);
  assert.throws(() => load(csv), (e) => e.ask === 'unit' && /₹500 or ₹5/.test(e.message));
  const before = total();
  const r = load(csv, { unit: 'rupees' });
  assert.deepEqual([r.matched, r.ignored, r.review], [2, 1, 1]);
  assert.match(listImports('review')[0].reason, /FCRA/);
  assert.equal(total().s, before.s + 140000);
  assert.equal(load(csv, { unit: 'rupees' }).duplicate, 4, 'the same file changes nothing');
  assert.equal(total().s, before.s + 140000);
  // A later export of the same payment, now half refunded. The unit is known from the first import.
  const later = load(RZP('pay_AAAAAAAAAAAA01,500,INR,captured,upi,asha@example.com,+919820000001,14/12/2026 10:00:00,250,Web donation,false\n'));
  assert.equal(later.duplicate, 1);
  assert.equal(total().s, before.s + 115000);
});

test('a shared phone with another name is only suggested, never merged', () => {
  const donors = get('SELECT count(*) AS n FROM donor').n;
  load('Donation ID,Date,Donor name,Phone,Amount\nGI1234567890,2026-12-15,Ravi Shah,9810000001,250\n');
  const line = listImports('review').find((r) => r.name === 'Ravi Shah');
  assert.match(line.reason, /belongs to Meera Shah, but the row says Ravi Shah/);
  assert.equal(get('SELECT count(*) AS n FROM donor').n, donors);
  resolveImport(line.id, { action: 'donor', name: 'Ravi Shah' }, 'accounts');
  assert.equal(all("SELECT id FROM donor WHERE phone = '919810000001'").length, 2, 'two people, one phone');
});

test('dates with the month first are recognised from the file itself', () => {
  const { rows } = readFile('Date,Narration,Credit\n12/05/2026,x,1\n12/14/2026,y,2\n');
  assert.deepEqual(rows.map((r) => r.date), ['2026-12-05', '2026-12-14']);
  assert.deepEqual(readFile('Date,Narration,Credit\n05/12/2026,x,1\n').rows.map((r) => r.date), ['2026-12-05']);
});

test('bank lines for Razorpay settlements are set aside so donations are not counted twice; short cheque numbers prove nothing', () => {
  const r = load('Date,Narration,Ref No,Credit\n16/12/2026,NEFT RAZORPAY SOFTWARE PVT LTD,HDFC0000123456789,5000\n16/12/2026,CHQ DEP A,000123,50\n17/12/2026,CHQ DEP B,000123,60\n');
  assert.deepEqual([r.ignored, r.unidentified, r.duplicate], [1, 2, 0]);
});

test('SMS and statement of the same credit count once', () => {
  assert.equal(recordCredit({ amount_paise: 77700, narration: 'credited', utr: '612345678901' }, 'sms').status, 'unidentified');
  assert.equal(load('Date,Narration,Ref No,Credit\n16/12/2026,UPI/612345678901/X,612345678901,777\n').duplicate, 1);
});

test('merging two records keeps the full history and can be undone', () => {
  const id = (n) => get('SELECT id FROM donor WHERE name = ?', n).id, [a, b] = [id('Suresh Patil'), id('Leela Nair')];
  const sum = (d) => get('SELECT coalesce(sum(paise), 0) AS s FROM received_donation WHERE donor_id = ?', d).s, [x, y] = [sum(a), sum(b)];
  const merge = mergeDonors(a, b, 'admin');
  assert.deepEqual([sum(a), sum(b)], [0, x + y]);
  assert.throws(() => mergeDonors(a, b, 'admin'), UserError);
  undoMerge(merge, 'admin');
  assert.deepEqual([sum(a), sum(b)], [x, y]);
  assert.throws(() => undoMerge(merge, 'admin'), UserError);
});

test('a correction keeps the old entry and needs a reason', () => {
  const g = get("SELECT * FROM donation WHERE gateway_id = 'pay_AAAAAAAAAAAA04'"), before = total();
  assert.throws(() => correctDonation(g.id, { amount: '90' }, 'accounts'), /reason/);
  const fresh = correctDonation(g.id, { amount: '90', reason: 'typed one zero too many' }, 'accounts');
  assert.deepEqual([get('SELECT status FROM donation WHERE id = ?', g.id).status, get('SELECT corrects FROM donation WHERE id = ?', fresh).corrects], ['void', g.id]);
  assert.equal(total().s, before.s - 81000);
  assert.equal(load(RZP('pay_AAAAAAAAAAAA04,900,INR,captured,upi,other@example.com,+919810000001,14/12/2026 10:00:00,0,again,false\n'), { unit: 'rupees' }).duplicate, 1, 'the payment ID moved to the new entry');
});
