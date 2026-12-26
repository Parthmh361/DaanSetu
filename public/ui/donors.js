// Donor list, one donor's full history, and records that may belong to the same person.
import { h, api, can, app, table, longTable, btn, act, link, card, note, badge, inr, day, when, phone, pct, filters, plural, plain, download } from './ui.js';
import { donationColumns } from './donations.js';

const SEGMENTS = ['New', 'Active', 'Repeat', 'Monthly', 'Loyal', 'High value', 'At risk', 'Lapsed', 'Complaint open', 'No contact', 'Opted out'];
const ACTIONS = { call: 'Call personally', ask: 'Gentle ask', winback: 'Welcome-back message', autopay: 'Offer monthly giving', thank: 'Thank, then first report', report: 'Send the report', none: 'Do not contact' };
const segment = (s) => s && badge(s, { 'At risk': 'warn', Lapsed: 'warn', 'Opted out': 'bad', 'Complaint open': 'bad' }[s] ?? 'ok');
const tabs = (now) => h('nav.tabs', { 'aria-label': 'Donors' }, [['donors', 'All donors'], ['duplicates', 'Possible duplicates']].map(([id, name]) => h('a', { href: `#${id}`, 'aria-current': id === now ? 'page' : null }, name)));

export const donors = {
  title: 'Donors',
  load: ({ params }) => api(`/api/donors?${new URLSearchParams(params)}`),
  view: (rows, { params }) => [
    tabs('donors'),
    h('section.card', filters('donors', params, [
      { name: 'q', label: 'Name, phone or email', type: 'search' },
      { name: 'segment', label: 'Group', type: 'select', options: [['', 'All'], ...SEGMENTS.map((s) => [s, s])] },
      { name: 'action', label: 'Next step', type: 'select', options: [['', 'All'], ...Object.entries(ACTIONS)] },
    ]), longTable([
      ['Donor', (d) => [link(`#donor/${d.id}`, d.name ?? 'No name'), h('small', phone(d.phone) || d.email || 'No contact details')]],
      ['Group', (d) => segment(d.segment)],
      ['Next step', (d) => ACTIONS[d.action] ?? ''],
      ['Last donation', (d) => day(d.last_donation), 'nowrap'],
      ['Last 12 months', (d) => (d.value_paise === null ? '' : inr(d.value_paise)), 'r num'],
      ['In total', (d) => (d.total === null ? '' : inr(d.total)), 'r num'],
    ], rows, (offset) => api(`/api/donors?${new URLSearchParams({ ...params, offset })}`), 'No donors match this search.')),
  ],
};

const merge = (from, to, names) => act({
  title: `Join these two records?`, text: `All donations of ${names[0]} will be shown under ${names[1]}. Only do this if you are sure it is one person: families often share a phone. It can be undone.`, ok: 'Yes, it is one person', run: () => api('/api/merge', { from, to }),
}, 'Joined. You can undo this on the donor’s page.');

export const duplicates = {
  title: 'Donors', nav: 'donors',
  load: () => api('/api/duplicates'),
  view: (rows) => [tabs('duplicates'), h('section.card', note('The software never joins records by itself. A shared phone or email is only a hint.'), table([
    ['First record', (r) => [link(`#donor/${r.a}`, r.a_name ?? 'No name'), h('small', phone(r.a_phone), ' ', r.a_email)]],
    ['Second record', (r) => [link(`#donor/${r.b}`, r.b_name ?? 'No name'), h('small', phone(r.b_phone), ' ', r.b_email)]],
    ['Why', (r) => r.why, 'nowrap'],
    ['', (r) => h('div.acts', btn('Join', () => merge(r.b, r.a, [r.b_name ?? 'the second record', r.a_name ?? 'the first record'])))],
  ], rows, 'No two records share a phone or an email.'))],
};

// ---------- One donor ----------
const SENT = { queued: 'Waiting to go out', paused: 'Paused', sending: 'Going out', sent: 'Sent', delivered: 'Delivered', read: 'Read', failed: 'Not sent', skipped: 'Not sent', simulated: 'Practice only', held: 'Left out, to compare', received: 'From the donor' };
const PLAN = { active: ['Active', 'ok'], failed: ['Failed', 'bad'], cancelled: ['Stopped', ''] };

