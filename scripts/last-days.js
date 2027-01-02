// The last days as a donation team lives them: payments without a name, cash already banked, a complaint, a photo nobody has looked at.
// Everybody here is made up, and everything goes through the app's own doors. Loaded by seed.js after it has chosen demo.db.
import { readFileSync } from 'node:fs';
import { all, get, run, istDay, saveSetting } from '../src/db.js';
import { findLeads } from '../src/leads.js';
import { addGrant } from '../src/grants.js';
import { promise, runDues } from '../src/dues.js';
import { recordCredit, recordPayment, recordCash, resolveImport } from '../src/imports.js';
import { incoming } from '../src/whatsapp.js';
import '../src/groups.js';
import { thankAll, VIA } from '../src/chat.js';
import { newActivity, setFields, confirmActivity, savePhoto, setPhotoConsent } from '../src/activities.js';
import { preparePosts } from '../src/posts.js';
import { keepCsr, reasonOf } from '../src/csr.js';
import { prepareAppeals, PURPOSE } from '../src/reports.js';

const day = (ago) => istDay(Date.now() - ago * 864e5), stamp = (ago) => `${day(ago)} 06:30:00`;
const giver = (n) => get("SELECT d.id, d.name, d.phone FROM donor d WHERE d.phone IS NOT NULL AND d.type = 'individual' AND d.opted_out_at IS NULL AND d.id > 40 AND (SELECT count(*) FROM donation WHERE donor_id = d.id) > 3 ORDER BY d.id LIMIT 1 OFFSET ?", n);
let ref = 636100000000, said = 0;
const upi = (name, vpa) => `UPI/${name.toUpperCase()}/${vpa}/UPI`, vpaOf = (d) => `${d.name.toLowerCase().replace(/\s+/g, '.')}${d.id % 90 + 10}@okhdfcbank`;
function credit(narration, rupees, ago, known = true) {
  const out = recordCredit({ amount_paise: rupees * 100, narration, utr: known ? String(++ref) : null, txn_date: day(ago) }, 'sms-alert');
  return { ...out, rawId: get('SELECT max(id) AS id FROM raw_import').id };
}
const chat = async (d, ...texts) => { for (const text of texts) await incoming.message({ id: `demo-${++said}`, phone: d.phone, waUserId: null, jid: null, name: d.name, text, choice: null, voice: false, photo: null }); };

