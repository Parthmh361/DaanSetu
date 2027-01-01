// New donors and companies: Instagram through its API, posts from real news, company pages, and Razorpay's own list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

Object.assign(process.env, { DB_PATH: ':memory:', MEDIA_DIR: mkdtempSync(join(process.env.TEST_TMP ?? tmpdir(), 'daansetu-')), UPI_VPA: 'ngo@bank', PUBLIC_URL: 'https://donate.example.org', ORG_NAME: 'UPAY', IG_TOKEN: 'secret-login-12345678', RAZORPAY_KEY_ID: 'rzp_test_x', RAZORPAY_KEY_SECRET: 'y' });
const { all, get, run, istDay, setting } = await import('../src/db.js');
const { web, savePictures } = await import('../src/website.js');
const { instagram, readInstagram, publish } = await import('../src/instagram.js');
const { preparePosts, postCards, whatWorks, campCards, occasions } = await import('../src/posts.js');
const { mayRead, publicUrl, companySite, readCompany, reasonOf } = await import('../src/csr.js');
const { razorpay, readPayments } = await import('../src/razorpay.js');
const { leadCard, leadNamed } = await import('../src/leads.js');
const { answer } = await import('../src/cards.js');
const { proposal } = await import('../src/documents.js');
const { unzip } = await import('../src/zip.js');

const jpg = readFileSync('data/demo-photo-1.jpg'), id = (r) => Number(r.lastInsertRowid), ago = (n) => new Date(Date.now() - n * 864e5);
instagram.pause = 0;
web.image = async () => jpg;
run("INSERT INTO centre(name, city, children) VALUES ('Jagdish Nagar','Nagpur',100), ('Sohna Road','Gurgaon',80)");
run("INSERT INTO staff(id, login, name, role, pass_hash) VALUES (1,'fund','Fund','fundraising','x')");
const fund = { id: 1, login: 'fund', name: 'Fund', role: 'fundraising', centre_id: null };

// ---------- Instagram ----------
let calls = [], posts = [], broken = null, made = 0;
instagram.renew = async () => 'renewed-login';
instagram.call = async (path, q) => {
  calls.push([path, q]);
  if (broken && path.endsWith(broken)) throw new Error('connection lost');
  if (path === 'me') return { user_id: '77', username: 'upay_test' };
  if (path === '77/media' && !q.post) return { data: posts };
  if (path === '77/media') return { id: 'box1' };
  if (path === 'box1') return { status_code: 'FINISHED' };
  if (path === '77/media_publish') return { id: made++ ? `ig-new${made}` : 'ig-new' };
  if (path.endsWith('/insights')) return { data: [{ name: 'reach', values: [{ value: 900 }] }, { name: 'saved', values: [{ value: 4 }] }] };
  return { permalink: 'https://www.instagram.com/p/NEW/' };
};
const post = (n, caption, more = {}) => ({ id: `ig${n}`, caption, media_type: 'IMAGE', media_url: `https://scontent.cdninstagram.com/${n}.jpg`, permalink: `https://www.instagram.com/p/${n}/`, timestamp: ago(n).toISOString(), like_count: 5, comments_count: 1, ...more });

test('our own Instagram posts become facts and photos, once; a child’s name in a caption is not taken', async () => {
  posts = [post(1, '🎉 Our volunteers opened a library with 200 books in Nagpur. #education @friend'), post(2, 'Little Priya won 3 medals at our centre and we celebrated with everybody today.'), post(3, 'Our centre celebrated Republic Day with 90 children and a parade.', { media_url: 'https://evil.example/x.jpg' })];
  const r = await readInstagram();
  assert.deepEqual([r.problem, r.posts, r.name], [null, 3, 'upay_test']);
  const facts = all('SELECT summary, source_url FROM activity');
  assert.ok(facts.some((f) => f.summary === 'Our volunteers opened a library with 200 books in Nagpur.' && f.source_url.endsWith('/p/1/')));
  assert.ok(!facts.some((f) => /Priya/.test(f.summary)));
  assert.equal(get('SELECT count(*) AS n FROM media').n, 1, 'only pictures from Instagram’s own servers');
  assert.equal(get("SELECT reach FROM post WHERE ig_id = 'ig1'").reach, 900);
  await readInstagram();
  assert.deepEqual([get('SELECT count(*) AS n FROM activity').n, get('SELECT count(*) AS n FROM post').n, get('SELECT count(*) AS n FROM media').n], [facts.length, 3, 1]);
  assert.equal(setting('instagramLogin').token, 'renewed-login');
});

