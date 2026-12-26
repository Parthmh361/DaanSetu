// Places each donor in a segment, picks one next action, and estimates the chance and size of the next donation.
import { all, run, tx, setting, saveSetting, istDay } from './db.js';
import { vector, train, predict, auc, calibration } from './model.js';
import { inr } from './payments.js';

const DAY = 864e5, num = (day) => Math.floor(Date.parse(day.slice(0, 10)) / DAY);
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

// All received donations by donor, oldest first: [[day number, paise], ...]
function histories() {
  const by = new Map();
  for (const g of all('SELECT donor_id, received_at, paise FROM received_donation WHERE paise > 0 ORDER BY received_at')) {
    const row = [num(g.received_at), g.paise];
    by.has(g.donor_id) ? by.get(g.donor_id).push(row) : by.set(g.donor_id, [row]);
  }
  return by;
}

// What was known about a donor on one day. Later donations are left out, so the model can be tested on the past.
function summary(donations, at, firstGap) {
  const g = donations.filter(([d]) => d <= at);
  if (!g.length) return null;
  const days = [...new Set(g.map(([d]) => d))], gaps = days.slice(1).map((d, i) => d - days[i]), last = days.at(-1);
  return {
    recencyDays: at - last, count: g.length, recentCount: g.filter(([d]) => d > at - 365).length, average: g.reduce((n, [, p]) => n + p, 0) / g.length / 100,
    tenureDays: at - days[0], usualGapDays: gaps.length ? median(gaps) : firstGap, sameSeason: g.some(([d]) => d > at - 365 && d <= at - 365 + 90), // gave in the same 90 days a year ago
    yearPaise: g.filter(([d]) => d > at - 365).reduce((n, [, p]) => n + p, 0), years: new Set(g.filter(([d]) => d > at - 5 * 365).map(([d]) => Math.floor((at - d) / 365))).size,
  };
}

const WINDOW = 90, ENOUGH = { givers: 50, others: 50 };
function sample(by, at, firstGap) {
  const rows = [];
  for (const donations of by.values()) {
    const r = summary(donations, at, firstGap);
    if (!r) continue;
    const next = donations.filter(([d]) => d > at && d <= at + WINDOW);
    rows.push({ x: vector(r), gave: next.length ? 1 : 0, amount: next.reduce((n, [, p]) => n + p, 0) / 100 });
  }
  return rows;
}
const enough = (rows) => { const givers = rows.filter((r) => r.gave).length; return givers >= ENOUGH.givers && rows.length - givers >= ENOUGH.others; };

// Learns from who gave in one past quarter and is checked on the quarter after it, which it never saw.
function learn(by, today, firstGap) {
  const older = sample(by, today - 2 * WINDOW, firstGap), newer = sample(by, today - WINDOW, firstGap);
  if (!enough(older) || !enough(newer)) return { model: null, note: `Not enough history yet. The model needs at least ${ENOUGH.givers} donors who gave in each of the last two quarters, so chances are hidden instead of guessed.` };
  const check = train(older), scores = newer.map((r) => predict(check, r.x).chance), y = newer.map((r) => r.gave);
  return { model: train(newer), auc: auc(scores, y), calibration: calibration(scores, y, 5), donors: newer.length, gave: y.filter(Boolean).length };
}

// What else matters about each person. Whatever belongs to a merged record counts for the person it was joined to.
function states() {
  const person = 'SELECT coalesce(d.merged_into, d.id) AS id', set = (from) => new Set(all(`${person} FROM ${from}`).map((r) => r.id));
  const complaint = set("task t JOIN donor d ON d.id = t.donor_id WHERE t.kind = 'Complaint' AND t.closed_at IS NULL"), monthly = set("subscription s JOIN donor d ON d.id = s.donor_id WHERE s.status = 'active'");
  // "Your donation has been used" does not count as a report here: it goes to givers all year, and would keep moving the date of the next request.
  const report = new Map(all(`${person}, max(coalesce(m.sent_at, m.created_at)) AS at FROM message m JOIN donor d ON d.id = m.donor_id WHERE m.cycle IS NOT NULL AND m.donation_id IS NULL AND m.status IN ('sent','delivered','read','simulated') GROUP BY 1`).map((r) => [r.id, r.at]));
  return all('SELECT id, opted_out_at, (phone IS NULL AND email IS NULL AND wa_user_id IS NULL) AS unreachable FROM donor WHERE merged_into IS NULL')
    .map((d) => ({ ...d, complaint: complaint.has(d.id), monthly: monthly.has(d.id), report_at: report.get(d.id) }));
}

