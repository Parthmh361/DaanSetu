// Money that is due: the yearly fee of members, monthly donations, and what somebody promised on the phone.
// Two messages at most, then a person calls. Any payment that fits closes it, however it came in.
import { all, get, run, tx, audit, setting, istDay, MINE } from './db.js';
import { inr, clean, normalPhone, normalEmail, findDonor, UserError } from './payments.js';
import { niceDate, readDate, readAmount } from './text.js';
import { readTable } from './sheet.js';
import { queue, whyNot } from './outbox.js';
import { addDonor } from './donors.js';
import { opt, person, addNote, putOff } from './cards.js';

const plus = (day, n) => istDay(Date.parse(`${day}T06:00:00Z`) + n * 864e5), NAME = { member: 'yearly member fee', monthly: 'monthly donation', promise: 'promised donation' };
export const FEE = 'Membership fee'; // the money rules count it as "where needed most"
// The same day next month; the 31st becomes the 28th, so no month is left out.
export const nextMonth = (day) => { const [y, m, d] = day.split('-').map(Number); return `${m === 12 ? y + 1 : y}-${String((m % 12) + 1).padStart(2, '0')}-${String(Math.min(d, 28)).padStart(2, '0')}`; };
const add = (donorId, kind, paise, on, cause) => run('INSERT INTO due(donor_id, kind, amount_paise, due_on, cause) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING', donorId, kind, paise, on, cause ?? null).changes;

export function startMonthly(donorId, paise, by) {
  tx(() => {
    run("UPDATE subscription SET status = 'cancelled' WHERE donor_id = ? AND status = 'active'", donorId);
    run("INSERT INTO subscription(donor_id, amount_paise, status, next_charge) VALUES (?,?,'active',?)", donorId, paise, nextMonth(istDay()));
    audit(by, 'monthly.start', `donor:${donorId}`, { paise });
  });
  return nextMonth(istDay());
}
export function promise(donorId, { paise, on, cause }, by) {
  if (!(paise > 0)) throw new UserError('How much did they promise?');
  if (!/^\d{4}-\d\d-\d\d$/.test(on ?? '') || on < istDay() || on > plus(istDay(), 366)) throw new UserError('Please choose a day from today on.');
  if (!add(donorId, 'promise', paise, on, cause)) throw new UserError('This promise is saved already.');
  audit(by, 'due.promise', `donor:${donorId}`, { paise, on });
}
// "2000 on 5 January": both must be there. A date without a year is the next one.
const promised = (text) => { const on = readDate(text, plus(istDay(), 364)), { amount } = readAmount(text); if (!amount || !on) throw new UserError('Please type how much and when, for example: 2000 on 5 January.'); return { paise: Math.round(amount * 100), on }; };

