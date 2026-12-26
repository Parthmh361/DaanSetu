// Calls for proposals: which are found, how staff are asked before the last day, and that a call comes back the next year.
import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:', UPI_VPA: 'ngo@bank', ORG_NAME: 'UPAY' });
const { all, get, run, istDay } = await import('../src/db.js');
const { web } = await import('../src/website.js');
const { readGrants, knownCalls, addGrant } = await import('../src/grants.js');
const { allLeads } = await import('../src/leads.js');
const { cards, answer, forgetCards } = await import('../src/cards.js');

const fund = { id: 1, login: 'fund', name: 'Fund', role: 'fundraising', centre_id: null }, day = (n) => istDay(Date.now() + n * 864e5), MONTH = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const typed = (d) => `${d.slice(8)} ${MONTH[d.slice(5, 7) - 1]}. ${d.slice(0, 4)}`;
const mine = () => { forgetCards(); return cards(fund).filter((c) => c.id.startsWith('grant:')); }, row = (name) => get('SELECT * FROM grant_call WHERE name LIKE ?', `%${name}%`);
const ITEMS = [['Applications Invited for Small Action Fund 2027 for Civil Society Organizations', 'Embassy of Somewhere', 37, 'Education', 'Registered civil society organisations in India can apply with one project each.'],
  ['Applications Invited Ocean Grants for NGOs', 'Sea Trust', 30, 'Education', 'Registered NGOs only, please.'], ['Grants for Child Health', 'Health Fund', 1, 'Healthcare', 'NGOs with three years of experience can apply.'],
  ['Support for Learning 2026', 'Old Fund', -5, 'Education', 'NGOs can apply here if they like.'], ['Capacity Programme 2027', 'Some Institute', 40, 'Others', 'Companies of every size may take part in it.']];
let asked = [];
const site = (tribal = '') => async (url) => {
  asked.push(url);
  if (url.includes('tribal')) return tribal;
  if (url.includes('listing')) return ITEMS.map(([name, giver, n], i) => `<div><a target="_blank" href="full_grant_${i}^x" class="card-title">${name}</a></p> <p class="p_balck" >${giver}</p><p><strong>Deadline:</strong>    ${typed(day(n))}</p></div>`).join('');
  const [name, giver, n, tag, who] = ITEMS[Number(url.match(/full_grant_(\d)/)[1])];
  return `<div>More grants for NGOs with eligibility rules</div><h1>${name}</h1><p>Organization: ${giver}</p><p>Apply By: ${typed(day(n))}</p><p>${who}</p><h3>How To Apply :</h3><p>Tags ${tag}</p>`;
};

test('only open calls for our kind of work and for NGOs are kept, with who can apply; pages are not read twice', async () => {
  web.page = site();
  await readGrants();
  assert.deepEqual(all("SELECT name, status FROM grant_call ORDER BY id").map((g) => [g.name, g.status]), [['Small Action Fund 2027 for Civil Society Organizations', 'open'], ['Grants for Child Health', 'waiting'], ['Capacity Programme 2027', 'unfit']]);
  assert.equal(row('Small Action').who, 'Registered civil society organisations in India can apply with one project each.');
  addGrant({ name: 'The same thing under another name', giver: 'Ministry of Somewhere', url: 'https://b.example/', deadline: row('Small Action').deadline, who: row('Small Action').who });
  asked = [];
  await readGrants();
  assert.equal(asked.length, 2, 'the list and the portal, no page again');
  assert.equal(all('SELECT id FROM grant_call').length, 3);
});

test('staff are asked before the last day, then whether it is sent; after that the giver is followed up and the call rests until next year', async () => {
  const [card] = mine(), { deadline } = row('Small Action');
  assert.match(card.text, /^“Small Action Fund 2027 .*” closes in 37 days, on .*\. Shall I prepare the proposal\?$/);
  assert.match(card.more, /From Embassy of Somewhere\. Registered civil .*FCRA/);
  assert.match((await answer(card.id, 'make', {}, fund)).say, /whether it is sent/);
  assert.deepEqual(mine(), []);
  run('UPDATE grant_call SET next_on = ? WHERE id = ?', day(0), row('Small Action').id);
  assert.match(mine()[0].text, /^Did we apply for/);
  await answer(card.id, 'sent', {}, fund);
  const g = row('Small Action'), lead = allLeads().find((l) => l.name === 'Embassy of Somewhere');
  assert.deepEqual([g.status, g.next_on], ['waiting', istDay(Date.parse(deadline) + 320 * 864e5)]);
  assert.deepEqual([lead.status, lead.next_on], ['contacted', day(30)]);
});

test('no answer comes later than three days before the end, and a closed call is asked about again before the next one', async () => {
  addGrant({ name: 'School Fund', giver: 'A Trust', url: 'https://a.example/', deadline: day(6) });
  const { id } = row('School Fund');
  await answer(`grant:${id}`, 'week', {}, fund);
  assert.equal(row('School Fund').next_on, day(3));
  run('UPDATE grant_call SET deadline = ? WHERE id = ?', day(-1), id);
  assert.deepEqual(mine(), []);
  assert.deepEqual([row('School Fund').status, row('School Fund').next_on], ['waiting', day(319)]);
  run('UPDATE grant_call SET deadline = ?, next_on = ? WHERE id = ?', day(-330), day(0), id);
  assert.match(mine()[0].text, /^School Fund: the last call closed on .*Is a new one open\?$/);
  await assert.rejects(answer(`grant:${id}`, 'open', { text: day(-3) }, fund), /last day to apply/);
  await answer(`grant:${id}`, 'open', { text: day(50) }, fund);
  assert.match(mine()[0].text, /^“School Fund” closes in 50 days/);
});

test('next year’s call opens the same entry, and a call that is not for us stays away', async () => {
  run("UPDATE grant_call SET status = 'waiting', deadline = ?, next_on = ? WHERE name = 'School Fund'", day(-300), day(60));
  addGrant({ name: 'School Fund 2028', giver: 'A Trust', url: 'https://a.example/2028', deadline: day(80) });
  assert.deepEqual([all("SELECT id FROM grant_call WHERE name LIKE 'School Fund%'").length, row('School Fund').status, row('School Fund').deadline], [1, 'open', day(80)]);
  await answer(`grant:${row('School Fund').id}`, 'no', {}, fund);
  addGrant({ name: 'School Fund 2029', giver: 'A Trust', url: 'https://a.example/2029', deadline: day(400) });
  assert.equal(row('School Fund').status, 'no');
});

test('the ministry’s portal: a notice for new projects is taken, one for running projects is not; the yearly calls we know come once', async () => {
  knownCalls(); knownCalls();
  assert.equal(all("SELECT id FROM grant_call WHERE url LIKE '%tribal%' OR url LIKE '%sbifoundation%'").length, 2);
  web.page = site(`<a href="#">Portal is open for inviting proposals of Ongoing Projects from ${day(1)} to ${typed(day(20))}</a>`);
  await readGrants();
  assert.notEqual(row('Tribal').status, 'open');
  web.page = site(`<a href="#">Portal is open for inviting proposals of new projects from 1st April to ${typed(day(20))}</a>`);
  await readGrants();
  assert.deepEqual([row('Tribal').status, row('Tribal').deadline], ['open', day(20)]);
  web.page = async () => { throw new Error('answered 503'); };
  await readGrants(); // a site that is down stops nothing
});

test('accounts cannot answer a call', async () => {
  await assert.rejects(answer(`grant:${row('Tribal').id}`, 'no', {}, { ...fund, role: 'accounts' }), /answered this already/);
});
