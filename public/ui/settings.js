// Everything only the admin changes: connections, causes, people, centres, campaigns, verified answers, child codes.
import { h, api, app, table, btn, act, card, note, badge, inr, count, plural, day, when, phone, field, values, say } from './ui.js';

const ROLE = { admin: 'Admin', fundraising: 'Fundraising', accounts: 'Accounts', coordinator: 'Centre coordinator' };
// What each role gets on WhatsApp, as autopilot.js, staff.js, reports.js and chat.js send it.
const GETS = { admin: 'Previews before anything goes out, suggestions, questions, last week in five lines', fundraising: 'Previews before anything goes out, suggestions, questions', accounts: 'Questions about payments, cash and bills', coordinator: 'Questions about their centre, news about their bills' };
const WA = { connected: ['Connected', 'ok'], scan: ['Waiting for the scan', 'warn'], starting: ['Starting', 'warn'], off: ['Switched off', ''], disconnected: ['Not connected', 'bad'], error: ['Not connected', 'bad'] };
const centre = (value) => ({ name: 'centreId', label: 'Centre', type: 'select', value, options: [['', 'None'], ...app.me.centres.map((c) => [c.id, c.name])] });
const saved = async (work) => { await work; app.me = await api('/api/me'); };
const folded = (title, ...kids) => h('li', h('details', h('summary', title), h('div.view', kids)));

const row = (name, state, ...more) => h('li.bar', h('span', h('b', name), more.length > 0 && h('small', more)), state);
const connections = (s, insta) => card('Connections', h('ul.rows',
  row('WhatsApp', badge(...(WA[s.whatsapp.status] ?? WA.error)), s.whatsapp.number ? `+${s.whatsapp.number}` : s.whatsapp.mode),
  s.whatsapp.qr && h('li', h('p', 'Take the phone with the spare number. Open WhatsApp, Linked devices, Link a device, and scan this:'), h('img.code', { src: s.whatsapp.qr, alt: 'WhatsApp link code' })),
  s.sms && row('Phone that reads the bank’s SMS', s.sms.silent === null ? badge('No signal yet', 'warn') : badge(s.sms.silent > 15 ? 'Silent' : 'Online', s.sms.silent > 15 ? 'bad' : 'ok'), s.sms.lastPing && `Last signal ${when(s.sms.lastPing)}`),
  row('Razorpay', badge(s.razorpay ?? 'Off', s.razorpay === 'Live' ? 'ok' : 'warn'), !s.razorpay && 'Donors pay by UPI QR code'),
  row('AI', badge(s.ai ? 'On' : 'Off', s.ai ? 'ok' : 'warn'), s.ai ? `${count(s.ai.calls)} requests since the last start` : 'Fixed texts are used. Put a Groq key as AI_KEY in the .env file.'),
  row('Instagram', badge(insta?.problem ? 'Problem' : insta ? 'On' : 'Off', insta?.problem ? 'bad' : insta ? 'ok' : 'warn'), insta ? insta.problem ?? `${insta.name ? `@${insta.name}, ` : ''}${plural(insta.posts, 'post')}${insta.at ? `, last read ${when(insta.at)}` : ''}` : 'Put the login of your own account as IG_TOKEN in the .env file.'),
  row('Email', badge(s.email ? 'On' : 'Off', s.email ? 'ok' : 'warn'), 'For donors without WhatsApp'),
  row('Donate page', s.publicUrl ? h('a', { href: s.publicUrl, target: '_blank', rel: 'noopener' }, 'Open') : badge('Not public yet', 'warn'), h('a', { href: '/admin/poster', target: '_blank', rel: 'noopener' }, 'Poster with a QR code'))));

// One switch for everything that leaves without being asked about.
function autopilot(d) {
  const form = h('form.view', { onsubmit: (e) => e.preventDefault() }, field({ name: 'autopilot', type: 'checkbox', label: 'Send reports, messages, requests and posts by itself, a day after your team got the preview', value: d.autopilot, help: 'Off: the app asks you before each one.' }), h('div.acts.left', btn('Save', async () => { const v = values(form); await api('/api/settings', v); say(v.autopilot ? 'The autopilot is on.' : 'The autopilot is off. The app asks from now on.'); }, 'pri')));
  return card('Autopilot', form);
}

