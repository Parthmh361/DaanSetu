// One quarter: what donors will read, sentence by sentence, with the place each one comes from. One approval sends all of it.
import { h, api, app, btn, tile, link, card, note, badge, count, plural, download, say } from './ui.js';
import { question } from './question.js';

const STATE = { draft: ['Not sent yet', 'warn'], approved: ['Sent', 'ok'], rejected: ['Not sent', ''] };
const from = (list) => h('small', 'From: ', list.flatMap((f, i) => [i > 0 && '; ', f.url ? h('a', { href: f.url, target: '_blank', rel: 'noopener' }, f.text) : f.text]));
const forWhom = (p) => (p.status === 'draft' ? (p.donors ? `For ${plural(p.donors, 'donor')} who ${p.centre ? 'gave for this centre' : 'did not choose one of the centres below'}` : 'No donor who fits has agreed to news.') : `${p.status === 'approved' ? 'Sent to' : 'Stopped. It had reached'} ${plural(p.donors, 'donor')}${p.by ? `, decided by ${p.by}` : ''}`);
function part(p) {
  const leave = (i) => btn('Leave out', async () => { await api(`/api/reports/${p.id}/edit`, { sentences: p.sentences.filter((_, k) => k !== i) }); say('Left out.'); await app.refresh(); }, 'plainbtn');
  return h('section.card', h('div.bar', h('h2', p.centre ?? 'All centres'), badge(...STATE[p.status])), note(`${forWhom(p)}${p.ai ? ' Written by AI; every number was checked against the facts.' : ''}`),
    h('ul.rows', p.sentences.map((s, i) => h('li.bar', h('span', s.text, s.problems.map((x) => h('small.err', x)), s.from.length > 0 && from(s.from)), p.status === 'draft' && p.sentences.length > 1 && leave(i)))),
    h('p', link(`#report/${p.id}`, p.status === 'draft' ? 'Change the words' : 'Open')));
}

export default {
  title: 'Quarterly report', nav: 'reports',
  load: ({ arg }) => api(`/api/quarter/${arg}`),
  heading: (d) => d.name,
  view(d) {
    const parts = [...d.parts].sort((a, b) => (a.centre !== null) - (b.centre !== null) || b.donors - a.donors), write = btn(d.over ? 'Write it now' : 'Write it with the facts so far', async () => { await api(`/api/quarter/${d.cycle}`, {}); await app.refresh(); }, 'pri');
    return [
      h('p.crumb', link('#reports', 'All reports')),
      d.alone && note('This goes out by itself. You see when, and can stop it, on the Today page. You can still change the words; then your team gets a new preview.'),
      d.card && question({ ...d.card, options: d.card.options.filter((o) => o.id !== 'read') }, { step: 'One approval for everything on this page', done: async (out) => { if (out.say) say(out.say); await app.refresh(); } }),
      d.read.length > 0 && card('Put together from', h('ul.plain.across', d.read.map((x) => h('li', x)))),
      ...(parts.length ? [h('div.tiles', tile('reports', 'Word file', 'The full report with all tables', () => download(`/api/documents/use?cycle=${d.cycle}`)), tile('slides', 'Slides', 'For partners and the board', () => download(`/api/documents/slides?cycle=${d.cycle}`))), ...parts.slice(0, 7).map(part)]
        : [h('section.card', h('h2', d.over ? 'No report yet' : 'This quarter is not over'), h('p', d.over ? 'There are no facts for this quarter. Add the expense sheets, or the WhatsApp chat of a centre, on the Today page.' : 'The app collects the facts every day and writes the report by itself when the quarter ends.'), d.read.length > 0 && write)]),
      parts.length > 7 && h('p.more', btn(`Show ${count(parts.length - 7)} more centres`, (e) => { e.target.closest('p').replaceWith(...parts.slice(7).map(part)); })),
    ];
  },
};
