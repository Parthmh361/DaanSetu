// What staff are asked, one question at a time. The Today page and WhatsApp show the same list, and every answer carries its own action, so the two can never differ.
import { all, get, run, audit, addTask, setting, istDay, MINE } from './db.js';
import { can } from './auth.js';
import { inr, clean, toPaise, UserError } from './payments.js';
import { lineOf, payerName, waitingFor, resolveImport, recordCredit, undoMatch } from './imports.js';
import { thankAll, tellMistake } from './chat.js';
import { queue, sendSaved, whyNot } from './outbox.js';
import { mergeDonors, receiveCash } from './donors.js';
import { sameName, niceDate } from './text.js';
import { signLink, canStorePan } from './secure.js';
import { setFields, withCause, missing, confirmActivity, setPhotoConsent } from './activities.js';
import { saveWish, wishReader, start, donationToken } from './ledger.js';
import { months, monthName, dayName, usedAudience, usedMessage, tellUsed, monthFacts } from './notice.js';
import { MONTH, getReport, personal, audience, decideReport, lastCycle, cycleName, quarterParts, sendable, sendQuarter } from './reports.js';
import { leadCards, leadCard, companyCards } from './leads.js';
import { grantCards, grantCard } from './grants.js';
import { birthdayCards } from './birthdays.js';
import { goesAlone } from './autopilot.js';
import { postCards, campCards } from './posts.js';
import { dueCards, callCards } from './dues.js';
import { claimCards } from './claims.js';

export const soon = (job) => Promise.resolve(job).catch((e) => console.error('Message not sent:', e)); // the answer on the screen does not wait for WhatsApp
export const putOff = (card, days) => { run('INSERT INTO later(card, until) VALUES (?,?) ON CONFLICT(card) DO UPDATE SET until = excluded.until', card, days === Infinity ? '9999-12-31' : istDay(Date.now() + days * 864e5)); };
// One answer. run(b, by) does it and returns what staff read next. need: what must be typed or chosen first; b holds it.
export const opt = (id, label, run, more = {}) => ({ id, label, run, ...more });
const ORG = process.env.ORG_NAME || 'UPAY', plural = (n, word) => `${n.toLocaleString('en-IN')} ${word}${n === 1 ? '' : 's'}`;

// A donor as staff recognise them: name, city, end of the phone number, last donation.
export function person(id) {
  const d = get('SELECT id, name, phone, email, city FROM donor WHERE id = ?', id), g = get(`SELECT amount_paise, received_at FROM donation WHERE status = 'received' AND donor_id ${MINE} ORDER BY received_at DESC LIMIT 1`, id, id);
  return { id: d.id, name: d.name ?? (d.phone ? `+${d.phone}` : d.email ?? 'Donor without a name'), more: [d.city, d.phone && `phone ends in ${d.phone.slice(-4)}`, g && `last gave ${inr(g.amount_paise)} on ${niceDate(g.received_at)}`].filter(Boolean).join(', ') };
}