export async function lastDays() {
  // Accounts answered these once, a month ago. Since then the app knows whose UPI IDs they are.
  const regular = Array.from({ length: 9 }, (_, i) => giver(i));
  for (const [i, d] of regular.entries()) {
    const { rawId, status } = credit(upi(d.name, vpaOf(d)), [501, 1100, 251, 2100, 751][i % 5], 31 + i);
    if (status !== 'matched') resolveImport(rawId, { action: 'donor', donorId: d.id }, 'accounts');
    run('UPDATE raw_import SET created_at = ? WHERE id = ?', stamp(30), rawId);
  }
  const paid = regular.flatMap((d, i) => credit(upi(d.name, vpaOf(d)), [501, 1100, 251, 2100, 751][i % 5], i % 2).paid);
  for (let i = 20; i < 26; i++) { const d = giver(i); paid.push(...recordPayment({ id: `pay_Demo${String(i).padStart(10, '0')}`, status: 'captured', method: 'upi', currency: 'INR', amount: 100000 + i * 5000, amount_refunded: 0, contact: `+${d.phone}`, email: '', notes: {}, description: 'Donation', created_at: Date.now() / 1000 - i * 900 }, 'razorpay')); }
  await thankAll(paid);

  // Payments only a person can settle
  const [two] = all("SELECT name FROM donor WHERE merged_into IS NULL AND type = 'individual' GROUP BY name HAVING count(*) BETWEEN 2 AND 3 ORDER BY min(id) LIMIT 1");
  if (two) credit(upi(two.name, `${two.name.split(' ')[1].toLowerCase()}.home@oksbi`), 2000, 0);
  credit('UPI/SHREE GANESH TRADERS/ganeshtraders@ybl/UPI', 5100, 1);

  // Cash: one volunteer banked it, the other still has it
  const cash = (rupees, d, collected, ago, cause) => { const { done } = recordCash({ paise: rupees * 100, name: d.name, phone: d.phone, cause, centre: 'Jagdish Nagar', collected, text: `cash ${rupees} ${d.name}` }, 'sunita'); if (done) run('UPDATE donation SET received_at = ? WHERE id = ?', stamp(ago), done); };
  cash(500, giver(31), 'Rakesh Kumar', 3, 'Child Education');
  cash(1200, giver(32), 'Rakesh Kumar', 3, 'Child Education');
  credit('CASH DEP RAKESH KUMAR NAGPUR', 1700, 1, false);

  // Donors who wrote. The app answers most of them itself.
  await chat(giver(36), 'hi', 'can I visit a centre?');
  await chat(giver(37), 'I gave 2000 last month and nobody replied to my mail. Very disappointed.');
  await chat(giver(38), 'our company wants to give 2 lakh for a computer lab, whom should I talk to?');
  await chat(giver(39), 'maine 750 bheja tha kal, receipt nahi mili');
  await chat(giver(40), 'status');
  const twin = giver(41);
  run('INSERT INTO donor(phone, email, name, city, created_at) VALUES (?,?,?,?,?)', twin.phone, null, twin.name.replace(/^(\w)\w+/, '$1'), 'Nagpur', stamp(12));

  // The centres: one update complete, one with a gap, two photos
  const staff = (login) => get('SELECT id, centre_id FROM staff WHERE login = ?', login), sunita = staff('sunita'), imran = staff('imran');
  const seen = await newActivity(sunita.centre_id, sunita.id, 'aaj 86 bachche aaye, maths class, tables practice');
  setFields(seen.id, { date: day(1) });
  confirmActivity(seen.id, 'sunita');
  savePhoto(seen.id, readFileSync('data/demo-photo-2.jpg'));
  await newActivity(sunita.centre_id, sunita.id, 'aaj 84 bachche aaye, English class');
  await newActivity(imran.centre_id, imran.id, 'kal health check-up hua, doctor aaye the');
  // Money that is due: today's reminders, two donors who did not answer, one promise for next week, and a few members
  for (const s of all("SELECT id FROM subscription WHERE status = 'active' ORDER BY id LIMIT 5")) run('UPDATE subscription SET next_charge = ? WHERE id = ?', day(0), s.id);
  for (const [i, rupees] of [[50, 1500], [51, 3000]]) { promise(giver(i).id, { paise: rupees * 100, on: day(0), cause: 'Child Education' }, 'fund'); run("UPDATE due SET told = 2, due_on = ?, told_at = ? WHERE id = (SELECT max(id) FROM due)", day(8), day(4)); }
  promise(giver(52).id, { paise: 500000, on: day(-7), cause: 'Child Education' }, 'fund');
  for (let i = 55; i < 63; i++) run('UPDATE donor SET member = ? WHERE id = ?', i % 3 ? 'general' : 'life', giver(i).id);
  runDues();
  await groupChats();
  // Three donors who work for the same made-up company
  for (let i = 45; i < 48; i++) { const d = giver(i); run('UPDATE donor SET email = ? WHERE id = ?', `${d.name.toLowerCase().replace(/\W+/g, '.')}@northwind-software.demo`, d.id); }
  // Two of three donors told us their birthday. The ages are spread evenly on purpose: the demo must not show a pattern that somebody built in.
  for (const { id } of all("SELECT id FROM donor WHERE type = 'individual' AND anonymous = 0 AND id % 3 > 0")) run('UPDATE donor SET birthday = ? WHERE id = ?', `${1942 + (id * 37) % 62}-${String(1 + (id * 7) % 12).padStart(2, '0')}-${String(1 + (id * 11) % 28).padStart(2, '0')}`, id);
  // One pattern is built in, so that the question about it can be shown: many who gave again live in Nagpur.
  run("UPDATE donor SET city = 'Nagpur' WHERE id % 5 = 0 AND id IN (SELECT donor_id FROM donation WHERE status = 'received' GROUP BY donor_id HAVING count(*) > 1)");
  for (const n of [70, 71]) run('UPDATE donor SET birthday = ? WHERE id = ?', `${1980 + n % 10}${istDay().slice(4)}`, giver(n).id);
  // A real call, as read on 26 December 2026.
  addGrant({ name: 'Switzerland Embassy Small Action Fund 2027 for Civil Society Organizations in India and Bhutan', giver: 'Embassy of Switzerland in India and Bhutan', deadline: '2027-02-01', url: 'https://ngobox.org/grant_announcement_listing.php', who: 'The Embassy of Switzerland to India and Bhutan is hereby calling for Indian or Bhutanese Civil Society Organizations (CSO) to submit project proposals for funding via the Swiss Embassy Small Action Fund. The same organization cannot be supported two years consecutively.' });
  saveSetting('fundNewsRead', new Date().toISOString()); // the demo needs no internet
  await findLeads();
  // What ICICI Foundation's own page says, as read by the app on 26 December 2026.
  const icici = get("SELECT id, why FROM lead WHERE name LIKE 'ICICI%'"), page = { site: 'www.icicifoundation.org', read: '2026-12-26', causes: ['Skill Development', 'Health & Nutrition', 'Child Education'], places: [], quote: 'Promoting inclusive growth through strategic collaborations and thoughtful interventions in healthcare, environment & ecology, livelihood, community development and research & innovation.', page: 'https://www.icicifoundation.org/what-we-do/community-development', mail: 'info@icicifoundation.org', papers: [], problem: null, refused: false };
  if (icici) { keepCsr(icici.id, page); run('UPDATE lead SET why = ?, points = 5, source_url = ? WHERE id = ?', `${icici.why}\n${reasonOf(page)}`, page.page, icici.id); }
  requests();
  await newDonors();
  await prepareAppeals();
}

