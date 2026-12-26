// Word documents and slides made from the records the app already has. All of them are drafts: staff read, change and send them.
import { all, get, setting, istDay, rootOf, donationsOf, DEMO, MINE } from './db.js';
import { inr, clean, UserError } from './payments.js';
import { niceDate } from './text.js';
import { spending, addUp, start, fundFlow, lastDay, donationState } from './ledger.js';
import { approvedMonths, donorsBehind, monthName, list, theCentre } from './notice.js';
import { cycleOf, cycleName, lastCycle, range, writeUp, quarterTexts, sources } from './reports.js';
import { photoFile } from './activities.js';
import { csrOf, centresIn } from './csr.js';
import { leadNamed } from './leads.js';
import { docx } from './docx.js';
import { pptx } from './pptx.js';

const ORG = process.env.ORG_NAME || 'UPAY', DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const file = (name, d) => ({ name: `${name}.docx`.replace(/[^\w ,.()-]/g, ''), type: DOCX, data: docx({ org: ORG, ...d, blocks: [...(DEMO ? [['note', DEMO]] : []), ...d.blocks] }) });
const sum = (rows, key = 'paise') => rows.reduce((n, r) => n + r[key], 0), site = () => (process.env.PUBLIC_URL?.startsWith('https://') ? process.env.PUBLIC_URL : null);
const fund = (wish) => ({ '': 'Where needed most', '-': 'Kept (corpus, membership)', '?': 'Purpose being checked' })[wish] ?? wish;
const RULE = 'All donations go into one bank account. In each fund the oldest donation is used first. Money given for one cause or centre never pays for another, and running costs are paid only from donations for where it is needed most.';

// ---------- The quarterly Donor Utilisation Report ----------
// What the reports to donors say about this quarter: one text for all centres, and the centres that have their own.
const told = (cycle) => { const parts = quarterTexts(cycle).filter((r) => r.status !== 'rejected' && !r.problems.flat().length); return { all: parts.find((r) => !r.centre_id) ?? null, centres: parts.filter((r) => r.centre_id) }; };
const quoted = (r, money = false) => r.sentences.filter((s) => money || !s.sources.every((id) => id < 0 && id > -10)).map((s) => { const from = r.facts.records.find((f) => s.sources.includes(f.id) && f.source_url); return ['li', from ? [`${s.text} `, { text: 'Read it', link: from.source_url }] : s.text]; });
export function utilisationReport(cycle) {
  const [q1, q2] = range(cycle), today = istDay(), from = q1 < start() ? start() : q1, end = lastDay(q2.slice(0, 7)), to = end < today ? end : today;
  if (from > to) throw new UserError(`The list of donations and expenses starts on ${niceDate(start())}. There is nothing for ${cycleName(cycle)}.`);
  const flow = fundFlow(from, to), spent = spending(from, to), total = sum(spent), used = sum(flow, 'used'), money = (n) => inr(n);
  const lines = get("SELECT count(*) AS n, count(DISTINCT file) AS files FROM expense WHERE status = 'counted' AND spent_on BETWEEN ? AND ?", from, to), people = donorsBehind(from, to), open = approvedMonths().map((m) => m.month).filter((m) => m >= from.slice(0, 7) && m <= to.slice(0, 7)).sort();
  const story = told(cycle), read = sources(cycle);
  const waiting = sum(flow.filter((f) => f.wish !== '-'), 'left'), cause = (c) => c ?? 'Running costs', centre = (c) => c ?? 'Head office and zone offices', head = (h) => h ?? 'No budget head';
  const table = (key, name, first, more = () => []) => ['table', { head: [first, ...more.head ?? [], 'Amount'], rows: addUp(spent.map((r) => ({ ...r, [key]: name(r[key]) })), key).map((r) => [r.name, ...more(r), money(r.paise)]), foot: ['Total', ...(more.head ?? []).map(() => ''), money(total)], widths: more.head ? [3, 4, 2] : [5, 2], numbers: more.head ? [more.right ? 1 : 2, 2] : [1] }];
  const labels = Object.assign((r) => [list(addUp(spent.filter((s) => cause(s.cause) === r.name), 'label').slice(0, 5).map((l) => l.name))], { head: ['What for'] });
  const children = Object.assign((r) => [spent.find((s) => centre(s.centre) === r.name)?.children?.toLocaleString('en-IN') ?? ''], { head: ['Children (from the website)'], right: true });
  return file(`${ORG} donor utilisation report ${cycleName(cycle)}`, {
    title: 'Donor Utilisation Report', subtitle: `${ORG}, ${from === q1 && to === end ? cycleName(cycle) : `${niceDate(from)} to ${niceDate(to)}`}`,
    blocks: [
      ['note', `Draft, made on ${niceDate(today)} from ${lines.n.toLocaleString('en-IN')} expense lines in ${lines.files} ${lines.files === 1 ? 'sheet' : 'sheets'}. Please check it before it is sent or published.${to === end ? '' : ' The quarter is not over yet.'}`],
      ['p', `Donors gave ${money(sum(flow, 'received'))} in this period. Donations worth ${money(used)} from ${people.toLocaleString('en-IN')} ${people === 1 ? 'donor' : 'donors'} were used. At the end, ${money(waiting)} was waiting for its turn.`],
      ...(story.all ? [['h1', 'What happened'], ...quoted(story.all)] : []),
      ...story.centres.flatMap((r) => [['h2', r.centre], ...quoted(r)]),
      ['h1', 'What came in and what was used'],
      ['table', { head: ['Given for', 'At the start', 'Came in', 'Used', 'Left at the end'], rows: flow.map((f) => [fund(f.wish), money(f.opening), money(f.received), money(f.used), money(f.left)]), foot: ['Total', ...['opening', 'received', 'used', 'left'].map((k) => money(sum(flow, k)))], widths: [3, 2, 2, 2, 2], numbers: [1, 2, 3, 4] }],
      ['note', `This list starts on ${niceDate(start())}. Money that came in before that day is not in it.`],
      ...(total ? [
        ['h1', 'What the money was used for'], table('cause', cause, 'Cause', labels),
        ['p', `The centres and offices spent ${money(total)}. Of this, ${money(used)} is matched to the donations above. ${total > used ? `The other ${money(total - used)} was paid from money received earlier or from other income.` : ''}`],
        ['h2', 'By budget head'], table('head', head, 'Budget head'), ['h2', 'By centre'], table('centre', centre, 'Centre', children),
      ] : [['p', 'No expense sheet has been imported for this period yet.']]),
      ['h1', 'How we count'], ['p', RULE], ...(read.length ? [['p', `This report was put together from ${list(read)}.`]] : []),
      ['p', [open.length ? `The lists for ${list(open.map(monthName))} are approved and public` : 'No month of this period is approved and public yet', ...(open.length && site() ? [' at ', { text: `${site().replace('https://', '')}/funds`, link: `${site()}/funds` }] : []), '. Every donor can see on a page of their own whether their donation was used.']],
      ['table', { head: ['Prepared by', 'Checked by the treasurer', 'Date'], rows: [[' ', ' ', ' ']] }],
    ],
  });
}