// ---------- Payments the software could not decide ----------
const OPEN = "status IN ('review','unidentified')", BLANK = "ask = 'who' AND likely IS NULL AND suggest_donor_id IS NULL";
const newest = () => get('SELECT coalesce(max(id), 0) AS id FROM donation').id;
// ids: donations to thank for. after: donations with a higher number were made by this answer, and can be taken back together.
function named(raw, ids, unknown, after = Infinity) {
  const made = all('SELECT g.id FROM donation g JOIN raw_import r ON r.donation_id = g.id WHERE g.id > ? ORDER BY g.id', Math.min(after, Number.MAX_SAFE_INTEGER)).map((x) => x.id), g = get('SELECT g.id, coalesce(d.merged_into, d.id) AS donor FROM raw_import r JOIN donation g ON g.id = r.donation_id JOIN donor d ON d.id = g.donor_id WHERE r.id = ?', raw.id), p = person(g.donor);
  soon(thankAll(ids));
  const say = unknown ? 'Saved as a donation from an unknown person.' : `Saved for ${p.name}${made.length > 1 ? `, with ${plural(made.length - 1, 'more payment')} from the same UPI ID` : ''}.${!ids.length ? '' : whyNot(p.id, 'receipt') ? ' We have no phone number or email, so no receipt goes out.' : ' The receipt is on its way.'}`;
  return { say, undo: ['bank', 'sms'].includes(raw.source) && !unknown && made.length ? made : undefined };
}
function payCard(raw) {
  const r = lineOf(raw), amount = inr(raw.amount_paise), on = raw.txn_date ? ` on ${dayName(raw.txn_date)}` : '', isBank = raw.source === 'bank' || raw.source === 'sms', from = isBank ? payerName(r.text) ?? raw.payer?.split('|').at(-1) : raw.name;
  const g = raw.suggest_donation_id && get("SELECT g.id, g.status, g.method, date(g.received_at, '+330 minutes') AS day, g.donor_id, d.name FROM donation g JOIN donor d ON d.id = g.donor_id WHERE g.id = ?", raw.suggest_donation_id), giver = g?.name ?? 'a donor';
  const resolve = (b, by) => resolveImport(raw.id, b, by), give = (b) => (x, by) => { const after = newest(); return named(raw, resolve({ action: 'donor', ...b, ...x }, by), b.anonymous, after); }, next = (_x, by) => { resolve({ action: 'who' }, by); return { say: 'Then who is it?' }; };
  const aside = (reason) => (x, by) => { resolve({ action: 'ignore', reason: clean(x.text, 200) ?? reason }, by); return 'Set aside.'; }, card = (text, options, more = {}) => ({ id: `pay:${raw.id}`, text, more: raw.reason, options, ...more });

  if (raw.ask === 'cash' && g?.status === 'pending') return card(`${amount} came${on}. Is it the ${g.method === 'cheque' ? 'cheque' : 'cash'} from ${giver}, ${dayName(g.day)}?`, [opt('yes', 'Yes', (_x, by) => named(raw, resolve({ action: 'confirm', donationIds: [g.id] }, by))), opt('no', 'No', next)]);
  if (raw.ask === 'cash' || raw.ask === 'cashes') {
    const list = waitingFor(raw), mine = list.filter((x) => x.likely), fits = mine.reduce((n, x) => n + x.amount_paise, 0) === raw.amount_paise;
    if (list.length) return card(`${amount} came${on}. Which cash is it?`, [
      opt('these', 'These', ({ ids }, by) => { const paid = resolve({ action: 'confirm', donationIds: ids }, by); soon(thankAll(paid)); return `Saved. ${paid.length ? `${plural(paid.length, 'receipt')} on the way.` : ''}`; }, { need: 'ticks', ticks: list.map((x) => ({ id: x.id, label: `${inr(x.amount_paise)} from ${x.name ?? 'a donor'}`, more: `${dayName(x.day)}${x.deposited_by ? `, collected by ${x.deposited_by}` : ''}`, on: fits && x.likely })) }),
      opt('none', 'None of these', next)]);
  }
  if (raw.ask === 'same' && g) return card(`${amount} came${on}. Is it the same money as ${giver}’s donation of ${dayName(g.day)}?`, [opt('one', 'Yes, the same', (_x, by) => { resolve({ action: 'same', donationId: g.id }, by); return 'Counted once.'; }), raw.suggest_donor_id ? opt('two', 'No, a second donation', give({ donorId: raw.suggest_donor_id })) : opt('two', 'No, other money', next)]);
  if (raw.ask === 'twice' && g) return card(`${giver} may have paid ${amount} twice: ${dayName(g.day)} and again${on}. What should happen?`, [
    opt('two', 'Keep both donations', give({ donorId: raw.suggest_donor_id })),
    opt('back', 'Pay the second back', (_x, by) => { resolve({ action: 'ignore', reason: 'Paid twice; to be paid back' }, by); addTask('Pay back', raw.suggest_donor_id, `Pay back ${amount} received${on}${r.ref ? `, reference ${r.ref}` : ''}`); return 'Noted. The refund is on your list now.'; })]);
  if (raw.ask === 'family' && raw.suggest_donor_id) { const p = person(raw.suggest_donor_id); return card(`${amount}${on}: the payment names ${raw.name}, but this ${raw.phone ? 'phone' : 'email'} belongs to ${p.name}. Who gave it?`, [opt('owner', p.name, give({ donorId: p.id }), { more: p.more }), opt('new', `${raw.name}, a new donor`, give({ name: raw.name }))]); }
  if (raw.ask === 'abroad') return card(`${amount} came from abroad${on}. May ${ORG} keep it?`, [opt('yes', 'Yes, record it', (_x, by) => { soon(thankAll(resolve({ action: 'accept' }, by))); return 'Recorded.'; }), opt('back', 'No, it goes back', aside('From abroad; to be paid back'))]);
  if (raw.ask === 'payout') return card(`${amount} came from a giving website${on}. Do we have its list of donors?`, [opt('list', 'Yes, they are in its file', aside('Payout of a giving website; its donors come from its own file')), opt('one', 'No, count it as one donation', give({}), { need: 'person', name: from })], { more: r.text });

  const likely = raw.likely ? JSON.parse(raw.likely) : raw.suggest_donor_id ? [raw.suggest_donor_id] : [];
  return card(isBank || !from ? `${amount} came${on}${from ? ` from ${from}` : ''}. Who is it?` : `${amount} from ${from}${on}. Who is it?`, [
    ...likely.map((id) => { const p = person(id); return opt(`donor:${id}`, p.name, give({ donorId: id }), { more: p.more }); }),
    opt('someone', likely.length ? 'Someone else' : 'Find or add the person', give({}), { need: 'person', name: raw.name ?? (isBank ? payerName(r.text) : null), phone: raw.phone }),
  ], {
    more: from ? raw.reason : `The bank wrote: ${r.text.slice(0, 160)}`,
    rest: [
      isBank && opt('collector', 'It is cash that a volunteer collected', ({ text }, by) => { const paid = resolve({ action: 'collector', name: text }, by); soon(thankAll(paid)); return paid.length ? `Saved. ${plural(paid.length, 'receipt')} on the way.` : `Noted: ${text} banks collected cash.`; }, { need: 'text', hint: 'Name of the volunteer' }),
      opt('nobody', 'Nobody knows', give({ anonymous: true })),
      opt('ignore', 'It is not a donation', aside(), { need: 'text', hint: 'What is it? For example: transfer between our own accounts' }),
    ].filter(Boolean),
  });
}
const total = (where, ...a) => get(`SELECT count(*) AS n, coalesce(sum(amount_paise), 0) AS paise, min(txn_date) AS since FROM raw_import WHERE ${OPEN} AND ${where}`, ...a);
function payments() {
  const first = setting('thankFrom') ?? '', ALONE = `source = 'bank' AND ${BLANK} AND payer IS NULL AND txn_date < ?`, silent = total(`source = 'sms' AND ${BLANK}`), many = total(ALONE, first), group = many.n > 3;
  return [
    ...all(`SELECT * FROM raw_import WHERE ${OPEN} AND NOT (source = 'sms' AND ${BLANK}) AND NOT (? AND ${ALONE})
      AND NOT (ask = 'who' AND EXISTS (SELECT 1 FROM raw_import o WHERE o.payer = raw_import.payer AND o.ask = 'who' AND o.status = 'review' AND o.id > raw_import.id)) ORDER BY txn_date DESC, id DESC LIMIT 60`, group ? 1 : 0, first).map(payCard),
    // One answer settles every payment from the same UPI ID, so only the newest is asked about. The bank's SMS often leaves out who paid; its statement says it. One file answers all of them.
    silent.n && silent.since <= istDay(Date.now() - 3 * 864e5) && { id: 'nameless', text: `${plural(silent.n, 'payment')}, ${inr(silent.paise)} in all, ${silent.n === 1 ? 'has' : 'have'} no donor yet. Please drop the bank statement: it says who paid.`, options: [opt('file', 'Choose the statement', () => 'Read.', { need: 'file' })] },
    group && { id: 'older', text: `${many.n} older bank lines name nobody, ${inr(many.paise)} in all. What are they?`, more: 'They are from before this app was used.', options: [
      opt('unknown', 'Donations from people we do not know', (_x, by) => { for (const x of all(`SELECT id FROM raw_import WHERE ${OPEN} AND ${ALONE}`, first)) resolveImport(x.id, { action: 'donor', anonymous: true }, by); return 'All saved as donations from unknown people.'; }),
      opt('other', 'Not donations', ({ text }, by) => { for (const x of all(`SELECT id FROM raw_import WHERE ${OPEN} AND ${ALONE}`, first)) resolveImport(x.id, { action: 'ignore', reason: text }, by); return 'All set aside.'; }, { need: 'text', hint: 'What are they?' })] },
  ].filter(Boolean);
}
const unread = () => all('SELECT * FROM sms_unparsed ORDER BY id LIMIT 20').map((s) => {
  const gone = () => run('DELETE FROM sms_unparsed WHERE id = ?', s.id);
  return { id: `sms:${s.id}`, text: 'Did money come in with this bank message?', more: s.message, options: [
    opt('yes', 'Yes', ({ text }, by) => { const paise = toPaise(text ?? ''); if (!paise) throw new UserError('Please enter the amount.'); const out = recordCredit({ amount_paise: paise, narration: s.message, utr: s.message.match(/(?<!\d)\d{12}(?!\d)/)?.[0] ?? null, txn_date: s.received_at }, by); gone(); soon(thankAll(out.paid)); return 'Recorded.'; }, { need: 'amount', hint: 'How much, in rupees?' }),
    opt('no', 'No', () => { gone(); return 'Removed.'; })] };
});
// Cash that has been with a volunteer for five days or more.
const heldCash = () => all(`SELECT coalesce(deposited_by, '') AS who, count(*) AS n, sum(amount_paise) AS paise, min(date(received_at, '+330 minutes')) AS since FROM donation WHERE status = 'pending' GROUP BY 1 HAVING since <= ? ORDER BY since LIMIT 20`, istDay(Date.now() - 5 * 864e5))
  .map((c) => ({ id: `cash:${c.who}`, text: `${c.who || 'Somebody'} has ${inr(c.paise)} from ${plural(c.n, 'donor')} since ${dayName(c.since)}. Is it in the bank?`, options: [
    opt('yes', 'Yes, I have the slip', ({ text }, by) => { const ids = receiveCash(all("SELECT id FROM donation WHERE status = 'pending' AND coalesce(deposited_by, '') = ?", c.who).map((g) => g.id), text, by); soon(thankAll(ids)); return `Saved. ${plural(ids.length, 'receipt')} on the way.`; }, { need: 'text', hint: 'Number of the deposit slip' }),
    opt('no', 'Not yet', () => { putOff(`cash:${c.who}`, 5); return 'I ask again in five days.'; })] }));
