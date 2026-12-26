// The one box on the Today page: a file, a photo, a sentence about cash, or a question. Staff on WhatsApp use the same three functions.
import { createHash } from 'node:crypto';
import { all, get, run, setting, istDay } from './db.js';
import { can } from './auth.js';
import { readCash, niceDate } from './text.js';
import { ai, readPaperReport, readQuestion, MONTHLY } from './ai.js';
import { centreReader, lastDay } from './ledger.js';
import { list, monthName, theCentre } from './notice.js';
import { MONTH, prepareQuarter } from './reports.js';
import { openExport, importExport, groupName } from './groups.js';
import { inr, clean, toPaise, normalPhone, UserError } from './payments.js';
import { importFile, recordCash, claimPayment, resolveImport } from './imports.js';
import { readScreenshot, paymentRef } from './screenshot.js';
import { thankAll, tellSlip } from './chat.js';
import { whyNot } from './outbox.js';
import { addDonor } from './donors.js';
import { newActivity, savePhoto, setPhotoConsent } from './activities.js';
import { soon, person, forgetCards } from './cards.js';
import { ask, KINDS } from './ask.js';
import { openCsrList, addCsrList } from './leads.js';
import { openMembers, saveMembers } from './dues.js';

// The page asks this one question and sends the same file again with the answer.
const mustAsk = (what, text, more) => { throw Object.assign(new UserError(text), { ask: what, ...more }); };

export async function say(text, staff) {
  const t = clean(text, 1000);
  if (!t) throw new UserError('Please type something, or choose a file.');
  const cash = readCash(t, { causes: setting('causes'), centres: all('SELECT name FROM centre') });
  if (cash) return { cash: { ...cash, collected: cash.collected ?? staff.name, text: t } };
  if (can(staff, 'donors')) {
    const out = ask(t), picked = out.examples && await readQuestion(t, KINDS, setting('causes'), istDay()); // the rules did not understand it
    return picked ? ask(t, picked) : out;
  }
  await newActivity(staff.centre_id, staff.id, t);
  forgetCards(false);
  return { say: 'Thank you. Please check it below.' };
}

// Staff saw what was read from their sentence, corrected it if needed, and said yes.
export function saveCash(b, staff) {
  const paise = toPaise(String(b.amount ?? '')), phone = normalPhone(b.phone), name = clean(b.name);
  if (!paise) throw new UserError('Please enter the amount.');
  if (b.phone && !phone) throw new UserError('Please enter a valid phone number.');
  const cash = { paise, name, phone, cause: clean(b.cause), centre: clean(b.centre), collected: clean(b.collected) ?? staff.name, method: b.method === 'cheque' ? 'cheque' : 'cash', text: clean(b.text, 300) ?? `${b.method} ${paise} ${name} ${phone}` };
  let nth = b.second ? 2 : 1, r;
  do r = recordCash({ ...cash, nth }, staff.login); while (r.repeated && b.second && ++nth < 100);
  if (r.repeated) return { again: true, say: 'This was saved today already. Is it a second donation?' };
  if (!name && !phone) resolveImport(r.rawId, { action: 'donor', anonymous: true }, staff.login); // a collection box
  else if (r.done) soon(tellSlip(r.done));
  forgetCards(false);
  if (r.status === 'review') return { say: `${inr(paise)} is noted. Accounts will check which ${name ?? 'donor'} it is.` };
  const donor = r.done && person(get('SELECT coalesce(d.merged_into, d.id) AS id FROM donation g JOIN donor d ON d.id = g.donor_id WHERE g.id = ?', r.done).id);
  return { say: `${inr(paise)} ${donor ? `from ${donor.name} ` : ''}is noted.${donor && !whyNot(donor.id, 'receipt') ? ' The slip is on its way.' : ''} The receipt follows when the bank shows the money.` };
}

