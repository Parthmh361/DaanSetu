// The dashboard's numbers. Everything is counted from received donations, net of refunds, with merged donors as one person.
import { all, get, setting, istDay } from './db.js';

const DAY = 864e5, dayNo = (s) => Math.floor(Date.parse(s.slice(0, 10)) / DAY), addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number), t = y * 12 + m - 1 + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; };
let kept = null;
export const forget = () => { kept = null; };
export function insights() {
  if (kept && Date.now() - kept.at < 60e3) return kept.data; // counting 100,000 donations on every page view would slow the chat down
  const today = istDay(), now = dayNo(today), thisMonth = today.slice(0, 7), fyStart = `${today.slice(5, 7) >= '04' ? today.slice(0, 4) : today.slice(0, 4) - 1}-04-01`;
  const months = new Map(Array.from({ length: 24 }, (_, i) => [addMonths(thisMonth, i - 23), { paise: 0, donations: 0, newDonors: 0 }]));
  const donors = new Map(), sums = { year: 0, before: 0, fy: 0, donations: 0 }, second = new Map(), active = new Set(), activeBefore = new Set(), causes = new Map(), centres = new Map(), campaigns = new Map();
  const tally = (map, key, g) => { const t = map.get(key) ?? map.set(key, { paise: 0, donations: 0, donors: new Set() }).get(key); t.paise += g.paise; t.donations++; t.donors.add(g.donor_id); };
  for (const g of all("SELECT id, donor_id, paise, date(received_at, '+330 minutes') AS day, campaign_id, cause, centre_id FROM received_donation WHERE paise > 0 AND received_at IS NOT NULL ORDER BY received_at, id")) {
    const d = dayNo(g.day), age = now - d, m = months.get(g.day.slice(0, 7)), known = donors.get(g.donor_id);
    if (g.campaign_id) tally(campaigns, g.campaign_id, g);
    if (age < 365) { sums.year += g.paise; sums.donations++; active.add(g.donor_id); tally(causes, g.cause ?? 'Not given', g); if (g.centre_id) tally(centres, g.centre_id, g); } else if (age < 730) { sums.before += g.paise; activeBefore.add(g.donor_id); }
    if (g.day >= fyStart) sums.fy += g.paise;
    if (m) { m.paise += g.paise; m.donations++; if (!known) m.newDonors++; }
    if (!known) donors.set(g.donor_id, { first: d, month: g.day.slice(0, 7), again: null });
    else if (known.again === null && d > known.first) { known.again = d - known.first; second.set(g.campaign_id, (second.get(g.campaign_id) ?? 0) + 1); }
  }
  const cohorts = new Map();
  let firsts = 0, seconds = 0;
  for (const d of donors.values()) {
    const age = now - d.first, c = cohorts.get(d.month) ?? cohorts.set(d.month, { donors: 0, m3: 0, m6: 0, m12: 0 }).get(d.month);
    c.donors++;
    if (d.again !== null) for (const [k, limit] of [['m3', 91], ['m6', 183], ['m12', 365]]) if (d.again <= limit) c[k]++;
    if (age >= 365 && age < 730) { firsts++; if (d.again !== null && d.again <= 365) seconds++; }
  }
  const stayed = [...activeBefore].filter((id) => active.has(id)).length;
  // A month's rate is shown only when even its last donors had the full time to give again.
  const full = (month, days) => now - dayNo(`${addMonths(month, 1)}-01`) >= days;
  const risk = get("SELECT count(*) AS donors, coalesce(sum(value_paise), 0) AS paise FROM score WHERE segment = 'At risk'"), minutes = setting('reportMinutesByHand');
  const sent = get("SELECT count(*) AS n FROM message WHERE cycle IS NOT NULL AND donation_id IS NULL AND status IN ('sent','delivered','read','simulated')").n;
  const data = {
    growth: { year: sums.year, before: sums.before, fy: sums.fy, active: active.size, average: sums.donations ? Math.round(sums.year / sums.donations) : 0, perDonor: active.size ? sums.donations / active.size : 0, monthly: get("SELECT count(DISTINCT coalesce(d.merged_into, d.id)) AS n FROM subscription s JOIN donor d ON d.id = s.donor_id WHERE s.status = 'active'").n,
      months: [...months].map(([month, v]) => ({ month, ...v })) },
    retention: { second: firsts ? { rate: seconds / firsts, of: firsts } : null, yearly: activeBefore.size ? { rate: stayed / activeBefore.size, of: activeBefore.size } : null, risk,
      cohorts: [...cohorts].filter(([m]) => months.has(m)).sort().map(([month, c]) => ({ month, donors: c.donors, m3: full(month, 91) ? c.m3 / c.donors : null, m6: full(month, 183) ? c.m6 / c.donors : null, m12: full(month, 365) ? c.m12 / c.donors : null })) },
    campaigns: all('SELECT p.*, c.name AS centre FROM campaign p LEFT JOIN centre c ON c.id = p.centre_id').map((p) => ({ ...p, raised: campaigns.get(p.id)?.paise ?? 0, donations: campaigns.get(p.id)?.donations ?? 0, repeat: second.get(p.id) ?? 0 })).sort((a, b) => b.raised - a.raised),
    causes: [...causes].map(([name, t]) => ({ name, paise: t.paise, donors: t.donors.size })).sort((a, b) => b.paise - a.paise).slice(0, 12),
    centres: all('SELECT id, name, target_paise AS target FROM centre').map((c) => ({ name: c.name, target: c.target, paise: centres.get(c.id)?.paise ?? 0, donors: centres.get(c.id)?.donors.size ?? 0 })).sort((a, b) => b.paise - a.paise),
    operations: {
      unmatched: get("SELECT count(*) AS n, coalesce(sum(amount_paise), 0) AS paise FROM raw_import WHERE status IN ('review','unidentified')"), pending: get("SELECT count(*) AS n FROM report WHERE status = 'draft'").n,
      reports: sent, hours: minutes ? Math.round((sent * minutes) / 60) : null, spent: Math.round(get("SELECT count(*) AS n FROM message WHERE category IN ('update','appeal') AND status IN ('sent','delivered','read','simulated')").n * setting('messageCost') * 100),
    },
  };
  kept = { at: Date.now(), data };
  return data;
}