function wishes() {
  const read = wishReader();
  return all("SELECT cause, count(*) AS n, sum(amount_paise) AS paise FROM donation WHERE status = 'received' AND cause IS NOT NULL AND received_at >= ? GROUP BY cause", start()).filter((w) => read(w.cause) === '?').slice(0, 10)
    .map((w) => ({ id: `wish:${w.cause}`, text: `${plural(w.n, 'donation')} came with the wish “${w.cause}”. Which cause is it?`, options: [...setting('causes').map((c) => opt(c, c, (_x, by) => { saveWish(w.cause, c, by); return `Noted for ${c}.`; })), opt('-', 'None of them', (_x, by) => { saveWish(w.cause, '-', by); return 'Used where it is needed most.'; })] }));
}

// ---------- People who wrote or need a call ----------
const MONEY_TASKS = ['Check payment', 'Says they paid', 'Pay back'], WHAT = {
  Complaint: 'has a complaint', Question: 'has a question', 'Large donation': 'gave or offers a large amount', 'Check payment': 'has a payment that needs a look', 'Says they paid': 'says they paid', 'Foreign donor': 'wants to give from abroad',
  'Company donor': 'writes for a company', 'Monthly giving': 'wants to give every month', 'Monthly giving stopped': 'stopped giving every month', 'Sponsorship ended': 'no longer sponsors a child', 'Pay back': 'paid too much',
};
const close = (id, by) => { if (!run("UPDATE task SET closed_by = ?, closed_at = datetime('now') WHERE id = ? AND closed_at IS NULL", by, id).changes) throw new UserError('This was already done.'); audit(by, 'task.close', `task:${id}`); };
export async function writeTo(donorId, text, by) {
  const body = clean(text, 1000);
  if (!body) throw new UserError('Please write a message.');
  const m = queue({ donorId, category: 'chat', body });
  audit(by, 'donor.message', `donor:${donorId}`, { message: m });
  await sendSaved(m);
  const { status, detail } = get('SELECT status, detail FROM message WHERE id = ?', m);
  if (status === 'failed') throw new UserError(`Not sent: ${detail}`);
}
export const addNote = ({ donorId = null, leadId = null }, text, by) => { if (!clean(text)) throw new UserError('Please write what they said.'); run('INSERT INTO note(donor_id, lead_id, text, by) VALUES (?,?,?,?)', donorId, leadId, clean(text, 1000), by); };
function tasks(staff, first) {
  const mine = (t) => can(staff, MONEY_TASKS.includes(t.kind) ? 'money' : t.donor_id ? 'approve' : 'child'), lost = [];
  const list = all("SELECT t.*, coalesce(d.merged_into, d.id) AS donor FROM task t LEFT JOIN donor d ON d.id = t.donor_id WHERE t.closed_at IS NULL AND (t.kind = 'Complaint') = ? ORDER BY t.id DESC LIMIT 200", first ? 1 : 0).filter(mine)
    .filter((t) => (t.kind === 'Could not reach donor' ? (lost.push(t), false) : true)).slice(0, 40).map((t) => {
      const p = t.donor && person(t.donor);
      return { id: `task:${t.id}`, text: p ? `${p.name} ${WHAT[t.kind] ?? 'needs a person'}.` : t.note, more: p && t.note, donor: p?.id, options: p ? [
        opt('write', 'Write back', async ({ text }, by) => { await writeTo(p.id, text, by); close(t.id, by); return 'Sent.'; }, { need: 'text', long: true, hint: `Your message to ${p.name}` }),
        opt('called', 'I called them', ({ text }, by) => { addNote({ donorId: p.id }, text, by); close(t.id, by); return 'Noted on their page.'; }, { need: 'text', long: true, hint: 'What did they say?' }),
        opt('done', 'Done', (_x, by) => { close(t.id, by); return 'Done.'; })] : [opt('done', 'Done', (_x, by) => { close(t.id, by); return 'Done.'; })] };
    });
  if (!lost.length) return list;
  const people = [...new Set(lost.map((t) => t.donor))];
  return [...list, { id: `lost:${lost[0].id}`, text: people.length === 1 ? `We could not reach ${person(people[0]).name}. Do you have a better number?` : `We could not reach ${people.length} donors. Do you have better numbers?`, more: lost[0].note, options: [
    opt('open', people.length === 1 ? 'Open their page' : 'Show them', () => ({ go: people.length === 1 ? `person/${people[0]}` : 'people?find=lost' }), { stay: true }), opt('done', 'No', (_x, by) => { for (const t of lost) close(t.id, by); return 'Noted.'; })] }];
}
// Two records with the same phone or email and the same name. A family that shares a phone is not asked about.
const twins = () => all(`SELECT a.id AS a, a.name AS a_name, b.id AS b, b.name AS b_name, a.phone = b.phone AS phone, (SELECT count(*) FROM donation WHERE donor_id = a.id) >= (SELECT count(*) FROM donation WHERE donor_id = b.id) AS keep_a
    FROM donor a JOIN donor b ON b.id > a.id AND (b.phone = a.phone OR b.email = a.email) WHERE a.merged_into IS NULL AND b.merged_into IS NULL AND a.name IS NOT NULL AND b.name IS NOT NULL ORDER BY a.id DESC LIMIT 400`).filter((x) => sameName(x.a_name, x.b_name)).slice(0, 5)
  .map((x) => ({ id: `twin:${x.a}-${x.b}`, text: `${x.a_name} and ${x.b_name} have the same ${x.phone ? 'phone number' : 'email'}. Are they one person?`, more: `${person(x.a).more} — ${person(x.b).more}`, options: [
    opt('yes', 'Yes, one person', (_x, by) => { mergeDonors(x.keep_a ? x.b : x.a, x.keep_a ? x.a : x.b, by); return 'Joined. It can be undone on their page.'; }), opt('no', 'No, two people', () => { putOff(`twin:${x.a}-${x.b}`, Infinity); return 'Kept apart.'; })] }));

