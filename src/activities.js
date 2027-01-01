// What centres report: read the text, find what is missing, confirm it, and keep photos only when consent allows.
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { all, get, run, audit, setting, istDay, DB_PATH } from './db.js';
import { readUpdate, readCause } from './text.js';
import { readFieldUpdate, readPhoto } from './ai.js';
import { UserError } from './payments.js';

export const MEDIA_DIR = process.env.MEDIA_DIR || join(dirname(DB_PATH), 'media');
export const childNames = (centreId, onlyWithoutConsent = false) => all(`SELECT first_name FROM child c WHERE first_name IS NOT NULL AND (? IS NULL OR centre_id = ?) AND (? = 0 OR NOT EXISTS
  (SELECT 1 FROM consent WHERE child_code = c.code AND purpose = 'child name and photo' AND withdrawn_at IS NULL))`, centreId ?? null, centreId ?? null, onlyWithoutConsent ? 1 : 0).map((r) => r.first_name);

const NEEDED = ['child_count', 'date', 'type'];
export const missing = (a) => NEEDED.find((k) => a[k] === null) ?? null;
export const getActivity = (id) => get('SELECT a.*, c.name AS centre FROM activity a LEFT JOIN centre c ON c.id = a.centre_id WHERE a.id = ?', id) ?? null;
const tidy = (type) => type?.replace(/\b(?:english|hindi|marathi)\b/g, (s) => s[0].toUpperCase() + s.slice(1)) ?? null;
export const setFields = (id, fields) => { for (const [k, v] of Object.entries(fields)) run(`UPDATE activity SET ${k} = ? WHERE id = ? AND status = 'draft'`, k === 'type' ? tidy(v) : v, id); return getActivity(id); };

const causeOf = (type, causes) => readCause(`${type} ${/test|class|supplies|sports/.test(type) ? 'education' : ''}`, causes).cause;
// Rules and AI both read the text. Where they disagree the field stays empty, so the coordinator is asked.
const agree = (a, b) => (a === null ? b ?? null : (b ?? a) === a ? a : null);
export async function readText(centreId, text) {
  const today = istDay(), causes = setting('causes'), rules = readUpdate(text, today), smart = await readFieldUpdate(text, { today, causes, names: childNames(centreId) });
  const type = (smart?.type ?? rules.type)?.slice(0, 60) ?? null;
  return {
    date: agree(rules.date, smart?.date), child_count: agree(rules.child_count, smart?.child_count), type,
    cause: smart?.cause ?? (type && causeOf(type, causes)), summary: smart?.summary ?? null, concern: rules.concern ?? smart?.concern ?? null,
  };
}
export async function newActivity(centreId, staffId, text) {
  const read = await readText(centreId, text);
  const id = Number(run('INSERT INTO activity(centre_id, staff_id, raw_text) VALUES (?,?,?)', centreId, staffId, text.slice(0, 2000)).lastInsertRowid);
  return setFields(id, read);
}
export const withCause = (type) => ({ type: tidy(type), cause: causeOf(type, setting('causes')) });

export function confirmActivity(id, by) {
  const a = getActivity(id);
  if (!a || a.status !== 'draft') throw new UserError('This update was already saved or removed.');
  if (missing(a)) throw new UserError(`Please fill in the ${{ child_count: 'number of children', date: 'date', type: 'activity' }[missing(a)]}.`);
  if (a.date > istDay()) throw new UserError('The date cannot be in the future.');
  const past = all("SELECT child_count AS n FROM activity WHERE centre_id = ? AND status = 'confirmed' ORDER BY date DESC, id DESC LIMIT 10", a.centre_id).map((r) => r.n).sort((x, y) => x - y);
  const usual = past.length >= 4 ? past[Math.floor(past.length / 2)] : 0;
  const concern = [a.concern && `The update mentions "${a.concern}"`, a.child_count < usual / 2 && `Only ${a.child_count} children came; ${usual} is usual`].filter(Boolean).join('. ') || null;
  run("UPDATE activity SET status = 'confirmed', confirmed_at = datetime('now'), concern = ? WHERE id = ?", concern, id);
  audit(by, 'activity.confirm', `activity:${id}`, { date: a.date, type: a.type, child_count: a.child_count });
  return getActivity(id);
}

export function storePicture(data) {
  const jpg = data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff, png = data.subarray?.(0, 4).toString('latin1') === '\x89PNG';
  if (!Buffer.isBuffer(data) || (!jpg && !png)) throw new UserError('Please send the photo as a JPG or PNG picture.');
  if (data.length > 10e6) throw new UserError('This photo is larger than 10 MB. Please send a smaller one.');
  const file = `${randomUUID()}.${jpg ? 'jpg' : 'png'}`;
  mkdirSync(MEDIA_DIR, { recursive: true });
  writeFileSync(join(MEDIA_DIR, file), data);
  return { file, mime: jpg ? 'image/jpeg' : 'image/png' };
}
export function savePhoto(activityId, data, from = null) {
  const { file, mime } = storePicture(data);
  return Number(run('INSERT INTO media(activity_id, file, mime, source_url) VALUES (?,?,?,?)', activityId, file, mime, from).lastInsertRowid);
}
// The bytes of a photo donors may see, or null: consent may have been withdrawn since a draft was written.
export function photoFile(mediaId) {
  const m = get('SELECT file FROM media WHERE id = ? AND approved = 1', mediaId);
  try { return m ? readFileSync(join(MEDIA_DIR, m.file)) : null; } catch { return null; }
}
export function setPhotoConsent(mediaId, consent, by) {
  const m = get('SELECT * FROM media WHERE id = ?', mediaId);
  if (!m || !['no child shown', 'recorded', 'refused'].includes(consent)) throw new UserError('Please choose one of the consent options.');
  if (consent === 'refused') rmSync(join(MEDIA_DIR, m.file), { force: true }); // no reason to keep a child's photo nobody may use
  run('UPDATE media SET consent = ?, approved = 0 WHERE id = ?', consent, mediaId);
  audit(by, 'photo.consent', `photo:${mediaId}`, { consent });
}
// A photo the NGO published itself. Only these are looked at by AI; photos from the centres' groups never leave this computer.
export async function keepPublicPhoto(activityId, data, from) {
  const id = savePhoto(activityId, data, from), seen = await readPhoto(data);
  if (!seen?.clear) return id; // stays a question for staff
  setPhotoConsent(id, 'no child shown', 'AI');
  run('UPDATE media SET approved = 1 WHERE id = ?', id);
  audit('AI', 'photo.approve', `photo:${id}`, { from });
  return id;
}
