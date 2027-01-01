// What the app takes from WhatsApp groups and from the paper form, and what it leaves alone.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MEDIA_DIR = fileURLToPath(new URL('../.tmp/groups-test', import.meta.url));
Object.assign(process.env, { DB_PATH: ':memory:', MEDIA_DIR, UPI_VPA: 'ngo@bank' });
const { all, get, run, istDay, saveSetting } = await import('../src/db.js');
const { incoming, transport, wa } = await import('../src/whatsapp.js');
const { factIn, readExport, saveGroups, liveGroups } = await import('../src/groups.js');
const { drop } = await import('../src/box.js');
const { cards, answer } = await import('../src/cards.js');
const { ai } = await import('../src/ai.js');
const { zip } = await import('../src/zip.js');
const { lastCycle, range } = await import('../src/reports.js');
after(() => rmSync(MEDIA_DIR, { recursive: true, force: true }));

let written = 0;
transport.send = async () => { written++; return { id: `m-${written}` }; };
const centre = (name) => Number(run('INSERT INTO centre(name) VALUES (?)', name).lastInsertRowid), [jagdish, narsala] = [centre('Jagdish Nagar'), centre('Narsala')];
const fund = { id: 1, login: 'fund', name: 'Fund', role: 'fundraising', centre_id: null }, sunita = { id: 2, login: 'sunita', name: 'Sunita', role: 'coordinator', centre_id: jagdish };
for (const s of [fund, sunita]) run('INSERT INTO staff(id, login, name, role, centre_id, pass_hash) VALUES (?,?,?,?,?,?)', s.id, s.login, s.name, s.role, s.centre_id, 'x');
const facts = () => all("SELECT a.date, a.type, a.child_count AS n, c.name AS centre FROM activity a LEFT JOIN centre c ON c.id = a.centre_id WHERE a.status = 'confirmed' ORDER BY a.id").map((a) => ({ ...a }));
const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0]), Buffer.alloc(20)]);

test('a message counts only when it says what happened: no plans, questions, requests, greetings, accidents, and parents are not children', () => {
  const read = (text) => { const f = factIn(text, '2026-12-12'); return f && [f.type, f.child_count, f.date.slice(8)]; };
  for (const [text, fact] of [
    ['Today 42 children came, maths class', ['maths class', 42, '12']], ['aaj 38 bachche aaye, English class hui. Please send notebooks.', ['English class', 38, '12']], ['25 students attended drawing class yesterday', ['drawing class', 25, '11']],
    ['Bal Sabha conducted today', ['Bal Sabha', null, '12']], ['PTM held, 35 parents came', ['parents’ meeting', null, '12']], ['DAILY CENTRE REPORT\nDate: 11/12/26\nTotal number students present: 44\nSubject: maths', ['maths class', 44, '11']],
    ['Kal PTM hai, sab aana', null], ['Tomorrow health check-up at 10', null], ['Will 40 children come for the test?', null], ['Class cancelled due to rain', null], ['Good morning', null], ['Happy birthday Riya!', null], ['40 children came to class, one child got hurt', null],
  ]) assert.deepEqual(read(text), fact, text);
});

test('live: only a group the admin switched on is read, nothing is written in it, and a correction counts once', async () => {
  const live = (jid, text, photo = null) => incoming.reads(jid) && incoming.group({ jid, at: Date.now(), text, photo });
  wa.status = 'connected';
  wa.sock = { groupFetchAllParticipating: async () => ({ a: { id: 'a@g.us', subject: 'UPAY Jagdish Nagar' }, b: { id: 'b@g.us', subject: 'Family' }, c: { id: 'c@g.us', subject: 'Nagpur zone' } }) };
  assert.equal(await live('a@g.us', 'Today 42 children came, maths class'), false);
  assert.deepEqual(await saveGroups({ 'a@g.us': String(jagdish), 'c@g.us': 'several', 'x@g.us': '1' }, 'admin'), { on: 2 });
  assert.deepEqual((await liveGroups()).map((g) => [g.name, g.read]), [['Family', ''], ['Nagpur zone', 'several'], ['UPAY Jagdish Nagar', jagdish]]);
  await live('a@g.us', 'Today 42 children came, maths class with Rohan');
  await live('a@g.us', 'Sorry, 24 children came, maths class');
  await live('b@g.us', 'Today 30 children came, maths class');
  await live('c@g.us', 'Narsala: 31 children present, English class');
  await live('c@g.us', '50 children present, English class');
  assert.deepEqual(facts(), [{ date: istDay(), type: 'maths class', n: 24, centre: 'Jagdish Nagar' }, { date: istDay(), type: 'English class', n: 31, centre: 'Narsala' }]);
  assert.doesNotMatch(JSON.stringify(all('SELECT raw_text FROM activity')), /Rohan/);
  assert.equal(written, 0);
  wa.sock = null;
});

