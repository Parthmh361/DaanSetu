// New funds: which company could be asked next, and why. Found from the work addresses of donors, past partners, CSR news and the government's CSR list.
// One entry for each company, with every reason in one place. Staff decide; the app never writes to a company.
import { readFileSync } from 'node:fs';
import { all, get, run, tx, audit, setting, saveSetting, istDay, donationsOf } from './db.js';
import { inr, clean, UserError } from './payments.js';
import { niceDate } from './text.js';
import { readTable } from './sheet.js';
import { web } from './website.js';
import { whyNot, queue } from './outbox.js';
import { realCost } from './documents.js';
import { opt, writeTo, addNote, putOff } from './cards.js';
import { usually, offerFor, dayFor, dayLine } from './offers.js';
import { readCompanies, readCompany, siteOf, csrOf, keepCsr, reasonOf, matches, publicUrl } from './csr.js';
import { knownCalls, readGrants, allGrants } from './grants.js';

const ORG = process.env.ORG_NAME || 'UPAY', inDays = (n) => istDay(Date.now() + n * 864e5);
const FREE = /^(?:(?:g|google|hot|rediff|proton|zoho|fast|i?c?loud)?mail|yahoo|ymail|rocketmail|outlook|live|msn|icloud|me|mac|aol|proton|pm|rediff|zoho|gmx|yandex|sify|in|indiatimes|example|nic)\.|\.(?:edu|ac\.\w+|edu\.\w+|gov|gov\.\w+|nic\.in|mil)$/i; // private mailboxes, colleges and offices of the state are no companies
const key = (name) => { const k = name.toLowerCase().replace(/\.(?:co\.in|com|in|org|net|co|io)$/, '').replace(/\b(?:ltd|limited|pvt|private|india|foundation|trust|systems|software|technologies|group|the)\b|[^a-z0-9]/g, ''); return k || name.toLowerCase(); };
// Every kind of reason has its own line and weight. A new line replaces the older one of the same kind.
const KINDS = { donors: [4, /use an address of/], partner: [3, /^Supported /], csr: [2, /CSR list/], page: [2, /^Their CSR page names /], news: [1, / wrote on /] }, weigh = (lines) => lines.reduce((n, l) => n + (Object.values(KINDS).find(([, is]) => is.test(l))?.[0] ?? 0), 0);

export const leadNamed = (name) => all("SELECT * FROM lead WHERE name NOT LIKE '“%'").find((l) => key(l.name) === key(name));
function add(kind, name, why, more = {}) {
  const known = leadNamed(name);
  if (!known) return run('INSERT INTO lead(name, kind, why, points, source_url, donor_id) VALUES (?,?,?,?,?,?)', name, kind === 'page' ? 'csr' : kind, why, KINDS[kind][0], more.url ?? null, more.donor ?? null).changes;
  const lines = [...known.why.split('\n').filter((l) => !KINDS[kind][1].test(l)), why];
  return run('UPDATE lead SET why = ?, points = ?, donor_id = coalesce(?, donor_id), source_url = coalesce(source_url, ?) WHERE id = ? AND why != ?', lines.join('\n'), weigh(lines), more.donor ?? null, more.url ?? null, known.id, lines.join('\n')).changes;
}

// ---------- What we know ourselves ----------
function fromDonors() {
  const own = setting('websites').map((w) => new URL(w).hostname.replace(/^www\./, '')), at = Map.groupBy(all(`SELECT r.id, r.name, lower(substr(r.email, instr(r.email, '@') + 1)) AS domain, sum(g.amount_paise - g.refunded_paise) AS paise FROM donation g JOIN donor d ON d.id = g.donor_id JOIN donor r ON r.id = coalesce(d.merged_into, d.id)
    WHERE g.status = 'received' AND r.email IS NOT NULL AND r.type = 'individual' AND r.anonymous = 0 AND r.opted_out_at IS NULL GROUP BY r.id ORDER BY paise DESC`), (d) => d.domain);
  for (const [domain, people] of at) if (people.length > 1 && !FREE.test(domain) && !own.includes(domain)) add('donors', domain, `${people.length} donors use an address of ${domain}. They gave ${inr(people.reduce((n, d) => n + d.paise, 0))} so far.`, { donor: people[0].id });
}
function fromPartners() {
  const past = JSON.parse(readFileSync(new URL('../data/partners.json', import.meta.url), 'utf8'));
  if (past.org === ORG) for (const name of past.names) add('partner', name, `${past.why}.`, { url: past.source });
}

