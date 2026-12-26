// The sums behind the scenario page and the trial, kept apart from the pages so they can be tested. The server uses them too.
// Rates are whole percentages, money is in rupees per year.
export function scenario({ donors, yearly, repeat, target, monthly, perMonth, back }) {
  const base = (donors * repeat) / 100, kept = (donors * Math.max(target - repeat, 0)) / 100, plan = Math.floor(((base + kept) * monthly) / 100), returned = Math.floor(((donors - base) * back) / 100);
  return { base: base * yearly, kept: Math.round(kept), plan, returned, stay: Math.round(kept) * yearly, regular: plan * Math.max(perMonth * 12 - yearly, 0), won: returned * yearly };
}
// Donors needed without the change, when `ratio` times as many get it, to show that it is real: 95% confidence, 80% power.
export function groupSize(from, to, ratio = 1) {
  if (from === to) return null;
  const [p, q] = [from / 100, to / 100], m = (p + ratio * q) / (1 + ratio);
  return Math.ceil((1.959964 * Math.sqrt((1 + 1 / ratio) * m * (1 - m)) + 0.841621 * Math.sqrt(p * (1 - p) + (q * (1 - q)) / ratio)) ** 2 / (p - q) ** 2);
}

function wilson(x, n, z) {
  const p = x / n, mid = (p + z ** 2 / (2 * n)) / (1 + z ** 2 / n), half = (z / (1 + z ** 2 / n)) * Math.sqrt((p * (1 - p)) / n + z ** 2 / (4 * n ** 2));
  return [mid - half, mid + half];
}
// The difference between two shares with its range (Newcombe's method, which stays right when few people give).
export function compare(a, b, z = 1.959964) {
  const p = a.again / a.n, q = b.again / b.n, [al, ah] = wilson(a.again, a.n, z), [bl, bh] = wilson(b.again, b.n, z);
  return { by: p - q, low: p - q - Math.sqrt((p - al) ** 2 + (bh - q) ** 2), high: p - q + Math.sqrt((ah - p) ** 2 + (q - bl) ** 2) };
}
const HOPED = 1.31; // the size of the effect in the Thai trial with first-time donors
// Looking at half-finished numbers and stopping at a lucky moment proves nothing, so "works" is said only once the planned number of donors is reached. "Hurts" is said earlier when it is very clear.
export function verdict(told, held) {
  if (!told.n || !held.n) return { verdict: 'early', need: null, diff: null };
  const rate = Math.max((held.again / held.n) * 100, 1), ratio = told.n / held.n, need = groupSize(rate, Math.min(rate * HOPED, 99), ratio), diff = compare(told, held), enough = held.n >= need;
  return { need: { told: Math.ceil(need * ratio), held: need }, diff, verdict: compare(told, held, 3).high < 0 || (enough && diff.high < 0) ? 'hurts' : !enough ? 'early' : diff.low > 0 ? 'works' : 'no difference' };
}
