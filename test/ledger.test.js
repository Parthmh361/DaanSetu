import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:', UPI_VPA: 'ngo@bank' });
const { importFile } = await import('../src/imports.js');
const { all, get, run, tx, saveSetting } = await import('../src/db.js');
const { recordRefund } = await import('../src/payments.js');
const { correctDonation } = await import('../src/donors.js');
const { readTable } = await import('../src/sheet.js');
const { unzip, zip } = await import('../src/zip.js');
const { xlsx } = await import('../scripts/xlsx.js');
const { random } = await import('../scripts/random.js');
const L = await import('../src/ledger.js');

saveSetting('ledgerStart', '2026-04-01');
run('DROP TRIGGER donation_kept'); // only here: every case starts with an empty table
const clear = () => { for (const t of ['used', 'expense', 'raw_import', 'task', 'message', 'donation', 'donor', 'centre']) run(`DELETE FROM ${t}`); saveSetting('wishes', {}); };
const id = (r) => Number(r.lastInsertRowid), centre = (name, code = null) => id(run('INSERT INTO centre(name, code) VALUES (?,?)', name, code));
let n = 0;
const donation = (day, rupees, { cause = null, at = null, donor = id(run("INSERT INTO donor(name, phone) VALUES ('Someone', ?)", `91982${String(++n).padStart(7, '0')}`)), ref = null } = {}) =>
  id(run("INSERT INTO donation(donor_id, amount_paise, method, channel, cause, centre_id, status, gateway_id, received_at) VALUES (?,?,'upi','web',?,?,'received',?,?)", donor, Math.round(rupees * 100), cause, at, ref, `${day} 06:30:00`));
const load = (data, o = {}) => importFile(data, { file: 'sheet', ...o }, 'accounts'), sheet = (...rows) => rows.map((r) => r.map((c) => `"${c}"`).join(',')).join('\n');
const lines = () => all('SELECT e.*, c.name AS centre FROM expense e LEFT JOIN centre c ON c.id = e.centre_id ORDER BY e.id'), usedOf = (g) => get('SELECT coalesce(sum(paise), 0) AS n FROM used WHERE donation_id = ?', g).n / 100;

test('a zip archive and an Excel sheet come back as they went in', () => {
  assert.equal(unzip(zip({ 'a/b.txt': 'नमस्ते', 'c.txt': 'x'.repeat(5000) })).get('a/b.txt')(), 'नमस्ते');
  assert.throws(() => unzip(zip({ big: 'x'.repeat(5000) }), 1000).get('big')(), 'a small file cannot fill the memory');
  const [first, second] = readTable(xlsx({ 'Dec & Jan': [['Head', 'Amount'], ['Rent <1>', 1250.5], ['', ''], ['पेन', 3]], Notes: [['nothing']] }));
  assert.deepEqual(first, { name: 'Dec & Jan', rows: [['Head', 'Amount'], ['Rent <1>', '1250.5'], ['पेन', '3']] });
  assert.equal(second.name, 'Notes');
  assert.throws(() => readTable(Buffer.from('PK\x03\x04 broken')), /cannot be read/);
  assert.throws(() => readTable(Buffer.from('d0cf11e0a1b11ae1', 'hex')), /old Excel file/);
  assert.deepEqual(readTable(Buffer.from([0x52, 0x65, 0x6e, 0xe9]))[0].rows, [['René']], 'CSV from an older Excel');
});

