// Reimbursement: who paid a bill for the NGO sends its picture on WhatsApp. Somebody else approves it, accounts pay as they always do, and the app records it. The app never moves money.
import { rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { all, get, run, tx, audit, istDay } from './db.js';
import { inr, clean, toPaise, UserError } from './payments.js';
import { readDate, blankDates, niceDate } from './text.js';
import { sha256, signLink } from './secure.js';
import { readScreenshot } from './screenshot.js';
import { MEDIA_DIR, storePicture, setPhotoConsent } from './activities.js';
import { addExpense, sheetLine } from './ledger.js';
import { dayName } from './notice.js';
import { transport } from './whatsapp.js';
import { reply, site } from './chat.js';
import { opt, soon } from './cards.js';

const NO_BILL = 1000_00, MOST = 1e9; // UPAY's Financial Policy: up to ₹1,000 a signed note is enough, above that only with a proper bill
export const bill = { read: readScreenshot }; // on this computer: a bill can hold names, so it goes to no outside service

// ---------- Reading ----------
const SUM = '(\\d{1,3}(?:,\\d{2,3})+(?:\\.\\d{1,2})?|\\d+(?:\\.\\d{1,2})?)', WORD = /\b(?:bills?|claims?|invoice|reimburse\w*|raseed|rasid)\b|बिल|रसीद/i;
const TOTALS = [/grand\s*total|net\s*(?:total|amount|amt|payable)|(?:total|bill)\s*(?:amount|amt)|(?:amount|total)\s*(?:payable|due)/i, /(?<!sub[\s-]*)\btotal\b/i];
// The total of a bill and its day. When two totals disagree, it says nothing and the person is asked.
export function readBill(text, today = istDay()) {
  const lines = text.split('\n'), sums = (re) => [...new Set(lines.filter((l) => re.test(l) && !/\b(?:tax|gst|cgst|sgst|qty|quantity|items?|sav\w+|discount)\b/i.test(l)).map((l) => [...l.matchAll(new RegExp(SUM, 'g'))].at(-1)?.[1]).filter(Boolean).map(toPaise))].filter((p) => p > 0 && p < MOST);
  const found = TOTALS.map(sums).find((s) => s.length) ?? [], on = lines.filter((l) => /\bdate|\bdt\b/i.test(l)).map((l) => readDate(l, today)).find(Boolean) ?? readDate(text, today);
  return { paise: found.length === 1 ? found[0] : null, day: on && on <= today && on > istDay(Date.parse(today) - 366 * 864e5) ? on : null };
}
// "bill ₹640 for notebooks 12 May", "claim 300 auto": what the person wrote themselves.
function readWords(text, loose) {
  const day = /\b(?:today|aaj)\b/i.test(text) ? istDay() : /\b(?:yesterday|kal)\b/i.test(text) ? istDay(Date.now() - 864e5) : readDate(text, istDay()), t = blankDates(text);
  const m = t.match(new RegExp(`(?:₹|\\brs\\.?|\\binr)\\s*${SUM}`, 'i')) ?? t.match(new RegExp(`\\b${SUM}\\s*(?:/-|(?:rs|rupees?|rupaye)\\b)`, 'i')) ?? (loose && t.match(new RegExp(`\\b${SUM}\\b`)));
  const item = (m ? t.replace(m[0], ' ') : t).replace(new RegExp(WORD.source, 'gi'), ' ').replace(/\b(?:today|aaj|yesterday|kal|rs|rupees?)\b/gi, ' ').replace(/\s+/g, ' ').replace(/^(?:\W|\b(?:for|of|ka|ke|ki|on|the|a|my|is|this)\b)+|(?:\W|\b(?:for|of|on)\b)+$/gi, '');
  return { paise: m ? toPaise(m[1]) : null, day, item: clean(item, 120) };
}

// ---------- One claim ----------
const claimOf = (id) => get('SELECT k.*, s.name, s.login, s.phone, c.name AS centre FROM bill k JOIN staff s ON s.id = k.staff_id LEFT JOIN centre c ON c.id = k.centre_id WHERE k.id = ?', id);
const set = (id, fields) => { for (const [k, v] of Object.entries(fields)) run(`UPDATE bill SET ${k} = ? WHERE id = ? AND status = 'draft'`, v, id); };
const on = (day) => (day.slice(0, 4) === istDay().slice(0, 4) ? dayName(day) : niceDate(day)), of = (k) => (k.name.includes(k.centre) ? k.name : `${k.name} (${k.centre ?? 'office'})`);
function remove(k) {
  if (!run("DELETE FROM bill WHERE id = ? AND status = 'draft'", k.id).changes) return;
  if (k.file) rmSync(join(MEDIA_DIR, k.file), { force: true });
}
function begin(c, { paise, day, item }) {
  for (const old of all("SELECT * FROM bill WHERE staff_id = ? AND status = 'draft'", c.staff.id)) remove(old); // left unfinished some days ago
  c.state.claim = Number(run('INSERT INTO bill(staff_id, centre_id, amount_paise, spent_on, item) VALUES (?,?,?,?,?)', c.staff.id, c.staff.centre_id, paise || null, day && day <= istDay() ? day : null, item).lastInsertRowid);
  return claimOf(c.state.claim);
}
async function picture(c, k, data, words) {
  const hash = sha256(data), twin = get("SELECT id FROM bill WHERE hash = ? AND status IN ('waiting','approved','paid')", hash);
  if (twin) { if (!k) return reply(c, { text: `This picture was sent already, as claim ${twin.id}. Type *my bills* to see how it stands.` }); return question(c, k, 'This picture was sent already with another claim.'); }
  const kept = storePicture(data), read = readBill(await bill.read(data).catch((e) => { console.error('Bill not read:', e.message); return ''; }));
  k ??= begin(c, words);
  set(k.id, { ...kept, hash, ...(k.amount_paise ? {} : { amount_paise: read.paise }), ...(k.spent_on ? {} : { spent_on: read.day }) });
  return question(c, k);
}
// Asks only for what is missing, then shows everything once.
function question(c, { id }, before) {
  const k = claimOf(id), s = c.state, text = (t) => [before, t].filter(Boolean).join('\n\n');
  s.claimAsk = !k.amount_paise ? 'amount' : !k.file && k.amount_paise > NO_BILL ? 'bill' : !k.item ? 'item' : !k.spent_on ? 'day' : null;
  if (s.claimAsk === 'amount') return reply(c, { text: text(`${k.file ? 'I cannot read the total for sure. ' : ''}How much did you pay? For example: *640*`) });
  if (s.claimAsk === 'bill') return reply(c, { text: text(`Above ${inr(NO_BILL)} UPAY needs the bill. Please send its photo. Or type *delete*.`) });
  if (s.claimAsk === 'item') return reply(c, { text: text('What was it for? For example: *notebooks*') });
  if (s.claimAsk === 'day') return reply(c, { text: text('Which day did you pay? For example: *12 May*'), options: [opt('c|day|0', 'Today'), opt('c|day|1', 'Yesterday')].map(button) });
  return reply(c, { text: text(`${inr(k.amount_paise)} for ${k.item}, ${on(k.spent_on)}, ${k.centre ?? 'office'}${k.file ? '' : ', without a bill'}. Send it for approval?`), options: [['c|yes', 'Yes'], ['c|change', 'Change something'], ['c|delete', 'Delete']].map(([a, b]) => button({ id: a, label: b })) });
}
const button = ({ id, label }) => ({ id, title: label });
function send(c, k) {
  if (!k.amount_paise || !k.item || !k.spent_on || (!k.file && k.amount_paise > NO_BILL)) return question(c, k);
  run("UPDATE bill SET status = 'waiting' WHERE id = ? AND status = 'draft'", k.id);
  audit(c.staff.login, 'claim.send', `claim:${k.id}`, { paise: k.amount_paise, day: k.spent_on, bill: !!k.file });
  delete c.state.claim;
  const other = get("SELECT 1 FROM staff WHERE active = 1 AND role IN ('admin','accounts') AND id != ?", k.staff_id);
  return reply(c, { text: `Sent as claim ${k.id}. You hear from me when it is decided.${other ? '' : ' At the moment nobody else may approve it. Please tell the admin: a second person is needed.'}` });
}
const STANDS = { waiting: () => 'waits for approval', approved: () => 'approved, accounts pays next', refused: (k) => `refused: ${k.reason}`, paid: (k) => `paid, reference ${k.paid_ref}` };
function mine(c) {
  const list = all("SELECT * FROM bill WHERE staff_id = ? AND status != 'draft' ORDER BY id DESC LIMIT 5", c.staff.id);
  return reply(c, { text: list.length ? list.map((k) => `• ${inr(k.amount_paise)} for ${k.item}, ${on(k.spent_on)}: ${STANDS[k.status](k)}`).join('\n') : HOW });
}
const HOW = 'To get money back, send a photo of the bill with the word *bill*. Without a bill, up to ₹1,000, type for example: *claim 300 auto*.';

// Everything about bills in the chat of a member of staff. False: the message is about something else.
export async function claimSays(c, tap) {
  const { m, state: s } = c, open = s.claim && claimOf(s.claim), k = open?.status === 'draft' ? open : null;
  if (tap?.startsWith('c|photo|') && s.photos?.includes(Number(tap.slice(8)))) { // a photo that came without a word, sent as news from the centre
    if (k?.file) { await question(c, k, 'One bill at a time, please. First this one, then send the photo again with the word *bill*.'); return true; }
    const id = Number(tap.slice(8)), data = readFileSync(join(MEDIA_DIR, get('SELECT file FROM media WHERE id = ?', id).file));
    setPhotoConsent(id, 'refused', c.staff.login); // it never was a photo for donors
    delete s.photos;
    await picture(c, k, data, readWords(''));
    return true;
  }
  if (tap?.startsWith('c|')) {
    const [, what, n] = tap.split('|');
    if (!k) await reply(c, { text: 'This bill is closed already. Type *my bills* to see it.' });
    else if (what === 'yes') await send(c, k);
    else if (what === 'delete') { remove(k); delete s.claim; await reply(c, { text: 'Deleted. Nothing was sent.' }); }
    else if (what === 'day') { set(k.id, { spent_on: istDay(Date.now() - Number(n) * 864e5) }); await question(c, k); }
    else if (what === 'change' && n) { set(k.id, { [{ amount: 'amount_paise', item: 'item', day: 'spent_on' }[n]]: null }); await question(c, k); }
    else await reply(c, { text: 'What should I change?', options: [button({ id: 'c|change|amount', label: 'The amount' }), button({ id: 'c|change|item', label: 'What it was for' }), button({ id: 'c|change|day', label: 'The day' })] });
    return true;
  }
  if (m.photo && (WORD.test(m.text) || k)) {
    if (k?.file) await question(c, k, 'One bill at a time, please. First this one, then send the next photo again.');
    else await picture(c, k, await m.photo(), readWords(m.text));
    return true;
  }
  if (tap || m.photo || m.file || !m.text || s.typing) return false;
  const text = m.text.trim();
  if (/^\W*(?:my|mere|meri)\s+(?:bills?|claims?)\W*$/i.test(text)) { await mine(c); return true; }
  if (/^\W*(?:bills?|claims?|reimburse\w*)\W*$/i.test(text)) { await reply(c, { text: HOW }); return true; }
  if (!k || !s.claimAsk) {
    if (k && /^(?:yes|haa?n|ji|ok)\b\W*$/i.test(text)) { await send(c, k); return true; }
    if (!/^\W*(?:claim|reimburse\w*)\b/i.test(text)) return false;
    if (k?.file) { await question(c, k, 'One bill at a time, please. First this one.'); return true; }
    await question(c, begin(c, readWords(text, true)));
    return true;
  }
  // The answer to the open question.
  if (/^(?:delete|cancel|back|wapas|no)$/i.test(text)) { remove(k); delete s.claim; await reply(c, { text: 'Deleted. Nothing was sent.' }); return true; }
  const w = readWords(text, true);
  if (s.claimAsk === 'amount' || s.claimAsk === 'bill') { if (w.paise > 0 && w.paise < MOST) set(k.id, { amount_paise: w.paise }); }
  else if (s.claimAsk === 'item') set(k.id, { item: clean(text, 120) });
  else if (w.day && w.day <= istDay()) set(k.id, { spent_on: w.day });
  else { await question(c, k, 'I need a day that is not in the future.'); return true; }
  await question(c, k);
  return true;
}

// ---------- The two questions for the office ----------
// Everybody who sent a bill hears by itself what happened to it.
function tell(k, news) {
  if (k.phone) soon(transport.send({ phone: k.phone, open: false }, { text: `Your bill of ${inr(k.amount_paise)} ${news}`, template: { name: 'bill_news', values: [k.name, inr(k.amount_paise), news] } }));
}
function decide(k, from, fields, by) {
  if (k.login === by) throw new UserError('Nobody decides about their own bill.');
  if (!run(`UPDATE bill SET ${Object.keys(fields).map((f) => `${f} = ?`).join(', ')} WHERE id = ? AND status = ?`, ...Object.values(fields), k.id, from).changes) throw new UserError('Somebody has answered this already.');
  audit(by, `claim.${fields.status}`, `claim:${k.id}`, fields);
}
const now = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const refuse = (k, from) => opt('no', from === 'waiting' ? 'Refuse' : 'Do not pay it', ({ text }, by) => {
  decide(k, from, { status: 'refused', reason: clean(text, 200), decided_by: by, decided_at: now() }, by);
  tell(k, `was not approved: ${clean(text, 200)}`);
  return `Refused. ${k.name} gets your reason.`;
}, { need: 'text', hint: `Why not? ${k.name} reads this` });
function warnings(k) {
  const same = get("SELECT k.id, s.name FROM bill k JOIN staff s ON s.id = k.staff_id WHERE k.id != ? AND k.status IN ('waiting','approved','paid') AND k.amount_paise = ? AND k.spent_on = ? AND k.centre_id IS ?", k.id, k.amount_paise, k.spent_on, k.centre_id);
  const noBill = k.file ? null : get("SELECT sum(amount_paise) AS paise FROM bill WHERE staff_id = ? AND file IS NULL AND status IN ('waiting','approved','paid') AND substr(spent_on, 1, 7) = ?", k.staff_id, k.spent_on.slice(0, 7)).paise;
  return [same && `Careful: claim ${same.id} from ${same.name} has the same amount, day and centre.`, sheetLine({ spent: k.spent_on, centre: k.centre_id, paise: k.amount_paise }) && 'Careful: the expense sheet of this centre has a line with the same amount.',
    noBill && `No bill. Without bills ${k.name} asks for ${inr(noBill)} in this month.`].filter(Boolean).join(' ');
}
// Without "auto": the autopilot never answers these. Your own bill is not shown to you.
export function claimCards(staff) {
  return all("SELECT id FROM bill WHERE status IN ('waiting','approved') AND staff_id != ? ORDER BY id LIMIT 30", staff.id ?? 0).map(({ id }) => {
    const k = claimOf(id), link = k.file && signLink(`/bill/${k.id}`, 24 * 60), show = link && { photo: link, url: site() ? site() + link : undefined };
    if (k.status === 'waiting') return { id: `claim:${k.id}`, text: `${of(k)} paid ${inr(k.amount_paise)} for ${k.item} on ${on(k.spent_on)}. Approve it?`, more: warnings(k), ...show, options: [
      opt('yes', 'Approve', (_x, by) => { decide(k, 'waiting', { status: 'approved', decided_by: by, decided_at: now() }, by); tell(k, 'is approved. Accounts pays it next.'); return 'Approved. Now accounts pays it.'; }), refuse(k, 'waiting')] };
    return { id: `repay:${k.id}`, text: `Pay ${inr(k.amount_paise)} to ${of(k)}, by bank or UPI.`, more: [`Claim ${k.id}: ${k.item}, ${on(k.spent_on)}, approved by ${k.decided_by}.`, k.phone && `Phone +${k.phone}.`].filter(Boolean).join(' '), ...show, options: [
      opt('paid', 'It is paid', ({ text }, by) => paid(k, text, by), { need: 'text', hint: 'Reference number of the payment' })], rest: [refuse(k, 'approved')] };
  });
}
function paid(k, text, by) {
  const ref = clean(text, 60), line = tx(() => {
    decide(k, 'approved', { status: 'paid', paid_ref: ref, paid_by: by, paid_at: now() }, by);
    const e = addExpense({ key: `claim:${k.id}`, voucher: `Claim ${k.id}`, spent: k.spent_on, centre: k.centre_id, item: k.item, paise: k.amount_paise }, by);
    if (e) run('UPDATE bill SET expense_id = ? WHERE id = ?', e.id, k.id);
    return e;
  });
  tell(k, `is paid to you. Reference ${ref}. Thank you!`);
  return `Saved. ${!line ? 'The bill is from before the list of expenses starts, so it is not added there.' : line.before ? 'It is in the expense sheet already, so it is not counted again.' : `It is in the expenses now: ${line.label}${line.cause ? `, ${line.cause}` : ''}.`}`;
}
