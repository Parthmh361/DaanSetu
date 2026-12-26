import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MEDIA_DIR = fileURLToPath(new URL('../.tmp/reports-test', import.meta.url));
Object.assign(process.env, { DB_PATH: ':memory:', MEDIA_DIR, UPI_VPA: 'ngo@bank', PUBLIC_URL: 'https://donate.example.org', ORG_NAME: 'UPAY', SEND_ANY_TIME: '1' });
const { all, get, run, istDay, addTask, setting } = await import('../src/db.js');
const { transport } = await import('../src/whatsapp.js');
const { queue, sendSaved, whyNot, agreed } = await import('../src/outbox.js');
const { setConsent, stopOutreach, mergeDonors, undoMerge } = await import('../src/donors.js');
const { newActivity, confirmActivity, savePhoto, setPhotoConsent } = await import('../src/activities.js');
const R = await import('../src/reports.js');
const { scoreDonors, segments } = await import('../src/growth.js');
after(() => rmSync(MEDIA_DIR, { recursive: true, force: true }));

let out = [], n = 0;
transport.send = async (to, msg) => { out.push({ to: to.phone, ...msg }); return { id: `m-${++n}` }; };
const ago = (days) => istDay(Date.now() - days * 864e5), id = (r) => Number(r.lastInsertRowid);
const donor = (name, { updates = true, appeals = false } = {}) => {
  const d = id(run('INSERT INTO donor(name, phone) VALUES (?,?)', name, `91982${String(++n).padStart(7, '0')}`));
  if (updates || appeals) setConsent(d, { updates, appeals }, 'test');
  return d;
};
const gave = (d, days, rupees = 500, more = {}) => id(run("INSERT INTO donation(donor_id, amount_paise, method, channel, cause, centre_id, dedication, status, received_at) VALUES (?,?,'upi','web',?,?,?,'received',?)",
  d, rupees * 100, more.cause ?? 'Education', more.centre ?? null, more.dedication ?? null, `${ago(days)} 10:00:00`));
const centre = (name) => id(run('INSERT INTO centre(name) VALUES (?)', name));
const update = async (c, text) => { const a = await newActivity(c, null, text); return confirmActivity(a.id, 'test'); };
const drain = async () => { out = []; while (await R.sendNext()); return out; };
const cycle = R.cycleOf(), nagpur = centre('Nagpur'), pune = centre('Pune');

test('a report uses confirmed records only, and an invented number or a child’s name cannot be approved', async () => {
  const good = await update(nagpur, 'aaj 42 bachche aaye, maths test hua');
  await update(nagpur, 'aaj 40 bachche aaye, class hui, ek bachche ko chot lagi'); // stays out until someone clears it
  await newActivity(nagpur, null, 'aaj 99 bachche aaye, khel hua'); // never confirmed
  run("INSERT INTO child(code, first_name, centre_id) VALUES ('NGP-1', 'Meena', ?)", nagpur);
  const r = R.getReport(await R.draftReport(nagpur, cycle, 'fund'));
  assert.deepEqual(r.facts.records.map((x) => x.id), [good.id]);
  assert.match(r.sentences[0].text, /^On \d+ [A-Z][a-z]+, 42 children took part in a maths test\.$/);
  assert.deepEqual(r.names, [], 'a month is not a child’s name');
  assert.deepEqual(r.problems.flat(), []);

  const say = (text, sources = [good.id]) => { R.editReport(r.id, [{ text, sources }], 'fund'); return R.getReport(r.id); };
  assert.match(say('On this day 420 children took a maths test.').problems.flat()[0], /420/);
  assert.throws(() => R.decideReport(r.id, { approve: true }, 'fund'), /420/);
  assert.match(say('Meena did very well in the maths test.').problems.flat()[0], /Meena/);
  assert.match(say('The children took a maths test.', []).problems.flat()[0], /no source/);
  assert.deepEqual(say('The class met with Rohan and took a maths test.').names, ['Rohan']);
  assert.throws(() => R.decideReport(r.id, { approve: true }, 'fund'), /Rohan/);
  assert.throws(() => R.decideReport(r.id, { approve: false }, 'fund'), /what is wrong/);
  assert.equal(R.decideReport(r.id, { approve: false, note: 'too short' }, 'fund').queued, 0);
});

