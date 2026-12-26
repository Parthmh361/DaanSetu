// Impact reports and appeals: one checked draft per centre and quarter, approved by staff, then made personal by code.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { all, get, run, tx, audit, setting, istDay, donationsOf, rootOf, DEMO } from './db.js';
import { numbers, checkSentence, possibleNames, niceDate } from './text.js';
import { writeStory, writeAppeal } from './ai.js';
import { MEDIA_DIR, childNames } from './activities.js';
import { queue, sendSaved, whyNot } from './outbox.js';
import { wa } from './whatsapp.js';
import { reportPdf } from './pdf.js';
import { inr, clean, UserError } from './payments.js';
import { spending, addUp, lastDay, wishReader } from './ledger.js';
import { usedMessage, list } from './notice.js';

const ORG = process.env.ORG_NAME || 'UPAY', NEEDED_MOST = /needed most/i;
export const cycleOf = (day = istDay()) => `${day.slice(0, 4)}-Q${Math.ceil(Number(day.slice(5, 7)) / 3)}`;
const parts = (cycle) => { const m = String(cycle).match(/^(\d{4})-Q([1-4])$/); if (!m) throw new UserError('Unknown report period.'); return [m[1], Number(m[2])]; };
export const cycleName = (cycle) => { const [y, q] = parts(cycle); return `${['January to March', 'April to June', 'July to September', 'October to December'][q - 1]} ${y}`; };
export const range = (cycle) => { const [y, q] = parts(cycle), mm = (n) => String(n).padStart(2, '0'); return [`${y}-${mm(q * 3 - 2)}-01`, `${y}-${mm(q * 3)}-31`]; };

// Only confirmed records without an open concern can ever reach a donor.
function records(centreId, cycle) {
  return all(`SELECT a.id, a.date, a.type, a.child_count, a.cause, a.summary, a.raw_text, a.source_url, c.name AS centre FROM activity a LEFT JOIN centre c ON c.id = a.centre_id
    WHERE a.status = 'confirmed' AND a.concern IS NULL AND a.date BETWEEN ? AND ? AND (? IS NULL OR a.centre_id = ?) ORDER BY a.date DESC, a.id DESC`, ...range(cycle), centreId, centreId);
}
const MONEY = 'Money used';
// What the expense sheets say the money went to: one record per cause, so nobody has to type it again. Amounts stay out of the sentences and go into the table.
function moneyRecords(centreId, cycle, rows) {
  const until = lastDay(range(cycle)[1].slice(0, 7)), today = istDay(), months = cycleName(cycle).replace(/ \d+$/, '');
  return addUp(rows, 'cause').slice(0, 4).map(({ name }, i) => {
    const mine = rows.filter((r) => r.cause === name), centres = new Set(mine.map((r) => r.centre).filter(Boolean)).size;
    return { id: -1 - i, date: until < today ? until : today, type: MONEY, child_count: null, cause: name, centre: centreId ? mine[0].centre : null, raw_text: 'Added up from the expense sheets',
      summary: `From ${months}, money for ${name} went to ${list(addUp(mine, 'label').slice(0, 3).map((l) => l.name))}${!centreId && centres > 1 ? ` at ${centres} centres` : ''}.` };
  });
}
function factsFor(centreId, cycle) {
  const rows = records(centreId, cycle), picked = [], spent = spending(...range(cycle), centreId).filter((r) => r.cause), money = moneyRecords(centreId, cycle, spent);
  for (const r of rows) if (picked.length < 12 && !picked.some((p) => p.type === r.type && p.centre === r.centre)) picked.push(r); // one of each kind first
  for (const r of rows) if (picked.length < 12 && !picked.includes(r)) picked.push(r);
  const counts = rows.map((r) => r.child_count).filter(Boolean).sort((a, b) => a - b), kinds = new Set(rows.map((r) => r.type)), roll = get('SELECT sum(children) AS n FROM centre WHERE ? IS NULL OR id = ?', centreId, centreId).n;
  return {
    records: [...picked.sort((a, b) => a.date.localeCompare(b.date)), ...money],
    glance: {
      ...(roll && { [centreId ? 'Children at this centre' : 'Children at our centres']: roll.toLocaleString('en-IN') }),
      ...(counts.length && { 'Activities recorded': String(rows.length), 'Different kinds of activity': String(kinds.size), 'Children at a usual activity': String(counts[Math.floor(counts.length / 2)]) }),
      ...Object.fromEntries(addUp(spent, 'cause').map((c) => [`Spent on ${c.name}`, inr(Math.round(c.paise / 100) * 100)])),
    },
    photos: all(`SELECT m.id FROM media m JOIN activity a ON a.id = m.activity_id WHERE m.approved = 1 AND a.status = 'confirmed' AND a.concern IS NULL AND a.date BETWEEN ? AND ? AND (? IS NULL OR a.centre_id = ?) ORDER BY m.id DESC LIMIT 2`,
      ...range(cycle), centreId, centreId).map((r) => r.id),
  };
}

