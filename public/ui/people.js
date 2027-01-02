// One search for donors, members and companies, and one page for each of them.
import { h, api, app, can, btn, act, link, card, note, badge, field, ask, inr, count, plural, day, when, phone, pager, plain, say, download } from './ui.js';
import { about, question } from './question.js';

const row = (d) => h('li', h('a', { href: `#person/${d.id}` }, h('span', h('b', d.name ?? 'No name'), h('small', [d.city, phone(d.phone) || d.email || 'no phone or email'].filter(Boolean).join(', '))),
  d.total ? h('span.num', inr(d.total), h('small', `last on ${day(d.last_donation)}`)) : h('small', 'no donation yet')));
// A company we could ask: why, what was said, and the same question as on the Today page.
const STEP = { new: ['Not asked yet', ''], contacted: ['Asked', 'warn'], won: ['Will give', 'ok'], no: ['Not for us', ''], open: ['Open', 'warn'], applying: ['We apply', 'warn'], waiting: ['Next year', ''] };
const lead = (l) => h('li', h('details', h('summary', badge(...STEP[l.status]), h('span', h('b', l.name), h('small', l.why.split('\n')[0]))),
  l.card ? question({ ...l.card, more: l.card.id.startsWith('lead:') ? l.why : l.card.more }, { step: l.next_on ? `Next look on ${day(l.next_on)}` : 'Not asked yet', done: async (out) => { if (out.say) say(out.say); await app.refresh(); } }) : h('p.wrap', l.why),
  l.notes.length > 0 && h('ul.plain', l.notes.map((n) => h('li', `${day(n.at)}, ${n.by}: ${n.text}`)))));
const fetchList = async (p) => { if (p.find !== 'leads') return api(`/api/donors?${new URLSearchParams(p)}`); const q = (p.q ?? '').toLowerCase(); return (await api('/api/leads')).filter((l) => l.name.toLowerCase().includes(q)); };
const addPerson = (typed = '') => {
  const number = typed.replace(/\D/g, '').length > 7;
  return act({ title: 'Add a person or company', fields: [{ name: 'name', label: 'Name', value: number ? '' : typed, maxLength: 100 }, { name: 'phone', label: 'WhatsApp number', type: 'tel', value: number ? typed : '' }, { name: 'email', label: 'Email', type: 'email' }, { name: 'city', label: 'City' }],
    run: async (v) => { location.hash = `#person/${(await api('/api/donors', v)).id}`; } });
};

export const people = {
  title: 'People',
  load: async ({ params }) => ({ rows: await fetchList(params) }),
  view({ rows }, { params }) {
    const search = h('input', { type: 'search', value: params.q ?? '', placeholder: 'Name, phone, email or receipt number', 'aria-label': 'Search people' }), pick = h('select', { 'aria-label': 'Which people' }, h('option', { value: '' }, 'Everybody'), app.me.lists.map(([key, name]) => h('option', { value: key, selected: key === params.find }, name))), out = h('div.part', { 'aria-live': 'polite' });
    const now = () => Object.fromEntries(Object.entries({ q: search.value.trim(), find: pick.value }).filter(([, v]) => v));
    const show = (list, p) => {
      if (p.find === 'leads') return out.replaceChildren(note('The app finds these by itself: from the work addresses of your donors, past partners, CSR news, the government’s CSR list and calls for proposals. It never writes to a company.'), list.length ? h('ul.rows', list.map(lead)) : h('p.empty', 'Nothing found yet.'));
      const box = h('ul.rows.people', list.map(row));
      out.replaceChildren(...(list.length ? [box, pager(list, 50, (offset) => api(`/api/donors?${new URLSearchParams({ ...p, offset })}`), (more) => box.append(...more.map(row)))].filter(Boolean) : [h('p.empty', p.q ? `Nobody found for “${p.q}”.` : 'Nobody on this list.')]), h('p', btn(p.q && !list.length ? `Add “${p.q}”` : 'Add a person', () => addPerson(list.length ? '' : p.q))));
    };
    const look = async () => { const p = now(), list = await fetchList(p); if (JSON.stringify(p) !== JSON.stringify(now())) return; history.replaceState(null, '', `#people${Object.keys(p).length ? `?${new URLSearchParams(p)}` : ''}`); show(list, p); };
    let soon;
    search.oninput = () => { clearTimeout(soon); soon = setTimeout(() => look().catch((e) => say(e.message, true)), 250); };
    pick.onchange = () => look().catch((e) => say(e.message, true));
    show(rows, params);
    return h('section.card', h('div.find', search, pick), out);
  },
};