// ---------- Messages to many people: one approval ----------
const quarters = () => {
  const cycle = lastCycle(), ready = quarterParts(cycle).filter(sendable), alone = setting('autopilot') ? ready.filter((r) => !r.names.length) : [], parts = alone.length ? alone : ready, // a text with a possible name waits for a person
    n = parts.reduce((k, r) => k + r.to.length, 0), first = parts.find((r) => r.to.length), read = opt('read', 'Read it first', () => ({ go: `quarter/${cycle}` }), { stay: true });
  if (!parts.length) return [];
  return [n ? { id: `quarter:${cycle}`, text: `The report for ${cycleName(cycle)} is ready. Send it to ${plural(n, 'donor')}?`, more: 'Who gave for one centre reads about that centre, everybody else about all centres.', sample: personal(first, first.to[0]).body, auto: alone.length > 0 && { news: `the report for ${cycleName(cycle)} to ${plural(n, 'donor')}`, words: parts.map((r) => [r.centre_id, r.sentences.map((s) => s.text)]) },
    options: [opt('send', 'Send', (_x, by) => `On its way to ${plural(sendQuarter(cycle, by, parts.map((r) => r.id)), 'donor')}, a few at a time.`), read] }
    : { id: `quarter:${cycle}`, text: `The report for ${cycleName(cycle)} is ready.`, more: 'No donor has agreed to news yet, so nobody would get it. You can still use it as a Word file or slides.', options: [read, opt('ok', 'Thank you', () => { putOff(`quarter:${cycle}`, Infinity); return 'It stays under Reports.'; })] }];
};
const GROUP = { ask: 'usually give again by now', winback: 'gave before, but not in the last year', autopay: 'gave three times or more', second: 'gave once and read a report since' };
const appeals = () => all("SELECT id, segment FROM report WHERE kind = 'appeal' AND status = 'draft' ORDER BY id DESC LIMIT 6").map(({ id, segment }) => {
  const r = getReport(id), to = audience(r);
  return to.length > 0 && !r.problems.flat().length && { id: `ask:${id}`, text: r.facts.say ? `${r.facts.say} ${plural(to.length, 'donor')} ${segment.startsWith('["again') ? 'gave only once so far' : 'did not give for it yet'}. Invite them?` : `${plural(to.length, 'donor')} ${GROUP[segment]}. Send them this message?`, more: r.facts.proof, sample: personal(r, to[0]).body, auto: !r.names.length && { news: `a request to ${plural(to.length, 'donor')} who ${r.facts.say ? `fit this: ${r.facts.say}` : GROUP[segment]}`, words: r.sentences }, options: [
    opt('send', 'Send', (_x, by) => `On its way to ${plural(decideReport(id, { approve: true, namesChecked: true }, by).queued, 'donor')}, a few at a time.`), opt('change', 'Change the words', () => ({ go: `report/${id}` }), { stay: true }),
    opt('no', 'Not now', (_x, by) => { decideReport(id, { approve: false, note: 'Not now' }, by); return r.facts.say ? 'Not sent.' : 'Not sent. I ask again next month.'; })] };
}).filter(Boolean);
const usedMonths = () => months().filter((m) => !m.approved || m.changed).slice(0, 3).map(({ month, paise, centres }) => {
  const { tell } = usedAudience(month);
  return { id: `used:${month}`, text: tell.length ? `The expenses of ${monthName(month)} are in. Tell ${plural(tell.length, 'donor')} what their donation supported?` : `The expenses of ${monthName(month)} are in: ${inr(Math.round(paise / 100) * 100)} in ${plural(centres, 'centre')}. Publish the list?`, sample: tell[0] && usedMessage(tell[0].donationId, tell[0].donorId).body, auto: { news: tell.length ? `news to ${plural(tell.length, 'donor')} about what their donation supported in ${monthName(month)}` : `the expenses of ${monthName(month)}, on our public page`, words: monthFacts(month).causes }, options: [
    opt('yes', tell.length ? 'Send' : 'Publish', (_x, by) => { const { told } = tellUsed(month, by); return told ? `On its way to ${plural(told, 'donor')}.` : 'Published.'; }), opt('read', 'Read the list first', () => ({ go: `month/${month}` }), { stay: true })] };
});
// The yearly donation form needs a PAN. Donors are asked from December on, before the year ends, and at most once in two months.
const yearStart = () => `${istDay().slice(5) >= '04-01' ? istDay().slice(0, 4) : istDay().slice(0, 4) - 1}-04-01`, ASK_PAN = 'we need your PAN and address';
function withoutPan() {
  const site = process.env.PUBLIC_URL?.startsWith('https://') ? process.env.PUBLIC_URL : null, month = Number(istDay().slice(5, 7));
  if (!process.env.ORG_80G_NO || !canStorePan() || !site || (month > 5 && month < 12)) return [];
  const from = month < 4 || month === 12 ? yearStart() : `${istDay().slice(0, 4) - 1}-04-01`;
  const list = all(`SELECT r.id, max(g.id) AS donation, sum(g.amount_paise - g.refunded_paise) AS paise FROM donation g JOIN donor d ON d.id = g.donor_id JOIN donor r ON r.id = coalesce(d.merged_into, d.id) WHERE g.status = 'received' AND g.channel != 'platform' AND g.received_at >= ? AND r.anonymous = 0 AND r.pan_enc IS NULL AND r.opted_out_at IS NULL AND coalesce(r.phone, r.jid, r.wa_user_id) IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM intent i WHERE i.donor_id IN (d.id, r.id) AND i.donor_pan IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM message m WHERE m.donor_id IN (d.id, r.id) AND m.category = 'due' AND m.created_at > datetime('now', '-60 days') AND instr(m.body, ?)) GROUP BY r.id`, from, ASK_PAN);
  const body = (x) => { const name = get('SELECT name FROM donor WHERE id = ?', x.id).name; return `Namaste${name ? ` ${name}` : ''},\n\nThank you for your donations this year, ${inr(x.paise)} in all. For your tax certificate ${ASK_PAN}. Please add them here, never in this chat: ${site}/g/${donationToken(x.donation)}\n\nIf you do not need the certificate, you need not do anything.`; };
  return list.length ? [{ id: 'pan', text: `${plural(list.length, 'donor')} gave this year without a PAN, so they get no tax certificate. Ask them?`, sample: body(list[0]), auto: { key: `pan:${istDay().slice(0, 7)}`, news: `a question about PAN and address to ${plural(list.length, 'donor')}`, words: ASK_PAN }, options: [opt('yes', 'Ask them all', () => { for (const x of list) queue({ donorId: x.id, category: 'due', body: body(x) }); return `On its way to ${plural(list.length, 'donor')}.`; }), opt('no', 'Not now', () => { putOff('pan', 30); return 'I ask again in a month.'; })] }] : [];
}

