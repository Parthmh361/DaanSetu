// Tests the donor model on real, public donor records: the KDD Cup 1998 set (95,412 people mailed by a national veterans organization in the US).
// Get cup98LRN.txt from https://kdd.ics.uci.edu/databases/kddcup98/kddcup98.html, put it in data/kdd98, then: npm run backtest
import { createReadStream, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { FEATURES, vector, train, predict, auc, calibration } from '../src/model.js';
import { random } from './random.js';

const FILE = process.argv[2] || 'data/kdd98/cup98LRN.txt', LETTER = 0.68, MESSAGE = 0.012, SPLITS = 20; // dollars; a WhatsApp message (₹1.02) is about 1.2 cents
const people = [], month = (v) => { const t = v.trim().padStart(4, '0'); return Number(t.slice(0, 2)) * 12 + Number(t.slice(2)); }; // YYMM
let col;
for await (const line of createInterface({ input: createReadStream(FILE, 'latin1') })) {
  const f = line.split(',');
  if (!col) { col = Object.fromEntries(f.map((h, i) => [h.trim(), i])); continue; }
  const get = (h) => f[col[h]].trim(), now = 97 * 12 + 6, last = month(get('LASTDATE')), first = month(get('FISTDATE')) || last, count = Number(get('NGIFTALL'));
  people.push({
    gave: Number(get('TARGET_B')), amount: Number(get('TARGET_D')) || 0,
    x: vector({ recencyDays: Math.max(now - last, 0) * 30, tenureDays: Math.max(now - first, 1) * 30, count, recentCount: Number(get('RFA_2F')), average: Number(get('AVGGIFT')), usualGapDays: count > 1 ? ((last - first) * 30) / (count - 1) : 180, sameSeason: false }),
  });
}

// A fixed pseudo-random order, so anyone who runs this gets the same numbers.
function shuffled(list, seed) {
  const a = [...list], next = random(seed);
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const sum = (list, f) => list.reduce((n, p) => n + f(p), 0), mean = (list) => sum(list, (v) => v) / list.length, round = (v, d = 0) => Number(v.toFixed(d));
const runs = [], pooled = { chance: [], gave: [] };
let model;
for (let s = 1; s <= SPLITS; s++) {
  const order = shuffled(people, s * 7919), cut = Math.floor(order.length * 0.7);
  model = train(order.slice(0, cut));
  const held = order.slice(cut).map((p) => { const e = predict(model, p.x); return { ...p, chance: e.chance, worth: e.chance * e.amount }; }).sort((a, b) => b.worth - a.worth);
  const net = (list, cost) => sum(list, (p) => p.amount - cost), money = sum(held, (p) => p.amount);
  runs.push({
    all: net(held, LETTER), chosen: net(held.filter((p) => p.worth > LETTER), LETTER), share: held.filter((p) => p.worth > LETTER).length / held.length,
    allCheap: net(held, MESSAGE), chosenCheap: net(held.filter((p) => p.worth > MESSAGE), MESSAGE), auc: auc(held.map((p) => p.chance), held.map((p) => p.gave)),
    curve: Array.from({ length: 10 }, (_, i) => { const top = held.slice(0, Math.round(((i + 1) * held.length) / 10)); return { money: sum(top, (p) => p.amount) / money, net: net(top, LETTER) }; }),
  });
  for (const p of held) { pooled.chance.push(p.chance); pooled.gave.push(p.gave); }
}
const avg = (k) => mean(runs.map((r) => r[k])), out = {
  people: people.length, gave: sum(people, (p) => p.gave), splits: SPLITS, held: Math.ceil(people.length * 0.3), letter: LETTER, message: MESSAGE,
  netAll: round(avg('all')), netModel: round(avg('chosen')), gain: round(100 * (avg('chosen') / avg('all') - 1)), gainRange: [Math.min, Math.max].map((f) => round(f(...runs.map((r) => 100 * (r.chosen / r.all - 1))))),
  better: runs.filter((r) => r.chosen > r.all).length, contacted: round(100 * avg('share')), auc: round(avg('auc'), 3), cheapAll: round(avg('allCheap')), cheapModel: round(avg('chosenCheap')),
  curve: Array.from({ length: 10 }, (_, i) => ({ share: (i + 1) * 10, money: round(100 * mean(runs.map((r) => r.curve[i].money)), 1), net: round(mean(runs.map((r) => r.curve[i].net))) })),
  calibration: calibration(pooled.chance, pooled.gave).map((b) => ({ predicted: round(100 * b.predicted, 2), actual: round(100 * b.actual, 2) })),
  weights: FEATURES.map((name, i) => ({ name, weight: round(model.chance.w[i + 1], 3) })).filter((w) => w.weight),
};
writeFileSync('data/backtest.json', JSON.stringify(out, null, 1));
console.log(out);
