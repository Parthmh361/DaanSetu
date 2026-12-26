// What the donations were used for: one list a month from the expense sheets, one approval, and then every donor of a used donation hears about it.
import { h, api, app, can, table, longTable, btn, act, link, card, note, badge, inr, short, count, pct, plural, day, say } from './ui.js';
import { bars, meter } from './charts.js';

export const name = (month) => new Date(`${month}-15T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
const fund = (wish) => ({ '': 'Where needed most', '-': 'Kept (corpus, membership)', '?': 'Not understood yet' })[wish] ?? wish;
const tile = (label, value, more) => h('div.card', h('span', label), h('strong', value), more && h('small', more));
const soon = () => (app.me.demo ? 'in a moment' : 'this evening');
const state = (m) => (!m.approved ? badge('Not told yet', 'warn') : m.changed ? badge('Changed since', 'warn') : badge(`Told on ${day(m.approved)}`, 'ok'));

// ---------- The measured comparison ----------
export function trialCard(t, holdPercent) {
  const share = (g) => (g.n ? g.again / g.n : 0), of = (g) => `${count(g.again)} of ${count(g.n)} donors`, points = (x) => (Math.abs(x) * 100).toFixed(1);
  const says = {
    early: ['Too early to say', 'warn', t.need ? `So far ${count(t.told.n)} donors who were told and ${count(t.held.n)} who were not have had their ${t.days} days. For a fair answer about ${count(t.need.told)} and ${count(t.need.held)} are needed. Nobody is called the winner before that.` : `Nobody has had the full ${t.days} days yet.`],
    works: ['It works', 'ok', t.diff && `Of 100 donors who were told, ${points(t.diff.by)} more gave again. The true figure is very likely between ${points(t.diff.low)} and ${points(t.diff.high)}.`],
    'no difference': ['No clear difference', '', t.diff && `The groups are large enough now. The difference is ${t.diff.by < 0 ? 'minus ' : ''}${points(t.diff.by)} of 100 donors, which can be chance.`],
    hurts: ['Stop and look', 'bad', t.diff && `Of 100 donors who were told, ${points(t.diff.by)} fewer gave again. That is very unlikely to be chance.`],
  }[t.verdict];
  const early = t.verdict === 'early', chart = t.told.n > 0 && t.held.n > 0 && bars([{ name: 'Told “it has been used”', value: share(t.told), more: of(t.told) }, { name: 'Not told', value: share(t.held), more: of(t.held), soft: true }], { format: (v) => pct(v, 1), max: Math.max(share(t.told), share(t.held), 0.01) });
  return h('section.card', h('div.bar', h('h2', 'Does the message bring donors back?'), badge(says[0], says[1])),
    note(`About ${holdPercent} of 100 donors, picked by chance, do not get the message at first. Both groups get the same reports and the same requests. After ${t.days} days we count who gave again. Then the others hear it too.`),
    early ? t.need && meter(Math.min(t.told.n / t.need.told, t.held.n / t.need.held), 'Share of the donors needed for a fair answer') : chart, h('p', says[2]),
    early && chart && h('details', h('summary', 'Numbers so far'), h('div.view', note('Please decide nothing on these. With so few donors the gap can be pure chance.'), chart)), t.running > 0 && note(`${plural(t.running, 'donor is', 'donors are')} still inside the ${t.days} days. The next ${t.running === 1 ? 'one is' : 'ones are'} counted from ${day(t.next)}.`));
}

const wishes = (rows) => card('Purposes the software does not understand', note('These donations wait until someone says what the donor meant. Say it once, and it counts for every donation with the same words.'), table([
  ['The donor’s words', (u) => h('b', `“${u.text}”`)], ['Donations', (u) => [count(u.donations), h('small', inr(u.paise))], 'r num'],
  ['It means', (u) => (can('money') ? u.select : 'Accounts decides')],
  ['', (u) => can('money') && h('div.acts', btn('Save', async () => { if (!u.select.value) return say('Choose what it means first.', true); await api('/api/wishes', { text: u.text, cause: u.select.value }); say('Saved.'); await app.refresh(); }, 'pri'))],
], rows.map((u) => ({ ...u, select: h('select', { 'aria-label': `What “${u.text}” means` }, h('option', { value: '' }, 'Choose'), app.me.causes.map((c) => h('option', c)), h('option', { value: '-' }, 'Money we keep (corpus, membership)')) }))));

export const money = {
  title: 'Money used',
  load: () => api('/api/money'),
  view(d) {
    const open = d.funds.filter((f) => f.wish !== '-'), sum = (key) => open.reduce((n, f) => n + f[key], 0), got = sum('received'), used = sum('used'), next = d.months.filter((m) => !m.approved || m.changed).at(-1); // the oldest open month first
    if (!d.months.length) return card('No expense sheet yet', h('p', 'Centres already send their expenses every month. Bring that sheet in, as Excel or CSV, and this page shows which donations paid for what.'), can('money') ? h('div.acts.left', link('#imports', 'Bring in a sheet', 'btn pri')) : note('Accounts does this on the Imports page.'));
    return [
      h('div.kpis', tile(`Received since ${day(d.since)}`, short(got)), tile('Used', short(used), got ? `${pct(used / got)} of what came in` : null), tile('Waiting for its turn', short(got - used), plural(sum('waiting'), 'donation')),
        tile('Expenses matched to donations', d.spent ? pct(d.covered / d.spent) : '0%', `${short(d.covered)} of ${short(d.spent)}`)),
      h('section.card', h('div.bar', h('h2', 'Month by month'), d.sending > 0 && badge(`${plural(d.sending, 'message')} going out`, 'ok')), note('One approval a month makes the list public and tells the donors whose donations are now used.'), table([
        ['Month', (m) => h('b', name(m.month)), 'nowrap'], ['Spent', (m) => inr(Math.round(m.paise / 100) * 100), 'r num'], ['From the sheets', (m) => [plural(m.lines, 'line'), h('small', plural(m.centres, 'centre'))]], ['Donors', state],
        ['', (m) => h('div.acts', link(`#money/${m.month}`, m.approved && !m.changed ? 'Open' : 'Read and approve', `btn ${m === next ? 'pri' : ''}`))],
      ], d.months)),
      card('Funds', note('In each fund the oldest donation is used first. Money for one cause or centre never pays for another. Running costs are paid only from “Where needed most”.'), table([
        ['Given for', (f) => [h('b', fund(f.wish)), h('small', plural(f.donations, 'donation'))]], ['Received', (f) => inr(Math.round(f.received / 100) * 100), 'r num'],
        ['Used', (f) => (f.wish === '-' ? h('span.mute', 'Stays') : [meter(f.received ? f.used / f.received : 0, `${fund(f.wish)}: share used`), h('small', `${inr(Math.round(f.used / 100) * 100)}, ${pct(f.received ? f.used / f.received : 0)}`)])],
        ['Waiting', (f) => (f.wish === '-' ? '' : [plural(f.waiting, 'donation'), f.oldest && h('small', `Oldest: ${day(f.oldest)}`)])], ['From donation to use', (f) => (f.days === null ? '' : `Usually ${plural(f.days, 'day')}`)],
      ], d.funds, 'No donations yet.')),
      d.unknown.length > 0 && wishes(d.unknown), trialCard(d.trial, d.holdPercent),
      h('p', h('a.btn', { href: '/funds', target: '_blank', rel: 'noopener' }, 'Open the public page')),
    ];
  },
};