// ---------- News from the centres ----------
const DONE_TODAY = ['Class', 'Test', 'Meal', 'Health check-up', 'Event', 'Sports session'];
const drafts = (staff, month) => all("SELECT a.*, c.name AS centre FROM activity a LEFT JOIN centre c ON c.id = a.centre_id WHERE a.status = 'draft' AND (a.type IS ?) = ? AND (? IS NULL OR a.centre_id = ?) ORDER BY a.id DESC LIMIT 20", MONTH, month, staff.centre_id, staff.centre_id);
const papers = (staff) => drafts(staff, 1).map((a) => {
  const keep = (by) => { run("UPDATE activity SET status = 'confirmed', confirmed_at = datetime('now') WHERE id = ?", a.id); audit(by, 'activity.confirm', `activity:${a.id}`, { from: 'paper' }); return 'Saved for the next report. Thank you!'; };
  return { id: `act:${a.id}`, text: 'Is this what the paper says?', more: a.summary, options: [opt('save', 'Yes', (_x, by) => keep(by)), opt('fix', 'Not quite', ({ text }, by) => { setFields(a.id, { summary: clean(text, 400) }); return keep(by); }, { need: 'text', long: true, hint: 'Please correct it', value: a.summary }), opt('drop', 'Delete it', () => { setFields(a.id, { status: 'void' }); return 'Deleted.'; })] };
});
const updates = (staff) => drafts(staff, 0).map((a) => {
  const gap = missing(a), set = (fields) => { setFields(a.id, fields); return { say: '' }; }, drop = opt('drop', 'Delete it', () => { setFields(a.id, { status: 'void' }); return 'Deleted.'; }), card = (text, options) => ({ id: `act:${a.id}`, text, more: `“${a.raw_text.slice(0, 300)}”`, options, rest: [drop] });
  if (gap === 'child_count') return card('How many children came?', [opt('n', 'Save', ({ text }) => { const n = Number(text); if (!Number.isInteger(n) || n < 1 || n > 4999) throw new UserError('Please enter one number.'); return set({ child_count: n }); }, { need: 'number', hint: 'Number of children' })]);
  if (gap === 'date') return card('Which day was this?', [opt('0', 'Today', () => set({ date: istDay() })), opt('1', 'Yesterday', () => set({ date: istDay(Date.now() - 864e5) })), opt('day', 'Another day', ({ text }) => { if (!/^\d{4}-\d\d-\d\d$/.test(text ?? '') || text > istDay()) throw new UserError('Please choose a day that has passed.'); return set({ date: text }); }, { need: 'date', hint: 'Which day?' })]);
  if (gap === 'type') return card('What did the children do?', [...DONE_TODAY.map((t) => opt(t, t, () => set(withCause(t.toLowerCase())))), opt('other', 'Something else', ({ text }) => { if (!clean(text)) throw new UserError('Please type what they did.'); return set(withCause(clean(text, 60).toLowerCase())); }, { need: 'text', hint: 'What did they do?' })]);
  return { auto: { quiet: true }, ...card(`${a.centre}, ${dayName(a.date)}: ${a.type}, ${plural(a.child_count, 'child').replace('childs', 'children')}. Save it?`, [opt('save', 'Yes, save', (_x, by) => { confirmActivity(a.id, by); return 'Saved. Thank you!'; }), opt('count', 'Change the number', () => set({ child_count: null })), opt('what', 'Change the activity', () => set({ type: null }))]) };
});
const concerns = () => all("SELECT a.*, c.name AS centre FROM activity a LEFT JOIN centre c ON c.id = a.centre_id WHERE a.status = 'confirmed' AND a.concern IS NOT NULL AND NOT EXISTS (SELECT 1 FROM later WHERE card = 'concern:' || a.id) ORDER BY a.id DESC LIMIT 10")
  .map((a) => ({ id: `concern:${a.id}`, text: `${a.centre ?? ORG}, ${dayName(a.date)}: may donors read about this?`, more: `${a.concern}. ${a.raw_text.slice(0, 300)}`, options: [
    opt('no', 'No, keep it inside', () => { putOff(`concern:${a.id}`, Infinity); return 'It stays out of every report.'; }),
    opt('yes', 'Yes', ({ text }, by) => { if (!clean(text)) throw new UserError('Please say why.'); run('UPDATE activity SET concern = NULL WHERE id = ?', a.id); audit(by, 'activity.clear', `activity:${a.id}`, { before: a.concern, reason: text }); return 'It can be used in reports.'; }, { need: 'text', hint: 'Why is it all right?' })] }));
