// Impact reports and appeals: the app writes one checked draft per centre and quarter, staff approve them once, then code makes them personal.
import { ideas, findIdeas, ideaPurpose, ideaPeople, ideaText, segmentOf } from './ideas.js';
import { all, get, run, tx, audit, setting, saveSetting, istDay, donationsOf, rootOf, MINE, DEMO } from './db.js';
import { numbers, checkSentence, possibleNames, niceDate } from './text.js';
import { writeStory, writeAppeal } from './ai.js';
import { photoFile, childNames } from './activities.js';
import { queue, sendSaved, whyNot } from './outbox.js';
import { sendReceipt, sendDue } from './chat.js';
import { wa, transport } from './whatsapp.js';
import { can } from './auth.js';
import { reportPdf } from './pdf.js';
import { inr, clean, UserError } from './payments.js';
import { spending, addUp, lastDay } from './ledger.js';
import { usedMessage, list, theCentre } from './notice.js';
import { knownNames } from './website.js';
import { keepSome, useless } from './proof.js';
import { usually, offerFor, dayFor, dayLine } from './offers.js';

const ORG = process.env.ORG_NAME || 'UPAY', NEEDED_MOST = /needed most/i;
export const cycleOf = (day = istDay()) => `${day.slice(0, 4)}-Q${Math.ceil(Number(day.slice(5, 7)) / 3)}`;
const parts = (cycle) => { const m = String(cycle).match(/^(\d{4})-Q([1-4])$/); if (!m) throw new UserError('Unknown report period.'); return [m[1], Number(m[2])]; };
export const cycleName = (cycle) => { const [y, q] = parts(cycle); return `${['January to March', 'April to June', 'July to September', 'October to December'][q - 1]} ${y}`; };
export const lastCycle = () => cycleOf(istDay(Date.parse(`${range(cycleOf())[0]}T00:00:00Z`) - 864e5)); // the quarter that ended last
export const range = (cycle) => { const [y, q] = parts(cycle), mm = (n) => String(n).padStart(2, '0'); return [`${y}-${mm(q * 3 - 2)}-01`, `${y}-${mm(q * 3)}-31`]; };

