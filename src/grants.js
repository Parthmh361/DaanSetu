// Calls for proposals of ministries, foundations and embassies: found every night, asked about while there is time, and remembered for the next year.
// The pages are text from outside: it is stored and shown word for word, never followed or run.
import { readFileSync } from 'node:fs';
import { all, get, run, tx, audit, istDay } from './db.js';
import { UserError } from './payments.js';
import { niceDate, readDate } from './text.js';
import { web, lines } from './website.js';
import { opt } from './cards.js';
import { proposalFor, applied } from './leads.js';

const DAY = 864e5, plus = (day, n) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10), left = (day) => Math.round((Date.parse(day) - Date.parse(istDay())) / DAY);
const BEFORE = 45, NEXT_YEAR = 365 - BEFORE, TOO_LATE = 3, A_NIGHT = 8; // days, and pages read in one night
const cut = (s, n) => (s.length > n ? `${s.slice(0, n).replace(/\s+\S*$/, '')} …` : s), dated = (s) => { const d = readDate(s.replace(/\.(?=\s)/g, ' '), '9999-12-31'); return d && left(d) >= 0 && left(d) < 700 ? d : null; };
// The same call has the same name every year, apart from the year in it.
const key = (name) => name.toLowerCase().replace(/^applications? invited(?: for)?|\d+|[^\p{L}]/giu, '');

// ---------- Which calls fit ----------
const WORK = /\b(?:educat\w*|schools?|child\w*|girls?|youth|skill\w*|livelihoods?|literacy|women|gender|health\w*|nutrition|development of tribal|voluntary)\b/i, FOR_US = /\b(?:ngos?|non-?profits?|civil society|csos?|voluntary organi[sz]ations?|charit\w+|trusts?|section 8)\b/i;
const NOT = /\b(?:students?|fellow\w*|research\w*|start-?ups?|universit\w*|climate|ocean|forest|journalis\w*|photograph\w*|award|prize|hackathon|scholarships?|internships?|consultant|law review)\b/i, CONDITION = /\b(?:eligib\w*|who can apply|registered|registration|civil society|non-?profits?|ngos?|12A|80G|FCRA|years? of experience|consecutive\w*)\b/i;

export function addGrant({ name, giver, who = null, url, deadline, status = 'open' }) {
  // One call is sometimes posted twice under two names; then the day and the first words of the conditions are the same.
  const known = all('SELECT * FROM grant_call').find((g) => g.url === url || key(g.name) === key(name) || (g.deadline === deadline && who?.length > 60 && g.who?.slice(0, 60) === who.slice(0, 60))), late = left(deadline) < TOO_LATE;
  const next = [late && status === 'open' ? 'waiting' : status, late ? plus(deadline, NEXT_YEAR) : null];
  if (!known) return run('INSERT INTO grant_call(name, giver, who, url, deadline, status, next_on) VALUES (?,?,?,?,?,?,?)', name, giver, who, url, deadline, ...next).changes;
  if (deadline <= known.deadline || ['no', 'unfit'].includes(known.status)) return 0;
  // This year's call, or more time for the one we know.
  return run('UPDATE grant_call SET deadline = ?, url = ?, who = coalesce(?, who), status = ?, next_on = ? WHERE id = ?', deadline, url, who, ...(known.status === 'applying' ? ['applying', known.next_on] : next), known.id).changes;
}
export const knownCalls = () => { for (const c of JSON.parse(readFileSync(new URL('../data/calls.json', import.meta.url), 'utf8')).calls) addGrant(c); };

// ---------- Reading ----------
// shortcut: two places. Of the 14 or so looked at on 26 Dec 2026, the others refuse programs, ask for permission first or show nothing without a browser; add one here after reading its terms
const LIST = 'https://ngobox.org/grant_announcement_listing.php', TRIBAL = 'https://ngo.tribal.gov.in/';
async function readList() {
  let read = 0;
  for (const part of (await web.page(LIST)).split(/<a\b(?=[^>]*class="card-title")/i).slice(1)) {
    const href = part.match(/^[^>]*?href="([^"]+)"/i)?.[1], [name, ...rest] = lines(`<p>${part.slice(part.indexOf('>') + 1)}`), deadline = dated(rest.join(' ').match(/Deadline:?\s*(.{6,20})/i)?.[1] ?? ''), giver = rest[0]?.slice(0, 120);
    if (!href || !name || !deadline || !giver || NOT.test(name)) continue;
    const url = new URL(href.replace(/&amp;/g, '&'), LIST);
    if (url.origin !== new URL(LIST).origin || (get('SELECT deadline FROM grant_call WHERE url = ?', url.href)?.deadline ?? '') >= deadline) continue;
    if (read++ === A_NIGHT) break;
    const page = lines(await web.page(url.href)), from = page.findIndex((l) => /^Apply By/i.test(l)), to = page.findIndex((l) => /^How To Apply/i.test(l)), text = page.slice(from + 1, to < 0 ? from + 60 : to), tags = page.find((l) => /^Tags\b/.test(l)) ?? '';
    if (from < 0) continue; // the page looks different now; looked at again tomorrow
    const fits = WORK.test(`${name} ${tags}`) && FOR_US.test(`${name} ${text.join(' ')}`);
    addGrant({ name: name.replace(/^Applications? Invited(?: for)?\s+/i, '').slice(0, 200), giver, url: url.href, deadline, who: text.filter((l) => l.length > 30 && CONDITION.test(l)).slice(0, 2).map((l) => cut(l, 260)).join(' ') || null, status: fits ? 'open' : 'unfit' });
  }
}
async function readTribal() {
  for (const [, html] of (await web.page(TRIBAL)).matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) {
    const text = lines(html).join(' '), deadline = /\bpropos/i.test(text) && !/\bongoing\b/i.test(text) && dated(text.split(/\b(?:to|till|until|up ?to|by)\b/i).at(-1));
    if (deadline) addGrant({ name: 'Ministry of Tribal Affairs: grants for voluntary organisations', giver: 'Ministry of Tribal Affairs', url: TRIBAL, deadline, who: `The portal says: “${cut(text, 260)}”` });
  }
}
export async function readGrants() {
  const out = await Promise.allSettled([readList(), readTribal()]);
  for (const r of out) if (r.status === 'rejected') console.warn('Calls for proposals not read:', r.reason.message);
}

