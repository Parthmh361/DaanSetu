// Which donors to contact and why, whether the model can be trusted, and what a change could bring.
import { h, api, app, can, table, btn, link, card, note, badge, inr, short, count, pct, plural, field, values, say } from './ui.js';
import { bars } from './charts.js';
import { scenario, groupSize } from './scenario.js';

const RULES = {
  newDays: 'A donor counts as new for this many days', lapsedDays: 'Lapsed after this many days without a donation', overdueTimes: 'At risk when the gap is this many times their usual gap', loyalYears: 'Loyal after giving in this many of the last 5 years',
  highPercent: 'High value: the top … percent of givers', repeatDonations: 'Offer monthly giving from this many donations a year', askAfterReportDays: 'Wait this many days after a report before asking', appealGapDays: 'Days between two requests (30 or more)', firstGapDays: 'Usual gap to assume after only one donation, in days',
  holdPercent: 'Of 100 donors, how many do not hear “it has been used” at first, to compare (0 to 50)',
};

// ---------- What is known about "your donation has been used" ----------
// Trials in which chance decided who got the message. times: how often people gave again, compared with those who did not get it.
const TRIALS = [
  { who: 'First-time blood donors, Thailand', told: 'Your blood has been used', people: '2,540', result: '31% more', more: 'very likely between 6% and 63%', times: 1.31, name: 'Thailand', url: 'https://pubmed.ncbi.nlm.nih.gov/32978984' },
  { who: 'Blood donors, Austria', told: 'Your blood has been used', people: 'about 75,000', result: '10% more', times: 1.1, name: 'Austria', url: 'https://www.uni-hamburg.de/en/newsroom/presse/2023/pm76.html' },
  { who: 'Blood donors, Denmark', told: 'Your blood has been used', people: '20,365', result: '3.6% more', more: '6.5% when sent in the evening', times: 1.036, name: 'Denmark', url: 'https://pubmed.ncbi.nlm.nih.gov/31837032' },
  { who: 'New donors to charities, USA', told: 'Thank you, by telephone', people: '500,000', result: 'No change', url: 'https://www.aeaweb.org/articles?id=10.1257/app.20210068' },
  { who: 'Regular blood donors, Italy', told: 'Your blood has been used', people: '8,591', result: '6.9% fewer', url: 'https://doi.org/10.1016/j.jebo.2020.04.014' },
];
const evidence = () => card('Why “it has been used” and not only “thank you”', note('In these trials chance decided who got the message. Most are about blood, not money, so the software also measures the effect on UPAY’s own donors. About regular donors the trials disagree (more in Austria, fewer in Italy), so regular donors do not get this message.'), table([
  ['Who', (t) => h('b', t.who)], ['What they were told', (t) => `“${t.told}”`], ['People', (t) => t.people, 'r num'], ['Gave again', (t) => [t.result, t.more && h('small', t.more)]],
  ['', (t) => h('div.acts', h('a.btn', { href: t.url, target: '_blank', rel: 'noopener', 'aria-label': `Study: ${t.who}` }, 'Study'))],
], TRIALS), h('p', 'For money the answer is still open. On a US website for schools, donors gave again more often after a letter about what their donation did (', h('a', { href: 'https://arxiv.org/abs/1503.02729', target: '_blank', rel: 'noopener' }, 'study'), '). But in ', h('a', { href: 'https://web.archive.org/web/20160306211440/http://data.donorschoose.org/open-data/overview/', target: '_blank', rel: 'noopener' }, 'the public data of that website'), ' 38 of every 100 second donations came before the letter was sent, and a fair comparison of 349,000 first-time donors showed no clear effect. So what counts for UPAY is the comparison with its own donors.'),
  h('div.acts.left', link('#money', 'See the comparison with our own donors', 'btn')));

