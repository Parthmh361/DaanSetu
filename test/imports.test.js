import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:', UPI_VPA: 'ngo@bank', PAN_KEY: 'ab'.repeat(32) });
const { importFile, recordCredit, recordCash, claimPayment, undoMatch, waitingFor, resolveImport, readFile, payerKey, payerName } = await import('../src/imports.js');
const { all, get, run, istDay, saveSetting } = await import('../src/db.js');
const { UserError } = await import('../src/payments.js');
const { mergeDonors, undoMerge, correctDonation } = await import('../src/donors.js');

run("INSERT INTO centre(name, city) VALUES ('Nagpur', 'Nagpur')");
saveSetting('thankFrom', istDay(Date.now() - 25 * 864e5)); // the app's first day
const iso = (ago) => istDay(Date.now() - ago * 864e5), on = (ago) => iso(ago).split('-').reverse().join('/');
const listImports = (status) => all('SELECT r.*, d.name AS suggest_name FROM raw_import r LEFT JOIN donor d ON d.id = r.suggest_donor_id WHERE r.status = ? ORDER BY r.id DESC', status);
const total = () => get('SELECT coalesce(sum(paise), 0) AS s, count(*) AS n FROM received_donation');
const load = (csv, o = {}) => importFile(csv, o, 'accounts');

const FORM = `Timestamp,Donor name,Phone,Email,Amount,Mode,Cause,Centre,Collected by,Deposited by,Reference
${on(16)} 11:00:00,Meera Shah,9810000001,,500,Cash,Meals,Nagpur,Rakesh Kumar,Rakesh Kumar,
${on(16)} 11:05:00,Suresh Patil,9810000002,,700,Cash,Education,Nagpur,Rakesh Kumar,Rakesh Kumar,
${on(16)} 11:06:00,Kavita Joshi,,,300,Cash,Education,Pune,Anita Rao,Anita Rao,
${on(16)} 11:06:00,Kavita Joshi,,,300,Cash,Education,Pune,Anita Rao,Anita Rao,
`;

test('cash on the offline form waits for the bank entry, links to the real donor and stays cash', () => {
  const r = load(FORM);
  assert.deepEqual([r.source, r.matched, r.review], ['offline', 3, 1]); // the second Kavita has only a name, so staff decide
  assert.equal(total().n, 0, 'nothing counts as received yet');

  const bank = load(`Date,Narration,Ref No,Debit,Credit\n${on(14)},CASH DEP RAKESH KUMAR NAGPUR,,,500\n`);
  assert.equal(bank.review, 1);
  const [line] = listImports('review');
  assert.equal(line.suggest_name, 'Meera Shah');
  assert.match(line.reason, /Cash from Meera Shah .*matches \(Rakesh Kumar\)/);
  const donation = line.suggest_donation_id;
  assert.equal(waitingFor(line)[0].id, donation);

  assert.deepEqual(resolveImport(line.id, { action: 'confirm', donationIds: [donation] }, 'accounts'), [donation]);
  const g = get('SELECT * FROM donation WHERE id = ?', donation);
  assert.deepEqual([g.status, g.method, g.deposited_by, g.confirmed_by, g.received_at.slice(0, 10)], ['received', 'cash', 'Rakesh Kumar', 'accounts', iso(16)]);
  assert.ok(g.receipt_no);
  assert.throws(() => resolveImport(line.id, { action: 'confirm', donationIds: [donation] }, 'accounts'), UserError);

  const kavita = listImports('review').find((x) => x.name === 'Kavita Joshi');
  assert.deepEqual(resolveImport(kavita.id, { action: 'donor', donorId: kavita.suggest_donor_id }, 'accounts'), []);
  const waits = get('SELECT status, receipt_no FROM donation ORDER BY id DESC LIMIT 1');
  assert.deepEqual([waits.status, waits.receipt_no], ['pending', null], 'no receipt number before the bank shows the money');
});

test('one deposit for several cash donations: the sum must match', () => {
  load(`Timestamp,Donor name,Phone,Amount,Mode,Deposited by\n${on(15)},Leela Nair,9810000011,200,Cash,Rakesh Kumar\n`);
  load(`Date,Narration,Ref No,Debit,Credit\n${on(13)},CDM CASH RAKESH KUMAR,,,900\n`);
  const [line] = listImports('review');
  assert.match(line.reason, /Rakesh Kumar still has ₹900 from 2 donors/);
  const mine = waitingFor(line).filter((g) => g.likely).map((g) => g.id);
  assert.throws(() => resolveImport(line.id, { action: 'confirm', donationIds: [mine[0]] }, 'accounts'), /add up to/);
  assert.equal(resolveImport(line.id, { action: 'confirm', donationIds: mine }, 'accounts').length, 2);
});