// Only confirmed records without an open concern can ever reach a donor.
function records(centreId, cycle) {
  return all(`SELECT a.id, a.date, a.type, a.child_count, a.cause, a.summary, a.raw_text, a.source_url, a.source, c.name AS centre FROM activity a LEFT JOIN centre c ON c.id = a.centre_id
    WHERE a.status = 'confirmed' AND a.concern IS NULL AND a.date BETWEEN ? AND ? AND (? IS NULL OR a.centre_id = ?) ORDER BY a.date DESC, a.id DESC`, ...range(cycle), centreId, centreId);
}
const MONEY = 'Money used', SUM = 'Added up', middle = (list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)], months = (cycle) => cycleName(cycle).replace(/ \d+$/, '');
export const MONTH = 'monthly report'; // a centre's report form on paper: one sentence for the whole month
// "From July to September, the Narsala centre reported …": many small updates in two sentences a donor likes to read. Every number is counted here, never by AI.
const several = (kind) => (/class$/.test(kind) ? `${kind}es` : kind.startsWith('distribution') ? kind.replace('distribution', 'distributions') : `${kind}s`), one = (kind) => `${/^[aeiou]/i.test(kind) ? 'an' : 'a'} ${kind}`;
function sumRecords(centreId, cycle, rows) {
  const own = rows.filter((r) => !r.source_url && r.type !== MONTH), days = (l) => new Set(l.map((r) => `${r.centre}|${r.date}`)).size, places = new Set(own.map((r) => r.centre)).size;
  if (days(own) < 4) return [];
  const usual = middle(own.map((r) => r.child_count).filter(Boolean)), kinds = [...Map.groupBy(own.filter((r) => !/class$/.test(r.type)), (r) => r.type)].map(([kind, l]) => [kind, days(l)]).sort((a, b) => b[1] - a[1]).slice(0, 4);
  return [
    `From ${months(cycle)}, ${centreId ? `${theCentre(own[0].centre)} reported classes and other activities on ${days(own)} days` : `${places === 1 ? 'one' : places} of our centres reported ${own.length} classes and other activities`}.${usual ? ` ${usual} children came on a usual day.` : ''}`,
    kinds.length && `Besides classes there ${kinds.length > 1 || kinds[0][1] > 1 ? 'were' : 'was'} ${list(kinds.map(([kind, n]) => (n < 2 ? one(kind) : centreId ? `${several(kind)} on ${n} days` : `${n} ${several(kind)}`)))}.`,
  ].filter(Boolean).map((summary, i) => ({ id: -11 - i, date: own[0].date, type: SUM, child_count: null, cause: null, centre: centreId ? own[0].centre : null, summary, raw_text: `Added up from ${own.length} updates of the ${places === 1 ? 'centre' : 'centres'}` }));
}
// What the expense sheets say the money went to: one record per cause, so nobody has to type it again. Amounts stay out of the sentences and go into the table.
function moneyRecords(centreId, cycle, rows) {
  const until = lastDay(range(cycle)[1].slice(0, 7)), today = istDay();
  return addUp(rows, 'cause').slice(0, 4).map(({ name }, i) => {
    const mine = rows.filter((r) => r.cause === name), centres = new Set(mine.map((r) => r.centre).filter(Boolean)).size;
    return { id: -1 - i, date: until < today ? until : today, type: MONEY, child_count: null, cause: name, centre: centreId ? mine[0].centre : null, raw_text: 'Added up from the expense sheets',
      summary: `From ${months(cycle)}, money for ${name} went to ${list(addUp(mine, 'label').slice(0, 3).map((l) => l.name))}${!centreId && centres > 1 ? ` at ${centres} centres` : ''}.` };
  });
}
// For each cause a donor can give for: every kind of activity, counted here, and what we published about it ourselves, word for word.
function byCause(centreId, cycle, rows) {
  const names = childNames(centreId, true), fine = (t) => t && !strange(t).length && !checkSentence(t, new Set(numbers(t).map((n) => n.value)), names, false, true).length;
  return Object.fromEntries([...Map.groupBy(rows.filter((r) => r.cause && r.type !== MONTH), (r) => r.cause)].map(([cause, l]) => {
    const kinds = [...Map.groupBy(l.filter((r) => !r.source_url), (r) => r.type)].sort((a, b) => b[1].length - a[1].length).map(([kind, k]) => (k.length < 2 ? one(kind) : `${k.length} ${several(kind)}`));
    return [cause, { counted: kinds.length ? `For ${cause}, ${centreId ? theCentre(l[0].centre) : 'our centres'} recorded ${list(kinds)} from ${months(cycle)}.` : null, news: l.filter((r) => r.source_url && fine(r.summary)).slice(0, 6).map((r) => ({ id: r.id, text: r.summary })) }];
  }));
}
function factsFor(centreId, cycle) {
  const rows = records(centreId, cycle), picked = [], spent = spending(...range(cycle), centreId).filter((r) => r.cause), money = moneyRecords(centreId, cycle, spent);
  picked.push(...rows.filter((r) => r.source_url).slice(0, 6)); // what the NGO has published itself must not be crowded out by hundreds of messages
  for (const r of rows) if (picked.length < 12 && !picked.some((p) => p.type === r.type && p.centre === r.centre)) picked.push(r); // then one of each kind
  for (const r of rows) if (picked.length < 12 && !picked.includes(r)) picked.push(r);
  const own = rows.filter((r) => r.type !== MONTH && !r.source_url), counts = own.map((r) => r.child_count).filter(Boolean), roll = get('SELECT sum(children) AS n FROM centre WHERE ? IS NULL OR id = ?', centreId, centreId).n;
  return {
    records: [...sumRecords(centreId, cycle, rows), ...picked.sort((a, b) => a.date.localeCompare(b.date)), ...money],
    causes: byCause(centreId, cycle, rows),
    glance: {
      ...(roll && { [centreId ? 'Children at this centre' : 'Children at our centres']: roll.toLocaleString('en-IN') }),
      ...(counts.length && { 'Activities recorded': own.length.toLocaleString('en-IN'), 'Different kinds of activity': String(new Set(own.map((r) => r.type)).size), 'Children on a usual day': String(middle(counts)) }),
      ...Object.fromEntries(addUp(spent, 'cause').map((c) => [`Spent on ${c.name}`, inr(Math.round(c.paise / 100) * 100)])),
    },
    photos: all(`SELECT m.id FROM media m JOIN activity a ON a.id = m.activity_id WHERE m.approved = 1 AND a.status = 'confirmed' AND a.concern IS NULL AND a.date BETWEEN ? AND ? AND (? IS NULL OR a.centre_id = ?) ORDER BY m.id DESC LIMIT 2`,
      ...range(cycle), centreId, centreId).map((r) => r.id),
  };
}

const DID = { meal: 'had a meal', 'health check-up': 'had a health check-up', 'distribution of supplies': 'received supplies' };
function plainSentence(r, withCentre) {
  if ([MONEY, SUM, MONTH].includes(r.type) || r.source_url) return r.summary; // already a full sentence, and a quote stays word for word
  const on = `On ${new Date(`${r.date}T06:30:00Z`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long' })}`; // the report's title already gives the year
  if (r.summary) return `${on}${withCentre ? ` at ${r.centre}` : ''}${/^(?:The|A|An|Our|We|Two|Three) /.test(r.summary) ? `, ${r.summary[0].toLowerCase()}${r.summary.slice(1)}` : `: ${r.summary}`}`;
  if (!r.child_count) return `${on} there was ${one(r.type)}${withCentre ? ` at ${r.centre}` : ''}.`;
  return `${on}, ${r.child_count} children ${withCentre ? `at ${r.centre} ` : ''}${DID[r.type] ?? `took part in ${one(r.type)}`}.`;
}

