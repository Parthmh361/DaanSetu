// New funds: which companies end up on the list, why, and what one answer does.
import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:', UPI_VPA: 'ngo@bank', ORG_NAME: 'UPAY' });
const { all, get, run, istDay } = await import('../src/db.js');
const { transport, wa } = await import('../src/whatsapp.js');
const { web } = await import('../src/website.js');
const { findLeads, readFundNews, allLeads } = await import('../src/leads.js');
const { cards, answer, forgetCards } = await import('../src/cards.js');
const { companySite } = await import('../src/csr.js');
companySite.get = async () => ({ status: 404 });
const { drop } = await import('../src/box.js');
const { xlsx } = await import('../scripts/xlsx.js');

const sent = [];
transport.send = async (_to, m) => { sent.push(m.text ?? JSON.stringify(m)); return { id: `m${sent.length}` }; };
wa.status = 'connected';
const fund = { id: 1, login: 'fund', name: 'Fund', role: 'fundraising', centre_id: null };
run("INSERT INTO staff(id, login, name, role, pass_hash) VALUES (1,'fund','Fund','fundraising','x')");
run("INSERT INTO centre(name, city, children) VALUES ('Jagdish Nagar','Nagpur',100), ('Sohna Road','Gurgaon',80)");
let n = 0;
const donor = (name, email, rupees, agreed = false) => {
  const id = Number(run('INSERT INTO donor(name, phone, email) VALUES (?,?,?)', name, `9198200000${10 + ++n}`, email).lastInsertRowid);
  run("INSERT INTO donation(donor_id, amount_paise, method, channel, status, received_at) VALUES (?,?,'upi','bank','received',datetime('now','-40 days'))", id, rupees * 100);
  if (agreed) for (const p of ['updates', 'appeals']) run("INSERT INTO consent(donor_id, purpose, proof) VALUES (?,?,'test')", id, p);
  return id;
};
const why = (name) => get('SELECT why FROM lead WHERE name = ?', name)?.why.split('\n'), mine = () => { forgetCards(); return cards(fund).filter((c) => c.id.startsWith('lead:')); };

test('two donors with the same work address make a lead; private mailboxes, colleges and our own address do not', async () => {
  web.read = async () => [];
  web.page = async () => '';
  donor('Asha Rao', 'asha@persistent.com', 3000, true); donor('Ravi Shah', 'ravi@persistent.com', 500); donor('Only One', 'one@tcs.com', 9000);
  for (const at of ['gmail.com', 'yahoo.co.in', 'iitb.ac.in', 'upayngo.org', 'rediffmail.com']) { donor('A B', `a@${at}`, 100); donor('C D', `c@${at}`, 100); }
  await findLeads();
  await findLeads();
  const names = all("SELECT name FROM lead WHERE kind = 'donors'").map((l) => l.name);
  assert.deepEqual(names, [], 'the past partner Persistent Systems is the same company');
  assert.deepEqual(why('Persistent Systems'), ['Supported UPAY in 2020-21, according to its annual report.', '2 donors use an address of persistent.com. They gave ₹3,500 so far.']);
  assert.equal(get('SELECT count(*) AS n FROM lead').n, 15);
});

test('CSR news: only headlines about giving for our kind of work, and staff name the company', async () => {
  web.read = async () => ['CSR News: M3M Foundation Empowers India&#8217;s Youth Through Skills', 'Top CSR initiatives in Nagpur', 'UPSC to Release Provisional Answer Key for Civil Services Prelims', 'How CSR-Led Financial Literacy Programmes Can Prepare Investors', 'CSR: MOIL opens school']
    .map((title, i) => ({ link: `https://news.example/${i}`, date: istDay(Date.now() - i * 864e5), title, content: '' }));
  await readFundNews();
  await readFundNews();
  const found = all("SELECT id, name FROM lead WHERE name LIKE '“%' ORDER BY id");
  assert.deepEqual(found.map((l) => l.name), ['“CSR News: M3M Foundation Empowers India’s Youth Through Skills”', '“Top CSR initiatives in Nagpur”', '“CSR: MOIL opens school”']);
  assert.match((await answer(`lead:${found[0].id}`, 'name', { text: 'M3M Foundation' }, fund)).say, /M3M Foundation is on the list/);
  assert.match(why('M3M Foundation')[0], /^The CSR Journal wrote on .*M3M Foundation/);
  await answer(`lead:${found[2].id}`, 'name', { text: 'MOIL Limited' }, fund);
  assert.equal(why('MOIL').length, 2, 'one company, two reasons');
});