const photos = () => all("SELECT m.id, m.source_url, a.date, a.type, a.summary, c.name AS centre FROM media m JOIN activity a ON a.id = m.activity_id LEFT JOIN centre c ON c.id = a.centre_id WHERE m.approved = 0 AND m.consent != 'refused' AND a.status != 'void' ORDER BY m.id DESC LIMIT 12").map((m) => {
  const allow = (consent) => (_x, by) => { setPhotoConsent(m.id, consent, by); run('UPDATE media SET approved = 1 WHERE id = ?', m.id); audit(by, 'photo.approve', `photo:${m.id}`); return 'It can be used in reports.'; };
  return { id: `photo:${m.id}`, text: m.source_url ? 'This photo is on our own page. Somebody on it may be recognised. May we use it again?' : `May donors see this photo from ${m.centre ?? ORG}?`, url: m.source_url, more: [m.date && dayName(m.date), m.summary ?? m.type].filter(Boolean).join(': '), photo: signLink(`/media/${m.id}`), options: [
    opt('clear', 'Yes, no child can be recognised', allow('no child shown')), opt('consent', 'Yes, we have written consent', allow('recorded')), opt('no', 'No, delete it', (_x, by) => { setPhotoConsent(m.id, 'refused', by); return 'Deleted.'; })] };
});

