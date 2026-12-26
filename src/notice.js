// "Your donation has been used": what a donor is told once a donation is spent. Code writes it, staff approve it once a month,
// and some donors are left out by chance, so the app can measure whether the message really brings people back.
import { all, get, run, tx, audit, setting, istDay } from './db.js';
import { sha256 } from './secure.js';
import { queue, whyNot } from './outbox.js';
import { donationState, donationToken, changeExpense, spending, addUp, lastDay } from './ledger.js';
import { UserError } from './payments.js';
import { verdict } from '../public/ui/scenario.js';

const env = process.env, ORG = env.ORG_NAME || 'UPAY', WAIT = 90; // days a donor gets to give again before we count
const nice = (day, parts) => new Date(`${day}T06:30:00Z`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', ...parts, ...(day.slice(0, 4) !== istDay().slice(0, 4) && { year: 'numeric' }) });
export const monthName = (month) => nice(`${month}-01`, { month: 'long' }), dayName = (day) => nice(day, { day: 'numeric', month: 'long' });
export const list = (words) => (words.length > 1 ? `${words.slice(0, -1).join(', ')}${words.some((w) => / and /.test(w)) ? ',' : ''} and ${words.at(-1)}` : words[0] ?? ''); // "snacks and meals, and health care"
export const theCentre = (name) => `the ${/cent(re|er)\b/i.test(name) ? name : `${name} centre`}`;
export const purpose = (s) => (s.centre ? `for ${theCentre(s.centre)}` : s.wish && s.wish.length > 1 ? `for ${s.wish}` : 'for where it is needed most');

// "the Jagdish Nagar centre in December: notebooks and books, room rent, and teachers’ pay". Never an amount: donations are pooled.
export function supported({ parts }) {
  const centres = [...new Set(parts.map((p) => p.centre).filter(Boolean))], months = [...new Set(parts.map((p) => p.month))].map(monthName), labels = addUp(parts, 'label').map((l) => l.name);
  const places = [...(centres.length > 2 ? [`${centres.length} of our centres`] : centres.map(theCentre)), ...(parts.some((p) => !p.centre) ? [`the work of ${ORG}`] : [])];
  return `${list(places)} ${months.length > 2 ? `from ${months[0]} to ${months.at(-1)}` : `in ${list(months)}`}: ${labels.length > 3 ? `${labels.slice(0, 3).join(', ')} and more` : list(labels)}`;
}
const site = () => (env.PUBLIC_URL?.startsWith('https://') || env.WHATSAPP === 'off' ? env.PUBLIC_URL : null); // a phone cannot open http://localhost, but a demo on this computer can
const linkTo = (donationId) => (site() ? `${site()}/g/${donationToken(donationId)}` : null);
export function usedMessage(donationId, donorId) {
  const s = donationState(donationId), d = get('SELECT name, anonymous FROM donor WHERE id = ?', donorId), link = linkTo(donationId), name = d.name && !(d.anonymous && d.name === 'Anonymous') ? d.name : null;
  const others = s.others ? ` ${s.others === 1 ? 'One other donor' : `${s.others} other donors`} helped too.` : '';
  return {
    state: s.state, values: [name ?? 'friend', `${dayName(s.day)} ${purpose(s)}`, supported(s), link ?? ORG], // for the WhatsApp template
    body: [`Namaste${name ? ` ${name}` : ''},`, `The donation you made on ${dayName(s.day)} ${purpose(s)} has been used.${s.dedication ? ` You gave it with the words "${s.dedication}".` : ''}`,
      `It supported ${supported(s)}.${others}`, link && `See what your donation did: ${link}`, '_You get this because you agreed to news from us. Send STOP to end it._'].filter(Boolean).join('\n\n'),
  };
}

// ---------- Who gets it ----------
const ROOT = 'coalesce(d.merged_into, d.id)', GAVE = (when) => `EXISTS (SELECT 1 FROM donor y JOIN donation o ON o.donor_id = y.id WHERE (y.id = ${ROOT} OR y.merged_into = ${ROOT}) AND o.status = 'received' AND ${when})`;
// About regular donors the trials disagree. In Italy (8,591 blood donors) the message lowered giving by 6.9%, and only among those who had given in the year before; in Austria experienced donors gave more. So regular donors are left out until our own numbers are clear.
const REGULAR = GAVE("o.id != g.id AND o.received_at > datetime(g.received_at, '-12 months')");
export const heldBack = (donorId) => parseInt(sha256(`used|${donorId}`).slice(0, 8), 16) % 100 < setting('rules').holdPercent; // chance, but always the same answer for one donor
export function usedAudience(month) {
  const out = { tell: [], hold: [], regular: 0, silent: 0 };
  for (const g of all(`SELECT g.id AS donationId, ${ROOT} AS donorId, u.done >= ? AS fresh, ${REGULAR} AS regular FROM (SELECT x.donation_id, sum(x.paise) AS paise, max(e.spent_on) AS done FROM used x JOIN expense e ON e.id = x.expense_id GROUP BY x.donation_id) u
      JOIN donation g ON g.id = u.donation_id JOIN donor d ON d.id = g.donor_id WHERE g.status = 'received' AND u.paise = g.amount_paise - g.refunded_paise AND u.done <= ?
      AND NOT EXISTS (SELECT 1 FROM message m JOIN report r ON r.id = m.report_id WHERE m.donation_id = g.id AND r.kind = 'used' AND m.status NOT IN ('failed','skipped')) ORDER BY g.received_at, g.id`, `${month}-01`, lastDay(month))) {
    if (g.regular) out.regular += g.fresh; else if (whyNot(g.donorId, 'update')) out.silent += g.fresh; else out[heldBack(g.donorId) ? 'hold' : 'tell'].push(g);
  }
  return out;
}
// Donors who were left out hear it too, once their 90 days are over and they can no longer change the result.
const late = (at) => all(`SELECT m.donation_id AS donationId, ${ROOT} AS donorId FROM message m JOIN report r ON r.id = m.report_id JOIN donation g ON g.id = m.donation_id JOIN donor d ON d.id = m.donor_id
  WHERE m.status = 'held' AND r.decided_at < datetime(?, '-${WAIT} days') AND NOT ${REGULAR} AND NOT EXISTS (SELECT 1 FROM message x WHERE x.donation_id = m.donation_id AND x.id > m.id)`, at).filter((m) => !whyNot(m.donorId, 'update') && donationState(m.donationId).state === 'used');

export const donorsBehind = (from, to) => get(`SELECT count(DISTINCT ${ROOT}) AS n FROM used u JOIN expense e ON e.id = u.expense_id JOIN donation g ON g.id = u.donation_id JOIN donor d ON d.id = g.donor_id WHERE e.spent_on BETWEEN ? AND ?`, from, to).n;

// What one month's list says: money by cause, item, budget head and centre. This is also what the public page shows after the approval.
export function monthFacts(month) {
  const from = `${month}-01`, to = lastDay(month), rows = spending(from, to).map((r) => ({ ...r, cause: r.cause ?? 'Running costs', centre: r.centre ?? 'Head office and zone offices', head: r.head ?? 'No budget head' }));
  return {
    records: [], month, paise: rows.reduce((n, r) => n + r.paise, 0), heads: addUp(rows, 'head'), centres: addUp(rows, 'centre'),
    causes: addUp(rows, 'cause').map((c) => ({ ...c, labels: addUp(rows.filter((r) => r.cause === c.name), 'label') })),
    donors: donorsBehind(from, to),
  };
}
// The newest approval of each month, newest month first.
export const approvedMonths = () => all("SELECT cycle AS month, facts, decided_by, decided_at FROM report WHERE id IN (SELECT max(id) FROM report WHERE kind = 'used' AND status = 'approved' GROUP BY cycle) ORDER BY cycle DESC").map((r) => ({ ...r, facts: JSON.parse(r.facts) }));

// Every month with expenses, newest first, and whether its list is out and still right.
export function months() {
  const approved = new Map(approvedMonths().map((m) => [m.month, m]));
  return all("SELECT substr(spent_on, 1, 7) AS month, count(*) AS lines, sum(amount_paise) AS paise, count(DISTINCT centre_id) AS centres FROM expense WHERE status = 'counted' GROUP BY 1 ORDER BY 1 DESC")
    .map((m) => { const a = approved.get(m.month); return { ...m, approved: a?.decided_at ?? null, changed: !!a && a.facts.paise !== m.paise }; });
}

// Staff approve one month: its list becomes public, and every donor whose donation is now used up is told.
export function tellUsed(month, { anyway }, by, at = 'now') { // only the demo data sets another moment
  if (!/^20\d\d-(?:0[1-9]|1[0-2])$/.test(month)) throw new UserError('Please choose the month.');
  if (trial().verdict === 'hurts' && !anyway) throw new UserError('In our own numbers, donors who got this message gave again less often. Nothing was sent. Please look at the comparison first.');
  const facts = monthFacts(month);
  if (!facts.paise) throw new UserError(`No expenses are recorded for ${monthName(month)} yet.`);
  return tx(() => {
    const reportId = Number(run("INSERT INTO report(kind, cycle, sentences, facts, written_by, status, decided_by, decided_at) VALUES ('used', ?, '[]', ?, 'template', 'approved', ?, datetime(?))", month, JSON.stringify(facts), by, at).lastInsertRowid);
    const again = late(at), { tell, hold } = usedAudience(month);
    for (const g of tell) queue({ ...g, category: 'update', reportId, cycle: month, body: usedMessage(g.donationId, g.donorId).body });
    for (const g of hold) queue({ ...g, category: 'update', reportId, cycle: month, status: 'held', body: 'Not sent. Chance put this donor in the group that is compared with those who were told.' });
    for (const g of again) queue({ ...g, category: 'update', reportId, body: usedMessage(g.donationId, g.donorId).body });
    audit(by, 'used.approve', `report:${reportId}`, { month, paise: facts.paise, told: tell.length, held: hold.length, late: again.length });
    return { id: reportId, told: tell.length + again.length, held: hold.length };
  });
}

const GOT = "('sending','sent','delivered','read','simulated')";
const toldAbout = (expenseId) => all(`SELECT DISTINCT m.donation_id AS donationId, ${ROOT} AS donorId FROM used u JOIN message m ON m.donation_id = u.donation_id JOIN report r ON r.id = m.report_id JOIN donor d ON d.id = m.donor_id
  WHERE u.expense_id = ? AND r.kind = 'used' AND m.status IN ${GOT}`, expenseId);
export const usedBy = (expenseId) => ({ donations: get('SELECT count(*) AS n FROM used WHERE expense_id = ?', expenseId).n, told: toldAbout(expenseId).length });
// A line was wrong. Donors who were told something that is no longer true get a short correction; for the others only their page changes.
export function correctExpense(id, change, by) {
  return tx(() => {
    const told = toldAbout(Number(id)).map((g) => ({ ...g, said: supported(donationState(g.donationId)) }));
    changeExpense(id, change, by);
    const wrong = told.filter((g) => { const s = donationState(g.donationId); return s.state !== 'used' || supported(s) !== g.said; });
    for (const g of wrong) queue({ ...g, category: 'update', body: `A correction. We wrote that your donation of ${dayName(donationState(g.donationId).day)} supported ${g.said}. That was not right, because a line in our records was wrong.${linkTo(g.donationId) ? ` What it really supports is here: ${linkTo(g.donationId)}` : ''}\n\nWe are sorry for the mistake.` });
    return { told: wrong.length };
  });
}

// ---------- Does it work? ----------
// Everyone picked for the message is compared with everyone left out by chance, whether or not it arrived. Both groups get the same reports and the same requests.
export function trial() {
  const sum = { told: { n: 0, again: 0 }, held: { n: 0, again: 0 } };
  let running = 0, next = null;
  for (const m of all(`SELECT m.status = 'held' AS held, date(r.decided_at, '+${WAIT} days') AS ends, r.decided_at < datetime('now', '-${WAIT} days') AS over, ${GAVE(`o.received_at > r.decided_at AND o.received_at <= datetime(r.decided_at, '+${WAIT} days')`)} AS again
      FROM message m JOIN report r ON r.id = m.report_id JOIN donor d ON d.id = m.donor_id WHERE r.kind = 'used' AND m.cycle IS NOT NULL AND m.id = (SELECT min(id) FROM message WHERE donation_id = m.donation_id AND report_id IS NOT NULL)`)) {
    if (!m.over) { running++; next = next && next < m.ends ? next : m.ends; continue; }
    const g = sum[m.held ? 'held' : 'told'];
    g.n++; g.again += m.again;
  }
  return { ...sum, running, next, days: WAIT, ...verdict(sum.told, sum.held) };
}
