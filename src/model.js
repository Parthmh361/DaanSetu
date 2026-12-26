// The donor model: chance of a donation in the next 90 days and its likely amount, from recency, frequency and amount.
// The same code scores our donors and runs the public backtest, so the backtest tests what we really use.

export const FEATURES = ['Months since last donation', 'Number of donations', 'Donations in the last year', 'Usual amount', 'Months since first donation', 'How overdue (against their usual gap)', 'Gave in this season last year'];
export const vector = (r) => [Math.log1p(r.recencyDays / 30), Math.log1p(r.count), Math.min(r.recentCount, 12), Math.log1p(r.average), Math.log1p(r.tenureDays / 30), Math.min(r.recencyDays / Math.max(r.usualGapDays, 15), 6), r.sameSeason ? 1 : 0];

function solve(A, b) {
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  const x = Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) { x[r] = M[r][n]; for (let k = r + 1; k < n; k++) x[r] -= M[r][k] * x[k]; x[r] /= M[r][r]; }
  return x;
}

function scaler(X) {
  const d = X[0].length, mean = Array(d).fill(0), sd = Array(d).fill(0);
  for (const x of X) for (let j = 0; j < d; j++) mean[j] += x[j] / X.length;
  for (const x of X) for (let j = 0; j < d; j++) sd[j] += (x[j] - mean[j]) ** 2 / X.length;
  return { mean, sd: sd.map((v) => Math.sqrt(v) || 1) }; // a column that never changes gets no weight
}
const scale = ({ mean, sd }, x) => x.map((v, j) => (v - mean[j]) / sd[j]);
const dot = (w, z) => { let s = w[0]; for (let j = 0; j < z.length; j++) s += w[j + 1] * z[j]; return s; };
const sigmoid = (t) => 1 / (1 + Math.exp(-t));

// Newton steps on the L2-penalised likelihood (penalty 1/2 * l2 * |w|^2, intercept free). With `weights` 1 and an identity link it is plain ridge regression.
function fit(X, y, { l2 = 1, logistic }) {
  const s = scaler(X), Z = X.map((x) => scale(s, x)), n = s.mean.length + 1;
  let w = Array(n).fill(0);
  for (let step = 0; step < (logistic ? 25 : 1); step++) {
    const H = Array.from({ length: n }, () => Array(n).fill(0)), g = Array(n).fill(0);
    for (let i = 0; i < Z.length; i++) {
      const t = dot(w, Z[i]), p = logistic ? sigmoid(t) : t, v = logistic ? Math.max(p * (1 - p), 1e-9) : 1, e = y[i] - p;
      for (let j = 0; j < n; j++) {
        const a = j ? Z[i][j - 1] : 1;
        g[j] += e * a;
        for (let k = 0; k <= j; k++) H[j][k] += v * a * (k ? Z[i][k - 1] : 1);
      }
    }
    for (let j = 0; j < n; j++) { for (let k = 0; k < j; k++) H[k][j] = H[j][k]; if (j) { H[j][j] += l2; g[j] -= l2 * w[j]; } }
    const d = solve(H, g);
    w = w.map((v, j) => v + d[j]);
    if (Math.max(...d.map(Math.abs)) < 1e-8) break;
  }
  return { ...s, w };
}

// rows: [{x: vector, gave: 0|1, amount}]
export function train(rows) {
  const chance = fit(rows.map((r) => r.x), rows.map((r) => r.gave), { logistic: true }), givers = rows.filter((r) => r.gave), size = fit(givers.map((r) => r.x), givers.map((r) => Math.log(r.amount)), { logistic: false });
  const raw = givers.map((r) => Math.exp(dot(size.w, scale(size, r.x)))), lift = givers.reduce((n, r) => n + r.amount, 0) / raw.reduce((n, v) => n + v, 0); // logs understate the average, so scale back to it
  return { chance, size, lift };
}
export const predict = (m, x) => ({ chance: sigmoid(dot(m.chance.w, scale(m.chance, x))), amount: m.lift * Math.exp(dot(m.size.w, scale(m.size, x))) });

// How often the model ranks a giver above a non-giver: 0.5 is a coin toss, 1 is perfect.
export function auc(scores, y) {
  const order = scores.map((s, i) => [s, y[i]]).sort((a, b) => a[0] - b[0]);
  let rankSum = 0, pos = 0;
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j < order.length && order[j][0] === order[i][0]) j++;
    for (let k = i; k < j; k++) if (order[k][1]) { rankSum += (i + j + 1) / 2; pos++; }
    i = j;
  }
  return (rankSum - (pos * (pos + 1)) / 2) / (pos * (order.length - pos));
}
// Donors in equal groups by predicted chance: does the prediction match what happened?
export function calibration(scores, y, groups = 10) {
  const order = scores.map((s, i) => [s, y[i]]).sort((a, b) => a[0] - b[0]);
  return Array.from({ length: groups }, (_, g) => order.slice(Math.floor((g * order.length) / groups), Math.floor(((g + 1) * order.length) / groups))).filter((b) => b.length)
    .map((b) => ({ n: b.length, predicted: b.reduce((n, r) => n + r[0], 0) / b.length, actual: b.reduce((n, r) => n + r[1], 0) / b.length }));
}
