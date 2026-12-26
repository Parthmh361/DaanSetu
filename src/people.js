// Everything about one person in one place, for the People page, the search in a question, and staff on WhatsApp.
import { readBirthday } from './birthdays.js';
import { all, get, run, tx, audit, istDay, MINE } from './db.js';
import { clean, inr, normalPhone, normalEmail, expireOld, UserError } from './payments.js';
import { agreed } from './outbox.js';
import { stopOutreach } from './donors.js';
import { donationToken, start } from './ledger.js';
import { niceDate } from './text.js';

const like = (q) => `%${String(q).replace(/[\\%_]/g, '\\$&')}%`, digits = (q) => { const d = String(q).replace(/\D/g, ''); return d.length >= 4 && !/[a-z]{3}/i.test(q) ? `%${d.slice(-10)}%` : null; };
// Lists staff really ask for. Each is a condition on the donor d and its score s.
export const FIND = {
  members: ['Members', 'd.member IS NOT NULL'], companies: ['Companies', "d.type = 'corporate'"],
  monthly: ['Give every month', "EXISTS (SELECT 1 FROM subscription x WHERE x.donor_id = d.id AND x.status = 'active')"], stopped: ['Stopped giving', "s.segment = 'Lapsed'"],
  call: ['High donations: call them', "s.action = 'call'"], lost: ['No phone number or email', 'coalesce(d.phone, d.email, d.jid, d.wa_user_id) IS NULL AND d.anonymous = 0'],
};
const GIVEN = "FROM donation WHERE status = 'received' AND donor_id IN (SELECT id FROM donor x WHERE x.id = d.id OR x.merged_into = d.id)";
export function searchPeople({ q, find, limit = 50, offset = 0 }) {
  const text = clean(q), hit = text && get('SELECT donor_id FROM donation WHERE receipt_no = ? OR gateway_id = ?', text.toUpperCase(), text)?.donor_id; // a receipt number or a bank reference names one person
  return all(`SELECT d.id, d.name, d.phone, d.email, d.city, d.type, d.member, d.opted_out_at, (SELECT max(received_at) ${GIVEN}) AS last_donation, (SELECT sum(amount_paise - refunded_paise) ${GIVEN}) AS total
    FROM donor d LEFT JOIN score s ON s.donor_id = d.id WHERE d.merged_into IS NULL AND ${FIND[find]?.[1] ?? '1'} AND (? IS NULL OR d.id = (SELECT coalesce(merged_into, id) FROM donor WHERE id = ?) OR d.name LIKE ? ESCAPE '\\' OR d.email LIKE ? ESCAPE '\\' OR d.phone LIKE ?)
    ORDER BY s.value_paise DESC, d.id DESC LIMIT ? OFFSET ?`, text, hit ?? null, text && like(text), text && like(text), text && digits(text), limit, Math.max(0, Number(offset) || 0));
}
export const theDonor = (id) => get('SELECT * FROM donor WHERE id = (SELECT coalesce(merged_into, id) FROM donor WHERE id = ?)', Number(id)) ?? (() => { throw new UserError('That person was not found.'); })();

