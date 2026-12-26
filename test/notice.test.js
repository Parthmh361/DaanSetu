import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:', UPI_VPA: 'ngo@bank', PUBLIC_URL: 'https://donate.example.org', ORG_NAME: 'UPAY', SEND_ANY_TIME: '1' });
const { all, get, run, tx, saveSetting, addTask, istDay } = await import('../src/db.js');
const { transport } = await import('../src/whatsapp.js');
const { setConsent, stopOutreach } = await import('../src/donors.js');
const { importFile } = await import('../src/imports.js');
const { recordRefund } = await import('../src/payments.js');
const { donationPage, fundsPage } = await import('../src/pages.js');
const { scoreDonors } = await import('../src/growth.js');
const R = await import('../src/reports.js'), L = await import('../src/ledger.js'), N = await import('../src/notice.js');

let out = [], n = 0;
transport.send = async (to, msg) => { out.push({ to: to.phone, ...msg }); return { id: `m-${++n}` }; };
const id = (r) => Number(r.lastInsertRowid), ago = (days) => istDay(Date.now() - days * 864e5), month = ago(0).slice(0, 7);
saveSetting('ledgerStart', ago(300));
const kumbhari = id(run("INSERT INTO centre(name, code, children, source_url) VALUES ('Kumbhari', '0101', 79, 'https://upayngo.org/mauda/')"));
// Chance decides by donor number who is left out, so the tests look for donors on the side they need.
const held = (d) => { const { hold } = N.usedAudience(month); return hold.some((g) => g.donorId === d); };
const donor = (name, { updates = true } = {}) => { const d = id(run('INSERT INTO donor(name, phone) VALUES (?,?)', name, `91982${String(++n).padStart(7, '0')}`)); if (updates) setConsent(d, { updates: true }, 'test'); return d; };
const donation = (d, days, rupees = 100, ref = null) => id(run("INSERT INTO donation(donor_id, amount_paise, method, channel, cause, status, gateway_id, received_at) VALUES (?,?,'upi','web','Child Education','received',?,?)", d, rupees * 100, ref, `${ago(days)} 06:30:00`));
const spend = (item, rupees, days = 0) => importFile(`Center,Budget Head,Particulars,Date,Amount\nKumbhari,BH01,"${item}",${ago(days)},${rupees}\n`, {}, 'accounts');
const drain = async () => { out = []; while (await R.sendNext()); return out; };
const statuses = (d) => all('SELECT status FROM message WHERE donor_id = ? ORDER BY id', d).map((m) => m.status);

const firstTimers = Array.from({ length: 60 }, (_, i) => donor(`Priya Test${i}`)), donations = new Map(firstTimers.map((d) => [d, donation(d, 40)]));
const regular = donor('Regular'), quiet = donor('Quiet', { updates: false }), stopped = donor('Stopped'), unhappy = donor('Unhappy'), waiting = donor('Waiting');
const regularDonation = donation(regular, 41); donation(regular, 200); donation(quiet, 41); donation(stopped, 41); donation(unhappy, 41);
stopOutreach(stopped, 'test'); addTask('Complaint', unhappy, 'too many messages');

test('only first-time and returning donors who agreed are told, some are left out by chance, and nobody twice', async () => {
  spend('Room rent for Ramesh Uncle, call 98200 12345', 6000); spend('Notebooks', 500);
  const last = donation(waiting, 0, 9000); // came too late for this month's costs, except the day itself
  const { tell, hold, regular: r, silent } = N.usedAudience(month);
  assert.deepEqual([tell.length + hold.length, r, silent], [60, 2, 3]);
  assert.ok(hold.length > 3 && hold.length < 25, `about one in five of 60, here ${hold.length}`);
  assert.throws(() => N.tellUsed('2026-13', {}, 'fund'), /month/);
  const done = N.tellUsed(month, {}, 'fund');
  assert.deepEqual([done.told, done.held], [tell.length, hold.length]);
  assert.deepEqual([N.tellUsed(month, {}, 'fund').told, N.usedAudience(month).tell.length], [0, 0], 'approving again tells nobody twice');
  assert.equal((await drain()).length, tell.length);
  for (const g of hold) assert.deepEqual(statuses(g.donorId), ['held']);
  for (const d of [regular, quiet, stopped, unhappy]) assert.ok(!statuses(d).some((s) => s === 'sent' || s === 'held'));
  assert.equal(L.donationState(last).state, 'waiting');
});

test('the text says what the donation supported, never an amount, and nothing that was typed in the sheet', async () => {
  const text = out[0].text;
  assert.match(text, /^Namaste Priya Test\d+,\n\nThe donation you made on \d+ \w+( \d{4})? for Child Education has been used\.\n\nIt supported the Kumbhari centre in \w+: room rent(, and notebooks and books)?\./);
  assert.match(text, /other donors helped too/);
  assert.match(text, /https:\/\/donate\.example\.org\/g\/[\w-]{22}/);
  assert.match(text, /Send STOP/);
  assert.equal(out[0].template.name, 'donation_used');
  const token = text.match(/\/g\/([\w-]{22})/)[1], page = donationPage(token);
  assert.match(page, /This donation has been used/); assert.match(page, /79 children learn here/);
  for (const t of [text, page, fundsPage(), JSON.stringify(out[0].template)]) assert.doesNotMatch(t.replace(/Namaste Priya Test\d+|Priya Test\d+/, ''), /Ramesh|98200|Priya|₹\s?100\b/);
  assert.match(fundsPage(), /₹6,500/);
  assert.equal(donationPage('x'.repeat(22)), null);
});

