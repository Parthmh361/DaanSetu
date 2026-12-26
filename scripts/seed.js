// Fills demo.db with made-up people and money around UPAY's real centres, so the platform can be shown and load-tested without real donors.
// Usage: npm run seed [-- 30000]      then: npm run demo-data
import { rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { random } from './random.js';
import { xlsx } from './xlsx.js';

const FILE = 'demo.db', DONORS = Math.min(Math.max(Number(process.argv[2]) || 30000, 200), 200000);
try {
  for (const s of ['', '-wal', '-shm']) rmSync(FILE + s, { force: true }); // only ever this file, never the real database
} catch { console.error('demo.db is in use. Stop the demo server first (Ctrl+C in its window), then run this again.'); process.exit(1); }
rmSync('media/demo', { recursive: true, force: true }); // photos from earlier rehearsals: no record points to them any more
Object.assign(process.env, { DB_PATH: FILE, PAN_KEY: '', PUBLIC_URL: 'http://localhost:3000', WHATSAPP: 'off' });
const { run, get, all, tx, istDay, setting, saveSetting } = await import('../src/db.js');
const { hashPassword } = await import('../src/secure.js');
const { scoreDonors } = await import('../src/growth.js');
const { draftReport, cycleOf, getReport, decideReport, sendNext } = await import('../src/reports.js');
const { importFile } = await import('../src/imports.js');
const { tellUsed, heldBack, trial } = await import('../src/notice.js');
const { useNews } = await import('../src/website.js');
const { niceDate } = await import('../src/text.js');

const rnd = random(20261225), pick = (a) => a[Math.floor(rnd() * a.length)], chance = (p) => rnd() < p;
const weighted = (o) => { let r = rnd() * Object.values(o).reduce((a, b) => a + b, 0); for (const [k, w] of Object.entries(o)) if ((r -= w) < 0) return k; };
const FIRST = 'Aarav Aditi Ajay Akash Amit Ananya Anil Anjali Arjun Asha Bhavna Chetan Deepa Deepak Dinesh Divya Farhan Gauri Geeta Harish Imran Isha Jaya Karan Kavita Kiran Lakshmi Leela Madhuri Mahesh Manish Meena Meera Mohan Naina Neha Nikhil Nisha Pooja Prakash Priya Rahul Rajesh Rakesh Ravi Rekha Ritu Rohan Sachin Sana Sanjay Seema Shalini Sunil Sunita Suresh Swati Tanvi Usha Vidya Vijay Vikram Vinod Zoya'.split(' ');
const LAST = 'Agarwal Ahmed Bansal Bhat Chauhan Chopra Das Desai Deshmukh Dutta Fernandes Ghosh Gupta Iyer Jain Jha Joshi Kapoor Khan Kulkarni Kumar Malhotra Mehta Menon Mishra Nair Pande Patel Patil Pawar Pillai Rao Reddy Saxena Shah Sharma Shetty Shinde Singh Sinha Trivedi Thakur Tiwari Verma Yadav'.split(' ');
const CITIES = ['Nagpur', 'Pune', 'Mumbai', 'Delhi', 'Gurugram', 'Bhopal', 'Bengaluru', 'Hyderabad'];
const [EDUCATION, SKILL, HEALTH, WOMEN, ANY] = setting('causes'), CAUSES = { [EDUCATION]: 52, [HEALTH]: 24, [ANY]: 16, [SKILL]: 5, [WOMEN]: 3 };
const SITE = JSON.parse(readFileSync('data/upay-website.json', 'utf8')), taught = SITE.centres.filter((c) => c.children), centreId = (name) => SITE.centres.findIndex((c) => c.name === name) + 1; // the centres are real, nothing else is
const today = Date.parse(istDay()), DAY = 864e5, day = (ago) => new Date(today - ago * DAY).toISOString().slice(0, 10), at = (ago) => `${day(Math.max(ago, 0))} 06:30:00`, dmy = (d) => d.split('-').reverse().join('/');
const SEASON = [0.8, 0.8, 1.5, 0.9, 0.8, 0.9, 0.9, 1.1, 1, 1.7, 1.5, 1.3]; // March (tax year end), Diwali and December are stronger

const password = randomBytes(6).toString('base64url');
tx(() => {
  for (const c of SITE.centres) run('INSERT INTO centre(name, city, children, source_url, read_on, target_paise) VALUES (?,?,?,?,?,?)', c.name, c.city, c.children, c.url, SITE.read_on, ['Jagdish Nagar', 'Dandekar Pul', 'Wadoda', 'Sohna Road'].includes(c.name) ? 30000000 : null);
  for (const [name, cause, goal, cost, from, to] of [['Back to School', EDUCATION, 600000, 18000, 250, 160], ['Monsoon Meals', HEALTH, 400000, 9000, 180, 100], ['Diwali Joy', ANY, 800000, 30000, 75, 40], ['Winter Health Camp', HEALTH, 300000, 7000, 35, -20]])
    run('INSERT INTO campaign(name, cause, goal_paise, cost_paise, starts_on, ends_on) VALUES (?,?,?,?,?,?)', name, cause, goal * 100, cost * 100, day(from), day(to));
  for (const [login, name, role, phone, centre] of [['fund', 'Farah (Fundraising)', 'fundraising', null, null], ['accounts', 'Arun (Accounts)', 'accounts', null, null], ['sunita', 'Sunita (Jagdish Nagar)', 'coordinator', '910990000001', 'Jagdish Nagar'], ['imran', 'Imran (Dandekar Pul)', 'coordinator', '910990000002', 'Dandekar Pul']])
    run('INSERT INTO staff(login, name, role, phone, centre_id, pass_hash) VALUES (?,?,?,?,?,?)', login, name, role, phone, centre && centreId(centre), hashPassword(password));
  const read = 'read on 26 Dec 2026'; // what UPAY itself says in public, except the second answer, which is about this software
  for (const fact of [['Is UPAY registered?', 'Yes. UPAY publishes its registration, NGO Darpan, 12A, 80G and CSR-1 papers on its website.', `upayngo.org, ${read}`], ['How is my donation used?', 'Every donation has its own page that shows whether it is used, where and for what. The link is on your receipt.', 'How this software works'],
    ['Will I get a tax receipt?', 'Donations from Indian donors qualify for a 50% tax deduction under section 80G. You get an acknowledgement at once. The certificate follows after the financial year ends.', `contribute.upayngo.org/donate, ${read}`], ['Can I visit a centre?', 'Yes. Please tell us your city, and our team will arrange a time.', `upayngo.org/visit-upay-centre, ${read}`]])
    run("INSERT INTO fact(question, answer, source, verified_by) VALUES (?,?,?,'demo')", ...fact);

  for (let n = 1; n <= DONORS; n++) {
    const first = pick(FIRST), last = pick(LAST), kind = weighted({ once: 58, sometimes: 24, yearly: 12, often: 5, big: 1 }), since = Math.floor(rnd() ** 0.8 * 1700) + 1;
    const phone = chance(0.93) ? '910' + String(n).padStart(9, '0') : null, email = !phone || chance(0.45) ? `${first}.${last}.${n}@example.org`.toLowerCase() : null;
    const id = Number(run('INSERT INTO donor(phone, email, name, city, type, created_at) VALUES (?,?,?,?,?,?)', phone, email, `${first} ${last}`, pick(CITIES), kind === 'big' && chance(0.3) ? 'corporate' : 'individual', at(since)).lastInsertRowid);
    const usual = Math.round((kind === 'big' ? 8000 + rnd() * 30000 : 100 * Math.exp(rnd() * 2.6 + 0.6)) / 50) * 50 || 100, cause = weighted(CAUSES), centre = [EDUCATION, HEALTH, ANY].includes(cause) && chance(0.1) ? centreId(pick(taught).name) : null;
    // How likely another donation is, and after how many days. Some who stop come back after a year or two.
    const [again, from, to] = { once: [0.24, 60, 420], sometimes: [0.7, 110, 420], yearly: [0.86, 320, 400], often: [0.97, 25, 45], big: [0.85, 120, 320] }[kind];
    for (let ago = since; ago >= 0;) {
      const channel = weighted({ razorpay: 40, whatsapp: ago < 120 ? 30 : 0, web: 12, offline: 22, bank: 10, platform: 12 });
      const camp = ago <= 75 && ago >= 40 && chance(0.4) ? 3 : cause === EDUCATION && ago <= 250 && ago >= 160 && chance(0.5) ? 1 : cause === HEALTH && ago <= 180 && ago >= 100 && chance(0.5) ? 2 : cause === HEALTH && ago <= 35 && chance(0.5) ? 4 : null;
      const said = channel === 'platform' && chance(0.03) ? 'Joy of Giving' : kind === 'big' && chance(0.03) ? 'Corpus fund' : cause; // some purposes only a person can place
      run("INSERT INTO donation(donor_id, amount_paise, method, channel, cause, centre_id, campaign_id, status, gateway_id, received_at, deposited_by, confirmed_by) VALUES (?,?,?,?,?,?,?,'received',?,?,?,'seed')",
        id, Math.max(50, Math.round((usual * (0.7 + rnd() * 0.7)) / 50) * 50) * 100, channel === 'offline' ? 'cash' : channel === 'bank' ? 'bank' : pick(['upi', 'upi', 'upi', 'card', 'netbanking']), channel, said, centre, camp,
        `demo_${id}_${ago}`, at(ago), channel === 'offline' ? pick(['Rakesh Kumar', 'Anita Rao', 'Imran Shaikh']) : null);
      let wait = chance(again) ? from + rnd() * (to - from) : chance(0.12) ? 400 + rnd() * 500 : Infinity;
      if (kind !== 'often' && wait < Infinity) wait += (1.3 - SEASON[new Date(today - (ago - wait) * DAY).getUTCMonth()]) * 25; // pulled towards the strong months
      ago -= Math.max(5, Math.round(wait));
    }
    if (chance(0.6)) {
      run("INSERT INTO consent(donor_id, purpose, given_at, proof) VALUES (?, 'updates', ?, 'demo data')", id, at(since));
      if (chance(0.7)) run("INSERT INTO consent(donor_id, purpose, given_at, proof) VALUES (?, 'appeals', ?, 'demo data')", id, at(since));
    } else if (chance(0.05)) run('UPDATE donor SET opted_out_at = ? WHERE id = ?', at(20), id);
    if (kind === 'often' && chance(0.35)) run("INSERT INTO subscription(donor_id, amount_paise, status, next_charge) VALUES (?,?,'active',?)", id, usual * 100, day(-12));
  }
  run("UPDATE donor SET name = 'Demo Company ' || id || ' Ltd' WHERE type = 'corporate'"); // a company's statement needs a company's name
  // One donor in five is left out of "it has been used" by chance, decided by the donor number. A donation made live on stage must not be one of them,
  // so the numbers that come next are ones that are told.
  let next = DONORS + 2;
  while (Array.from({ length: 8 }, (_, k) => next + k).some(heldBack)) next++;
  run("INSERT INTO donor(id, phone, email, name, city, type, created_at) VALUES (?, '910999999999', 'csr@example.org', 'Example Company Ltd', 'Pune', 'corporate', ?)", next - 1, at(300));
  for (const [ago, rupees, cause] of [[245, 250000, EDUCATION], [70, 150000, HEALTH]]) run("INSERT INTO donation(donor_id, amount_paise, method, channel, cause, status, gateway_id, received_at, confirmed_by) VALUES (?,?,'bank','bank',?,'received',?,?,'seed')", next - 1, rupees * 100, cause, `demo_company_${ago}`, at(ago));
  run("INSERT INTO consent(donor_id, purpose, given_at, proof) VALUES (?, 'updates', ?, 'demo data')", next - 1, at(300));

  // Two centres also send field updates. All others are reported from the expense sheets and the website alone.
  const DID = [['maths class', EDUCATION, ['The children practised tables and simple fractions.', 'The children solved word problems in small groups.']], ['English class', EDUCATION, ['The children read a short story aloud and learned new words.']], ['maths test', EDUCATION, ['The children took a written maths test, and the teacher went through the answers with them.']],
    ['health check-up', HEALTH, ['A visiting doctor checked eyes and teeth.']], ['science class', EDUCATION, ['The children made a small model of the water cycle.']], ['event', EDUCATION, ['The children sang and showed their drawings to their parents.']]];
  for (const [name, staff, usual] of [['Jagdish Nagar', 3, 88], ['Dandekar Pul', 4, 24]]) for (let ago = 170; ago > 1; ago -= 6 + Math.floor(rnd() * 12)) {
    const [type, cause, notes] = pick(DID), count = usual + Math.floor(rnd() * 7);
    run("INSERT INTO activity(centre_id, date, type, child_count, cause, summary, raw_text, status, staff_id, confirmed_at) VALUES (?,?,?,?,?,?,?,'confirmed',?,?)", centreId(name), day(ago), type, count, cause, chance(0.7) ? pick(notes) : null, `aaj ${count} bachche aaye, ${type}`, staff, at(ago));
  }
  run("INSERT INTO activity(centre_id, date, type, child_count, cause, raw_text, status, staff_id, confirmed_at, concern) VALUES (?,?,'sports session',31,?,'aaj sirf 31 bachche aaye, ek bachche ko chot lagi, khel hua','confirmed',3,?,'The update mentions \"chot\". Only 31 children came; 90 is usual')", centreId('Jagdish Nagar'), day(1), EDUCATION, at(1));
  run("INSERT INTO task(kind, note) VALUES ('Centre concern', ?)", `Jagdish Nagar, ${niceDate(day(1))}: The update mentions "chot". Only 31 children came; 90 is usual. It stays out of donor reports until someone clears it.`);
  // UPAY's own two latest blog posts with facts. One is already used in a report, the other waits for a decision.
  for (const p of SITE.posts) run('INSERT INTO web_item(url, title, published_on, sentences) VALUES (?,?,?,?)', p.url, p.title, p.date, JSON.stringify(p.sentences));
  saveSetting('websiteRead', { at: new Date().toISOString(), posts: SITE.posts.length, centres: SITE.centres.length, added: SITE.centres.length, changed: 0, problems: [] });
});
const interns = get("SELECT id, sentences FROM web_item WHERE sentences LIKE '%1,191%'");
if (interns) useNews(interns.id, { use: [JSON.parse(interns.sentences).findIndex((s) => /^Between .*5,269 students applied/.test(s.text))] }, 'fund');

// ---------- What the centres spent: one sheet a month, read the same way as a real one ----------
const months = [], following = (m) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 1)).toISOString().slice(0, 7), now = istDay().slice(0, 7), april = Number(now.slice(0, 4)) - (now.slice(5) < '04' ? 1 : 0);
saveSetting('ledgerStart', `${now.slice(5) >= '04' && now.slice(5) < '08' ? april - 1 : april}-04-01`); // early in a financial year the list starts a year earlier, so there is something to show
for (let m = setting('ledgerStart').slice(0, 7); m < now; m = following(m)) months.push(m);
const OPS = 'BH01 Center Operations', KIDS = 'BH03 Child Development Activity', PADS = 'Sanitary pads for girls';
const ITEMS = { // budget head, what the centre wrote, share of the money for this cause
  [EDUCATION]: [[OPS, 'Teacher honorarium', 0.46], [OPS, 'Room rent', 0.2], [KIDS, 'Notebooks, pencils and chalk', 0.14], [OPS, 'Electricity, water and cleaning', 0.08], [KIDS, 'School bags and sweaters', 0.06], [KIDS, 'Sports day', 0.06]],
  [HEALTH]: [[OPS, 'Biscuits, milk and fruit', 0.8], [KIDS, 'Health check-up camp', 0.2]], [SKILL]: [['BH12 Skill Development', 'Sewing teacher and cloth', 0.7], ['BH12 Skill Development', 'Computer course', 0.3]],
  office: [['BH10 Administrative', 'Office rent, phone and internet', 0.35], ['BH09 Training & Research', 'Teacher training', 0.25], ['BH08 Publicity & Promotion', 'Printing of posters', 0.15], ['BH07 Legal & Statutory', 'Audit fee', 0.15], ['BH06 Fundraiser Events', 'Hall for the donor meeting', 0.1]],
};
const PLACES = { [EDUCATION]: taught, [HEALTH]: taught, [SKILL]: SITE.centres.filter((c) => /SDC$/.test(c.name) || !c.children), [WOMEN]: taught.filter((c) => c.children > 55), office: [{ name: 'Central Office', children: 1 }] };
const income = (cause, from, before) => get("SELECT coalesce(sum(amount_paise), 0) / 100 AS n FROM donation WHERE cause = ? AND received_at >= ? AND received_at < ?", cause, `${from} 00:00:00`, `${before} 00:00:00`).n;
// budget: rupees per cause. Shared out over the centres by their number of children.
function lines(month, budget, places = PLACES) {
  const out = [], put = (c, head, item, rupees) => { const amount = Math.round(rupees / 10) * 10; if (amount >= 50) out.push([c.name, head, item, `${c.name.replace(/[^A-Z]/g, '').slice(0, 2) || 'XX'}/${month.slice(5)}/${String(out.length + 1).padStart(3, '0')}`, amount]); };
  for (const [cause, rupees] of Object.entries(budget)) {
    const where = places[cause], heads = where.reduce((n, c) => n + (c.children ?? 40), 0);
    for (const c of where) for (const [head, item, share] of ITEMS[cause] ?? [[KIDS, PADS, 1]]) put(c, head, item, ((rupees * (c.children ?? 40)) / heads) * share * (0.85 + rnd() * 0.3));
  }
  return out;
}
const TITLE = 'UPAY, monthly expenditure of the centres (made-up data)', total = (rows) => rows.reduce((n, r) => n + r.at(-1), 0);
run("UPDATE donation SET status = 'pending'"); // donations come back month by month, so nobody is picked for a message with knowledge of what happened later
for (const m of months) {
  const on = `${[`${following(m)}-05`, day(1)].sort()[0]} 12:30:00`; // each month was approved on the 5th of the next one
  run("UPDATE donation SET status = 'received' WHERE received_at <= ?", on);
  const share = m === months[0] ? 0.45 : 0.9, last = new Date(Date.parse(`${following(m)}-01`) - DAY).getUTCDate(), rows = lines(m, Object.fromEntries([EDUCATION, HEALTH, SKILL, WOMEN].map((c) => [c, share * income(c, `${m}-01`, `${following(m)}-01`)]).concat([['office', 0.8 * income(ANY, `${m}-01`, `${following(m)}-01`)]])));
  const dated = rows.map(([c, ...r]) => [c, `${String(/rent/i.test(r[1]) ? 5 : /honorarium/i.test(r[1]) ? last : 8 + Math.floor(rnd() * (last - 8))).padStart(2, '0')}/${m.slice(5)}/${m.slice(0, 4)}`, ...r]);
  importFile(xlsx({ Expenses: [[TITLE], [], ['Centre', 'Date', 'Budget Head', 'Particulars', 'Voucher No', 'Amount (Rs)'], ...dated, ['Total', '', '', '', '', total(rows)]] }), { file: `expenses-${m}.xlsx` }, 'accounts');
  const { id } = tellUsed(m, {}, 'fund', on); // nothing is built in to make the message work: whether these donors gave again was drawn before
  run('UPDATE report SET created_at = ? WHERE id = ?', on, id);
  run("UPDATE message SET created_at = ?, sent_at = CASE status WHEN 'queued' THEN datetime(?, '+20 minutes') END, status = CASE status WHEN 'queued' THEN 'simulated' ELSE status END WHERE report_id = ?", on, on, id);
}
run("UPDATE donation SET status = 'received'");