// ---------- What became due, and what was paid ----------
function collect(today) {
  for (const s of all("SELECT s.id, s.amount_paise, s.next_charge, coalesce(d.merged_into, d.id) AS donor FROM subscription s JOIN donor d ON d.id = s.donor_id WHERE s.status = 'active' AND s.next_charge <= ?", today)) {
    let on = s.next_charge;
    while (nextMonth(on) <= today) on = nextMonth(on); // the app was off for some months: only the last one is asked for
    add(s.donor, 'monthly', s.amount_paise, on, get(`SELECT cause FROM donation WHERE donor_id ${MINE} AND status = 'received' ORDER BY received_at DESC LIMIT 1`, s.donor, s.donor)?.cause);
    run('UPDATE subscription SET next_charge = ? WHERE id = ?', nextMonth(on), s.id);
  }
  const year = today.slice(0, 4), fee = setting('memberFee');
  if (today.slice(5, 7) === '03') for (const d of all(`SELECT id, member FROM donor m WHERE member IS NOT NULL AND merged_into IS NULL AND opted_out_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM due WHERE donor_id = m.id AND kind = 'member' AND due_on = ?) AND NOT EXISTS (SELECT 1 FROM donation g JOIN donor x ON x.id = g.donor_id WHERE coalesce(x.merged_into, x.id) = m.id AND g.status = 'received' AND g.cause = ? AND g.received_at >= ?)`, `${year}-03-31`, FEE, `${year}-01-01`)) if (fee[d.member] > 0) add(d.id, 'member', fee[d.member] * 100, `${year}-03-31`, FEE);
}
// A monthly giver who sent half as much or more has given this month; a fee or a promise must be complete.
function closePaid() {
  for (const d of all("SELECT * FROM due WHERE status = 'open'")) {
    const g = get(`SELECT id FROM donation WHERE donor_id IN (SELECT id FROM donor WHERE coalesce(merged_into, id) = (SELECT coalesce(merged_into, id) FROM donor WHERE id = ?)) AND status = 'received' AND received_at >= ? AND amount_paise >= ?
      AND id NOT IN (SELECT donation_id FROM due WHERE donation_id IS NOT NULL) ORDER BY id LIMIT 1`, d.donor_id, d.kind === 'monthly' ? plus(d.due_on, -10) : d.since.slice(0, 10), d.kind === 'monthly' ? d.amount_paise / 2 : d.amount_paise);
    if (g) run("UPDATE due SET status = 'paid', donation_id = ? WHERE id = ?", g.id, d.id);
  }
}
const WAIT = { member: [14, 7], monthly: [3, 3], promise: [3, 3] }; // days from the first message to the second, and from there to a call
const CALL_FROM = 100000; // paise: a person calls about a missed donation of this size or more
const FIRST = { member: (x, d) => `your yearly member fee of ${x} is due by ${niceDate(d.due_on)}`, monthly: (x) => `today is the day of your monthly donation of ${x}`, promise: (x) => `you told us that you would like to give ${x} around today` };
const SECOND = { ...FIRST, monthly: (x, d) => `your monthly donation of ${x} was due on ${niceDate(d.due_on)}`, promise: (x, d) => `you wanted to give ${x} on ${niceDate(d.due_on)}` };
const words = (d, name) => `Namaste${name ? ` ${name}` : ''},\n\n${d.told ? 'a small reminder: ' : ''}${(d.told ? SECOND : FIRST)[d.kind](`*${inr(d.amount_paise)}*${d.cause && d.kind !== 'member' ? ` for ${d.cause}` : ''}`, d)}.\n\nReply *PAY* and I send you the payment link.${d.told ? ' If you have paid already, thank you: please send me the reference number or a screenshot.' : ''}\n\n_Send STOP to end all reminders._`;
// Runs every hour. A donor with an open complaint is left in peace until it is settled.
export function runDues(today = istDay()) {
  return tx(() => {
    collect(today);
    closePaid();
    // Two reminders are enough for a small amount: with the autopilot nobody is asked to call about it. The next month begins afresh.
    if (setting('autopilot')) for (const d of all("SELECT id, kind, told_at FROM due WHERE status = 'open' AND told = 2 AND kind != 'member' AND amount_paise < ?", CALL_FROM)) if (today >= plus(d.told_at, WAIT[d.kind][1])) run("UPDATE due SET status = 'stopped' WHERE id = ?", d.id);
    let sent = 0;
    for (const d of all("SELECT u.*, r.id AS root, r.name FROM due u JOIN donor x ON x.id = u.donor_id JOIN donor r ON r.id = coalesce(x.merged_into, x.id) WHERE u.status = 'open' AND u.told < 2")) {
      if (today < (d.told ? plus(d.told_at, WAIT[d.kind][0]) : d.kind === 'member' ? `${d.due_on.slice(0, 4)}-03-01` : d.due_on)) continue;
      const why = whyNot(d.root, 'due');
      if (why === 'A complaint is open') continue;
      if (why === 'Asked us to stop') { run("UPDATE due SET status = 'stopped' WHERE id = ?", d.id); continue; }
      if (why) { run('UPDATE due SET told = 2, told_at = ? WHERE id = ?', plus(today, -30), d.id); continue; } // no way to write: a person decides at once
      queue({ donorId: d.root, category: 'due', body: words(d, d.name) });
      run('UPDATE due SET told = told + 1, told_at = ? WHERE id = ?', today, d.id);
      sent++;
    }
    return sent;
  });
}
export const openDue = (donorId) => get(`SELECT * FROM due WHERE donor_id ${MINE} AND status = 'open' AND told > 0 ORDER BY due_on LIMIT 1`, donorId, donorId) ?? null;