// ---------- The list ----------
// Who would get a message to many people is counted donor by donor: a second or more with 30,000 donors. An answer about one payment does not change it, so it is kept for five minutes. Sending always counts again.
let counted = new Map();
const slowly = (name, from) => () => { const known = counted.get(name); if (known && Date.now() - known.at < 300e3) return known.list; const list = from(); counted.set(name, { at: Date.now(), list }); return list; };
const SOURCES = [
  ['donors', (s) => tasks(s, true)], ['money', payments], ['money', unread], ['money', heldCash], ['money', claimCards], ['donors', (s) => tasks(s, false)], ['donors', dueCards], ['updates', updates], ['updates', papers], ['approve', papers], ['approve', slowly('quarters', quarters)], ['approve', slowly('months', usedMonths)], ['approve', slowly('appeals', appeals)], ['approve', birthdayCards], ['approve', postCards], ['approve', grantCards], ['approve', leadCards], ['approve', companyCards], ['approve', campCards],
  ['child', concerns], ['child', photos], ['money', wishes], ['approve', withoutPan], ['donors', callCards], ['donors', twins],
];
let kept = new Map(); // the page asks every few seconds; nothing here changes that fast by itself
export const forgetCards = (counts = true) => { kept = new Map(); if (counts) counted = new Map(); };
// auto: { quiet } is answered without a preview: nothing leaves the house.
// auto: { news, words } marks a card the autopilot may answer by itself with its first option. Such a card is a question only while the autopilot is off, or when it could not do it.
export const cards = (staff) => everyCard(staff).filter((c) => !goesAlone(c));
export const autoCards = () => everyCard({ role: 'admin', centre_id: null }).filter((c) => c.auto && !c.auto.quiet);
export const quietCards = () => everyCard({ role: 'admin', centre_id: null }).filter((c) => c.auto?.quiet);
export function everyCard(staff) {
  const key = `${staff.role}|${staff.centre_id}|${staff.id}`, known = kept.get(key);
  if (known && Date.now() - known.at < 15000) return known.list;
  const off = new Set(all('SELECT card FROM later WHERE until > ?', istDay()).map((x) => x.card)), asked = SOURCES.flatMap(([what, from]) => (can(staff, what) ? from(staff) : [])).filter((c) => !off.has(c.id)), list = [...new Map(asked.map((c) => [c.id, c])).values()]; // the admin is office and centre in one
  kept.set(key, { at: Date.now(), list });
  return list;
}
export async function answer(id, choice, b, staff) {
  const card = everyCard(staff).find((c) => c.id === id) ?? (can(staff, 'approve') && { lead: leadCard, grant: grantCard }[id.split(':')[0]]?.(Number(id.split(':')[1]))); // companies and calls can also be answered from their list
  if (!card) throw new UserError('Somebody has answered this already.');
  try {
    if (choice === 'later') { putOff(id, 1); return { say: 'I ask again tomorrow.' }; }
    const option = [...card.options, ...(card.rest ?? [])].find((o) => o.id === choice);
    if (!option) throw new UserError('Please choose one of the answers.');
    if (['text', 'amount', 'date', 'number'].includes(option.need) && !clean(b.text)) throw new UserError(`${option.hint.replace(/[.?]?$/, '')}?`);
    const out = await option.run(b, staff.login);
    return typeof out === 'string' ? { say: out } : out;
  } finally { forgetCards(/^(?:quarter|used|ask|pan):/.test(id)); }
}

