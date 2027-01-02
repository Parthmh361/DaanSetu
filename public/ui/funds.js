// New funds: calls for proposals and companies we could ask, as cards. A card opens the reason, what was said, and the next step.
import { h, api, app, badge, icon, glyph, panel, filter, day, say } from './ui.js';
import { question } from './question.js';

const STEP = { new: ['Not asked yet', ''], contacted: ['Asked', 'warn'], won: ['Will give', 'ok'], no: ['Not for us', ''], open: ['Open', 'ok'], applying: ['We apply', 'warn'], waiting: ['Next year', ''] };
const isCall = (l) => l.id[0] === 'g', kindOf = (l) => (isCall(l) ? 'calls' : 'companies');
// Why, what was said, and the same question as on the Today page.
function open(l) {
  const box = panel(l.name, h('p', badge(...STEP[l.status])),
    l.card ? question({ ...l.card, more: l.card.id.startsWith('lead:') ? l.why : l.card.more }, { step: l.next_on ? `Next look on ${day(l.next_on)}` : 'Not asked yet', done: async (out) => { box.close(); if (out.say) say(out.say); await app.refresh(); } }) : h('p.wrap', l.why),
    l.notes.length > 0 && h('div.part', h('h3', 'What was said'), h('ul.plain', l.notes.map((n) => h('li', `${day(n.at)}, ${n.by}: ${n.text}`)))));
}
const lead = (l) => h('button.lead', { type: 'button', onclick: () => open(l) }, h('span.bar', glyph(isCall(l) ? 'funds' : 'building'), badge(...STEP[l.status])), h('b', l.name), h('small', l.why.split('\n')[0]), h('span.foot', icon(l.next_on ? 'clock' : 'next'), l.next_on ? `Next look ${day(l.next_on)}` : isCall(l) ? 'Read the conditions' : 'Ready to ask'));

export default {
  title: 'New funds',
  load: () => api('/api/leads'),
  view(all, { params }) {
    const search = h('input', { type: 'search', value: params.q ?? '', placeholder: 'Company, giver or word', 'aria-label': 'Search new funds' }), out = h('div.leads', { 'aria-live': 'polite' }), n = (k) => all.filter((l) => kindOf(l) === k).length;
    let kind = '';
    const show = () => {
      const q = search.value.trim().toLowerCase(), rows = all.filter((l) => (!kind || kindOf(l) === kind) && `${l.name} ${l.why}`.toLowerCase().includes(q));
      out.replaceChildren(...(rows.length ? rows.map(lead) : [h('p.empty', search.value ? 'Nothing found for this word.' : 'Nothing found yet.')]));
    };
    search.oninput = () => { history.replaceState(null, '', `#funds${search.value.trim() ? `?${new URLSearchParams({ q: search.value.trim() })}` : ''}`); show(); };
    show();
    return [h('div.find', filter('Kind', [['', 'All', all.length], ['calls', 'Calls for proposals', n('calls')], ['companies', 'Companies to ask', n('companies')]], '', (k) => { kind = k; show(); }), search), out, h('p.mute', 'The app finds these. It never writes to a company by itself.')];
  },
};
