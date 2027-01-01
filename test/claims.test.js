// A volunteer gets money back: the bill on WhatsApp, a yes from somebody else, the payment by accounts, and the line in the expenses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'claims-'));
Object.assign(process.env, { DB_PATH: ':memory:', MEDIA_DIR: dir, UPI_VPA: 'ngo@bank', PUBLIC_URL: 'https://donate.example.org' });
const { all, get, run, istDay, setting, saveSetting } = await import('../src/db.js');
const { incoming, transport } = await import('../src/whatsapp.js');
const { cards, autoCards, answer, forgetCards } = await import('../src/cards.js');
const { importExpenses, start } = await import('../src/ledger.js');
const { checkLink } = await import('../src/secure.js');
const { bill, readBill } = await import('../src/claims.js');
await import('../src/chat.js');
test.after(() => rmSync(dir, { recursive: true, force: true }));

let n = 0, text = '', pic = 0;
const out = [], today = istDay(), slash = today.split('-').reverse().join('/');
transport.send = async (to, m) => { out.push({ to: to.phone, ...m }); return { id: `out-${++n}` }; };
bill.read = async () => text;
run("INSERT INTO centre(id, name, code) VALUES (1, 'Narsala', '0101'), (2, 'Kumbhari', '0102')");
const PHONE = { priya: '919830000011', ravi: '919830000012', acc: '919830000013', boss: '919830000014' };
for (const [login, name, role, centre] of [['priya', 'Priya', 'coordinator', 1], ['ravi', 'Ravi', 'coordinator', 1], ['acc', 'Meera', 'accounts', null], ['boss', 'Asif', 'admin', null]]) run("INSERT INTO staff(login, name, role, pass_hash, phone, centre_id) VALUES (?,?,?,'x',?,?)", login, name, role, PHONE[login], centre);
const person = (login) => get('SELECT * FROM staff WHERE login = ?', login);
const write = async (who, words, more) => { out.length = 0; forgetCards(); await incoming.message({ id: `in-${++n}`, phone: PHONE[who] ?? who, waUserId: null, jid: null, name: who, text: words, choice: null, voice: false, photo: null, file: null, ...more }); return out.map((m) => [m.text, ...(m.options ?? []).map((o) => o.title)].join('\n')).join('\n'); };
const photo = (k = ++pic) => ({ photo: async () => Buffer.from([0xff, 0xd8, 0xff, 0xe0, k]) });
const claim = (id) => get(id ? 'SELECT * FROM bill WHERE id = ?' : 'SELECT * FROM bill ORDER BY id DESC LIMIT 1', ...(id ? [id] : []));
const act = async (who, id, choice, b = {}) => { forgetCards(); out.length = 0; const r = await answer(id, choice, b, person(who)); await new Promise((ok) => setImmediate(ok)); return r.say; };
const money = (login) => { forgetCards(); return cards(person(login)).filter((c) => /^(?:claim|repay):/.test(c.id)); };
const BILL = (sum) => `SHREE STATIONERS\nDate: ${slash}\nNotebook 20 x 32.00\nSub Total 610.00\nGST Total 30.00\nGrand Total ₹ ${sum}`;

test('the total and the day of a bill, or nothing when it is not sure', () => {
  assert.deepEqual(readBill('ABC Stores\nBill No 4471 Date: 12/05/2026\nPens 3 30.00\nSub Total 1,200.00\nTotal Tax 40.00\nGrand Total 1,240.00', '2026-06-01'), { paise: 124000, day: '2026-05-12' });
  assert.deepEqual(readBill('Total 200\nTotal 300\nDate 12/05/2029', '2026-06-01'), { paise: null, day: null });
  assert.deepEqual(readBill('', '2026-06-01'), { paise: null, day: null });
});