test('one report per donor and quarter, only with consent, personal lines written by code', async () => {
  const [asha, ravi, noConsent, old, stopped] = [donor('Asha'), donor('Ravi'), donor('Quiet', { updates: false }), donor('Old'), donor('Stopped')];
  gave(asha, 20, 500, { centre: nagpur }); gave(asha, 90, 700, { centre: nagpur }); gave(ravi, 5); gave(noConsent, 10); gave(old, 500); gave(stopped, 10);
  stopOutreach(stopped, 'test');
  const first = await R.draftReport(nagpur, cycle, 'fund');
  assert.equal(R.decideReport(first, { approve: true }, 'fund').queued, 2);
  assert.deepEqual(all('SELECT donor_id FROM message WHERE report_id = ? ORDER BY id', first).map((m) => m.donor_id), [ravi, asha], 'who gave last hears first');
  await assert.rejects(R.draftReport(nagpur, cycle, 'fund'), /already approved/);
  const body = (d) => get('SELECT body FROM message WHERE donor_id = ? AND report_id = ?', d, first).body;
  assert.match(body(asha), /^Namaste Asha,/);
  assert.match(body(asha), /Your 2 donations since .*₹1,200 in total, supported the Nagpur centre\./);
  assert.match(body(ravi), /Your donation of ₹500 on .* supported Education at UPAY\. Here is news from one of our centres, Nagpur\./);
  assert.match(body(ravi), /Send STOP/);

  await update(pune, 'aaj 30 bachche aaye, english class');
  assert.equal(R.decideReport(await R.draftReport(pune, cycle, 'fund'), { approve: true }, 'fund').queued, 0, 'both already have this quarter’s report');

  R.pauseReport(first, true, 'fund');
  assert.equal((await drain()).length, 0);
  R.pauseReport(first, false, 'fund');
  await drain();
  assert.equal(out.length, 2);
  assert.equal(out[0].file.data.subarray(0, 5).toString(), '%PDF-');
  assert.equal(out[0].template.name, 'impact_report');
  assert.throws(() => R.correctReport(first, '', 'fund'), /write the correction/);
  const late = donor('Late');
  gave(late, 3, 500, { centre: nagpur });
  assert.equal(R.correctReport(first, 'The test was on Tuesday.', 'fund'), 2);
  assert.match((await drain())[0].text, /A correction to our last report: The test was on Tuesday/);
  assert.equal(R.decideReport(await R.draftReport(nagpur, cycle, 'fund'), { approve: true }, 'fund').queued, 1, 'a new draft reaches only those who had none');
  await drain();
});

test('a withdrawn report that had not reached somebody yet makes room for the new one', async () => {
  const c = centre('Indore'), [got, waiting] = [donor('Got it'), donor('Still waiting')];
  gave(got, 1, 500, { centre: c }); gave(waiting, 2, 500, { centre: c });
  await update(c, 'aaj 25 bachche aaye, hindi class');
  const first = await R.draftReport(c, cycle, 'fund');
  const queued = R.decideReport(first, { approve: true }, 'fund').queued;
  out = []; await R.sendNext();
  assert.equal(R.correctReport(first, 'The class was on Friday.', 'fund'), 1, 'only the one who has it is told');
  assert.equal(R.decideReport(await R.draftReport(c, cycle, 'fund'), { approve: true }, 'fund').queued, queued - 1);
  await drain();
  assert.deepEqual(all("SELECT status FROM message WHERE donor_id = ? AND cycle = ? ORDER BY id", waiting, cycle).map((m) => m.status), ['skipped', 'sent']);
  assert.equal(all("SELECT 1 FROM message WHERE donor_id = ? AND cycle = ?", got, cycle).length, 1);
});

