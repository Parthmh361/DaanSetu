// Sign-in, the menu, and changing between pages. A page is { title, load(at), view(data, at) }.
import { app, api, h, btn, card, field, values, can, icon } from './ui.js';
import today from './today.js';
import { people, person } from './people.js';
import funds from './funds.js';
import { reports, report } from './reports.js';
import month from './month.js';
import quarter from './quarter.js';
import settings from './settings.js';
import account from './account.js';

const PAGES = { today, people, person, funds, reports, quarter, report, month, settings, account };
// Page, name in the menu, permission it needs. The server checks the same permission again.
const MENU = [['today', 'Today'], ['people', 'People', 'donors'], ['funds', 'New funds', 'approve'], ['reports', 'Reports', 'donors'], ['settings', 'Settings', 'settings']], menuOf = () => MENU.filter(([, , what]) => !what || can(what));
const root = document.getElementById('root'), title = h('h1', { tabIndex: -1 }), main = h('main.view');
const wordmark = () => h('p.wordmark', 'Sahayogi');

function signIn(message) {
  const err = h('p.err', { role: 'alert' }, message), code = field({ name: 'code', label: 'Code from your authenticator app', inputmode: 'numeric', autocomplete: 'one-time-code', maxLength: 6 }), send = h('button.btn.pri', { type: 'submit' }, 'Sign in');
  code.hidden = true;
  const form = h('form.card', { onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = '';
    send.disabled = true;
    try { await api('/api/login', values(form)); await start(); } catch (x) {
      err.textContent = x.message;
      if (x.needCode) { code.hidden = false; code.querySelector('input').focus(); }
    } finally { send.disabled = false; }
  } }, h('h1', 'Sign in'), field({ name: 'login', label: 'Login name', autocomplete: 'username', autocapitalize: 'none', required: true }), field({ name: 'password', label: 'Password', type: 'password', autocomplete: 'current-password', required: true }), code, err, send);
  document.body.className = 'signin';
  root.replaceChildren(wordmark(), h('main', form));
  form.querySelector('input').focus();
}

const at = () => { const [path, query] = location.hash.slice(1).split('?'), [name, arg] = path.split('/'); return { name, arg, params: Object.fromEntries(new URLSearchParams(query)) }; };
let onScreen = ''; // the data now shown, so live pages are only drawn again when something changed
async function draw({ live = false, moved = false } = {}) {
  const menu = menuOf(), here = at(), page = PAGES[here.name], group = page?.nav ?? here.name, allowed = here.name === 'account' || menu.some(([id]) => id === group);
  if (!page || !allowed) return location.replace(`#${menu[0][0]}`);
  const address = location.hash;
  if (moved) for (const a of document.querySelectorAll('.side nav a')) a.hash === `#${group}` ? (a.setAttribute('aria-current', 'page'), a.scrollIntoView({ block: 'nearest', inline: 'nearest' })) : a.removeAttribute('aria-current');
  if (!live) main.classList.add('loading');
  try {
    const data = await page.load(here), text = JSON.stringify(page.same?.(data) ?? data);
    if (address !== location.hash || (live && text === onScreen)) return; // moved on meanwhile, or nothing new
    onScreen = text;
    title.textContent = page.heading?.(data) ?? page.title;
    document.title = `${title.textContent} · Sahayogi`;
    const open = !moved && document.querySelector('dialog.panel')?.getAttribute('aria-label');
    for (const p of document.querySelectorAll('dialog.panel')) p.close();
    main.replaceChildren(...[page.view(data, here)].flat(Infinity).filter(Boolean));
    if (open) [...main.querySelectorAll('[data-panel]')].find((b) => b.dataset.panel === open)?.click(); // back to the card somebody was working in
    if (moved) scrollTo(0, 0);
    if (moved || (!live && document.activeElement === document.body)) ((!moved && main.querySelector('[data-focus]')) || title).focus({ preventScroll: true });
  } catch (e) {
    if (live || document.body.className === 'signin' || address !== location.hash) return;
    onScreen = '';
    title.textContent = page.title;
    main.replaceChildren(card('This page could not be loaded', h('p', e.message), h('div.acts.left', btn('Try again', () => draw()))));
  } finally { main.classList.remove('loading'); }
}

async function start() {
  try { app.me = await api('/api/me'); } catch { return; } // signedOut() below has shown the sign-in form
  const menu = menuOf();
  document.body.className = 'app';
  root.replaceChildren(h('div.side', wordmark(), app.me.demo && h('p.badge.warn', { title: app.me.demo }, 'Made-up data'), menu.length > 1 && h('nav', { 'aria-label': 'Main' }, menu.map(([id, name]) => h('a', { href: `#${id}` }, icon(id), name))),
    h('div.who', h('a', { href: '#account' }, app.me.name), h('button', { type: 'button', onclick: async () => { await api('/api/logout', {}); app.me = null; signIn(''); } }, 'Sign out'))), h('div.work', h('div.bar', title), main));
  await draw({ moved: true });
}
app.refresh = () => draw();
app.signedOut = () => { const before = app.me; app.me = null; signIn(before ? 'You were signed out. Please sign in again.' : ''); };
addEventListener('hashchange', () => app.me && draw({ moved: true }));
// New payments show up by themselves, unless someone is typing or has a question open.
setInterval(() => { if (app.me && !document.hidden && PAGES[at().name]?.live && !document.querySelector('dialog, [data-busy], details[open]') && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) draw({ live: true }); }, 5000);
start();