test('the government’s CSR list: companies that paid for our kind of work near our centres, the largest first', async () => {
  const file = xlsx({ List: [['CSR spent by companies'], ['S.No', 'Company Name', 'Financial Year', 'Development Sector', 'State', 'District', 'Amount Spent (INR Cr.)'], [1, 'Alpha Steel Limited', '2023-24', 'Education', 'Maharashtra', 'Nagpur', 1.5], [2, 'ALPHA STEEL LTD', '2023-24', 'Health Care', 'Maharashtra', 'Nagpur', 0.5], [3, 'Beta Ltd', '2023-24', 'Education', 'Haryana', 'Gurugram', 0.2], [4, 'Far Away Ltd', '2023-24', 'Education', 'Kerala', 'Kochi', 9], [5, 'Trees Ltd', '2023-24', 'Environment', 'Maharashtra', 'Nagpur', 9]] });
  assert.match((await drop(file, { file: 'csr.xlsx' }, fund)).say, /^5 lines of the CSR list read\. The 2 companies/);
  assert.equal(why('Alpha Steel Limited')[0], 'Paid ₹2,00,00,000 for education in Nagpur in 2023-24, according to the government’s CSR list.');
  assert.ok(why('Beta Ltd'));
  assert.equal(why('Far Away Ltd'), undefined);
  await assert.rejects(drop(file, { file: 'csr.xlsx' }, { ...fund, role: 'coordinator' }));
});

test('one company at a time, the best first; an answer sets the next date, and staff are asked again on that day', async () => {
  run("DELETE FROM audit_log WHERE action = 'lead.answer'");
  const [card, ...rest] = mine();
  assert.deepEqual([rest.length, card.text], [0, 'Persistent Systems could support UPAY. Shall we ask them?']);
  const ask = card.options.find((o) => o.id === 'friend');
  assert.equal(ask.label, 'Ask Asha Rao to introduce us');
  assert.match((await answer(card.id, 'friend', { text: ask.value }, fund)).say, /^Sent to Asha Rao/);
  assert.match(sent.at(-1), /tell Persistent Systems about our centres/);
  assert.notEqual(mine()[0].id, card.id);
  await answer(mine()[0].id, 'no', {}, fund);
  assert.deepEqual(mine(), [], 'at most two new companies a day');

  run("UPDATE lead SET next_on = ? WHERE status = 'contacted'", istDay());
  assert.equal(mine()[0].text, 'Did Persistent Systems answer?');
  await answer(card.id, 'talk', { text: 'Send the proposal in January' }, fund);
  assert.deepEqual(mine(), []);
  run("UPDATE lead SET next_on = ? WHERE status = 'contacted'", istDay());
  assert.match(mine()[0].more, /Last note, .*: Send the proposal in January/);
  await answer(card.id, 'won', { text: '₹2 lakh in April' }, fund);
  const done = allLeads().find((l) => l.name === 'Persistent Systems');
  assert.deepEqual([done.status, done.card, done.notes.length], ['won', null, 3]);
  await assert.rejects(answer(card.id, 'no', {}, fund), /answered this already/);
});

test('a company that is not due today can be answered from the list, but not by accounts', async () => {
  const { id } = allLeads().find((l) => l.status === 'new' && !l.name.startsWith('“'));
  await assert.rejects(answer(`lead:${id}`, 'month', {}, { ...fund, role: 'accounts' }), /answered this already/);
  await answer(`lead:${id}`, 'month', {}, fund);
  assert.equal(get('SELECT next_on FROM lead WHERE id = ?', id).next_on, istDay(Date.now() + 30 * 864e5));
});

test('a company that gave before is invited for its own cause near a day that fits, one a day, and only a person sends it', async () => {
  const { dayFor } = await import('../src/offers.js'), E = 'Child Education', again = () => { forgetCards(); return cards(fund).filter((c) => c.id.startsWith('company:')); };
  const firm = (name, rupees, agreed) => { const id = donor(name, null, rupees, agreed); run("UPDATE donor SET type = 'corporate' WHERE id = ?", id); run('UPDATE donation SET cause = ?, received_at = datetime(\'now\', \'-200 days\') WHERE donor_id = ?', E, id); return id; };
  firm('Silent Mills', 90000, false); const big = firm('Kaveri Motors', 60000, true); firm('Small Press', 2000, true);
  const day = dayFor(E, 7, 60, true);
  if (!day) return assert.deepEqual(again(), [], 'no fitting day, no question');
  const [card, ...rest] = again();
  assert.equal(rest.length, 0);
  assert.match(card.text, /^Kaveri Motors gave ₹60,000 for Child Education\. .* is on .*\. Invite them to sponsor a library \(₹15,000 a month\)\?$/);
  const mine = () => all("SELECT category, status, body FROM message WHERE donor_id = ? AND direction = 'out'", big);
  const { autoCards } = await import('../src/cards.js');
  assert.ok(!autoCards().some((c) => c.id === card.id), 'the autopilot never answers it');
  assert.deepEqual(mine(), []);
  const words = card.options.find((o) => o.id === 'send').value;
  await answer(card.id, 'send', { text: words }, fund);
  assert.deepEqual(mine().map((m) => m.category), ['appeal']);
  assert.match(mine()[0].body, /^Namaste, thank you for the support of Kaveri Motors for Child Education\.[^]*STOP/);
  assert.deepEqual(again(), [], 'one a day');
  run("DELETE FROM audit_log WHERE action = 'company.answer'");
  assert.match(again()[0].text, /^Small Press .* give books for a library\?$/, 'the next one, in proportion to what it gives');
});