// ---------- One month ----------
async function change(e, labels) {
  const { donations, told } = await api(`/api/expenses/${e.id}`), gone = e.status === 'void';
  await act({
    title: gone ? 'Count this line again?' : 'Change this line', ok: gone ? 'Count it again' : 'Save',
    text: h('div', h('p', `${inr(e.amount_paise)}, ${day(e.spent_on)}, ${e.centre ?? 'office'}${e.item ? `: “${e.item}”` : ''}`), !gone && h('p.mute', donations ? `${plural(donations, 'donation is', 'donations are')} counted for it. ${told ? `${plural(told, 'donor has', 'donors have')} already been told. They get a short correction if what they read is no longer right.` : 'No donor has been told yet.'}` : 'No donation is counted for it yet.')),
    fields: [...(gone ? [] : [{ name: 'cause', label: 'Paid from donations for', type: 'select', value: e.cause ?? '', options: [['', 'Running costs (only “Where needed most”)'], ...app.me.causes.filter((c) => !/needed most/i.test(c)).map((c) => [c, c])] }, { name: 'label', label: 'What donors read', type: 'select', value: e.label, options: labels.map((l) => [l, l]) },
      { name: 'remove', type: 'checkbox', label: 'Take this line out: it is wrong or was sent twice' }]), { name: 'reason', label: 'Why?', required: true, maxLength: 200 }],
    run: (v) => api(`/api/expenses/${e.id}`, gone ? { reason: v.reason } : v),
  }, (out) => (out.told ? `Saved. ${plural(out.told, 'donor')} will get a correction.` : 'Saved.'));
}
const approve = (d) => async () => {
  const send = (anyway) => api(`/api/money/${d.month}/tell`, { anyway }), done = (r) => `Approved. ${r.told ? `${plural(r.told, 'donor')} will hear about it ${soon()}.` : 'The public list is up to date.'}`;
  if (d.verdict === 'hurts') return act({ title: 'Send it although it seems to hurt?', text: 'In your own numbers, donors who got this message gave again less often. You can switch it off instead: set the comparison group to 50 on the Growth page and ask for advice.', ok: 'Send it anyway', run: () => send(true) }, done);
  say(done(await send(false)));
  await app.refresh();
};

