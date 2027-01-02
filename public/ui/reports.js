// Everything the team hands out: reports to donors, papers for companies, and lists for the accounts.
import { h, api, app, can, btn, answer, act, ask, link, card, note, badge, count, plural, day, when, field, say, download } from './ui.js';
import { bubble, about } from './question.js';

const STATUS = { draft: ['To approve', 'warn'], approved: ['Sent', 'ok'], rejected: ['Not used', ''] };
const monthName = (m, more) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', ...more });
const lastMonths = (n) => Array.from({ length: n }, (_, i) => { const d = new Date(`${app.me.today.slice(0, 7)}-15T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - i); return d.toISOString().slice(0, 7); }).map((m) => [m, monthName(m)]);
const get = (path, params) => download(`${path}?${new URLSearchParams(params)}`);

// ---------- One button for each paper ----------
const proposal = () => ask({
  title: 'Proposal for a company', text: 'The cost per child comes from the expense sheets of the last three finished months.', ok: 'Make the proposal',
  fields: [{ name: 'company', label: 'Company', maxLength: 80 }, { name: 'cause', label: 'For what', type: 'select', options: app.me.causes.filter((c) => !/needed most/i.test(c)).map((c) => [c, c]) }, { name: 'centreId', label: 'Where', type: 'select', options: [['', 'All centres'], ...app.me.centres.map((c) => [c.id, c.name])] },
    { name: 'children', label: 'For how many children?', type: 'number', min: 1, max: 10000, value: 50, required: true }, { name: 'months', label: 'For how many months?', type: 'number', min: 1, max: 36, value: 12, required: true }],
  run: (v) => get('/api/documents/proposal', v),
});
async function company() {
  const rows = await api('/api/donors?find=companies');
  if (!rows.length) return say('No company is saved yet. Open a person under People and change “This is” to “A company”.', true);
  await ask({ title: 'Report for a company', ok: 'Make the report', fields: [{ name: 'donor', label: 'Which company?', type: 'select', options: rows.map((d) => [d.id, d.name ?? about(d)]) }], run: (v) => get('/api/documents/statement', v) });
}
const cash = () => ask({ title: 'Cash book', text: 'The daily log, the deposits and the cash still with volunteers.', ok: 'Make the cash book', fields: [{ name: 'month', label: 'Month', type: 'select', options: lastMonths(12) }], run: (v) => get('/api/documents/cash', v) });
const list = () => ask({ title: 'List of all donations', ok: 'Make the list', fields: [{ name: 'from', label: 'From', type: 'date', required: true, value: `${app.me.today.slice(0, 7)}-01` }, { name: 'to', label: 'To', type: 'date', required: true, value: app.me.today }], run: (v) => get('/api/export/donations.csv', v) });
function tax() {
  const [y, m] = app.me.today.split('-').map(Number), now = m >= 4 ? y : y - 1;
  return ask({ title: 'List for the tax form', text: 'One line for each donor, with PAN and address. The last column says what is missing.', ok: 'Make the list', fields: [{ name: 'from', label: 'Financial year', type: 'select', value: m < 7 && m >= 4 ? now - 1 : now, options: [0, 1, 2, 3].map((n) => [now - n, `April ${now - n} to March ${now - n + 1}`]) }], run: (v) => get('/api/export/year.csv', v) });
}
const PAPERS = [
  ['approve', 'Report for a company', 'What they gave, what it paid for and what happened there. Word', company], ['approve', 'Proposal', 'With the real cost per child from your own expense sheets. Word', proposal],
  ['money', 'Cash book', 'Daily log and deposit record of one month. Word', cash], ['pan', 'Tax list', 'Names, PAN, address and amounts of one year. Excel', tax], ['money', 'All donations', 'Every donation between two days. Excel', list],
];

const quarter = (q) => h('li.bar', h('span', link(`#quarter/${q.cycle}`, q.name), h('small', q.open ? (q.alone ? 'Written. It goes out by itself, a day after the preview.' : 'Written. It waits for your yes.') : q.sent ? `Went to ${plural(q.sent, 'donor')}` : q.over ? 'No report' : 'The app is collecting the facts. It writes the report when the quarter ends.')), q.open ? badge('Ready', 'warn') : q.sent ? badge('Sent', 'ok') : null);
export const reports = {
  title: 'Reports',
  load: async () => (can('approve') ? api('/api/reports') : {}),
  view: (d) => [
    d.quarters && card('Quarterly report to donors', h('ul.rows', d.quarters.map(quarter))),
    h('div.tiles', PAPERS.filter(([what]) => can(what)).map(([, title, more, make]) => answer(title, more, make, 'tile'))),
    d.requests?.length > 0 && card('Requests sent to donors', h('ul.rows', d.requests.map((r) => h('li.bar', h('span', link(`#report/${r.id}`, r.name), h('small', [r.messages && `${count(r.messages)} donors${r.waiting ? `, ${count(r.waiting)} still waiting` : ''}`, r.decided_by && `decided by ${r.decided_by}`, when(r.created_at)].filter(Boolean).join(', '))), badge(...STATUS[r.status]))))),
  ],
};

const SENT = { queued: 'waiting', paused: 'paused', sending: 'going out', sent: 'sent', delivered: 'delivered', read: 'read', failed: 'could not be sent', skipped: 'left out', simulated: 'written in practice mode, not really sent' };

function draft(r) {
  const records = new Map(r.facts.records.map((x) => [x.id, x])), appeal = r.kind === 'appeal', rows = h('div.sentences');
  const mark = (ids) => {
    const list = document.querySelector('.facts-list'), rows = [...list?.children ?? []];
    for (const li of rows) li.classList.toggle('on', ids.includes(Number(li.dataset.id)));
    const first = rows.find((li) => li.className === 'on');
    if (first) list.scrollTop = first.offsetTop - list.offsetTop - 60; // only this list moves, never the page under the reader
  };
  const add = (s, problems = []) => {
    const box = h('div.sentence', { onpointerenter: () => mark(s.sources) },
      h('textarea', { rows: Math.min(6, Math.ceil(s.text.length / 60) + 1), value: s.text, 'aria-label': 'Sentence', maxLength: 600, onfocus: () => mark(s.sources), oninput: () => { dirty = true; } }),
      problems.map((p) => h('p.err', p)), !appeal && h('div.bar', h('span.mute', 'From: ', s.sources.map((id) => records.get(id)).filter(Boolean).map((x) => `${day(x.date)}, ${x.type}`).join('; ') || 'no record'), btn('Remove', () => { box.remove(); dirty = true; }, 'plainbtn')));
    box.sources = s.sources;
    rows.append(box);
  };
  let dirty = false;
  r.sentences.forEach((s, i) => add(s, r.problems[i]));
  const save = async () => { await api(`/api/reports/${r.id}/edit`, { sentences: [...rows.children].map((b) => ({ text: b.querySelector('textarea').value, sources: b.sources })) }); dirty = false; };
  const problems = r.problems.flat().length, checked = r.names.length > 0 && field({ name: 'names', type: 'checkbox', label: `I checked: these words are not names of children: ${r.names.join(', ')}` });
  return [
    h('div.split.even.draft',
      h('div.view', h('section.card', h('h2', appeal ? 'Text of the request' : 'Text for donors'), note(r.written_by === 'AI' ? 'Written by AI from the records under “Where it comes from”. Read every sentence.' : 'Written from the records with a fixed template.'), rows,
        h('div.acts.left', btn('Save changes', async () => { await save(); say('Saved.'); await app.refresh(); }), !appeal && btn('Add a sentence', async () => {
          const v = await ask({ title: 'Add a sentence', ok: 'Add', fields: [{ name: 'source', label: 'Which record is it based on?', type: 'select', options: r.facts.records.map((x) => [x.id, `${day(x.date)}, ${x.type}, ${x.centre ?? 'all centres'}`]) }, { name: 'text', label: 'Sentence', type: 'textarea', required: true, maxLength: 600 }], run: (x) => x });
          if (v) { add({ text: v.text, sources: [Number(v.source)] }); dirty = true; }
        }))),
      h('section.card.decide', h('h2', 'Decide'), h('p', r.donors ? `This goes to ${plural(r.donors, 'donor')} who agreed to ${appeal ? 'requests' : 'news and have no report for this period yet'}.` : 'No donor would get this now: nobody who fits has agreed to such messages, or they already have one.'),
      problems > 0 && h('p.warnbox', `${plural(problems, 'problem')} must be fixed before this can be approved.`), checked,
      h('div.acts.left', btn('Approve and send', async () => {
        if (dirty) { await save(); say('Your changes were saved. Please read the text once more, then approve.'); return app.refresh(); }
        const { queued } = await api(`/api/reports/${r.id}/decide`, { approve: true, namesChecked: !!checked && checked.querySelector('input').checked });
        say(`Approved. ${plural(queued, 'message')} going out one by one.`);
        await app.refresh();
      }, 'pri'), btn('Send back', () => act({ title: 'What is wrong with this draft?', ok: 'Send back', fields: [{ name: 'note', label: 'Reason', type: 'textarea', required: true, maxLength: 300 }], run: (v) => api(`/api/reports/${r.id}/decide`, { approve: false, note: v.note }) }, 'Sent back. You can write a new draft from the Reports page.'))))),
      h('div.view', appeal ? h('section.card', h('h2', 'Rules for requests'), h('ul.plain', h('li', 'No amounts, no pressure and no promises about what a donation does.'), h('li', 'Nobody is asked again for 30 days.'), h('li', 'Each message ends with how to stop.')))
        : h('section.card', h('h2', 'Where it comes from'), note('Point at a sentence to see its records.'), h('ul.facts-list', r.facts.records.map((x) => h('li', { 'data-id': x.id }, h('b', `${day(x.date)}, ${x.centre ?? 'all centres'}`), h('p', `${x.type === 'news' ? 'News' : x.type}${x.child_count ? `, ${plural(x.child_count, 'child', 'children')}` : ''}${x.summary ? `. ${x.summary}` : ''}`),
            x.source_url ? h('p', h('a', { href: x.source_url, target: '_blank', rel: 'noopener' }, 'Read it on the website')) : x.raw_text && h('p.mute', x.id < 0 ? x.raw_text : `Sent: “${x.raw_text}”`)))),
          r.photos.length > 0 && h('div.photos', r.photos.map((src) => h('img', { src, alt: 'Approved photo' })))),
        r.sample && sample(r))),
  ];
}
const sample = (r) => card('What one donor receives', note('Name, amount, date and cause are filled in from our own records, never by AI.'), bubble(r.sample.body),
  r.kind === 'story' && h('div.acts.left', h('a.btn', { href: `/api/reports/${r.id}/pdf?donor=${r.sample.donor}`, target: '_blank', rel: 'noopener' }, 'Open the PDF')));

export const report = {
  title: 'Report', nav: 'reports',
  load: ({ arg }) => api(`/api/reports/${arg}`),
  heading: (r) => r.title,
  view(r) {
    const back = h('p.crumb', r.cycle ? link(`#quarter/${r.cycle}`, 'The whole quarter') : link('#reports', 'All reports'));
    if (r.status === 'draft') return [back, ...draft(r)];
    const waiting = r.messages.queued ?? 0, paused = r.messages.paused ?? 0, story = r.kind === 'story';
    return [
      back,
      h('section.card', h('div.bar', h('h2', r.status === 'approved' ? 'Sending' : 'Not used'), badge(...STATUS[r.status])), h('p', `${r.decided_by ? `Decided by ${r.decided_by} on ${day(r.decided_at)}. ` : ''}${r.note ?? ''}`),
        Object.keys(r.messages).length > 0 && h('ul.plain', Object.entries(r.messages).map(([k, n]) => h('li', `${count(n)} ${SENT[k]}`))),
        h('div.acts.left', waiting > 0 && btn('Pause sending', async () => { await api(`/api/reports/${r.id}/pause`, { on: true }); await app.refresh(); }), paused > 0 && btn('Continue sending', async () => { await api(`/api/reports/${r.id}/pause`, { on: false }); await app.refresh(); }, 'pri'),
          story && r.status === 'approved' && btn('Something in it is wrong', () => act({
            title: 'Withdraw this report', text: 'Messages still waiting are cancelled. Everyone who already has the report gets your correction. Then you can write a new draft for the others.', ok: 'Withdraw and correct', fields: [{ name: 'text', label: 'The correction, as donors will read it', type: 'textarea', required: true, maxLength: 600 }],
            run: (v) => api(`/api/reports/${r.id}/correct`, v),
          }, (out) => `Withdrawn. ${plural(out.told, 'donor')} will get the correction.`)))),
      card('Text', h('ul.plain', r.sentences.map((s) => h('li', s.text.replaceAll('{cause}', '[what they gave for]'))))),
      r.sample && sample(r),
    ];
  },
};