function basics(d) {
  const form = h('form.view', { onsubmit: (e) => e.preventDefault() }, h('div.grid2',
    field({ name: 'causes', label: 'Causes, one per line', type: 'textarea', rows: 5, value: d.causes.join('\n'), help: 'Shown on WhatsApp and the donate page. Keep one “needed most” choice.' }),
    field({ name: 'prices', label: 'Examples on the donate page, one per line', type: 'textarea', rows: 5, value: Object.entries(d.prices).map(([c, text]) => `${c}: ${text}`).join('\n'), help: 'The cause, a colon, then what an amount pays for.' }),
    field({ name: 'largeDonation', label: 'From this amount in rupees, a person takes over the chat', type: 'number', min: 1000, value: d.largeDonation }),
    field({ name: 'general', label: 'Yearly fee of a general member, in rupees', type: 'number', min: 0, value: d.memberFee.general }), field({ name: 'life', label: 'Yearly fee of a life member, in rupees', type: 'number', min: 0, value: d.memberFee.life, help: 'Members get a message on 1 March and one reminder. 0 means nobody is asked.' })),
    h('div.acts.left', btn('Save', async () => { const v = values(form); await saved(api('/api/settings', { ...v, causes: v.causes.split('\n'), prices: v.prices.split('\n'), largeDonation: Number(v.largeDonation), memberFee: { general: v.general, life: v.life } })); say('Saved.'); }, 'pri')));
  return folded('Causes, amounts and member fees', form);
}

function heads(d) {
  const form = h('form.view', { onsubmit: (e) => e.preventDefault() }, h('div.grid2', d.heads.map((x) => field({ name: x.code, label: `${x.code} ${x.name}`, type: 'select', value: x.cause ?? '', options: [['', 'Running costs'], ...d.causes.filter((c) => !/needed most/i.test(c)).map((c) => [c, c])] }))),
    h('div.acts.left', btn('Save', async () => { await api('/api/settings', { heads: values(form) }); say('Saved. It counts for sheets you import from now on.'); }, 'pri')));
  return folded('Which donations pay for which budget head', note('The treasurer decides this once. Running costs are paid only from “Where needed most”.'), form);
}

function groups(d) {
  const box = h('div.part', d.groups.length ? h('p', `Read now: ${d.groups.join(', ')}.`) : h('p', 'No group is read.'), h('div.acts.left', btn('Choose the groups', async () => {
    const list = await api('/api/groups');
    if (!list.length) throw new Error('The spare number is in no group yet. Add it to a centre’s group first. Or export the chat in WhatsApp and drop the file on the Today page.');
    const form = h('form.view', { onsubmit: (e) => e.preventDefault() }, list.map((g) => field({ name: g.jid, label: g.name, type: 'select', value: g.read, options: [['', 'Do not read'], ...app.me.centres.map((c) => [c.id, `Read: ${c.name}`]), ['several', 'Read: several centres']] })), h('div.acts.left', btn('Save', async () => { const { on } = await api('/api/groups', { groups: values(form) }); say(on ? `${plural(on, 'group')} will be read from now on. Please tell the members.` : 'No group is read.'); await app.refresh(); }, 'pri')));
    box.replaceChildren(form);
  })));
  return [h('h3', 'WhatsApp groups of the centres'), note('Only groups you choose are read. The app keeps only what happened at the centre and never writes in a group.'), box];
}
function website(d) {
  const r = d.websiteRead, form = h('form.view', { onsubmit: (e) => e.preventDefault() }, field({ name: 'websites', label: 'Websites, one per line', type: 'textarea', rows: 2, value: d.websites.join('\n'), help: 'WordPress sites. The centre pages and the news are read once a day.' }),
    field({ name: 'paperToAI', type: 'checkbox', label: 'Photos of the monthly report on paper may be read by the AI service', help: 'The photo goes to Groq. Ask the centres to cover names and phone numbers first.', value: d.paperToAI }),
    field({ name: 'remindCentres', type: 'checkbox', label: 'Also ask coordinators on WhatsApp when a centre has sent no update for two weeks', value: d.remindCentres }),
    h('div.acts.left', btn('Save', async () => { const v = values(form); await api('/api/settings', { websites: v.websites.split('\n'), remindCentres: v.remindCentres, paperToAI: v.paperToAI }); say('Saved.'); }, 'pri'),
      btn('Read the websites now', async () => { const x = await api('/api/website', {}); app.me = await api('/api/me'); say(x.problems.length ? `Not reached: ${x.problems.join('; ')}` : `Read. ${plural(x.centres, 'centre')}, ${x.added} new, ${x.changed} changed. ${plural(x.posts, 'new post')} with facts.`, x.problems.length > 0); await app.refresh(); })));
  return folded('Where the reports get their facts', h('h3', 'Website'), form, note(r ? `Last read ${when(r.at)}: ${plural(r.centres, 'centre')}, ${plural(r.posts, 'new post')} with facts.${r.problems.length ? ` Not reached: ${r.problems.join('; ')}.` : ''}` : 'Not read yet.'), ...groups(d));
}

