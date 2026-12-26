import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
process.env.UPI_VPA = 'upay@sbi';
process.env.PAN_KEY = 'ab'.repeat(32);
const p = await import('../src/payments.js');
const { recordCredit, importFile } = await import('../src/imports.js');
const { all, get } = await import('../src/db.js');
const credit = (c) => recordCredit(c, 'sms-alert');

test('toPaise is exact and rejects junk', () => {
  assert.equal(p.toPaise('2,000.37'), 200037);
  assert.equal(p.toPaise('₹ 500.5'), 50050);
  assert.equal(p.toPaise('12'), 1200);
  assert.equal(p.toPaise('1.234'), null);
  assert.equal(p.toPaise(''), null);
});

test('intents for the same amount get distinct paise tags and a valid UPI link', () => {
  const a = p.createIntent({ phone: '919800000001', name: 'Asha', amount: 500 });
  const b = p.createIntent({ phone: '919800000002', name: 'Ravi', amount: 500 });
  assert.notEqual(a.payable_paise, b.payable_paise);
  for (const i of [a, b]) assert.ok(i.payable_paise > 50000 && i.payable_paise < 50100);
  assert.match(p.upiLink(a), new RegExp(`^upi://pay\\?pa=upay@sbi&pn=UPAY&am=${p.rupees(a.payable_paise)}&cu=INR&tr=${a.ref_code}`));
  assert.throws(() => p.createIntent({ phone: '919800000001', amount: 0 }), p.UserError);
});

test('statement import matches by ref, UTR and amount; is idempotent; receipts are sequential', () => {
  const byRef = p.createIntent({ phone: '919800000003', amount: 1000 });
  const byUtr = p.createIntent({ phone: '919800000004', amount: 2000 });
  const byAmt = p.createIntent({ phone: '919800000005', amount: 3000 });
  p.reportUtr(byUtr.donor_id, '412345678901');

  const csv = `Statement of account,,,,
Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.
01/12/26,"UPI/CR/400000000001/ASHA/asha@okaxis/Donation ${byRef.ref_code}",400000000001,,"${p.rupees(byRef.payable_paise)}"
01/12/26,UPI/CR/412345678901/RAVI/ravi@ybl,412345678901,,${p.rupees(byUtr.payable_paise)}
01/12/26,UPI/CR/499999999999/MEERA/meera@paytm,499999999999,,${p.rupees(byAmt.payable_paise)}
02/12/26,NEFT/SBIN0001234/UNKNOWN DONOR,N123,,777.00
02/12/26,ATM WITHDRAWAL,,500.00,
`;
  const first = importFile(csv, {}, 'statement');
  assert.deepEqual([first.source, first.rows, first.matched, first.unidentified], ['bank', 4, 4, 0]); // the unknown payer is recorded under the name the bank writes
  const paid = [byRef, byUtr, byAmt].map((i) => p.intentByToken(i.token));
  assert.deepEqual(first.paid, paid.map((i) => i.donation_id));
  assert.deepEqual(paid.map((i) => [i.status, i.donation_paise]), [byRef, byUtr, byAmt].map((i) => ['paid', i.payable_paise]));
  const n = paid.map((i) => Number(i.receipt_no.split('/').pop()));
  assert.deepEqual(n, [n[0], n[0] + 1, n[0] + 2]);
  assert.match(paid[0].receipt_no, /^UPAY\/\d\d-\d\d\/\d{6}$/);

  // Same file again: nothing double counted.
  const before = get('SELECT count(*) n, sum(paise) s FROM received_donation');
  assert.equal(importFile(csv, {}, 'statement').duplicate, 4);
  // A bank alert for an already-paid intent only confirms it; no second receipt.
  assert.deepEqual(credit({ amount_paise: byRef.payable_paise, narration: byRef.ref_code }), { status: 'duplicate', paid: [] });
  assert.equal(p.markPaid(byRef.id, { by: 'admin' }), null);
  assert.deepEqual(get('SELECT count(*) n, sum(paise) s FROM received_donation'), before);
  // A new bank reference for the same tagged amount is a second real payment, so staff must look at it.
  assert.equal(credit({ amount_paise: byAmt.payable_paise, narration: 'UPI', utr: '488888888888' }).status, 'review');
});