// ---------- One person ----------
const SENT = { queued: 'waiting to go out', paused: 'paused', sending: 'going out', sent: 'sent', delivered: 'delivered', read: 'read', failed: 'not sent', skipped: 'not sent', simulated: 'practice only' };
const STATE = { pending: ['Waiting for the bank', 'warn'], refunded: ['Paid back', 'bad'], void: ['Cancelled', ''] }, WAY = { upi: 'UPI', card: 'card', netbanking: 'net banking', wallet: 'wallet', bank: 'bank transfer', cash: 'cash', cheque: 'cheque', other: 'other' };

const write = (d) => act({ title: `Write to ${d.name ?? 'this donor'}`, ok: 'Send', fields: [{ name: 'text', label: 'Message', type: 'textarea', required: true, maxLength: 1000 }], run: (v) => api(`/api/donors/${d.id}/message`, v) }, 'Sent.');
const noted = (d) => act({ title: 'What did they say?', fields: [{ name: 'text', label: 'Note', type: 'textarea', required: true, maxLength: 1000 }], run: (v) => api(`/api/donors/${d.id}/note`, v) }, 'Noted.');
const edit = (d) => act({
  title: 'Contact details', fields: [{ name: 'name', label: 'Name', value: d.name, maxLength: 100 }, { name: 'phone', label: 'WhatsApp number', value: d.phone, type: 'tel' }, { name: 'email', label: 'Email', value: d.email, type: 'email' }, { name: 'city', label: 'City', value: d.city }, { name: 'address', label: 'Address, for the tax certificate', type: 'textarea', rows: 2, value: d.address, maxLength: 300 },
    { name: 'type', label: 'This is', type: 'select', value: d.type, options: [['individual', 'A person'], ['corporate', 'A company']] }, { name: 'member', label: 'Member of the organisation', type: 'select', value: d.member, options: [['', 'No'], ['general', 'General member'], ['life', 'Life member']] }, { name: 'birthday', label: 'Birthday, only if they told us', type: 'date', value: d.birthday, max: app.me.today }, { name: 'anonymous', type: 'checkbox', label: 'Wants to stay anonymous', value: d.anonymous }],
  run: (v) => api(`/api/donors/${d.id}`, v),
}, 'Saved.');
const agreement = (d) => act({
  title: 'What did they agree to?', fields: [{ name: 'updates', type: 'checkbox', label: 'News and reports from the centres', value: d.updates }, { name: 'appeals', type: 'checkbox', label: 'Requests for support, at most once in 30 days', value: d.appeals }, { name: 'proof', label: 'How and when did they say so?', placeholder: 'Phone call, 24 Dec', required: true, maxLength: 200 }],
  run: (v) => api(`/api/donors/${d.id}/consent`, v),
}, 'Saved.');
const stop = (d) => act({ title: 'Stop all news and requests?', text: 'Receipts still go out when they donate.', ok: 'Stop now', run: () => api(`/api/donors/${d.id}/stop`, {}) }, 'Stopped.');
async function pan(d) {
  const { pan: value } = d.has_pan ? await api(`/api/donors/${d.id}/pan`) : {};
  await act({ title: 'PAN', text: 'Each look is recorded.', fields: [{ name: 'pan', label: 'PAN', value, maxLength: 10, autocapitalize: 'characters', autocomplete: 'off', pattern: '[A-Za-z]{5}[0-9]{4}[A-Za-z]' }], run: (v) => api(`/api/donors/${d.id}/pan`, v) }, 'Saved.');
}
const promised = (d) => act({ title: 'What did they promise?', text: 'On that day the app sends them the payment link.', fields: [{ name: 'amount', label: 'Rupees', inputmode: 'decimal', required: true }, { name: 'on', label: 'When?', type: 'date', min: app.me.today, required: true }], run: (v) => api(`/api/donors/${d.id}/promise`, v) }, 'Noted.');
const monthly = (d) => act({ title: 'Wants to give every month', text: 'The app reminds them on the same day of each month, with a payment link.', fields: [{ name: 'amount', label: 'Rupees a month', inputmode: 'decimal', required: true }], run: (v) => api(`/api/donors/${d.id}/monthly`, { ...v, status: 'active' }) }, 'Saved.');
const noMonthly = (d, s) => act({ title: 'Do they no longer give every month?', ok: 'Yes, it has ended', run: () => api(`/api/donors/${d.id}/monthly`, { subscription: s.id, status: 'cancelled' }) }, 'Noted.');
const sponsor = (d) => act({ title: 'Sponsors a child', fields: [{ name: 'code', label: 'Child code', required: true, placeholder: 'NGP-014' }], run: (v) => api(`/api/donors/${d.id}/sponsor`, v) }, 'Saved.');
const correct = (g) => act({
  title: `Correct this donation of ${inr(g.amount_paise)}`, ok: 'Save the correction',
  fields: [{ name: 'amount', label: 'Amount in rupees', value: g.amount_paise / 100, inputmode: 'decimal' }, { name: 'cancel', type: 'checkbox', label: 'This money never came: cancel it' }, { name: 'reason', label: 'Why?', required: true, maxLength: 200 }], run: (v) => api(`/api/donations/${g.id}/correct`, v),
}, 'Corrected. The old entry is kept.');
const receive = (g) => act({ title: `Was ${inr(g.amount_paise)} counted in the office?`, ok: 'Yes, send the receipt', fields: [{ name: 'reason', label: 'Who counted it, and when?', placeholder: 'Arun, 24 Dec', required: true, maxLength: 200 }], run: (v) => api(`/api/donations/${g.id}/receive`, v) }, 'Saved.');
const erase = (d) => act({ title: `Delete everything about ${d.name ?? 'this person'}?`, text: 'Name, phone, email, PAN, messages and notes are deleted and cannot be brought back. The donations stay in the books without a name.', ok: 'Delete for good', fields: [{ name: 'reason', label: 'How did they ask for this?', placeholder: 'Email, 24 Dec', required: true, maxLength: 200 }], run: (v) => api(`/api/donors/${d.id}/erase`, v) }, 'Deleted.');
async function joinWith(d) { // two records of one person
  const found = h('div.answers'), box = h('div.part', h('p', `Choose the other record. Its donations move to ${d.name ?? 'this one'}. It can be undone.`), field({ name: 'q', label: 'Search', type: 'search', oninput: async (e) => {
    const q = e.target.value.trim(), rows = q.length > 1 ? await api(`/api/donors?q=${encodeURIComponent(q)}`) : [];
    if (q === e.target.value.trim()) found.replaceChildren(...rows.filter((x) => x.id !== d.id).slice(0, 5).map((x) => h('label.check', h('input', { type: 'radio', name: 'from', value: x.id }), h('span', x.name ?? 'No name', h('small', about(x))))));
  } }), found);
  await act({ title: 'The same person is here twice', text: box, ok: 'Join them', run: (v) => { if (!v.from) throw new Error('Please choose the other record.'); return api('/api/merge', { from: Number(v.from), to: d.id }); } }, 'Joined.');
}

