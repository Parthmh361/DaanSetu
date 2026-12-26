// One screen for every file from outside: upload, see what matched, decide the rest.
import { h, api, app, table, btn, act, ask, link, card, note, inr, count, plural, day, phone, field, values, say } from './ui.js';
import { name as monthName } from './money.js';

const SOURCE = { razorpay: 'Razorpay', bank: 'Bank statement', offline: 'Offline form', platform: 'Other website', expense: 'Expense sheet from the centres', sms: 'Bank SMS' };
const TAB = { review: 'To decide', unidentified: 'Unknown sender', matched: 'Matched', duplicate: 'Already known', ignored: 'Set aside' };

// What a file does not say, a person answers once. The server asks for one thing at a time.
const months = () => { const [y, m] = app.me.today.split('-').map(Number); return Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7)); };
const QUESTION = {
  unit: () => ['Rupees or paise?', { type: 'radio', label: 'The amounts in this file are in', value: 'rupees', options: [['rupees', 'Rupees'], ['paise', 'Paise (100 = ₹1)']] }], // Razorpay does not document which one its export uses
  source: () => ['What is in this file?', { type: 'radio', label: 'It lists', value: 'expense', options: [['expense', 'Money we spent'], ['bank', 'Money that came in, from the bank'], ['offline', 'Money that came in, from the offline form'], ['platform', 'Money that came in, from another website']] }],
  centre: () => ['Which centre is it from?', { type: 'select', label: 'Centre', required: true, options: [['', 'Choose'], ['central', 'Head office or a zone office'], ...app.me.centres.map((c) => [c.id, c.name])] }],
  month: () => ['Which month is it for?', { type: 'select', label: 'Month', required: true, options: [['', 'Choose'], ...months().map((m) => [m, monthName(m)])] }],
};

const donationsRead = (r) => `${plural(r.rows, 'line')} read as ${SOURCE[r.source]}. ${count(r.matched)} matched, ${count(r.review + r.unidentified)} to decide, ${count(r.duplicate)} already known, ${count(r.ignored)} set aside.`;
const expensesRead = (r) => [
  `${r.added ? `${plural(r.added, 'expense')} added, ${inr(r.paise)} in all.` : 'Nothing new.'}${r.repeated ? ` ${count(r.repeated)} already known.` : ''}${r.finished ? ` ${plural(r.finished, 'more donation is', 'more donations are')} used up now.` : ''}`,
  r.unsure > 0 && h('p.warnbox', `${plural(r.unsure, 'line has', 'lines have')} no budget head and no word the software knows. They count as running costs until someone changes them.`), r.notes.map((text) => h('p.warnbox', text)),
  r.skipped.length > 0 && h('details', { open: true }, h('summary', `${plural(r.skipped.length, 'line')} not counted`), h('ul.plain', r.skipped.slice(0, 50).map((s) => h('li', h('b', `${s.why}. `), s.text)), r.skipped.length > 50 && h('li', `and ${count(r.skipped.length - 50)} more`))),
  r.months.length > 0 && h('div.acts.left', r.months.map((m) => link(`#money/${m}`, `Check ${monthName(m)}`, 'btn pri'))),
];

async function upload(form) {
  const file = form.elements.file.files[0], v = values(form), said = { file: file?.name, ...(v.source && { source: v.source }), ...(v.banked && { banked: '1' }) };
  if (!file) return say('Choose a file first.', true);
  for (let r; !r;) {
    try { r = await api(`/api/imports?${new URLSearchParams(said)}`, file, 'application/octet-stream'); } catch (e) {
      if (!QUESTION[e.ask] || said[e.ask]) throw e;
      const [title, one] = QUESTION[e.ask](), answer = await ask({ title, text: e.message, ok: 'Continue', fields: [{ ...one, name: 'answer' }], run: (x) => x });
      if (!answer) return;
      said[e.ask] = answer.answer;
      continue;
    }
    app.lastImport = h('div.view.done-note', { role: 'status' }, h('p', h('b', `${file.name}: `), r.source === 'expense' ? expensesRead(r)[0] : donationsRead(r)), r.source === 'expense' && expensesRead(r).slice(1));
  }
  await app.refresh();
}