// ---------- What a change could bring: plain sums, every number can be moved ----------
const SLIDERS = [
  ['donors', 'First-time donors in a year', 100, 30000, 100, 10000, count], ['yearly', 'What one who returns gives in a year', 200, 20000, 100, 1500, (v) => inr(v * 100)], ['repeat', 'Give again within a year today', 1, 90, 0.1, 18.9, (v) => `${v.toFixed(1)}%`], ['target', 'Give again when told “it has been used”', 1, 90, 0.1, 20.79, (v) => `${v.toFixed(1)}%`],
  ['monthly', 'Of those who return, start giving monthly', 0, 30, 1, 0, (v) => `${v}%`], ['perMonth', 'Their monthly amount', 100, 3000, 50, 500, (v) => inr(v * 100)], ['back', 'Of the others, come back later', 0, 20, 1, 0, (v) => `${v}%`],
];
function calculator(messageCost) {
  const now = Object.fromEntries(SLIDERS.map(([id, , , , , start]) => [id, start])), out = h('div.view', { 'aria-live': 'polite' });
  const draw = () => {
    const s = scenario(now), extra = s.stay + s.regular + s.won, n = groupSize(now.repeat, now.target);
    out.replaceChildren(
      h('p.big', h('strong', `+ ${inr(extra * 100)}`), ` a year${s.base ? `, on ${inr(s.base * 100)} from donors who return today (${extra < s.base / 10 ? '+' + ((extra / s.base) * 100).toFixed(1) : '+' + Math.round((extra / s.base) * 100)}%)` : ''}. One message to each donor costs about ${inr(Math.round(now.donors * messageCost) * 100)}.`),
      bars([{ name: 'More donors stay', value: s.stay, more: plural(s.kept, 'donor') }, { name: 'Monthly giving', value: s.regular, more: `${plural(s.plan, 'donor')} change to monthly` }, { name: 'Lapsed donors return', value: s.won, more: plural(s.returned, 'donor') }], { format: (v) => inr(v * 100) }),
      note(n && now.target > now.repeat ? `To prove that ${now.repeat.toFixed(1)}% became ${now.target.toFixed(1)}% and was not luck, a fair test needs about ${count(Math.round(n / 10) * 10)} donors who are told and as many who are not.` : 'Move “when told” above today’s rate to see how many donors a fair test needs.'));
  };
  const move = {}, sliders = SLIDERS.map(([id, label, min, max, step, start, show]) => {
    const text = h('output', show(start)), input = h('input', { type: 'range', id: `s-${id}`, min, max, step, value: start, oninput: () => { now[id] = Number(input.value); text.textContent = show(now[id]); draw(); } });
    move[id] = (v) => { now[id] = v; input.value = v; text.textContent = show(v); draw(); };
    return h('div.slider', h('label', { htmlFor: `s-${id}` }, label), text, input);
  });
  draw();
  return h('section.card', h('div.bar', h('h2', 'What could a change bring?'), badge('Illustration, not a forecast', 'warn')), note('In the USA 18.9 of 100 first-time donors gave again the next year (Fundraising Effectiveness Project, whole year 2025). The number of donors and the amount are examples. Move them to UPAY’s own numbers.'),
    h('div.bar.start', h('span', 'Use the effect found in'), TRIALS.filter((t) => t.times).reverse().map((t) => btn(`${t.name}, ${t.result}`, () => move.target(Math.min(now.repeat * t.times, 90))))), h('div.split.even', h('div.sliders', sliders), out));
}

const model = (m) => card('Can the percentages be trusted?', !m ? note('Scores have not been worked out yet.') : m.note ? h('p', m.note) : [
  h('p', `The model learned from an earlier quarter and was then tested on the last 90 days, which it had not seen. Of ${count(m.donors)} donors, ${count(m.gave)} gave. Shown one donor who gave and one who did not, it ranked the giver higher in `, h('b', `${Math.round(m.auc * 100)} of 100 cases`), ' (50 would be a coin toss).'),
  table([['Donors, from least to most likely', (c) => c.name], ['Model said', (c) => pct(c.predicted, 1), 'r num'], ['Really gave', (c) => pct(c.actual, 1), 'r num'], ['Donors', (c) => count(c.n), 'r num']], m.calibration.map((c, i) => ({ ...c, name: ['Least likely fifth', 'Second fifth', 'Middle fifth', 'Fourth fifth', 'Most likely fifth'][i] })))]);

const proof = (b) => b && card('Tested on 95,412 real donors', h('p', 'UPAY’s own history is still short, so the same code was also tested on a public data set: one 1997 letter campaign of a national veterans organization in the USA (KDD Cup 1998).'),
  h('h3', 'Money left after postage, from the donors held back for the test'), bars([{ name: 'Write to everyone', value: b.netAll, soft: true }, { name: `Write to the ${b.contacted}% the model picks`, value: b.netModel }], { format: (v) => `$${count(v)}` }),
  h('p', h('b', `${b.gain}% more`), ` on average over ${b.splits} repeats (single runs gave between ${b.gainRange[0]}% and ${b.gainRange[1]}%), and better in ${b.better} of ${b.splits}.`),
  note(`Read this with care: the gain comes from saving $${b.letter} per letter. A WhatsApp message costs about a cent, and then leaving people out gained nothing. For UPAY the model is there to choose the right message and to avoid tiring donors, not to save postage.`));

export default {
  title: 'Growth',
  load: () => api('/api/growth'),
  view(d) {
    const rules = h('form.view', { onsubmit: (e) => e.preventDefault() }, h('div.grid2', Object.entries(RULES).map(([k, label]) => field({ name: k, label, type: 'number', step: 'any', min: k === 'appealGapDays' ? 30 : 0, value: d.rules[k], disabled: !can('approve') }))),
      can('approve') && h('div.acts.left', btn('Save and sort donors again', async () => { const { donors } = await api('/api/rules', values(rules)); say(`Saved. ${plural(donors, 'donor')} sorted again.`); await app.refresh(); }, 'pri')));
    return [
      card('Donor groups and next steps', note('The first rule that fits decides, and rules with less contact come first. Nothing is sent until someone approves it.'), table([
        ['Group', (s) => link(`#donors?${new URLSearchParams({ segment: s.segment, action: s.action })}`, s.segment)], ['Next step', (s) => d.actions[s.action]], ['Donors', (s) => count(s.donors), 'r num'], ['Gave in 12 months', (s) => short(s.year_paise ?? 0), 'r num'],
        ['Chance to give in 90 days', (s) => (s.chance === null ? h('span.mute', 'Too little history') : pct(s.chance)), 'r num'],
      ], d.segments, 'No scores yet.'), h('details', h('summary', 'How the groups are formed'), rules), can('approve') && h('div.acts.left', btn('Refresh scores now', async () => { const { donors } = await api('/api/score', {}); say(`${plural(donors, 'donor')} scored.`); await app.refresh(); }))),
      evidence(), calculator(d.messageCost), model(d.model), proof(d.backtest),
    ];
  },
};
