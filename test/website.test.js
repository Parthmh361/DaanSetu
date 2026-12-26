import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:', ORG_NAME: 'UPAY' });
const { all, get, run, saveSetting } = await import('../src/db.js');
const { web, feed, readCentres, readWebsite, news, useNews } = await import('../src/website.js');
const { draftReport, getReport, decideReport } = await import('../src/reports.js');

// Built like the pages on upayngo.org: name, sometimes a phone number or the programme's name, label, number, address.
const block = (...parts) => parts.map((p) => `<div class="x"><h3>${p}</h3></div>`).join('\n');
const page = (title, ...centres) => ({ link: `https://upayngo.org/${title.toLowerCase().replace(/\W+/g, '-')}/`, date: '2020-01-01', title, content: `<style>.a{b:c}</style><p>80</p><p>VOLUNTEERS</p><p>524</p><p>CHILDREN</p><h2>Centers in ${title}</h2>${centres.map((c) => block(...c)).join('')}<h2>Our Team</h2>` });
const pages = [
  page('Mauda Center', ['Kumbhari Center', 'Total Children Serving', '79', 'Kumbhari Village'], ['Wadoda Centre', 'Total Children Serving', '1,193', 'Wadoda']),
  page('Gurgaon Center', ['Scottish 57 Center', 'Contact No: 9800000000', 'Total Children Serving', '65', 'Sec 57'], ['Sohna Road Center', 'Total Students Serving', '80', 'Badshahpur']),
  page('Gadarwara Zone', ['Footpathshaala center', 'Students enrolled', '71', 'Labour colony']),
  page('Bengaluru Center', ['Samarth', '9800000001', 'Total Women Serving', '12', 'Office']),
  page('Pune Center', ['Gosavi Basti Center', 'REACH &amp; TEACH CENTER', 'Total Children Serving', '30', 'Lane no 3']),
];
const post = (link, title, date, ...paragraphs) => ({ link: `https://upayngo.wordpress.com/${link}/`, title, date, content: paragraphs.map((p) => `<p class="wp-block-paragraph">${p}</p>`).join('\n') });
const posts = [
  post('internship', 'Building India&#8217;s Next&nbsp;Generation', '2026-09-08', '<strong>5,269</strong> applications received', 'Between 2020 and March 2026, 5,269 students applied, while 1,191 were successfully <em>onboarded</em>.', 'We received &#8377;5,00,000 for our centres in 2025 from a donor.', 'Call our office on 98200 12345 to join 40 other volunteers.'),
  post('story', 'A life that refused to stop', '2026-07-03', 'Jadhav joined our Kumbhari centre in 2019 and is now 18 years old.', 'At the age of eight, he met with a severe accident near our centre.', 'Three children in our centre were suffering from tuberculosis.', 'Our volunteers opened 2 new learning corners at Kumbhari in June.'),
  post('opinion', 'A thought', '2026-07-01', 'Education is a slow and beautiful thing that belongs to everybody.'),
];
let down = null;
web.read = async (url) => { if (down && url.includes(down)) throw new Error('answered 503'); return url.includes('/pages') ? pages : posts; };
saveSetting('websites', ['https://upayngo.org', 'https://upayngo.wordpress.com']);

test('centre pages: names, children, and women who are not counted as children', () => {
  const found = pages.flatMap(readCentres).map((c) => [c.name, c.city, c.children]);
  assert.deepEqual(found, [['Kumbhari', 'Mauda', 79], ['Wadoda', 'Mauda', 1193], ['Scottish 57', 'Gurgaon', 65], ['Sohna Road', 'Gurgaon', 80], ['Footpathshaala Gadarwara', 'Gadarwara', 71], ['Samarth Bengaluru', 'Bengaluru', null], ['Gosavi Basti', 'Pune', 30]]);
  assert.deepEqual(readCentres({ title: 'About', link: 'x', content: '<p>Our children</p><p>are 30</p>' }), []);
});

test('only public https addresses are ever opened', () => {
  assert.match(feed('https://upayngo.org', 'pages'), /^https:\/\/upayngo\.org\/wp-json\/wp\/v2\/pages\?/);
  assert.match(feed('https://upayngo.wordpress.com/', 'posts'), /^https:\/\/public-api\.wordpress\.com\/wp\/v2\/sites\/upayngo\.wordpress\.com\/posts\?.*&after=\d{4}-/);
  for (const bad of ['http://upayngo.org', 'https://localhost', 'https://127.0.0.1', 'https://[::1]', 'https://10.0.0.5/x', 'https://router.local', 'https://upayngo.org:8443', 'file:///etc/passwd', 'upayngo.org', '']) assert.equal(feed(bad, 'pages'), null, bad);
});

