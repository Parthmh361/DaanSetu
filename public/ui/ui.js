// Helpers shared by all staff pages. Everything is added as text, never as HTML, so nothing a donor typed can run as code.
import { icon } from './icons.js';
export { icon };
export const app = { me: null, refresh: () => {}, signedOut: () => {} };
export const can = (what) => app.me.can.includes(what);

// h('button.btn.pri', { onclick }, 'Save') builds one element.
export function h(spec, props, ...kids) {
  const [tag, ...names] = spec.split('.'), e = document.createElement(tag);
  if (props === null || typeof props !== 'object' || props instanceof Node || Array.isArray(props)) { kids.unshift(props); props = {}; }
  if (names.length) e.className = names.join(' ');
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'className') e.classList.add(...v.split(' ').filter(Boolean)); else if (k in e && k !== 'list') e[k] = v; else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false).map((k) => (k instanceof Node ? k : String(k))));
  return e;
}

// ---------- Numbers and dates, the way they are read in India ----------
export const inr = (paise) => '₹' + (paise / 100).toLocaleString('en-IN', paise % 100 ? { minimumFractionDigits: 2 } : { maximumFractionDigits: 0 });
export const short = (paise) => { const r = paise / 100; return Math.abs(r) >= 1e7 ? `₹${+(r / 1e7).toFixed(2)} crore` : Math.abs(r) >= 1e5 ? `₹${+(r / 1e5).toFixed(1)} lakh` : inr(Math.round(r) * 100); };
export const count = (n) => Number(n).toLocaleString('en-IN');
export const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
export const pct = (x, digits = 0) => `${(x * 100).toFixed(digits)}%`;
// The database stores UTC; a plain "2026-12-14" is a day, not a moment.
const moment = (v) => new Date(/^\d{4}-\d\d-\d\d$/.test(v) ? `${v}T12:00:00Z` : /T/.test(v) ? v : `${v.replace(' ', 'T')}Z`);
const shown = (v, opts) => { if (!v) return ''; const d = moment(v); return isNaN(d) ? v : d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', ...opts }); };
export const day = (v) => shown(v, { day: 'numeric', month: 'short', year: 'numeric' });
export const when = (v) => shown(v, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
export const phone = (p) => (p ? (/^91\d{10}$/.test(p) ? `+91 ${p.slice(2, 7)} ${p.slice(7)}` : `+${p}`) : '');

// WhatsApp's *bold* and _italics_ as plain text. A _ inside a link stays.
export const plain = (s) => s.replace(/(^|\s)([*_])(\S.*?)\2(?=[\s.,:;!?)]|$)/gm, '$1$3');

// ---------- Server ----------
export async function api(path, body, type) {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': type ?? 'application/json' }, body: type ? body : JSON.stringify(body) }).catch(() => { throw new Error('The server cannot be reached. Please check the connection.'); });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/api/login') app.signedOut();
  if (!r.ok) throw Object.assign(new Error(data.error ?? 'Something went wrong. Please try again.'), data);
  return data;
}

// Downloads a file the server makes. If it cannot be made, the reason is shown like any other error.
export async function download(path) {
  const r = await fetch(path).catch(() => { throw new Error('The server cannot be reached. Please check the connection.'); });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'Something went wrong. Please try again.');
  const a = h('a', { href: URL.createObjectURL(await r.blob()), download: r.headers.get('content-disposition')?.match(/filename="(.+?)"/)?.[1] ?? 'document' });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

// ---------- Building blocks ----------
export const badge = (text, kind = '') => h('span', { className: `badge ${kind}` }, text);
export const link = (href, text, cls = '') => h('a', { href, className: cls }, text);
export const card = (title, ...kids) => h('section.card', title && h('h2', title), ...kids);
export const note = (...kids) => h('p.mute', ...kids);