const staff = (s) => act({
  title: s ? `Change ${s.name}` : 'Add a staff member', fields: [!s && { name: 'login', label: 'Login name', required: true, autocomplete: 'off', help: 'Small letters and numbers, without spaces' }, { name: 'name', label: 'Name', value: s?.name, required: true }, { name: 'role', label: 'Role', type: 'select', value: s?.role ?? 'coordinator', options: Object.entries(ROLE), help: 'The role decides what they get on WhatsApp. Choose Fundraising for previews before reports go out and for suggestions.' },
    { name: 'phone', label: 'WhatsApp number, where the messages go', type: 'tel', value: s?.phone }, centre(s?.centre_id), { name: 'password', label: s ? 'New password (leave empty to keep the old one)' : 'Password', type: 'password', autocomplete: 'new-password', required: !s, help: `At least 10 characters.${s?.two_step ? ' A new password also switches off the two-step code, for a lost phone.' : ''}` },
    s && { name: 'active', type: 'checkbox', label: 'May sign in', value: s.active }].filter(Boolean),
  run: (v) => api('/api/staff', { ...v, id: s?.id }),
}, 'Saved.');
const editCentre = (c) => act({ title: c ? `Change ${c.name}` : 'Add a centre', fields: [{ name: 'name', label: 'Name', value: c?.name, required: true }, { name: 'city', label: 'City', value: c?.city }, { name: 'code', label: 'Centre code (four digits, as on the expense sheet)', inputmode: 'numeric', maxLength: 4, value: c?.code }, { name: 'children', label: 'Children who learn here', type: 'number', min: 1, max: 9999, value: c?.children }, { name: 'target', label: 'Yearly target in rupees (optional)', inputmode: 'decimal', value: c?.target_paise ? c.target_paise / 100 : '' }], run: (v) => saved(api('/api/centres', { ...v, id: c?.id })) }, 'Saved.');
const campaign = () => act({ title: 'Add a campaign', fields: [{ name: 'name', label: 'Name', required: true }, { name: 'cause', label: 'Cause', type: 'select', options: app.me.causes.map((c) => [c, c]) }, centre(), { name: 'goal', label: 'Goal in rupees', inputmode: 'decimal' }, { name: 'cost', label: 'What it costs, in rupees', inputmode: 'decimal' }, { name: 'starts', label: 'From', type: 'date' }, { name: 'ends', label: 'To', type: 'date' }], run: (v) => api('/api/campaigns', v) }, 'Saved.');
const fact = (f) => act({ title: f ? 'Change this answer' : 'Add an answer', text: 'The WhatsApp chat sends this answer word for word, and only when it is marked as checked.', fields: [{ name: 'question', label: 'Question', value: f?.question, required: true, maxLength: 72 }, { name: 'answer', label: 'Answer', type: 'textarea', value: f?.answer, required: true, maxLength: 600 }, { name: 'source', label: 'Where is this written down?', value: f?.source, required: true, maxLength: 120 }, { name: 'verified', type: 'checkbox', label: 'I checked this against the source', value: !!f?.verified_by }], run: (v) => api('/api/facts', { ...v, id: f?.id }) }, 'Saved.');
const child = (c) => act({ title: c ? `Change ${c.code}` : 'Add a child code', text: 'A first name may be stored only with written consent from a parent or guardian. Donors never see it unless that consent is on record.', fields: [{ name: 'code', label: 'Code', value: c?.code, required: true, readOnly: !!c, placeholder: 'NGP-014' }, { name: 'first_name', label: 'First name (optional)', value: c?.first_name }, centre(c?.centre_id), { name: 'proof', label: 'Where is the consent kept?', placeholder: 'Form 12, blue folder, signed 3 Dec' }], run: (v) => api('/api/children', v) }, 'Saved.');