// ---------- The same quarter as slides, for partners and the board ----------
export function quarterSlides(cycle) {
  const [q1, q2] = range(cycle), to = lastDay(q2.slice(0, 7)), from = q1 < start() ? start() : q1, story = told(cycle), first = story.all ?? story.centres[0];
  if (!first) throw new UserError(`There are no facts for ${cycleName(cycle)} yet.`);
  const spent = from > to ? [] : spending(from, to), total = sum(spent), flow = from > to ? [] : fundFlow(from, to), people = from > to ? 0 : donorsBehind(from, to), causes = addUp(spent.map((r) => ({ ...r, cause: r.cause ?? 'Running costs' })), 'cause'), known = get('SELECT count(*) AS n, sum(children) AS children FROM centre WHERE children > 0'), pick = (r, max) => r.sentences.map((s) => s.text).filter((t) => t.length < 240).slice(0, max);
  const photos = story.centres.concat(story.all ?? []).flatMap((r) => r.facts.photos).map(photoFile).filter(Boolean), kept = first.facts.glance, n = (v) => v.toLocaleString('en-IN');
  const numbers = [known.children && [n(known.children), `children at ${known.n} centres`], kept['Activities recorded'] && [kept['Activities recorded'], 'classes and other activities reported'], sum(flow, 'received') && [inr(Math.round(sum(flow, 'received') / 100) * 100), 'came in from donors'], sum(flow, 'used') && [inr(Math.round(sum(flow, 'used') / 100) * 100), `of donations were used, from ${n(people)} donors`]].filter(Boolean);
  return { name: `${ORG} ${cycleName(cycle)}.pptx`.replace(/[^\w ,.()-]/g, ''), type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', data: pptx({ org: ORG, title: `${ORG}, ${cycleName(cycle)}`, foot: `${ORG}, ${cycleName(cycle)}${DEMO ? `. ${DEMO}` : ''}`, slides: [
    { title: cycleName(cycle), dark: true, text: [`What your donations did at ${ORG}`, ...(DEMO ? [DEMO] : [])], photo: photos[0] },
    ...(numbers.length ? [{ title: 'The quarter in numbers', numbers }] : []),
    { title: 'What happened', lines: pick(first, 4), photo: photos[1], note: `From ${list(sources(cycle))}.` },
    ...(story.centres.length > 1 ? [0, 4, 8].filter((i) => i < story.centres.length).map((i) => ({ title: 'From the centres', parts: story.centres.slice(i, i + 4).map((r) => [r.centre, pick(r, 2).join(' ').slice(0, 330)]) })) : []),
    ...(total ? [{ title: 'Where the money went', bars: causes.map((c) => [c.name, c.paise / causes[0].paise, inr(Math.round(c.paise / 100) * 100)]), note: `${inr(Math.round(total / 100) * 100)} in all, from the expense sheets of the centres and offices. ${n(people)} donors helped to pay it.` }] : []),
    { title: 'Thank you', dark: true, text: ['Every donor can see on a page of their own when their donation was used, where and for what.', ...(site() ? [`Give or follow the money: ${site().replace('https://', '')}`] : [])] },
  ] }) };
}