const SHOWN = { in: 'wrote', receipt: 'receipt', due: 'reminder', update: 'news', appeal: 'request', chat: 'message' };
export function onePerson(id) {
  expireOld();
  const { pan_enc, jid, wa_user_id, ...d } = theDonor(id), two = [d.id, d.id], score = get('SELECT segment, action, reason FROM score WHERE donor_id = ?', d.id), sum = get(`SELECT count(*) AS n, coalesce(sum(amount_paise - refunded_paise), 0) AS paise, min(received_at) AS first, max(received_at) AS last FROM donation WHERE status = 'received' AND donor_id ${MINE}`, ...two);
  const due = get(`SELECT kind, amount_paise, due_on, told FROM due WHERE donor_id ${MINE} AND status = 'open' ORDER BY due_on LIMIT 1`, ...two), task = get(`SELECT kind, note FROM task WHERE donor_id ${MINE} AND closed_at IS NULL ORDER BY id DESC LIMIT 1`, ...two);
  const donations = tx(() => all(`SELECT g.*, c.name AS centre FROM donation g LEFT JOIN centre c ON c.id = g.centre_id WHERE g.donor_id ${MINE} ORDER BY g.received_at DESC, g.id DESC LIMIT 100`, ...two)
    .map(({ view_token, ...g }) => ({ kind: 'donation', at: g.received_at, ...g, url: g.status === 'received' && istDay(Date.parse(`${g.received_at.replace(' ', 'T')}Z`)) >= start() ? `/g/${view_token ?? donationToken(g.id)}` : null })));
  return {
    ...d, has_pan: !!pan_enc, on_whatsapp: !!(jid || wa_user_id || d.phone), sum, updates: agreed(d.id, 'updates'), appeals: agreed(d.id, 'appeals'),
    next: task ? `Open question: ${task.note}` : due ? `${{ member: 'The yearly member fee', monthly: 'The monthly donation', promise: 'A promised donation' }[due.kind]} of ${inr(due.amount_paise)} is due on ${niceDate(due.due_on)}.${due.told ? ' A reminder went out.' : ''}` : score?.reason ?? null,
    timeline: [...donations,
      ...all(`SELECT id, direction, category, body, status, detail, created_at AS at FROM message WHERE donor_id ${MINE} ORDER BY id DESC LIMIT 80`, ...two).map(({ direction, category, ...m }) => ({ kind: direction === 'in' ? 'in' : 'out', what: SHOWN[direction === 'in' ? 'in' : category], ...m })),
      ...all(`SELECT id, text AS body, by, at FROM note WHERE donor_id ${MINE} ORDER BY id DESC LIMIT 40`, ...two).map((n) => ({ kind: 'note', ...n }))].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 120),
    requests: all(`SELECT id, ref_code, payable_paise, purpose, reported_utr, created_at FROM intent WHERE status IN ('created','donor_reported') AND donor_id ${MINE} ORDER BY id DESC LIMIT 5`, ...two),
    monthly: all(`SELECT * FROM subscription WHERE status != 'cancelled' AND donor_id ${MINE}`, ...two), proof: get(`SELECT proof, given_at FROM consent WHERE donor_id ${MINE} AND withdrawn_at IS NULL ORDER BY id DESC LIMIT 1`, ...two) ?? null,
    sponsorships: all(`SELECT s.id, s.child_code, s.started_on, c.name AS centre FROM sponsorship s JOIN child k ON k.code = s.child_code JOIN centre c ON c.id = k.centre_id WHERE s.ended_on IS NULL AND s.donor_id ${MINE}`, ...two),
    merges: all('SELECT m.id, m.by, m.at, d.name FROM merge_log m JOIN donor d ON d.id = m.from_id WHERE m.to_id = ? AND m.undone_at IS NULL ORDER BY m.id DESC', d.id),
  };
}
export function savePerson(id, b, by) {
  const d = theDonor(id), phone = normalPhone(b.phone), email = normalEmail(b.email);
  if ((b.phone && !phone) || (b.email && !email)) throw new UserError(b.phone && !phone ? 'Please enter a valid phone number.' : 'Please enter a valid email address.');
  run('UPDATE donor SET name = ?, phone = ?, email = ?, city = ?, address = ?, type = ?, member = ?, birthday = ?, anonymous = ?, jid = CASE WHEN phone IS ? THEN jid END WHERE id = ?', clean(b.name), phone, email, clean(b.city), clean(b.address, 300), b.type === 'corporate' ? 'corporate' : 'individual', ['general', 'life'].includes(b.member) ? b.member : null, readBirthday(b.birthday), b.anonymous ? 1 : 0, phone, d.id);
  audit(by, 'donor.edit', `donor:${d.id}`, { before: { name: d.name, phone: d.phone, email: d.email }, after: { name: clean(b.name), phone, email } });
}

// The donor asked us to delete what we know about them. The donations stay in the books without a name, and so do the lines the bank wrote.
export function erasePerson(id, reason, by) {
  const d = theDonor(id);
  if (!clean(reason)) throw new UserError('Please say how the donor asked for this, for example "email, 24 Dec".');
  if (get(`SELECT 1 FROM due WHERE donor_id ${MINE} AND status = 'open'`, d.id, d.id)) stopOutreach(d.id, reason, by);
  tx(() => {
    for (const { id: x } of all('SELECT id FROM donor WHERE id = ? OR merged_into = ?', d.id, d.id)) {
      run("UPDATE donor SET name = 'Deleted on request', phone = NULL, email = NULL, city = NULL, address = NULL, pan_enc = NULL, jid = NULL, wa_user_id = NULL, member = NULL, birthday = NULL, anonymous = 1, opted_out_at = coalesce(opted_out_at, datetime('now')) WHERE id = ?", x);
      run('UPDATE intent SET donor_name = NULL, donor_pan = NULL, dedication = NULL WHERE donor_id = ?', x);
      run('UPDATE donation SET payer_name = NULL, dedication = NULL WHERE donor_id = ?', x);
      run('UPDATE raw_import SET name = NULL, phone = NULL, email = NULL WHERE donation_id IN (SELECT id FROM donation WHERE donor_id = ?)', x);
      run("UPDATE subscription SET status = 'cancelled' WHERE donor_id = ?", x);
      run('UPDATE sponsorship SET ended_on = coalesce(ended_on, ?) WHERE donor_id = ?', istDay(), x);
      run('UPDATE lead SET donor_id = NULL WHERE donor_id = ?', x);
      for (const t of ['message', 'note', 'claim', 'payer', 'score', 'task']) run(`DELETE FROM ${t} WHERE donor_id = ?`, x);
      run("UPDATE consent SET withdrawn_at = coalesce(withdrawn_at, datetime('now')) WHERE donor_id = ?", x);
    }
    for (const key of [d.phone, d.wa_user_id, d.jid]) if (key) run('DELETE FROM chat WHERE key = ?', key);
    audit(by, 'donor.erase', `donor:${d.id}`, { reason: clean(reason, 200) });
  });
}
