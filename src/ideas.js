// What our own records say about groups of donors: who gives again, and who gives for what. Counting only, no guesses.
// A group is named only if it is large and differs from everybody else by more than chance; otherwise nothing is said.
import { all, setting, saveSetting, istDay } from './db.js';
import { wishReader } from './ledger.js';

const DAY = 864e5, YEAR = 365, LARGE = 100; // people in the group, and people to compare it with
// Many groups are compared, so a small difference will always turn up by luck. 3.5 standard errors is far stricter than the usual 2 for that reason.
const SURE = 3.5, POINTS = 0.05;
const ANY = 'where it is needed most', MONTHS = 'January February March April May June July August September October November December'.split(' '), num = (n) => n.toLocaleString('en-IN'), pct = (x) => `${Math.round(x * 100)}%`;
const AGES = [[18, 29], [30, 44], [45, 59], [60, 200]], ageName = ([from, to]) => (to > 100 ? `${from} or older` : `${from} to ${to}`);
export const ageGroup = (birthday) => { if (!birthday) return null; const today = istDay(), age = today.slice(0, 4) - birthday.slice(0, 4) - (today.slice(5) < birthday.slice(5)); const g = AGES.find(([a, b]) => age >= a && age <= b); return g ? ageName(g) : null; };
const CHANNEL = { web: 'on our donate page', whatsapp: 'on WhatsApp', razorpay: 'on the Razorpay page', bank: 'straight to the bank', offline: 'in cash or on a form', platform: 'on a giving website' };
// How a group is made, and its name as staff read it.
const BY = {
  cause: [(d) => d.cause, (v) => `People whose first donation was for ${v}`], amount: [(d) => (d.first < 50000 ? 'under ₹500' : d.first < 200000 ? '₹500 to ₹1,999' : '₹2,000 or more'), (v) => `People whose first donation was ${v}`],
  channel: [(d) => d.channel, (v) => `People who first gave ${CHANNEL[v] ?? v}`], month: [(d) => MONTHS[Number(d.day.slice(5, 7)) - 1], (v) => `People who first gave in ${v}`], city: [(d) => d.city, (v) => `Donors from ${v}`], age: [(d) => ageGroup(d.birthday), (v) => `Donors aged ${v}`],
};

// One line for each person: the first donation, the day of the second, and every cause so far. Fees are no donations, and companies are asked one by one.
function givers(only = '') {
  const by = new Map(), read = wishReader();
  for (const g of all(`SELECT g.donor_id AS id, g.paise, date(g.received_at, '+330 minutes') AS day, g.cause, g.channel, d.city, d.birthday FROM received_donation g JOIN donor d ON d.id = g.donor_id WHERE g.paise > 0 AND d.type = 'individual' ${only} ORDER BY g.received_at, g.id`)) {
    const c = g.cause ? read(g.cause) : '?', cause = c === '-' ? null : c === '' ? ANY : c === '?' ? undefined : c;
    if (cause === null) continue;
    const d = by.get(g.id) ?? by.set(g.id, { id: g.id, day: g.day, first: g.paise, cause, channel: g.channel, city: g.city, birthday: g.birthday, second: null, causes: new Set() }).get(g.id);
    if (g.day > d.day) d.second ??= g.day;
    d.last = g.day;
    if (cause && cause !== ANY) d.causes.add(cause);
  }
  return [...by.values()];
}
const since = (day) => (Date.parse(istDay()) - Date.parse(day)) / DAY, wait = (d) => (d.second ? (Date.parse(d.second) - Date.parse(d.day)) / DAY : Infinity), again = (d) => wait(d) <= YEAR;
// Two shares next to each other: is the difference larger than chance would make it?
export function differs(hits, n, otherHits, others) {
  if (n < LARGE || others < LARGE) return false;
  const a = hits / n, b = otherHits / others, p = (hits + otherHits) / (n + others), error = Math.sqrt(p * (1 - p) * (1 / n + 1 / others));
  return error > 0 && a - b >= POINTS && (a - b) / error >= SURE;
}
function compare(list, kinds, hit, make) {
  const total = list.filter(hit).length, out = [];
  for (const by of kinds) for (const [value, group] of Map.groupBy(list, BY[by][0])) {
    const hits = value ? group.filter(hit).length : 0;
    if (value && differs(hits, group.length, total - hits, list.length - group.length)) out.push({ ...make, by, value, n: group.length, share: hits / group.length, others: list.length - group.length, otherShare: (total - hits) / (list.length - group.length), ...(make.kind === 'again' && { days: Math.round(group.filter(hit).map(wait).sort((a, b) => a - b)[Math.floor(hits / 2)]) }) });
  }
  return out;
}
// Every night.
export function findIdeas() {
  const list = givers(), old = list.filter((d) => since(d.day) >= YEAR), found = compare(old, Object.keys(BY), again, { kind: 'again' }); // only people who had a whole year to give again
  // The first cause is left out here: it would only find itself.
  for (const cause of setting('causes').filter((c) => !/needed most/i.test(c))) found.push(...compare(list, ['city', 'age', 'amount', 'channel'], (d) => d.causes.has(cause), { kind: 'cause', cause }));
  found.sort((a, b) => (b.share - b.otherShare) * b.n - (a.share - a.otherShare) * a.n);
  saveSetting('ideas', { at: new Date().toISOString(), people: old.length, found: found.slice(0, 12) });
  return found;
}
export const ideas = () => setting('ideas') ?? { people: 0, found: [] };