// ---------- Files to import during a demo ----------
const known = (n) => get('SELECT id, name, phone, email FROM donor WHERE phone IS NOT NULL AND name IS NOT NULL ORDER BY id LIMIT 1 OFFSET ?', n), [a, b, c, d] = [3, 11, 19, 27].map(known), ago = (n) => dmy(day(n)); // the messy cases use people who are already donors
mkdirSync('samples', { recursive: true });
writeFileSync('samples/1-offline-form.csv', `Timestamp,Donor name,Phone,Email,Amount,Mode,Cause,Centre,Collected by,Deposited by,Reference
${ago(4)} 10:12:00,${a.name},${a.phone},,500,Cash,${HEALTH},Jagdish Nagar,Rakesh Kumar,Rakesh Kumar,
${ago(4)} 10:20:00,${b.name},${b.phone},,1200,Cash,${EDUCATION},Jagdish Nagar,Rakesh Kumar,Rakesh Kumar,
${ago(3)} 16:05:00,Zeenat Wadia,910000090011,,300,Cash,${EDUCATION},Dandekar Pul,Anita Rao,Anita Rao,
${ago(3)} 16:30:00,Harsh ${a.name.split(' ')[1]},${a.phone},,250,Cash,${EDUCATION},Dandekar Pul,Anita Rao,Anita Rao,
${ago(2)} 09:45:00,Anonymous,,,150,Cash,,Jagdish Nagar,Rakesh Kumar,Rakesh Kumar,
`);
writeFileSync('samples/2-bank-statement.csv', `Account statement (made-up data),,,,
Date,Narration,Ref No,Debit,Credit
${ago(2)},CASH DEP RAKESH KUMAR NAGPUR BRANCH,,,1700.00
${ago(2)},CDM CASH ANITA RAO,,,300.00
${ago(2)},NEFT RAZORPAY SOFTWARE PVT LTD,HDFCN52026122500,,18450.00
${ago(1)},UPI/${c.name.toUpperCase()}/OKAXIS,612300045678,,750.00
${ago(1)},BY TRANSFER 0099,,,1111.00
${ago(1)},ELECTRICITY BILL,,2300.00,
`);
writeFileSync('samples/3-razorpay-payments.csv', `Payment ID,Amount,Currency,Status,Payment Method,Customer Email,Customer Contact,Created At,Amount Refunded,Description,International
pay_DemoAAAAAAAA01,501.00,INR,captured,upi,${c.email ?? ''},+${c.phone},${ago(5)} 11:00:00,0.00,Donation,false
pay_DemoAAAAAAAA02,1100.00,INR,captured,card,new.person@example.org,+910000090022,${ago(5)} 12:00:00,0.00,Donation,false
pay_DemoAAAAAAAA03,900.00,INR,failed,upi,,+${d.phone},${ago(4)} 12:00:00,0.00,Donation,false
pay_DemoAAAAAAAA04,2500.00,INR,captured,card,ben@example.org,+14155550100,${ago(3)} 12:00:00,0.00,Donation,true
pay_DemoAAAAAAAA05,2000.00,INR,refunded,upi,${d.email ?? ''},+${d.phone},${ago(3)} 13:00:00,2000.00,Donation,false
`);
// This month's sheet carries no date on purpose: the app asks for the month and counts the lines from today, so a donation made a minute earlier can be used.
// Its lines for sanitary pads are ₹5,000 more than all donations now waiting for them: a donation for Women Empowerment made on stage, up to that amount, turns to "used".
const waiting = (cause, centre) => get(`SELECT coalesce(sum(g.amount_paise - g.refunded_paise - coalesce((SELECT sum(paise) FROM used WHERE donation_id = g.id), 0)), 0) / 100 AS n FROM donation g WHERE g.status = 'received' AND g.cause = ? AND g.centre_id IS ? AND g.received_at >= ?`, cause, centre, setting('ledgerStart')).n;
const big = [...taught].sort((x, y) => y.children - x.children).slice(0, 14), stage = 'Jagdish Nagar', girls = [...big.slice(0, 6).filter((c) => c.name !== stage), taught.find((c) => c.name === stage)], open = waiting(WOMEN, null), kept = 6000; // the last line, at this centre, pays for the newest donations
const pads = girls.map((g, i) => [g.name, KIDS, PADS, `${g.name.slice(0, 2).toUpperCase()}/${now.slice(5)}/9${i}`, Math.ceil((waiting(WOMEN, centreId(g.name)) + (i === girls.length - 1 ? kept + 5000 : Math.max(open - kept, 0) / (girls.length - 1))) / 200) * 200]);
const sheet = [...lines(now, Object.fromEntries([[EDUCATION, 0.6], [HEALTH, 0.6]].map(([c, k]) => [c, k * income(c, `${now}-01`, following(now) + '-01')])), { [EDUCATION]: big, [HEALTH]: big }), ['Jagdishnagar', KIDS, 'Drawing sheets', `JN/${now.slice(5)}/88`, 640], ...pads];
writeFileSync('samples/4-expense-sheet.xlsx', xlsx({ Expenses: [[TITLE], [], ['Centre', 'Budget Head', 'Particulars', 'Voucher No', 'Amount (Rs)'], ...sheet, ['Total', '', '', '', total(sheet)]] }, { bold: [1, 3, sheet.length + 4], widths: [24, 32, 34, 14, 14] }));