const event = (text, day, approved = 1) => { const a = id(run("INSERT INTO activity(date, type, cause, summary, raw_text, source_url, status, confirmed_at) VALUES (?,'news','Child Education',?,?,?,'confirmed',datetime('now'))", istDay(day.getTime()), text, text, `https://upayngo.org/${encodeURIComponent(text)}`)); run("INSERT INTO media(activity_id, file, mime, consent, approved) VALUES (?,?,'image/jpeg','no child shown',?)", a, `x${a}.jpg`, approved); return a; };
test('a post is made only from news with a cleared photo, and is not posted twice', async () => {
  event('Our volunteers opened a science room with 40 seats in Nagpur.', ago(2), 0);
  assert.equal(await preparePosts(), 0, 'the photo is not cleared');
  run('UPDATE media SET approved = 1 WHERE file LIKE ?', 'x%');
  const n = await preparePosts(), [card] = postCards();
  assert.match(card.sample, /science room with 40 seats[^]*donate\.example\.org[^]*#UPAY/);
  assert.equal(await preparePosts(), 0, 'one at a time');
  calls = [];
  await card.options[0].run({}, 'Sahayogi');
  assert.match(calls.find(([p, q]) => p === '77/media' && q.post)[1].post.image_url, /^https:\/\/donate\.example\.org\/media\/\d+\?/);
  assert.deepEqual({ ...get('SELECT status, ig_id, permalink FROM post WHERE id = ?', n) }, { status: 'posted', ig_id: 'ig-new', permalink: 'https://www.instagram.com/p/NEW/' });
  await assert.rejects(publish(n), /out already/);
  assert.equal(await preparePosts(), 0, 'this news is told');
  const facts = get('SELECT count(*) AS n FROM activity').n;
  posts = [post(9, get('SELECT caption FROM post WHERE id = ?', n).caption, { id: 'ig-new', timestamp: ago(0).toISOString() })];
  await readInstagram();
  assert.equal(get('SELECT count(*) AS n FROM activity').n, facts, 'our own post is no second event');
});

test('if the line breaks at the last step a person looks; before that it may be tried again', async () => {
  event('Our volunteers planted 60 trees with the children of Sohna Road.', ago(3));
  const n = await preparePosts();
  broken = 'box1';
  await assert.rejects(publish(n), /connection lost/);
  assert.equal(get('SELECT status FROM post WHERE id = ?', n).status, 'draft');
  broken = 'media_publish';
  await assert.rejects(publish(n), /connection lost/);
  broken = null;
  await assert.rejects(publish(n), /out already/);
  run("UPDATE post SET posted_at = datetime('now', '-1 hour') WHERE id = ?", n);
  const [card] = postCards();
  assert.match(card.text, /Is this post there/);
  assert.equal(card.auto, undefined, 'never by itself');
  card.options[0].run();
});

test('at most three posts a week', async () => {
  event('Our volunteers held a reading day with 55 children in Nagpur.', ago(4));
  await publish(await preparePosts());
  event('Our volunteers held a maths contest with 75 children in Nagpur today.', ago(4));
  assert.equal(await preparePosts(), 0);
});

test('what reaches people is said only when the difference is clear', () => {
  run('DELETE FROM post');
  const add = (theme, reach) => run("INSERT INTO post(caption, theme, kind, status, posted_at, reach) VALUES ('x',?,'IMAGE','posted',datetime('now','-9 days'),?)", theme, reach);
  for (let i = 0; i < 12; i++) { add('Child Education', 300 + i * 40); add('Skill Development', 310 + i * 38); }
  assert.deepEqual(whatWorks(), []);
  for (let i = 0; i < 12; i++) add('Women Empowerment', 1500 + i * 200);
  assert.match(whatWorks()[0].text, /^Posts about Women Empowerment reach about \d/);
});

test('a camp is suggested where many donors live, and only those who agreed are invited', async () => {
  const [day] = occasions(21, 60);
  if (!day) return;
  for (let i = 0; i < 60; i++) { const d = id(run("INSERT INTO donor(name, phone, city) VALUES ('A B',?,'Nagpur')", `9198100000${10 + i}`)); run("INSERT INTO donation(donor_id, amount_paise, method, channel, status, received_at) VALUES (?,10000,'upi','bank','received',datetime('now','-40 days'))", d); if (i < 7) run("INSERT INTO consent(donor_id, purpose, proof) VALUES (?,'updates','test')", d); }
  const [card] = campCards();
  assert.match(card.text, /60 of our donors live in Nagpur/);
  assert.match(card.options[0].run({ text: 'Sunday 5 pm, Law College Square' }, 'fund'), /to 7 donors in Nagpur/);
  assert.equal(get("SELECT count(*) AS n FROM message WHERE body LIKE '%Law College Square%'").n, 7);
});

// ---------- Companies ----------
test('robots.txt: the longest rule decides, and our own group comes before the general one', () => {
  const r = 'User-agent: *\nDisallow: /private/\nAllow: /private/csr\nDisallow: /*.pdf$\n\nUser-agent: badbot\nDisallow: /';
  assert.deepEqual(['/csr', '/private/x', '/private/csr', '/a/b.pdf', '/a/b.pdf?x=1'].map((p) => mayRead(r, p)), [true, false, true, false, true]);
  assert.equal(mayRead('User-agent: site-reader\nUser-agent: x\nDisallow: /\n\nUser-agent: *\nDisallow:', '/csr'), false);
  assert.equal(mayRead('', '/csr'), true);
});
test('only public web addresses are read', () => {
  assert.deepEqual(['www.acme.com', 'http://127.0.0.1/', 'https://[::1]/', 'https://acme.com:8080', 'router.local', 'localhost', 'northwind.demo', 'ftp://acme.com'].map((u) => !!publicUrl(u)), [true, false, false, false, false, false, false, false]);
});

let site = {}, asked = [];
companySite.get = async (url) => { asked.push(url); const p = site[url]; return typeof p === 'number' ? { status: p } : p?.to ? { status: 302, to: p.to } : p ? { status: 200, text: p } : { status: 404 }; };
const QUOTE = 'Through our CSR programmes we support education for underprivileged children in Maharashtra and Karnataka.';
test('a company’s own CSR page gives the cause, the place, a sentence and an office address', async () => {
  site = { 'https://www.acme.com/': '<a href="/about/csr">Social responsibility</a><a href="/blog/csr-news">CSR blog</a>', 'https://www.acme.com/about/csr': `<p>Our employees enjoy health insurance and skill training in Gurgaon every year.</p><p>${QUOTE}</p><p>ravi.kumar@acme.com csr@acme.com</p><a href="/csr-policy.pdf">CSR Policy</a>` };
  const c = await readCompany('www.acme.com');
  assert.deepEqual([c.problem, c.causes, c.places, c.quote, c.mail, c.papers], [null, ['Child Education'], ['Maharashtra'], QUOTE, 'csr@acme.com', ['https://www.acme.com/csr-policy.pdf']]);
  assert.equal(reasonOf(c), 'Their CSR page names Child Education and Maharashtra.');
});
test('the cause that their quoted sentence names comes first, because the proposal is about it', async () => {
  site = { 'https://www.acme.com/': '<a href="/csr">CSR</a>', 'https://www.acme.com/csr': '<p>Our CSR programme improves health and nutrition in 40 villages every year.</p><p>Some children in the villages also come to school more often</p>' };
  const c = await readCompany('www.acme.com');
  assert.match(c.quote, /health and nutrition/);
  assert.deepEqual(c.causes, ['Health & Nutrition', 'Child Education']);
});
test('a site that does not want robots is left alone', async () => {
  for (const rules of ['User-agent: *\nDisallow: /', 403]) {
    site = { 'https://www.acme.com/robots.txt': rules, 'https://www.acme.com/': 'x' }; asked = [];
    assert.equal((await readCompany('www.acme.com')).refused, true);
    assert.deepEqual(asked, ['https://www.acme.com/robots.txt']);
  }
  site = { 'https://www.acme.com/': { to: 'https://10.0.0.5/admin' } };
  const c = await readCompany('www.acme.com');
  assert.match(c.problem, /another website/);
  assert.ok(!asked.some((u) => /10\.0/.test(u)));
});
test('staff add a website, and the proposal answers the company’s own words with our centres and events', async () => {
  site = { 'https://www.acme.com/': '<a href="/csr">CSR</a>', 'https://www.acme.com/csr': `<p>${QUOTE}</p> csr@acme.com` };
  const l = id(run("INSERT INTO lead(name, kind, why, points) VALUES ('Acme Limited','csr','Paid ₹1 for education, according to the government’s CSR list.',2)"));
  for (let m = 1; m < 4; m++) run("INSERT INTO expense(centre_id, spent_on, label, cause, amount_paise, status, created_by, row_hash) VALUES (1, date('now', ?), 'Teachers', 'Child Education', 5000000, 'counted', 'x', ?)", `-${m} months`, `h${m}`);
  const said = await answer(`lead:${l}`, 'site', { text: 'www.acme.com' }, fund);
  assert.match(said.say, /names Child Education and Maharashtra/);
  assert.equal(leadNamed('Acme').points, 4);
  const made = await answer(`lead:${l}`, 'make', {}, fund);
  assert.equal(made.mail.to, 'csr@acme.com');
  const f = await proposal(Object.fromEntries(new URL(made.file, 'http://x').searchParams)), text = unzip(f.data ?? f.bytes ?? f.body).get('word/document.xml')();
  assert.match(text, /support education for underprivileged children/);
  assert.match(text, /You name Maharashtra\. We have a centre there: Jagdish Nagar \(100 children\)/);
  assert.match(text, /science room with 40 seats/);
  assert.ok(leadCard(l));
});

// ---------- Razorpay's own list ----------
test('payments Razorpay knows are booked once, whatever the webhook did; a break-off starts again at the same place', async () => {
  const pay = (n) => ({ id: `pay_Test${String(n).padStart(10, '0')}`, status: 'captured', method: 'upi', currency: 'INR', amount: 50000, amount_refunded: 0, contact: '+919811100001', email: 'x@example.org', notes: {}, description: 'Donation', created_at: Date.now() / 1000 - n * 60 });
  const list = Array.from({ length: 130 }, (_, i) => pay(i)), count = () => get("SELECT count(*) AS n FROM donation WHERE gateway_id LIKE 'pay_Test%'").n;
  let cut = true;
  razorpay.api = async (path) => { const skip = Number(new URL(path, 'http://x').searchParams.get('skip')); if (skip && cut) throw new Error('down'); return { items: list.slice(skip, skip + 100) }; };
  await assert.rejects(readPayments());
  assert.equal(setting('razorpayRead') ?? null, null);
  cut = false;
  await readPayments();
  assert.equal(count(), 130);
  assert.equal((await readPayments()).paid.length, 0);
  assert.equal(count(), 130);
  list[0].amount_refunded = 50000; list[0].status = 'refunded';
  assert.equal((await readPayments()).refunded.length, 1);
});
