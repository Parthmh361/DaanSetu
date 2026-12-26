// Drafts, approval and sending of donor reports and requests, news from the website, and Word documents.
import { h, api, app, table, btn, act, ask, link, card, note, badge, inr, count, plural, day, when, field, filters, say, plain, download } from './ui.js';

const STATUS = { draft: ['To approve', 'warn'], approved: ['Approved', 'ok'], rejected: ['Not used', ''] };
const period = (c) => { const [y, q] = c.split('-Q'); return `${['January to March', 'April to June', 'July to September', 'October to December'][q - 1]} ${y}`; };
// 37 centres would make a long list, so the ones without a report yet are chosen from a menu.
function another({ centres, cycle }) {
  const left = centres.filter((c) => c.records && !c.report), pick = field({ name: 'centreId', label: 'Write one for a centre', type: 'select', options: left.map((c) => [c.id, `${c.name}, ${plural(c.records, 'record')}`]) });
  return left.length > 0 && h('form.filters', { onsubmit: (e) => e.preventDefault() }, pick, btn('Write a draft', () => open('/api/reports', { centreId: pick.querySelector('select').value, cycle })));
}
const quiet = (list) => list.length > 0 && h('details', h('summary', `${plural(list.length, 'centre')} without records in this period`), h('p', list.map((c) => c.name).join(', ')), note('Their donors get the report about all centres.'));
const open = async (path, body) => { location.hash = `#report/${(await api(path, body)).id}`; };

// Sentences the software found on the NGO's own website. Staff tick the ones a report may use, so nobody types an event twice.
function newsItem(w) {
  const rows = w.sentences.map((s) => ({ box: field({ type: 'checkbox', label: s.text }), centre: h('select', { 'aria-label': `Centre for: ${s.text}` }, h('option', { value: '' }, 'All of our work'), app.me.centres.map((c) => h('option', { value: c.id, selected: c.id === s.centreId }, c.name))) }));
  const names = [...new Set(w.sentences.flatMap((s) => s.names))], checked = names.length > 0 && field({ type: 'checkbox', label: `I checked: these words are not names of children: ${names.join(', ')}` }), on = (box) => box.querySelector('input').checked;
  const send = async (use) => { const { used } = await api(`/api/news/${w.id}`, { use, centres: Object.fromEntries(use.map((i) => [i, rows[i].centre.value])), checked: !!checked && on(checked) }); say(used ? `${plural(used, 'sentence')} can now be used in reports.` : 'Put aside.'); await app.refresh(); };
  return h('li', h('div.bar', h('h3', h('a', { href: w.url, target: '_blank', rel: 'noopener' }, w.title)), h('span.mute', day(w.published_on))), rows.map((r) => h('div.newsrow', r.box, r.centre)), checked,
    h('div.acts.left', btn('Use the ticked sentences', async () => { const use = rows.flatMap((r, i) => (on(r.box) ? [i] : [])); if (!use.length) return say('Tick at least one sentence first.', true); await send(use); }, 'pri'), btn('Not useful', () => send([]))));
}
const news = ({ items, read }) => card('News from the website', note('Taken word for word from the pages UPAY publishes. Tick what a report may use; the link to the page goes with it.'),
  items.length ? h('ul.feed', items.map(newsItem)) : h('p.empty', 'Nothing new to decide.'), read && note(`Last read ${when(read.at)}.${read.problems.length ? ` Not reached: ${read.problems.join('; ')}.` : ''}`));

const proposal = () => ask({
  title: 'Proposal for a company', text: 'The cost per child comes from the expense sheets of the last three finished months, not from a guess.', ok: 'Make the draft',
  fields: [{ name: 'cause', label: 'Cause', type: 'select', options: app.me.causes.filter((c) => !/needed most/i.test(c)).map((c) => [c, c]) }, { name: 'centreId', label: 'Centre', type: 'select', options: [['', 'All centres that sent a sheet'], ...app.me.centres.map((c) => [c.id, c.name])] },
    { name: 'children', label: 'For how many children?', type: 'number', min: 1, max: 10000, value: 50, required: true }, { name: 'months', label: 'For how many months?', type: 'number', min: 1, max: 36, value: 12, required: true }, { name: 'company', label: 'Company (optional)', maxLength: 80 }],
  run: (v) => download(`/api/documents/proposal?${new URLSearchParams(v)}`),
});
const documents = (d) => card('Word documents', note('Made from the same records. Each one is a draft: read it, change it, then send it.'), h('ul.todo',
  h('li', h('span', h('b', 'Donor Utilisation Report'), h('br'), `What came in, what was used and what is left, ${d.cycles.find((c) => c.id === d.cycle)?.name ?? period(d.cycle)}`), btn('Download', () => download(`/api/documents/use?cycle=${d.cycle}`), 'pri')),
  h('li', h('span', h('b', 'Proposal'), h('br'), 'With the real cost per child and how the company will be kept informed'), btn('Make one', proposal)),
  h('li', h('span', h('b', 'Statement of expenditure'), h('br'), 'For one company and its accountant. Open the company under Donors.'), link('#donors', 'Find the company', 'btn'))));

