// Reports, requests and posts go out by themselves: staff get one preview on WhatsApp, and a day later it is sent unless somebody says STOP.
// It answers the same cards staff would answer, so every check in cards.js, reports.js and outbox.js still applies. What fails a check carries no "auto" and stays a question.
import { all, get, run, audit, setting, istDay } from './db.js';
import { createHash } from 'node:crypto';
import { can } from './auth.js';
import { UserError } from './payments.js';
import { transport } from './whatsapp.js';
import { autoCards, quietCards, forgetCards } from './cards.js';

const WAIT = 24 * 3600e3, utc = (at) => new Date(at).toISOString().slice(0, 19).replace('T', ' '), ms = (at) => Date.parse(`${at.replace(' ', 'T')}Z`), sunday = (at) => new Date(at + 330 * 60e3).getUTCDay() === 0;
const keyOf = (c) => c.auto.key ?? c.id, digestOf = (c) => createHash('sha256').update(JSON.stringify(c.auto.words)).digest('hex').slice(0, 16);
const rowOf = (c) => get('SELECT * FROM outgoing WHERE key = ?', keyOf(c));

// A card leaves the list of questions once the autopilot takes care of it. If sending went wrong, staff are asked after all.
export const goesAlone = (c) => !!c.auto && setting('autopilot') && (c.auto.quiet || !(rowOf(c)?.status === 'held' && rowOf(c).digest === digestOf(c)));
// Nobody reads a preview on a Sunday, so nothing that falls due then goes out before Monday.
const leavesAt = (row) => { const at = ms(row.seen_at) + WAIT; return sunday(at) ? at + WAIT : at; };

// ---------- Preview ----------
function note(list) {
  for (const c of list) {
    const old = rowOf(c), digest = digestOf(c), sample = [c.sample ?? c.more, c.photo && c.url && `The photo: ${c.url}`].filter(Boolean).join('\n\n') || null;
    if (!old) run('INSERT INTO outgoing(key, digest, text, sample) VALUES (?,?,?,?)', keyOf(c), digest, c.auto.news, sample);
    else if (old.digest !== digest) run("UPDATE outgoing SET digest = ?, text = ?, sample = ?, status = 'waiting', told = '[]', told_at = NULL, seen_at = NULL, gone_at = NULL, first_message = NULL, last_message = NULL, detail = NULL WHERE id = ?", digest, c.auto.news, sample, old.id); // other words: shown again, and the day starts again
    else if (old.status === 'waiting') run('UPDATE outgoing SET text = ?, sample = ? WHERE id = ?', c.auto.news, sample, old.id); // the number of donors may have changed
  }
}
const helpers = () => all('SELECT * FROM staff WHERE active = 1 AND phone IS NOT NULL').filter((s) => can(s, 'approve'));
const short = (s) => (s.length > 600 ? `${s.slice(0, 600)}…` : s);
async function preview(list, now) {
  const ids = list.map((c) => rowOf(c)).filter((r) => r.status === 'waiting' && (!r.told_at || (!r.seen_at && now - ms(r.told_at) > WAIT))); // a preview no phone received is sent again the next day
  if (!ids.length) return 0;
  const text = [`Tomorrow at this time I send ${ids.length === 1 ? 'this' : 'these'}:`, ...ids.map((r) => `*${r.id}.* ${r.text[0].toUpperCase()}${r.text.slice(1)}${r.sample ? `\n\n${short(r.sample).replace(/^/gm, '> ')}` : ''}`), `To stop ${ids.length === 1 ? 'it, reply *STOP*' : `one, reply for example *STOP ${ids[0].id}*. To stop everything: *STOP ALL*`}. If it is fine, you need not do anything.`].join('\n\n');
  let sent = 0;
  for (const s of helpers()) {
    try {
      const out = await transport.send({ phone: s.phone, open: false }, { text, template: { name: 'going_out', values: [s.name, ids.map((r) => `${r.id}. ${r.text}`).join('; ')] } });
      for (const r of ids) run("UPDATE outgoing SET told = json_insert(told, '$[#]', ?), told_at = ?, seen_at = CASE WHEN ? THEN coalesce(seen_at, ?) ELSE seen_at END WHERE id = ?", out.id ?? 'demo', utc(now), out.simulated ? 1 : 0, utc(now), r.id);
      sent++;
    } catch (e) { console.error('Preview not sent:', e.message); }
  }
  return sent;
}
// WhatsApp says that a phone received the message with this id.
export const previewSeen = (id, now = Date.now()) => run("UPDATE outgoing SET seen_at = ? WHERE seen_at IS NULL AND EXISTS (SELECT 1 FROM json_each(told) WHERE value = ?)", utc(now), id).changes;

// ---------- Sending ----------
async function send(row, card, by, now) {
  const first = get('SELECT coalesce(max(id), 0) AS id FROM message').id;
  if (!run("UPDATE outgoing SET status = 'running', gone_at = ? WHERE id = ? AND status IN ('waiting','stopped','held')", utc(now), row.id).changes) throw new UserError('This went out already.');
  try {
    const out = await card.options.find((o) => (card.auto.run ? o.id === card.auto.run : true)).run({}, by);
    run("UPDATE outgoing SET status = 'gone', first_message = ?, last_message = (SELECT max(id) FROM message), detail = ? WHERE id = ?", first + 1, typeof out === 'string' ? out : out?.say ?? null, row.id);
    audit(by, 'autopilot.sent', `outgoing:${row.id}`, { text: row.text });
    return out;
  } catch (e) {
    run("UPDATE outgoing SET status = 'held', detail = ? WHERE id = ?", e.message.slice(0, 300), row.id);
    throw e;
  } finally { forgetCards(); }
}