test('a bank entry with no clue is unidentified, never guessed; staff can record it as anonymous', () => {
  load(`Date,Narration,Ref No,Debit,Credit\n${on(12)},BY TRANSFER 0099,,,1234\n`);
  const [line] = listImports('unidentified');
  assert.equal(line.suggest_donor_id, null);
  const before = total();
  assert.deepEqual(resolveImport(line.id, { action: 'donor', anonymous: true }, 'accounts'), [], 'nobody to thank');
  const { donation_id: id } = get('SELECT donation_id FROM raw_import WHERE id = ?', line.id);
  assert.equal(get('SELECT d.name FROM donation g JOIN donor d ON d.id = g.donor_id WHERE g.id = ?', id).name, 'Anonymous');
  assert.equal(total().s, before.s + 123400);
});

const RZP = (rows) => 'Payment ID,Amount,Currency,Status,Payment Method,Customer Email,Customer Contact,Created At,Amount Refunded,Description,International\n' + rows;
test('Razorpay export: asks for the unit, skips failed payments, keeps refunds, never counts a payment twice', () => {
  const csv = RZP(`pay_AAAAAAAAAAAA01,500,INR,captured,upi,asha@example.com,+919820000001,${on(12)} 10:00:00,0,Web donation,false
pay_AAAAAAAAAAAA02,800,INR,failed,card,x@example.com,+919820000002,${on(12)} 10:00:00,0,,false
pay_AAAAAAAAAAAA03,1000,INR,captured,card,ben@example.com,+14155550100,${on(12)} 10:00:00,0,,true
pay_AAAAAAAAAAAA04,900,INR,captured,upi,other@example.com,+919810000001,${on(12)} 10:00:00,0,,false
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
  const later = load(RZP(`pay_AAAAAAAAAAAA01,500,INR,captured,upi,asha@example.com,+919820000001,${on(12)} 10:00:00,250,Web donation,false\n`));
  assert.equal(later.duplicate, 1);
  assert.equal(total().s, before.s + 115000);
});

test('a shared phone with another name is only suggested, never merged', () => {
  const donors = get('SELECT count(*) AS n FROM donor').n;
  load(`Donation ID,Date,Donor name,Phone,Amount\nGI1234567890,${iso(11)},Ravi Shah,9810000001,250\n`);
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

test('bank lines for Razorpay settlements and interest are set aside; short cheque numbers prove nothing', () => {
  const r = load(`Date,Narration,Ref No,Credit\n${on(10)},NEFT RAZORPAY SOFTWARE PVT LTD,HDFC0000123456789,5000\n${on(10)},CHQ DEP A,000123,50\n${on(9)},CHQ DEP B,000123,60\n${on(9)},SB INT CR 01-10 TO 31-12,,412\n`);
  assert.deepEqual([r.ignored, r.unidentified, r.duplicate], [2, 2, 0]);
});

test('SMS and statement of the same credit count once', () => {
  assert.equal(recordCredit({ amount_paise: 77700, narration: 'credited', utr: '612345678901' }, 'sms').status, 'unidentified');
  assert.equal(load(`Date,Narration,Ref No,Credit\n${on(10)},UPI/612345678901/X,612345678901,777\n`).unidentified, 1, 'the statement takes over, because it says more');
  assert.deepEqual(all("SELECT source, status FROM raw_import WHERE external_id = '612345678901' ORDER BY id").map((r) => `${r.source} ${r.status}`), ['sms duplicate', 'bank unidentified']);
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
  assert.equal(load(RZP(`pay_AAAAAAAAAAAA04,900,INR,captured,upi,other@example.com,+919810000001,${on(12)} 10:00:00,0,again,false\n`), { unit: 'rupees' }).duplicate, 1, 'the payment ID moved to the new entry');
});

// ---------- Payers the app remembers ----------
let ref = 700000000000;
const bank = (rows) => load(`Date,Narration,Ref No,Credit\n${rows.map(([ago, text, rupees, utr = ++ref]) => `${on(ago)},${text.replace('#', utr)},${utr},${rupees}`).join('\n')}\n`);
const donors = (...names) => names.map((n) => Number(run('INSERT INTO donor(name) VALUES (?)', n).lastInsertRowid));
const from = (donor) => all("SELECT * FROM donation WHERE donor_id = ? AND status != 'void' ORDER BY id", donor);

test('UPI IDs are read from the way different banks write them', () => {
  for (const [text, key] of [['UPI/CR/612345678902/RAKESH SHARMA/HDFC/RK.Sharma@okhdfcbank/Donation', 'rk.sharma@okhdfcbank'], ['UPI-RAKESH SHARMA-RK.SHARMA@OKHDFCBANK-HDFC0001234-612345678902-GIFT', 'rk.sharma@okhdfcbank'],
    ['TO TRANSFER-UPI/CR/612345678902/RAKESH S/HDFC/rk.sharma/UPI', 'rakesh s|hdfc|rk.sharma'], ['UPI/P2A/612345678902/RAKESH SHARMA/HDFC BANK', null], ['Rs.500 credited to ngo@bank from 9820012345@ybl (UPI 612345678902).', '9820012345@ybl'], ['Mail accounts@upay.org about this', null]]) assert.equal(payerKey(text), key, text);
});

test('a UPI ID is asked about once; the answer also settles the other open lines, and a wrong match can be undone', () => {
  const [rakesh, ravi] = donors('Rakesh Sharma', 'Ravi Sharma'), text = 'UPI/CR/#/R SHARMA/HDFC/rk.sharma@okhdfcbank/Donation';
  for (const d of [rakesh, ravi]) run("INSERT INTO donation(donor_id, amount_paise, method, channel, status, received_at) VALUES (?, 200000, 'upi', 'razorpay', 'received', ?)", d, `${iso(d === rakesh ? 38 : 300)} 06:30:00`);
  assert.equal(bank([[8, text, 2000], [7, text, 1500]]).review, 2);
  const [second, line] = listImports('review').filter((r) => r.payer === 'rk.sharma@okhdfcbank');
  assert.deepEqual([line.ask, JSON.parse(line.likely)], ['who', [rakesh, ravi]], 'both gave this amount before, Rakesh a month ago');
  assert.deepEqual(JSON.parse(second.likely), [rakesh], 'another amount, but again a month later');
  assert.equal(from(rakesh).length, 1, 'nothing is matched by name alone');

  assert.equal(resolveImport(line.id, { action: 'donor', donorId: rakesh }, 'accounts').length, 2);
  const next = bank([[2, text, 900]]);
  assert.deepEqual([next.matched, next.paid.length], [1, 1]);
  assert.deepEqual(from(rakesh).map((g) => g.amount_paise / 100), [2000, 2000, 1500, 900]);
  assert.ok(from(rakesh).slice(1).every((g) => g.receipt_no));

  undoMatch(next.paid[0], 'accounts');
  assert.equal(from(rakesh).length, 3);
  assert.equal(listImports('review')[0].amount_paise, 90000);
  assert.equal(bank([[1, text, 800]]).matched, 0, 'the UPI ID is forgotten, and its next payment waits for the same answer');
});

test('a mobile number in a UPI ID finds its donor, but not when a family shares it', () => {
  const [a, b, c] = donors('Farida Khan', 'Imran Khan', 'Salma Ali');
  run("UPDATE donor SET phone = '919811100001' WHERE id = ?", a);
  run("UPDATE donor SET phone = '919811100002' WHERE id IN (?, ?)", b, c);
  assert.deepEqual([bank([[3, 'UPI/#/9811100001@ybl', 321]]).matched, bank([[3, 'UPI/#/9811100002@ybl', 321]]).matched], [1, 0]);
  assert.deepEqual(JSON.parse(listImports('review')[0].likely), [b, c]);
  assert.equal(from(a).length, 1);
});

test('a donor’s payment reference names the payer, before or after the bank line, and never counts without it', () => {
  const [asha, vikram, other] = donors('Asha Rao', 'Vikram Rao', 'Somebody Else'), a = String(++ref), b = String(++ref), c = String(++ref), e = String(++ref);
  [asha, vikram, other].forEach((d, i) => run('UPDATE donor SET phone = ? WHERE id = ?', `91982000000${i}`, d)); // they wrote to us
  assert.equal(claimPayment(asha, { utr: a, paise: 60000 }).state, 'wait');
  assert.equal(from(asha).length, 0, 'a screenshot is not money');
  assert.deepEqual(bank([[1, 'UPI/#/HDFC', 600, a]]).paid, [from(asha)[0].id]);
  assert.equal(claimPayment(asha, { utr: a }).state, 'known');
  assert.equal(claimPayment(other, { utr: a }).state, 'other');

  assert.equal(recordCredit({ amount_paise: 70000, narration: `credited by Rs.700 UPI ref ${b}`, utr: b, txn_date: iso(0) }, 'sms').status, 'unidentified');
  const found = claimPayment(vikram, { utr: b });
  assert.deepEqual([found.state, from(vikram)[0].id], ['found', found.donation]);

  claimPayment(asha, { utr: c }); claimPayment(vikram, { utr: c });
  assert.equal(bank([[0, 'UPI/#/HDFC', 50, c]]).review, 1, 'two donors for one payment: staff decide');
  claimPayment(asha, { utr: e, paise: 500000 });
  assert.equal(bank([[0, 'UPI/#/HDFC', 5, e]]).review, 1, 'the amount in the screenshot is not what the bank shows');
  assert.match(listImports('review')[0].reason, /says it was ₹5,000/);
  assert.deepEqual([from(asha).length, from(vikram).length], [1, 1]);
  for (let i = 0; i < 5; i++) claimPayment(other, { utr: String(++ref) });
  assert.equal(claimPayment(other, { utr: String(++ref) }).state, 'many');

  const [line] = listImports('review').filter((r) => r.external_id === c), [g] = (resolveImport(line.id, { action: 'donor', anonymous: true }, 'accounts'), all('SELECT id FROM donation WHERE gateway_id = ?', c));
  const late = claimPayment(vikram, { utr: c });
  assert.deepEqual([late.state, get('SELECT status FROM donation WHERE id = ?', g.id).status, from(vikram).length], ['found', 'void', 2], 'money nobody knew goes to the donor who has its reference');
});

test('a volunteer who banks collected cash is remembered as that, never as the donor', () => {
  const cash = (paise, name, phone) => recordCash({ paise, name, phone, collected: 'Deepak Jain', text: `cash ${paise} ${name}` }, 'fund'), upi = 'UPI/CR/#/DEEPAK JAIN/SBIN/deepak.j@oksbi/cash';
  assert.equal(cash(43000, 'Gita Sen', '919811200001').status, 'matched');
  assert.equal(cash(43000, 'Gita Sen', '919811200001').repeated, true, 'the same sentence twice is one donation, until staff say otherwise');
  bank([[0, upi, 430]]);
  const line = listImports('review')[0];
  assert.deepEqual([line.ask, waitingFor(line)[0].name], ['cash', 'Gita Sen']);
  assert.equal(resolveImport(line.id, { action: 'confirm', donationIds: [line.suggest_donation_id] }, 'accounts').length, 1);

  cash(20000, 'Hari Das', '919811200002'); cash(31000, 'Indu Pal', '919811200003');
  const both = bank([[0, upi, 510]]);
  assert.deepEqual([both.matched, both.paid.length], [1, 2], 'the sum of all cash waiting from this volunteer');
  cash(11000, 'Jyoti Roy', '919811200004');
  assert.equal(bank([[0, upi, 100]]).review, 1);
  assert.match(listImports('review')[0].reason, /Deepak Jain banked ₹100, but the cash waiting from them is ₹110/);
  assert.equal(get("SELECT count(*) AS n FROM donor WHERE name = 'Deepak Jain'").n, 0);
});

test('payments from before the app’s first day are recorded without a receipt number, and nobody is thanked again', () => {
  const r = load(`Timestamp,Donor name,Phone,Amount,Mode\n${on(60)},Old Friend,9811300001,400,Cash\n`), g = get("SELECT g.* FROM donation g JOIN donor d ON d.id = g.donor_id WHERE d.name = 'Old Friend'");
  assert.deepEqual([r.matched, r.paid.length, g.status, g.receipt_no], [1, 0, 'received', null], 'cash of that time was banked long ago');
});

test('a new payer gets a record of their own from the statement, and the first message with the payment reference joins it to a phone', () => {
  assert.deepEqual(['UPI-PRIYA NAIR-PRIYANAIR@OKSBI-SBIN0001234-512345678901-UPI', 'UPI/512345678901/Payment from Ph/priyanair@ybl/State Bank', 'NEFT CR-SBIN0001234-EXCELLON SOFTWARE PVT LTD-UPAY-SBINN52024123456', 'CASH DEPOSIT BRANCH 0123'].map(payerName), ['Priya Nair', null, 'Excellon Software Pvt Ltd', null]);
  const utr = String(++ref), text = 'UPI-PRIYA NAIR-PRIYANAIR@OKSBI-SBIN0001234-#-UPI';
  assert.equal(bank([[2, text, 250, utr], [1, text, 350]]).matched, 2, 'a small first payment asks nobody');
  const priya = get("SELECT * FROM donor WHERE name = 'Priya Nair'");
  assert.equal(from(priya.id).length, 2);
  assert.equal(bank([[1, 'UPI-NEW PAYER-NEWPAYER@OKSBI-SBIN0001234-#-UPI', 9000]]).review, 1, 'a large one does');

  const chat = Number(run("INSERT INTO donor(jid) VALUES ('919811400001@s.whatsapp.net')").lastInsertRowid);
  assert.equal(claimPayment(chat, { utr }).state, 'found');
  assert.equal(get('SELECT merged_into FROM donor WHERE id = ?', priya.id).merged_into, chat);
});

test('cash that staff confirmed with a deposit slip is not counted again when the bank shows it', () => {
  const ids = [[12000, 'Uma Rao', '919811500001'], [13000, 'Vimal Shah', '919811500002']].map(([paise, name, phone]) => recordCash({ paise, name, phone, collected: 'Neha Gupta', text: `cash ${name}` }, 'fund').done);
  for (const id of ids) run("UPDATE donation SET status = 'received', receipt_no = 'SLIP/' || id, confirmed_by = 'accounts' WHERE id = ?", id);
  const before = total();
  assert.equal(load(`Date,Narration,Ref No,Credit\n${on(0)},CASH DEPOSIT SITABULDI,,250\n`).review, 1);
  const [line] = listImports('review');
  assert.deepEqual([line.ask, line.reason], ['same', 'Neha Gupta already confirmed this cash with a deposit slip']);
  resolveImport(line.id, { action: 'same', donationId: line.suggest_donation_id }, 'accounts');
  assert.deepEqual(total(), before);
  assert.equal(load(`Date,Narration,Ref No,Credit\n${on(0)},CASH DEPOSIT KALMESHWAR,,250\n`).unidentified, 1, 'other cash of the same amount is asked about again');
});

test('a named UPI payment is its payer’s own donation, even when cash of the same amount is waiting', () => {
  recordCash({ paise: 65100, name: 'Kavita Iyer', phone: '919812300001', collected: 'Leela Bhat', text: 'cash 651 kavita' }, 'x');
  const pay = (text, ref) => importFile(`Date,Narration,Ref No,Credit\n${on(0)},${text},${ref},651\n`, { source: 'bank' }, 'x');
  assert.equal(pay('UPI-FARHAN SINHA-FARHAN149@OKAXIS-HDFC0000001-641000000001-UPI', '641000000001').matched, 1);
  assert.equal(pay('UPI-LEELA BHAT-LEELA.B@OKAXIS-HDFC0000001-641000000002-UPI', '641000000002').review, 1, 'she has the cash');
  assert.equal(pay('CASH DEP SURESH PATIL', '').review, 1, 'cash is always asked about');
});

test('typed cash that needs an answer stays cash, with its cause and with who has it', () => {
  run("INSERT INTO donor(name, phone) VALUES ('Tara Bose', '919811600001')");
  const r = recordCash({ paise: 45000, name: 'Tara Bose', phone: '919811600002', cause: 'Child Education', collected: 'Neha Gupta', text: 'cash 450 tara' }, 'x');
  assert.equal(r.status, 'review', 'the same name with another phone number');
  resolveImport(r.rawId, { action: 'donor', name: 'Tara Bose', phone: '919811600002' }, 'x');
  assert.deepEqual({ ...get("SELECT g.method, g.cause, g.deposited_by, g.status FROM donation g JOIN donor d ON d.id = g.donor_id WHERE d.phone = '919811600002'") }, { method: 'cash', cause: 'Child Education', deposited_by: 'Neha Gupta', status: 'pending' });
});