const DID = { meal: 'had a meal', 'health check-up': 'had a health check-up', 'distribution of supplies': 'received supplies' };
function plainSentence(r, withCentre) {
  if (r.type === MONEY || r.source_url) return r.summary; // already a full sentence, and a quote stays word for word
  const on = `On ${new Date(`${r.date}T06:30:00Z`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long' })}`; // the report's title already gives the year
  if (r.summary) return `${on}${withCentre ? ` at ${r.centre}` : ''}${/^(?:The|A|An|Our|We|Two|Three) /.test(r.summary) ? `, ${r.summary[0].toLowerCase()}${r.summary.slice(1)}` : `: ${r.summary}`}`;
  return `${on}, ${r.child_count} children ${withCentre ? `at ${r.centre} ` : ''}${DID[r.type] ?? `took part in ${/^[aeiou]/i.test(r.type) ? 'an' : 'a'} ${r.type}`}.`;
}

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
export async function writeUp(centreId, cycle, reader = 'donors') {
  const centre = centreId ? get('SELECT * FROM centre WHERE id = ?', Number(centreId)) : null, id = centre?.id ?? null;
  if (centreId && !centre) throw new UserError('That centre was not found.');
  const facts = factsFor(id, cycle);
  if (!facts.records.length) throw new UserError(`${centre?.name ?? 'No centre'} has no expenses, news or updates for ${cycleName(cycle)}. Its donors get the organisation report instead.`);
  let sentences = null;
  for (let k = 0; k < 2 && !sentences; k++) { // the check may reject what the AI wrote; it gets one more try, then the plain template
    const story = await writeStory({ reader, centre: centre?.name ?? `the ${ORG} centres`, period: cycleName(cycle), records: facts.records.map((r) => ({ id: r.id, centre: r.centre, date: niceDate(r.date), activity: r.type, children: r.child_count, note: r.summary })) }, childNames(id));
    if (!story) break;
    const wrong = problemsIn(story, facts, id).flat();
    if (wrong.length) audit('AI', 'report.rejected_by_check', `centre:${id}`, { cycle, wrong }); else sentences = story;
  }
  const writtenBy = sentences ? 'AI' : 'template';
  sentences ??= [...facts.records.filter((r) => r.id > 0).slice(-3), ...facts.records.filter((r) => r.id < 0).slice(0, 2)].map((r) => ({ text: plainSentence(r, !centre), sources: [r.id] }));
  return { facts, sentences, writtenBy };
}
export async function draftReport(centreId, cycle, by) {
  const id = Number(centreId) || null;
  if (get("SELECT 1 FROM report WHERE kind = 'story' AND centre_id IS ? AND cycle = ? AND status = 'approved'", id, cycle)) throw new UserError('This report was already approved. Send a correction if something in it is wrong.');
  const { facts, sentences, writtenBy } = await writeUp(id, cycle);
  return tx(() => {
    run("UPDATE report SET status = 'rejected', note = 'Replaced by a new draft' WHERE kind = 'story' AND centre_id IS ? AND cycle = ? AND status = 'draft'", id, cycle);
    const reportId = Number(run("INSERT INTO report(kind, centre_id, cycle, sentences, facts, written_by) VALUES ('story',?,?,?,?,?)", id, cycle, JSON.stringify(sentences), JSON.stringify(facts), writtenBy).lastInsertRowid);
    audit(by, 'report.draft', `report:${reportId}`, { centre: id, cycle, writtenBy });
    return reportId;
  });
}

