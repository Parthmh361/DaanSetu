// What goes out by itself: a preview, a day of waiting, and STOP.
import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:', UPI_VPA: 'ngo@bank', PUBLIC_URL: 'https://donate.example.org', ORG_NAME: 'UPAY', SEND_ANY_TIME: '1' });
const { all, get, run, istDay, saveSetting, setting } = await import('../src/db.js');
const { transport, incoming } = await import('../src/whatsapp.js');
const { setConsent } = await import('../src/donors.js');
const { cards, forgetCards } = await import('../src/cards.js');
const { autopilot, goingOut, sendNow } = await import('../src/autopilot.js');
const R = await import('../src/reports.js');
await import('../src/chat.js');

let n = 0, down = false, out = [];
transport.send = async (to, m) => { if (down) throw new Error('WhatsApp is not connected'); const id = `m-${++n}`; out.push({ to: to.phone, id, ...m }); return { id }; };
const HOUR = 3600e3, id = (r) => Number(r.lastInsertRowid), row = () => ({ ...get('SELECT * FROM outgoing ORDER BY id DESC LIMIT 1') });
// A Tuesday at ten in the morning, Indian time, near today.
const tuesday = (() => { let t = Date.parse(`${istDay()}T04:30:00Z`); while (new Date(t).getUTCDay() !== 2) t += 24 * HOUR; return t; })();
run("INSERT INTO staff(login, name, role, pass_hash, phone) VALUES ('fund', 'Fund', 'fundraising', 'x', '919830000002'), ('accounts', 'Accounts', 'accounts', 'x', '919830000001')");
const admin = { role: 'admin', centre_id: null, login: 'admin' }, queued = () => get("SELECT count(*) AS n FROM message WHERE status = 'queued' AND category IN ('update','appeal')").n;
const donors = Array.from({ length: 12 }, (_, i) => { const d = id(run('INSERT INTO donor(name, phone) VALUES (?,?)', `Asha ${i}`, `9198200000${10 + i}`)); setConsent(d, { updates: true, appeals: true }, 'test'); run("INSERT INTO donation(donor_id, amount_paise, method, channel, cause, status, received_at) VALUES (?,50000,'upi','razorpay','Child Education','received',?)", d, `${istDay(Date.now() - 20 * 864e5)} 06:00:00`); return d; });
const fact = (text) => run("INSERT INTO activity(date, type, summary, raw_text, source_url, status, confirmed_at) VALUES (?,'news',?,?,'https://upayngo.org/x','confirmed',datetime('now'))", R.range(R.lastCycle())[0], text, text);
const say = async (text, phone = '919830000002') => { out = []; await incoming.message({ id: `in-${++n}`, phone, waUserId: null, jid: null, name: 'x', text, choice: null, voice: false, photo: null, file: null }); return out.at(-1)?.text; };

test('no preview was received, so nothing goes out, however long it waits', async () => {
  fact('Our volunteers opened a library with 200 books in Nagpur.');
  await R.prepareQuarter(undefined, false);
  down = true;
  await autopilot(tuesday);
  assert.equal(row().told_at, null);
  down = false;
  await autopilot(tuesday);
  assert.deepEqual(out.map((m) => m.to), ['919830000002'], 'only staff who may approve get it');
  assert.match(out[0].text, /Tomorrow at this time I send this:[^]*the report for [^]* to 12 donors|\*\d+\.\* The report for [^]*12 donors/i);
  assert.match(out[0].text, /library with 200 books[^]*reply \*STOP\*/);
  await autopilot(tuesday + 23 * HOUR);
  assert.deepEqual([row().status, queued()], ['waiting', 0], 'sent, but no phone has confirmed it');
  assert.equal(cards(admin).filter((c) => c.id.startsWith('quarter:')).length, 0, 'staff are not asked about it');
});

test('a day after a phone received the preview it goes out, once', async () => {
  incoming.status({ id: out[0].id, status: 'sent' });
  assert.equal(row().seen_at, null, 'the server has it, the phone does not');
  incoming.status({ id: out[0].id, status: 'delivered' });
  run('UPDATE outgoing SET seen_at = ?', new Date(tuesday).toISOString().slice(0, 19).replace('T', ' '));
  await autopilot(tuesday + 23.9 * HOUR);
  assert.equal(queued(), 0);
  await autopilot(tuesday + 24 * HOUR);
  assert.deepEqual([queued(), row().status], [12, 'gone']);
  await autopilot(tuesday + 25 * HOUR);
  assert.equal(queued(), 12);
  assert.equal(get("SELECT decided_by FROM report WHERE kind = 'story'").decided_by, 'Sahayogi');
});

test('STOP takes back what still waits, also after it went out, and only from staff who may', async () => {
  const no = row().id;
  await say(`STOP ${no}`, '919830000001');
  assert.equal(queued(), 12, 'the accounts person decides about money only');
  assert.match(await say(`stop ${no + 50}`), /do not know the number/);
  await R.sendNext();
  assert.match(await say(`Stop ${no}`), /11 messages still waiting were taken back/);
  assert.equal(queued(), 0);
});

