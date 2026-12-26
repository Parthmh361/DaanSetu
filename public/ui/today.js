// The first page after signing in: what needs a person now, and whom to contact next.
import { h, api, can, table, btn, act, link, card, note, badge, inr, plural, count, when, phone, go, app } from './ui.js';
import { name as monthName } from './money.js';

const KIND = { Complaint: 'bad', 'Centre concern': 'bad', 'Could not reach donor': 'warn', 'Check payment': 'warn' };
const NEXT = {
  call: 'Highest donations this year. A person should call, never an automatic message.', thank: 'First donation was recent. Thank them; do not ask yet.', report: 'Keep them informed with the centre report.',
  ask: 'Late for their usual donation, and a report reached them recently.', winback: 'No donation for over a year.', autopay: 'Several donations this year. Monthly giving may suit them.',
};

function todo(d) {
  const s = d.status, w = s.whatsapp.status, fix = can('settings') ? ['#settings', 'Open settings'] : [];
  return [
    w !== 'connected' && [w === 'off' ? 'WhatsApp is switched off, so donors get no replies there.' : 'WhatsApp is not connected, so donors get no replies there.', ...fix],
    s.sms && (s.sms.silent === null || s.sms.silent > 15) && ['The phone that reads the bank’s SMS is silent. Bank payments are not confirmed by themselves.', ...fix],
    d.months.length > 0 && [`${d.months.length === 1 ? `The money used in ${monthName(d.months[0])} is` : `The money used in ${d.months.length} months is`} ready to be read and approved`, d.months.length === 1 ? `#money/${d.months[0]}` : '#money', 'Read'],
    d.news && [`${plural(d.news, 'page')} on the website with new facts for reports`, '#reports', 'Choose'],
    d.drafts && [`${plural(d.drafts, 'draft')} to read and approve`, '#reports', 'Review'],
    d.imports && [`${plural(d.imports, 'imported line')} to match with a donor`, '#imports', 'Match'],
    d.waiting && [`${plural(d.waiting, 'donation')} on the offline form without a bank entry yet`, '#donations?status=pending', 'View'],
    d.photos && [`${plural(d.photos, 'photo')} from centres to check`, '#updates', 'Check'],
  ].filter(Boolean);
}

export default {
  title: 'Today', live: true,
  load: () => api('/api/today'),
  view(d) {
    const list = todo(d), next = Object.keys(NEXT).map((id) => ({ id, donors: d.segments.filter((s) => s.action === id).reduce((n, s) => n + s.donors, 0) })).filter((x) => x.donors);
    return [
      h('div.kpis', h('div.card', h('span', 'Received today'), h('strong', inr(d.today.paise)), h('small', plural(d.today.donations, 'donation'))), h('div.card', h('span', 'Tasks for the team'), h('strong', count(d.tasks.length)), h('small', d.tasks.length ? 'listed below' : 'all done'))),
      card('Needs you', list.length ? h('ul.todo', list.map(([text, href, label]) => h('li', h('span', text), href && link(href, label, 'btn')))) : h('p.empty', 'Nothing is waiting for a decision.')),
      card('Tasks', note('Things the software must not decide alone.'), table([
        ['What', (t) => badge(t.kind, KIND[t.kind] ?? '')],
        ['Details', (t) => [t.donor_id && link(`#donor/${t.donor_id}`, t.donor ?? 'Donor without a name'), h('small', t.donor_id && t.phone && `${phone(t.phone)}. `, t.note)]],
        ['Since', (t) => when(t.created_at), 'nowrap'],
        ['', (t) => h('div.acts', btn('Done', async () => { await api(`/api/tasks/${t.id}/close`, {}); await app.refresh(); }))],
      ], d.tasks, 'No open tasks.')),
      d.unread.length > 0 && card('Unread bank SMS', note('These look like payments, but the wording could not be read. Find the request under Donations, mark it paid, then dismiss the SMS here.'), table([
        ['Received', (u) => when(u.received_at ?? u.created_at), 'nowrap'], ['From', (u) => u.sender], ['Message', (u) => u.message],
        ['', (u) => h('div.acts', btn('Dismiss', () => act({ title: 'Dismiss this SMS?', text: 'Only do this once the payment is recorded.', ok: 'Dismiss', run: () => api(`/api/unparsed/${u.id}/dismiss`, {}) })))],
      ], d.unread)),
      next.length > 0 && card('Who to contact next', note('Worked out from each donor’s own giving pattern. Nothing is sent until someone approves it.'), table([
        ['Next step', (x) => h('b', d.actions[x.id])], ['Why', (x) => NEXT[x.id]], ['Donors', (x) => count(x.donors), 'r num'],
        ['', (x) => h('div.acts', btn('See donors', () => go('donors', { action: x.id })))],
      ], next)),
      h('p', d.status.publicUrl && link('/admin/poster', 'Open the donation poster', 'btn')),
    ];
  },
};
