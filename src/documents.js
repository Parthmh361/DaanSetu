// Word documents made from the records the app already has. All of them are drafts: staff read, change and send them.
import { all, get, setting, istDay, rootOf, donationsOf, DEMO } from './db.js';
import { inr, clean, UserError } from './payments.js';
import { niceDate } from './text.js';
import { spending, addUp, start, fundFlow, lastDay, donationState } from './ledger.js';
import { approvedMonths, donorsBehind, monthName, dayName, list, theCentre } from './notice.js';
import { cycleOf, cycleName, range, writeUp } from './reports.js';
import { docx } from './docx.js';

const ORG = process.env.ORG_NAME || 'UPAY', DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const file = (name, d) => ({ name: `${name}.docx`.replace(/[^\w ,.()-]/g, ''), type: DOCX, data: docx({ org: ORG, ...d, blocks: [...(DEMO ? [['note', DEMO]] : []), ...d.blocks] }) });
const sum = (rows, key = 'paise') => rows.reduce((n, r) => n + r[key], 0), site = () => (process.env.PUBLIC_URL?.startsWith('https://') ? process.env.PUBLIC_URL : null);
const fund = (wish) => ({ '': 'Where needed most', '-': 'Kept (corpus, membership)', '?': 'Purpose being checked' })[wish] ?? wish;
const RULE = 'All donations go into one bank account. In each fund the oldest donation is used first. Money given for one cause or centre never pays for another, and running costs are paid only from donations for where it is needed most.';

// ---------- The quarterly Donor Utilisation Report ----------
export function utilisationReport(cycle) {
  const [q1, q2] = range(cycle), today = istDay(), from = q1 < start() ? start() : q1, end = lastDay(q2.slice(0, 7)), to = end < today ? end : today;
  if (from > to) throw new UserError(`The list of donations and expenses starts on ${niceDate(start())}. There is nothing for ${cycleName(cycle)}.`);
  const flow = fundFlow(from, to), spent = spending(from, to), total = sum(spent), used = sum(flow, 'used'), money = (n) => inr(n);
  const lines = get("SELECT count(*) AS n, count(DISTINCT file) AS files FROM expense WHERE status = 'counted' AND spent_on BETWEEN ? AND ?", from, to), people = donorsBehind(from, to), open = approvedMonths().map((m) => m.month).filter((m) => m >= from.slice(0, 7) && m <= to.slice(0, 7)).sort();
  const news = all("SELECT a.date, a.summary, a.source_url AS url, c.name AS centre FROM activity a LEFT JOIN centre c ON c.id = a.centre_id WHERE a.status = 'confirmed' AND a.concern IS NULL AND a.source_url IS NOT NULL AND a.date BETWEEN ? AND ? ORDER BY a.date", from, to);
  const waiting = sum(flow.filter((f) => f.wish !== '-'), 'left'), cause = (c) => c ?? 'Running costs', centre = (c) => c ?? 'Head office and zone offices', head = (h) => h ?? 'No budget head';
  const table = (key, name, first, more = () => []) => ['table', { head: [first, ...more.head ?? [], 'Amount'], rows: addUp(spent.map((r) => ({ ...r, [key]: name(r[key]) })), key).map((r) => [r.name, ...more(r), money(r.paise)]), foot: ['Total', ...(more.head ?? []).map(() => ''), money(total)], widths: more.head ? [3, 4, 2] : [5, 2], numbers: more.head ? [more.right ? 1 : 2, 2] : [1] }];
  const labels = Object.assign((r) => [list(addUp(spent.filter((s) => cause(s.cause) === r.name), 'label').slice(0, 5).map((l) => l.name))], { head: ['What for'] });
  const children = Object.assign((r) => [spent.find((s) => centre(s.centre) === r.name)?.children?.toLocaleString('en-IN') ?? ''], { head: ['Children (from the website)'], right: true });
  return file(`${ORG} donor utilisation report ${cycleName(cycle)}`, {
    title: 'Donor Utilisation Report', subtitle: `${ORG}, ${from === q1 && to === end ? cycleName(cycle) : `${niceDate(from)} to ${niceDate(to)}`}`,
    blocks: [
      ['note', `Draft, made on ${niceDate(today)} from ${lines.n.toLocaleString('en-IN')} expense lines in ${lines.files} ${lines.files === 1 ? 'sheet' : 'sheets'}. Please check it before it is sent or published.${to === end ? '' : ' The quarter is not over yet.'}`],
      ['p', `Donors gave ${money(sum(flow, 'received'))} in this period. Donations worth ${money(used)} from ${people.toLocaleString('en-IN')} ${people === 1 ? 'donor' : 'donors'} were used. At the end, ${money(waiting)} was waiting for its turn.`],
      ['h1', 'What came in and what was used'],
      ['table', { head: ['Given for', 'At the start', 'Came in', 'Used', 'Left at the end'], rows: flow.map((f) => [fund(f.wish), money(f.opening), money(f.received), money(f.used), money(f.left)]), foot: ['Total', ...['opening', 'received', 'used', 'left'].map((k) => money(sum(flow, k)))], widths: [3, 2, 2, 2, 2], numbers: [1, 2, 3, 4] }],
      ['note', `This list starts on ${niceDate(start())}. Money that came in before that day is not in it.`],
      ...(total ? [
        ['h1', 'What the money was used for'], table('cause', cause, 'Cause', labels),
        ['p', `The centres and offices spent ${money(total)}. Of this, ${money(used)} is matched to the donations above. ${total > used ? `The other ${money(total - used)} was paid from money received earlier or from other income.` : ''}`],
        ['h2', 'By budget head'], table('head', head, 'Budget head'), ['h2', 'By centre'], table('centre', centre, 'Centre', children),
      ] : [['p', 'No expense sheet has been imported for this period yet.']]),
      ...(news.length ? [['h1', 'News we published'], ...news.map((n) => ['li', [`${niceDate(n.date)}${n.centre ? `, ${n.centre}` : ''}: ${n.summary} `, { text: 'Read it', link: n.url }]])] : []),
      ['h1', 'How we count'], ['p', RULE],
      ['p', [open.length ? `The lists for ${list(open.map(monthName))} are approved and public` : 'No month of this period is approved and public yet', ...(open.length && site() ? [' at ', { text: `${site().replace('https://', '')}/funds`, link: `${site()}/funds` }] : []), '. Every donor can see on a page of their own whether their donation was used.']],
      ['table', { head: ['Prepared by', 'Checked by the treasurer', 'Date'], rows: [[' ', ' ', ' ']] }],
    ],
  });
}