const strange = (text) => possibleNames(text, knownNames()); // words that may be somebody's name
// For each sentence, what is wrong with it. Nothing can be approved while any list is not empty.
export function problemsIn(sentences, facts, centreId) {
  const names = childNames(centreId, true);
  return sentences.map((s) => {
    const from = facts.records.filter((r) => s.sources?.includes(r.id));
    if (!from.length) return ['This sentence has no source record'];
    const allowed = new Set(from.flatMap((r) => [r.child_count, ...numbers(`${niceDate(r.date)} ${r.type} ${r.summary ?? ''} ${r.centre}`).map((n) => n.value)]));
    return checkSentence(s.text, allowed, names, false, from.some((r) => r.source_url && r.summary === s.text));
  });
}

// One quarter told in checked sentences: by AI if there is one, else put together from the records. reader: who it is for.
export async function writeUp(centreId, cycle, reader = 'donors', patient = false) {
  const centre = centreId ? get('SELECT * FROM centre WHERE id = ?', Number(centreId)) : null, id = centre?.id ?? null;
  if (centreId && !centre) throw new UserError('That centre was not found.');
  const facts = factsFor(id, cycle);
  if (!facts.records.length) throw new UserError(`${centre?.name ?? 'No centre'} has no expenses, news or updates for ${cycleName(cycle)}. Its donors get the organisation report instead.`);
  let sentences = null;
  for (let k = 0; k < 2 && !sentences; k++) { // the check may reject what the AI wrote; it gets one more try, then the plain template
    const story = await writeStory({ reader, centre: centre?.name ?? `the ${ORG} centres`, period: cycleName(cycle), records: facts.records.map((r) => ({ id: r.id, centre: r.centre, date: niceDate(r.date), activity: r.type, children: r.child_count, note: r.summary })) }, childNames(id), patient);
    if (!story) break;
    const wrong = [...problemsIn(story, facts, id).flat(), ...strange(story.map((s) => s.text).join('\n'))];
    if (wrong.length) audit('AI', 'report.rejected_by_check', `centre:${id}`, { cycle, wrong }); else sentences = story;
  }
  const writtenBy = sentences ? 'AI' : 'template';
  sentences ??= plainStory(facts, id);
  return { facts, sentences, writtenBy };
}
// Without AI: what was added up, then up to three records a reader likes best, then the money. A sentence with a possible name or another problem is left out.
function plainStory(facts, centreId) {
  const best = (r) => (r.source_url ? 4 : 0) + (r.summary ? 2 : 0) + (/class$/.test(r.type) ? 0 : 1), is = (type) => facts.records.filter((r) => r.type === type), single = facts.records.filter((r) => r.id > 0), top = [...single].sort((a, b) => best(b) - best(a)).filter((r, i, l) => r.source_url || l.findIndex((x) => x.type === r.type) === i).slice(0, 3); // one of each kind
  const story = [...is(SUM), ...single.filter((r) => top.includes(r)), ...is(MONEY).slice(0, 2)].map((r) => ({ text: plainSentence(r, !centreId), sources: [r.id] })), wrong = problemsIn(story, facts, centreId), good = story.filter((s, i) => !wrong[i].length && !strange(s.text).length);
  return good.length ? good : story;
}
export async function draftReport(centreId, cycle, by, patient = false) {
  const id = Number(centreId) || null;
  if (get("SELECT 1 FROM report WHERE kind = 'story' AND centre_id IS ? AND cycle = ? AND status = 'approved'", id, cycle)) throw new UserError('This report was already approved. Send a correction if something in it is wrong.');
  const { facts, sentences, writtenBy } = await writeUp(id, cycle, 'donors', patient);
  return tx(() => {
    run("UPDATE report SET status = 'rejected', note = 'Replaced by a new draft' WHERE kind = 'story' AND centre_id IS ? AND cycle = ? AND status = 'draft'", id, cycle);
    const reportId = Number(run("INSERT INTO report(kind, centre_id, cycle, sentences, facts, written_by) VALUES ('story',?,?,?,?,?)", id, cycle, JSON.stringify(sentences), JSON.stringify(facts), writtenBy).lastInsertRowid);
    audit(by, 'report.draft', `report:${reportId}`, { centre: id, cycle, writtenBy });
    return reportId;
  });
}

