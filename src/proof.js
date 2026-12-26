// Does asking bring money? For every request, 1 in 10 suitable donors, picked by chance, is not asked. A month later both groups are compared.
// The groups differ in nothing but the message, so a clear difference comes from the message. Everything else is only luck and gets no verdict.
import { all, get, run } from './db.js';
import { randomInt } from 'node:crypto';
import { inr } from './payments.js';

const FROM = 50, ONE_IN = 10, DAYS = 30, LARGE = 100;
const SURE = 3; // standard errors. The numbers are looked at every night, and each look is one more chance to be fooled, so the usual 2 is too few.
const LITTLE = 0.005; // if even the best case is under 1 extra donor in 200, the request is not worth a message

// Leaves out one in ten and remembers who. In small groups everybody is asked: there would be nothing to learn.
export function keepSome(reportId, ids) {
  if (ids.length < FROM) return ids;
  const pool = [...ids], out = new Set();
  while (out.size < Math.round(ids.length / ONE_IN)) out.add(pool.splice(randomInt(pool.length), 1)[0]);
  for (const id of out) run('INSERT INTO unasked(report_id, donor_id) VALUES (?,?)', reportId, id);
  return ids.filter((id) => !out.has(id));
}

export function verdict(asked, unasked) {
  if (asked.n < LARGE || unasked.n < LARGE) return 'unknown';
  const a = asked.gave / asked.n, b = unasked.gave / unasked.n, p = (asked.gave + unasked.gave) / (asked.n + unasked.n), error = Math.sqrt(p * (1 - p) * (1 / asked.n + 1 / unasked.n));
  if (!error || Math.min(asked.gave + unasked.gave, asked.n + unasked.n - asked.gave - unasked.gave) < 10) return 'unknown';
  return a - b > SURE * error ? 'works' : a - b + SURE * error < LITTLE ? 'no' : 'unknown';
}
// Who gave in the 30 days after the request, whether or not the message arrived: leaving out those it did not reach would make the groups unequal.
const after = (who, id, at) => { const r = get(`SELECT count(*) AS n, count(g.paise) AS gave, coalesce(sum(g.paise), 0) AS paise FROM (${who}) w LEFT JOIN (SELECT donor_id, sum(paise) AS paise FROM received_donation WHERE paise > 0 AND received_at > ? AND received_at <= datetime(?, '+${DAYS} days') GROUP BY donor_id) g ON g.donor_id = w.id`, id, at, at); return { ...r }; };
const person = (table, more = '') => `SELECT DISTINCT coalesce(d.merged_into, d.id) AS id FROM ${table} x JOIN donor d ON d.id = x.donor_id WHERE x.report_id = ?${more}`;
const add = (a, b) => ({ n: a.n + b.n, gave: a.gave + b.gave, paise: a.paise + b.paise });

// One line for each kind of request of the last year, all its rounds together. A round somebody stopped halfway proves nothing and is left out.
export function proof(now = Date.now()) {
  const kinds = new Map(), end = new Date(now - DAYS * 864e5).toISOString().slice(0, 19).replace('T', ' '), start = new Date(now - 395 * 864e5).toISOString().slice(0, 19).replace('T', ' ');
  for (const r of all(`SELECT id, segment, decided_at AS at FROM report r WHERE kind = 'appeal' AND status = 'approved' AND EXISTS (SELECT 1 FROM unasked WHERE report_id = r.id) AND decided_at > ?
      AND NOT EXISTS (SELECT 1 FROM message WHERE report_id = r.id AND detail = 'Stopped by staff') ORDER BY id`, start)) {
    const k = kinds.get(r.segment) ?? kinds.set(r.segment, { segment: r.segment, asked: { n: 0, gave: 0, paise: 0 }, unasked: { n: 0, gave: 0, paise: 0 }, rounds: 0, running: 0 }).get(r.segment);
    if (r.at > end) { k.running++; continue; }
    k.rounds++;
    k.asked = add(k.asked, after(person('message', " AND x.category = 'appeal'"), r.id, r.at));
    k.unasked = add(k.unasked, after(person('unasked'), r.id, r.at));
  }
  return [...kinds.values()].map((k) => ({ ...k, verdict: verdict(k.asked, k.unasked) }));
}
export const useless = (segment) => proof().some((k) => k.segment === segment && k.verdict === 'no');

const per100 = (g) => inr(Math.round(g.paise / g.n) * 100), share = (g) => `${(Math.round((g.gave / g.n) * 1000) / 10).toLocaleString('en-IN')}%`;
const SAYS = { works: 'Asking works: the difference is larger than chance.', no: 'Asking brings next to nothing, so I have stopped it.', unknown: 'Not known yet: this difference could be luck.' };
export const proofText = (k, name) => (k.rounds ? `${name}: of ${k.asked.n.toLocaleString('en-IN')} people we asked, ${share(k.asked)} gave within ${DAYS} days, ${per100(k.asked)} per 100 people. Of ${k.unasked.n.toLocaleString('en-IN')} we did not ask, ${share(k.unasked)} gave, ${per100(k.unasked)} per 100 people. ${SAYS[k.verdict]}` : `${name}: the first result comes ${DAYS} days after the request.`);