export default {
  title: 'Settings',
  load: () => api('/api/settings'),
  view: (d) => [
    connections(d.status, d.instagram),
    autopilot(d),
    card('Your team', note('Who may sign in, and what each person gets on WhatsApp.'), table([['Name', (s) => [h('b', s.name), h('small', s.login)]], ['Role', (s) => [ROLE[s.role], h('small', s.centre)]], ['On WhatsApp', (s) => (s.phone ? [h('span.nowrap', phone(s.phone)), h('small', GETS[s.role])] : badge('No number, gets nothing', 'warn'))], ['Two-step code', (s) => (s.two_step ? badge('On', 'ok') : badge('Off', 'warn'))], ['Status', (s) => (s.active ? 'May sign in' : badge('Blocked', 'bad'))], ['', (s) => s.login !== 'admin' && h('div.acts', btn('Change', () => staff(s)))]], d.staff), h('div.acts.left', btn('Add a person', () => staff())), note('The login “admin” is for the setup and has no number here. To get the messages yourself, add yourself as a person. Its password is changed in the .env file.')),
    h('section.card', h('ul.rows.folds', folded('Centres', table([['Name', (c) => [h('b', c.name), c.source_url && h('small', h('a', { href: c.source_url, target: '_blank', rel: 'noopener' }, 'On the website'))]], ['City', (c) => c.city], ['Code', (c) => c.code ?? h('span.mute', 'Not known'), 'num'], ['Children', (c) => (c.children ? count(c.children) : ''), 'r num'], ['Yearly target', (c) => (c.target_paise ? inr(c.target_paise) : 'Not set'), 'r num'], ['', (c) => h('div.acts', btn('Change', () => editCentre(c)))]], d.centres, 'No centres yet. Add the first one: field updates need a centre.'), h('div.acts.left', btn('Add a centre', () => editCentre()))),
    basics(d), website(d), heads(d),
    folded('Campaigns', table([['Name', (c) => h('b', c.name)], ['Cause', (c) => c.cause], ['Centre', (c) => c.centre ?? 'All'], ['Goal', (c) => (c.goal_paise ? inr(c.goal_paise) : 'Not set'), 'r num'], ['Dates', (c) => `${day(c.starts_on)} to ${day(c.ends_on)}`]], d.campaigns, 'No campaigns yet.'), h('div.acts.left', btn('Add a campaign', campaign))),
    folded('Answers the chat may give', note('When a donor asks a question on WhatsApp, only these answers are sent. Everything else goes to a person.'), table([['Question', (f) => [h('b', f.question), h('small', f.answer), h('small', `Source: ${f.source}`)]], ['Checked', (f) => (f.verified_by ? badge(`By ${f.verified_by}`, 'ok') : badge('Not in use', 'warn'))], ['', (f) => h('div.acts', btn('Change', () => fact(f)), btn('Remove', () => act({ title: 'Remove this answer?', text: f.question, ok: 'Remove', run: () => api('/api/facts', { remove: f.id }) }, 'Removed.')))]], d.facts, 'No answers yet. Every question goes to a person.'), h('div.acts.left', btn('Add an answer', () => fact()))),
    folded('Children', note('Only for sponsorships and for keeping names out of reports.'), table([['Code', (c) => h('b', c.code)], ['Centre', (c) => c.centre], ['First name', (c) => c.first_name ?? 'Not stored'], ['Consent for name and photo', (c) => (c.consent ? badge('On file', 'ok') : badge('None', 'warn'))], ['', (c) => h('div.acts', btn('Change', () => child(c)))]], d.children, 'No child codes yet.'), h('div.acts.left', btn('Add a child code', () => child()))),
    folded('Log of the last 100 changes', table([['When', (a) => when(a.at), 'nowrap'], ['Who', (a) => a.actor], ['What', (a) => a.action], ['Entry', (a) => a.target]], d.audit)))),
  ],
};