const DECEMBER = [
  ['UPAY monthly expenditure', '', '', '', '', ''], ['Month: November 2026', '', '', '', '', ''],
  ['Center Code', 'Budget Head', 'Particulars', 'Date', 'Form No', 'Amount (Rs.)'],
  ['0101', 'BH01 Center Operations', 'Room rent for Ramesh Uncle', '05/11/2026', '11', 'Rs. 4,000/-'],
  ['', '', 'Note books', '', '11', '1250.50'],
  ['', '', 'Biscuits and milk', '18/11/2026', '12', '900'],
  ['Rahadi', 'BH-03', 'Sanitary pads for girls', '20/11/2026', '13', '600'],
  ['0200', 'BH10', 'Printer ink', '21/11/2026', '14', '350'],
  ['Atlantis', 'BH01', 'Rent', '21/11/2026', '15', '100'],
  ['0101', 'BH01', 'Rent', '21/11/2030', '16', '100'],
  ['0101', 'BH01', 'Rent', '21/03/2026', '17', '100'],
  ['0101', 'BH01', 'Rent', '22/11/2026', '18', 'to be paid'],
  ['Total', '', '', '', '', '7400.50'],
];
test('a centre’s sheet is read with its quirks, and what cannot be counted is listed with the reason', () => {
  clear(); centre('Kumbhari', '0101'); centre('Rahadi', '0102');
  const r = load(sheet(...DECEMBER));
  assert.deepEqual([r.source, r.added, r.paise, r.months], ['expense', 5, 710050, ['2026-11']]);
  assert.deepEqual(lines().map((l) => [l.centre, l.head, l.label, l.cause, l.spent_on, l.amount_paise]), [
    ['Kumbhari', 'BH01 Center Operations', 'room rent', 'Child Education', '2026-11-05', 400000], ['Kumbhari', 'BH01 Center Operations', 'notebooks and books', 'Child Education', '2026-11-05', 125050],
    ['Kumbhari', 'BH01 Center Operations', 'snacks and meals', 'Health & Nutrition', '2026-11-18', 90000], ['Rahadi', 'BH03 Child Development Activity', 'sanitary pads', 'Women Empowerment', '2026-11-20', 60000],
    [null, 'BH10 Administrative', 'office costs', null, '2026-11-21', 35000]]);
  assert.deepEqual(r.skipped.map((s) => s.why.replace(/ in Settings|, when.*/g, '')), ['No centre called "Atlantis"', 'The date is in the future', 'Before 2026-04-01', 'The amount is not a number']);
  assert.equal(r.notes.length, 0, 'the total fits: skipped lines are part of it');
  assert.match(load(sheet(...DECEMBER.slice(0, 5), ['Total', '', '', '', '', '9999'])).notes[0], /₹9,999.*₹5,250\.50/);
});

test('the same sheet again, also as an Excel file, changes nothing; a corrected amount is not counted twice', () => {
  clear(); centre('Kumbhari', '0101'); centre('Rahadi', '0102');
  load(sheet(...DECEMBER));
  const before = lines().length, again = load(xlsx({ 'Sheet 1': DECEMBER.map((row, i) => row.map((c, k) => (i > 2 && k === 5 && Number(c) ? Number(c) : c))) }));
  assert.deepEqual([again.added, again.repeated, lines().length], [0, 5, before]);
  const changed = load(sheet(DECEMBER[2], ['0101', 'BH01', 'Biscuits and milk', '18/11/2026', '12', '950']));
  assert.deepEqual([changed.added, changed.skipped.length], [0, 1]);
  assert.match(changed.skipped[0].why, /Voucher 12 was already counted with ₹900/);
  const rows = [['Centre', 'Head', 'Item', 'Date', 'Amount'], ['Rahadi', 'BH12', 'Sewing machine', '3/11/2026', '8000'], ['Rahadi', 'BH12', 'Sewing machine', '3/11/2026', '8000']];
  assert.equal(load(xlsx({ Rahadi: rows, All: rows })).added, 2, 'two machines were bought; the second worksheet only repeats them');
});

test('the software asks only when the sheet does not say, and never takes donations for expenses', () => {
  clear(); const kumbhari = centre('Kumbhari', '0101');
  const plain = sheet(['Budget Head', 'Particulars', 'Amount'], ['BH01', 'Rent', '4000']);
  assert.throws(() => load(plain), (e) => e.ask === 'centre');
  assert.throws(() => load(plain, { centre: String(kumbhari) }), (e) => e.ask === 'month');
  assert.equal(load(plain, { centre: String(kumbhari), month: '2026-11' }).added, 1);
  assert.equal(lines()[0].spent_on, '2026-11-30');
  assert.equal(load(plain, { centre: String(kumbhari), month: '2026-11' }).added, 0);
  assert.equal(load(plain, { centre: 'central', month: '2026-11' }).added, 1);
  assert.equal(load(sheet(['Kumbhari centre, expenses of Nov 2026', '', ''], ['Budget Head', 'Particulars', 'Amount'], ['BH01', 'Mats', '700'])).added, 1);

  const kind = (...rows) => { try { return load(sheet(...rows)).source; } catch (e) { return e.ask ?? e.message; } };
  assert.equal(kind(['Date', 'Narration', 'Ref No', 'Debit', 'Credit'], ['2/11/2026', 'UPI/X', '1', '', '500']), 'bank');
  assert.equal(kind(['Date', 'Donor name', 'Amount', 'Mode', 'Collected by'], ['2/11/2026', 'Asha', '500', 'Cash', 'R']), 'offline');
  assert.equal(kind(['Date', 'Name', 'Email', 'Amount'], ['2/11/2026', 'Asha', 'a@example.org', '500']), 'platform');
  assert.equal(kind(['Date', 'Particulars', 'Amount'], ['2/11/2026', 'Something', '500']), 'source');
  assert.equal(kind(['Date', 'Particulars', 'Voucher No', 'Paid to', 'Amount'], ['2/11/2026', 'Rent', '4', 'Ramesh', '500']), 'source');
  assert.equal(get("SELECT count(*) AS n FROM expense WHERE item = 'Something'").n, 0);
});