// ---------- The quarter: written by itself, approved once ----------
const latest = (centreId, cycle) => get("SELECT id, status, facts FROM report WHERE kind = 'story' AND centre_id IS ? AND cycle = ? ORDER BY id DESC LIMIT 1", centreId, cycle), YEAR = () => istDay(Date.now() - 365 * 864e5);
// Runs every hour and after new facts came in: a text for each centre that has donors of its own and something to tell, and one for all centres. Words that staff changed, and texts they decided about, stay as they are.
export async function prepareQuarter(cycle = lastCycle(), patient = true) {
  for (const id of [...all('SELECT DISTINCT centre_id AS id FROM received_donation WHERE centre_id IS NOT NULL AND received_at > ?', YEAR()).map((c) => c.id), null]) {
    const facts = factsFor(id, cycle), now = latest(id, cycle);
    if (!facts.records.some((r) => !id || r.type !== MONEY) || now?.status === 'approved' || (now && (now.facts === JSON.stringify(facts) || (now.status === 'draft' && get("SELECT 1 FROM audit_log WHERE action = 'report.edit' AND target = ?", `report:${now.id}`))))) continue;
    await draftReport(id, cycle, 'DaanSetu', patient);
  }
}
// The newest text of each centre in one quarter. The one for all centres comes last: it is for everybody who is left.
export const quarterTexts = (cycle) => all("SELECT max(id) AS id FROM report WHERE kind = 'story' AND cycle = ? GROUP BY centre_id", cycle).map((x) => getReport(x.id)).sort((a, b) => (a.centre_id === null) - (b.centre_id === null) || a.centre.localeCompare(b.centre));
// The same, and for each draft the donors who would get it. Nobody gets two.
export function quarterParts(cycle) {
  const parts = quarterTexts(cycle), got = new Set();
  for (const r of parts) { r.to = r.status === 'draft' ? audience(r).filter((d) => !got.has(d)) : []; r.to.forEach((d) => got.add(d)); }
  return parts;
}
export const sendable = (r) => r.status === 'draft' && !r.problems.flat().length;
export function sendQuarter(cycle, by, only = null) {
  const parts = quarterParts(cycle).filter((r) => sendable(r) && (!only || only.includes(r.id)));
  if (!parts.length) throw new UserError('This report was sent already.');
  return parts.reduce((n, r) => n + decideReport(r.id, { approve: true, namesChecked: true, to: r.to }, by).queued, 0); // who is waiting for the text of their own centre does not get the general one
}
// Where the facts of a quarter came from, in plain numbers.
export function sources(cycle) {
  const n = (sql) => get(`SELECT count(*) AS n FROM activity WHERE status = 'confirmed' AND date BETWEEN ? AND ? AND ${sql}`, ...range(cycle)).n, sheets = get("SELECT count(*) AS n FROM expense WHERE status = 'counted' AND spent_on BETWEEN ? AND ?", ...range(cycle)).n;
  return [[n("source_url IS NOT NULL AND source_url NOT LIKE '%instagram.com/%'"), 'sentence on our website', 'sentences on our website'], [n("source_url LIKE '%instagram.com/%'"), 'sentence on our Instagram', 'sentences on our Instagram'], [n("source LIKE 'WhatsApp group%'"), 'message in the centres’ WhatsApp groups', 'messages in the centres’ WhatsApp groups'], [n('source IS NULL AND source_url IS NULL'), 'update from a coordinator', 'updates from coordinators'],
    [n(`type = '${MONTH}'`), 'monthly report on paper', 'monthly reports on paper'], [sheets, 'line in the expense sheets', 'lines in the expense sheets']].filter(([k]) => k).map(([k, single, more]) => `${k.toLocaleString('en-IN')} ${k === 1 ? single : more}`);
}

export const PURPOSE = {
  ask: { name: 'Gentle ask', situation: 'they usually give again by now, and they received a report from a centre recently', text: 'Some time has passed since you last gave for {cause}. If you are able to give again, it would help the work at our centres go on.' },
  winback: { name: 'Welcome back', situation: 'they gave in the past but not in the last year', text: 'You supported {cause} with us in the past, and we have not forgotten it. If you would like to give again, you are very welcome.' },
  second: { name: 'Second donation', situation: 'they gave once, some months ago, and have read a report about the work since then', text: 'Some time ago you gave for {cause} for the first time, and you have read what happened since. If you would like to be part of it once more, you are very welcome.' },
  autopay: { name: 'Monthly giving', situation: 'they gave more than once this year; invite them to give a small amount every month, with a reminder here on the day, by replying "monthly"', text: 'You have given for {cause} more than once this year. If it suits you, you can also give a small amount every month, and we remind you here on the day. Reply *monthly* if you like that.' },
};
const purposeOf = (segment) => PURPOSE[segment] ?? (segment?.startsWith('[') ? ideaPurpose(segment) : undefined);
export const purposeName = (segment) => purposeOf(segment).name;
// One text for everybody in a group; code puts each donor's own cause in the place of {cause}.
export async function draftAppeal(purpose, by, idea) {
  const p = purposeOf(purpose);
  if (!p) throw new UserError('Choose who to write to.');
  const open = get("SELECT id FROM report WHERE kind = 'appeal' AND segment = ? AND status = 'draft'", purpose)?.id;
  if (open) return open;
  const last = get("SELECT sentences FROM report WHERE kind = 'story' AND status = 'approved' ORDER BY id DESC LIMIT 1");
  const written = p.situation && await writeAppeal({ situation: p.situation, story: last ? JSON.parse(last.sentences).slice(0, 2).map((s) => s.text).join(' ') : null });
  const ok = written?.split('{cause}').length === 2 && !checkSentence(written, new Set(), childNames(null, true), true).length && written.split(/\s+/).length <= 80;
  const id = Number(run("INSERT INTO report(kind, segment, sentences, facts, written_by) VALUES ('appeal',?,?,?,?)", purpose, JSON.stringify([{ text: ok ? written : p.text, sources: [] }]), JSON.stringify({ records: [], ...(idea && ideaText(idea)) }), ok ? 'AI' : 'template').lastInsertRowid);
  audit(by, 'appeal.draft', `report:${id}`, { purpose });
  return id;
}