test('web donor without phone: token flow from intent to paid receipt', () => {
  const i = p.createIntent({ amount: 251, name: 'Asha', pan: 'abcde1234f', email: 'Asha@Example.com', channel: 'web' });
  assert.match(i.token, p.TOKEN_RE);
  assert.equal(p.intentByToken(i.token).pan, 'ABCDE1234F');
  assert.equal(p.intentByToken('x'.repeat(22)), null);
  assert.equal(p.intentByToken(String(i.id)), null); // never by sequential id
  assert.notEqual(all('SELECT donor_pan FROM intent WHERE id = ?', i.id)[0].donor_pan, 'ABCDE1234F'); // encrypted in the database
  const r = credit({ amount_paise: i.payable_paise, narration: 'credited', utr: '400000000777' });
  assert.equal(r.status, 'matched');
  const after = p.intentByToken(i.token);
  assert.equal(after.status, 'paid');
  assert.equal(after.receipt_no.startsWith('UPAY/'), true);
  assert.equal(after.utr, '400000000777');
  // Same email again reuses the donor.
  assert.equal(p.createIntent({ amount: 5, email: 'asha@example.com' }).donor_id, i.donor_id);
});

test('bad donor details are rejected with a friendly message', () => {
  assert.throws(() => p.createIntent({ amount: 10, pan: 'BAD' }), p.UserError);
  assert.throws(() => p.createIntent({ amount: 10, phone: '12' }), p.UserError);
  assert.throws(() => p.createIntent({ amount: 10, email: 'nope' }), p.UserError);
  assert.throws(() => p.createIntent({ amount: 10.5 }), p.UserError);
});

test('paise tags: 99 per rupee amount, a paid tag is not reused, then the next rupee is suggested', () => {
  const first = p.createIntent({ amount: 700 });
  p.markPaid(first.id, { by: 'test' });
  const rest = Array.from({ length: 98 }, () => p.createIntent({ amount: 700 }));
  const tags = new Set([first, ...rest].map((i) => i.payable_paise));
  assert.equal(tags.size, 99);
  assert.throws(() => p.createIntent({ amount: 700 }), /₹701/);
  // A repeated alert for the paid intent confirms it and pays nothing else.
  assert.deepEqual(credit({ amount_paise: first.payable_paise, narration: 'repeat' }), { status: 'duplicate', paid: [] });
});

test('amount in words uses Indian numbering', () => {
  assert.equal(p.inWords(150037), 'Rupees One Thousand Five Hundred and Thirty Seven Paise Only');
  assert.equal(p.inWords(1250000000), 'Rupees One Crore Twenty Five Lakh Only');
  assert.equal(p.inWords(10100), 'Rupees One Hundred One Only');
});

test('web donors must give a name and an Indian mobile number', () => {
  for (const phone of ['9800000001', '+91 98000 00001', '09800000001']) assert.equal(p.requireContact({ name: 'Asha', phone }), '919800000001');
  assert.throws(() => p.requireContact({ name: ' ', phone: '9800000001' }), p.UserError);
  for (const phone of [undefined, '', '12345', '1234567890']) assert.throws(() => p.requireContact({ name: 'Asha', phone }), p.UserError);
});

test("typing another donor's number never reveals that donor's name or PAN", () => {
  const phone = '9811100001';
  const owner = p.createIntent({ amount: 20, name: 'Owner', pan: 'ABCDE1234F', phone });
  const other = p.createIntent({ amount: 20, name: 'Other', phone });
  assert.deepEqual([p.intentByToken(other.token).name, p.intentByToken(other.token).pan], ['Other', null]);
  assert.deepEqual([p.intentByToken(owner.token).name, p.intentByToken(owner.token).pan], ['Owner', 'ABCDE1234F']);
});