const spend = (at, head, item, date, rupees) => load(sheet(['Center', 'Budget Head', 'Particulars', 'Date', 'Amount'], [at, head, item, date, rupees]));
test('oldest donation first, only for its own purpose, never before it came, and never twice', () => {
  clear(); const [a, b] = [centre('Kumbhari', '0101'), centre('Rahadi', '0102')];
  const late = donation('2026-11-20', 100, { cause: 'Child Education' }), first = donation('2026-10-01', 100, { cause: 'Education' }), second = donation('2026-10-02', 100, { cause: 'Child Education' });
  const here = donation('2026-10-05', 100, { at: a }), there = donation('2026-10-05', 100, { at: b, cause: 'Child Education' }), any = donation('2026-10-03', 100, { cause: 'Where needed most' }), none = donation('2026-10-04', 100);
  const women = donation('2026-10-01', 100, { cause: 'Women Empowerment' }), corpus = donation('2026-10-01', 100, { cause: 'Corpus donation' }), odd = donation('2026-10-01', 100, { cause: 'Tree walk' });
  spend('Kumbhari', 'BH01', 'Rent', '10/11/2026', '250');
  assert.deepEqual([first, second, here, there, any, none, late].map(usedOf), [100, 50, 100, 0, 0, 0, 0], 'the donation for this centre first, then the cause');
  spend('Central', 'BH10', 'Audit papers', '11/11/2026', '150');
  assert.deepEqual([any, none, second].map(usedOf), [100, 50, 50], 'running costs only from donations for where it is needed most');
  spend('Kumbhari', 'BH01', 'Notebooks', '12/11/2026', '900');
  assert.deepEqual([first, second, here, there, any, none, late, women, corpus, odd].map(usedOf), [100, 100, 100, 0, 100, 100, 0, 0, 0, 0]);
  assert.equal(L.donationState(first).state, 'used'); assert.equal(L.donationState(late).state, 'waiting'); assert.equal(L.donationState(corpus).state, 'kept'); assert.equal(L.donationState(odd).state, 'unknown');
  assert.equal(L.donationState(first).others, 2);
  const f = L.funds();
  assert.deepEqual(f.unknown.map((u) => u.text), ['Tree walk']);
  assert.deepEqual([f.spent, f.covered], [130000, 50000], 'the rest was paid from other money, and the page says so');
  L.saveWish('Tree walk', 'Where needed most', 'accounts');
  assert.equal(L.donationState(odd).state, 'used', 'staff said once what it means');
});

test('a refund, a correction or a removed line frees the money, and the next donation takes the place', () => {
  clear(); centre('Kumbhari', '0101');
  const g1 = donation('2026-10-01', 500, { cause: 'Child Education', ref: 'pay_1' }), g2 = donation('2026-10-02', 500, { cause: 'Child Education' });
  spend('Kumbhari', 'BH01', 'Rent', '10/11/2026', '500');
  assert.deepEqual([g1, g2].map(usedOf), [500, 0]);
  recordRefund('pay_1', 20000, 'test'); tx(L.allocate);
  assert.deepEqual([g1, g2].map(usedOf), [300, 200]);
  L.donationToken(g1);
  const token = L.donationToken(g1), fresh = correctDonation(g1, { amount: '400', reason: 'typed wrong' }, 'accounts');
  assert.deepEqual([usedOf(g1), usedOf(fresh), usedOf(g2)], [0, 200, 300], 'the corrected donation keeps its place in the queue for what is still open');
  assert.equal(get('SELECT view_token FROM donation WHERE id = ?', fresh).view_token, token, 'the donor’s link keeps working');
  const line = lines()[0].id;
  assert.throws(() => L.changeExpense(line, { cause: 'Women Empowerment' }, 'accounts'), /say why/);
  tx(() => L.changeExpense(line, { remove: true, reason: 'wrong file' }, 'accounts'));
  assert.deepEqual([fresh, g2].map(usedOf), [0, 0]);
  assert.equal(spend('Kumbhari', 'BH01', 'Rent', '10/11/2026', '500').added, 0, 'a removed line does not come back with the same file');
  tx(() => L.changeExpense(line, { reason: 'it was right' }, 'accounts'));
  assert.deepEqual([fresh, g2].map(usedOf), [200, 300]);
});

