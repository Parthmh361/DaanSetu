// All donations, and payment requests that are still open.
import { h, api, app, can, longTable, table, btn, act, ask, link, card, note, badge, inr, day, when, phone, filters } from './ui.js';

export const CHANNEL = { whatsapp: 'WhatsApp', web: 'Donate page', razorpay: 'Razorpay', bank: 'Bank', offline: 'Offline form', platform: 'Other website' };
const METHOD = { upi: 'UPI', card: 'card', netbanking: 'net banking', wallet: 'wallet', bank: 'bank transfer', cash: 'cash', cheque: 'cheque', other: 'other' };
export const STATUS = { received: ['Received', 'ok'], pending: ['Waiting for bank', 'warn'], refunded: ['Refunded', 'bad'], void: ['Cancelled', ''] };
const REQUEST = { created: ['Waiting for payment', 'warn'], donor_reported: ['Donor says paid', 'warn'], paid: ['Paid', 'ok'], expired: ['Expired', ''], rejected: ['Rejected', 'bad'] };
const tabs = (now) => h('nav.tabs', { 'aria-label': 'Donations' }, [['donations', 'All donations'], ['requests', 'Payment requests']].map(([id, name]) => h('a', { href: `#${id}`, 'aria-current': id === now ? 'page' : null }, name)));

const correct = (g) => act({
  title: `Correct this donation of ${inr(g.amount_paise)}?`, text: 'The old entry stays on record as cancelled. A new entry takes its place and points back to it.', ok: 'Save the correction',
  fields: [{ name: 'amount', label: 'Correct amount in rupees', value: g.amount_paise / 100, inputmode: 'decimal' }, { name: 'donorId', label: 'Belongs to another donor? Enter the number from that donor’s page', inputmode: 'numeric' },
    { name: 'cancel', type: 'checkbox', label: 'Cancel this donation completely (it was never received)' }, { name: 'reason', label: 'Reason', required: true, maxLength: 200 }],
  run: (v) => api(`/api/donations/${g.id}/correct`, v),
}, 'Corrected. The old entry is kept.');
const receive = (g) => act({
  title: `Was ${inr(g.amount_paise)} really received?`, text: 'Use this only when someone has seen the money, for example cash counted in the office. A receipt number is given right away.', ok: 'Yes, mark as received',
  fields: [{ name: 'reason', label: 'How was it checked?', placeholder: 'Counted by Arun, 24 Dec', required: true, maxLength: 200 }, { name: 'thank', type: 'checkbox', label: 'Thank the donor on WhatsApp now' }],
  run: (v) => api(`/api/donations/${g.id}/receive`, v),
}, 'Marked as received.');

function yearEnd() {
  const [y, m] = app.me.today.split('-').map(Number), now = m >= 4 ? y : y - 1;
  ask({
    title: 'List for the yearly donation statement', ok: 'Download', text: 'One line per donor and way of paying, with the PAN. Look at the last column before you file. Each download is recorded.',
    fields: [{ name: 'from', label: 'Financial year', type: 'select', value: m < 7 && m >= 4 ? now - 1 : now, options: [0, 1, 2, 3].map((n) => [now - n, `April ${now - n} to March ${now - n + 1}`]) }],
    run: (v) => { location.assign(`/api/export/year.csv?from=${v.from}`); },
  });
}

export const donationActions = (g) => can('money') && h('div.acts', g.status === 'pending' && btn('Mark received', () => receive(g), 'pri'), ['received', 'pending'].includes(g.status) && btn('Correct', () => correct(g)));
export const donationColumns = (withDonor) => [
  ['Date', (g) => [day(g.received_at), h('small', CHANNEL[g.channel])], 'nowrap'],
  withDonor && ['Donor', (g) => [link(`#donor/${g.donor_id}`, g.name ?? 'No name'), h('small', phone(g.phone), g.payer_name && g.payer_name !== g.name && ` Paid by ${g.payer_name}`)]],
  ['Amount', (g) => [inr(g.amount_paise), g.refunded_paise > 0 && h('small', `${inr(g.refunded_paise)} refunded`)], 'r num'],
  ['For', (g) => [g.cause ?? 'Not given', h('small', g.centre, g.dedication && ` ${g.dedication}`)]],
  ['Status', (g) => [badge(...STATUS[g.status]), h('small', `By ${METHOD[g.method]}`, g.deposited_by && `, banked by ${g.deposited_by}`), g.note && h('small', g.note)]],
  ['Receipt and reference', (g) => [g.receipt_no ?? '', h('small.wrap', g.gateway_id)], 'num'],
  can('money') && ['', donationActions],
].filter(Boolean);

export const donations = {
  title: 'Donations', live: true,
  load: ({ params }) => api(`/api/donations?${new URLSearchParams(params)}`),
  view: (rows, { params }) => [
    tabs('donations'),
    h('section.card', h('div.bar', filters('donations', params, [
      { name: 'q', label: 'Name, phone, receipt or payment number', type: 'search' },
      { name: 'status', label: 'Status', type: 'select', options: [['', 'All'], ...Object.entries(STATUS).map(([k, v]) => [k, v[0]])] },
      { name: 'channel', label: 'Came through', type: 'select', options: [['', 'All'], ...Object.entries(CHANNEL)] },
    ]), h('div.acts', can('pan') && btn('Year-end list', yearEnd), can('money') && link(`/api/export/donations.csv?${new URLSearchParams(params)}`, 'Download as CSV', 'btn'))),
    longTable(donationColumns(true), rows, (offset) => api(`/api/donations?${new URLSearchParams({ ...params, offset })}`), 'No donations match this search.')),
  ],
};

export const requests = {
  title: 'Donations', live: true, nav: 'donations',
  load: () => api('/api/requests'),
  view: (rows) => [
    tabs('requests'),
    h('section.card', note('A request is not a donation. It becomes one when Razorpay or the bank confirms the payment, or when Accounts has seen the money in the bank.'), table([
      ['Asked', (i) => [when(i.created_at), h('small', CHANNEL[i.channel])], 'nowrap'],
      ['Donor', (i) => [link(`#donor/${i.donor_id}`, i.name ?? 'No name'), h('small', phone(i.phone))]],
      ['Amount', (i) => inr(i.payable_paise), 'r num'],
      ['For', (i) => i.purpose ?? 'Not given'],
      ['Status', (i) => [badge(...REQUEST[i.status]), i.failed_at && h('small', `Payment failed ${when(i.failed_at)}`), i.reported_utr && h('small', `Donor sent reference ${i.reported_utr}`)]],
      ['Reference', (i) => i.ref_code, 'num'],
      ['', (i) => can('money') && ['created', 'donor_reported', 'expired'].includes(i.status) && h('div.acts',
        btn('Mark paid', () => act({
          title: `Mark ${inr(i.payable_paise)} as paid?`, text: `First check that exactly this amount is in the bank account. ${i.name ?? 'The donor'} then gets an acknowledgement.`, ok: 'Yes, it is in the bank',
          fields: [{ name: 'ref', label: 'Bank reference from the statement (optional)', value: i.reported_utr, maxLength: 60 }], run: (v) => api(`/api/intents/${i.id}/paid`, v),
        }, 'Marked as paid.'), 'pri'),
        btn('Reject', () => act({ title: `Close request ${i.ref_code}?`, text: `The request for ${inr(i.payable_paise)} is closed without a donation.`, ok: 'Close the request', run: () => api(`/api/intents/${i.id}/reject`, {}) }, 'Closed.')))],
    ], rows, 'No payment requests yet.')),
  ],
};
