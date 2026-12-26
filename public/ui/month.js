// What one month's expense sheets say, before donors and the public list see it. A wrong line is corrected here.
import { h, api, app, can, table, longTable, btn, act, link, card, note, badge, inr, pct, plural, day } from './ui.js';
import { question } from './question.js';

const name = (month) => new Date(`${month}-15T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }), whole = (p) => inr(Math.round(p / 100) * 100);
async function change(e, labels) {
  const { donations, told } = await api(`/api/expenses/${e.id}`), gone = e.status === 'void';
  await act({
    title: gone ? 'Count this line again?' : 'Change this line', ok: gone ? 'Count it again' : 'Save',
    text: h('div', h('p', `${inr(e.amount_paise)}, ${day(e.spent_on)}, ${e.centre ?? 'office'}${e.item ? `: “${e.item}”` : ''}`), !gone && told > 0 && h('p.mute', `${plural(told, 'donor has', 'donors have')} read about it. They get a short correction if it is no longer right.`)),
    fields: [...(gone ? [] : [{ name: 'cause', label: 'Paid from donations for', type: 'select', value: e.cause ?? '', options: [['', 'Running costs'], ...app.me.causes.filter((c) => !/needed most/i.test(c)).map((c) => [c, c])] }, { name: 'label', label: 'What donors read', type: 'select', value: e.label, options: labels.map((l) => [l, l]) },
      { name: 'remove', type: 'checkbox', label: 'Take this line out: it is wrong or was sent twice' }]), { name: 'reason', label: 'Why?', required: true, maxLength: 200 }],
    run: (v) => api(`/api/expenses/${e.id}`, gone ? { reason: v.reason } : v),
  }, (out) => (out.told ? `Saved. ${plural(out.told, 'donor')} will get a correction.` : `Saved.${donations ? ' The donations behind it were counted again.' : ''}`));
}

export default {
  title: 'Money used', nav: 'today',
  load: ({ arg }) => api(`/api/money/${arg}`),
  heading: (d) => name(d.month),
  view(d) {
    const f = d.facts;
    return [
      h('p.crumb', link('#today', 'Back to Today')),
      d.card && question(d.card, { step: 'One approval for the whole list', done: () => { location.hash = '#today'; } }),
      d.approved && !d.card && h('p.done-note', `Approved by ${d.approved.by} on ${day(d.approved.at)}.`),
      h('div.two', card('For what', table([['Paid from donations for', (c) => [h('b', c.name), h('small', c.labels.map((l) => l.name).join(', '))]], ['Spent', (c) => whole(c.paise), 'r num']], f.causes)), card('By centre', table([['Centre', (c) => c.name], ['Spent', (c) => whole(c.paise), 'r num']], f.centres))),
      card('Every line', note('Donors read only the words in the third column.'), longTable([
        ['Date', (e) => day(e.spent_on), 'nowrap'], ['The sheet says', (e) => [e.item ?? 'Nothing', h('small', e.centre ?? 'Office')]],
        ['Donors read', (e) => (e.status === 'void' ? [badge('Taken out', 'bad'), h('small', e.note)] : [h('b', e.label), h('small', e.cause ?? 'Running costs')])],
        ['Amount', (e) => [inr(e.amount_paise), e.status === 'counted' && e.covered < e.amount_paise && h('small', e.covered ? `${pct(e.covered / e.amount_paise)} from donations` : 'not from donations')], 'r num'],
        can('money') && ['', (e) => h('div.acts', btn(e.status === 'void' ? 'Count again' : 'Change', () => change(e, d.labels)))],
      ].filter(Boolean), d.lines, async (offset) => (await api(`/api/money/${d.month}?offset=${offset}`)).lines, 'No lines for this month.')),
    ];
  },
};