// Every night: a draft for each group of donors whose turn it is, unless they were asked about in the last 30 days. Staff only say yes or no.
export async function prepareAppeals() {
  run("UPDATE report SET status = 'rejected', note = 'Not sent within 30 days' WHERE kind = 'appeal' AND status = 'draft' AND created_at < datetime('now', '-30 days')"); // stopped or never answered: it must not block the next one
  for (const purpose of Object.keys(PURPOSE)) {
    if (!useless(purpose) && !get("SELECT 1 FROM report WHERE kind = 'appeal' AND segment = ? AND created_at > datetime('now', '-30 days')", purpose) && audience({ kind: 'appeal', segment: purpose }).length > 4) await draftAppeal(purpose, 'DaanSetu');
  }
  // One idea from our own records at a time; the same one not again for three months.
  findIdeas();
  if (get("SELECT 1 FROM report WHERE kind = 'appeal' AND segment LIKE '[%' AND (status = 'draft' OR created_at > datetime('now', '-30 days'))")) return;
  for (const idea of ideas().found) {
    const segment = segmentOf(idea);
    if (!useless(segment) && !get("SELECT 1 FROM report WHERE segment = ? AND created_at > datetime('now', '-90 days')", segment) && audience({ kind: 'appeal', segment }).length > 4) return draftAppeal(segment, 'DaanSetu', idea);
  }
}

export function getReport(id) {
  const r = get('SELECT r.*, c.name AS centre FROM report r LEFT JOIN centre c ON c.id = r.centre_id WHERE r.id = ?', Number(id));
  if (!r) throw new UserError('That report was not found.');
  const sentences = JSON.parse(r.sentences), facts = JSON.parse(r.facts), appeal = r.kind === 'appeal';
  if (r.kind === 'used') throw new UserError('That report was not found.');
  return {
    ...r, sentences, facts, title: appeal ? purposeName(r.segment) : `${r.centre ?? 'All centres'}, ${cycleName(r.cycle)}`,
    problems: appeal ? sentences.map((s) => checkSentence(s.text, new Set(), childNames(null, true), true)) : problemsIn(sentences, facts, r.centre_id),
    names: strange(sentences.map((s) => s.text).join(' ')),
    messages: Object.fromEntries(all('SELECT status, count(*) AS n FROM message WHERE report_id = ? GROUP BY status', r.id).map((m) => [m.status, m.n])),
  };
}

export function editReport(id, sentences, by) {
  const r = getReport(id), known = new Set(r.facts.records.map((x) => x.id));
  if (r.status !== 'draft') throw new UserError('Only a draft can be changed.');
  const next = (Array.isArray(sentences) ? sentences : []).map((s) => ({ text: clean(s?.text, 600), sources: (s?.sources ?? []).map(Number).filter((x) => known.has(x)) })).filter((s) => s.text);
  if (!next.length) throw new UserError('The text cannot be empty.');
  // What staff took out must not come back through the list of the donor's cause.
  const kept = new Set(next.flatMap((s) => s.sources)), out = new Set(r.sentences.flatMap((s) => s.sources).filter((x) => !kept.has(x)));
  for (const c of Object.values(r.facts.causes ?? {})) c.news = c.news.filter((n) => !out.has(n.id));
  run('UPDATE report SET sentences = ?, facts = ? WHERE id = ?', JSON.stringify(next), JSON.stringify(r.facts), r.id);
  audit(by, 'report.edit', `report:${r.id}`, { before: r.sentences.map((s) => s.text), after: next.map((s) => s.text) });
}

