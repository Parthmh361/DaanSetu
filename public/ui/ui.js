// Helpers shared by all staff pages. Everything is added as text, never as HTML, so nothing a donor typed can run as code.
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

// Line icons from Lucide (ISC licence), one stroke for all.
const ICONS = { today: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M9 16l2 2 4-4', people: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  funds: 'M3 22h18M6 18v-7M10 18v-7M14 18v-7M18 18v-7M12 2l8 5H4Z',
  reports: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7ZM14 2v4a2 2 0 0 0 2 2h4M16 13H8M16 17H8M10 9H8', settings: 'M21 5h-7M10 5H3M21 12h-9M8 12H3M21 19h-5M12 19H3M14 3v4M8 10v4M16 17v4' };
export function icon(name) {
  const make = (tag, attrs) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; }, svg = make('svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true' });
  svg.append(make('path', { d: ICONS[name] }));
  return svg;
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