// ---------- What happened without staff ----------
const since = () => new Date(`${istDay(Date.now() - 864e5)}T00:00:00+05:30`).toISOString().slice(0, 19).replace('T', ' '), NEW = (at) => `${at} >= ?`, WENT = "('sent','delivered','read','simulated')";
export function doneAlone(staff) {
  const n = (sql) => get(sql, since()).n, out = [], add = (count, one, many, list) => { if (count) out.push({ text: `${count.toLocaleString('en-IN')} ${count === 1 ? one : many}`, list }); };
  if (can(staff, 'money')) {
    const WHERE = `r.status = 'matched' AND r.reviewed_by IS NULL AND ${NEW('r.created_at')}`;
    add(n(`SELECT count(*) AS n FROM raw_import r WHERE ${WHERE}`), 'payment found its donor', 'payments found their donor', all(`SELECT r.donation_id AS id, r.source, r.reason AS why, g.amount_paise AS paise, g.intent_id, g.status, d.name, coalesce(d.merged_into, d.id) AS donor FROM raw_import r JOIN donation g ON g.id = r.donation_id JOIN donor d ON d.id = g.donor_id WHERE ${WHERE} ORDER BY r.id DESC LIMIT 20`, since())
      .map((g) => ({ text: `${inr(g.paise)} from ${g.name ?? 'a donor'}`, more: g.why, donor: g.donor, undo: ['bank', 'sms'].includes(g.source) && !g.intent_id && g.status === 'received' ? [g.id] : undefined })));
  }
  if (can(staff, 'donors')) {
    add(n(`SELECT count(*) AS n FROM message WHERE category = 'receipt' AND status IN ${WENT} AND ${NEW('sent_at')}`), 'receipt sent', 'receipts sent');
    add(n(`SELECT count(*) AS n FROM message WHERE category = 'due' AND status IN ${WENT} AND ${NEW('sent_at')}`), 'reminder sent', 'reminders sent');
    add(n(`SELECT count(DISTINCT donor_id) AS n FROM message WHERE direction = 'in' AND donor_id IS NOT NULL AND ${NEW('created_at')}`), 'donor got an answer on WhatsApp', 'donors got an answer on WhatsApp');
  }
  if (can(staff, 'approve')) add(n(`SELECT count(*) AS n FROM activity WHERE status = 'confirmed' AND coalesce(source, source_url) IS NOT NULL AND ${NEW('created_at')}`), 'fact read for the next report', 'facts read for the next report');
  return out;
}
// "Not right": the payment becomes a question again, and a donor who already got the receipt gets a short apology.
export function takeBack(donationId, by) {
  undoMatch(donationId, by);
  soon(tellMistake(donationId));
  forgetCards();
}