// What staff can do with one line. Only choices that make sense for it are offered.
async function decide(line) {
  const [waiting, row] = [await api(`/api/imports/${line.id}/waiting`), JSON.parse(line.row_json)], known = line.suggest_donation_id && !waiting.some((g) => g.id === line.suggest_donation_id);
  const choices = [
    waiting.length && ['bank', 'sms'].includes(line.source) && ['confirm', 'It is the bank entry for donations on the offline form', 'Tick them below. They must add up to this amount.'],
    known && ['same', `It is the same as donation ${line.suggest_donation_id}`, 'Nothing is added.'],
    line.suggest_donor_id && ['donor', `It is a donation from ${line.suggest_name ?? 'this donor'}`, `Donor ${line.suggest_donor_id}`],
    ['new', 'It is a donation from someone else', 'Fill in what you know below.'],
    ['anonymous', 'It is a donation, but nobody knows from whom', 'It is recorded as anonymous.'],
    ['ignore', 'It is not a donation', 'For example a transfer between accounts. Give a reason below.'],
  ].filter(Boolean);
  const part = (when, ...kids) => h('div.part', { 'data-for': when, hidden: true }, ...kids);
  const more = h('div.view',
    part('confirm', h('div.pick', waiting.map((g) => field({ name: `donation${g.id}`, type: 'checkbox', value: g.likely, label: `${inr(g.amount_paise)} ${g.method} from ${g.name ?? 'no name'}, ${day(g.day)}${g.deposited_by ? `, banked by ${g.deposited_by}` : ''}` })))),
    part('new', field({ name: 'name', label: 'Name', value: line.name }), field({ name: 'phone', label: 'Phone', value: line.phone }), field({ name: 'email', label: 'Email', value: line.email })),
    part('new donor anonymous', field({ name: 'cause', label: 'For', type: 'select', options: [['', 'Not given'], ...app.me.causes.map((c) => [c, c])] }), field({ name: 'centre', label: 'Centre', type: 'select', options: [['', 'Not given'], ...app.me.centres.map((c) => [c.name, c.name])] }),
      line.source === 'offline' && field({ name: 'banked', type: 'checkbox', label: 'The money is already in the bank' })),
    part('ignore', field({ name: 'reason', label: 'Why is this not a donation?', maxLength: 200 })),
    part('confirm donor new', field({ name: 'thank', type: 'checkbox', label: 'Thank the donor on WhatsApp now' })));
  const start = known ? 'same' : choices[0][0] === 'confirm' && waiting.some((g) => g.likely) ? 'confirm' : line.suggest_donor_id ? 'donor' : 'new';
  const radio = field({ name: 'what', type: 'radio', label: 'What is this?', value: start, options: choices });
  const update = () => { const now = radio.querySelector(':checked').value; for (const p of more.children) p.hidden = !p.dataset.for.split(' ').includes(now); };
  radio.onchange = update;
  update();
  await act({
    title: `${inr(line.amount_paise ?? 0)}, ${day(line.txn_date)}`, text: h('div', h('p', line.reason), h('details', h('summary', 'The line as it came in the file'), h('dl.facts', Object.entries(row).filter(([, v]) => v).map(([k, v]) => h('div', h('dt', k), h('dd', String(v))))))),
    fields: [radio, more], ok: 'Save',
    run: (v) => api(`/api/imports/${line.id}/resolve`, {
      confirm: { action: 'confirm', donationIds: Object.keys(v).filter((k) => /^donation\d+$/.test(k) && v[k]).map((k) => Number(k.slice(8))), thank: v.thank }, same: { action: 'same', donationId: line.suggest_donation_id },
      donor: { action: 'donor', donorId: line.suggest_donor_id, cause: v.cause, centre: v.centre, banked: v.banked, thank: v.thank }, new: { action: 'donor', name: v.name, phone: v.phone, email: v.email, cause: v.cause, centre: v.centre, banked: v.banked, thank: v.thank },
      anonymous: { action: 'donor', anonymous: true, cause: v.cause, centre: v.centre, banked: v.banked }, ignore: { action: 'ignore', reason: v.reason },
    }[v.what]),
  }, 'Saved.');
}

export default {
  title: 'Imports',
  load: async ({ params }) => { const status = TAB[params.status] ? params.status : 'review'; const [rows, counts] = await Promise.all([api(`/api/imports?status=${status}`), api('/api/imports/counts')]); return { status, rows, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) }; },
  view({ status, rows, counts }) {
    const form = h('form.view', { onsubmit: (e) => e.preventDefault() },
      h('div.row', field({ name: 'file', type: 'file', label: 'Excel or CSV file', accept: '.xlsx,.csv,text/csv' }), field({ name: 'source', type: 'select', label: 'What is in it?', options: [['', 'Find out from the file'], ...Object.entries(SOURCE).filter(([k]) => k !== 'sms')] })),
      field({ name: 'banked', type: 'checkbox', label: 'This is an old offline list and all the money is already in the bank', help: 'Leave this empty for new cash. Those donations then wait until the bank entry arrives.' }),
      h('div.acts.left', btn('Import', () => upload(form), 'pri')));
    const last = app.lastImport;
    app.lastImport = null;
    return [
      card('Bring in a file', note('Money that came in: Razorpay payments, a bank statement, the offline cash form or a donor list from another website. Money that was spent: the monthly expense sheet from a centre. Importing the same file twice changes nothing.'), form, last),
      h('nav.tabs', { 'aria-label': 'Imported donations' }, Object.entries(TAB).map(([id, name]) => h('a', { href: `#imports?status=${id}`, 'aria-current': id === status ? 'page' : null }, name, h('span.count.num', count(counts[id] ?? 0))))),
      h('section.card', table([
        ['Date', (r) => [day(r.txn_date), h('small', SOURCE[r.source])], 'nowrap'],
        ['Amount', (r) => (r.amount_paise === null ? '' : inr(r.amount_paise)), 'r num'],
        ['Who', (r) => [r.name ?? 'No name in the file', h('small', phone(r.phone), ' ', r.email)]],
        ['What we found', (r) => [r.reason, r.suggest_donor_id && h('small', 'Suggested: ', link(`#donor/${r.suggest_donor_id}`, r.suggest_name ?? `donor ${r.suggest_donor_id}`))]],
        ['', (r) => ['review', 'unidentified'].includes(status) && h('div.acts', btn('Decide', () => decide(r), 'pri'))],
      ], rows, { review: 'Nothing to decide.', unidentified: 'Every payment has a sender.' }[status] ?? 'Nothing here yet.'), rows.length === 200 && note('The newest 200 lines are shown.')),
    ];
  },
};