// ---------- Calls ----------
const lastNote = (id) => { const n = get(`SELECT text, at FROM note WHERE donor_id ${MINE} ORDER BY id DESC LIMIT 1`, id, id); return n && `Last note, ${niceDate(n.at)}: ${n.text}`; };
const phoneOf = (id) => { const { phone, email } = get('SELECT phone, email FROM donor WHERE id = ?', id); return phone ? `+${phone}` : email ?? 'We have no phone number.'; };
const newDate = (id) => opt('date', 'They will pay later', ({ text }, by) => { const d = get('SELECT * FROM due WHERE id = ?', id); promise(d.donor_id, { paise: d.amount_paise, on: text, cause: d.cause }, by); run("UPDATE due SET status = 'stopped' WHERE id = ?", id); return `Noted. I write to them on ${niceDate(text)}.`; }, { need: 'date', hint: 'On which day?', ahead: true });
export function dueCards() {
  closePaid();
  const today = istDay();
  return all("SELECT u.*, coalesce(x.merged_into, x.id) AS root FROM due u JOIN donor x ON x.id = u.donor_id WHERE u.status = 'open' AND u.told = 2 ORDER BY u.amount_paise DESC, u.id LIMIT 200").filter((d) => today >= plus(d.told_at, WAIT[d.kind][1])).slice(0, 15).map((d) => {
    const p = person(d.root), id = `due:${d.id}`;
    return { id, donor: d.root, text: `${p.name}: the ${NAME[d.kind]} of ${inr(d.amount_paise)}, due on ${niceDate(d.due_on)}, has not come. Please call.`, more: [phoneOf(d.root), lastNote(d.root), `You could say: “Thank you for supporting us. Shall I send you the payment link again?”`].filter(Boolean).join('\n'), options: [
      newDate(d.id),
      opt('paid', 'They say it is paid', ({ text }, by) => { addNote({ donorId: d.root }, `Says it is paid: ${text}`, by); putOff(id, 3); return 'Noted. I look for the payment and ask again in three days if it is not there.'; }, { need: 'text', hint: 'How and when? A reference number helps' }),
      opt('quiet', 'Nobody answered', () => { putOff(id, 2); return 'I ask again in two days.'; }),
      opt('end', d.kind === 'member' ? 'No longer a member' : 'They do not want to', ({ text }, by) => {
        if (clean(text)) addNote({ donorId: d.root }, text, by);
        run("UPDATE due SET status = 'stopped' WHERE id = ?", d.id);
        if (d.kind === 'monthly') run(`UPDATE subscription SET status = 'cancelled' WHERE donor_id ${MINE}`, d.root, d.root);
        if (d.kind === 'member') run('UPDATE donor SET member = NULL WHERE id = ?', d.root);
        audit(by, 'due.end', `donor:${d.root}`, { kind: d.kind });
        return 'Noted. They get no more reminders for this.';
      })] };
  });
}
// Who gave a lot and has stopped is worth a call more than a message. Three a day at most.
export function callCards() {
  if (get("SELECT count(*) AS n FROM audit_log WHERE action = 'donor.called' AND date(at, '+330 minutes') = ?", istDay()).n > 2) return [];
  return all(`SELECT s.donor_id AS id, s.reason FROM score s JOIN donor d ON d.id = s.donor_id WHERE s.action = 'call' AND d.opted_out_at IS NULL AND d.phone IS NOT NULL AND NOT EXISTS (SELECT 1 FROM note WHERE donor_id = d.id AND at > datetime('now', '-60 days'))
    AND NOT EXISTS (SELECT 1 FROM later WHERE card = 'call:' || d.id AND until > ?) ORDER BY s.value_paise DESC LIMIT 1`, istDay()).map(({ id, reason }) => {
    const p = person(id), note = (text, by) => { addNote({ donorId: id }, text, by); audit(by, 'donor.called', `donor:${id}`); };
    return { id: `call:${id}`, donor: id, text: `Please call ${p.name}.`, more: [phoneOf(id), `${reason}.`, p.more.match(/last gave.*/)?.[0].replace(/^l/, 'L')].filter(Boolean).join('\n'), options: [
      opt('talked', 'I called them', ({ text }, by) => { note(text, by); return 'Noted on their page.'; }, { need: 'text', long: true, hint: 'What did they say?' }),
      opt('promise', 'They promised a donation', ({ text }, by) => { const what = promised(text ?? ''); promise(id, what, by); note(`Promised ${text}`, by); return `Noted. I send the payment link on ${niceDate(what.on)}.`; }, { need: 'text', hint: 'How much, and when? For example: 2000 on 5 January' }),
      opt('quiet', 'Nobody answered', () => { putOff(`call:${id}`, 5); return 'I ask again in five days.'; }),
      opt('no', 'No need to call', (_x, by) => { putOff(`call:${id}`, 90); audit(by, 'donor.called', `donor:${id}`); return 'All right.'; })] };
  });
}

// ---------- The list of members ----------
const COLUMN = { name: /\bname\b/i, phone: /phone|mobile|whatsapp|contact/i, email: /mail/i, type: /type|categor|kind|^member(?:ship)?$/i };
// A table with a column about membership and one with names. Anything else is not a list of members.
export function openMembers(data) {
  let sheets;
  try { sheets = readTable(data); } catch { return null; }
  for (const { name: sheet, rows } of sheets) {
    const at = rows.slice(0, 10).findIndex((r) => r.some((c) => COLUMN.name.test(c)) && r.some((c) => COLUMN.phone.test(c) || COLUMN.email.test(c)) && r.some((c) => /member/i.test(c)));
    if (at < 0 || rows[at].some((c) => /amount|voucher|particulars/i.test(c))) continue;
    const col = Object.fromEntries(Object.entries(COLUMN).map(([k, re]) => [k, rows[at].findIndex((c) => re.test(c.trim()))]));
    return rows.slice(at + 1).map((r) => ({ ...Object.fromEntries(Object.entries(col).map(([k, i]) => [k, i < 0 ? '' : String(r[i] ?? '').trim()])), sheet }));
  }
  return null;
}
export function saveMembers(rows, by) {
  const out = { general: 0, life: 0, left: [] };
  tx(() => {
    for (const r of rows.filter((x) => x.name)) {
      const phone = normalPhone(r.phone), email = normalEmail(r.email), member = /life/i.test(`${r.type} ${r.sheet}`) ? 'life' : 'general';
      if (!phone && !email) { out.left.push(`${r.name}: no phone number or email`); continue; }
      const id = findDonor({ phone, email }) ?? addDonor({ name: r.name, phone, email }, by);
      run('UPDATE donor SET member = ? WHERE id = ?', member, id);
      out[member]++;
    }
    audit(by, 'member.import', null, { general: out.general, life: out.life });
  });
  return out;
}
