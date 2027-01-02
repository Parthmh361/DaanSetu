// The start page: today's money, one question at a time, one box for everything else, and what goes on without staff.
import { h, api, app, can, btn, answer, link, card, note, field, values, table, badge, icon, glyph, tile, panel, filter, inr, count, plural, pct, day, say } from './ui.js';
import { question, findPerson, bubble, kindOf } from './question.js';

const MONTHS = () => Array.from({ length: 12 }, (_, i) => { const d = new Date(`${app.me.today.slice(0, 7)}-15T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - i); return [d.toISOString().slice(0, 7), d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })]; });
const personLine = (p) => h('li', link(`#person/${p.id}`, p.name), p.more && h('small', p.more));
let last = null, chosen = null; // what the app said after the last answer, and the question somebody picked from the list
async function done(out) {
  chosen = null;
  if (out.go) { location.hash = `#${out.go}`; return; }
  last = out.say ? { ...out, at: Date.now() } : null;
  scrollTo(0, 0);
  await app.refresh();
}
const undo = async (ids, text) => { for (const id of ids) await api(`/api/undo/${id}`, {}); await done({ say: text }); };
const said = () => last && Date.now() - last.at < (last.mail ? 600e3 : 60e3) && h('p.done-note.bar', { role: 'status' }, last.say, last.mail && h('a.btn', { href: `mailto:${encodeURIComponent(last.mail.to)}?subject=${encodeURIComponent(last.mail.subject)}&body=${encodeURIComponent(last.mail.text)}` }, 'Open the e-mail'), last.undo && btn('Undo', () => undo(last.undo, 'Taken back. The question is here again.'), 'plainbtn'));

// ---------- The box ----------
function makeBox() {
  const office = can('donors'), money = can('money'), out = h('div.part', { 'aria-live': 'polite' }), text = h('textarea', { rows: 1, id: 'say-it', placeholder: office ? 'cash 500 Ramesh 98200 00000 education' : '32 children came, English class' });
  const files = h('input', { type: 'file', multiple: true, hidden: true, accept: office ? '.xlsx,.csv,.zip,.txt,image/*' : 'image/*', onchange: () => { add([...files.files]); files.value = ''; } });
  const show = (...kids) => out.replaceChildren(...kids.flat(Infinity).filter(Boolean)), clear = () => out.replaceChildren();

  const reply = (r) => [h('p.said', r.say), r.table && table(r.table.heads.map((name, i) => [name, (row) => row[i], i ? 'r num' : '']), r.table.rows), r.people?.length > 0 && h('ul.rows', r.people.map(personLine)), r.more?.go && h('p', link(`#${r.more.go}`, r.more.text)),
    r.notes?.length > 0 && h('p', btn(`Show ${plural(r.notes.length, 'remark')}`, () => { panel('Remarks', h('ul.plain', r.notes.map((n) => h('li', n)))); }, 'plainbtn')), r.examples && examples(r.examples)];
  const examples = (list) => h('div.chips', list.map((x) => btn(x, () => { text.value = x; return send(); })));

  // What was read from "cash 500 Ramesh". Only what is missing is asked for; "Change" opens the rest.
  function cash(c, all = false) {
    const fields = [['amount', 'Amount in rupees', { inputmode: 'decimal' }], ['name', 'Name of the donor'], ['phone', 'WhatsApp number, for the slip and the receipt', { type: 'tel' }], ['cause', 'For', { type: 'select', options: [['', 'Not said: we ask the donor'], ...app.me.causes.map((x) => [x, x])] }],
      ['centre', 'Centre', { type: 'select', options: [['', 'Not said'], ...app.me.centres.map((x) => [x.name, x.name])] }], ['collected', 'Who has the money now?']].filter(([k]) => all || !c[k] && (k === 'name' || k === 'phone'));
    const form = h('form.part', { onsubmit: (e) => { e.preventDefault(); form.querySelector('button').click(); } }, !all && h('p', h('b', `${inr(c.amount * 100)} ${c.method === 'cheque' ? 'by cheque' : 'in cash'}`), [c.name && ` from ${c.name}`, c.phone && `, +${c.phone}`, c.cause && `, for ${c.cause}`, c.centre && `, ${c.centre}`, `. ${c.collected} has the money.`].filter(Boolean).join('')),
      fields.map(([name, label, more]) => field({ name, label, value: c[name], ...more })), h('div.acts.left', btn('Save', () => save({ ...c, ...values(form) }), 'pri'), !all && btn('Change', () => cash({ ...c, ...values(form) }, true)), btn('Cancel', clear, 'plainbtn')));
    show(form);
  }
  async function save(c) {
    const r = await api('/api/cash', c);
    if (r.again) return show(h('p', r.say), h('div.answers', answer('Yes, a second donation', null, () => save({ ...c, second: true })), answer('No, the same one', null, clear)));
    text.value = '';
    clear();
    await done(r);
  }

  async function send() {
    if (!text.value.trim()) { text.focus(); return; }
    const r = await api('/api/say', { text: text.value });
    if (r.cash) return cash(r.cash);
    if (office) return show(reply(r));
    text.value = '';
    await done(r);
  }

  // A file is sent again with the answer when the server asks something about it.
  const askAbout = (e, name) => new Promise((pick) => {
    const choose = (list) => h('div.answers', list.map(([label, value]) => answer(label, null, () => pick(value)))), select = (key, options) => { const f = field({ name: key, label: key === 'month' ? 'Month' : 'Centre', type: 'select', options }); return h('div.part', f, btn('OK', () => pick({ [key]: f.querySelector('select').value }), 'pri')); };
    show(h('p', h('b', name)), h('p', e.message), e.ask === 'person' ? findPerson({ name: e.guess, pick: ({ donorId, ...b }) => pick(donorId ? { donor: donorId } : b) })
      : e.ask === 'consent' ? choose([['No child can be recognised', { consent: 'no child shown' }], ['Yes, and the parents agreed in writing', { consent: 'recorded' }], ['Yes, but there is no written consent', { consent: 'refused' }], ...(e.paper ? [['It is our monthly report on paper', { kind: 'paper' }]] : [])])
        : e.ask === 'kind' ? choose([['The monthly report of a centre, on paper', { kind: 'paper' }], ['A payment. I will take a better picture', null]])
        : e.ask === 'group' ? select('centre', [...app.me.centres.map((c) => [c.id, c.name]), ['several', 'Several centres: the messages name them']])
        : e.ask === 'source' ? choose([['Money that came in', { source: 'bank' }], ['Money that was spent', { source: 'expense' }]])
        : e.ask === 'unit' ? choose([['Rupees: 500 means ₹500', { unit: 'rupees' }], ['Paise: 50000 means ₹500', { unit: 'paise' }]]) : select(e.ask, e.ask === 'month' ? MONTHS() : app.me.centres.map((c) => [c.id, c.name])), h('p', btn('Leave this file out', () => pick(null), 'plainbtn')));
  });
  async function sendFile(f, more = {}) {
    show(h('p', `Reading ${f.name}…`));
    try { return await api(`/api/drop?${new URLSearchParams({ file: f.name, ...more })}`, f, f.type || 'application/octet-stream'); } catch (e) {
      if (!e.ask) throw e;
      const extra = await askAbout(e, f.name);
      return extra && sendFile(f, { ...more, ...extra });
    }
  }
  async function add(list) {
    const results = [];
    for (const f of list) {
      try { const r = await sendFile(f); if (r) results.push([list.length > 1 && h('h3', f.name), reply(r)]); } catch (e) { results.push(h('p.err', { role: 'alert' }, `${f.name}: ${e.message}`)); }
    }
    show(results);
    await app.refresh();
  }

  const files4 = money ? [['rupee', 'Bank statement or Razorpay list', 'Payments find their donors'], ['chart', 'Expense sheet', 'Shows donors what was paid for'], ['chat', 'Exported chat of a centre', 'Facts for the next report'], ['image', 'Photo of a payment', 'Amount and number are read']] : [['chat', 'Exported chat of a centre', 'Facts for the next report'], ['image', 'Payment screenshot of a donor', 'Amount and number are read']];
  const helpMe = () => { const p = panel('What you can ask or add', h('h3', 'Ask'), h('div.chips', app.me.examples.map((x) => btn(x, () => { p.close(); text.value = x; return send(); }))), h('h3', 'Add a file'), h('ul.rows', files4.map(([pic, name, more]) => h('li.line', glyph(pic), h('span.what', h('b', name), h('small', more))))), note('You can also drop files anywhere on the Today page.')); };
  const box = h('section.card', h('div.bar', h('label', { htmlFor: 'say-it' }, office ? 'Ask, note cash, or add a file' : 'What happened at the centre?'), office && btn([icon('help'), 'What can I ask?'], helpMe, 'plainbtn')), h('div.saybox', text, btn([icon('send'), 'Send'], send, 'pri'), btn([icon('upload'), office ? 'File' : 'Photo'], () => files.click())), files, out,
    office ? examples(app.me.examples.slice(0, 3)) : note('The number of children, and what they did. Please do not write names of children.'));
  text.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send().catch((x) => say(x.message, true)); } };
  return { node: box, add, choose: () => files.click(), who: app.me.login };
}
let box = null; // kept while the page is drawn again, with whatever is typed in it
const here = () => box && /^#?(today)?$/.test(location.hash) && !document.querySelector('dialog');
addEventListener('dragover', (e) => { if (here()) e.preventDefault(); });
addEventListener('drop', (e) => { if (here() && e.dataTransfer.files.length) { e.preventDefault(); box.add([...e.dataTransfer.files]); } });
addEventListener('paste', (e) => { if (here() && e.clipboardData.files.length) { e.preventDefault(); box.add([...e.clipboardData.files]); } });

// What the app did alone: a number and a few words each. A tap shows the single donations.
const WORK = [[/payment/, 'rupee'], [/receipt/, 'reports'], [/reminder/, 'bell'], [/answer/, 'chat'], [/fact/, 'school'], [/post/, 'image'], [/report/, 'reports'], [/bill/, 'cash'], [/birthday|wish/, 'cake']];
const single = (g) => h('li.bar', h('span', link(`#person/${g.donor}`, g.text), h('small', g.more)), g.undo && btn('Not right', () => undo(g.undo, 'Taken back. It is a question now.')));
function doneStrip(list) {
  const cell = (x) => {
    const [, n, words] = x.text.match(/^([\d,]+) (.+)$/) ?? [null, null, x.text], inside = [icon(WORK.find(([re]) => re.test(x.text))?.[1] ?? 'check'), n && h('b.num', n), h('span', words)];
    return x.list?.length ? h('button.did', { type: 'button', onclick: () => panel(x.text, h('ul.rows', x.list.map(single))) }, inside) : h('div.did', inside);
  };
  return list.length > 0 && h('section.card.alone', h('h2', 'Done without you since yesterday'), h('div.dids', list.map(cell)));
}

// What leaves by itself, with a button that stops it.
const when24 = (at) => new Date(at).toLocaleString('en-IN', { weekday: 'long', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const STATE = (x, phones) => (x.status === 'gone' ? `Sent ${when24(x.at)}${x.left ? `. ${plural(x.left, 'message')} still waiting` : ''}` : x.status === 'stopped' ? 'Stopped' : x.at ? `Goes out ${when24(x.at)}` : x.told ? 'Waits until a phone has received the preview' : phones ? 'The preview goes to your phones next' : 'Waits: no phone for the preview');
const SENDS = [[/post/, 'image'], [/birthday/, 'cake'], [/report/, 'reports'], [/request/, 'heart']];
function nextUp(d) {
  const { on, phones, list } = d.next, change = async (x, what, text) => { await api(`/api/outgoing/${x.id}/${what}`, {}); await done({ say: text }); };
  if (!on) return card('Going out next', h('p', 'The autopilot is off, so the app asks before it sends anything.'), can('settings') && h('p', link('#settings', 'Turn it on in the settings')));
  const name = (x) => `${x.text[0].toUpperCase()}${x.text.slice(1)}`;
  const see = (x) => panel(name(x).split(':')[0], h('p.mute', STATE(x, phones)), x.photo && h('img.shown', { src: x.photo, alt: 'The photo of the post' }), x.sample && bubble(x.sample), x.read && h('p', link(`#${x.read}`, 'Read it all')), acts(x));
  const acts = (x) => h('div.acts.left', x.status !== 'gone' && btn(x.status === 'stopped' ? 'Send it after all' : 'Send now', () => change(x, 'send', 'Sent.')), (x.status === 'waiting' || x.left > 0) && btn('Stop', () => change(x, 'stop', x.status === 'gone' ? 'Stopped. What was still waiting is not sent.' : 'Stopped. It does not go out.')));
  const one = (x) => h('article.leaves', h('button.look', { type: 'button', onclick: () => see(x) }, x.photo ? h('img', { src: x.photo, alt: '', loading: 'lazy' }) : glyph(SENDS.find(([re]) => re.test(x.text))?.[1] ?? 'send'), h('b', name(x)), h('small', STATE(x, phones))), acts(x));
  return h('section.card', h('div.bar', h('h2', 'Going out next'), list.length > 3 && btn(`See all ${list.length}`, () => { panel('Going out next', h('div.leaving', list.map(one))); }, 'plainbtn')), !phones && h('p.warnbox', 'Nobody can get the preview yet, so nothing goes out. Add a WhatsApp number to a fundraising person in the settings.'),
    list.length ? h('div.leaving', list.slice(0, 3).map(one)) : h('p.empty', 'Nothing is planned.'));
}
// What could bring money next, one kind at a time. An open question is answered on the left; the rest opens on its own page.
const SUGGEST = [['funds', 'Funds', 'funds'], ['days', 'Event days', 'today'], ['donors', 'Donors', 'people']];
let kind = null;
function suggested(s) {
  const some = SUGGEST.filter(([k]) => s[k].length), out = h('div.part');
  const open = (x, pic) => { const p = panel('Suggestion', h('div.asked', glyph(pic), h('h3', x.text)), x.more && h('p', x.more), h('div.acts.left', x.card && btn('Decide', () => { p.close(); return choose(x.card); }, 'pri'), x.go && btn('Open', () => { p.close(); location.hash = `#${x.go}`; }, 'pri'))); };
  const show = (k) => { kind = k; const [, , pic] = SUGGEST.find(([x]) => x === k); out.replaceChildren(...s[k].map((x) => tile(x.card ? kindOf(x.card) : pic, x.text, null, () => open(x, pic)))); };
  if (some.length) show(some.some(([k]) => k === kind) ? kind : some[0][0]);
  return h('section.card.ideas', h('h2', 'Ideas to raise more'), some.length ? [filter('Kind of idea', some.map(([k, name]) => [k, name, s[k].length]), kind, show), out] : h('p.empty', 'Nothing now. The app looks for new ones every day.'));
}
// Two bars for each kind of request: who was asked, and the one in ten who was not. All bars share one scale.
const VERDICT = { works: ['Asking works', 'ok'], no: ['Stopped: it brings next to nothing'], unknown: ['Not known yet: it could be luck'] };
function worked({ asked, posts }) {
  const most = Math.max(...asked.flatMap((k) => k.groups?.map((g) => g.share) ?? []), 0.01), line = (name, g, cls) => h('div.hbar', h('span', name, h('small', plural(g.n, 'person', 'people'))), h('span.track', h('i', { className: cls, style: `width:${(g.share / most) * 100}%` })), h('b.num', pct(g.share, 1)));
  return card('What worked', asked.some((k) => k.groups) && note('Who gave within 30 days'), asked.length + posts.length ? h('ul.rows', asked.map((k) => h('li.part', h('div.bar', h('b', k.name), k.groups && badge(...VERDICT[k.verdict])), k.groups ? [line('Asked', k.groups[0], ''), line('Not asked', k.groups[1], 'soft')] : h('small', 'The first result comes 30 days after the request.'))), posts.map((t) => h('li', t))) : h('p.empty', 'The first result comes 30 days after a request. One in ten suitable donors is not asked, so you see what asking really brings.'));
}

// Today's money, and the last 14 days as bars. Each bar says its numbers to a mouse, a finger and a screen reader.
function pulse(d) {
  const most = Math.max(...d.days.map((x) => x.paise), 1), name = (x) => `${day(x.day).replace(/ \d{4}$/, '')}: ${inr(x.paise)}, ${plural(x.donations, 'donation')}`;
  return h('section.card.pulse', h('div', h('h2', 'Came in today'), h('p.sum.num', inr(d.today.paise)), note(`from ${plural(d.today.donations, 'donation')}`)),
    h('div', h('ol.days', { 'aria-label': 'Donations of the last 14 days' }, d.days.map((x, i) => h('li', { tabIndex: 0, 'data-tip': name(x), 'aria-label': name(x), className: i === d.days.length - 1 ? 'now' : '' }, h('i', { style: `height:${Math.max((x.paise / most) * 100, 2)}%` })))), h('p.ends', h('span', day(d.days[0].day).replace(/ \d{4}$/, '')), h('span', 'Today'))));
}
const choose = async (id) => { chosen = id; await app.refresh(); document.querySelector('.question')?.scrollIntoView({ block: 'nearest' }); };
// The other questions as small cards, so that staff can take them in any order.
const small = (c, then) => h('button.mini', { type: 'button', onclick: then }, glyph(kindOf(c.id)), h('span', c.text));
function queue(cards, first) {
  const others = cards.filter((c) => c !== first), all = () => { const p = panel(`${count(others.length)} more questions`, h('div.minis.tall', others.map((c) => small(c, () => { p.close(); choose(c.id); })))); };
  return others.length > 0 && h('div.queue', h('div.minis', others.slice(0, 3).map((c) => small(c, () => choose(c.id)))), others.length > 3 && btn(`See all ${count(others.length)}`, all, 'plainbtn'));
}

export default {
  title: 'Today', live: true,
  same: (d) => [d.cards.map((c) => [c.id, c.text]), d.done.map((x) => x.text), d.problems, d.today, d.worked, d.suggestions, d.days, d.next && [d.next.on, d.next.phones, d.next.list.map((x) => [x.id, x.text, x.sample, x.status, x.at, x.told, x.left])]], // links to photos change all the time
  load: () => api('/api/today'),
  view(d) {
    if (box?.who !== app.me.login) box = makeBox();
    const first = d.cards.find((c) => c.id === chosen) ?? d.cards[0], office = can('donors');
    return [
      ...d.problems.map((p) => h('p.warnbox', `${p.text} `, p.go && link(`#${p.go}`, 'Open settings'))),
      d.today && pulse(d),
      office && doneStrip(d.done),
      h('div', { className: office ? 'split' : 'narrow' },
        h('div.view', said(), first ? question(first, { step: office && d.next?.on ? `${plural(d.cards.length, 'thing')} only a person can decide` : `${plural(d.cards.length, 'question')} for you`, done, chooseFile: box.choose, queue: queue(d.cards, first) }) : h('section.card.question', h('div.asked', glyph('done'), h('h2', { tabIndex: -1, 'data-focus': '' }, office ? 'No open questions.' : 'All done. Thank you!')), note(office ? 'The app goes on by itself. A new question appears here.' : 'Write here when something happens at the centre.')), box.node, d.next && nextUp(d)),
        office && h('div.view', d.suggestions && suggested(d.suggestions), d.worked && worked(d.worked))),
    ];
  },
};