export const month = {
  title: 'Money used', nav: 'money',
  load: ({ arg }) => api(`/api/money/${arg}`),
  heading: (d) => name(d.month),
  view(d) {
    const f = d.facts, a = d.approved, fresh = !a || a.changed, whole = (p) => inr(Math.round(p / 100) * 100), { held = 0, queued = 0, failed = 0, skipped = 0, ...out } = d.sent, told = Object.values(out).reduce((n, x) => n + x, 0);
    const centres = (rows) => table([['Centre', (c) => c.name], ['Spent', (c) => whole(c.paise), 'r num']], rows);
    const lines = [
      ['Date', (e) => [day(e.spent_on), h('small', e.voucher && `Voucher ${e.voucher}`)], 'nowrap'], ['Centre', (e) => e.centre ?? 'Office'],
      ['What the sheet says', (e) => [e.item ?? 'Nothing', h('small', e.head)]], ['What donors read', (e) => (e.status === 'void' ? [badge('Taken out', 'bad'), h('small', e.note)] : [h('b', e.label), h('small', e.cause ?? 'Running costs')])],
      ['Amount', (e) => [inr(e.amount_paise), e.status === 'counted' && h('small', e.covered >= e.amount_paise ? 'Matched to donations' : e.covered ? `${pct(e.covered / e.amount_paise)} matched` : 'Not matched to donations')], 'r num'],
      can('money') && ['', (e) => h('div.acts', btn(e.status === 'void' ? 'Count again' : 'Change', () => change(e, d.labels)))],
    ].filter(Boolean);
    return [
      h('p.crumb', link('#money', 'All months')),
      f.paise > 0 && h('section.card.decide', h('div.bar', h('h2', fresh ? (a ? 'The list has changed since it was approved' : 'Tell donors what their donations did') : 'Approved'), a && badge(`By ${a.by} on ${day(a.at)}`, fresh ? 'warn' : 'ok')),
        h('p', `The centres spent ${whole(f.paise)} in ${name(d.month)}. Donations from ${plural(f.donors, 'donor')} paid for it.`),
        a && h('p', [(told || !queued) && `${plural(told, 'donor')} ${told === 1 ? 'was' : 'were'} told.`, queued && `${plural(queued, 'donor')} will hear about it ${soon()}.`, held && `${plural(held, 'donor')}, picked by chance, ${held === 1 ? 'was' : 'were'} left out to compare.`, failed + skipped && `${count(failed + skipped)} could not be reached.`].filter(Boolean).join(' ')),
        !fresh && !d.tell ? null : d.tell + d.hold + d.regular + d.silent > 0 ? h('ul.plain', h('li', h('b', plural(d.tell, 'donor')), ' will be told that the donation has been used.'), d.hold > 0 && h('li', `${plural(d.hold, 'donor')}, picked by chance, will not be told yet. That is how we see whether the message works.`),
          d.regular > 0 && h('li', `${plural(d.regular, 'regular donor')} left out. The trials disagree about them, and in one with 8,591 regular donors this message made them give less often.`), d.silent > 0 && h('li', `${plural(d.silent, 'donor')} did not agree to news, or cannot be reached.`)) : note('No donor is waiting to hear about this month.'),
        d.sample && fresh && [h('h3', 'What one donor receives'), h('div.bubble', d.sample.replace(/(^|\s)_(\S.*?)_(?=\s|$)/g, '$1$2').split('\n').map((line) => h('p', line || '\u00a0')))],
        fresh && (can('approve') ? h('div.acts.left', btn(d.tell ? `Approve and tell ${plural(d.tell, 'donor')}` : 'Approve the list', approve(d), 'pri'), d.tell > 0 && note(`Messages cost about ${inr(d.cost)}.`)) : note('Fundraising approves this list.')),
        !fresh && d.tell > 0 && [note('More donations are used up since the approval.'), can('approve') && h('div.acts.left', btn(`Tell ${plural(d.tell, 'more donor')}`, approve(d), 'pri'))]),
      h('div.two', card('By cause', table([['Paid from donations for', (c) => [h('b', c.name), h('small', c.labels.map((l) => l.name).join(', '))]], ['Spent', (c) => whole(c.paise), 'r num']], f.causes)), card('By centre', centres(f.centres.slice(0, 6)), f.centres.length > 6 && h('details', h('summary', `Show the other ${f.centres.length - 6}`), centres(f.centres.slice(6))))),
      card('Lines from the sheets', note('Only staff see the middle column. Donors and the public page never show it, because it can hold a name.'), longTable(lines, d.lines, async (offset) => (await api(`/api/money/${d.month}?offset=${offset}`)).lines, 'No lines for this month.')),
    ];
  },
};