test('the daily read keeps numbers right, adds a centre only when an admin asks, and never repeats a post', async () => {
  run("INSERT INTO centre(name, children) VALUES ('Kumbhari', 60)");
  assert.deepEqual((({ posts: p, added, changed, problems }) => [p, added, changed, problems.length])(await readWebsite()), [2, 0, 1, 0]);
  assert.deepEqual({ ...get("SELECT children, city, source_url AS url FROM centre WHERE name = 'Kumbhari'") }, { children: 79, city: 'Mauda', url: 'https://upayngo.org/mauda-center/' });
  assert.equal((await readWebsite({ add: true }, 'admin')).added, 6);
  const again = await readWebsite({ add: true }, 'admin');
  assert.deepEqual([again.posts, again.added, again.changed, get('SELECT count(*) AS n FROM centre').n, get('SELECT count(*) AS n FROM web_item').n], [0, 0, 0, 7, 2]);
});

test('offered: facts word for word. Not offered: money, phone numbers, illness, one person’s life, opinions', () => {
  const [internship, story] = news();
  assert.equal(internship.title, 'Building India’s Next Generation');
  assert.deepEqual(internship.sentences.map((s) => s.text), ['Between 2020 and March 2026, 5,269 students applied, while 1,191 were successfully onboarded.']);
  assert.deepEqual(story.sentences.map((s) => [s.text, s.names]), [['Jadhav joined our Kumbhari centre in 2019 and is now 18 years old.', ['Jadhav']], ['Our volunteers opened 2 new learning corners at Kumbhari in June.', []]]);
  assert.equal(story.sentences[1].centreId, get("SELECT id FROM centre WHERE name = 'Kumbhari'").id);
});

test('a site that does not answer loses nothing', async () => {
  down = 'upayngo.org/wp-json';
  const r = await readWebsite({ add: true }, 'admin');
  assert.equal(r.problems.length, 2);
  assert.match(r.problems[0], /upayngo\.org \(pages\): answered 503/);
  assert.deepEqual([get('SELECT count(*) AS n FROM centre').n, news().length], [7, 2]);
  down = null;
});

test('ticked sentences reach the report unchanged; names need a person’s check, and a child without consent is refused', async () => {
  const [internship, story] = news(), kumbhari = get("SELECT id FROM centre WHERE name = 'Kumbhari'").id;
  assert.throws(() => useNews(story.id, { use: [0], centres: { 0: kumbhari } }, 'fund'), /not children's names: Jadhav/);
  run("INSERT INTO child(code, first_name, centre_id) VALUES ('KUM-1', 'Jadhav', ?)", kumbhari);
  assert.throws(() => useNews(story.id, { use: [0], centres: { 0: kumbhari }, checked: true }, 'fund'), /child's name without recorded consent/);
  assert.throws(() => useNews(story.id, { use: [1], centres: { 1: 999 } }, 'fund'), /centre was not found/);
  assert.equal(get('SELECT count(*) AS n FROM activity').n, 0);
  assert.deepEqual(useNews(story.id, { use: [1], centres: { 1: kumbhari } }, 'fund'), { used: 1 });
  assert.throws(() => useNews(story.id, { use: [1] }, 'fund'), /already decided/);
  useNews(internship.id, { use: [0] }, 'fund');
  await readWebsite();
  assert.equal(news().length, 0, 'a decided post does not come back');
  assert.deepEqual(all('SELECT centre_id, date, type, child_count, source_url, status FROM activity ORDER BY id').map((a) => ({ ...a })), [
    { centre_id: kumbhari, date: '2026-07-03', type: 'news', child_count: null, source_url: 'https://upayngo.wordpress.com/story/', status: 'confirmed' },
    { centre_id: null, date: '2026-09-08', type: 'news', child_count: null, source_url: 'https://upayngo.wordpress.com/internship/', status: 'confirmed' },
  ]);
  const everyone = getReport(await draftReport(null, '2026-Q3', 'fund'));
  assert.deepEqual(everyone.sentences.map((s) => s.text), ['Our volunteers opened 2 new learning corners at Kumbhari in June.', 'Between 2020 and March 2026, 5,269 students applied, while 1,191 were successfully onboarded.']);
  assert.deepEqual(everyone.problems.flat(), []);
  assert.equal(everyone.facts.glance['Children at our centres'], '1,518');
  assert.equal(getReport(await draftReport(kumbhari, '2026-Q3', 'fund')).sentences.length, 1, 'news about the whole organisation stays out of a centre’s report');
  assert.ok(decideReport(everyone.id, { approve: true }, 'fund'));
});

test('a post without anything to use is skipped, and staff can put one aside', async () => {
  assert.equal(get("SELECT count(*) AS n FROM web_item WHERE url LIKE '%opinion%'").n, 0);
  posts.push(post('more', 'More', '2026-09-20', 'Our 40 volunteers planted trees around the Wadoda centre.'));
  assert.equal((await readWebsite()).posts, 1);
  assert.deepEqual(useNews(news()[0].id, { use: [] }, 'fund'), { used: 0 });
  assert.equal(get("SELECT status FROM web_item WHERE url LIKE '%more%'").status, 'ignored');
});
