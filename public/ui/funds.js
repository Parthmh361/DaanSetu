// New funds: calls for proposals and companies we could ask, with the reason, the last day and the next step.
import { h, api, app, badge, card, note, day, say } from './ui.js';
import { question } from './question.js';

// A company we could ask: why, what was said, and the same question as on the Today page.
const STEP = { new: ['Not asked yet', ''], contacted: ['Asked', 'warn'], won: ['Will give', 'ok'], no: ['Not for us', ''], open: ['Open', 'warn'], applying: ['We apply', 'warn'], waiting: ['Next year', ''] };
const lead = (l) => h('li', h('details', h('summary', badge(...STEP[l.status]), h('span', h('b', l.name), h('small', l.why.split('\n')[0]))),
  l.card ? question({ ...l.card, more: l.card.id.startsWith('lead:') ? l.why : l.card.more }, { step: l.next_on ? `Next look on ${day(l.next_on)}` : 'Not asked yet', done: async (out) => { if (out.say) say(out.say); await app.refresh(); } }) : h('p.wrap', l.why),
  l.notes.length > 0 && h('ul.plain', l.notes.map((n) => h('li', `${day(n.at)}, ${n.by}: ${n.text}`)))));

export default {
  title: 'New funds',
  load: () => api('/api/leads'),
  view(all, { params }) {
    const search = h('input', { type: 'search', value: params.q ?? '', placeholder: 'Company, giver or word', 'aria-label': 'Search new funds' }), out = h('div.split.even', { 'aria-live': 'polite' });
    const list = (title, about, rows) => card(title, note(about), rows.length ? h('ul.rows', rows.map(lead)) : h('p.empty', search.value ? 'Nothing found for this word.' : 'Nothing found yet.'));
    const show = () => {
      const q = search.value.trim().toLowerCase(), rows = all.filter((l) => `${l.name} ${l.why}`.toLowerCase().includes(q)), calls = rows.filter((l) => l.id[0] === 'g');
      out.replaceChildren(list('Calls for proposals', 'The nearest last day comes first. Read the conditions on their page before you apply.', calls), list('Companies to ask', 'Found from the work addresses of your donors, past partners, CSR news and the government’s CSR list. The app never writes to a company.', rows.filter((l) => !calls.includes(l))));
    };
    search.oninput = () => { history.replaceState(null, '', `#funds${search.value.trim() ? `?${new URLSearchParams({ q: search.value.trim() })}` : ''}`); show(); };
    show();
    return [search, out];
  },
};
