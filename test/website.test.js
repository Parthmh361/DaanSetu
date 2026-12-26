import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:', ORG_NAME: 'UPAY' });
const { all, get, run, saveSetting } = await import('../src/db.js');
const { web, feed, readCentres, readWebsite } = await import('../src/website.js');
const { draftReport, getReport, decideReport, prepareQuarter, quarterParts } = await import('../src/reports.js');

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

test('kept: facts word for word, with their centre. Left out: money, phone numbers, illness, possible names, opinions', () => {
  const kumbhari = get("SELECT id FROM centre WHERE name = 'Kumbhari'").id;
  assert.deepEqual(all('SELECT centre_id, date, type, summary, source_url, status FROM activity ORDER BY date').map((a) => ({ ...a })), [
    { centre_id: kumbhari, date: '2026-07-03', type: 'news', summary: 'Our volunteers opened 2 new learning corners at Kumbhari in June.', source_url: 'https://upayngo.wordpress.com/story/', status: 'confirmed' },
    { centre_id: null, date: '2026-09-08', type: 'news', summary: 'Between 2020 and March 2026, 5,269 students applied, while 1,191 were successfully onboarded.', source_url: 'https://upayngo.wordpress.com/internship/', status: 'confirmed' },
  ], 'the sentence about Jadhav is not there: it may be a name');
  assert.equal(get("SELECT count(*) AS n FROM web_item WHERE url LIKE '%opinion%'").n, 0);
});

test('a site that does not answer loses nothing', async () => {
  down = 'upayngo.org/wp-json';
  const r = await readWebsite({ add: true }, 'admin');
  assert.equal(r.problems.length, 2);
  assert.match(r.problems[0], /upayngo\.org \(pages\): answered 503/);
  assert.deepEqual([get('SELECT count(*) AS n FROM centre').n, get('SELECT count(*) AS n FROM activity').n], [7, 2]);
  down = null;
});

test('the quarter’s report writes itself from the website, and one approval is all it needs', async () => {
  await prepareQuarter('2026-Q3');
  const [everyone] = quarterParts('2026-Q3');
  assert.deepEqual(everyone.sentences.map((s) => s.text), ['Our volunteers opened 2 new learning corners at Kumbhari in June.', 'Between 2020 and March 2026, 5,269 students applied, while 1,191 were successfully onboarded.']);
  assert.deepEqual([everyone.problems.flat(), everyone.names, everyone.facts.glance['Children at our centres']], [[], [], '1,518']);
  const kumbhari = get("SELECT id FROM centre WHERE name = 'Kumbhari'").id;
  assert.equal(getReport(await draftReport(kumbhari, '2026-Q3', 'fund')).sentences.length, 1, 'news about the whole organisation stays out of a centre’s report');
  assert.ok(decideReport(everyone.id, { approve: true }, 'fund'));
});

test('a page that changes: a new sentence comes in, a sentence that is gone is withdrawn, and one post does not repeat itself', async () => {
  posts.push(post('more', 'More', '2026-09-20', 'Our 40 volunteers planted trees around the Wadoda centre.', 'These volunteers came from 9 colleges in Nagpur, and our 40 volunteers planted trees.', 'Our 40 volunteers also cleaned the Wadoda centre after planting.'));
  assert.equal((await readWebsite()).posts, 1);
  const now = () => all("SELECT summary FROM activity WHERE source_url LIKE '%more%' AND status = 'confirmed'").map((a) => a.summary);
  assert.deepEqual(now(), ['Our 40 volunteers planted trees around the Wadoda centre.'], 'the other two say nothing new or hang on the sentence before');
  posts.at(-1).content = '<p>Our 55 volunteers planted trees around the Wadoda centre.</p>';
  assert.equal((await readWebsite()).posts, 1);
  assert.deepEqual(now(), ['Our 55 volunteers planted trees around the Wadoda centre.']);
  assert.equal((await readWebsite()).posts, 0);
});