// ---------- One idea as a message ----------
export const segmentOf = (i) => JSON.stringify([i.kind, i.by, i.value, i.cause ?? null]);
const words = (i) => ({ again: `${BY[i.by][1](i.value)} give again within a year more often than others.`, cause: `${BY[i.by][1](i.value)} give for ${i.cause} more often than others.` })[i.kind];
const proof = (i) => (i.kind === 'again' ? `${pct(i.share)} of ${num(i.n)} such people gave again within a year, half of them within ${num(i.days)} days. Of the other ${num(i.others)} people it was ${pct(i.otherShare)}.` : `${pct(i.share)} of ${num(i.n)} such people gave for it. Of the other ${num(i.others)} people it was ${pct(i.otherShare)}.`);
export const ideaText = (i) => ({ say: words(i), proof: `${proof(i)} This is counted from our own records; it does not say why.` });
// The message never tells donors that they were put in a group.
export function ideaPurpose(segment) {
  const [kind, , , cause] = JSON.parse(segment);
  return kind === 'again' ? { name: 'Second donation', text: 'Thank you for your donation for {cause}. If you are able to give again, it would help the work at our centres go on.' }
    : { name: `Invitation to ${cause}`, text: `Thank you for your donation for {cause}. Our centres also need support for ${cause}. If you would like to give for it this time, you are very welcome.` };
}
// Who could be asked: in the group, gave in the last year but not in the last weeks, and either gave only once or not yet for this cause. Consent and the 30 days are checked by the caller.
export function ideaPeople(segment) {
  const [kind, by, value, cause] = JSON.parse(segment), of = BY[by][0], fresh = setting('rules').newDays, calm = "AND coalesce(d.merged_into, d.id) IN (SELECT donor_id FROM score WHERE action IN ('ask','report') AND segment IN ('Active','At risk'))";
  return givers(calm).filter((d) => of(d) === value && since(d.last) > fresh && since(d.last) <= YEAR && (kind === 'again' ? !d.second : !d.causes.has(cause))).map((d) => d.id);
}

// ---------- Answers for the ask box ----------
export function byAge() {
  const known = givers().filter((d) => d.birthday), rows = AGES.map(ageName).map((name) => [name, known.filter((d) => ageGroup(d.birthday) === name)]).filter(([, g]) => g.length >= 20); // smaller groups say more about one person than about an age
  return { known: known.length, rows: rows.map(([name, g]) => { const n = Map.groupBy(g.flatMap((d) => [...d.causes]), (c) => c), [top] = [...n].sort((a, b) => b[1].length - a[1].length); return [name, num(g.length), top ? `${top[0]} (${pct(top[1].length / g.length)})` : 'No cause given', pct(g.filter((d) => d.second).length / g.length)]; }) };
}