export const PURPOSE = {
  ask: { name: 'Gentle ask', situation: 'they usually give again by now, and they received a report from a centre recently', text: (c) => `Some time has passed since you last gave for ${c}. If you are able to give again, it would help the work at our centres go on.` },
  winback: { name: 'Welcome back', situation: 'they gave in the past but not in the last year', text: (c) => `You supported ${c} with us in the past, and we have not forgotten it. If you would like to give again, you are very welcome.` },
  autopay: { name: 'Monthly giving', situation: 'they gave more than once this year; invite them to give a small amount every month by UPI AutoPay by replying "monthly"', text: (c) => `You have given for ${c} more than once this year. If it suits you, you can also give a small amount every month with UPI AutoPay. Reply *monthly* and our team will help you.` },
};
export async function draftAppeal(purpose, cause, by) {
  const p = PURPOSE[purpose];
  if (!p || !clean(cause)) throw new UserError('Choose who to write to and for which cause.');
  const last = get("SELECT sentences FROM report WHERE kind = 'story' AND status = 'approved' ORDER BY id DESC LIMIT 1");
  const written = await writeAppeal({ situation: p.situation, cause, story: last ? JSON.parse(last.sentences).slice(0, 2).map((s) => s.text).join(' ') : null });
  const ok = written && !checkSentence(written, new Set(), childNames(null, true), true).length && written.split(/\s+/).length <= 80;
  const id = Number(run("INSERT INTO report(kind, segment, cause, sentences, facts, written_by) VALUES ('appeal',?,?,?, '{\"records\":[]}', ?)", purpose, cause, JSON.stringify([{ text: ok ? written : p.text(cause), sources: [] }]), ok ? 'AI' : 'template').lastInsertRowid);
  audit(by, 'appeal.draft', `report:${id}`, { purpose, cause });
  return id;
}

export function getReport(id) {
  const r = get('SELECT r.*, c.name AS centre FROM report r LEFT JOIN centre c ON c.id = r.centre_id WHERE r.id = ?', Number(id));
  if (!r) throw new UserError('That report was not found.');
  const sentences = JSON.parse(r.sentences), facts = JSON.parse(r.facts), appeal = r.kind === 'appeal';
  if (r.kind === 'used') throw new UserError('This is a month of used donations. Open it on the Money used page.');
  return {
    ...r, sentences, facts, title: appeal ? `${PURPOSE[r.segment].name}: ${r.cause}` : `${r.centre ?? 'All centres'}, ${cycleName(r.cycle)}`,
    problems: appeal ? sentences.map((s) => checkSentence(s.text, new Set(), childNames(null, true), true)) : problemsIn(sentences, facts, r.centre_id),
    names: possibleNames(sentences.map((s) => s.text).join(' '), `${ORG} ${all('SELECT name, city FROM centre').map((c) => `${c.name} ${c.city ?? ''}`).join(' ')} ${setting('causes').join(' ')}`),
    messages: Object.fromEntries(all('SELECT status, count(*) AS n FROM message WHERE report_id = ? GROUP BY status', r.id).map((m) => [m.status, m.n])),
  };
}

export function editReport(id, sentences, by) {
  const r = getReport(id), known = new Set(r.facts.records.map((x) => x.id));
  if (r.status !== 'draft') throw new UserError('Only a draft can be changed.');
  const next = (Array.isArray(sentences) ? sentences : []).map((s) => ({ text: clean(s?.text, 600), sources: (s?.sources ?? []).map(Number).filter((x) => known.has(x)) })).filter((s) => s.text);
  if (!next.length) throw new UserError('The text cannot be empty.');
  run('UPDATE report SET sentences = ? WHERE id = ?', JSON.stringify(next), r.id);
  audit(by, 'report.edit', `report:${r.id}`, { before: r.sentences.map((s) => s.text), after: next.map((s) => s.text) });
}

