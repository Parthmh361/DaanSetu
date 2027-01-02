// Pages donors open without signing in: what one donation did, and what all donations were used for. They never show a name or the amount of a single donation.
import { saveBirthday } from './birthdays.js';
import { get, run, audit, DEMO } from './db.js';
import { inr, clean, sealedPan, TOKEN_RE, UserError } from './payments.js';
import { canStorePan } from './secure.js';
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
// The tax certificate needs a PAN and an address. The link came to the donor's own phone or email. What is saved already is neither shown nor replaced here.
function openTax(token) {
  const d = process.env.ORG_80G_NO && canStorePan() && TOKEN_RE.test(token) && get(`SELECT r.id, r.name, r.address FROM donation g JOIN donor d ON d.id = g.donor_id JOIN donor r ON r.id = coalesce(d.merged_into, d.id)
    WHERE g.view_token = ? AND g.status = 'received' AND g.channel != 'platform' AND r.pan_enc IS NULL AND coalesce(r.phone, r.email, r.jid, r.wa_user_id) IS NOT NULL AND NOT EXISTS (SELECT 1 FROM intent WHERE id = g.intent_id AND donor_pan IS NOT NULL)`, token);
  return d || null;
}
export function saveTax(token, b) {
  const d = openTax(token), pan = sealedPan(b.pan), address = clean(b.address, 300) ?? d?.address, name = d?.name ?? clean(b.name);
  if (!d) throw new UserError('This is saved already, or the link is not known.');
  if (!pan || !address || !name) throw new UserError(`Please enter your ${!pan ? 'PAN' : !name ? 'name' : 'address'}.`);
  run('UPDATE donor SET pan_enc = ?, address = ?, name = ? WHERE id = ?', pan, address, name, d.id);
  audit('donor', 'pan.saved', `donor:${d.id}`);
}
// The button of a form on this page, and what it does: the form gives way to a thank-you.
const ending = (id) => `<p class="err" id="${id}-err" role="alert"></p><button class="btn pri">Save</button></form>
<script>document.getElementById('${id}').onsubmit=async(e)=>{e.preventDefault();const f=e.target,err=document.getElementById('${id}-err');err.textContent='';
try{const r=await fetch('/api/donation/'+location.pathname.split('/').pop()+'/${id}',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(f)))}),d=await r.json();
if(!r.ok)err.textContent=d.error;else{const p=document.createElement('p');p.className='done-note';p.setAttribute('role','status');p.textContent='Saved. Thank you.';f.replaceWith(p)}}catch{err.textContent='No connection. Please try again.'}}</script>`;
const taxForm = (d) => `<h2>Your tax certificate</h2><p>It needs your PAN${d.address ? '' : ' and your address'}. Only our accounts team can open the PAN.</p>
<form id="tax" novalidate>${[!d.name && ['name', 'Name as on the PAN card', 100, 'name'], ['pan', 'PAN', 10, 'off'], !d.address && ['address', 'Address', 300, 'street-address']].filter(Boolean).map(([id, label, max, fill]) => `<div class="field"><label for="${id}">${label}</label><input id="${id}" name="${id}" maxlength="${max}" autocomplete="${fill}"${id === 'pan' ? ' placeholder="ABCDE1234F" autocapitalize="characters"' : ''}></div>`).join('')}
${ending('tax')}`;

// Asked only of a person, on their own page. What is saved is not shown there.
const openBirthday = (token) => (TOKEN_RE.test(token) && get(`SELECT r.id FROM donation g JOIN donor d ON d.id = g.donor_id JOIN donor r ON r.id = coalesce(d.merged_into, d.id)
    WHERE g.view_token = ? AND g.status = 'received' AND g.channel != 'platform' AND r.type = 'individual' AND r.anonymous = 0 AND r.birthday IS NULL AND r.opted_out_at IS NULL AND coalesce(r.phone, r.email, r.jid, r.wa_user_id) IS NOT NULL`, token)) || null;
export function saveOwnBirthday(token, b) {
  const d = openBirthday(token);
  if (!d) throw new UserError('This is saved already, or the link is not known.');
  saveBirthday(d.id, b.birthday);
}
const birthdayForm = `<h2>Your birthday, if you like</h2><p>We use it to send you our wishes on that day, sometimes with an invitation to give, and to see which age groups support which work. We do not share it, and you can ask us to delete it at any time.</p>
<form id="birthday" novalidate><div class="field"><label for="born">Date of birth</label><input id="born" name="birthday" type="date" autocomplete="bday"></div>
${ending('birthday')}`;