test('from the photo of a bill to the money and the expense', async () => {
  text = BILL('640.00');
  assert.match(await write('priya', 'bill for notebooks', photo()), /₹640 for notebooks, [^]*, Narsala\. Send it for approval\?\nYes\nChange something\nDelete/);
  assert.equal(money('acc').length, 0, 'nobody is asked before the person said yes');
  assert.match(await write('priya', 'Yes'), /Sent as claim/);
  const { id } = claim(), [card] = money('acc');
  assert.match(card.text, /^Priya \(Narsala\) paid ₹640 for notebooks on .* Approve it\?$/);
  const link = new URL(card.photo, 'http://x');
  assert.ok(checkLink(link.pathname, link.searchParams.get('exp'), link.searchParams.get('sig')));
  assert.match(await write('acc', 'hi'), /paid ₹640 for notebooks[^]*donate\.example\.org\/bill\//, 'on WhatsApp with a link to the picture');
  assert.equal(autoCards().some((c) => /^(?:claim|repay):/.test(c.id)), false, 'the autopilot never answers');

  await act('boss', `claim:${id}`, 'yes');
  assert.deepEqual([out[0].to, out[0].text], [PHONE.priya, 'Your bill of ₹640 is approved. Accounts pays it next.']);
  assert.equal(all('SELECT * FROM expense').length, 0, 'approved is not paid');
  await assert.rejects(act('acc', `repay:${id}`, 'paid', { text: ' ' }), /Reference number/);
  assert.match(await act('acc', `repay:${id}`, 'paid', { text: '503312345678' }), /notebooks and books, .*Education/);
  assert.equal(out[0].text, 'Your bill of ₹640 is paid to you. Reference 503312345678. Thank you!');
  const e = get('SELECT * FROM expense WHERE id = ?', claim(id).expense_id);
  assert.deepEqual([e.amount_paise, e.centre_id, e.label, e.voucher, e.spent_on], [64000, 1, 'notebooks and books', `Claim ${id}`, today]);
  await assert.rejects(act('acc', `repay:${id}`, 'paid', { text: '503312345678' }), /answered this already/);
  assert.match(await write('priya', 'my bills'), /₹640 for notebooks.*paid, reference 503312345678/);
});

test('the same picture is refused, and a bill that looks the same carries a warning', async () => {
  assert.match(await write('ravi', 'bill', photo(1)), /sent already, as claim 1/);
  await write('ravi', 'bill for notebooks', photo());
  await write('ravi', '1');
  const card = money('acc').at(-1);
  assert.match(card.more, /claim 1 from Priya has the same amount, day and centre/);
  assert.match(await act('acc', card.id, 'no', { text: 'This is the bill of Priya' }), /Ravi gets your reason/);
  assert.match(out[0].text, /was not approved: This is the bill of Priya/);
  assert.match(await write('ravi', 'my bills'), /refused: This is the bill of Priya/);
});

test('without a bill only up to ₹1,000, and only what is missing is asked', async () => {
  assert.match(await write('priya', 'claim 300 auto'), /Which day did you pay/);
  assert.match(await write('priya', '31/12/2099'), /not in the future/);
  assert.match(await write('priya', 'today'), /₹300 for auto, .*, Narsala, without a bill\. Send it/);
  await write('priya', 'haan');
  assert.match(money('acc').at(-1).more, /No bill\. Without bills Priya asks for ₹300 in this month/);
  assert.match(await write('priya', 'claim 1500 taxi today'), /Above ₹1,000 UPAY needs the bill/);
  assert.match(await write('priya', 'yes'), /Above ₹1,000/, 'a yes does not get around it');
  text = 'nothing to read';
  assert.match(await write('priya', '', photo()), /₹1,500 for taxi, .*, Narsala\. Send it/, 'the photo completes it');
  const { file } = claim();
  assert.ok(existsSync(join(dir, file)));
  assert.match(await write('priya', 'Delete'), /Deleted/);
  assert.equal(existsSync(join(dir, file)), false);
});

test('an unreadable bill is asked about, and can be changed', async () => {
  text = '';
  assert.match(await write('priya', 'bill', photo()), /cannot read the total/);
  assert.match(await write('priya', '₹1,250.50'), /What was it for/);
  assert.match(await write('priya', 'snacks'), /Which day/);
  assert.match(await write('priya', 'Yesterday'), /₹1,250\.50 for snacks/);
  assert.match(await write('priya', 'Change something'), /The amount/);
  assert.match(await write('priya', 'The amount'), /How much/);
  assert.match(await write('priya', '1200'), /₹1,200 for snacks/);
  assert.match(await write('priya', 'bill', photo()), /One bill at a time/);
  await write('priya', 'Delete');
});

test('a photo sent as news can turn out to be a bill', async () => {
  text = BILL('90');
  await write('priya', 'aaj 42 bachche aaye, maths test hua');
  assert.match(await write('priya', '', photo()), /No consent\nIt is a bill/);
  assert.match(await write('priya', 'It is a bill'), /What was it for/);
  assert.match(await write('priya', 'chalk'), /₹90 for chalk/);
  assert.equal(get("SELECT count(*) AS n FROM media WHERE consent != 'refused'").n, 0, 'it is no photo for donors');
  await write('priya', 'Delete');
});

test('nobody decides about their own bill, and others stay outside', async () => {
  text = BILL('75');
  await write('acc', 'bill for pens', photo());
  assert.match(await write('acc', 'Yes'), /Sent as claim/);
  const { id } = claim();
  assert.equal(money('acc').some((c) => c.id === `claim:${id}`), false);
  await assert.rejects(answer(`claim:${id}`, 'yes', {}, person('acc')), /answered this already/);
  assert.ok(money('boss').some((c) => c.id === `claim:${id}`));
  await assert.rejects(answer(`claim:${id}`, 'yes', {}, person('ravi')), /answered this already/, 'a centre cannot approve');
  const before = all('SELECT id FROM bill').length;
  await write('919820000099', 'bill for notebooks', photo());
  await write('919820000099', 'claim 300 auto');
  assert.equal(all('SELECT id FROM bill').length, before, 'a number that is not in the staff list');
});

test('a bill in the monthly sheet as well is counted once, whichever came first', async () => {
  const sheet = (rows) => importExpenses([{ name: '', rows: [['Date', 'Centre', 'Budget Head', 'Particulars', 'Voucher No', 'Amount'], ...rows] }], {}, 'acc'), line = (sum, what) => [slash, 'Narsala', 'Child Development Activity', what, '', String(sum)], total = () => get("SELECT sum(amount_paise) AS p FROM expense WHERE status = 'counted'").p;
  const rows = [line(640, 'Note books'), line(210, 'Craft paper')], had = total();
  const first = sheet(rows);
  assert.equal(first.added, 1);
  assert.match(first.skipped[0].why, /Counted already as “Claim 1”/);
  sheet(rows);
  assert.equal(total(), had + 21000);
  // the other way round: the sheet was first
  text = BILL('210');
  await write('ravi', 'bill for craft paper', photo());
  await write('ravi', 'Yes');
  const { id } = claim();
  assert.match(money('acc').find((c) => c.id === `claim:${id}`).more, /expense sheet of this centre has a line with the same amount/);
  await act('acc', `claim:${id}`, 'yes');
  assert.match(await act('acc', `repay:${id}`, 'paid', { text: 'NEFT 88' }), /not counted again/);
  assert.equal(total(), had + 21000);
});

test('a bill from before the list starts is paid but not added', async () => {
  const kept = setting('ledgerStart') ?? start();
  saveSetting('ledgerStart', today);
  await write('priya', 'claim 55 chalk yesterday');
  await write('priya', 'Yes');
  const { id } = claim();
  await act('acc', `claim:${id}`, 'yes');
  assert.match(await act('acc', `repay:${id}`, 'paid', { text: 'UPI 9' }), /before the list/);
  assert.equal(claim(id).expense_id, null);
  saveSetting('ledgerStart', kept);
});
