// What the records say about groups of donors, and birthdays: only large and clear differences, only with consent.
import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:', UPI_VPA: 'ngo@bank', ORG_NAME: 'UPAY' });
const { all, get, run, tx, istDay, setting, saveSetting } = await import('../src/db.js');
const { differs, findIdeas, ideas, ageGroup, segmentOf } = await import('../src/ideas.js');
const { scoreDonors } = await import('../src/growth.js');
const { prepareAppeals } = await import('../src/reports.js');
const { cards, answer, forgetCards } = await import('../src/cards.js');
const { saveBirthday, birthdaysAlone } = await import('../src/birthdays.js');
const { ask } = await import('../src/ask.js');
const { erasePerson, savePerson, onePerson } = await import('../src/people.js');
const { mergeDonors } = await import('../src/donors.js');
const { saveOwnBirthday, donationPage } = await import('../src/pages.js');
const { donationToken } = await import('../src/ledger.js');

const fund = { id: 1, login: 'fund', name: 'Fund', role: 'fundraising', centre_id: null }, H = 'Health & Nutrition', E = 'Child Education';
let n = 0;
const donor = (cause, days, { agreed = true, birthday = null, city = 'Pune', rupees = 700 } = {}) => {
  const id = Number(run('INSERT INTO donor(name, phone, city, birthday) VALUES (?,?,?,?)', `Donor ${++n}`, `91${String(9000000000 + n)}`, city, birthday).lastInsertRowid);
  for (const ago of days) run("INSERT INTO donation(donor_id, amount_paise, method, channel, cause, status, received_at) VALUES (?,?,'upi','bank',?,'received',?)", id, rupees * 100, cause, `${istDay(Date.now() - ago * 864e5)} 06:30:00`);
  if (agreed) for (const p of ['updates', 'appeals']) run("INSERT INTO consent(donor_id, purpose, proof) VALUES (?,?,'test')", id, p);
  return id;
};
const card = (start) => { forgetCards(); return cards(fund).find((c) => c.id.startsWith(start) && (start !== 'ask:' || /within a year more/.test(c.text))); }, sent = (id) => all("SELECT category, body FROM message WHERE donor_id = ? AND direction = 'out'", id);

saveSetting('autopilot', false); // here staff answer every question; what goes out alone is in autopilot.test.js
test('a difference counts only if both groups are large and chance does not explain it', () => {
  assert.equal(differs(50, 99, 300, 1000), false, 'too few people');
  assert.equal(differs(36, 120, 250, 1000), false, 'could be chance');
  assert.equal(differs(20000, 100000, 19000, 100000), false, 'certain, but too small to matter');
  assert.equal(differs(60, 120, 250, 1000), true);
});

let waiting, silent, stopped;
test('the clear pattern becomes one question with its numbers, and only people who agreed are asked', async () => {
  tx(() => {
    for (let i = 0; i < 150; i++) donor(H, i % 10 < 6 ? [800, 700] : [800]);
    for (let i = 0; i < 300; i++) donor(E, i % 10 < 3 ? [800, 700] : [800]);
    waiting = Array.from({ length: 6 }, () => donor(H, [120]));
    silent = donor(H, [120], { agreed: false }); stopped = donor(H, [120]);
    run("UPDATE donor SET opted_out_at = datetime('now') WHERE id = ?", stopped);
    donor(E, [120]);
  });
  scoreDonors();
  await prepareAppeals();
  const again = ideas().found.filter((i) => i.kind === 'again');
  assert.deepEqual(again.map((i) => [i.by, i.value, i.n, i.others, i.days]), [['cause', H, 150, 300, 100]], 'cities, months and amounts are the same for all, so nothing is said about them');
  const c = card('ask:');
  assert.equal(c.text, `People whose first donation was for ${H} give again within a year more often than others. 6 donors gave only once so far. Invite them?`);
  assert.match(c.more, /^60% of 150 such people gave again within a year, half of them within 100 days\. Of the other 300 people it was 30%\./);
  assert.doesNotMatch(c.sample, /often|others|60%/);
  await answer(c.id, 'send', {}, fund);
  assert.deepEqual(waiting.map((id) => sent(id).length), Array(6).fill(1));
  assert.deepEqual([sent(silent), sent(stopped)], [[], []]);
  await prepareAppeals();
  assert.equal(card('ask:'), undefined, 'not the same question again');
  const said = ask('Who is likely to give again?');
  assert.deepEqual(said.table.rows[0].slice(1), ['60%', '30%', '150']);
});

test('small numbers: nothing is found and nothing is claimed', () => {
  assert.match(ask('which age group gives for what?').say, /^No donor has told us their birthday yet\. I need at least 20/);
  tx(() => { for (let i = 0; i < 25; i++) donor(H, [50], { birthday: '1990-05-05' }); for (let i = 0; i < 5; i++) donor(E, [50], { birthday: '1950-05-05' }); });
  const out = ask('which age group gives for what?');
  assert.deepEqual(out.table.rows, [[ageGroup('1990-05-05'), '25', `${H} (100%)`, '0%']], 'five people are not an age group');
  assert.match(out.say, /^30 donors .*do not differ enough/);
  findIdeas();
  assert.ok(!ideas().found.some((i) => i.by === 'age'));
  assert.equal(typeof segmentOf(ideas().found[0]), 'string');
});