export async function drop(data, q, staff) {
  if (!Buffer.isBuffer(data) || !data.length) throw new UserError('This file is empty.');
  const head = data.subarray(0, 4).toString('latin1');
  try {
    if (head === '%PDF') throw new UserError('Numbers in a PDF cannot be read safely. Please download the statement as Excel or CSV from the bank’s website.');
    if (/^(?:\xff\xd8\xff|\x89PNG|RIFF)/.test(head)) return await picture(data, q, staff);
    const chat = openExport(data), csr = !chat && can(staff, 'approve') && openCsrList(data);
    if (csr) { const n = addCsrList(csr, staff.login); return { say: `${csr.length.toLocaleString('en-IN')} lines of the CSR list read. ${n ? `The ${n} companies that pay most for education, health or women near your centres are on the list of new funds.` : 'No company in it paid for education, health or women near your centres.'}` }; }
    const members = !chat && can(staff, 'donors') && openMembers(data);
    if (members) { const { general, life, left } = saveMembers(members, staff.login); return { say: `${general + life} members saved: ${general} general, ${life} life. From 1 March they are asked for the yearly fee.`, notes: left.map((x) => `Left out: ${x}.`) }; }
    return chat ? await groupChat(chat, q, staff) : table(data, q, staff);
  } finally { forgetCards(); }
}
// The export of a centre's WhatsApp group: only what happened at the centre is kept.
async function groupChat(chat, q, staff) {
  if (!can(staff, 'donors')) throw new UserError('Please send this file to the office.');
  const named = centreReader()(`- ${groupName(q.file)}`), given = q.centre && q.centre !== 'several' ? Number(q.centre) : null;
  if (!q.centre && named === undefined) mustAsk('group', `Which centre writes in the group “${groupName(q.file)}”?`);
  const { messages, facts } = await importExport(chat, { centre: given ?? (q.centre ? null : named), file: q.file }, staff.login);
  soon(prepareQuarter(undefined, false));
  return { say: `${messages.toLocaleString('en-IN')} messages read. ${facts || 'None'} of them ${facts === 1 ? 'says' : 'say'} what happened at the centre${facts ? ' and will be used in the report' : ''}. The rest was not kept.` };
}
function table(data, q, staff) {
  if (!can(staff, 'money')) throw new UserError('Only accounts can add this file. Please send it to them.');
  const out = importFile(data, { source: q.source || undefined, unit: q.unit, centre: q.centre, month: q.month, file: q.file }, staff.login);
  if (out.source === 'expense') return { say: [`${out.added} expenses added, ${inr(out.paise)} in all.`, out.repeated && `${out.repeated} were known already.`, out.finished && `${out.finished} donations are now used up.`].filter(Boolean).join(' '), notes: [...out.notes, ...out.skipped.slice(0, 20).map((s) => `Left out: ${s.text}. ${s.why}.`)] };
  soon(thankAll(out.paid));
  const asks = out.review + out.unidentified, rest = out.duplicate + out.ignored;
  return { say: `${out.rows} lines read. ${out.matched} found their donor by themselves${asks ? `, ${asks} ${asks === 1 ? 'needs' : 'need'} an answer` : ''}${rest ? `, ${rest} left out because they are known already or are no donations` : ''}.` };
}