const edit = (d) => act({
  title: 'Contact details', fields: [{ name: 'name', label: 'Name', value: d.name, maxLength: 100 }, { name: 'phone', label: 'Phone', value: d.phone, type: 'tel' }, { name: 'email', label: 'Email', value: d.email, type: 'email' }, { name: 'city', label: 'City', value: d.city },
    { name: 'type', label: 'Donor is', type: 'select', value: d.type, options: [['individual', 'A person'], ['corporate', 'A company']] }, { name: 'anonymous', type: 'checkbox', label: 'Wants to stay anonymous', value: d.anonymous }],
  run: (v) => api(`/api/donors/${d.id}`, v),
}, 'Saved.');
const agreement = (d) => act({
  title: 'What did the donor agree to?', text: 'Record only what they told you themselves.', fields: [{ name: 'updates', type: 'checkbox', label: 'News and reports from the centres', value: d.updates }, { name: 'appeals', type: 'checkbox', label: 'Requests for support, at most once in 30 days', value: d.appeals },
    { name: 'proof', label: 'How and when did they say so?', placeholder: 'Phone call, 24 Dec', required: true, maxLength: 200 }], run: (v) => api(`/api/donors/${d.id}/consent`, v),
}, 'Saved.');
const stop = (d) => act({ title: 'Stop all news and requests?', text: 'Messages that are still waiting are cancelled. Receipts still go out when they donate. This covers everyone who shares this phone number.', ok: 'Stop now', run: () => api(`/api/donors/${d.id}/stop`, {}) }, 'Stopped.');
const write = (d) => act({ title: `Write to ${d.name ?? 'this donor'} on WhatsApp`, text: 'WhatsApp allows free messages only within 24 hours after the donor last wrote. After that, please call.', ok: 'Send', fields: [{ name: 'text', label: 'Message', type: 'textarea', required: true, maxLength: 1000 }], run: (v) => api(`/api/donors/${d.id}/message`, v) }, 'Sent.');
const monthly = (d, s) => act({
  title: s ? 'Change monthly giving' : 'Record monthly giving', text: s ? null : 'Set up UPI AutoPay with the donor first. Here you only note the result, so nobody asks them again.',
  fields: [!s && { name: 'amount', label: 'Rupees per month', inputmode: 'decimal', required: true }, { name: 'status', label: 'Status', type: 'select', value: s?.status, options: Object.entries(PLAN).map(([k, v]) => [k, v[0]]) }].filter(Boolean),
  run: (v) => api(`/api/donors/${d.id}/monthly`, { ...v, subscription: s?.id }),
}, 'Saved.');
const sponsor = (d) => act({ title: 'Add a sponsorship', text: 'Only the child’s code is used. Names are never shown to fundraising staff or donors without recorded consent.', fields: [{ name: 'code', label: 'Child code', required: true, placeholder: 'NGP-014' }], run: (v) => api(`/api/donors/${d.id}/sponsor`, v) }, 'Saved.');
async function pan(d) {
  const { pan: value } = d.has_pan ? await api(`/api/donors/${d.id}/pan`) : {};
  await act({ title: 'PAN', text: 'Each look is recorded. The PAN is stored encrypted.', fields: [{ name: 'pan', label: 'PAN', value, maxLength: 10, autocapitalize: 'characters', autocomplete: 'off', pattern: '[A-Za-z]{5}[0-9]{4}[A-Za-z]' }], run: (v) => api(`/api/donors/${d.id}/pan`, v) }, 'Saved.');
}
// How much of a donation is used, with the page the donor sees. Donations from before the list began have none.
const used = (g) => g.donation_url && h('small', h('a', { href: g.donation_url, target: '_blank', rel: 'noopener' }, `${g.used_paise >= g.amount_paise - g.refunded_paise ? 'Used' : g.used_paise ? `${Math.max(1, Math.floor((g.used_paise / (g.amount_paise - g.refunded_paise)) * 100))}% used` : 'Waiting'}, open its page`));
const consentLine = (c) => `${{ updates: 'News', appeals: 'Requests' }[c.purpose]}: ${c.withdrawn_at === c.given_at ? `said no on ${day(c.given_at)}` : c.withdrawn_at ? `agreed on ${day(c.given_at)}, ended on ${day(c.withdrawn_at)}` : `agreed on ${day(c.given_at)}`}. ${c.proof}`;