const appeal = async () => { const r = id(run("INSERT INTO report(kind, segment, sentences, facts, written_by) VALUES ('appeal','winback',?,'{\"records\":[]}','template')", JSON.stringify([{ text: `You supported {cause} with us before${'.'.repeat(++n % 2 + 1)}`, sources: [] }]))); forgetCards(); return r; };
test('other words need a new preview; a stopped one stays, until somebody sends it after all', async () => {
  for (const d of donors) run("INSERT OR REPLACE INTO score(donor_id, segment, action, reason) VALUES (?,'Lapsed','winback','x')", d);
  const r = await appeal();
  await autopilot(tuesday);
  const mine = () => ({ ...get('SELECT * FROM outgoing WHERE key = ?', `ask:${r}`) });
  run("UPDATE outgoing SET seen_at = ? WHERE key = ?", '2020-01-01 00:00:00', `ask:${r}`);
  R.editReport(r, [{ text: 'You helped {cause} before, and we remember it.', sources: [] }], 'fund');
  await autopilot(tuesday + 48 * HOUR);
  assert.deepEqual([mine().status, mine().seen_at, queued()], ['waiting', null, 0]);
  assert.match(await say('STOP'), /Stopped: a request to 12 donors/);
  run("UPDATE outgoing SET seen_at = '2020-01-01 00:00:00' WHERE key = ?", `ask:${r}`);
  await autopilot(tuesday + 72 * HOUR);
  assert.deepEqual([mine().status, queued()], ['stopped', 0]);
  assert.equal(goingOut().list.find((x) => x.id === mine().id).status, 'stopped');
  await sendNow(mine().id, 'fund');
  assert.ok(queued() > 0);
  await assert.rejects(sendNow(mine().id, 'fund'), /not up to date|already/);
});

test('a possible name is a question for staff, and with the autopilot off everything is', async () => {
  run("DELETE FROM message"); run("UPDATE report SET status = 'rejected'");
  const r = await appeal();
  R.editReport(r, [{ text: 'Little Meena thanks you for {cause}.', sources: [] }], 'fund');
  forgetCards();
  assert.ok(cards(admin).some((c) => c.id === `ask:${r}`));
  R.editReport(r, [{ text: 'The children thank you for {cause}.', sources: [] }], 'fund');
  forgetCards();
  assert.ok(!cards(admin).some((c) => c.id === `ask:${r}`));
  saveSetting('autopilot', false); forgetCards();
  assert.ok(cards(admin).some((c) => c.id === `ask:${r}`));
  await autopilot(tuesday + 200 * HOUR);
  assert.equal(queued(), 0);
  assert.equal(setting('birthdaysAlone') ?? null, null);
});

test('what falls due on a Sunday waits for Monday, and a send that breaks becomes a question', async () => {
  saveSetting('autopilot', true); forgetCards();
  const saturday = tuesday + 4 * 24 * HOUR, r = get("SELECT id FROM report WHERE status = 'draft'").id;
  await autopilot(saturday);
  run('UPDATE outgoing SET seen_at = ? WHERE key = ?', new Date(saturday).toISOString().slice(0, 19).replace('T', ' '), `ask:${r}`);
  await autopilot(saturday + 25 * HOUR);
  assert.equal(queued(), 0);
  run("CREATE TRIGGER broken BEFORE INSERT ON message WHEN NEW.category = 'appeal' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  await autopilot(saturday + 48 * HOUR);
  assert.equal(get('SELECT status FROM outgoing WHERE key = ?', `ask:${r}`).status, 'held');
  assert.ok(cards(admin).some((c) => c.id === `ask:${r}`));
  run('DROP TRIGGER broken');
});

test('what stays in the house needs no preview: a complete centre update is saved, one with a gap is asked about', async () => {
  const { newActivity, setFields } = await import('../src/activities.js'), centre = id(run("INSERT INTO centre(name, city, children) VALUES ('Test Centre','Nagpur',50)")), by = get('SELECT id FROM staff LIMIT 1').id;
  const whole = await newActivity(centre, by, 'aaj 48 bachche aaye, maths class'), gap = await newActivity(centre, by, 'kal health check-up hua');
  setFields(whole.id, { date: istDay() });
  forgetCards();
  assert.equal(cards(admin).some((c) => c.id === `act:${whole.id}`), false);
  await autopilot(tuesday);
  assert.equal(get('SELECT status FROM activity WHERE id = ?', whole.id).status, 'confirmed');
  assert.ok(cards(admin).some((c) => c.id === `act:${gap.id}`));
});

test('after two reminders a small missed donation is let go, a larger one is worth a call', async () => {
  const { runDues, dueCards } = await import('../src/dues.js'), late = istDay(Date.now() - 10 * 864e5);
  for (const [i, paise] of [[0, 20000], [1, 300000]]) run("INSERT INTO due(donor_id, kind, amount_paise, due_on, told, told_at) VALUES (?,'promise',?,?,2,?)", donors[i], paise, late, late);
  runDues();
  assert.deepEqual(dueCards().map((c) => c.donor), [donors[1]]);
});