// The first rule that matches wins, and rules with less contact come first.
function place(d, r, today, rules, high) {
  const months = Math.round(r.recencyDays / 30), overdue = r.recencyDays > rules.overdueTimes * r.usualGapDays;
  if (d.opted_out_at) return ['Opted out', 'none', 'Asked us to stop'];
  if (d.complaint) return ['Complaint open', 'none', 'Wait until the complaint is closed'];
  if (d.unreachable) return ['No contact', 'none', 'No phone number or email'];
  if (r.yearPaise >= high) return ['High value', 'call', `Gave ${inr(r.yearPaise)} in the last 12 months. A personal call, never an automatic message`];
  if (r.tenureDays <= rules.newDays) return ['New', 'thank', 'First donation within the last ' + rules.newDays + ' days. Thank them and send the first report; do not ask yet'];
  if (r.recencyDays <= 365 && r.years >= rules.loyalYears) return ['Loyal', 'report', `Gave in ${r.years} of the last 5 years. Extra requests can reduce giving here`];
  if (d.monthly) return ['Monthly', 'report', 'Gives every month already'];
  if (r.recencyDays > rules.lapsedDays) return ['Lapsed', 'winback', `Last donation ${months} months ago. One message about their past cause`];
  const since = d.report_at ? today - num(d.report_at) : null, ready = since !== null && since >= rules.askAfterReportDays && since <= 90;
  if (r.count === 1 && ready) return ['First donation', 'second', `Gave once, ${months} months ago, and read a report ${since} days ago. One request, and only this one`]; // most first donors never give again, so waiting for a habit is waiting too long
  if (overdue) {
    const why = `Usually gives every ${Math.round(r.usualGapDays)} days; last donation was ${r.recencyDays} days ago`;
    return ready ? ['At risk', 'ask', `${why}. A report went out ${since} days ago`] : ['At risk', 'report', `${why}. Send a report first, and ask about ${rules.askAfterReportDays} days later`];
  }
  if (r.count > 2 && r.recentCount >= rules.repeatDonations) return ['Repeat', 'autopay', `Gave ${r.recentCount} times in 12 months. Offer monthly giving`];
  return ['Active', 'report', 'Nothing to ask now. Keep them informed'];
}

export function scoreDonors() {
  const by = histories(), today = num(istDay()), rules = setting('rules'), learned = learn(by, today, rules.firstGapDays), version = istDay(), cost = 1.02; // rupees per message through WhatsApp's official way: 0.8631 + 18% GST
  const known = new Map(), years = [];
  for (const [id, donations] of by) { const r = summary(donations, today, rules.firstGapDays); if (!r) continue; known.set(id, r); if (r.yearPaise) years.push(r.yearPaise); }
  years.sort((a, b) => b - a);
  const high = years.length >= 20 ? Math.max(years[Math.floor((years.length * rules.highPercent) / 100)], 1) : Infinity; // a top 5% of three people means nothing
  const people = states();
  const chances = learned.model ? [...known.values()].map((r) => predict(learned.model, vector(r)).chance) : [], unlikely = chances.reduce((a, b) => a + b, 0) / (chances.length || 1) / 4;
  tx(() => {
    run('DELETE FROM score');
    for (const d of people) {
      const r = known.get(d.id);
      if (!r) continue;
      let [segment, action, reason] = place(d, r, today, rules, high);
      const guess = learned.model && predict(learned.model, vector(r)), expected = guess && guess.chance * guess.amount;
      if (guess && ['ask', 'winback', 'autopay', 'second'].includes(action) && (expected <= cost || guess.chance < unlikely)) [action, reason] = ['none', `${reason}. But ${expected <= cost ? 'a message costs about as much as it is likely to bring' : 'they are very unlikely to give now, and each request they do not want costs goodwill'}`];
      run('INSERT INTO score(donor_id, segment, action, reason, probability, expected_paise, value_paise, model_version) VALUES (?,?,?,?,?,?,?,?)',
        d.id, segment, action, reason, guess ? guess.chance : null, guess ? Math.round(guess.amount * 100) : null, r.yearPaise, learned.model ? version : null);
    }
    saveSetting('model', { at: new Date().toISOString(), note: learned.note ?? null, auc: learned.auc ?? null, calibration: learned.calibration ?? null, donors: learned.donors ?? by.size, gave: learned.gave ?? null, high: high === Infinity ? null : high });
  });
  return people.length;
}