// Two requests of seven weeks ago (for each: how many in a thousand gave after it, and without it), with the tenth of the people who were not asked. The results are built in, to show what the page says when a request works and when it does not.
function requests() {
  const people = all("SELECT d.id FROM donor d WHERE d.type = 'individual' AND d.phone IS NOT NULL AND d.merged_into IS NULL AND d.opted_out_at IS NULL AND EXISTS (SELECT 1 FROM donation WHERE donor_id = d.id AND status = 'received') ORDER BY d.id DESC LIMIT 12000").map((d) => d.id), half = Math.floor(people.length / 2);
  for (const [i, [segment, asked, others]] of [['ask', 90, 10], ['winback', 15, 15]].entries()) {
    const id = Number(run("INSERT INTO report(kind, segment, sentences, facts, status, decided_by, decided_at, created_at, written_by) VALUES ('appeal',?,?,'{\"records\":[]}','approved','Sahayogi',?,?,'template')", segment, JSON.stringify([{ text: PURPOSE[segment].text, sources: [] }]), stamp(48), stamp(49)).lastInsertRowid);
    for (const [n, d] of people.slice(i * half, (i + 1) * half).entries()) {
      const left = n % 10 === 0;
      if (left) run('INSERT INTO unasked(report_id, donor_id, at) VALUES (?,?,?)', id, d, stamp(48));
      else run("INSERT INTO message(donor_id, direction, category, body, status, report_id, created_at, sent_at) VALUES (?,'out','appeal','(made-up data)','simulated',?,?,?)", d, id, stamp(48), stamp(48));
      if ((d * 7919) % 1000 < (left ? others : asked)) run("INSERT INTO donation(donor_id, amount_paise, method, channel, cause, status, gateway_id, received_at, confirmed_by) VALUES (?,50000,'upi','razorpay','Child Education','received',?,?,'seed')", d, `demo_ask_${id}_${d}`, stamp(48 - 3 - n % 20));
    }
  }
}
// How new donors found us, a year of posts, and one new post that waits for its preview.
async function newDonors() {
  run("UPDATE staff SET phone = '910000000901' WHERE login = 'fund'"); // a made-up phone, so previews are simulated
  for (const { id } of all("SELECT id FROM donor WHERE created_at > ? AND type = 'individual'", stamp(200))) run('UPDATE donor SET found_via = ? WHERE id = ?', Object.values(VIA)[[0, 0, 0, 1, 1, 2, 3][id % 7]], id);
  const causes = ['Child Education', 'Skill Development', 'Health & Nutrition'];
  for (let i = 0; i < 48; i++) run("INSERT INTO post(ig_id, caption, theme, kind, permalink, status, posted_at, likes, comments, saved, reach) VALUES (?,?,?,'IMAGE',NULL,'posted',?,?,?,?,?)", `demo-${i}`, `(made-up post ${i + 1})`, causes[i % 3], stamp(12 + i * 7), 20 + i % 9, i % 4, i % 5, Math.round((i % 3 ? 420 : 900) * (0.7 + ((i * 7) % 10) / 15))); // one pattern is built in: education reaches more
  const news = get("SELECT id FROM activity WHERE status = 'confirmed' AND summary IS NOT NULL AND concern IS NULL AND type != 'monthly report' AND date > ? ORDER BY type LIKE '%maths%' DESC, date DESC LIMIT 1", day(85));
  if (news) { const m = savePhoto(news.id, readFileSync('data/demo-photo-1.jpg')); setPhotoConsent(m, 'no child shown', 'fund'); run('UPDATE media SET approved = 1 WHERE id = ?', m); }
  await preparePosts();
}