// Every half hour. A stop in the middle of sending leaves 'running' behind: that becomes a question, never a second message.
let started = false;
export async function autopilot(now = Date.now()) {
  if (!started) { run("UPDATE outgoing SET status = 'held', detail = 'The app was stopped while sending. Please check before sending again.' WHERE status = 'running'"); started = true; }
  if (!setting('autopilot')) return 0;
  forgetCards();
  for (const c of quietCards()) try { await c.options[0].run({}, 'DaanSetu'); } catch (e) { console.error('Not saved by itself:', c.text, e.message); }
  const list = autoCards(), hour = new Date(now + 330 * 60e3).getUTCHours();
  note(list);
  let gone = 0;
  for (const c of list) {
    const row = rowOf(c);
    if (row.status !== 'waiting' || !row.seen_at || now < leavesAt(row)) continue;
    try { await send(row, c, 'DaanSetu', now); gone++; } catch (e) { console.error('Autopilot held back:', row.text, e.message); }
  }
  if (hour >= 9 && hour < 18 && !sunday(now)) await preview(list.filter((c) => rowOf(c).status === 'waiting'), now);
  return gone;
}

// ---------- What staff see and do ----------
const about = (r, card) => ({ id: r.id, text: r.text, sample: card?.sample ?? r.sample, photo: card?.photo ?? null, status: r.status, read: card?.options.some((o) => o.id === 'read' || o.id === 'change') ? card.options.find((o) => o.id === 'read' || o.id === 'change').run().go : null, at: r.seen_at ? new Date(r.status === 'gone' ? ms(r.gone_at) : leavesAt(r)).toISOString() : null, told: !!r.told_at,
  left: r.status === 'gone' && r.first_message ? get("SELECT count(*) AS n FROM message WHERE id BETWEEN ? AND ? AND status = 'queued'", r.first_message, r.last_message).n : 0 });
export function goingOut() {
  const on = setting('autopilot'), list = on ? autoCards() : [], byKey = new Map(list.map((c) => [keyOf(c), c]));
  if (on) note(list);
  return { on, phones: helpers().length, list: all("SELECT * FROM outgoing WHERE status IN ('waiting','stopped') OR (status = 'gone' AND gone_at > ?) ORDER BY status = 'gone', id DESC LIMIT 30", utc(Date.now() - 3 * 864e5)).filter((r) => r.status === 'gone' || byKey.has(r.key)).map((r) => about(r, byKey.get(r.key))) };
}
const theRow = (id) => { const r = get('SELECT * FROM outgoing WHERE id = ?', id); if (!r) throw new UserError('That is not on the list any more.'); return r; };
// Before it went out nothing is sent; afterwards the messages that are still waiting are taken back.
export function stopOne(id, by) {
  const r = theRow(id);
  let left = 0;
  if (r.status === 'gone') {
    left = r.first_message ? run("UPDATE message SET status = 'skipped', detail = 'Stopped by staff' WHERE id BETWEEN ? AND ? AND status = 'queued' AND category != 'receipt'", r.first_message, r.last_message).changes : 0;
    if (r.key === 'birthday') run("DELETE FROM setting WHERE key = 'birthdaysAlone'");
  }
  run("UPDATE outgoing SET status = 'stopped' WHERE id = ?", r.id);
  audit(by, 'autopilot.stop', `outgoing:${r.id}`, { text: r.text, left });
  forgetCards();
  return { say: r.status === 'gone' ? `Stopped: ${left.toLocaleString('en-IN')} ${left === 1 ? 'message' : 'messages'} still waiting ${left === 1 ? 'was' : 'were'} taken back. The others had gone out already.` : `Stopped: ${r.text}. Nothing goes out.` };
}
export function stopByText(text, by) {
  const open = all("SELECT * FROM outgoing WHERE status = 'waiting' AND told_at IS NOT NULL OR (status = 'gone' AND gone_at > datetime('now', '-3 days'))"), asked = (text.match(/\d+/g) ?? []).map(Number);
  const list = asked.length ? open.filter((r) => asked.includes(r.id)) : open.filter((r) => r.status === 'waiting'); // a bare STOP means everything that has not gone out
  if (asked.length && list.length < asked.length) return `I do not know the number ${asked.filter((n) => !list.some((r) => r.id === n)).join(' and ')}. ${open.length ? `These are open:\n\n${open.map((r) => `*${r.id}.* ${r.text}`).join('\n')}` : 'Nothing is waiting to go out.'}`;
  return list.length ? list.map((r) => stopOne(r.id, by).say).join('\n') : 'Nothing is waiting to go out.';
}
// "Send after all", or without waiting for the day to pass. Somebody pressed it, so no preview is needed.
export async function sendNow(id, by) {
  const r = theRow(id);
  forgetCards();
  const card = autoCards().find((c) => keyOf(c) === r.key);
  if (!card) throw new UserError('This is not up to date any more, so it cannot be sent.');
  if (digestOf(card) !== r.digest) throw new UserError('The words have changed. Please look at them again first.');
  const out = await send(r, card, by, Date.now());
  return typeof out === 'string' ? { say: out } : out;
}