test('expenses tell the story without anybody typing it: no amount in the text, only in the table', async () => {
  const c = centre('Bhilai'), [from] = R.range(cycle);
  await assert.rejects(R.draftReport(c, cycle, 'fund'), /no expenses, news or updates/);
  for (const [k, label, cause, rupees] of [[1, 'room rent', 'Child Education', 6000], [2, 'notebooks and books', 'Child Education', 1500], [3, 'running costs', null, 900]])
    run("INSERT INTO expense(row_hash, spent_on, centre_id, item, label, cause, amount_paise, created_by) VALUES (?,?,?,'Paid to Ramesh Uncle',?,?,?,'accounts')", `s${k}`, from, c, label, cause, rupees * 100);
  const r = R.getReport(await R.draftReport(c, cycle, 'fund'));
  assert.equal(r.sentences.length, 1, 'running costs are not a story');
  assert.match(r.sentences[0].text, /^From \w+ to \w+, money for Child Education went to room rent, and notebooks and books\.$/);
  assert.deepEqual([r.problems.flat(), r.names, r.facts.glance['Spent on Child Education']], [[], [], '₹7,500']);
  assert.doesNotMatch(JSON.stringify([r.sentences, r.facts]), /Ramesh/);
});

test('one broken report does not hold up the queue', async () => {
  const bad = id(run("INSERT INTO report(kind, cycle, sentences, facts, written_by) VALUES ('story', ?, 'broken', '{}', 'test')", cycle)), m = queue({ donorId: donor('Queue'), category: 'update', body: 'x', reportId: bad, cycle });
  await drain();
  assert.equal(get('SELECT status FROM message WHERE id = ?', m).status, 'failed');
});

