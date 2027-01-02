// One question with its answers as buttons. Today, a month's list and a dropped file all ask in this way.
import { h, api, app, btn, answer, glyph, link, field, values, day, phone, plain, say, download } from './ui.js';

// WhatsApp text the way a donor sees it.
export const bubble = (text) => h('div.bubble', plain(text).split('\n').map((line) => h('p', line || '\u00a0')));
export const about = (d) => [d.city, phone(d.phone) || d.email, d.last_donation && `last gave on ${day(d.last_donation)}`].filter(Boolean).join(', ');

// The picture of a question, from the first part of its id.
const KIND = { pay: 'rupee', task: 'chat', due: 'call', call: 'call', lost: 'call', sms: 'call', act: 'school', concern: 'bell', photo: 'image', post: 'image', grant: 'funds', lead: 'building', company: 'building', camp: 'place', used: 'chart', quarter: 'reports', report: 'reports', claim: 'cash', repay: 'cash', cash: 'cash', ask: 'send', birthday: 'cake', wish: 'cake', twin: 'link' };
export const kindOf = (id) => KIND[String(id).split(':')[0]] ?? 'help';

// Finds a person, or adds one. pick gets { donorId } or { name, phone }.
export function findPerson({ name, phone: tel, pick }) {
  const found = h('div.answers'), search = h('input', { type: 'search', value: name ?? '', placeholder: 'Name, phone or email', 'aria-label': 'Who is it?' }), box = h('div.part', search, found);
  const add = (typed) => {
    const number = typed.replace(/\D/g, '').length > 7;
    box.replaceChildren(h('form.part', { onsubmit: (e) => { e.preventDefault(); e.target.querySelector('button').click(); } }, field({ name: 'name', label: 'Name', value: number ? name : typed, maxLength: 100 }), field({ name: 'phone', label: 'WhatsApp number, for the receipt', type: 'tel', value: number ? typed : tel }),
      btn('Save this person', (e) => { const v = values(e.target.form); if (!v.name && !v.phone) throw new Error('Please enter a name or a phone number.'); return pick(v); }, 'pri')));
    box.querySelector('input').focus();
  };
  const look = async () => {
    const q = search.value.trim(), rows = q.length > 1 ? await api(`/api/donors?q=${encodeURIComponent(q)}`) : [];
    if (q === search.value.trim()) found.replaceChildren(...rows.slice(0, 6).map((d) => answer(d.name ?? 'No name', about(d), () => pick({ donorId: d.id }))), ...(q ? [answer(`Add “${q}” as a new person`, null, () => add(q))] : []));
  };
  let soon;
  search.oninput = () => { clearTimeout(soon); soon = setTimeout(() => look().catch((e) => say(e.message, true)), 250); };
  if (name) search.oninput();
  return box;
}

// c: the question as the server sends it. done(result) after an answer. chooseFile opens the file window. queue: what else waits, at the foot.
export function question(c, { step, done, chooseFile, queue }) {
  const area = h('div.part'), send = async (choice, b) => { const out = await api(`/api/cards/${encodeURIComponent(c.id)}`, { choice, ...b }); if (out.file) await download(out.file); return done(out); };
  const form = (o) => {
    if (o.need === 'person') return findPerson({ ...o, pick: (b) => send(o.id, b) });
    const input = o.need === 'ticks' ? h('div.pick', o.ticks.map((t) => h('label.check', h('input', { type: 'checkbox', value: t.id, checked: t.on }), h('span', t.label, t.more && h('small', t.more)))))
      : field({ name: 'text', label: o.hint, value: o.value, type: { number: 'number', date: 'date' }[o.need] ?? (o.long ? 'textarea' : 'text'), rows: 3, ...(o.need === 'date' && (o.ahead ? { min: app.me.today } : { max: app.me.today })), ...(o.need === 'amount' && { inputmode: 'decimal' }) });
    const ready = () => send(o.id, o.need === 'ticks' ? { ids: [...input.querySelectorAll('input:checked')].map((x) => Number(x.value)) } : { text: input.querySelector('input, textarea').value });
    return h('form.part', { onsubmit: (e) => { e.preventDefault(); e.target.querySelector('button').click(); } }, input, btn(o.need === 'ticks' ? 'These' : 'OK', ready, 'pri'));
  };
  const open = (o) => {
    area.dataset.busy = ''; // the page is not drawn again while someone is typing here
    area.replaceChildren(h('h3', o.label), form(o), h('p', btn('Back to the answers', list, 'plainbtn')));
    area.querySelector('input, textarea')?.focus();
  };
  const buttons = (options, main) => h('div.answers', options.map((o) => answer(o.label, o.more, () => (o.need === 'file' ? chooseFile() : o.need ? open(o) : send(o.id)), main && o === options[0] ? 'pri' : '')));
  const seldom = (rest) => { const p = h('p', btn('Other answers', () => p.replaceWith(buttons(rest)), 'plainbtn')); return p; };
  function list() {
    const [first, ...others] = c.options, direct = first.need && first.need !== 'file' && (!others.length || first.need === 'ticks'); // nothing to choose first: show the field at once
    delete area.dataset.busy;
    area.replaceChildren(...[direct && form(first), (direct ? others : c.options).length > 0 && buttons(direct ? others : c.options, !!c.sample), c.rest?.length > 0 && seldom(c.rest)].filter(Boolean));
  }
  list();
  return h('section.card.question', h('div.bar', h('span.mute', step), btn('Later', () => send('later'), 'plainbtn')), h('div.asked', glyph(kindOf(c.id)), h('h2', { tabIndex: -1, 'data-focus': '' }, c.text)), c.more && h('p.mute.wrap', c.more), c.donor && h('p', link(`#person/${c.donor}`, 'Open their page')), c.url && h('p', h('a', { href: c.url, target: '_blank', rel: 'noopener' }, c.photo ? 'Open the picture' : 'Where this comes from')),
    c.photo && h('img.shown', { src: c.photo, alt: 'The photo in question' }), c.sample && bubble(c.sample), area, queue);
}
