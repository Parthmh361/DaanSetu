// Every message to a donor leaves through here, so consent, STOP and the appeal limit are checked in one place.
import { get, run, addTask, setting, istDay, donationsOf, MINE, rootOf } from './db.js';
import { transport, incoming } from './whatsapp.js';
import { isMemorial } from './text.js';
import { previewSeen } from './autopilot.js';

const env = process.env;
export const agreed = (donorId, purpose) => !!get('SELECT 1 FROM consent WHERE donor_id = ? AND purpose = ? AND withdrawn_at IS NULL', donorId, purpose);

export const emailOn = () => !!(env.BREVO_API_KEY && env.EMAIL_FROM);

// Why this donor must not get this kind of message now; null when it may go. Chat replies always may, and receipts whenever there is a way to send them.
export function whyNot(donorId, category, messageId = 0) {
  if (category === 'chat') return null;
  const purpose = category === 'appeal' ? 'appeals' : 'updates', gap = setting('rules').appealGapDays;
  const d = get('SELECT opted_out_at, email, coalesce(phone, jid, wa_user_id) AS chat FROM donor WHERE id = ?', donorId);
  if (d.opted_out_at && category !== 'receipt') return 'Asked us to stop';
  if (!d.chat && !(d.email && emailOn())) return d.email ? 'Left only an email address, and email is not set up' : 'No phone number or email';
  if (category === 'receipt') return null;
  if (category !== 'due' && !agreed(donorId, purpose)) return category === 'appeal' ? 'Has not agreed to requests' : 'Has not agreed to updates';
  if (get(`SELECT 1 FROM task WHERE donor_id ${MINE} AND kind = 'Complaint' AND closed_at IS NULL`, donorId, donorId)) return 'A complaint is open';
  if (category !== 'appeal') return null;
  if (get(`SELECT 1 FROM message WHERE donor_id ${MINE} AND category = 'appeal' AND id != ? AND status NOT IN ('failed','skipped','paused') AND (sent_at IS NULL OR sent_at > datetime('now', ?))`, donorId, donorId, messageId, `-${gap} days`))
    return `Already asked in the last ${gap} days`;
  if (get(`SELECT 1 FROM unasked WHERE donor_id ${MINE} AND at > datetime('now', ?)`, donorId, donorId, `-${gap} days`)) return 'Not asked on purpose, to see what asking brings';
  if (donationsOf(donorId, istDay(Date.now() - 90 * 864e5)).some((g) => isMemorial(g.dedication)))
    return 'Gave in memory of someone in the last 90 days';
  return null;
}

export const queue = ({ donorId, category, body, reportId = null, donationId = null, cycle = null, status = 'queued' }) =>
  Number(run(`INSERT INTO message(donor_id, category, body, report_id, donation_id, cycle, status) VALUES (?,?,?,?,?,?,?)`, donorId, category, body, reportId, donationId, cycle, status).lastInsertRowid);

// To staff. The official API allows our own words only within a day after they wrote; at other times the approved template goes.
export const tellStaff = (phone, msg) => transport.send({ phone, open: Date.now() - (get("SELECT json_extract(state, '$.wrote') AS at FROM chat WHERE key = ?", phone)?.at ?? 0) < 23.5 * 3600e3 }, msg);

export const windowOpen = (at) => !!at && Date.now() - Date.parse(at.replace(' ', 'T') + 'Z') < 23.5 * 3600e3;

// Sends one saved message: WhatsApp first, then email, then a task for staff.
export async function sendSaved(id, extra = {}) {
  const m = get('SELECT * FROM message WHERE id = ?', id), d = get('SELECT * FROM donor WHERE id = ?', rootOf(m.donor_id)); // two records may have become one since it was written
  const why = whyNot(d.id, m.category, id) ?? (m.cycle && get(`SELECT 1 FROM message WHERE donor_id ${MINE} AND cycle = ? AND id != ? AND status IN ('sending','sent','delivered','read','simulated')`, d.id, d.id, m.cycle, id) ? 'Already has a report for this period' : null);
  if (why) return run("UPDATE message SET status = 'skipped', detail = ? WHERE id = ?", why, id);
  run("UPDATE message SET status = 'sending' WHERE id = ?", id);
  try {
    const out = await transport.send({ phone: d.phone, jid: d.jid, waUserId: d.wa_user_id, open: windowOpen(d.last_inbound_at) }, { text: m.body, ...extra });
    run("UPDATE message SET status = ?, wa_id = ?, sent_at = datetime('now') WHERE id = ?", out.simulated ? 'simulated' : 'sent', out.id ?? null, id);
  } catch (e) { await fallback(m, d, e.message, extra); }
}

async function fallback(m, d, reason, { file, subject } = {}) {
  if (m.category !== 'chat' && d.email && emailOn()) {
    try {
      await sendEmail(d.email, subject ?? `${{ receipt: 'Your donation to', due: 'A reminder from' }[m.category] ?? 'News from'} ${env.ORG_NAME || 'UPAY'}`, plain(m.body), file);
      return run("UPDATE message SET status = 'sent', detail = 'By email', sent_at = datetime('now') WHERE id = ?", m.id);
    } catch (e) { reason += `; email: ${e.message}`; }
  }
  run("UPDATE message SET status = 'failed', detail = ? WHERE id = ?", reason.slice(0, 300), m.id);
  if (m.category !== 'chat') addTask('Could not reach donor', d.id, `The ${m.category} did not go out (${reason.slice(0, 120)}). Please call or correct the contact details.`);
}

const plain = (s) => s.replace(/(^|\s)([*_])(\S.*?)\2(?=[\s.,:;!?)]|$)/gm, '$1$3'); // WhatsApp's *bold* and _italics_; a _ inside a link stays
async function sendEmail(to, subject, text, file) {
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST', headers: { 'api-key': env.BREVO_API_KEY, 'content-type': 'application/json' }, signal: AbortSignal.timeout(15000),
    body: JSON.stringify({ sender: { email: env.EMAIL_FROM, name: env.ORG_NAME || 'UPAY' }, to: [{ email: to }], subject, textContent: text, ...(file && { attachment: [{ name: file.name, content: file.data.toString('base64') }] }) }),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
}

const RANK = ['sending', 'sent', 'delivered', 'read'];
incoming.status = ({ id, status, error }) => {
  const m = get('SELECT * FROM message WHERE wa_id = ?', id);
  if (!m && status === 'failed') return console.error('A message to staff was not delivered:', error);
  if (!m) return RANK.indexOf(status) > 1 && previewSeen(id);
  if (m.status === 'failed') return;
  if (status === 'failed') fallback(m, get('SELECT * FROM donor WHERE id = ?', m.donor_id), error ?? 'WhatsApp could not deliver it');
  else if (RANK.indexOf(status) > RANK.indexOf(m.status)) run('UPDATE message SET status = ? WHERE id = ?', status, m.id);
};

// A crash in the middle of a send leaves it unknown whether the donor got it. Sending twice is worse, so staff decide.
export const closeInterrupted = () => run("UPDATE message SET status = 'failed', detail = 'Stopped while sending; check before sending again' WHERE status = 'sending'");