test('a photo reaches a report only when its consent is recorded and staff approved it', async () => {
  const c = centre('Bhopal'), a = await update(c, 'aaj 35 bachche aaye, science class'), photo = savePhoto(a.id, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
  const photos = async () => R.getReport(await R.draftReport(c, cycle, 'fund')).facts.photos;
  assert.deepEqual(await photos(), []);
  setPhotoConsent(photo, 'recorded', 'admin');
  assert.deepEqual(await photos(), [], 'consent alone is not approval');
  run('UPDATE media SET approved = 1 WHERE id = ?', photo);
  assert.deepEqual(await photos(), [photo]);
  setPhotoConsent(photo, 'refused', 'admin');
  assert.deepEqual(await photos(), []);
});

test('appeals: consent, complaint, memorial donations and once in 30 days', async () => {
  const d = donor('Asked', { appeals: true });
  gave(d, 200);
  assert.equal(whyNot(d, 'appeal'), null);
  addTask('Complaint', d, 'too many messages');
  assert.match(whyNot(d, 'appeal'), /complaint/i);
  run("UPDATE task SET closed_at = datetime('now') WHERE donor_id = ?", d);
  gave(d, 5, 500, { dedication: 'in memory of my father' });
  assert.match(whyNot(d, 'appeal'), /memory/);
  const e = donor('Asked twice', { appeals: true }), first = queue({ donorId: e, category: 'appeal', body: 'x' });
  await sendSaved(first);
  assert.match(whyNot(e, 'appeal'), /last 30 days/);
  assert.equal(whyNot(donor('News only'), 'appeal'), 'Has not agreed to requests');
});

test('merging two records of one person keeps every limit, and undoing it restores both', async () => {
  // The old record was asked last week, complained and already has this quarter's report.
  const old = donor('Kiran', { appeals: true }), kept = donor('Kiran', { appeals: true });
  gave(old, 100); gave(kept, 200);
  await sendSaved(queue({ donorId: old, category: 'appeal', body: 'x' }));
  await sendSaved(queue({ donorId: old, category: 'update', body: 'x', cycle }));
  const merge = mergeDonors(old, kept, 'fund');
  assert.match(whyNot(kept, 'appeal'), /last 30 days/);
  const late = queue({ donorId: kept, category: 'update', body: 'x', cycle });
  await sendSaved(late);
  assert.equal(get('SELECT status FROM message WHERE id = ?', late).status, 'skipped', 'one report per person and quarter');
  addTask('Complaint', old, 'stop it');
  assert.match(whyNot(kept, 'update'), /complaint/i);
  undoMerge(merge, 'fund');
  assert.equal(whyNot(kept, 'appeal'), null);

  // STOP on the record that stays also stops what was already waiting for the other one.
  const a = donor('Neha'), b = donor('Neha'), waiting = queue({ donorId: a, category: 'update', body: 'x' });
  mergeDonors(a, b, 'fund');
  stopOutreach(b, 'test');
  out = []; await sendSaved(waiting);
  assert.equal(out.length, 0);

  // An agreement moves with the person, and goes back when the merge is undone.
  const agreedOne = donor('Tara'), blank = donor('Tara', { updates: false }), m = mergeDonors(agreedOne, blank, 'fund');
  assert.equal(agreed(blank, 'updates'), true);
  undoMerge(m, 'fund');
  assert.equal(agreed(blank, 'updates'), false);
});

test('segments follow the rules, and a chance is never shown without enough history', () => {
  const fresh = donor('New'), lapsed = donor('Lapsed'), loyal = donor('Loyal'), none = id(run("INSERT INTO donor(name) VALUES ('No contact')"));
  gave(fresh, 5); gave(lapsed, 600); for (const k of [10, 380, 760, 1130]) gave(loyal, k); gave(none, 10);
  scoreDonors();
  const s = (d) => get('SELECT segment, action, probability, reason FROM score WHERE donor_id = ?', d);
  assert.deepEqual([s(fresh), s(lapsed), s(loyal), s(none)].map((x) => `${x.segment}: ${x.action}`), ['New: thank', 'Lapsed: winback', 'Loyal: report', 'No contact: none']);
  assert.equal(s(lapsed).probability, null);
  assert.match(setting('model').note, /Not enough history/);
  assert.ok(segments().length > 3);
});

test('a donor nobody can reach is left out of reports instead of failing one by one', () => {
  const d = id(run("INSERT INTO donor(name, email) VALUES ('Only mail', 'only@example.org')"));
  setConsent(d, { updates: true }, 'test');
  assert.match(whyNot(d, 'update'), /email is not set up/);
  assert.equal(whyNot(d, 'receipt'), null, 'a failed receipt still becomes a task for staff');
  Object.assign(process.env, { BREVO_API_KEY: 'test', EMAIL_FROM: 'office@example.org' });
  assert.equal(whyNot(d, 'update'), null);
  delete process.env.BREVO_API_KEY;
});

test('when WhatsApp cannot deliver, the message goes by email with its links intact', async () => {
  const d = donor('Mail'), { send } = transport, { fetch } = globalThis, mails = [];
  run("UPDATE donor SET email = 'mail@example.org' WHERE id = ?", d);
  Object.assign(process.env, { BREVO_API_KEY: 'test', EMAIL_FROM: 'office@example.org' });
  transport.send = async () => { throw new Error('This number is not on WhatsApp'); };
  globalThis.fetch = async (_url, init) => { mails.push(JSON.parse(init.body)); return { ok: true }; };
  try { await sendSaved(queue({ donorId: d, category: 'receipt', body: 'We received *₹500* for *Education*, thank you.\n\nReceipt: https://donate.example.org/r/_ab_cd-_e\n\n_Send STOP to end it._' })); } finally {
    transport.send = send; globalThis.fetch = fetch;
    delete process.env.BREVO_API_KEY;
  }
  assert.equal(mails[0].textContent, 'We received ₹500 for Education, thank you.\n\nReceipt: https://donate.example.org/r/_ab_cd-_e\n\nSend STOP to end it.');
  assert.equal(get('SELECT detail FROM message WHERE donor_id = ?', d).detail, 'By email');
});