// ---------- What one donor's donations were used for, for a company's accountant ----------
export function statement(donorId) {
  const id = rootOf(Number(donorId) || 0);
  if (!id) throw new UserError('That donor was not found.');
  const d = get('SELECT name FROM donor WHERE id = ?', id), donations = donationsOf(id, istDay(Date.parse(start()) - 864e5)).map((g) => ({ ...g, state: donationState(g.id) })).filter((g) => g.state.day >= start());
  if (!donations.length) throw new UserError(`This donor has no donations since ${niceDate(start())}, when the list starts.`);
  const ids = JSON.stringify(donations.map((g) => g.id)), rows = all(`SELECT e.spent_on AS day, c.name AS centre, e.head, e.label, e.voucher, sum(u.paise) AS paise FROM used u JOIN expense e ON e.id = u.expense_id LEFT JOIN centre c ON c.id = e.centre_id
    WHERE u.donation_id IN (SELECT value FROM json_each(?)) GROUP BY e.id ORDER BY e.spent_on, e.id`, ids), used = sum(rows), given = sum(donations);
  return file(`${ORG} statement of expenditure ${d.name ?? id}`, {
    title: 'Statement of expenditure', subtitle: `${ORG}, for ${d.name ?? `donor ${id}`}, ${niceDate(start())} to ${niceDate(istDay())}`,
    blocks: [
      ['note', 'Draft for the accountant. This is not a certificate. The accountant checks each line against its voucher first.'],
      ['p', `${inr(given)} received, ${inr(used)} used, ${inr(given - used)} not used yet.`],
      ['h1', 'Received'],
      ['table', { head: ['Date', 'Receipt', 'Given for', 'Amount', 'Used', 'Not used yet'], rows: donations.map((g) => [niceDate(g.received_at), get('SELECT receipt_no AS n FROM donation WHERE id = ?', g.id).n ?? '', `${fund(g.state.wish)}${g.state.centre ? `, ${g.state.centre}` : ''}`, inr(g.paise), inr(g.state.used), inr(g.paise - g.state.used)]), foot: ['Total', '', '', inr(given), inr(used), inr(given - used)], widths: [3, 3, 4, 3, 3, 3], numbers: [3, 4, 5] }],
      ...(rows.length ? [['h1', 'Used for'],
        ['table', { head: ['Budget head', 'Amount'], rows: addUp(rows.map((r) => ({ ...r, head: r.head ?? 'No budget head' })), 'head').map((h) => [h.name, inr(h.paise)]), foot: ['Total', inr(used)], widths: [5, 2], numbers: [1] }],
        ['h1', 'Every expense'],
        ['table', { head: ['Date', 'Centre', 'Budget head', 'What for', 'Voucher', 'Amount'], rows: rows.map((r) => [niceDate(r.day), r.centre ?? 'Office', r.head ?? '', r.label, r.voucher ?? '', inr(r.paise)]), foot: ['Total', '', '', '', '', inr(used)], widths: [5, 6, 8, 7, 5, 5], numbers: [5] }]] : []),
      ['h1', 'How the amounts were worked out'], ['p', RULE], ['p', 'Where several donations paid for one expense, only the part that belongs to this donor is listed.'],
    ],
  });
}