test('photos of a group: at most three for each centre and quarter, and no donor sees one before staff said yes', async () => {
  for (let i = 0; i < 5; i++) await incoming.group({ jid: 'a@g.us', at: Date.now(), text: '', photo: async () => jpg });
  assert.deepEqual(all('SELECT consent, approved FROM media').map((m) => ({ ...m })), Array(3).fill({ consent: 'unknown', approved: 0 }));
});

test('an exported chat from Android or iPhone, with or without photos', async () => {
  assert.deepEqual(readExport('12/09/26, 6:22 pm - Messages are end-to-end encrypted.\n12/09/26, 6:23\u202fpm - Sunita: 42 children came\nmaths class\n13/09/26, 18:05 - +91 98200 12345: IMG-1.jpg (file attached)\nBal Sabha held'),
    [{ day: '2026-09-12', photo: null, text: '42 children came\nmaths class' }, { day: '2026-09-13', photo: 'IMG-1.jpg', text: 'Bal Sabha held' }]);
  assert.deepEqual(readExport('[9/12/26, 6:22:11 PM] Sunita: \u200e<attached: P-2.jpg>\n[9/13/26, 6:25:00 PM] Imran: 30 children, test').map((r) => [r.day, r.photo]), [['2026-09-12', 'P-2.jpg'], ['2026-09-13', null]], 'an American phone puts the month first');

  const [from] = range(lastCycle()), [y, m] = from.split('-'), text = [`02/${m}/${y.slice(2)}, 6:22 pm - Sunita: 40 children came, science class`, `03/${m}/${y.slice(2)}, 6:22 pm - Sunita: IMG-1.jpg (file attached)\nSeva Day celebrated`, `03/${m}/${y.slice(2)}, 6:40 pm - Sunita: ok`].join('\n');
  run('DELETE FROM media'); run('DELETE FROM activity');
  await assert.rejects(drop(Buffer.from(text), { file: 'WhatsApp Chat with Staff.txt' }, fund), (e) => e.ask === 'group' && /“Staff”/.test(e.message));
  const file = zip({ 'WhatsApp Chat with UPAY Jagdish Nagar.txt': text, 'IMG-1.jpg': jpg });
  assert.match((await drop(file, { file: 'WhatsApp Chat with UPAY Jagdish Nagar.zip' }, fund)).say, /^3 messages read\. 2 of them say what happened/);
  assert.deepEqual(facts().map((f) => [f.date, f.type, f.n, f.centre]), [[`${y}-${m}-02`, 'science class', 40, 'Jagdish Nagar'], [`${y}-${m}-03`, 'Seva Day', null, 'Jagdish Nagar']]);
  assert.equal(get('SELECT count(*) AS n FROM media').n, 1);
  await drop(file, { file: 'WhatsApp Chat with UPAY Jagdish Nagar (1).zip' }, fund);
  assert.equal(facts().length, 2, 'the same chat again adds nothing');
  await assert.rejects(drop(file, { file: 'x.zip' }, sunita), /send this file to the office/);
});

test('the paper form goes to the AI service only when the admin allowed it, and counts only after a person said yes', async () => {
  const calls = [];
  ai.post = async (body) => { calls.push(body); return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ centre: 'Narsala Centre', month: '2026-09', working_days: 24, enrolled: 55, average_attendance: 42, volunteers: 6, held: ['Bal Sabha', 'Monthly test', 'Free lunch'] }) } }] }; };
  ai.on = true;
  const photo = Buffer.concat([jpg, Buffer.from('paper')]);
  await assert.rejects(drop(photo, { kind: 'paper', file: 'p.jpg' }, sunita), /type first what happened|recognised/);
  assert.equal(calls.length, 0);
  saveSetting('paperToAI', true);
  await drop(photo, { kind: 'paper', file: 'p.jpg' }, fund);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(JSON.stringify(calls[0].messages[0].content[0]), /Sunita|98200/);
  assert.equal(facts().some((f) => f.type === 'monthly report'), false);
  const card = cards(fund).find((c) => c.text === 'Is this what the paper says?');
  assert.equal(card.more.replace(' 2026,', ','), 'In September, the Narsala centre was open on 24 days and had 42 children on a usual day. There were a Bal Sabha and a monthly test.');
  assert.equal(cards(sunita).some((c) => c.id === card.id), false, 'another centre’s form');
  await answer(card.id, 'fix', { text: card.more.replace('42', '40') }, fund);
  assert.deepEqual({ ...get("SELECT date, summary, status FROM activity WHERE type = 'monthly report'") }, { date: '2026-09-30', summary: card.more.replace('42', '40'), status: 'confirmed' });
  ai.on = false;
});