export const donor = {
  title: 'Donor', nav: 'donors',
  load: ({ arg }) => api(`/api/donors/${arg}`),
  heading: (d) => d.name ?? 'No name',
  view(d) {
    const s = d.score, received = d.donations.filter((g) => g.status === 'received'), total = received.reduce((n, g) => n + g.amount_paise - g.refunded_paise, 0);
    return [
      h('p.crumb', link('#donors', 'All donors'), ` / Donor ${d.id}`),
      h('div.split',
        h('div.view',
          card('Donations', note(`${plural(received.length, 'donation')}, ${inr(total)} in total`), table(donationColumns(false).map(([name, cell, cls]) => [name, name === 'For' ? (g) => [cell(g), used(g)] : cell, cls]), d.donations, 'No donations yet.'), d.type === 'corporate' && d.donations.some((g) => g.donation_url) && h('div.acts.left', btn('Statement of expenditure (Word)', () => download(`/api/documents/statement?donor=${d.id}`)))),
          card('Messages', table([
            ['When', (m) => when(m.created_at), 'nowrap'],
            ['Message', (m) => h('p.said', plain(m.body))],
            ['Status', (m) => [badge(SENT[m.status], m.status === 'failed' ? 'bad' : m.direction === 'in' ? '' : 'ok'), m.detail && h('small', m.detail)]],
          ], d.messages, 'No messages yet.'))),
        h('div.view',
          h('section.card.next', h('h2', 'Next step'), s ? [h('p', segment(s.segment)), h('b', ACTIONS[s.action]), h('p', `${s.reason}.`),
            s.probability !== null ? note(`Chance of a donation in the next 90 days: about ${pct(s.probability)}. If they give: about ${inr(Math.round(s.expected_paise / 1000) * 1000)} in all.`) : note('No percentage is shown yet, because there is too little giving history to work one out.')] : note('Shown after the first donation is received and scores are refreshed.'),
            h('div.acts.left', (d.phone || d.wa_user_id) && btn('Write on WhatsApp', () => write(d)))),
          d.tasks.length > 0 && card('Open tasks', h('ul.todo', d.tasks.map((t) => h('li', h('span', h('b', t.kind), h('br'), t.note), btn('Done', async () => { await api(`/api/tasks/${t.id}/close`, {}); await app.refresh(); }))))),
          card('Contact details', h('dl.facts', [['Phone', phone(d.phone)], ['Email', d.email], ['City', d.city], ['Donor is', d.type === 'corporate' ? 'A company' : 'A person'], ['PAN', d.has_pan ? 'Stored, only Accounts can open it' : 'Not given']].map(([k, v]) => h('div', h('dt', k), h('dd', v || 'Not given')))),
            h('div.acts.left', btn('Edit', () => edit(d)), can('pan') && btn(d.has_pan ? 'Open PAN' : 'Add PAN', () => pan(d)))),
          card('What they agreed to', d.opted_out_at ? h('p', badge('Asked us to stop', 'bad'), ` on ${day(d.opted_out_at)}. Only receipts are sent.`) : h('ul.plain', h('li', `News and reports: ${d.updates ? 'yes' : 'no'}`), h('li', `Requests for support: ${d.appeals ? 'yes' : 'no'}`)),
            d.consents.length > 0 && h('details', h('summary', 'History'), h('ul.plain', d.consents.map((c) => h('li', consentLine(c))))),
            h('div.acts.left', btn('Record an agreement', () => agreement(d)), !d.opted_out_at && btn('Stop messages', () => stop(d)))),
          card('Monthly giving', d.subscriptions.length ? h('ul.todo', d.subscriptions.map((m) => h('li', h('span', `${inr(m.amount_paise)} a month `, badge(...PLAN[m.status])), btn('Change', () => monthly(d, m))))) : note('None recorded.'), h('div.acts.left', btn('Record monthly giving', () => monthly(d)))),
          (d.sponsorships.length > 0 || can('child')) && card('Sponsorship', d.sponsorships.length ? h('ul.todo', d.sponsorships.map((x) => h('li', h('span', `Child ${x.child_code}, ${x.centre}. Since ${day(x.started_on)}${x.ended_on ? `, ended ${day(x.ended_on)}` : ''}`),
            can('child') && !x.ended_on && btn('End', () => act({ title: 'End this sponsorship?', text: 'A task is created so that someone writes to the donor personally.', ok: 'End it', run: () => api(`/api/donors/${d.id}/sponsor`, { end: x.id }) }, 'Ended.'))))) : note('None.'), can('child') && h('div.acts.left', btn('Add', () => sponsor(d)))),
          d.alike.length > 0 && card('May be the same person', h('ul.todo', d.alike.map((x) => h('li', h('span', link(`#donor/${x.id}`, x.name ?? 'No name'), h('small', `${x.why}. `, phone(x.phone), ' ', x.email)), btn('Join into this', () => merge(x.id, d.id, [x.name ?? 'the other record', d.name ?? 'this record'])))))),
          d.merges.length > 0 && card('Joined records', h('ul.todo', d.merges.map((m) => h('li', h('span', `${m.name ?? 'No name'} (donor ${m.from_id}), joined by ${m.by} on ${day(m.at)}`), btn('Undo', () => act({ title: 'Separate the two records again?', text: 'Each record gets its own donations back. Donations that came after joining stay here.', ok: 'Separate', run: () => api(`/api/merges/${m.id}/undo`, {}) }, 'Separated.'))))))),
      ),
    ];
  },
};