test('2,000 random cases give the same result as a slow and simple version, and stay right after refunds', () => {
  const next = random(7), pick = (a) => a[Math.floor(next() * a.length)], CAUSES = [null, 'Child Education', 'Skill Development'], day = () => `2026-05-${String(1 + Math.floor(next() * 9)).padStart(2, '0')}`;
  for (let k = 0; k < 2000; k++) {
    for (const t of ['used', 'expense', 'donation']) run(`DELETE FROM ${t}`);
    if (!k) { run('DELETE FROM centre'); run("INSERT INTO centre(id, name) VALUES (1, 'A'), (2, 'B')"); run("INSERT OR IGNORE INTO donor(id, name) VALUES (1, 'x')"); }
    const donations = Array.from({ length: 1 + Math.floor(next() * 7) }, () => { const g = { day: day(), left: 1 + Math.floor(next() * 9), cause: pick(CAUSES), at: pick([null, 1, 2]) }; g.id = donation(g.day, g.left / 100, { ...g, donor: 1 }); return g; });
    const costs = Array.from({ length: 1 + Math.floor(next() * 6) }, (_, i) => { const e = { day: day(), need: 1 + Math.floor(next() * 12), cause: pick(CAUSES), at: pick([null, 1, 2]) }; e.id = id(run("INSERT INTO expense(row_hash, spent_on, centre_id, label, cause, amount_paise, created_by) VALUES (?,?,?,'x',?,?,'t')", `${k}-${i}`, e.day, e.at, e.cause, e.need)); return e; });
    // The simple version hands out one paisa at a time.
    const want = new Map(), order = (a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.id - b.id), narrow = (g) => (g.at ? 0 : 2) + (g.cause ? 0 : 1);
    for (const e of [...costs].sort(order)) for (; e.need; e.need--) {
      const g = donations.filter((x) => x.left && x.day <= e.day && (!x.at || x.at === e.at) && (!x.cause || x.cause === e.cause)).sort((x, y) => narrow(x) - narrow(y) || order(x, y))[0];
      if (!g) break;
      g.left--; want.set(`${e.id}|${g.id}`, (want.get(`${e.id}|${g.id}`) ?? 0) + 1);
    }
    L.allocate();
    const got = () => new Map(all('SELECT * FROM used').map((u) => [`${u.expense_id}|${u.donation_id}`, u.paise]));
    assert.deepEqual([...got()].sort(), [...want].sort(), `case ${k}`);
    L.allocate();
    assert.deepEqual([...got()].sort(), [...want].sort(), 'doing it again changes nothing');
    run('UPDATE donation SET refunded_paise = amount_paise / 2 WHERE id % 2 = 0');
    L.allocate();
    const bad = get(`SELECT count(*) AS n FROM (SELECT 1 FROM used u JOIN donation g ON g.id = u.donation_id GROUP BY g.id HAVING sum(u.paise) > g.amount_paise - g.refunded_paise UNION ALL SELECT 1 FROM used u JOIN expense e ON e.id = u.expense_id GROUP BY e.id HAVING sum(u.paise) > e.amount_paise
      UNION ALL SELECT 1 FROM used u JOIN donation g ON g.id = u.donation_id JOIN expense e ON e.id = u.expense_id WHERE date(g.received_at) > e.spent_on OR (g.cause IS NOT NULL AND g.cause IS NOT e.cause) OR (g.centre_id IS NOT NULL AND g.centre_id IS NOT e.centre_id))`).n;
    assert.equal(bad, 0, `case ${k} after refunds`);
    const idle = get(`SELECT count(*) AS n FROM expense e JOIN donation g ON date(g.received_at) <= e.spent_on AND (g.cause IS NULL OR g.cause IS e.cause) AND (g.centre_id IS NULL OR g.centre_id IS e.centre_id)
      WHERE e.amount_paise > coalesce((SELECT sum(paise) FROM used WHERE expense_id = e.id), 0) AND g.amount_paise - g.refunded_paise > coalesce((SELECT sum(paise) FROM used WHERE donation_id = g.id), 0)`).n;
    assert.equal(idle, 0, `case ${k}: no donation waits while something it fits is still open`);
  }
});