function entry(t) {
  if (t.kind === 'note') return h('li', h('p.said', t.body), h('small', `Note by ${t.by}, ${when(t.at)}`));
  if (t.kind !== 'donation') return h('li', { className: t.kind === 'in' ? 'theirs' : '' }, h('details', h('summary', h('span', t.kind === 'in' ? `“${plain(t.body).slice(0, 90)}${t.body.length > 90 ? '…' : ''}”` : `We sent a ${t.what}`)), h('p.said', plain(t.body))), h('small', `${t.kind === 'in' ? 'They wrote' : t.detail && ['failed', 'skipped'].includes(t.status) ? `Not sent: ${t.detail}` : SENT[t.status] ?? t.status}, ${when(t.at)}`));
  return h('li.bar', h('span', h('b.num', inr(t.amount_paise)), t.refunded_paise > 0 && ` (${inr(t.refunded_paise)} paid back)`, t.cause && ` for ${t.cause}`, t.centre && `, ${t.centre}`, ' ', STATE[t.status] && badge(...STATE[t.status]),
    h('small', [day(t.at), WAY[t.method], t.receipt_no && `receipt ${t.receipt_no}`, t.status === 'pending' && t.deposited_by && `with ${t.deposited_by}`, t.note].filter(Boolean).join(', '))),
  h('span.acts', t.url && h('a.btn.plainbtn', { href: t.url, target: '_blank', rel: 'noopener' }, 'What the donor sees'), can('money') && t.status === 'pending' && btn('The money is here', () => receive(t), 'plainbtn'), can('money') && ['received', 'pending'].includes(t.status) && btn('Correct', () => correct(t), 'plainbtn')));
}
const fact = (k, v) => v && h('div', h('dt', k), h('dd', v));