// An icon on a soft square: the picture of a card.
export const glyph = (name, cls = '') => h('span', { className: `glyph ${cls}` }, icon(name));
// The first letters of a name, in place of a photo.
export const avatar = (name, company) => (company || !name ? glyph(company ? 'building' : 'people', 'round') : h('span.glyph.round', { 'aria-hidden': 'true' }, name.replace(/\(.*/, '').trim().split(/\s+/).filter((w, i, all) => !i || i === all.length - 1).map((w) => w[0].toUpperCase()).join('')));

// Details beside the page: a sheet from the right, on a phone from below. The page behind stays where it was.
export function panel(title, ...kids) {
  const box = h('dialog.panel', { 'aria-label': title, onclose: () => box.remove(), onclick: (e) => { if (e.target === box) box.close(); } },
    h('div.sheet', h('div.bar', h('h2', { tabIndex: -1, autofocus: true }, title), h('button.x', { type: 'button', 'aria-label': 'Close', onclick: () => box.close() }, icon('close'))), h('div.view', ...kids)));
  document.body.append(box);
  box.showModal();
  return box;
}
// A card that opens something: a picture, a name, at most one line.
const inside = (name, title, more, mark) => [name instanceof Node ? name : glyph(name), h('span.what', h('b', title), more && h('small', more)), mark ?? icon('next')];
export const tile = (name, title, more, open, mark) => btn(inside(name, title, more, mark), open, 'tile');
export const linkTile = (href, name, title, more, mark) => h('a.btn.tile', { href }, inside(name, title, more, mark));
// The same, for a panel that opens again after something in it was saved.
export const folder = (name, title, more, ...kids) => { const b = tile(name, title, more, () => { panel(title, ...kids); }); b.dataset.panel = title; return b; };
// Filters as buttons in one line.
export function filter(label, options, value, on) {
  const box = h('div.chips.filter', { role: 'group', 'aria-label': label }, options.map(([key, name, n]) => h('button.btn', { type: 'button', 'aria-pressed': String(key === value), onclick: (e) => { for (const b of box.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); on(key); } }, name, n !== undefined && h('span.count', count(n)))));
  return box;
}

export function say(text, bad = false) {
  const box = document.getElementById('say');
  box.replaceChildren(h('p', { className: bad ? 'bad' : '', role: bad ? 'alert' : 'status' }, text));
  clearTimeout(say.timer);
  say.timer = setTimeout(() => box.replaceChildren(), bad ? 9000 : 5000);
}
// A button that cannot be pressed twice, and says so when something fails.
export const btn = (inside, fn, cls = '') => h('button', {
  type: 'button', className: `btn ${cls}`,
  onclick: async (e) => {
    const b = e.currentTarget, kids = [...b.childNodes], slow = setTimeout(() => b.replaceChildren('Please wait…'), 500);
    b.disabled = true;
    try { await fn(e); } catch (x) { say(x.message, true); } finally {
      clearTimeout(slow); b.replaceChildren(...kids); b.disabled = false;
      if (document.activeElement === document.body && b.isConnected) b.focus(); // a closed dialog cannot give focus back to a disabled button
    }
  },
}, inside);
// A wide button for one possible answer, with a line that helps to choose.
export const answer = (label, more, fn, cls = '') => btn([h('b', label), more && h('small', more)], fn, `answer ${cls}`);

// cols: [heading, row => cell, class]. On a phone each row of three or more columns becomes a small card, and data-label repeats the heading.
export function table(cols, rows, empty = 'Nothing here yet.') {
  if (!rows.length) return h('p.empty', empty);
  return h('div.scroll', h('table', { className: cols.length < 3 ? 'short' : '' }, h('thead', h('tr', cols.map(([name, , cls]) => h('th', { scope: 'col', className: cls }, name)))),
    h('tbody', rows.map((r) => h('tr', cols.map(([name, cell, cls]) => h('td', { className: cls, 'data-label': name }, h('div', cell(r)))))))));
}
// "Show more" under a long list. add(rows) puts the next page at the end.
export function pager(first, page, load, add) {
  if (first.length < page) return null;
  let at = first.length;
  const box = h('p.more', btn('Show more', async () => { const rows = await load(at); add(rows); at += rows.length; if (rows.length < page) box.remove(); }));
  return box;
}
export function longTable(cols, first, more, empty) {
  const box = table(cols, first, empty);
  return [box, pager(first, 50, more, (rows) => box.querySelector('tbody').append(...table(cols, rows).querySelectorAll('tbody tr')))];
}

let ids = 0;
// One form field. type: text, number, date, password, textarea, select, checkbox, radio.
export function field({ name, label, type = 'text', value, options = [], help, ...rest }) {
  const id = `f${++ids}`, about = help && h('p.help', { id: `${id}-help` }, help), common = { id, name, ...rest, ...(help && { 'aria-describedby': `${id}-help` }) };
  if (type === 'checkbox') return h('div', h('label.check', h('input', { type, name, checked: !!value, ...rest }), h('span', label)), about);
  if (type === 'radio') return h('fieldset', h('legend', label), options.map(([v, text, more]) => h('label.check', h('input', { type, name, value: v, checked: String(v) === String(value) }), h('span', text, more && h('small', more)))), about);
  const input = type === 'select' ? h('select', common, options.map(([v, text]) => h('option', { value: v ?? '', selected: String(v ?? '') === String(value ?? '') }, text))) : type === 'textarea' ? h('textarea', { rows: 4, ...common, value: value ?? '' }) : h('input', { type, ...common, value: value ?? '' });
  return h('div', h('label', { htmlFor: id }, label), input, about);
}
export const values = (form) => Object.fromEntries([...form.elements].filter((e) => e.name && (e.type !== 'radio' || e.checked)).map((e) => [e.name, e.type === 'checkbox' ? e.checked : e.value]));

// One dialog for every question. run() does the work; if that fails, the dialog stays open and says why.
export function ask({ title, text, fields = [], ok = 'Save', cancel = 'Cancel', run = () => true }) {
  return new Promise((done) => {
    let result = null;
    const err = h('p.err', { role: 'alert' }), go = ok && h('button.btn.pri', { type: 'submit' }, ok);
    const form = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      go.disabled = true;
      try { result = (await run(values(form))) ?? true; box.close(); } catch (x) { err.textContent = x.message; } finally { go.disabled = false; }
    } }, h('h2', { id: 'ask-title' }, title), text && (text instanceof Node ? text : h('p', text)), fields.map((f) => (f instanceof Node ? f : field(f))), err, h('div.acts', h('button.btn', { type: 'button', onclick: () => box.close() }, cancel), go));
    const box = h('dialog', { 'aria-labelledby': 'ask-title', onclose: () => { box.remove(); done(result); } }, form);
    document.body.append(box);
    box.showModal();
    form.querySelector('input:not([type=radio]):not([type=checkbox]), textarea, select')?.focus();
  });
}
// Asks, does it, says so, and shows the page again with fresh data.
export async function act(question, done) {
  const out = await ask(question);
  if (out === null) return;
  if (done) say(typeof done === 'function' ? done(out) : done);
  await app.refresh();
}