// Who gets it: agreed, gave in the last year to this centre or its causes, and has no report for this quarter yet.
export function audience(r) {
  if (r.kind === 'appeal') {
    return all(`SELECT s.donor_id FROM score s WHERE s.action = ? AND (SELECT cause FROM donation WHERE status = 'received' AND donor_id IN (SELECT id FROM donor x WHERE x.id = s.donor_id OR x.merged_into = s.donor_id) ORDER BY received_at DESC LIMIT 1) IS ? AND EXISTS (SELECT 1 FROM consent WHERE donor_id = s.donor_id AND purpose = 'appeals' AND withdrawn_at IS NULL)`,
      r.segment, r.cause).map((x) => x.donor_id).filter((id) => !whyNot(id, 'appeal'));
  }
  // Donations may carry an older or longer name for the same cause.
  const wish = wishReader(), told = new Set(r.facts.records.map((x) => wish(x.cause)).filter(Boolean)), causes = JSON.stringify(all('SELECT DISTINCT cause FROM donation WHERE cause IS NOT NULL').map((x) => x.cause).filter((c) => told.has(wish(c))));
  return all(`SELECT g.donor_id FROM received_donation g JOIN donor d ON d.id = g.donor_id WHERE g.received_at > ? AND d.opted_out_at IS NULL
      AND (? IS NULL OR g.centre_id = ? OR (g.centre_id IS NULL AND g.cause IN (SELECT value FROM json_each(?))))
      AND EXISTS (SELECT 1 FROM consent WHERE donor_id = g.donor_id AND purpose = 'updates' AND withdrawn_at IS NULL)
      AND g.donor_id NOT IN (SELECT coalesce(x.merged_into, x.id) FROM message m JOIN donor x ON x.id = m.donor_id WHERE m.cycle = ? AND m.status NOT IN ('failed','skipped')) GROUP BY g.donor_id ORDER BY max(g.received_at) DESC`, // who gave last hears first
    istDay(Date.now() - 365 * 864e5), r.centre_id, r.centre_id, causes, r.cycle).map((x) => x.donor_id).filter((id) => !whyNot(id, 'update'));
}

const donateLink = () => (process.env.PUBLIC_URL?.startsWith('https://') ? process.env.PUBLIC_URL : wa.number ? `https://wa.me/${wa.number}?text=Donate` : null);
// The donor's own lines are written here by code, never by AI: name, amount, date, cause and centre.
export function personal(r, donorId) {
  const d = get('SELECT * FROM donor WHERE id = ?', donorId), hello = `Namaste${d.name && !(d.anonymous && d.name === 'Anonymous') ? ` ${d.name}` : ''},`;
  if (r.kind === 'appeal') return { body: `${hello}\n\n${r.sentences.map((s) => s.text).join(' ')}${donateLink() && r.segment !== 'autopay' ? `\n\nTo give: ${donateLink()}` : ''}\n\n_Send STOP and we will not ask again._`, name: d.name };
  const donations = donationsOf(donorId, istDay(Date.now() - 365 * 864e5));
  const here = donations.filter((g) => g.centre_id !== null && g.centre_id === r.centre_id), mine = here.length ? here : donations, last = mine.at(-1), total = mine.reduce((n, g) => n + g.paise, 0);
  const causes = [...new Set(mine.map((g) => g.cause).filter((c) => c && !NEEDED_MOST.test(c)))], centre = r.centre ? (/cent(re|er)\b/i.test(r.centre) ? r.centre : `${r.centre} centre`) : null;
  // "Supported" is all we may claim: donations are pooled, so no amount is tied to a child or a class.
  const what = here.length ? `the ${centre}` : causes.length ? `${causes.join(' and ')} at ${ORG}` : `the work of ${ORG}`;
  const donationLine = `${mine.length > 1 ? `Your ${mine.length} donations since ${niceDate(mine[0].received_at)}, ${inr(total)} in total,` : `Your donation of ${inr(last?.paise ?? 0)} on ${niceDate(last?.received_at ?? istDay())}`} supported ${what}.`
    + (last?.dedication ? ` You gave "${last.dedication}".` : '') + (centre && !here.length ? ` Here is news from one of our centres, ${r.centre}.` : '');
  const story = r.sentences.map((s) => s.text), end = `Thank you for being part of this.\n\n_You get this because you agreed to news from us. Send STOP to end it._`;
  let used = story.length;
  const body = () => `${hello}\n\n${donationLine}\n\n${story.slice(0, used).join(' ')}${used < story.length ? ' The full report is in the PDF.' : ''}\n\n${end}`;
  while (body().length > 1000 && used > 1) used--; // WhatsApp allows 1,024 characters under a document
  return { body: body(), hello, donationLine, story, name: d.name, what, title: here.length ? `Your donation supported the ${centre}` : centre ? `News from the ${centre}` : `News from ${ORG}` };
}