let last = {}; // the page sends the same picture again with the name, and reading it takes a second or two
async function picture(data, q, staff) {
  const key = createHash('sha256').update(data).digest('hex'), forms = ai.on && setting('paperToAI'); // a paper form goes to the AI service only when the admin allowed it
  if (last.key !== key) last = { key };
  if (q.kind === 'paper' && forms) return paper(data, q, staff);
  if (staff.role === 'coordinator') {
    const a = get("SELECT id FROM activity WHERE staff_id = ? AND status != 'void' AND created_at > datetime('now', '-1 day') ORDER BY id DESC LIMIT 1", staff.id);
    if (!q.consent && forms) mustAsk('consent', 'Can any child be recognised in this photo?', { paper: true });
    if (!a) throw new UserError('Please type first what happened that day. Then add the photo.');
    if (!q.consent) mustAsk('consent', 'Can any child be recognised in this photo?');
    setPhotoConsent(savePhoto(a.id, data), q.consent, staff.login);
    return { say: q.consent === 'refused' ? 'Thank you for checking. The photo was not kept.' : 'Thank you. The office looks at it before any donor sees it.' };
  }
  last.ref ??= paymentRef(await readScreenshot(data).catch((e) => { console.error('Picture not read:', e.message); return ''; })) ?? '';
  const { ref } = last;
  if (!ref && forms) mustAsk('kind', 'I found no payment reference in this picture. What is it?');
  if (!ref) throw new UserError('I found no payment reference in this picture. A payment screenshot must show the 12-digit UPI reference.');
  const g = get('SELECT g.amount_paise, g.received_at, g.receipt_no, coalesce(d.merged_into, d.id) AS donor FROM donation g JOIN donor d ON d.id = g.donor_id WHERE g.gateway_id = ?', ref), payer = g && person(g.donor);
  if (g && !get('SELECT coalesce(phone, email, jid, wa_user_id) IS NULL AS nobody FROM donor WHERE id = ?', g.donor).nobody) return { say: `We have it: ${inr(g.amount_paise)} from ${payer.name} on ${niceDate(g.received_at)}${g.receipt_no ? `, receipt ${g.receipt_no}` : ''}.`, people: [payer] };
  if (!q.donor && !q.name) mustAsk('person', `Payment ${ref}${g ? `, ${inr(g.amount_paise)} on ${niceDate(g.received_at)}` : ''}. Who sent this picture?`, { guess: payer?.name });
  const donorId = Number(q.donor) || addDonor({ name: q.name, phone: q.phone }, staff.login), { state, donation } = claimPayment(donorId, { utr: ref }, staff.login), name = person(donorId).name;
  if (state === 'found') { soon(thankAll([donation])); return { say: `Found. The payment belongs to ${name} now${whyNot(donorId, 'receipt') ? '.' : ', and the receipt is on its way.'}` }; }
  if (state === 'other') return { say: 'This payment is recorded for somebody else already. Please look at it together with accounts.', people: [payer] };
  return { say: state === 'known' ? `${name} has the receipt for this payment already.` : state === 'many' ? `${name} has sent many references today. Please check them with the bank.` : `Noted for ${name}. The receipt goes out by itself when the bank shows this payment.` };
}

// The monthly report form of a centre. Handwriting is easy to misread, so a person says yes to the sentence before it counts.
async function paper(data, q, staff) {
  const r = (last.paper ??= await readPaperReport(data)), centre = staff.centre_id ?? (Number(q.centre) || (r?.centre && centreReader()(`- ${r.centre}`)));
  if (!r || !(r.days || r.average || r.held.length)) { last = {}; throw new UserError('The form could not be read. Please take the photo again in good light, with the whole page in the picture.'); }
  if (!centre) mustAsk('centre', 'Which centre is this report from?');
  const month = q.month || r.month;
  if (!month) mustAsk('month', 'Which month is this report for?');
  const place = get('SELECT name FROM centre WHERE id = ?', centre)?.name, open = [r.days && `was open on ${r.days} days`, r.average && `had ${r.average} children on a usual day`].filter(Boolean);
  if (!place) throw new UserError('That centre was not found.');
  const summary = `In ${monthName(month)}, ${theCentre(place)} ${open.length ? open.join(' and ') : 'sent its report'}.${r.held.length ? ` There ${r.held.length > 1 ? 'were' : 'was'} ${list(r.held.map((k) => MONTHLY[k]))}.` : ''}`;
  run("UPDATE activity SET status = 'void' WHERE centre_id = ? AND type = ? AND date = ? AND status = 'draft'", centre, MONTH, lastDay(month));
  run('INSERT INTO activity(centre_id, date, type, summary, raw_text, source, staff_id) VALUES (?,?,?,?,?,?,?)', centre, lastDay(month), MONTH, summary, 'Read from a photo of the monthly report form', 'Monthly report on paper', staff.id);
  return { say: 'Read. Please check the sentence.' };
}