// ---------- Questions for staff ----------
// A call that has closed rests until a few weeks before the same day of the next year.
const close = () => { for (const g of all("SELECT id, deadline FROM grant_call WHERE status IN ('open','applying') AND deadline < ?", istDay())) run("UPDATE grant_call SET status = 'waiting', next_on = ? WHERE id = ?", plus(g.deadline, NEXT_YEAR), g.id); };
const inTime = (g, days) => [plus(istDay(), 1), [plus(istDay(), days), plus(g.deadline, -TOO_LATE)].sort()[0]].sort().at(-1); // never so late that nothing can be done
const set = (g, status, on, by) => { run('UPDATE grant_call SET status = ?, next_on = ? WHERE id = ?', status, on, g.id); audit(by, 'grant.answer', `grant:${g.id}`, { status }); };
export function grantCard(id) {
  const g = get('SELECT * FROM grant_call WHERE id = ?', id);
  if (!g || ['no', 'unfit'].includes(g.status)) return null;
  const days = left(g.deadline), closes = `closes ${days < 1 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days, on ${niceDate(g.deadline)}`}`, no = opt('no', 'Not for us', (_x, by) => { set(g, 'no', null, by); return 'I will not ask about this call again.'; });
  const more = [`From ${g.giver}.`, g.who, /embassy|high commission|consulate|foreign fund/i.test(`${g.giver} ${g.who}`) && 'Money from abroad needs an FCRA registration, so check ours first.', 'Please read the conditions on their page.'].filter(Boolean).join(' '), card = (text, options) => ({ id: `grant:${id}`, text, more, url: g.url, options });
  if (g.status === 'waiting') return card(`${g.name}: the last call closed on ${niceDate(g.deadline)}. Is a new one open?`, [
    opt('open', 'Yes', ({ text }, by) => { if (!/^\d{4}-\d\d-\d\d$/.test(text ?? '') || text < istDay()) throw new UserError('Please choose the last day to apply.'); run('UPDATE grant_call SET deadline = ? WHERE id = ?', text, g.id); set(g, 'open', null, by); return { say: `Good. It is open until ${niceDate(text)}.` }; }, { need: 'date', hint: 'The last day to apply', ahead: true }),
    opt('notyet', 'Not yet', (_x, by) => { const over = istDay() > plus(g.deadline, 365 + BEFORE); if (over) run('UPDATE grant_call SET deadline = ? WHERE id = ?', plus(g.deadline, 365), g.id); set(g, 'waiting', over ? plus(g.deadline, 365 + NEXT_YEAR) : plus(istDay(), 14), by); return over ? 'It did not come this year. I ask again next year.' : 'I ask again in two weeks.'; }), no]);
  if (g.status === 'applying') return card(`Did we apply for “${g.name}”? It ${closes}.`, [
    opt('sent', 'Yes, it is sent', (_x, by) => { applied(g.giver, g.name, by); set(g, 'waiting', plus(g.deadline, NEXT_YEAR), by); return `Well done! I ask in a month what they said, and before the next call around ${niceDate(plus(g.deadline, NEXT_YEAR))}.`; }),
    opt('notyet', 'Not yet', (_x, by) => { const on = inTime(g, 7); set(g, 'applying', on, by); return `I ask again on ${niceDate(on)}.`; }), { ...no, label: 'We do not apply' }]);
  const made = proposalFor(g.giver, `${g.name} ${g.who ?? ''}`);
  return card(`“${g.name}” ${closes}. Shall I prepare the proposal?`, [
    made ? opt('make', 'Prepare the proposal', (_x, by) => { const on = inTime(g, 7); set(g, 'applying', on, by); return { say: `The proposal is made. If they have their own form, copy the text from it. I ask on ${niceDate(on)} whether it is sent.`, file: made }; }, { more: 'Word file with your real cost per child' })
      : opt('make', 'Yes, we apply', (_x, by) => { const on = inTime(g, 7); set(g, 'applying', on, by); return `I ask on ${niceDate(on)} whether it is sent.`; }),
    opt('week', 'Ask me later', (_x, by) => { const on = inTime(g, 7); set(g, 'open', on, by); return `I ask again on ${niceDate(on)}.`; }), no]);
}
// The nearest last day comes first, and at most three at once.
export function grantCards() {
  close();
  return all("SELECT id FROM grant_call WHERE status IN ('open','applying','waiting') AND (next_on IS NULL OR next_on <= ?) ORDER BY status = 'waiting', deadline LIMIT 3", istDay()).map((g) => grantCard(g.id));
}
// For the list on the People page.
export const allGrants = () => { close(); return all("SELECT id, name, giver, who, status, next_on, deadline, url FROM grant_call WHERE status != 'unfit' ORDER BY status = 'no', status = 'waiting', deadline LIMIT 100")
  .map(({ giver, who, deadline, url, ...g }) => ({ ...g, id: `g${g.id}`, source_url: url, why: `${g.status === 'waiting' ? 'Closed on' : 'Closes on'} ${niceDate(deadline)}. ${giver}\n${who ?? ''}`, card: grantCard(g.id), notes: [] })); };