// ---------- A proposal with real costs ----------
// What one child's month really cost, from the last three finished months. Only centres whose children we know, and only months in which they sent a sheet.
export function realCost(cause, centreId = null) {
  const before = `${istDay().slice(0, 7)}-01`, rows = all(`SELECT substr(e.spent_on, 1, 7) AS month, e.centre_id AS centre, c.children, e.label, sum(e.amount_paise) AS paise FROM expense e JOIN centre c ON c.id = e.centre_id
    WHERE e.status = 'counted' AND e.cause = ? AND c.children > 0 AND e.spent_on >= date(?, '-3 months') AND e.spent_on < ? AND (? IS NULL OR c.id = ?) GROUP BY 1, 2, 4`, cause, before, before, centreId, centreId);
  if (!rows.length) return null;
  const childMonths = sum([...new Map(rows.map((r) => [`${r.month}|${r.centre}`, r])).values()], 'children');
  return { months: [...new Set(rows.map((r) => r.month))].sort(), centres: new Set(rows.map((r) => r.centre)).size, items: addUp(rows, 'label').map((i) => ({ name: i.name, paise: i.paise / childMonths })) };
}
export async function proposal({ cause, centreId, children, months, company }) {
  const n = Number(children), m = Number(months), centre = centreId ? get('SELECT * FROM centre WHERE id = ?', Number(centreId)) : null, forWhom = clean(company, 80);
  if (!setting('causes').includes(cause) || (centreId && !centre)) throw new UserError('Please choose the cause and the centre.');
  if (!(Number.isInteger(n) && n > 0 && n <= 10000 && Number.isInteger(m) && m > 0 && m <= 36)) throw new UserError('Please enter how many children, and 1 to 36 months.');
  const cost = realCost(cause, centre?.id ?? null);
  if (!cost) throw new UserError(`There is no expense sheet for ${cause}${centre ? ` at ${centre.name}` : ''} from the last three finished months, so there is no real cost to plan with.`);
  const plan = cost.items.map((i) => ({ ...i, total: Math.ceil((i.paise * n * m) / 10000) * 10000 })), total = sum(plan, 'total'), each = Math.round(sum(cost.items)); // each line is rounded up to a full hundred rupees
  const now = cycleOf(), last = cycleOf(new Date(Date.parse(`${range(now)[0]}T00:00:00Z`) - 864e5).toISOString().slice(0, 10));
  let story = null, period = null;
  for (const c of [last, now]) if (!story) { story = await writeUp(centre?.id ?? null, c, 'companies that may fund the work').catch((e) => { if (e instanceof UserError) return null; throw e; }); period = c; }
  const known = get("SELECT count(*) AS n, sum(children) AS children, max(read_on) AS day FROM centre WHERE children > 0"), facts = all('SELECT question, answer, source FROM fact WHERE verified_by IS NOT NULL ORDER BY id LIMIT 8'), where = centre ? theCentre(centre.name) : 'our centres';
  return file(`${ORG} proposal ${cause}${forWhom ? ` for ${forWhom}` : ''}`, {
    title: `${cause} for ${n.toLocaleString('en-IN')} children`, subtitle: `A proposal from ${ORG}${forWhom ? ` to ${forWhom}` : ''}, ${niceDate(istDay())}`,
    blocks: [
      ['note', 'Draft. Please read it, add what only you know about this company, and check every number.'],
      ['h1', 'What we ask for'], ['p', [{ text: inr(total), bold: true }, ` for ${n.toLocaleString('en-IN')} children at ${where}, for ${m} ${m === 1 ? 'month' : 'months'}. That is ${inr(Math.round(total / n / m / 100) * 100)} per child and month.`]],
      ['h1', 'The work today'], ...(known.n ? [['p', `${ORG} teaches ${known.children.toLocaleString('en-IN')} children at ${known.n} centres${known.day ? ` (as listed on our website on ${niceDate(known.day)})` : ''}.${centre?.children ? ` ${centre.children} of them come to ${where}.` : ''}`]] : []),
      ...(story ? [['p', story.sentences.map((s) => s.text).join(' ')], ['note', `From our records for ${cycleName(period)}.${story.writtenBy === 'AI' ? ' AI wrote these sentences; every number in them was checked against the records.' : ''}`]] : []),
      ['h1', 'What it costs'], ['p', `These are not estimates. They are what ${cost.centres === 1 && centre ? where : `${cost.centres} ${cost.centres === 1 ? 'centre' : 'centres'}`} really spent on ${cause} in ${list(cost.months.map(monthName))}, divided by the children there.`],
      ['table', { head: ['What for', 'Spent per child and month', `For ${n.toLocaleString('en-IN')} children, ${m} ${m === 1 ? 'month' : 'months'}`], rows: plan.map((i) => [i.name, inr(Math.round(i.paise)), inr(i.total)]), foot: ['Total', inr(each), inr(total)], widths: [4, 3, 3], numbers: [1, 2] }],
      ['h1', 'How you will know what your money did'],
      ['li', 'A web page for your donation that shows whether it is used, where, when and for what.'], ['li', 'A utilisation report every quarter: what came in, what was used and what is left.'], ['li', 'A statement of every expense with its voucher number, ready for your accountant.'],
      ...(facts.length ? [['h1', `About ${ORG}`], ...facts.map((f) => ['li', [{ text: `${f.question} `, bold: true }, `${f.answer} (${f.source})`]])] : []),
    ],
  });
}
