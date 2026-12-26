// Staff login: a session cookie, four roles, optional two-step codes and a limit on wrong guesses.
import { randomBytes } from 'node:crypto';
import { get, run, audit } from './db.js';
import { sha256, hashPassword, checkPassword, checkTotp } from './secure.js';
import { UserError } from './payments.js';

// From the plan's "who can see what". Only Accounts may open a PAN; not even the admin can.
const CAN = {
  admin: ['donors', 'approve', 'child', 'money', 'settings', 'updates'],
  fundraising: ['donors', 'approve'],
  accounts: ['donors', 'money', 'pan'],
  coordinator: ['updates'],
};
export const ROLES = Object.keys(CAN);
export const can = (staff, what) => CAN[staff.role].includes(what);
export const abilities = (staff) => CAN[staff.role];

// The admin password lives in .env, so nobody can lock themselves out for good: a new one there also switches off a lost two-step code.
export function ensureAdmin(password) {
  const a = get("SELECT id, pass_hash FROM staff WHERE login = 'admin'");
  if (!a) run("INSERT INTO staff(login, name, role, pass_hash) VALUES ('admin', 'Admin', 'admin', ?)", hashPassword(password));
  else if (!checkPassword(password, a.pass_hash)) run('UPDATE staff SET pass_hash = ?, totp_secret = NULL WHERE id = ?', hashPassword(password), a.id);
}

const HOURS = 12, wrong = new Map(), NOBODY = hashPassword('nobody');
const cookie = (req) => (req.get('cookie') ?? '').match(/(?:^|;\s*)sid=([A-Za-z0-9_-]{43})/)?.[1];
export function login(req, res) {
  const { login: name = '', password = '', code } = req.body ?? {}, key = `${req.ip}|${String(name).toLowerCase().slice(0, 60)}`, tries = (wrong.get(key) ?? []).filter((t) => Date.now() - t < 15 * 60e3);
  if (tries.length >= 5) return res.status(429).json({ error: 'Too many wrong attempts. Please wait 15 minutes.' });
  const s = get('SELECT * FROM staff WHERE login = ? AND active = 1', String(name).trim().toLowerCase());
  const good = checkPassword(String(password).slice(0, 200), s?.pass_hash ?? NOBODY) && !!s; // an unknown name takes as long as a wrong password
  if (good && s.totp_secret && !code) return res.status(401).json({ error: 'Enter the 6-digit code from your authenticator app.', needCode: true });
  if (!good || (s.totp_secret && !checkTotp(s.totp_secret, String(code)))) {
    if (wrong.size > 10000) wrong.clear();
    wrong.set(key, [...tries, Date.now()]);
    return res.status(401).json({ error: good ? 'That code is not right. Please try again.' : 'Wrong name or password.', needCode: good });
  }
  wrong.delete(key);
  const token = randomBytes(32).toString('base64url');
  run("DELETE FROM session WHERE expires_at < datetime('now')");
  run(`INSERT INTO session(token_hash, staff_id, expires_at) VALUES (?,?, datetime('now', '+${HOURS} hours'))`, sha256(token), s.id);
  audit(s.login, 'staff.login', `staff:${s.id}`);
  res.cookie('sid', token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: HOURS * 3600e3, path: '/' });
  res.json({ ok: true });
}
export function logout(req, res) {
  if (cookie(req)) run('DELETE FROM session WHERE token_hash = ?', sha256(cookie(req)));
  res.clearCookie('sid', { path: '/' }).json({ ok: true });
}

// need() = any signed-in staff; need('money') = only roles that may do that.
export const need = (what) => (req, res, next) => {
  const token = cookie(req), staff = token && get("SELECT s.* FROM session x JOIN staff s ON s.id = x.staff_id WHERE x.token_hash = ? AND x.expires_at > datetime('now') AND s.active = 1", sha256(token));
  if (!staff) return res.status(401).json({ error: 'Please sign in.' });
  // The cookie is not sent with other sites' forms (SameSite); this also covers old browsers.
  if (req.method !== 'GET' && !['same-origin', 'none', undefined].includes(req.get('sec-fetch-site'))) return res.status(403).json({ error: 'This request came from another site.' });
  if (what && !can(staff, what)) return res.status(403).json({ error: 'Your role does not allow this.' });
  req.staff = staff;
  next();
};

export function saveStaff({ id, login: name, name: full, role, phone, centreId, password, active }, by) {
  const loginName = String(name ?? '').trim().toLowerCase();
  if (!ROLES.includes(role)) throw new UserError('Please choose a role.');
  if (!id && !/^[a-z0-9._-]{3,30}$/.test(loginName)) throw new UserError('The login needs 3 to 30 letters or numbers, without spaces.');
  if (!id && loginName === 'admin') throw new UserError('Please choose another login name.');
  if (!String(full ?? '').trim()) throw new UserError('Please enter a name.');
  if (role === 'coordinator' && !centreId) throw new UserError('Please choose the coordinator’s centre.');
  if ((!id || password) && String(password ?? '').length < 10) throw new UserError('The password needs at least 10 characters.');
  if (phone && get('SELECT 1 FROM staff WHERE phone = ? AND id IS NOT ?', phone, id ?? null)) throw new UserError('Another staff member already uses this phone number.');
  if (!id && get('SELECT 1 FROM staff WHERE login = ?', loginName)) throw new UserError('This login is already taken.');
  if (!id) id = Number(run('INSERT INTO staff(login, name, role, phone, centre_id, pass_hash) VALUES (?,?,?,?,?,?)', loginName, full.trim(), role, phone ?? null, centreId ?? null, hashPassword(password)).lastInsertRowid);
  else {
    if (get('SELECT login FROM staff WHERE id = ?', id)?.login === 'admin') throw new UserError('The admin account is changed in the .env file.');
    run('UPDATE staff SET name = ?, role = ?, phone = ?, centre_id = ?, active = ?, pass_hash = coalesce(?, pass_hash) WHERE id = ?', full.trim(), role, phone ?? null, centreId ?? null, active === false ? 0 : 1, password ? hashPassword(password) : null, id);
    if (password) run('UPDATE staff SET totp_secret = NULL WHERE id = ?', id); // for a lost phone
    run('DELETE FROM session WHERE staff_id = ?', id); // a changed role or password takes effect at once
  }
  audit(by, 'staff.save', `staff:${id}`, { role, active });
  return id;
}