test('a refund before the message goes out stops it, and a wrong line is corrected for those who were told', async () => {
  const back = Array.from({ length: 12 }, (_, i) => donor(`Back${i}`)); for (const d of back) donation(d, 30, 100, `ref-${d}`);
  spend('Mats', 1200);
  const { tell } = N.usedAudience(month), [gone, ...others] = tell;
  assert.ok(others.length > 2);
  N.tellUsed(month, {}, 'fund');
  recordRefund(get('SELECT gateway_id AS r FROM donation WHERE id = ?', gone.donationId).r, 10000, 'test');
  await drain();
  assert.deepEqual(statuses(gone.donorId), ['skipped']);
  assert.equal(out.length, others.length);

  const line = get("SELECT id FROM expense WHERE item = 'Mats'").id;
  assert.equal(N.usedBy(line).told, others.length);
  const fixed = N.correctExpense(line, { label: 'travel', reason: 'it was a bus' }, 'accounts');
  assert.ok(fixed.told >= others.length);
  assert.match((await drain())[0].text, /A correction\. We wrote that your donation .* supported the Kumbhari centre in \w+: boards, mats and furniture\. That was not right/);
  assert.equal(N.correctExpense(line, { cause: undefined, label: 'travel', reason: 'same again' }, 'accounts').told, 0, 'nothing they read has changed');
});

test('the message does not change when a donor is asked, so both groups are treated alike', () => {
  scoreDonors();
  const reasons = all("SELECT s.reason FROM score s JOIN message m ON m.donor_id = s.donor_id WHERE m.donation_id IS NOT NULL").map((r) => r.reason).join(' ');
  assert.doesNotMatch(reasons, /report went out/i);
});

test('the comparison counts everyone after 90 days, tells the donors who were left out, and stops when giving falls', async () => {
  const before = N.trial();
  assert.deepEqual([before.verdict, before.told.n, before.held.n], ['early', 0, 0]);
  assert.ok(before.running >= 60);
  // The clock moves: the first approval is now 91 days old.
  run("UPDATE report SET decided_at = datetime('now', '-91 days') WHERE kind = 'used'");
  run("UPDATE donation SET received_at = datetime(received_at, '-91 days')");
  const groups = (status) => all(`SELECT DISTINCT donor_id AS id FROM message WHERE cycle IS NOT NULL AND status ${status} 'held'`).map((r) => r.id), told = groups('!='), left = groups('=');
  for (const d of left.slice(0, 4)) donation(d, 60);
  donation(told[0], 60); donation(told[0], 50);
  const t = N.trial();
  assert.deepEqual([t.held.n, t.held.again, t.told.n, t.told.again, t.running], [left.length, 4, told.length, 1, 0]);
  assert.equal(t.verdict, 'early', 'a few donors prove nothing');
  assert.ok(t.need.held > 100);

  // Those left out hear it now, unless they have become regular donors.
  spend('Books', 50);
  const late = left.slice(4), again = N.tellUsed(month, {}, 'fund');
  await drain();
  for (const d of late) assert.ok(statuses(d).includes('sent'), 'told after the 90 days');
  for (const d of left.slice(0, 4)) assert.deepEqual(statuses(d), ['held']);
  assert.ok(again.told >= late.length);
  assert.deepEqual([N.trial().held.n, N.trial().told.n], [left.length, told.length], 'the late message does not count as told');

  for (const d of left) donation(d, 40);
  for (let k = 0; k < 40; k++) { const d = donor(`More${k}`), g = donation(d, 100); run("INSERT INTO message(donor_id, category, body, report_id, donation_id, cycle, status) SELECT ?, 'update', 'x', id, ?, '2026-01', 'sent' FROM report WHERE kind = 'used' LIMIT 1", d, g); }
  assert.equal(N.trial().verdict, 'hurts');
  assert.throws(() => N.tellUsed(month, {}, 'fund'), /gave again less often/);
  assert.ok(N.tellUsed(month, { anyway: true }, 'fund').id);
});

test('no news at night, and this message only in the evening', async (t) => {
  delete process.env.SEND_ANY_TIME;
  const d = donor('Night'), g = donation(d, 20), report = get("SELECT id FROM report WHERE kind = 'used' ORDER BY id LIMIT 1").id;
  run('DELETE FROM message WHERE status = ?', 'queued');
  run("INSERT INTO message(donor_id, category, body, report_id, donation_id, cycle, status) VALUES (?, 'update', 'x', ?, ?, '2026-02', 'queued')", d, report, g);
  const at = async (hour) => { t.mock.timers.enable({ apis: ['Date'], now: Date.parse(`${ago(0)}T${String(hour).padStart(2, '0')}:10:00+05:30`) }); try { return await R.sendNext(); } finally { t.mock.timers.reset(); } };
  assert.deepEqual([await at(3), await at(8), await at(12), await at(22)], [false, false, false, false]);
  assert.notEqual(await at(18), false);
  process.env.SEND_ANY_TIME = '1';
});

test('a line can be explained: the page of a waiting, a corrected and an old donation', () => {
  const page = (g) => donationPage(L.donationToken(g));
  assert.match(page(donation(donor('W'), 0, 50)), /Waiting/);
  assert.match(page(donation(donor('O'), 400, 50)), /This list starts with donations received from/);
  assert.match(page(regularDonation), /has been used/, 'regular donors get no message, but their page works');
  run("UPDATE donation SET status = 'void' WHERE id = ?", regularDonation); tx(L.allocate);
  assert.match(page(regularDonation), /corrected by our team/);
});