// Half a year of messages in the WhatsApp groups of five centres, the way people write there. Most say nothing a report could use, and the app leaves those alone.
const TALK = ['Good morning all', 'Happy birthday!', 'Kal PTM hai, sab parents ko bata dena', 'Please send 20 notebooks', 'ok ma’am', 'Kaun aa raha hai kal?', 'Reached centre'];
const FACTS = [(n) => `Today ${n} children came, maths class. Tables from 6 to 10.`, (n) => `aaj ${n} bachche aaye, English class hui`, (n) => `DAILY CENTRE REPORT\nTotal number students present: ${n}\nSubject: science`, (n) => `${n} students attended drawing class today`, () => 'Bal Sabha conducted today', (n) => `Monthly test done, ${n} students present`, () => 'PTM held today, 22 parents came', (n) => `Health check-up camp conducted for ${n} children`, () => 'Seva Day celebrated, centre cleaning done'];
async function groupChats() {
  const groups = [['Kumbhari', 71], ['Dongargaon', 30], ['Karol Bagh', 48], ['Wardhaman Nagar', 52], ['Scottish 57', 57]].flatMap(([name, usual], i) => { const c = get('SELECT id, name FROM centre WHERE name = ?', name); return c ? [{ jid: `demo-${i}@g.us`, name: `UPAY ${c.name} centre`, centre: c.id, usual }] : []; });
  saveSetting('groups', Object.fromEntries(groups.map((g) => [g.jid, { name: g.name, centre: g.centre }])));
  for (const [i, g] of groups.entries()) for (let ago = 178, k = i; ago > 1; ago -= 2 + (k * 7 + i) % 4, k++) {
    const say = (text) => incoming.group({ jid: g.jid, at: Date.now() - ago * 864e5, text, photo: null });
    await say(TALK[k % TALK.length]);
    await say(FACTS[(k * k + i) % FACTS.length](g.usual + (k * 5) % 7));
  }
}