scoreDonors();
// Last quarter's report for one centre was approved and "sent": made-up numbers are never dialled, they are only marked as simulated.
const last = cycleOf(day(92)), r = await draftReport(centreId('Jagdish Nagar'), last, 'fund');
decideReport(r, { approve: true, namesChecked: true }, 'fund');
run("UPDATE message SET status = 'simulated', sent_at = datetime('now', '-60 days'), created_at = datetime('now', '-60 days') WHERE report_id = ? AND id NOT IN (SELECT id FROM message WHERE report_id = ? LIMIT 1)", r, r);
while (await sendNext()); // one real pass through the sending path
await draftReport(centreId('Dandekar Pul'), cycleOf(), 'fund'); // waits for approval; the others are left open for the live demo
scoreDonors();
const n = (t) => get(`SELECT count(*) AS n FROM ${t}`).n, t = trial();
console.log(`${FILE}: ${n('donor')} donors, ${n('received_donation')} donations, ${n('expense')} expense lines, ${n('used')} matches of donation and expense, ${getReport(r).messages.simulated} simulated report messages.
Comparison so far: ${t.told.n} donors told, ${t.held.n} not told, result "${t.verdict}".
Demo logins: fund, accounts, sunita, imran. Password: ${password}
The admin login uses ADMIN_PASSWORD from .env. Start it with: npm run demo-data`);
