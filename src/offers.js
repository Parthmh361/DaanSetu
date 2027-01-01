// What to ask somebody for: one of the ways to give from UPAY's own donation page, in proportion to what they usually give, and the next day that fits it.
import { readFileSync } from 'node:fs';
import { donationsOf } from './db.js';
import { inr } from './payments.js';
import { dayName } from './notice.js';
import { occasions } from './posts.js';

// shortcut: the amounts are copied by hand from the donation page, read them by program once UPAY changes them more than once a year
const { offers } = JSON.parse(readFileSync(new URL('../data/offers.json', import.meta.url), 'utf8'));

export const usually = (donorId) => { const paid = donationsOf(donorId).map((g) => g.paise).sort((a, b) => a - b); return paid[Math.floor((paid.length - 1) / 2)] ?? 0; };
// The largest that is not more than they usually give; for smaller donations the one without an amount.
export function offerFor(cause, paise) {
  const fit = offers.filter((o) => o.cause === cause), o = fit.filter((x) => x.rupees * 100 <= paise).sort((a, b) => b.rupees - a.rupees)[0] ?? fit.find((x) => !x.rupees);
  return o ? { ...o, text: `${o.do}${o.rupees ? ` (${inr(o.rupees * 100)} a month)` : ''}` } : null;
}
export const dayFor = (cause, from, to, company = false) => occasions(from, to).find((o) => o.cause === cause || (company && o.companies)) ?? null;
export const dayLine = (o) => `${o.name[0].toUpperCase()}${o.name.slice(1)} is on ${dayName(o.day)}.`;