export const reports = {
  title: 'Reports',
  load: async ({ params }) => { const [d, fresh] = await Promise.all([api(`/api/reports?${new URLSearchParams(params)}`), api('/api/news')]); return { ...d, news: fresh }; },
  view: (d) => [
    h('section.card', h('div.bar', h('h2', 'Reports to donors'), filters('reports', { cycle: d.cycle }, [{ name: 'cycle', label: 'Period', type: 'select', options: d.cycles.map((c) => [c.id, c.name]) }])),
      note('Written from the expense sheets, the website and field updates. Each donor gets at most one report per period: the one from the centre or cause they gave to. Approve “All centres together” last; it goes to everyone who has not had one yet.'),
      table([
        ['Centre', (c) => h('b', c.name)],
        ['Records', (c) => (c.records === null ? '' : count(c.records)), 'r num'],
        ['Report', (c) => (c.report ? [badge(...STATUS[c.report.status]), h('small', c.report.written_by === 'AI' ? 'Draft by AI' : 'Draft from the template')] : 'Not written')],
        ['', (c) => h('div.acts', c.report ? link(`#report/${c.report.id}`, c.report.status === 'draft' ? 'Read and approve' : 'Open', `btn ${c.report.status === 'draft' ? 'pri' : ''}`) : btn('Write a draft', () => open('/api/reports', { centreId: c.id, cycle: d.cycle }), 'pri'))],
      ], d.centres.filter((c) => c.report || c.id === null)), another(d), quiet(d.centres.filter((c) => c.records === 0 && !c.report))),
    news(d.news), documents(d),
    card('Requests for support', note('Only for donors who agreed to such messages, and at most once in 30 days. Loyal donors and open complaints are left out.'), table([
      ['Who', (p) => [h('b', p.name), h('small', plural(p.donors, 'donor fits', 'donors fit'))]],
      ['Their last donation was for', (p) => p.select],
      ['', (p) => h('div.acts', p.donors > 0 && btn('Write a draft', () => open('/api/appeals', { purpose: p.id, cause: p.select.value })))],
    ], Object.entries(d.purposes).map(([id, p]) => ({ id, ...p, select: h('select', { 'aria-label': `${p.name}: cause of the last donation` }, app.me.causes.map((c) => h('option', c))) })))),
    card('Latest', table([
      ['Report', (r) => [link(`#report/${r.id}`, r.kind === 'appeal' ? `${d.purposes[r.segment]?.name ?? 'Request'}: ${r.cause}` : r.centre ?? 'All centres together'), h('small', r.kind === 'appeal' ? 'Request for support' : period(r.cycle))]],
      ['Status', (r) => badge(...STATUS[r.status])], ['Decided by', (r) => r.decided_by ?? ''], ['Messages', (r) => (r.messages ? `${count(r.messages)}${r.waiting ? `, ${count(r.waiting)} waiting` : ''}` : ''), 'num'], ['Written', (r) => when(r.created_at), 'nowrap'],
    ], d.recent, 'No reports yet.')),
  ],
};