export async function personalPdf(r, donorId) {
  const p = personal(r, donorId), photos = r.facts.photos.flatMap((id) => {
    const m = get('SELECT file FROM media WHERE id = ? AND approved = 1', id); // consent may have been withdrawn since the draft
    try { return m ? [readFileSync(join(MEDIA_DIR, m.file))] : []; } catch { return []; }
  });
  return {
    name: `${ORG} report ${r.cycle}.pdf`.replace(/[^\w .-]/g, ''),
    data: await reportPdf({
      org: ORG, title: p.title, period: cycleName(r.cycle), greeting: p.hello, donationLine: p.donationLine, story: p.story, glance: r.facts.glance, photos,
      note: 'All donations go into a common account. This report shows what the centre recorded, not what one donation paid for.', footer: `${ORG}${process.env.ORG_ADDRESS ? `, ${process.env.ORG_ADDRESS}` : ''}. This is not a tax receipt.${DEMO ? ` ${DEMO}` : ''}`,
    }),
  };
}

export function decideReport(id, { approve, note, namesChecked }, by) {
  const r = getReport(id);
  if (r.status !== 'draft') throw new UserError('This was already decided.');
  if (approve) {
    if (r.problems.flat().length) throw new UserError(`Please fix this first: ${r.problems.flat()[0]}`);
    if (r.names.length && !namesChecked) throw new UserError(`Please check that these are not children's names: ${r.names.join(', ')}`);
  } else if (!clean(note)) throw new UserError('Please say what is wrong, so the next draft can be better.');
  return tx(() => {
    run("UPDATE report SET status = ?, decided_by = ?, decided_at = datetime('now'), note = ? WHERE id = ?", approve ? 'approved' : 'rejected', by, clean(note, 300), r.id);
    const ids = approve ? audience(r) : [];
    for (const donorId of ids) queue({ donorId, category: r.kind === 'appeal' ? 'appeal' : 'update', body: personal(r, donorId).body, reportId: r.id, cycle: r.cycle });
    audit(by, approve ? 'report.approve' : 'report.reject', `report:${r.id}`, { queued: ids.length, note });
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
  const hour = process.env.SEND_ANY_TIME === '1' ? 18 : new Date(Date.now() + 330 * 60000).getUTCHours();
  if (hour < 9 || hour > 20) return false; // no news or requests at night
  // The news that a donation was used waits for the evening: in a Danish trial with 20,365 donors that was when it helped most.
  const m = get("SELECT * FROM message WHERE status = 'queued' AND category IN ('update','appeal') AND (donation_id IS NULL OR ?) ORDER BY id LIMIT 1", hour > 16 ? 1 : 0);
  if (!m) return false;
  try { await sendOne(m); } catch (e) { // one broken report must not hold up the ones behind it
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
  if (m.category === 'appeal') await sendSaved(m.id, { template: { name: 'gentle_ask', values: [p.name || 'friend', r.sentences.map((s) => s.text).join(' ')] } });
  else if (!m.cycle) await sendSaved(m.id, { template: { name: 'report_correction', values: [p.name || 'friend', m.body] } });
  else await sendSaved(m.id, { file: await personalPdf(r, donorId), template: { name: 'impact_report', values: [p.name || 'friend', p.what, cycleName(r.cycle)] } });
}