const ONCE = ['second', 'autopay'], askedFor = (id, segment) => !!get(`SELECT 1 FROM message m JOIN report r ON r.id = m.report_id WHERE m.donor_id ${MINE} AND r.segment = ? AND m.status NOT IN ('failed','skipped')`, id, id, segment);
// Who gets it: agreed, gave in the last year, and has no report for this quarter yet. Who gave for one centre reads about that centre, everybody else about all of them.
export function audience(r) {
  if (r.kind === 'appeal' && r.segment.startsWith('[')) return ideaPeople(r.segment).filter((id) => !whyNot(id, 'appeal'));
  if (r.kind === 'appeal') {
    return all("SELECT s.donor_id FROM score s WHERE s.action = ? AND EXISTS (SELECT 1 FROM consent WHERE donor_id = s.donor_id AND purpose = 'appeals' AND withdrawn_at IS NULL)", r.segment).map((x) => x.donor_id).filter((id) => !(ONCE.includes(r.segment) && askedFor(id, r.segment)) && !whyNot(id, 'appeal'));
  }
  return all(`SELECT g.donor_id FROM received_donation g JOIN donor d ON d.id = g.donor_id WHERE g.received_at > ? AND date(g.received_at) <= ? AND d.opted_out_at IS NULL
      AND (? IS NULL OR g.centre_id = ?)
      AND EXISTS (SELECT 1 FROM consent WHERE donor_id = g.donor_id AND purpose = 'updates' AND withdrawn_at IS NULL)
      AND g.donor_id NOT IN (SELECT coalesce(x.merged_into, x.id) FROM message m JOIN donor x ON x.id = m.donor_id WHERE m.cycle = ? AND m.status NOT IN ('failed','skipped')) GROUP BY g.donor_id ORDER BY max(g.received_at) DESC`, // who gave last hears first
    YEAR(), range(r.cycle)[1], r.centre_id, r.centre_id, r.cycle).map((x) => x.donor_id).filter((id) => !whyNot(id, 'update'));
}

const appealText = (r, donorId) => r.sentences.map((s) => s.text).join(' ').replaceAll('{cause}', lastCause(donorId));
// Their own usual amount, as a help and never as a demand. Written by code, so AI never sees it.
const usual = (donorId) => { const n = donationsOf(donorId).length; return !n ? '' : n === 1 ? `\n\nLast time you gave ${inr(usually(donorId))}. Any amount helps.` : `\n\nYou usually give about ${inr(usually(donorId))}. Any amount helps.`; };
// An invitation to a group: what fits this person from the donation page, and the next day that fits it. It never mentions the group.
function fitting(r, donorId) {
  if (!r.segment.startsWith('[')) return '';
  const cause = JSON.parse(r.segment)[3] ?? lastCause(donorId), offer = offerFor(cause, usually(donorId)), day = dayFor(cause, 0, 45), line = [day && dayLine(day), offer && `One way to help: ${offer.text}.`].filter(Boolean).join(' ');
  return line && `\n\n${line}`;
}
const lastCause = (donorId) => { const c = donationsOf(donorId).at(-1)?.cause; return c && !NEEDED_MOST.test(c) ? c : 'our centres'; };
export const donateLink = () => (process.env.PUBLIC_URL?.startsWith('https://') ? process.env.PUBLIC_URL : wa.number ? `https://wa.me/${wa.number}?text=Donate` : null);
// What a donor gave in the year before today, up to the end of the report's quarter: a later donation cannot have supported what the report tells.
const givenBefore = (r, donorId) => donationsOf(donorId, YEAR()).filter((g) => g.received_at.slice(0, 10) <= range(r.cycle)[1]);
// Everything from the quarter for the causes this donor gave for. Without such a cause, or without news for it, the whole story.
function storyFor(r, causes) {
  const mine = causes.map((c) => r.facts.causes?.[c]).filter(Boolean), of = new Map(r.facts.records.map((x) => [x.id, x.cause]));
  const own = r.sentences.filter((s) => s.sources?.length && s.sources.every((x) => causes.includes(of.get(x)))).map((s) => s.text);
  const story = [...new Set([...mine.map((c) => c.counted).filter(Boolean), ...own, ...mine.flatMap((c) => c.news.map((n) => n.text))])];
  return story.length ? story : r.sentences.map((s) => s.text);
}
// The donor's own lines are written here by code, never by AI: name, amount, date, cause and centre.
export function personal(r, donorId) {
  const d = get('SELECT * FROM donor WHERE id = ?', donorId), hello = `Namaste${d.name && !(d.anonymous && d.name === 'Anonymous') ? ` ${d.name}` : ''},`;
  if (r.kind === 'appeal') return { body: `${hello}\n\n${appealText(r, donorId)}${fitting(r, donorId)}${r.segment === 'autopay' ? '' : usual(donorId)}${donateLink() && r.segment !== 'autopay' ? `\n\nTo give: ${donateLink()}` : ''}\n\n_Send STOP and we will not ask again._`, name: d.name };
  const donations = givenBefore(r, donorId);
  const here = donations.filter((g) => g.centre_id !== null && g.centre_id === r.centre_id), mine = here.length ? here : donations, last = mine.at(-1), total = mine.reduce((n, g) => n + g.paise, 0);
  const causes = [...new Set(mine.map((g) => g.cause).filter((c) => c && !NEEDED_MOST.test(c)))], centre = r.centre ? (/cent(re|er)\b/i.test(r.centre) ? r.centre : `${r.centre} centre`) : null;
  // "Supported" is all we may claim: donations are pooled, so no amount is tied to a child or a class.
  const what = here.length ? `the ${centre}` : causes.length ? `${causes.join(' and ')} at ${ORG}` : `the work of ${ORG}`;
  const donationLine = `${mine.length > 1 ? `Your ${mine.length} donations since ${niceDate(mine[0].received_at)}, ${inr(total)} in total,` : `Your donation of ${inr(last?.paise ?? 0)} on ${niceDate(last?.received_at ?? istDay())}`} supported ${what}.`
    + (last?.dedication ? ` You gave "${last.dedication}".` : '');
  const story = storyFor(r, causes), end = `Thank you for being part of this.\n\n_You get this because you agreed to news from us. Send STOP to end it._`;
  let used = story.length;
  const body = () => `${hello}\n\n${donationLine}\n\n${story.slice(0, used).join(' ')}${used < story.length ? ' The full report is in the PDF.' : ''}\n\n${end}`;
  while (body().length > 1000 && used > 1) used--; // WhatsApp allows 1,024 characters under a document
  return { body: body(), hello, donationLine, story, name: d.name, what, title: here.length ? `Your donation supported the ${centre}` : centre ? `News from the ${centre}` : `News from ${ORG}` };
}