const SENT = { queued: 'waiting', paused: 'paused', sending: 'going out', sent: 'sent', delivered: 'delivered', read: 'read', failed: 'could not be sent', skipped: 'left out', simulated: 'practice only', held: 'left out, to compare' };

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
    h('div.split.even',
      h('section.card', h('h2', appeal ? 'Text of the request' : 'Text for donors'), note(r.written_by === 'AI' ? 'Written by AI from the records on the right. Read every sentence.' : 'Written from the records with a fixed template.'), rows,
        h('div.acts.left', btn('Save changes', async () => { await save(); say('Saved.'); await app.refresh(); }), !appeal && btn('Add a sentence', async () => {
          const v = await ask({ title: 'Add a sentence', ok: 'Add', fields: [{ name: 'source', label: 'Which record is it based on?', type: 'select', options: r.facts.records.map((x) => [x.id, `${day(x.date)}, ${x.type}, ${x.centre ?? 'all centres'}`]) }, { name: 'text', label: 'Sentence', type: 'textarea', required: true, maxLength: 600 }], run: (x) => x });
          if (v) { add({ text: v.text, sources: [Number(v.source)] }); dirty = true; }
        }))),
      appeal ? h('section.card', h('h2', 'Rules for requests'), h('ul.plain', h('li', 'No amounts, no pressure and no promises about what a donation does.'), h('li', 'Nobody is asked again for 30 days.'), h('li', 'Each message ends with how to stop.')))
        : h('section.card', h('h2', 'Where it comes from'), note('Point at a sentence to see its records.'), h('ul.facts-list', r.facts.records.map((x) => h('li', { 'data-id': x.id }, h('b', `${day(x.date)}, ${x.centre ?? 'all centres'}`), h('p', `${x.type === 'news' ? 'News' : x.type}${x.child_count ? `, ${plural(x.child_count, 'child', 'children')}` : ''}${x.summary ? `. ${x.summary}` : ''}`),
            x.source_url ? h('p', h('a', { href: x.source_url, target: '_blank', rel: 'noopener' }, 'Read it on the website')) : x.raw_text && h('p.mute', x.id < 0 ? x.raw_text : `Sent: “${x.raw_text}”`)))),
          r.photos.length > 0 && h('div.photos', r.photos.map((src) => h('img', { src, alt: 'Approved photo' }))))),
    r.sample && sample(r),
    h('section.card.decide', h('h2', 'Decide'), h('p', r.donors ? `This goes to ${plural(r.donors, 'donor')} who agreed to ${appeal ? 'requests' : 'news and have no report for this period yet'}. Cost: about ${inr(r.cost)}.` : 'No donor would get this now: nobody who fits has agreed to such messages, or they already have one.'),
      problems > 0 && h('p.warnbox', `${plural(problems, 'problem')} must be fixed before this can be approved.`), checked,
      h('div.acts.left', btn('Approve and send', async () => {
        if (dirty) { await save(); say('Your changes were saved. Please read the text once more, then approve.'); return app.refresh(); }
        const { queued } = await api(`/api/reports/${r.id}/decide`, { approve: true, namesChecked: !!checked && checked.querySelector('input').checked });
        say(`Approved. ${plural(queued, 'message')} going out one by one.`);
        await app.refresh();
      }, 'pri'), btn('Send back', () => act({ title: 'What is wrong with this draft?', ok: 'Send back', fields: [{ name: 'note', label: 'Reason', type: 'textarea', required: true, maxLength: 300 }], run: (v) => api(`/api/reports/${r.id}/decide`, { approve: false, note: v.note }) }, 'Sent back. You can write a new draft from the Reports page.')))),
  ];
}
const sample = (r) => card('What one donor receives', note('Name, amount, date and cause are filled in from our own records, never by AI.'), h('div.bubble', plain(r.sample.body).split('\n').map((line) => h('p', line || '\u00a0'))),
  r.kind === 'story' && h('div.acts.left', h('a.btn', { href: `/api/reports/${r.id}/pdf?donor=${r.sample.donor}`, target: '_blank', rel: 'noopener' }, 'Open the PDF')));

export const report = {
  title: 'Report', nav: 'reports',
  load: ({ arg }) => api(`/api/reports/${arg}`),
  heading: (r) => r.title,
  view(r) {
    if (r.status === 'draft') return [h('p.crumb', link('#reports', 'All reports')), ...draft(r)];
    const waiting = r.messages.queued ?? 0, paused = r.messages.paused ?? 0, story = r.kind === 'story';
    return [
      h('p.crumb', link('#reports', 'All reports')),
      h('section.card', h('div.bar', h('h2', r.status === 'approved' ? 'Sending' : 'Not used'), badge(...STATUS[r.status])), h('p', `${r.decided_by ? `Decided by ${r.decided_by} on ${day(r.decided_at)}. ` : ''}${r.note ?? ''}`),
        Object.keys(r.messages).length > 0 && h('ul.plain', Object.entries(r.messages).map(([k, n]) => h('li', `${count(n)} ${SENT[k]}`))),
        h('div.acts.left', waiting > 0 && btn('Pause sending', async () => { await api(`/api/reports/${r.id}/pause`, { on: true }); await app.refresh(); }), paused > 0 && btn('Continue sending', async () => { await api(`/api/reports/${r.id}/pause`, { on: false }); await app.refresh(); }, 'pri'),
          story && r.status === 'approved' && btn('Something in it is wrong', () => act({
            title: 'Withdraw this report', text: 'Messages still waiting are cancelled. Everyone who already has the report gets your correction. Then you can write a new draft for the others.', ok: 'Withdraw and correct', fields: [{ name: 'text', label: 'The correction, as donors will read it', type: 'textarea', required: true, maxLength: 600 }],
            run: (v) => api(`/api/reports/${r.id}/correct`, v),
          }, (out) => `Withdrawn. ${plural(out.told, 'donor')} will get the correction.`)))),
      card('Text', h('ul.plain', r.sentences.map((s) => h('li', s.text)))),
      r.sample && sample(r),
    ];
  },
};