export function donationPage(token) {
  const id = TOKEN_RE.test(token) && get('SELECT id FROM donation WHERE view_token = ?', token)?.id, s = id && donationState(id);
  if (!s) return null;
  const [kind, word] = STATE[s.state], places = new Map();
  for (const p of s.parts) { const key = `${p.month}|${p.centre}`; (places.get(key) ?? places.set(key, { ...p, labels: [] }).get(key)).labels.push(p.label); }
  const where = (p) => (!p.centre ? `The work of ${esc(ORG)}` : `${p.source_url ? `<a href="${esc(p.source_url)}" rel="noopener">${esc(p.centre)}</a>` : esc(p.centre)}${p.children ? `<br><small class="mute">${p.children.toLocaleString('en-IN')} children learn here</small>` : ''}`);
  return shell(`Your donation to ${ORG}`, `<div class="top"><div><h1>Your donation to ${esc(ORG)}</h1><p class="mute">Given on ${esc(dayName(s.day))} ${esc(purpose(s))}</p></div><span class="badge ${kind}">${word}</span></div>
<p class="lead">${esc(told(s))}</p>${openTax(token) ? taxForm(openTax(token)) : ''}
${[...Map.groupBy(places.values(), (p) => p.month)].map(([month, rows]) => `<h2>${esc(monthName(month))}</h2><table><thead><tr><th scope="col">Where</th><th scope="col">What for</th></tr></thead><tbody>${rows.map((p) => `<tr><td>${where(p)}</td><td>${esc(list(p.labels))}</td></tr>`).join('')}</tbody></table>`).join('')}
${s.others > 0 ? `<p>${s.others === 1 ? 'One other donor' : `${s.others.toLocaleString('en-IN')} other donors`} helped to pay for the same things.</p>` : ''}
${openBirthday(token) ? birthdayForm : ''}
${RULE}<p><a href="/funds">See what all donations were used for</a>, or <a href="/donate">make another donation</a>.</p>`);
}

// One month at a time, the newest first.
export function fundsPage(chosen) {
  const months = approvedMonths(), shown = months.find((m) => m.month === chosen) ?? months[0], rupees = (paise) => inr(Math.round(paise / 100) * 100);
  const bars = (rows) => { const most = Math.max(...rows.map((r) => r.paise), 1); return `<ul>${rows.map((r) => `<li><div class="bar"><span><b>${esc(r.name)}</b>${r.labels ? ` <small>${esc(list(r.labels.map((l) => l.name)))}</small>` : ''}</span><b class="num">${rupees(r.paise)}</b></div><span class="track"><i style="width:${Math.max((r.paise / most) * 100, 1).toFixed(1)}%"></i></span></li>`).join('')}</ul>`; };
  return shell(`What donations to ${ORG} were used for`, `<div class="top"><div><h1>What donations were used for</h1><p class="mute">${esc(ORG)}, month by month since ${esc(dayName(start()))}</p></div></div>
${months.length ? `<nav class="chips filter" aria-label="Months">${months.map(({ month }) => `<a class="btn" href="/funds?month=${month}"${month === shown.month ? ' aria-current="page"' : ''}>${esc(monthName(month))}</a>`).join('')}</nav>` : '<p class="lead">The first list is being prepared. Please come back soon.</p>'}
${[shown].filter(Boolean).map(({ month, facts: f }) => `<section class="month"><span class="sum num">${rupees(f.paise)}</span><h2>${esc(monthName(month))}</h2>
<p>${f.donors ? `Donations from ${f.donors.toLocaleString('en-IN')} ${f.donors === 1 ? 'donor' : 'donors'} were used in this month.` : 'This was paid from money received earlier.'}</p>
${bars(f.causes)}
<h3>By centre</h3>${bars(f.centres)}</section>`).join('')}
${RULE}<p><a href="/donate">Make a donation</a></p>`);
}
// One line for the receipt.
export const donationLine = (id) => ({ used: 'Used', part: 'Partly used', waiting: 'Waiting to be used', unknown: 'Waiting to be used' })[donationState(id)?.state] ?? null;
