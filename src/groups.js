// Facts from the centres' WhatsApp groups: live, once the NGO's number is a member, or from WhatsApp's own export of a chat.
// Only groups the admin switched on are read. The app never writes in a group, and keeps nothing of a message that holds no fact.
import { all, get, run, audit, setting, saveSetting, istDay } from './db.js';
import { readUpdate, redact, possibleNames } from './text.js';
import { childNames, savePhoto, withCause } from './activities.js';
import { centreReader } from './ledger.js';
import { incoming, myGroups } from './whatsapp.js';
import { UserError } from './payments.js';
import { unzip } from './zip.js';

const DONE = /\b(?:held|conducted|done|complet\w+|organi[sz]ed|celebrated|distributed|arranged|successful\w*|finished|took place|hua|hui|hue|ho ga(?:ya|yi|ye)|kiya|kiye|karaya|karwaya|manaya|ba?anta|baanti)\b/i;
const NOT_YET = /\?|\b(?:tomorrow|will|shall|going to|next|upcoming|please|kindly|plan\w*|propos\w*|request\w*|reminder|need\w*|cancel\w*|postpon\w*|no class|not (?:held|done|conducted)|hoga|hogi|honge|kar(?:enge|na hai|o)|aa(?:yenge|iye|na hai)|nahi+n?)\b/i, GROWN_UPS = /\b(?:parents?|palak|volunteers?|teachers?|mothers?|guests?)\b/i, CHILDREN = /\b(?:child\w*|kids?|bach+\w*|students?|girls?|boys?)\b/i;
// What one message says happened, or null. shortcut: fixed rules and no AI, because busy groups would use up the free key's 100 requests a day
export function factIn(text, day) {
  const said = text.split(/\n|(?<=[.!;])\s+/).filter((s) => !NOT_YET.test(s)).join('\n'), r = readUpdate(said, day), date = r.date ?? day; // "42 children came. Please send books." still says that 42 came
  if (!r.type || r.unclear || readUpdate(text, day).concern || date > day || Date.parse(day) - Date.parse(date) > 31 * 864e5) return null;
  const children = r.type === 'parents’ meeting' || (GROWN_UPS.test(said) && !CHILDREN.test(said)) ? null : r.child_count; // "35 parents came" are not 35 children
  return children || DONE.test(said) ? { ...withCause(r.type), date, child_count: children } : null;
}

const quarterOf = (day) => `${day.slice(0, 4)}-${Math.ceil(Number(day.slice(5, 7)) / 3)}`, PHOTOS = 3; // per centre and quarter: each one is a question for staff
const wantsPhoto = (centre, day) => all("SELECT a.date FROM media m JOIN activity a ON a.id = m.activity_id WHERE a.centre_id IS ? AND a.source IS NOT NULL", centre).filter((a) => quarterOf(a.date) === quarterOf(day)).length < PHOTOS;
// centre: undefined when a group of several centres does not say which one. photo: function that loads the picture, only called if it is wanted.
async function keep({ centre, where, day, text, photo }) {
  const fact = centre === undefined ? null : factIn(text, day);
  // A photo without words belongs to what this centre wrote on the same day.
  let id = fact ? null : photo && !text && centre !== undefined ? get("SELECT id FROM activity WHERE centre_id IS ? AND date = ? AND source = ? AND status = 'confirmed' ORDER BY id DESC LIMIT 1", centre, day, where)?.id : null;
  if (!fact && !id) return false;
  if (fact) {
    const same = get("SELECT id, source FROM activity WHERE centre_id IS ? AND date = ? AND type = ? AND status != 'void' ORDER BY id DESC LIMIT 1", centre, fact.date, fact.type), said = redact(text, [...childNames(null), ...possibleNames(text)]).slice(0, 500);
    if (same && !same.source) return false; // the coordinator told the app directly
    id = same?.id ?? Number(run("INSERT INTO activity(centre_id, date, type, cause, raw_text, source, status, confirmed_at) VALUES (?,?,?,?,?,?,'confirmed',datetime('now'))", centre, fact.date, fact.type, fact.cause, said, where).lastInsertRowid);
    if (fact.child_count) run('UPDATE activity SET child_count = ?, raw_text = ? WHERE id = ?', fact.child_count, said, id); // a later message corrects the earlier one
  }
  if (photo && wantsPhoto(centre, day)) try { savePhoto(id, await photo()); } catch (e) { console.error('Photo from a group not kept:', e.message); }
  return !!fact;
}
// The centre of the group, or in a group of several centres the one the message names.
const placeOf = (text, group, read = centreReader()) => group || (read(`- ${text}`) ?? undefined); // the dash: "42 children" is not the centre with the code 0042