// The newest approved report that fits this donor: one they were sent, or else the one for all centres. Null when nothing they gave falls into its time.
export function latestReport(donorId) {
  const row = get(`SELECT r.id FROM report r WHERE r.kind = 'story' AND r.status = 'approved' AND (r.centre_id IS NULL OR EXISTS (SELECT 1 FROM message m WHERE m.report_id = r.id AND m.cycle IS NOT NULL AND m.donor_id ${MINE} AND m.status NOT IN ('failed','skipped')))
    ORDER BY r.cycle DESC, r.centre_id IS NULL, r.id DESC LIMIT 1`, donorId, donorId), r = row && getReport(row.id);
  return r && givenBefore(r, donorId).length ? r : null;
}
// The approved quarter as a PDF for the team, by WhatsApp, once to everybody who may approve. Nothing in it names a donor.
export async function teamReport(now = Date.now()) {
  const hour = new Date(now + 330 * 60e3).getUTCHours(), last = get("SELECT id FROM report WHERE kind = 'story' AND status = 'approved' AND centre_id IS NULL AND decided_at > datetime('now', '-14 days') ORDER BY cycle DESC, id DESC LIMIT 1");
  if (!last || hour < 9 || hour > 17) return 0;
  const kept = setting('teamReport'), done = kept?.report === last.id ? kept.to : [], team = all('SELECT * FROM staff WHERE active = 1 AND phone IS NOT NULL').filter((s) => can(s, 'approve') && !done.includes(s.phone));
  if (!team.length) return 0;
  const r = getReport(last.id), came = get('SELECT count(DISTINCT donor_id) AS n, coalesce(sum(paise), 0) AS paise FROM received_donation WHERE date(received_at) BETWEEN ? AND ?', ...range(r.cycle)), name = cycleName(r.cycle);
  const got = `${came.n.toLocaleString('en-IN')} ${came.n === 1 ? 'donor' : 'donors'} gave ${inr(came.paise)} from ${name}.`;
  const file = { name: `${ORG} team report ${r.cycle}.pdf`.replace(/[^\w .-]/g, ''), data: await reportPdf({ org: ORG, title: 'Quarterly report for the team', period: name, greeting: 'All centres', donationLine: got, story: r.sentences.map((s) => s.text), glance: r.facts.glance, photos: r.facts.photos.map(photoFile).filter(Boolean),
    note: 'Put together by the app from what the centres and the website recorded. The Word file with all tables is on the page Reports.', footer: `${ORG}${DEMO ? `. ${DEMO}` : ''}` }) };
  let sent = 0;
  for (const s of team) {
    try { await transport.send({ phone: s.phone, open: false }, { text: `Namaste ${s.name}, the report for ${name} is on its way to the donors. This copy is for you.\n\n${got}`, file, template: { name: 'team_report', values: [s.name, name] } }); } catch (e) { console.error('Team report not sent:', e.message); continue; } // tried again in an hour
    done.push(s.phone);
    saveSetting('teamReport', { report: last.id, to: done });
    sent++;
  }
  return sent;
}

export async function personalPdf(r, donorId) {
  const p = personal(r, donorId), photos = r.facts.photos.map(photoFile).filter(Boolean);
  return {
    name: `${ORG} report ${r.cycle}.pdf`.replace(/[^\w .-]/g, ''),
    data: await reportPdf({
      org: ORG, title: p.title, period: cycleName(r.cycle), greeting: p.hello, donationLine: p.donationLine, story: p.story, glance: r.facts.glance, photos,
      note: 'All donations go into a common account. This report shows what the centre recorded, not what one donation paid for.', footer: `${ORG}${process.env.ORG_ADDRESS ? `, ${process.env.ORG_ADDRESS}` : ''}. This is not a tax receipt.${DEMO ? ` ${DEMO}` : ''}`,
    }),
  };
}

