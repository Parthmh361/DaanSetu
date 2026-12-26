// A birthday is saved only when the donor tells us. Once a year it brings a greeting; as an age group it helps to plan.
import { all, get, run, tx, audit, setting, saveSetting, istDay } from './db.js';
import { UserError } from './payments.js';
import { whyNot, queue } from './outbox.js';
import { opt } from './cards.js';
import { donateLink } from './reports.js';

const ORG = process.env.ORG_NAME || 'UPAY';
// Empty is a fine answer. A child's data needs a parent's consent by law, so only adults are saved.
export function readBirthday(value) {
  if (!value) return null;
  const real = /^\d{4}-\d\d-\d\d$/.test(value) && new Date(`${value}T00:00:00Z`), today = istDay();
  if (!real || Number.isNaN(+real) || real.toISOString().slice(0, 10) !== value || value > today || value < `${today.slice(0, 4) - 110}-01-01`) throw new UserError('Please enter the full date of birth.');
  if (value > `${today.slice(0, 4) - 18}${today.slice(4)}`) throw new UserError('We save birthdays of adults only.');
  return value;
}
export function saveBirthday(donorId, value) {
  const day = readBirthday(value);
  if (!day) throw new UserError('Please enter the full date of birth.');
  run('UPDATE donor SET birthday = ? WHERE id = ?', day, donorId);
  audit('donor', 'birthday.saved', `donor:${donorId}`);
}
// Who has their birthday today and may be written to. Born on 29 February: on the 28th in other years.
function today() {
  const day = istDay(), md = day.slice(5), days = md === '02-28' && new Date(Date.UTC(day.slice(0, 4), 1, 29)).getUTCMonth() === 2 ? [md, '02-29'] : [md, md];
  return all("SELECT id, name FROM donor WHERE substr(birthday, 6) IN (?,?) AND merged_into IS NULL AND NOT EXISTS (SELECT 1 FROM audit_log WHERE action = 'birthday.sent' AND target = 'donor:' || donor.id AND at > datetime('now', '-300 days'))", ...days)
    .map((d) => ({ ...d, as: !whyNot(d.id, 'appeal') ? 'appeal' : !whyNot(d.id, 'update') ? 'update' : null })).filter((d) => d.as);
}
// The invitation goes only to those who agreed to requests and were not asked in the last 30 days; everybody else gets the greeting alone.
const greeting = (d) => `Namaste${d.name ? ` ${d.name}` : ''},\n\nMany happy returns of the day from all of us at ${ORG}!${d.as === 'appeal' ? ` If you would like to celebrate with the children, you can make a birthday donation${donateLink() ? `: ${donateLink()}` : '.'}` : ''}\n\n_Send STOP and we will not write again._`;
export function sendBirthdays(by = 'DaanSetu') {
  return tx(() => { const list = today(); for (const d of list) { queue({ donorId: d.id, category: d.as, body: greeting(d) }); audit(by, 'birthday.sent', `donor:${d.id}`); } return list.length; });
}
// Every hour, once staff allowed it, and not before nine in the morning.
export const birthdaysAlone = () => (setting('birthdaysAlone') && new Date(Date.now() + 330 * 60000).getUTCHours() >= 9 ? sendBirthdays() : 0);
export function birthdayCards() {
  const list = setting('birthdaysAlone') ? [] : today();
  // Under the autopilot the words are previewed once; from then on the wishes go out every morning.
  return list.length ? [{ id: `birthday:${istDay()}`, auto: { key: 'birthday', run: 'always', news: 'birthday wishes, every morning from now on and always with these words', words: greeting({ as: 'appeal' }) }, text: `${list.length === 1 ? `${list[0].name ?? 'One donor'} has` : `${list.length.toLocaleString('en-IN')} donors have`} a birthday today. Send our wishes?`, sample: greeting(list[0]), options: [
    opt('send', 'Send', (_x, by) => { const n = sendBirthdays(by); return `On its way to ${n.toLocaleString('en-IN')} ${n === 1 ? 'donor' : 'donors'}.`; }),
    opt('always', 'Send, and do it by yourself from now on', (_x, by) => { saveSetting('birthdaysAlone', true); audit(by, 'birthday.alone'); sendBirthdays(by); return 'On its way. From now on I send birthday wishes by myself, always with these words.'; }),
    opt('no', 'Not today', (_x, by) => { for (const d of list) audit(by, 'birthday.sent', `donor:${d.id}`, { skipped: true }); return 'Nothing goes out today.'; })] }] : [];
}