// ---------- Live ----------
// Every group the linked number is in, and whether it is read: '' = no, 'several' = the messages name their centre, else the centre.
export async function liveGroups() {
  const on = setting('groups'), mine = await myGroups();
  return [...mine, ...Object.entries(on).filter(([jid]) => !mine.some((g) => g.jid === jid)).map(([jid, g]) => ({ jid, name: g.name }))].map((g) => ({ ...g, read: on[g.jid] ? on[g.jid].centre ?? 'several' : '' })).sort((a, b) => a.name.localeCompare(b.name));
}
export async function saveGroups(choice, by) {
  const next = {};
  for (const { jid, name } of await liveGroups()) if (choice?.[jid]) next[jid] = { name, centre: choice[jid] === 'several' ? null : get('SELECT id FROM centre WHERE id = ?', Number(choice[jid]))?.id ?? null };
  saveSetting('groups', next);
  audit(by, 'groups.change', null, Object.values(next));
  return { on: Object.keys(next).length };
}
incoming.reads = (jid) => jid in setting('groups');
incoming.group = async ({ jid, at, text, photo }) => { const g = setting('groups')[jid]; if (g) await keep({ centre: placeOf(text, g.centre), where: `WhatsApp group “${g.name}”`, day: istDay(at), text, photo }); };

// ---------- WhatsApp's export of a chat ----------
// Android: "12/09/26, 6:22 pm - Sunita: 42 children came". iPhone: "[12/09/26, 6:22:11 PM] Sunita: 42 children came". A line without a date belongs to the message above it.
const LINE = /^\u200e?\[?(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4}),?\s+\d{1,2}[:.]\d\d(?:[:.]\d\d)?(?:\s*[ap]\.?\s?m\.?)?\]?\s*(?:-\s*)?(?:([^:\n]{1,60}):\s)?(.*)$/iu, ATTACHED = /\u200e?<?(?:attached: )?([\w.-]+\.(?:jpe?g|png))(?:>| \(file attached\))/i;
export function readExport(text) {
  const rows = [];
  for (const line of text.replace(/[\u202f\u00a0]/g, ' ').split(/\r?\n/)) {
    const m = line.match(LINE);
    if (m) rows.push({ a: Number(m[1]), b: Number(m[2]), year: Number(m[3]) % 100 + 2000, who: m[4], text: m[5] }); else if (rows.length) rows.at(-1).text += `\n${line}`;
  }
  const monthFirst = rows.some((r) => r.b > 12) && !rows.some((r) => r.a > 12), two = (n) => String(n).padStart(2, '0');
  return rows.filter((r) => r.who).map((r) => ({ day: `${r.year}-${two(monthFirst ? r.a : r.b)}-${two(monthFirst ? r.b : r.a)}`, photo: r.text.match(ATTACHED)?.[1] ?? null, text: r.text.replace(ATTACHED, '').replace(/<Media omitted>/i, '').trim() })); // lines without a sender are WhatsApp's own
}
// The chat in a dropped file, or null if it is something else.
export function openExport(data) {
  try {
    const files = data.subarray(0, 2).toString('latin1') === 'PK' ? unzip(data, 60e6) : null, name = files && [...files.keys()].find((f) => /\.txt$/i.test(f) && !f.includes('/')), rows = files && !name ? [] : readExport(name ? files.get(name)() : data.toString('utf8'));
    return rows.length ? { rows, files } : null;
  } catch { return null; }
}
// centre: null = the messages name their centre themselves.
export async function importExport({ rows, files }, { centre, file }, by) {
  const read = centreReader(), year = istDay(Date.now() - 365 * 864e5), today = istDay(), recent = rows.filter((r) => r.day >= year && r.day <= today), where = `WhatsApp group “${groupName(file)}”`;
  if (!recent.length) throw new UserError('This chat has no messages from the last twelve months.');
  let facts = 0;
  for (const r of recent) facts += await keep({ centre: placeOf(r.text, centre, read), where, day: r.day, text: r.text, photo: r.photo && files?.has(r.photo) ? () => files.get(r.photo)(null) : null });
  audit(by, 'group.import', where, { messages: recent.length, facts });
  return { messages: recent.length, facts };
}
export const groupName = (file) => String(file ?? '').replace(/\.(?:txt|zip)$/i, '').replace(/^whatsapp chat (?:with|-)\s*/i, '').replace(/\s*\(\d+\)$/, '').trim().slice(0, 60) || 'centre';
