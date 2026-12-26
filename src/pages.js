// Pages donors open without signing in: what one donation did, and what all donations were used for. They never show a name or the amount of a single donation.
import { get, DEMO } from './db.js';
import { inr, TOKEN_RE } from './payments.js';
import { donationState, start, usualDays } from './ledger.js';
import { approvedMonths, monthName, dayName, purpose, supported, list } from './notice.js';

const ORG = process.env.ORG_NAME || 'UPAY';
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const shell = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/style.css"></head>
<body><main class="receipt">${DEMO ? `<p class="status">${DEMO}</p>` : ''}<div class="paper">${body}</div></main></body></html>`;
const RULE = `<h2>How we count</h2><p>All donations go into one bank account. In each fund the oldest donation is used first. Money given for one cause or centre never pays for another, and running costs are paid only from donations for where it is needed most. That is why we say what a donation supported, not what each rupee bought.</p>`;

const STATE = { used: ['ok', 'Used'], part: ['ok', 'Partly used'], waiting: ['warn', 'Waiting'], unknown: ['warn', 'Waiting'], pending: ['warn', 'On its way'], kept: ['', 'Kept'], before: ['', 'Before this list'], refunded: ['bad', 'Refunded'], void: ['bad', 'Corrected'] };
function told(s) {
  const days = s.state === 'waiting' ? usualDays(s.wish) : null;
  return {
    used: `This donation has been used. It supported ${supported(s)}.`, part: `${Math.max(1, Math.floor((s.used / s.paise) * 100))}% of this donation has been used so far. It supported ${supported(s)}. The rest is waiting.`,
    waiting: `This donation is waiting. The donations that came before it are used first.${days === null ? '' : ` In this fund it usually takes about ${days < 2 ? 'a day' : `${days} days`} from a donation to its use.`} This page changes by itself.`,
    unknown: 'This donation is waiting. Our team is checking which fund it belongs to.', pending: 'This donation is waiting for the bank entry.', kept: 'This donation was made to be kept or for a special purpose such as membership, so it is not part of this list.',
    before: `This list starts with donations received from ${dayName(start())}. This one came earlier, so we cannot show it here.`, refunded: 'This donation was refunded, so it was not used.', void: 'This entry was corrected by our team. Please contact us if you have a question.',
  }[s.state];
}
export function donationPage(token) {
  const id = TOKEN_RE.test(token) && get('SELECT id FROM donation WHERE view_token = ?', token)?.id, s = id && donationState(id);
  if (!s) return null;
  const [kind, word] = STATE[s.state], places = new Map();
  for (const p of s.parts) { const key = `${p.month}|${p.centre}`; (places.get(key) ?? places.set(key, { ...p, labels: [] }).get(key)).labels.push(p.label); }
  const where = (p) => (!p.centre ? `The work of ${esc(ORG)}` : `${p.source_url ? `<a href="${esc(p.source_url)}" rel="noopener">${esc(p.centre)}</a>` : esc(p.centre)}${p.children ? `<br><small class="mute">${p.children.toLocaleString('en-IN')} children learn here</small>` : ''}`);
  return shell(`Your donation to ${ORG}`, `<div class="top"><div><h1>Your donation to ${esc(ORG)}</h1><p class="mute">Given on ${esc(dayName(s.day))} ${esc(purpose(s))}</p></div><span class="badge ${kind}">${word}</span></div>
<p class="lead">${esc(told(s))}</p>
${[...Map.groupBy(places.values(), (p) => p.month)].map(([month, rows]) => `<h2>${esc(monthName(month))}</h2><table><thead><tr><th scope="col">Where</th><th scope="col">What for</th></tr></thead><tbody>${rows.map((p) => `<tr><td>${where(p)}</td><td>${esc(list(p.labels))}</td></tr>`).join('')}</tbody></table>`).join('')}
${s.others > 0 ? `<p>${s.others === 1 ? 'One other donor' : `${s.others.toLocaleString('en-IN')} other donors`} helped to pay for the same things.</p>` : ''}
${RULE}<p><a href="/funds">See what all donations were used for</a>, or <a href="/">make another donation</a>.</p>`);
}

export function fundsPage() {
  const months = approvedMonths(), row = (name, paise, more) => `<tr><th scope="row">${esc(name)}${more ? `<br><small class="mute">${esc(more)}</small>` : ''}</th><td class="num">${inr(Math.round(paise / 100) * 100)}</td></tr>`;
  return shell(`What donations to ${ORG} were used for`, `<div class="top"><div><h1>What donations were used for</h1><p class="mute">${esc(ORG)}, month by month since ${esc(dayName(start()))}</p></div></div>
${months.length ? '' : '<p class="lead">The first list is being prepared. Please come back soon.</p>'}
${months.map(({ month, facts: f }, i) => `<details${i ? '' : ' open'}><summary><h2>${esc(monthName(month))}: ${inr(Math.round(f.paise / 100) * 100)}</h2></summary>
<p>${f.donors ? `Donations from ${f.donors.toLocaleString('en-IN')} ${f.donors === 1 ? 'donor' : 'donors'} were used in this month.` : 'This was paid from money received earlier.'}</p>
<table>${f.causes.map((c) => row(c.name, c.paise, list(c.labels.map((l) => l.name)))).join('')}</table>
<h3>By centre</h3><table>${f.centres.map((c) => row(c.name, c.paise)).join('')}</table></details>`).join('')}
${RULE}<p><a href="/">Make a donation</a></p>`);
}
// One line for the receipt.
export const donationLine = (id) => ({ used: 'Used', part: 'Partly used', waiting: 'Waiting to be used', unknown: 'Waiting to be used' })[donationState(id)?.state] ?? null;