// ---------- What one donor's donations were used for, for a company's accountant ----------
export function statement(donorId) {
  const id = rootOf(Number(donorId) || 0);
  if (!id) throw new UserError('That donor was not found.');
  const d = get('SELECT name FROM donor WHERE id = ?', id), donations = donationsOf(id, istDay(Date.parse(start()) - 864e5)).map((g) => ({ ...g, state: donationState(g.id) })).filter((g) => g.state.day >= start());
  if (!donations.length) throw new UserError(`This donor has no donations since ${niceDate(start())}, when the list starts.`);
  const ids = JSON.stringify(donations.map((g) => g.id)), rows = all(`SELECT e.spent_on AS day, c.name AS centre, e.head, e.label, e.voucher, sum(u.paise) AS paise FROM used u JOIN expense e ON e.id = u.expense_id LEFT JOIN centre c ON c.id = e.centre_id
    WHERE u.donation_id IN (SELECT value FROM json_each(?)) GROUP BY e.id ORDER BY e.spent_on, e.id`, ids), used = sum(rows), given = sum(donations);
  const story = told(lastCycle()), places = new Set(donations.map((g) => g.centre_id).filter(Boolean)), news = [...story.centres.filter((r) => places.has(r.centre_id)), ...(places.size ? [] : [story.all])].filter(Boolean);
  return file(`${ORG} report for ${d.name ?? id}`, {
    title: 'What your support did', subtitle: `${ORG}, for ${d.name ?? `donor ${id}`}, ${niceDate(start())} to ${niceDate(istDay())}`,
    blocks: [
      ['note', 'Draft for the accountant. This is not a certificate. The accountant checks each line against its voucher first.'],
      ['p', `${inr(given)} received, ${inr(used)} used, ${inr(given - used)} not used yet.`],
      ...news.flatMap((r) => [['h1', `${r.centre ?? 'Our centres'}, ${cycleName(r.cycle)}`], ...quoted(r, true)]),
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

// ---------- The cash book ----------
// The finance rules ask for a daily log, a deposit record and a slip for every cash donation. One entry in the app makes all of them.
export function cashLog(month) {
  if (!/^20\d\d-(?:0[1-9]|1[0-2])$/.test(month)) throw new UserError('Please choose the month.');
  const from = `${month}-01`, to = lastDay(month), who = (g) => g.deposited_by ?? 'Not noted';
  const cash = all(`SELECT g.id, date(g.received_at, '+330 minutes') AS day, g.amount_paise AS paise, g.method, g.cause, g.receipt_no, g.gateway_id, g.deposited_by, g.status, g.note, r.name, c.name AS centre FROM donation g JOIN donor d ON d.id = g.donor_id JOIN donor r ON r.id = coalesce(d.merged_into, d.id) LEFT JOIN centre c ON c.id = g.centre_id
    WHERE g.channel = 'offline' AND g.method IN ('cash','cheque') AND g.status IN ('received','pending') AND date(g.received_at, '+330 minutes') <= ? ORDER BY g.received_at, g.id`, to);
  const line = (g) => { const ref = g.gateway_id?.replace(/#\d+$/, ''); return ref && get("SELECT id, txn_date AS day, amount_paise AS paise FROM raw_import WHERE status != 'duplicate' AND source IN ('bank','sms') AND (external_id = ? OR 'line ' || id = ?)", ref, ref); };
  const rows = cash.map((g) => ({ ...g, bank: line(g) })), mine = rows.filter((g) => g.day >= from), deposits = [...Map.groupBy(rows.filter((g) => g.bank && g.bank.day >= from && g.bank.day <= to), (g) => g.bank.id).values()], waiting = rows.filter((g) => g.status === 'pending' || (g.bank && g.bank.day > to));
  if (!mine.length && !deposits.length) throw new UserError(`No cash or cheque was noted in ${monthName(month)}.`);
  const place = (g) => (g.status === 'pending' ? `With ${who(g)}` : g.bank ? `In the bank, ${niceDate(g.bank.day)}` : g.receipt_no ? `Slip checked${g.note ? `: ${g.note.replace(/^Checked by staff: /, '')}` : ''}` : 'Before this app');
  return file(`${ORG} cash book ${month}`, {
    title: 'Cash book', subtitle: `${ORG}, ${monthName(month)}`,
    blocks: [
      ['p', `${inr(sum(mine))} in cash and cheques came in. ${inr(sum(deposits.map((d) => ({ paise: d[0].bank.paise }))))} was deposited. ${waiting.length ? `${inr(sum(waiting))} was still with volunteers at the end of the month.` : 'Nothing was left with volunteers at the end of the month.'}`],
      ['h1', 'Daily log'],
      ...(mine.length ? [['table', { head: ['Date', 'From', 'For', 'Collected by', 'Receipt', 'Where it is', 'Amount'], rows: mine.map((g) => [niceDate(g.day), g.name ?? 'Unknown', [g.cause, g.centre].filter(Boolean).join(', ') || 'Not given', who(g), g.receipt_no ?? '', place(g), inr(g.paise)]), foot: ['Total', '', '', '', '', '', inr(sum(mine))], widths: [4, 5, 5, 4, 4, 5, 3], numbers: [6] }]] : [['p', 'Nothing came in this month.']]),
      ['h1', 'Deposit record'],
      ...(deposits.length ? [['table', { head: ['In the bank', 'Deposited by', 'Donations', 'Received', 'Deposited', 'Note'], rows: deposits.map((d) => { const got = sum(d), put = d[0].bank.paise; return [niceDate(d[0].bank.day), who(d[0]), `${d.length}, from ${niceDate(d[0].day)}${d.length > 1 ? ` to ${niceDate(d.at(-1).day)}` : ''}`, inr(got), inr(put), got === put ? '' : `${inr(Math.abs(put - got))} ${put > got ? 'more' : 'less'} than received`]; }), foot: ['Total', '', '', inr(sum(deposits.flat())), inr(deposits.reduce((n, d) => n + d[0].bank.paise, 0)), ''], widths: [4, 4, 6, 3, 3, 5], numbers: [3, 4] }]] : [['p', 'Nothing was deposited this month.']]),
      ...(waiting.length ? [['h1', 'Still with volunteers'], ['table', { head: ['Who', 'Donations', 'Since', 'Amount'], rows: [...Map.groupBy(waiting, who)].map(([name, g]) => [name, String(g.length), niceDate(g[0].day), inr(sum(g))]), foot: ['Total', String(waiting.length), '', inr(sum(waiting))], widths: [5, 2, 3, 3], numbers: [1, 3] }]] : []),
      ['table', { head: ['Prepared by', 'Checked by the treasurer', 'Date'], rows: [[' ', ' ', ' ']] }],
    ],
  });
}

// ---------- Everything we know about one person, when they ask for it ----------
export function donorCopy(id) {
  const d = get('SELECT * FROM donor WHERE id = ?', id), two = [id, id], given = all(`SELECT * FROM donation WHERE donor_id ${MINE} AND status != 'void' ORDER BY received_at`, ...two), yes = (v) => v ?? 'Not saved';
  const messages = all(`SELECT direction, body, created_at AS at FROM message WHERE donor_id ${MINE} ORDER BY id`, ...two), notes = all(`SELECT text, at FROM note WHERE donor_id ${MINE} ORDER BY id`, ...two), said = all(`SELECT purpose, given_at, withdrawn_at, proof FROM consent WHERE donor_id ${MINE} ORDER BY id`, ...two);
  return file(`${ORG} data of ${d.name ?? `donor ${id}`}`, {
    title: 'What we know about you', subtitle: `${ORG}, for ${d.name ?? `donor ${id}`}, ${niceDate(istDay())}`,
    blocks: [
      ['p', 'You asked for a copy of your data. This is everything we have saved. You can ask us to correct or delete it.'],
      ['table', { head: ['What', 'Saved'], rows: [['Name', yes(d.name)], ['Phone', yes(d.phone && `+${d.phone}`)], ['Email', yes(d.email)], ['City', yes(d.city)], ['Address', yes(d.address)], ['PAN', d.pan_enc ? 'Saved in encrypted form, not printed here' : 'Not saved'], ['Birthday', d.birthday ? niceDate(d.birthday) : 'Not saved'], ['Member', d.member ? `Yes, ${d.member}` : 'No'], ['Known to us since', niceDate(d.created_at)]], widths: [2, 5] }],
      ['h1', 'What you allowed'], ...(said.length ? said.map((c) => ['li', `${{ updates: 'News about your donation', appeals: 'Requests for support' }[c.purpose] ?? c.purpose}: yes on ${niceDate(c.given_at)} (${c.proof})${c.withdrawn_at ? `, ended on ${niceDate(c.withdrawn_at)}` : ''}`]) : [['p', 'Nothing. We only send receipts.']]),
      ['h1', 'Your donations'], ...(given.length ? [['table', { head: ['Date', 'For', 'Paid by', 'Receipt', 'Amount'], rows: given.map((g) => [niceDate(g.received_at), g.cause ?? '', g.method, g.receipt_no ?? '', `${inr(g.amount_paise)}${g.refunded_paise ? `, ${inr(g.refunded_paise)} refunded` : ''}`]), widths: [3, 4, 2, 3, 3], numbers: [4] }]] : [['p', 'None.']]),
      ['h1', 'Messages'], ...(messages.length ? messages.map((m) => ['li', [{ text: `${niceDate(m.at)}, ${m.direction === 'in' ? 'you' : 'we'}: `, bold: true }, m.body]]) : [['p', 'None.']]),
      ...(notes.length ? [['h1', 'Notes our team made'], ...notes.map((n) => ['li', `${niceDate(n.at)}: ${n.text}`])] : []),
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
// What ties this giver to us: their own words, our centres where they work, and what happened there lately, each with its source.
function closeTo(company, cause, centre) {
  const lead = company && leadNamed(company), c = lead ? csrOf(lead.id) : null, near = c ? centresIn(c.places) : [], ids = centre ? [centre.id] : near.map((n) => n.id);
  const events = all(`SELECT a.summary, a.date, a.source_url, c.name AS centre, (SELECT id FROM media WHERE activity_id = a.id AND approved = 1 ORDER BY id LIMIT 1) AS photo FROM activity a LEFT JOIN centre c ON c.id = a.centre_id
    WHERE a.status = 'confirmed' AND a.concern IS NULL AND a.summary IS NOT NULL AND a.type != 'monthly report' AND a.date > ? AND (a.cause = ? OR a.centre_id IN (SELECT value FROM json_each(?)))
    ORDER BY a.centre_id IN (SELECT value FROM json_each(?)) DESC, a.source_url IS NULL, a.date DESC LIMIT 4`, istDay(Date.now() - 180 * 864e5), cause, JSON.stringify(ids), JSON.stringify(ids)), pic = events.find((e) => e.photo && photoFile(e.photo));
  return [
    ...(c?.quote ? [['h1', 'Why we write to you'], ['p', ['On your website you write: ', { text: `“${c.quote}”`, bold: true }, ' (', { text: c.site, link: c.page }, `, read on ${niceDate(c.read)})`]]] : []),
    ...(near.length ? [['p', `You name ${list(c.places)}. We have ${near.length === 1 ? 'a centre' : `${near.length} centres`} there: ${list(near.slice(0, 6).map((n) => `${n.name}${n.children ? ` (${n.children} children)` : ''}`))}.`]] : []),
    ...(events.length ? [['h1', 'What happened lately'], ...events.map((e) => ['li', [{ text: `${niceDate(e.date)}${e.centre ? `, ${e.centre}` : ''}: `, bold: true }, e.summary, ...(e.source_url ? [' ', { text: 'Source', link: e.source_url }] : [])]]), ...(pic ? [['photo', { data: photoFile(pic.photo), alt: pic.summary }]] : [])] : []),
  ];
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
      ...closeTo(forWhom, cause, centre),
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