export const person = {
  title: 'Person', nav: 'people',
  load: ({ arg }) => api(`/api/donors/${arg}`),
  heading: (d) => d.name ?? (d.phone ? phone(d.phone) : 'No name'),
  view(d) {
    const box = h('ul.rows', d.timeline.slice(0, 12).map(entry)), rest = d.timeline.slice(12);
    return [
      h('p.crumb', link('#people', 'All people')),
      h('div.split',
        h('div.view',
          h('section.card.next', h('h2', d.sum.n ? `${inr(d.sum.paise)} in ${plural(d.sum.n, 'donation')} since ${day(d.sum.first)}` : 'No donation yet'), d.next && h('p', d.next.replace(/\.?$/, '.')), d.opted_out_at && h('p.warnbox', `Asked us to stop on ${day(d.opted_out_at)}. Only receipts go out.`),
            h('div.acts.left', d.on_whatsapp && btn('Write on WhatsApp', () => write(d), 'pri'), btn('Note what they said', () => noted(d)), !d.opted_out_at && btn('They promised a donation', () => promised(d)), d.type === 'corporate' && btn('Report for this company', () => download(`/api/documents/statement?donor=${d.id}`)))),
          d.requests.length > 0 && card('Asked for, not paid yet', h('ul.rows', d.requests.map((i) => h('li.bar', h('span', h('b.num', inr(i.payable_paise)), i.purpose && ` for ${i.purpose}`, h('small', [`asked on ${day(i.created_at)}`, i.reported_utr && `says it is paid, reference ${i.reported_utr}`].filter(Boolean).join(', '))),
            can('money') && h('span.acts', btn('It is in the bank', () => act({ title: `Is ${inr(i.payable_paise)} in the bank account?`, ok: 'Yes, I see it', fields: [{ name: 'ref', label: 'Bank reference, if you have it', value: i.reported_utr, maxLength: 60 }], run: (v) => api(`/api/intents/${i.id}/paid`, v) }, 'Saved. The receipt is on its way.')), btn('Close', async () => { await api(`/api/intents/${i.id}/reject`, {}); await app.refresh(); }, 'plainbtn')))))),
          card('Donations, messages and notes', d.timeline.length ? box : h('p.empty', 'Nothing yet.'), rest.length > 0 && h('p.more', btn(`Show ${count(rest.length)} more`, (e) => { box.append(...rest.map(entry)); e.currentTarget?.parentNode.remove(); })))),
        h('div.view',
          card('Contact', h('dl.facts', fact('WhatsApp', phone(d.phone)), fact('Email', d.email), fact('City', d.city), fact('Address', d.address), fact('Member', { general: 'General member', life: 'Life member' }[d.member]), fact('Birthday', d.birthday && day(d.birthday)), fact('PAN', d.has_pan ? 'Saved' : 'Missing')), h('div.acts.left', btn('Change', () => edit(d)), can('pan') && btn(d.has_pan ? 'Open PAN' : 'Add PAN', () => pan(d)))),
          h('section.card', h('details', h('summary', 'More'), h('div.view',
            h('div.part', h('h3', 'Messages they agreed to'), h('p', d.opted_out_at ? 'None: they asked us to stop.' : [d.updates && 'News and reports', d.appeals && 'requests for support'].filter(Boolean).join(', ') || 'Only receipts so far.'), d.proof && note(d.proof.proof), h('div.acts.left', btn('Record an agreement', () => agreement(d)), !d.opted_out_at && btn('Stop messages', () => stop(d)))),
            h('div.part', h('h3', 'Every month'), d.monthly.length ? d.monthly.map((m) => h('p.bar', `${inr(m.amount_paise)} a month${m.status === 'failed' ? ', last payment failed' : ''}`, btn('It has ended', () => noMonthly(d, m)))) : h('div.acts.left', btn('Gives every month', () => monthly(d)))),
            (d.sponsorships.length > 0 || can('child')) && h('div.part', h('h3', 'Sponsorship'), d.sponsorships.map((x) => h('p.bar', `Child ${x.child_code}, ${x.centre}, since ${day(x.started_on)}`, can('child') && btn('End', () => act({ title: 'End this sponsorship?', text: 'You are then asked to write to the donor.', ok: 'End it', run: () => api(`/api/donors/${d.id}/sponsor`, { end: x.id }) }, 'Ended.')))), can('child') && h('div.acts.left', btn('Add a child', () => sponsor(d)))),
            h('div.part', h('h3', 'The same person twice?'), d.merges.map((m) => h('p.bar', `Joined with ${m.name ?? 'a record without a name'} by ${m.by} on ${day(m.at)}`, btn('Undo', async () => { await api(`/api/merges/${m.id}/undo`, {}); say('Separated.'); await app.refresh(); }))), h('div.acts.left', btn('Join with another record', () => joinWith(d)))),
            can('settings') && h('div.part', h('h3', 'When a donor asks about their data'), h('div.acts.left', btn('Copy of everything', () => download(`/api/donors/${d.id}/copy`)), btn('Delete', () => erase(d))))))))),
    ];
  },
};
