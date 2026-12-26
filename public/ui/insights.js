// How giving develops. All numbers come from received donations, net of refunds; joined donor records count as one person.
import { h, api, table, link, card, note, inr, short, count, pct, plural, day } from './ui.js';
import { columns, bars, meter, shade } from './charts.js';

const month = (ym, style = 'long') => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-IN', { month: style, year: 'numeric' });
const tile = (label, value, more) => h('div.card', h('span', label), h('strong', value), more && h('small', more));
const change = (now, before) => (before ? `${now >= before ? 'Up' : 'Down'} ${pct(Math.abs(now / before - 1), 1)} on the 12 months before` : 'No earlier year to compare with');

export default {
  title: 'Insights',
  load: () => api('/api/insights'),
  view({ growth: g, retention: r, campaigns, causes, centres, operations: o }) {
    const now = g.months.at(-1).month;
    return [
      h('div.kpis', tile('Received in the last 12 months', short(g.year), change(g.year, g.before)), tile('This financial year so far', short(g.fy), 'Since 1 April'), tile('Donors who gave in the last 12 months', count(g.active), `${g.perDonor.toFixed(1)} donations each on average`), tile('Average donation', inr(Math.round(g.average / 100) * 100), plural(g.monthly, 'monthly donor'))),
      h('section.card', h('div.bar', h('h2', 'Received each month'), h('p.legend', h('span.key'), 'Last 12 months', h('span.key.soft'), 'The 12 months before')),
        columns(g.months.map((m, i) => ({ value: m.paise, soft: i < 12, label: `${month(m.month)}${m.month === now ? ' (so far)' : ''}`, tick: i % 3 === 2 ? month(m.month, 'short').replace(' ', ' ’').replace('’20', '’') : null, more: `${plural(m.donations, 'donation')}, ${plural(m.newDonors, 'new donor')}` })), { format: inr, axis: short, name: 'Received each month' }),
        h('details', h('summary', 'Show as a table'), table([['Month', (m) => month(m.month)], ['Received', (m) => inr(m.paise), 'r num'], ['Donations', (m) => count(m.donations), 'r num'], ['New donors', (m) => count(m.newDonors), 'r num']], [...g.months].reverse()))),
      card('Do donors come back?', h('div.kpis',
        tile('Gave a second time within a year', r.second ? pct(r.second.rate) : 'Too early', r.second ? `Of ${count(r.second.of)} donors whose first donation was one to two years ago` : 'Needs donors who joined over a year ago'),
        tile('Gave last year and again this year', r.yearly ? pct(r.yearly.rate) : 'Too early', r.yearly ? `Of ${count(r.yearly.of)} donors` : 'Needs two years of donations'),
        tile('At risk of leaving', count(r.risk.donors), [`They gave ${short(r.risk.paise)} in the last 12 months. `, link('#donors?segment=At+risk', 'See them')])),
        h('h3', 'By the month of the first donation'), note('Share of new donors who gave again. A share appears only after every donor of that month had the full time.'), table([
          ['First donation in', (c) => month(c.month), 'nowrap'], ['New donors', (c) => count(c.donors), 'r num'], ['Within 3 months', (c) => shade(c.m3)], ['Within 6 months', (c) => shade(c.m6)], ['Within 12 months', (c) => shade(c.m12)],
        ], [...r.cohorts].reverse().slice(0, 18), 'No donors yet.')),
      card('Campaigns', table([
        ['Campaign', (c) => [h('b', c.name), h('small', [c.cause, c.centre, c.starts_on && `${day(c.starts_on)} to ${day(c.ends_on)}`].filter(Boolean).join(', '))]],
        ['Raised', (c) => [inr(c.raised), h('small', plural(c.donations, 'donation'))], 'r num'],
        ['Goal', (c) => (c.goal_paise ? [meter(c.raised / c.goal_paise, `${c.name}: share of the goal reached`), h('small', `${pct(c.raised / c.goal_paise)} of ${inr(c.goal_paise)}`)] : h('span.mute', 'No goal set'))],
        ['Cost', (c) => [inr(c.cost_paise), c.raised > 0 && h('small', `${((c.cost_paise / c.raised) * 100).toFixed(1)}% of what it raised`)], 'r num'],
        ['Second donations', (c) => count(c.repeat), 'r num'],
      ], campaigns, 'No campaigns yet. The admin can add one in Settings.'), campaigns.length > 0 && note('“Second donations” counts donors who gave for the second time in this campaign. That is how a campaign builds lasting support.')),
      h('div.two', card('By cause, last 12 months', causes.length ? bars(causes.map((c) => ({ name: c.name, value: c.paise, more: plural(c.donors, 'donor') })), { format: short }) : note('No donations yet.')),
        card('By centre, last 12 months', table([['Centre', (c) => [h('b', c.name), h('small', plural(c.donors, 'donor'))]], ['Received', (c) => short(c.paise), 'r num'], ['Yearly target', (c) => (c.target ? [meter(c.paise / c.target, `${c.name}: share of the target reached`), h('small', `${pct(c.paise / c.target)} of ${short(c.target)}`)] : h('span.mute', 'No target set'))]], centres, 'No centres yet.'), note('Only donations given for a certain centre. Most donations are given for a cause.'))),
      card('Daily work', h('ul.plain',
        h('li', o.unmatched.n ? `${plural(o.unmatched.n, 'imported line')} worth ${inr(o.unmatched.paise)} still without a donor` : 'Every imported payment has a donor'), h('li', `${plural(o.pending, 'draft')} waiting for approval`), h('li', `${plural(o.reports, 'report')} sent to donors, message cost about ${inr(o.spent)}`),
        h('li', o.hours === null ? 'Hours saved: unknown. Enter in Settings how many minutes one report takes by hand.' : `About ${plural(o.hours, 'hour')} of writing by hand saved`))),
    ];
  },
};