// ---------- CSR news ----------
// shortcut: one news site. Of those looked at on 26 Dec 2026 only this one has an open feed and no rule against reading it; add others here after reading their terms
const NEWS = { name: 'The CSR Journal', feed: 'https://thecsrjournal.in/wp-json/wp/v2/posts?per_page=30&categories=4023,3970&_fields=id,date,link,title,content' };
const GIVES = /\b(?:csr|foundation|donat\w*|philanthrop\w*|charity|fundrais\w*|volunteer\w*|marathons?)\b/i, FITS = /\b(?:educat\w*|schools?|child\w*|students?|girls?|youth|skill\w*|literacy|learning|women|health|nutrition|shiksha)\b/i, NOT = /\b(?:how|why|exam\w*|scholarship|prize|court|minister)\b|[^\x20-\x7e’‘“”–—₹]/i;
export async function readFundNews() {
  const places = [...new Set(all('SELECT city FROM centre WHERE city IS NOT NULL').map((c) => c.city.toLowerCase()))], from = inDays(-365);
  for (const p of await web.read(NEWS.feed)) {
    const title = p.title.replace(/<[^>]+>/g, '').replace(/&#8217;|&#039;/g, '’').replace(/&amp;|&#038;/g, '&').trim();
    if (p.date < from || !GIVES.test(title) || NOT.test(title) || !(FITS.test(title) || places.some((c) => title.toLowerCase().includes(c))) || get('SELECT 1 FROM lead WHERE source_url = ?', p.link)) continue;
    run("INSERT INTO lead(name, kind, why, points, source_url) VALUES (?, 'news', ?, 1, ?)", `“${title.slice(0, 200)}”`, `${NEWS.name} wrote on ${niceDate(p.date)}: “${title.slice(0, 200)}”`, p.link);
  }
}

// ---------- The company's own CSR page ----------
// A page that stopped naming our causes also loses its reason.
function keepPage(id, c) {
  keepCsr(id, c);
  const l = get('SELECT name, why FROM lead WHERE id = ?', id), reason = reasonOf(c);
  if (reason) return add('page', l.name, reason, { url: c.page });
  const left = l.why.split('\n').filter((w) => !KINDS.page[1].test(w));
  return left.length && run('UPDATE lead SET why = ?, points = ? WHERE id = ?', left.join('\n'), weigh(left), id).changes;
}
const newCompany = (name, c) => { add('page', name, reasonOf(c), { url: c.page }); keepCsr(leadNamed(name).id, c); };

// ---------- The government's CSR list ----------
// csr.gov.in may not be read by a program, so staff download the list once a year and drop it in. Columns are found by their names.
const COLUMN = { company: /^(?:name of (?:the )?)?company(?:['’]?s)?(?: name)?$/i, sector: /sector|development/i, spent: /spent|expenditure/i, place: /district/i, state: /\bstate/i, year: /\byear\b/i };
export function openCsrList(data) {
  let sheets;
  try { sheets = readTable(data); } catch { return null; } // not a table at all; the reader of the other files says so
  for (const { rows } of sheets) {
    const at = rows.slice(0, 15).findIndex((r) => r.some((c) => COLUMN.company.test(c.trim())) && r.some((c) => COLUMN.sector.test(c) || /\bcsr\b/i.test(c)));
    if (at < 0) continue;
    const col = Object.fromEntries(Object.entries(COLUMN).map(([k, re]) => [k, rows[at].findIndex((c) => re.test(c.trim()))])), unit = /\bcr/i.test(rows[at][col.spent]) ? 1e7 : /lakh/i.test(rows[at][col.spent]) ? 1e5 : 1;
    return rows.slice(at + 1).map((r) => ({ ...Object.fromEntries(Object.entries(col).map(([k, i]) => [k, i < 0 ? '' : String(r[i] ?? '').trim()])), paise: Math.round((Number(String(r[col.spent] ?? '').replace(/[,₹\s]/g, '')) || 0) * unit * 100) })).filter((r) => r.company);
  }
  return null;
}
const OUR_WORK = /educat|skill|vocational|livelihood|women|gender|health|malnutrition|hunger|child/i, spelled = (s) => s.toLowerCase().replace(/gurgaon|gurugram/, 'gurugram').replace(/bangalore|bengaluru/, 'bengaluru');
export function addCsrList(rows, by) {
  const places = [...new Set(all('SELECT city FROM centre WHERE city IS NOT NULL').map((c) => spelled(c.city)))], near = (r) => places.find((p) => spelled(r.place).includes(p) || (!r.place && spelled(r.state).includes(p)));
  const fit = rows.filter((r) => r.paise > 0 && OUR_WORK.test(r.sector) && near(r)), best = [...Map.groupBy(fit, (r) => key(r.company)).values()].map((l) => ({ name: l[0].company, paise: l.reduce((n, r) => n + r.paise, 0), place: l[0].place || l[0].state, sector: l[0].sector, year: l[0].year })).sort((a, b) => b.paise - a.paise).slice(0, 25);
  tx(() => { for (const c of best) add('csr', c.name.slice(0, 100), `Paid ${inr(c.paise)} for ${c.sector.toLowerCase().slice(0, 80)} in ${c.place}${c.year ? ` in ${c.year}` : ''}, according to the government’s CSR list.`); });
  audit(by, 'lead.csr_list', null, { rows: rows.length, companies: best.length });
  return best.length;
}

// Every night, and once at the start.
export async function findLeads() {
  tx(() => { fromPartners(); fromDonors(); knownCalls(); });
  if (Date.now() - new Date(setting('fundNewsRead') ?? 0) < 24 * 3600e3) return;
  saveSetting('fundNewsRead', new Date().toISOString());
  await readFundNews().catch((e) => console.warn('CSR news not read:', e.message));
  await readGrants();
  await readCompanies(keepPage, newCompany);
}

// ---------- Questions for staff ----------
const next = (l, status, days, by, text) => { run('UPDATE lead SET status = ?, next_on = ? WHERE id = ?', status, days ? inDays(days) : null, l.id); if (clean(text)) addNote({ leadId: l.id }, text, by); audit(by, 'lead.answer', `lead:${l.id}`, { status }); };
const AGAIN = 'I ask again in a week.', CHILDREN = 30, MONTHS = 12;
// What the giver names comes first, if we know its real cost.
const causeWithCost = (named = []) => [...named, ...setting('causes')].find((c) => realCost(c)), fileFor = (company, cause) => `/api/documents/proposal?${new URLSearchParams({ company, cause, children: CHILDREN, months: MONTHS })}`;
export const proposalFor = (giver, text = '') => { const cause = causeWithCost(matches(text).causes); return cause ? fileFor(giver, cause) : null; };
// An application was sent: from now on the giver is asked about like any company we wrote to.
export function applied(giver, call, by) {
  const why = `We applied for “${call}” on ${niceDate(istDay())}.`, known = leadNamed(giver);
  const id = known ? (run('UPDATE lead SET why = ? WHERE id = ?', `${known.why}\n${why}`, known.id), known.id) : Number(run("INSERT INTO lead(name, kind, why) VALUES (?, 'news', ?)", giver, why).lastInsertRowid);
  next({ id }, 'contacted', 30, by, why);
}
// The words of the e-mail. A person opens it, attaches the proposal and presses Send.
const letter = (company, c, cause) => ({ to: c.mail, subject: `${cause}: a proposal from ${ORG}`, text: `Dear CSR team of ${company},\n\n${c.quote ? `on your website you write: “${c.quote}” Our work is close to this.\n\n` : ''}${ORG} teaches children at ${get('SELECT count(*) AS n FROM centre').n} centres. The attached proposal shows what one child's month really costs us, and what happened at our centres lately.\n\nMay we call you next week?\n\n${ORG}` });
export function leadCard(id) {
  const l = get('SELECT * FROM lead WHERE id = ?', id), said = l && get('SELECT text, at FROM note WHERE lead_id = ? ORDER BY id DESC LIMIT 1', id);
  if (!l || l.status === 'won' || l.status === 'no') return null;
  const no = opt('no', 'Not for us', ({ text }, by) => { next(l, 'no', 0, by, text); return 'I will not ask about them again.'; }), card = (text, options, more = l.why.replaceAll('\n', ' ')) => ({ id: `lead:${id}`, text, more, url: l.source_url, options });
  if (l.name.startsWith('“')) return card('Is there a company in this news that we could ask?', [
    opt('name', 'Yes', ({ text }, by) => { if (!clean(text)) throw new UserError('Which company?'); add('news', clean(text, 100), l.why, { url: l.source_url }); run('DELETE FROM lead WHERE id = ?', id); audit(by, 'lead.answer', `lead:${id}`, { company: clean(text) }); return `${clean(text)} is on the list.`; }, { need: 'text', hint: 'Which company?' }), { ...no, label: 'No' }]);
  if (l.status === 'contacted') return card(`Did ${l.name} answer?`, [
    opt('talk', 'Yes, we are talking', ({ text }, by) => { next(l, 'contacted', 7, by, text); return `Noted. ${AGAIN}`; }, { need: 'text', long: true, hint: 'What did they say?' }),
    opt('quiet', 'Not yet', (_x, by) => { next(l, 'contacted', 7, by); return AGAIN; }),
    opt('won', 'Yes, they will give', ({ text }, by) => { next(l, 'won', 0, by, text); return 'Wonderful! When the money comes, I ask who it is from.'; }, { need: 'text', long: true, hint: 'How much, when, and for what?' }),
    opt('no', 'They said no', ({ text }, by) => { next(l, 'no', 0, by, text); return 'Noted.'; }, { need: 'text', hint: 'Why? It helps next time' })], said ? `Last note, ${niceDate(said.at)}: ${said.text}` : l.why.replaceAll('\n', ' '));
  const friend = l.donor_id && get('SELECT id, name FROM donor WHERE id = (SELECT coalesce(merged_into, id) FROM donor WHERE id = ?)', l.donor_id), csr = csrOf(id), cause = causeWithCost(csr?.causes);
  return card(`${l.name} could support ${ORG}. Shall we ask them?`, [
    // A person asks a person, in words staff have read. Only donors who agreed to requests, and not within 30 days of one.
    friend?.name && !whyNot(friend.id, 'appeal') && opt('friend', `Ask ${friend.name} to introduce us`, async ({ text }, by) => { await writeTo(friend.id, text, by); next(l, 'contacted', 7, by, 'Asked one of our donors there to introduce us'); return `Sent to ${friend.name}. ${AGAIN}`; }, { need: 'text', long: true, hint: `Your message to ${friend.name}`, value: `Namaste ${friend.name}, thank you for supporting ${ORG}. We would like to tell ${l.name} about our centres. Do you know who decides about CSR there, and could you introduce us?` }),
    cause && opt('make', 'Make the proposal', (_x, by) => { next(l, 'contacted', 7, by, `Proposal made: ${cause}, ${CHILDREN} children, ${MONTHS} months`); return { say: `The proposal for ${l.name} is made: ${CHILDREN} children for a year. Please read it before you send it${csr?.mail ? ` to ${csr.mail}, the address on their page` : ''}. I ask in a week what they said.`, file: fileFor(l.name, cause), ...(csr?.mail && { mail: letter(l.name, csr, cause) }) }; }, { more: `Word file with your real cost per child, for ${CHILDREN} children and a year` }),
    !siteOf(l) && opt('site', 'Read their CSR page', async ({ text }, by) => {
      const u = publicUrl(clean(text, 200) ?? '');
      if (!u) throw new UserError('Please write the address of their website, for example www.company.com');
      const c = await readCompany(u.href);
      if (!c.problem || c.refused) keepPage(id, c);
      audit(by, 'lead.site', `lead:${id}`, { site: c.site, problem: c.problem });
      return c.causes.length ? `${reasonOf(c)}${c.quote ? ` They write: “${c.quote}”` : ''} The proposal will answer this.` : c.problem ? `I could not read it: the website ${c.problem}.` : 'I read their page, but it names none of our causes.';
    }, { need: 'text', hint: 'The address of their website' }),
    opt('wrote', 'We are in contact already', ({ text }, by) => { next(l, 'contacted', 7, by, text); return `Noted. ${AGAIN}`; }, { need: 'text', long: true, hint: 'What was the last thing they said?' }),
    opt('month', 'Ask me in a month', (_x, by) => { next(l, 'new', 30, by); return 'I ask again in a month.'; }), no].filter(Boolean));
}
// Everybody whose day has come, and at most two new companies a day, so this never becomes a pile.
export function leadCards() {
  const today = istDay(), done = get("SELECT count(*) AS n FROM audit_log WHERE action = 'lead.answer' AND date(at, '+330 minutes') = ?", today).n;
  return [...all("SELECT id FROM lead WHERE status = 'contacted' AND next_on <= ? ORDER BY next_on LIMIT 10", today), ...(done < 2 ? all("SELECT id FROM lead WHERE status = 'new' AND (next_on IS NULL OR next_on <= ?) ORDER BY points DESC, id LIMIT 1", today) : [])].map((l) => leadCard(l.id));
}
// Companies that gave before: our records say what for and how much, the calendar says when, and the donation page what to ask for. One a day, and only a person sends it.
export function companyCards() {
  const today = istDay();
  if (get("SELECT 1 FROM audit_log WHERE action = 'company.answer' AND date(at, '+330 minutes') = ?", today)) return [];
  for (const d of all(`SELECT d.id, d.name, g.cause, sum(g.paise) AS paise, max(date(g.received_at, '+330 minutes')) AS last FROM received_donation g JOIN donor d ON d.id = g.donor_id
    WHERE d.type = 'corporate' AND d.name IS NOT NULL AND g.cause IS NOT NULL AND g.paise > 0 AND 'company:' || d.id NOT IN (SELECT card FROM later WHERE until > ?) GROUP BY d.id, g.cause ORDER BY sum(g.paise) DESC`, today)) {
    const day = dayFor(d.cause, 7, 60, true), offer = offerFor(d.cause, usually(d.id)), key = `company:${d.id}`;
    if (!day || !offer || donationsOf(d.id, inDays(-setting('rules').newDays)).length || whyNot(d.id, 'appeal')) continue;
    const done = (by, invited) => { putOff(key, 90); audit(by, 'company.answer', `donor:${d.id}`, { invited, cause: d.cause, day: day.name }); };
    return [{ id: key, text: `${d.name} gave ${inr(d.paise)} for ${d.cause}. ${dayLine(day)} Invite them to ${offer.text}?`, more: `Last donation: ${niceDate(d.last)}. Usually ${inr(usually(d.id))}. The way to give is from our donation page.`, options: [
      opt('send', 'Send the invitation', ({ text }, by) => { queue({ donorId: d.id, category: 'appeal', body: `${clean(text, 1000)}\n\n_Send STOP and we will not ask again._` }); done(by, true); return `On its way to ${d.name}.`; }, { need: 'text', long: true, hint: `Your message to ${d.name}`,
        value: `Namaste, thank you for the support of ${d.name} for ${d.cause}. ${dayLine(day)} Would you like to ${offer.text} at ${ORG}? We are happy to send you a proposal.` }),
      realCost(d.cause) && opt('make', 'Make a proposal first', () => ({ say: `The proposal for ${d.name} is made. Please read it before you send it.`, file: fileFor(d.name, d.cause) }), { stay: true }),
      opt('no', 'Not this time', (_x, by) => { done(by, false); return 'All right. I do not ask about them for three months.'; })].filter(Boolean) }];
  }
  return [];
}
// The whole list, for the People page.
export const allLeads = () => [...allGrants(), ...all("SELECT id, name, why, status, next_on, source_url FROM lead ORDER BY status = 'contacted' DESC, status = 'new' DESC, points DESC, id LIMIT 200")
  .map((l) => ({ ...l, card: leadCard(l.id), notes: all('SELECT text, by, at FROM note WHERE lead_id = ? ORDER BY id DESC LIMIT 20', l.id) }))];
