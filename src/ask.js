// Answers to questions such as "December me kitna aaya?". Rules read the question. Every number comes from the database, never from AI.
import { ideas, ideaText, byAge } from './ideas.js';
import { all, get, setting, istDay } from './db.js';
import { inr } from './payments.js';
import { readCause, readDate, niceDate } from './text.js';
import { readMonth, lastDay, spending, addUp, wishReader } from './ledger.js';
import { cycleOf, cycleName, range, purposeName } from './reports.js';
import { proof, proofText } from './proof.js';
import { whatWorks, advert } from './posts.js';
import { monthName, list } from './notice.js';
import { searchPeople } from './people.js';

const ago = (n) => istDay(Date.now() - n * 864e5), num = (n) => n.toLocaleString('en-IN'), some = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`, cap = (s) => s[0].toUpperCase() + s.slice(1);
const yearOf = (day) => (day.slice(5) >= '04-01' ? Number(day.slice(0, 4)) : Number(day.slice(0, 4)) - 1); // the financial year starts in April

// The time a question is about. Words the reader used are cut out, so what is left can be a name.
const WHEN = [
  [/\b(?:today|aaj)\b/i, () => [istDay(), istDay(), 'today']], [/\b(?:yesterday|kal)\b/i, () => [ago(1), ago(1), 'yesterday']],
  [/\b(?:this week|is ha?ft[ae])\b/i, () => [ago((new Date(`${istDay()}T00:00:00Z`).getUTCDay() + 6) % 7), istDay(), 'this week']],
  [/\b(?:last week|pichh?l[ae] ha?ft[ae])\b/i, () => { const d = (new Date(`${istDay()}T00:00:00Z`).getUTCDay() + 6) % 7; return [ago(d + 7), ago(d + 1), 'last week']; }],
  [/\b(?:this month|is mahin[ae])\b/i, () => [`${istDay().slice(0, 7)}-01`, istDay(), 'this month']],
  [/\b(?:last month|pichh?l[ae] mahin[ae])\b/i, () => { const m = istDay(Date.parse(`${istDay().slice(0, 7)}-01`) - 864e5).slice(0, 7); return [`${m}-01`, lastDay(m), `in ${monthName(m)}`]; }],
  [/\bthis quarter\b/i, () => [range(cycleOf())[0], istDay(), 'this quarter']],
  [/\blast quarter\b/i, () => { const c = cycleOf(istDay(Date.parse(range(cycleOf())[0]) - 864e5)); return [...range(c), `from ${cycleName(c)}`]; }],
  [/\b(?:this (?:financial )?year|is saal)\b/i, () => [`${yearOf(istDay())}-04-01`, istDay(), `since April ${yearOf(istDay())}`]],
  [/\b(?:last (?:financial )?year|pichh?l[ae] saal)\b/i, () => { const y = yearOf(istDay()) - 1; return [`${y}-04-01`, `${y + 1}-03-31`, `from April ${y} to March ${y + 1}`]; }],
  [/\b(?:last|past|pichh?l[ae]) (\d{1,3}) (day|din|week|ha?ft|month|mahin)\w*/i, (m) => { const n = Number(m[1]) * { d: 1, w: 7, h: 7, m: 30.44 }[m[2][0].toLowerCase()]; return [ago(Math.round(n) - 1), istDay(), `in the last ${m[1]} ${{ d: 'days', w: 'weeks', h: 'weeks', m: 'months' }[m[2][0].toLowerCase()]}`]; }],
];
function readWhen(text) {
  for (const [re, make] of WHEN) { const m = text.match(re); if (m) { const [from, to, name] = make(m); return { from, to, name, rest: text.replace(re, ' ') }; } }
  const day = /\d/.test(text) && readDate(text, istDay()), word = text.match(/\b(?:jan|feb|mar|apr|may(?! i\b)|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b(?:[\s,.'’-]*(?:20)?\d\d\b)?/i)?.[0];
  const alone = word && !/\d(?:st|nd|rd|th)?[\s/.-]*$/.test(text.slice(0, text.indexOf(word))) && /\b(?:20)?\d\d$|^[a-z]+$/i.test(word); // "Dec 2026" is a month, "24 Dec 2026" is a day
  if (day && !alone) return { from: day, to: day, name: `on ${niceDate(day)}`, rest: text.replace(/\d{1,2}(?:st|nd|rd|th)?[\s/.-]*(?:[a-z]{3,9}|\d{1,2})[\s/.-]*(?:\d{4}|\d{2})?/i, ' ') };
  const month = word && readMonth(word);
  if (month) return { from: `${month}-01`, to: lastDay(month) < istDay() ? lastDay(month) : istDay(), name: `in ${monthName(month)}`, rest: text.replace(word, ' ') };
  const year = text.match(/\b(20\d\d)\b/)?.[1];
  return year ? { from: `${year}-01-01`, to: `${year}-12-31`, name: `in ${year}`, rest: text.replace(year, ' ') } : null;
}

const WHAT = [
  ['found', /\b(?:find us|found us|hear about us|heard about us|where do (?:new )?donors come from)\b/i], ['advert', /\badver\w*|\bads?\b/i], ['worked', /\b(?:what work(?:s|ed)|did .*work|does asking|result of (?:the )?requests?)\b/i],
  ['age', /\b(?:age(?: groups?)?|umar|umr|birthdays?|how old)\b/i], ['likely', /\b(?:likely|suggest\w*|patterns?|ideas?|advice|whom? (?:should|can|do) (?:we|i) ask|whom to ask)\b/i],
  ['week', /\b(?:how was|summary|kaisa raha)\b/i],
  ['stopped', /\b(?:stop\w*|lapsed|lost|not (?:given|donated|giving)|chhod\w*|band)\b/i], ['back', /\b(?:again|came back|come back|repeat\w*|return\w*|retention|dobara|wapas)\b/i], ['often', /\b(?:how often|frequen\w*|kitni baar|how many times)\b/i],
  ['new', /\b(?:new|first[- ]time|naye|naya)\b/i], ['top', /\b(?:top|biggest|highest|largest|most|sabse \w+)\b/i], ['dues', /\b(?:dues?|overdue|membership|fees?|baa?ki)\b/i], ['held', /\b(?:who has|has (?:the )?cash|cash (?:in hand|waiting|pending|with)|still with|not in the bank|volunteers?)\b/i],
  ['spent', /\b(?:spen[dt]\w*|expens\w*|kharch\w*|used)\b/i], ['nameless', /\b(?:without (?:a )?name|unknown|unmatched|nameless)\b/i],
  ['by', /\b(?:by|per|each|every|which|compare|wise) (?:\w+ )?(?:cause|cent(?:re|er)|campaign|channel|way|city|method)|\b(?:causes|cent(?:re|er)s|campaigns|channels|cities|cause wise|cent(?:re|er) wise|campaign)\b/i],
  ['total', /\b(?:how much|how many|total|sum|kitn[aei]|received|collect\w*|raised|came in|come in|aaya|aaye|mila|mile|donations?|amount|money)\b/i],
];
const SMALL = /\b(?:how|much|many|what|which|who|whom|when|where|did|do|does|is|are|was|were|has|have|had|the|a|an|of|in|on|for|from|by|to|at|and|or|we|us|our|i|me|my|get|got|give|gave|given|gives|giving|come|came|coming|show|list|tell|find|search|please|all|people|persons?|donors?|donations?|money|amount|rupees?|rs|total|ka|ki|ke|ko|se|ne|mein|hai|hain|tha|the|kya|kaun|kab|log|logon|with|not|so|far|till|now|per|wise|each|every|most|top|cause|causes|cent(?:re|er)s?|campaigns?|channels?|city|cities|way|method|cash|upi|razorpay|whatsapp|website|bank|this|last|year|month|through|via|open|still|now|been|were|there|any|some|can|you|tell|hua|hui|hue|raha|kar|kisne|kisko|diya|diye|dete|karte)\b/gi;
const HOW = [['whatsapp', 'channel', 'whatsapp', 'through WhatsApp'], ['razorpay', 'channel', 'razorpay', 'on the Razorpay page'], ['website|web page|online', 'channel', 'web', 'on our donate page'], ['give ?india|milaap|platforms?', 'channel', 'platform', 'through giving websites'], ['cash|nakad', 'method', 'cash', 'in cash'], ['upi', 'method', 'upi', 'by UPI']];

export function readQuestion(text) {
  const time = readWhen(text), lower = text.toLowerCase(), named = (rows) => rows.find((x) => x.name.length > 2 && lower.includes(x.name.toLowerCase())) ?? null;
  const centre = named(all('SELECT id, name FROM centre ORDER BY length(name) DESC')), campaign = named(all('SELECT id, name FROM campaign ORDER BY length(name) DESC')), city = centre ? null : named(all('SELECT DISTINCT city AS name FROM donor WHERE city IS NOT NULL LIMIT 2000')), how = HOW.find(([re]) => new RegExp(`\\b(?:${re})\\b`, 'i').test(text));
  let rest = WHAT.reduce((t, [, re]) => t.replace(new RegExp(re.source, 'gi'), ' '), time?.rest ?? text);
  for (const x of [centre, campaign, city]) if (x) rest = rest.replace(new RegExp(x.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' ');
  const { cause } = readCause(rest, setting('causes'));
  if (cause) rest = rest.split(/\s+/).filter((w) => !readCause(w, setting('causes')).cause && !cause.toLowerCase().split(/\W+/).includes(w.toLowerCase())).join(' ');
  return { what: WHAT.find(([, re]) => re.test(text))?.[0] ?? null, time, cause, centre, campaign, city, how, rest: rest.replace(SMALL, ' ').replace(/[^\p{L}\p{M}\d@.+-]+/gu, ' ').replace(/(?<!\S)[.+-]+(?!\S)/g, ' ').trim() };
}

// ---------- The numbers ----------
function rowsOf(q, from, to) { // received donations of the time and kind the question is about
  const read = q.cause && wishReader(), causes = q.cause ? JSON.stringify(all('SELECT DISTINCT cause FROM donation WHERE cause IS NOT NULL').map((x) => x.cause).filter((c) => read(c) === q.cause)) : null; // older donations carry longer names of the same cause
  return all(`SELECT g.donor_id, g.paise, g.method, g.channel, g.cause, g.centre_id, g.campaign_id, date(g.received_at, '+330 minutes') AS day FROM received_donation g WHERE g.paise > 0 AND g.received_at >= datetime(?, '-1 day') AND date(g.received_at, '+330 minutes') BETWEEN ? AND ?
    AND (? IS NULL OR g.cause IN (SELECT value FROM json_each(?))) AND (? IS NULL OR g.centre_id = ?) AND (? IS NULL OR g.campaign_id = ?) AND (? IS NULL OR g.channel = ?) AND (? IS NULL OR g.method = ?) AND (? IS NULL OR g.donor_id IN (SELECT id FROM donor WHERE city = ?))`,
  from, from, to, causes, causes, ...Array(2).fill(q.centre?.id ?? null), ...Array(2).fill(q.campaign?.id ?? null), ...Array(2).fill(q.how?.[1] === 'channel' ? q.how[2] : null), ...Array(2).fill(q.how?.[1] === 'method' ? q.how[2] : null), ...Array(2).fill(q.city?.name ?? null));
}
const sum = (rows) => rows.reduce((n, r) => n + r.paise, 0), givers = (rows) => new Set(rows.map((r) => r.donor_id)).size;
const about = (q) => [q.cause && `for ${q.cause}`, q.centre && `for ${q.centre.name}`, q.campaign && `from the campaign “${q.campaign.name}”`, q.how && q.how[3], q.city && `from ${q.city.name}`].filter(Boolean).map((s) => ` ${s}`).join('');
function group(rows, key, head) {
  const by = Map.groupBy(rows, key);
  return { heads: [head, 'Donors', 'Donations', 'Amount'], rows: [...by].map(([name, r]) => [name, givers(r), r.length, sum(r)]).sort((a, b) => b[3] - a[3]).slice(0, 25).map(([a, b, c, d]) => [a, num(b), num(c), inr(d)]) };
}
const perDonor = (rows) => { const by = new Map(); for (const r of rows) { const d = by.get(r.donor_id) ?? by.set(r.donor_id, { id: r.donor_id, n: 0, paise: 0, last: r.day }).get(r.donor_id); d.n++; d.paise += r.paise; if (r.day > d.last) d.last = r.day; } return [...by.values()]; };
const people = (list, more = (d) => `${inr(d.paise)} in ${some(d.n, 'donation')}, last on ${niceDate(d.last)}`) => list.slice(0, 10).map((d) => ({ id: d.id, name: get('SELECT name FROM donor WHERE id = ?', d.id).name ?? 'Donor without a name', more: more(d) }));
const CHANNEL = { web: 'Donate page', whatsapp: 'WhatsApp', razorpay: 'Razorpay page', bank: 'Straight to the bank', offline: 'Cash and forms', platform: 'Giving websites' };

const ANSWER = {
  total(q, { from, to, name }) {
    const rows = rowsOf(q, from, to), long = Date.parse(to) - Date.parse(from) > 62 * 864e5;
    return { say: `${inr(sum(rows))} came ${name}${about(q)}: ${some(rows.length, 'donation')} from ${some(givers(rows), 'person', 'people')}.`, table: rows.length ? (long ? { heads: ['Month', 'Donors', 'Donations', 'Amount'], rows: [...Map.groupBy(rows, (r) => r.day.slice(0, 7))].sort(([a], [b]) => (a < b ? 1 : -1)).map(([m, r]) => [cap(monthName(m)), num(givers(r)), num(r.length), inr(sum(r))]) } : group(rows, (r) => r.cause ?? 'No cause given', 'Cause')) : null };
  },
  by(q, { from, to, name }, text) {
    const rows = rowsOf(q, from, to), names = (table) => new Map(all(`SELECT id, name FROM ${table}`).map((x) => [x.id, x.name])), read = wishReader();
    const [head, key] = /cent(?:re|er)/i.test(text) ? ['Centre', ((m) => (r) => m.get(r.centre_id) ?? 'No centre given')(names('centre'))] : /campaign/i.test(text) ? ['Campaign', ((m) => (r) => m.get(r.campaign_id) ?? 'No campaign')(names('campaign'))]
      : /cit(?:y|ies)/i.test(text) ? ['City', ((m) => (r) => m.get(r.donor_id) ?? 'Not known')(new Map(all('SELECT id, city FROM donor WHERE city IS NOT NULL').map((d) => [d.id, d.city])))] : /channel|way|method/i.test(text) ? ['Way of giving', (r) => CHANNEL[r.channel]] : ['Cause', (r) => (setting('causes').includes(read(r.cause)) ? read(r.cause) : r.cause) ?? 'No cause given'];
    return { say: `${inr(sum(rows))} came ${name}${about(q)}. By ${head.toLowerCase()}:`, table: rows.length ? group(rows, key, head) : null };
  },
  often(q, { from, to, name }) {
    const d = perDonor(rowsOf(q, from, to)), kinds = [['Once', (n) => n === 1], ['2 or 3 times', (n) => n > 1 && n < 4], ['4 to 11 times', (n) => n > 3 && n < 12], ['12 times or more', (n) => n > 11]], once = d.filter((x) => x.n === 1).length;
    return { say: d.length ? `${some(d.length, 'person', 'people')} gave ${name}${about(q)}. ${num(d.length - once)} of them (${Math.round(((d.length - once) / d.length) * 100)}%) gave more than once.` : `Nobody gave ${name}${about(q)}.`, table: d.length ? { heads: ['How often', 'Donors', 'Amount'], rows: kinds.map(([label, is]) => { const x = d.filter((y) => is(y.n)); return [label, num(x.length), inr(sum(x))]; }) } : null };
  },
  back(q, { from, to, name }) {
    const length = Date.parse(to) - Date.parse(from) + 864e5, day = (t) => new Date(t).toISOString().slice(0, 10), before = new Set(rowsOf(q, day(Date.parse(from) - length), day(Date.parse(from) - 864e5)).map((r) => r.donor_id)), now = perDonor(rowsOf(q, from, to)), again = now.filter((d) => before.has(d.id));
    const known = new Map(all('SELECT donor_id, max(date(received_at)) AS last FROM received_donation WHERE received_at < ? GROUP BY donor_id', from).map((x) => [x.donor_id, x.last])), returned = now.filter((d) => known.has(d.id) && known.get(d.id) < day(Date.parse(from) - 365 * 864e5)).sort((a, b) => b.paise - a.paise);
    return { say: `${before.size ? `Of the ${some(before.size, 'person', 'people')} who gave in the same time before, ${num(again.length)} (${Math.round((again.length / before.size) * 100)}%) gave again ${name}.` : `Nobody gave in the same time before, so there is nothing to compare ${name}.`}${returned.length ? ` ${some(returned.length, 'person', 'people')} came back after more than a year:` : ''}`, people: people(returned) };
  },
  stopped(q) {
    const now = new Set(rowsOf(q, ago(364), istDay()).map((r) => r.donor_id)), gone = perDonor(rowsOf(q, ago(729), ago(365))).filter((d) => !now.has(d.id)).sort((a, b) => b.paise - a.paise);
    return { say: gone.length ? `${some(gone.length, 'person', 'people')} gave in the year before, but not in the last 12 months${about(q)}. They had given ${inr(sum(gone))} in that year. The highest:` : 'Nobody who gave in the year before has stopped.', people: people(gone), more: gone.length > 10 ? { text: 'See all of them', go: 'people?find=stopped' } : undefined };
  },
  new(q, { from, to, name }) {
    const first = new Set(all('SELECT donor_id, min(date(received_at)) AS first FROM received_donation GROUP BY donor_id HAVING first BETWEEN ? AND ?', from, to).map((x) => x.donor_id)), d = perDonor(rowsOf(q, from, to)).filter((x) => first.has(x.id)).sort((a, b) => b.paise - a.paise);
    return { say: d.length ? `${some(d.length, 'person', 'people')} gave for the first time ${name}${about(q)}, ${inr(sum(d))} in all.` : `Nobody gave for the first time ${name}${about(q)}.`, people: people(d) };
  },
  top(q, { from, to, name }) { const d = perDonor(rowsOf(q, from, to)).sort((a, b) => b.paise - a.paise); return { say: d.length ? `The highest donations ${name}${about(q)}:` : `Nobody gave ${name}${about(q)}.`, people: people(d) }; },
  spent(q, { from, to, name }) {
    const rows = spending(from, to, q.centre?.id ?? null).filter((r) => !q.cause || r.cause === q.cause);
    return { say: rows.length ? `${inr(sum(rows))} was spent ${name}${q.centre ? ` at ${q.centre.name}` : ''}${q.cause ? ` for ${q.cause}` : ''}.` : `No expense sheet covers this ${name}.`, table: rows.length ? { heads: ['For what', 'Amount'], rows: addUp(rows.map((r) => ({ ...r, what: q.cause ? r.label : r.cause ?? 'Running costs' })), 'what').map((x) => [x.name, inr(x.paise)]) } : null };
  },
  dues() {
    const rows = all("SELECT u.kind, u.amount_paise AS paise, u.due_on, u.told, d.id, d.name FROM due u JOIN donor d ON d.id = u.donor_id WHERE u.status = 'open' ORDER BY u.due_on LIMIT 500"), late = rows.filter((r) => r.due_on < istDay());
    return { say: rows.length ? `${some(rows.length, 'payment')} of ${inr(sum(rows))} in all ${rows.length === 1 ? 'is' : 'are'} still open; ${num(late.length)} should have come by now.` : 'No payment is due.', people: rows.slice(0, 10).map((r) => ({ id: r.id, name: r.name ?? 'Donor without a name', more: `${{ member: 'member fee', monthly: 'monthly donation', promise: 'promised' }[r.kind]} ${inr(r.paise)}, ${niceDate(r.due_on)}` })) };
  },
  held() {
    const rows = all("SELECT coalesce(deposited_by, 'Nobody noted') AS who, count(*) AS n, sum(amount_paise) AS paise, min(date(received_at, '+330 minutes')) AS since FROM donation WHERE status = 'pending' GROUP BY 1 ORDER BY paise DESC");
    return { say: rows.length ? `${inr(sum(rows))} in cash and cheques is not in the bank yet.` : 'All cash is in the bank.', table: rows.length ? { heads: ['Who has it', 'Donations', 'Since', 'Amount'], rows: rows.map((r) => [r.who, num(r.n), niceDate(r.since), inr(r.paise)]) } : null };
  },
  age() {
    const { known, rows } = byAge();
    if (!rows.length) return { say: `${known ? `Only ${some(known, 'donor')} told us their birthday` : 'No donor has told us their birthday yet'}. I need at least 20 in an age group before I say anything about it. Donors can add it on their donation page, if they like.` };
    const clear = ideas().found.filter((i) => i.by === 'age').map((i) => ideaText(i).say);
    return { say: `${some(known, 'donor')} told us their birthday. ${clear.length ? clear.join(' ') : 'The age groups do not differ enough to be sure of a pattern.'}`, table: { heads: ['Age', 'Donors', 'Most give for', 'Gave again'], rows } };
  },
  likely() {
    const { found, people: n } = ideas();
    return found.length ? { say: `What our records show, from ${some(n, 'person', 'people')} who had a year to give again:`, table: { heads: ['Pattern', 'In this group', 'All others', 'People'], rows: found.map((i) => [ideaText(i).say, `${Math.round(i.share * 100)}%`, `${Math.round(i.otherShare * 100)}%`, num(i.n)]) } }
      : { say: 'I see no clear pattern yet. A group needs at least 100 people and a difference larger than chance.' };
  },
  found() {
    const rows = all('SELECT found_via AS via, count(*) AS n FROM donor WHERE found_via IS NOT NULL AND merged_into IS NULL GROUP BY 1 ORDER BY n DESC'), n = sum(rows.map((r) => ({ paise: r.n })));
    return { say: n ? `${some(n, 'donor')} told us how they found us:` : 'No donor has told us yet. We ask each new donor once, after they agree to news.', table: n ? { heads: ['Found us through', 'Donors', 'Share'], rows: rows.map((r) => [r.via, num(r.n), `${Math.round((r.n / n) * 100)}%`]) } : null };
  },
  advert() {
    const { rows, cause, best, day } = advert(), works = whatWorks().map((w) => w.text);
    return { say: [rows.length ? `For a paid advert on Instagram or Facebook, choose these cities: ${list(rows.map((r) => r.name))}. Most of our donors live there.` : 'I do not know the cities of enough donors yet.', cause && `Tell about ${cause}: most donations came for it.`, best && `Your post that reached most people (${num(best.reach)}): “${best.caption.slice(0, 160)}”${best.permalink ? ` ${best.permalink}` : ''}`, ...works, day && `Next good day: ${day.name}, ${niceDate(day.day)}.`, 'I never spend money: a person sets up the advert.'].filter(Boolean).join('\n'),
      table: rows.length ? { heads: ['City', 'Donors', 'Amount'], rows: rows.map((r) => [r.name, num(r.n), inr(r.paise)]) } : null };
  },
  worked() { const l = workedLines(); return { say: l.length ? l.join('\n\n') : 'There is no result yet. The first one comes 30 days after a request to at least 50 donors.' }; },
  week() { const [say, ...rest] = week(); return { say: [say, ...rest].join('\n') }; },
  nameless() { const r = get("SELECT count(*) AS n, coalesce(sum(amount_paise), 0) AS paise FROM raw_import WHERE status IN ('review','unidentified')"); return { say: r.n ? `${some(r.n, 'payment')} of ${inr(r.paise)} in all still ${r.n === 1 ? 'needs' : 'need'} a name.` : 'Every payment has a name.' }; },
};
// What requests brought, and which posts reached people.
export const workedLines = () => [...proof().map((k) => proofText(k, purposeTitle(k.segment))), ...whatWorks().map((w) => w.text)];
// The same as numbers, for the bars on the page Today.
let kept = { at: 0 }; // adding this up takes half a second with 30,000 donors, and Today asks every five seconds
export const worked = (now = Date.now()) => (now - kept.at < 600e3 ? kept.data : (kept = { at: now, data: { posts: whatWorks().map((w) => w.text), asked: proof().map((k) => ({ name: purposeTitle(k.segment), verdict: k.verdict, groups: k.rounds ? [k.asked, k.unasked].map((g) => ({ n: g.n, share: g.gave / g.n })) : null })) } }).data);
// Money of the last 14 days, oldest first; a day without a donation is 0.
export function lastDays(n = 14) {
  const came = new Map(all("SELECT date(received_at, '+330 minutes') AS day, count(*) AS donations, sum(paise) AS paise FROM received_donation WHERE received_at >= ? GROUP BY 1", ago(n)).map((r) => [r.day, r]));
  return Array.from({ length: n }, (_, i) => { const day = ago(n - 1 - i), r = came.get(day); return { day, donations: r?.donations ?? 0, paise: r?.paise ?? 0 }; });
}
// Last week, Monday to Sunday, in five lines. The admin gets them on Monday morning.
export function week(now = Date.now()) {
  const today = istDay(now), back = (n) => istDay(now - n * 864e5), monday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7, from = back(monday + 7), to = back(monday + 1), none = readQuestion('');
  const rows = rowsOf(none, from, to), before = sum(rowsOf(none, back(monday + 14), back(monday + 8))), known = new Set(all('SELECT DISTINCT donor_id AS id FROM received_donation WHERE date(received_at, \'+330 minutes\') < ?', from).map((x) => x.id));
  const again = givers(rows.filter((r) => known.has(r.donor_id))), inWeek = "date(%, '+330 minutes') BETWEEN ? AND ?", paid = get(`SELECT count(*) AS n, coalesce(sum(u.amount_paise), 0) AS paise FROM due u JOIN donation g ON g.id = u.donation_id WHERE u.status = 'paid' AND ${inWeek.replace('%', 'g.received_at')}`, from, to), open = get("SELECT count(*) AS n FROM due WHERE status = 'open' AND due_on < ?", today).n;
  const told = get(`SELECT count(DISTINCT donor_id) AS n FROM message WHERE category = 'update' AND status IN ('sent','delivered','read','simulated') AND ${inWeek.replace('%', 'sent_at')}`, from, to).n, meet = all("SELECT name FROM lead WHERE status = 'contacted' AND next_on <= ? ORDER BY next_on LIMIT 3", istDay(now + 6 * 864e5)).map((x) => x.name), fresh = get("SELECT count(*) AS n FROM lead WHERE status = 'new'").n;
  const results = proof().filter((k) => k.rounds).map((k) => proofText(k, purposeTitle(k.segment)));
  return [
    `Money: ${inr(sum(rows))} from ${some(givers(rows), 'person', 'people')} (${inr(before)} the week before).`,
    `Gave again: ${num(again)} of ${num(givers(rows))}.`,
    `Dues: ${paid.n ? `${inr(paid.paise)} came in ${some(paid.n, 'payment')}` : 'none came in'}, ${num(open)} still open.`,
    `News: ${told ? `${some(told, 'donor')} read what their donation supported` : 'no report went out'}.`,
    `Companies: ${meet.length ? `speak to ${list(meet)} this week` : 'nobody to call this week'}${fresh ? `, ${num(fresh)} new to ask` : ''}.`,
    ...results,
  ];
}
const purposeTitle = (segment) => { try { return purposeName(segment); } catch { return 'An earlier idea'; } };
const YEAR = () => ({ from: ago(364), to: istDay(), name: 'in the last 12 months' }), MONTH = () => ({ from: `${istDay().slice(0, 7)}-01`, to: istDay(), name: 'this month' });
export const EXAMPLES = ['How much came this month?', 'This year by campaign', 'How often do people give?', 'Who stopped giving?', 'Who has the cash?', 'How was last week?', 'Who is likely to give again?', 'Which age group gives for what?', 'What worked?', 'How did donors find us?'];

// What AI may choose from when the rules do not understand a question. It picks the kind and the days; the numbers still come from here.
export const KINDS = { found: 'how donors found us', advert: 'planning a paid advert', worked: 'whether requests and posts worked', age: 'age groups and what they give for', likely: 'which groups of donors are likely to give again, whom to ask', total: 'how much money came in', by: 'money split by cause', often: 'how often people give', back: 'who gave again or came back', stopped: 'who stopped giving', new: 'who gave for the first time', top: 'who gave the most', dues: 'payments that are due', held: 'cash that is not in the bank yet', spent: 'what money was spent on', nameless: 'payments without a known donor', week: 'summary of last week' };
export function ask(text, picked) {
  const q = picked ? { what: picked.what, cause: picked.cause, time: picked.from && { from: picked.from, to: picked.to, name: `from ${niceDate(picked.from)} to ${niceDate(picked.to)}` }, rest: '' } : readQuestion(text), found = q.rest.length > 2 ? searchPeople({ q: q.rest, limit: 9 }) : [];
  if (found.length) return { say: found.length === 1 ? `${found[0].name ?? 'This person'}: ${found[0].total ? `${inr(found[0].total)} so far, last on ${niceDate(found[0].last_donation)}.` : 'no donation yet.'}` : `${found.length > 8 ? 'More than 8' : found.length} people fit “${q.rest}”:`, people: found.slice(0, 8).map((d) => ({ id: d.id, name: d.name ?? 'Donor without a name', more: [d.city, d.total && `${inr(d.total)} so far`, d.last_donation && `last on ${niceDate(d.last_donation)}`].filter(Boolean).join(', ') })), more: found.length > 8 ? { text: 'See all of them', go: `people?q=${encodeURIComponent(q.rest)}` } : undefined };
  const what = q.what ?? (q.time || q.cause || q.centre || q.campaign || q.how || q.city ? 'total' : null);
  if (!what) return { say: `I did not find “${text.slice(0, 80)}”. You can ask about money, donors, dues and expenses, or type a name or a phone number.`, examples: EXAMPLES };
  const time = q.time ?? (['often', 'back', 'by', 'top'].includes(what) ? YEAR() : MONTH()), out = ANSWER[what](q, time, text);
  return q.rest ? { ...out, say: `${out.say} (I did not use: ${list(q.rest.split(' ').slice(0, 5))}.)` } : out;
}