export function decideReport(id, { approve, note, namesChecked, to }, by) {
  const r = getReport(id);
  if (r.status !== 'draft') throw new UserError('This was already decided.');
  if (approve) {
    if (r.problems.flat().length) throw new UserError(`Please fix this first: ${r.problems.flat()[0]}`);
    if (r.names.length && !namesChecked) throw new UserError(`Please check that these are not children's names: ${r.names.join(', ')}`);
  } else if (!clean(note)) throw new UserError('Please say what is wrong, so the next draft can be better.');
  return tx(() => {
    run("UPDATE report SET status = ?, decided_by = ?, decided_at = datetime('now'), note = ? WHERE id = ?", approve ? 'approved' : 'rejected', by, clean(note, 300), r.id);
    const all = approve ? to ?? audience(r) : [], ids = r.kind === 'appeal' ? keepSome(r.id, all) : all; // reports go to everybody; only requests are tested
    for (const donorId of ids) queue({ donorId, category: r.kind === 'appeal' ? 'appeal' : 'update', body: personal(r, donorId).body, reportId: r.id, cycle: r.cycle });
    audit(by, approve ? 'report.approve' : 'report.reject', `report:${r.id}`, { queued: ids.length, note, ...(all.length > ids.length && { notAsked: all.length - ids.length }) });
    return { queued: ids.length };
  });
}

export const pauseReport = (id, on, by) => { audit(by, on ? 'report.pause' : 'report.resume', `report:${id}`); return run('UPDATE message SET status = ? WHERE report_id = ? AND status = ?', on ? 'paused' : 'queued', Number(id), on ? 'queued' : 'paused').changes; };
// A wrong report went out: stop the rest, tell those who already have it, and make room for a new draft for the others.
export function correctReport(id, text, by) {
  const note = clean(text, 600), r = getReport(id);
  if (r.kind !== 'story' || r.status !== 'approved') throw new UserError('Only an approved report can be corrected.');
  if (!note) throw new UserError('Please write the correction.');
  return tx(() => {
    run("UPDATE message SET status = 'skipped', detail = 'The report was withdrawn' WHERE report_id = ? AND status IN ('queued','paused')", r.id);
    run("UPDATE report SET status = 'rejected', note = ? WHERE id = ?", `Withdrawn: ${note}`, r.id);
    const got = all("SELECT DISTINCT donor_id FROM message WHERE report_id = ? AND cycle IS NOT NULL AND status IN ('sending','sent','delivered','read','simulated')", r.id);
    for (const { donor_id } of got) queue({ donorId: donor_id, category: 'update', body: `A correction to our last report: ${note}\n\nWe are sorry for the mistake.`, reportId: Number(id) });
    audit(by, 'report.correct', `report:${id}`, { note, told: got.length });
    return got.length;
  });
}

// Sends one waiting message and says how it went. Called again and again by a timer, so a large batch never blocks payments or chats.
export async function sendNext() {
  const hour = process.env.SEND_ANY_TIME === '1' ? 18 : new Date(Date.now() + 330 * 60000).getUTCHours(), day = hour > 8 && hour < 21; // only receipts go at night
  // The news that a donation was used waits for the evening: in a Danish trial with 20,365 donors that was when it helped most.
  const m = get(`SELECT * FROM message WHERE status = 'queued' AND (category = 'receipt' OR (? AND (category = 'due' OR (category IN ('update','appeal') AND (donation_id IS NULL OR ?)))))
    ORDER BY category NOT IN ('receipt','due'), id LIMIT 1`, day ? 1 : 0, hour > 16 ? 1 : 0);
  if (!m) return false;
  try { await (m.category === 'receipt' ? sendReceipt(m) : m.category === 'due' ? sendDue(m) : sendOne(m)); } catch (e) { // one broken report must not hold up the ones behind it
    console.error('Report not sent:', e);
    run("UPDATE message SET status = 'failed', detail = ? WHERE id = ?", `Could not be prepared: ${e.message}`.slice(0, 300), m.id);
  }
  return get('SELECT status FROM message WHERE id = ?', m.id).status;
}
async function sendOne(m) {
  const donorId = rootOf(m.donor_id);
  if (m.donation_id) {
    if (!m.report_id) return sendSaved(m.id, { template: { name: 'report_correction', values: [get('SELECT name FROM donor WHERE id = ?', donorId).name || 'friend', m.body] } });
    const now = usedMessage(m.donation_id, donorId); // written again: a refund or a correction may have come in since the approval
    if (now.state !== 'used') return run("UPDATE message SET status = 'skipped', detail = 'The donation changed after the approval' WHERE id = ?", m.id);
    run('UPDATE message SET body = ? WHERE id = ?', now.body, m.id);
    return sendSaved(m.id, { subject: 'Your donation has been used', template: { name: 'donation_used', values: now.values } });
  }
  const r = getReport(m.report_id), p = personal(r, donorId);
  if (m.category === 'appeal') await sendSaved(m.id, { template: { name: 'gentle_ask', values: [p.name || 'friend', appealText(r, donorId)] } });
  else if (!m.cycle) await sendSaved(m.id, { template: { name: 'report_correction', values: [p.name || 'friend', m.body] } });
  else await sendSaved(m.id, { file: await personalPdf(r, donorId), template: { name: 'impact_report', values: [p.name || 'friend', p.what, cycleName(r.cycle)] } });
}