const born = (y, days = 0) => `${istDay().slice(0, 4) - y}${istDay(Date.now() + days * 864e5).slice(4)}`;
test('a birthday: only adults, only real days, once on the donor’s own page', () => {
  const id = donor(E, [3]), token = donationToken(get('SELECT id FROM donation WHERE donor_id = ?', id).id);
  assert.match(donationPage(token), /Your birthday, if you like/);
  for (const [bad, why] of [['', /full date/], ['1990-02-31', /full date/], ['1990', /full date/], ['1200-01-01', /full date/], [`${istDay().slice(0, 4) - 10}-01-01`, /adults only/]]) assert.throws(() => saveOwnBirthday(token, { birthday: bad }), why);
  saveOwnBirthday(token, { birthday: '1985-06-07' });
  assert.equal(get('SELECT birthday FROM donor WHERE id = ?', id).birthday, '1985-06-07');
  assert.doesNotMatch(donationPage(token), /birthday|1985/);
  assert.throws(() => saveOwnBirthday(token, { birthday: '1986-06-07' }), /saved already/);
  const d = onePerson(id);
  savePerson(id, { ...d, birthday: '' }, 'fund');
  assert.equal(get('SELECT birthday FROM donor WHERE id = ?', id).birthday, null, 'staff can delete it');
});

test('wishes go out on the day, once, and invite only those who agreed to requests', async () => {
  const yes = donor(E, [200]), news = donor(E, [200], { agreed: false }), no = donor(E, [200], { agreed: false }), other = donor(E, [200]);
  run("INSERT INTO consent(donor_id, purpose, proof) VALUES (?,'updates','test')", news);
  for (const id of [yes, news, no]) saveBirthday(id, born(40));
  saveBirthday(other, born(40, 5));
  const c = card('birthday:');
  assert.equal(c.text, '2 donors have a birthday today. Send our wishes?');
  await answer(c.id, 'always', {}, fund);
  assert.deepEqual([yes, news, no, other].map((id) => sent(id).map((m) => m.category)), [['appeal'], ['update'], [], []]);
  assert.match(sent(yes)[0].body, /birthday donation/);
  assert.doesNotMatch(sent(news)[0].body, /donation/);
  birthdaysAlone();
  assert.equal(sent(yes).length, 1);
  assert.equal(setting('birthdaysAlone'), true);
  assert.equal(card('birthday:'), undefined);
});

test('a birthday goes along when two records become one, and is gone when the donor is deleted', () => {
  const a = donor(E, [30]), b = donor(E, [30], { birthday: '1980-01-02' });
  mergeDonors(b, a, 'fund');
  assert.equal(get('SELECT birthday FROM donor WHERE id = ?', a).birthday, '1980-01-02');
  erasePerson(a, 'email, today', 'fund');
  assert.deepEqual(all('SELECT birthday FROM donor WHERE id IN (?,?)', a, b).map((d) => d.birthday), [null, null]);
});

test('an age group is invited for its cause, each person in proportion to what they give, and the message does not mention the group', async () => {
  const { personal, audience } = await import('../src/reports.js'), { dayFor } = await import('../src/offers.js'), young = born(36), old = born(66), group = ageGroup(young);
  tx(() => {
    for (let i = 0; i < 200; i++) donor(i % 10 < 8 ? E : H, [150], { birthday: young, rupees: i < 80 ? 9000 : 6000 }); // the top 5% get a call, never a message
    for (let i = 0; i < 200; i++) donor(i % 10 < 2 ? E : H, [150], { birthday: old });
  });
  const small = donor(H, [150], { birthday: young, rupees: 400 }), large = donor(H, [150], { birthday: young, rupees: 6000 }), silentOne = donor(H, [150], { birthday: young, agreed: false });
  scoreDonors();
  const idea = findIdeas().find((i) => i.by === 'age' && i.value === group && i.cause === E);
  assert.ok(idea, 'the age group is found');
  const r = { kind: 'appeal', segment: segmentOf(idea), sentences: [{ text: 'Our centres also need support for Child Education.' }] }, to = audience(r);
  assert.deepEqual([small, large, silentOne].map((id) => to.includes(id)), [true, true, false]);
  const day = dayFor(E, 0, 45), says = (id) => personal(r, id).body;
  assert.match(says(small), /One way to help: give books for a library\./);
  assert.match(says(large), /One way to help: sponsor a teacher \(₹5,000 a month\)\./);
  assert.equal(says(large).includes(' is on '), !!day);
  assert.doesNotMatch(says(large), new RegExp(`${group}|aged|often|others`));
});
