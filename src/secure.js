// Secrets in one place: PAN encryption, password hashing, two-step codes, signed links.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const hmac = (key, data) => createHmac('sha256', key).update(data).digest('hex');
export const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

const panKey = () => {
  const k = Buffer.from(process.env.PAN_KEY || '', 'hex');
  return k.length === 32 ? k : null;
};
export const canStorePan = () => !!panKey();

export function sealPan(pan) {
  const key = panKey();
  if (!key) throw new Error('PAN_KEY is not set, so a PAN cannot be stored safely');
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
  return Buffer.concat([iv, c.update(pan, 'utf8'), c.final(), c.getAuthTag()]).toString('base64');
}
export function openPan(sealed) {
  const key = panKey();
  if (!sealed || !key) return null;
  const b = Buffer.from(sealed, 'base64'), d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(-16));
  return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString('utf8');
}

export function hashPassword(pw, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${scryptSync(pw, salt, 32).toString('hex')}`;
}
export const checkPassword = (pw, stored) => safeEq(hashPassword(String(pw), stored.split(':')[0]), stored);

// Two-step login: RFC 6238 codes, so any authenticator app works.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const newTotpSecret = () => Array.from(randomBytes(32), (b) => B32[b % 32]).join('');
export function totp(secret, at = Date.now()) {
  const bits = [...secret].map((c) => B32.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const h = createHmac('sha1', key).update(step).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
// One step either side allows for a phone clock that is a little off.
export const checkTotp = (secret, code, at = Date.now()) =>
  /^\d{6}$/.test(code || '') && [-1, 0, 1].some((s) => safeEq(totp(secret, at + s * 30000), code));

// Private photo links: signed with a key that lives only in this process, so they also die on restart.
const linkKey = randomBytes(32);
export const signLink = (path, minutes = 30) => {
  const exp = Date.now() + minutes * 60000;
  return `${path}?exp=${exp}&sig=${hmac(linkKey, `${path}|${exp}`)}`;
};
export const checkLink = (path, exp, sig) => Number(exp) > Date.now() && safeEq(hmac(linkKey, `${path}|${exp}`), sig || '');
