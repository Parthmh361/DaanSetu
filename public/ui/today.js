// The start page: one question at a time, what was done without staff, and one box for everything else.
import { h, api, app, can, btn, answer, link, card, note, field, values, table, inr, plural, day, say } from './ui.js';
import { question, findPerson, bubble } from './question.js';

const MONTHS = () => Array.from({ length: 12 }, (_, i) => { const d = new Date(`${app.me.today.slice(0, 7)}-15T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - i); return [d.toISOString().slice(0, 7), d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })]; });
const personLine = (p) => h('li', link(`#person/${p.id}`, p.name), p.more && h('small', p.more));
let last = null; // what the app said after the last answer
async function done(out) {
  if (out.go) { location.hash = `#${out.go}`; return; }
  last = out.say ? { ...out, at: Date.now() } : null;
  scrollTo(0, 0);
  await app.refresh();
}
const undo = async (ids, text) => { for (const id of ids) await api(`/api/undo/${id}`, {}); await done({ say: text }); };
const said = () => last && Date.now() - last.at < (last.mail ? 600e3 : 60e3) && h('p.done-note.bar', { role: 'status' }, last.say, last.mail && h('a.btn', { href: `mailto:${encodeURIComponent(last.mail.to)}?subject=${encodeURIComponent(last.mail.subject)}&body=${encodeURIComponent(last.mail.text)}` }, 'Open the e-mail'), last.undo && btn('Undo', () => undo(last.undo, 'Taken back. The question is here again.'), 'plainbtn'));

// ---------- The box ----------
function makeBox() {
  const office = can('donors'), money = can('money'), out = h('div.part', { 'aria-live': 'polite' }), text = h('textarea', { rows: 2, id: 'say-it', placeholder: office ? 'cash 500 Ramesh 98200 00000 education' : '32 children came, English class' });
  const files = h('input', { type: 'file', multiple: true, hidden: true, accept: office ? '.xlsx,.csv,.zip,.txt,image/*' : 'image/*', onchange: () => { add([...files.files]); files.value = ''; } });
  const show = (...kids) => out.replaceChildren(...kids.flat(Infinity).filter(Boolean)), clear = () => out.replaceChildren();

  const reply = (r) => [h('p.said', r.say), r.table && table(r.table.heads.map((name, i) => [name, (row) => row[i], i ? 'r num' : '']), r.table.rows), r.people?.length > 0 && h('ul.rows', r.people.map(personLine)), r.more?.go && h('p', link(`#${r.more.go}`, r.more.text)),
    r.notes?.length > 0 && h('details', h('summary', `Show ${plural(r.notes.length, 'remark')}`), h('ul.plain', r.notes.map((n) => h('li', n)))), r.examples && examples(r.examples)];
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

  const box = h('section.card', h('label', { htmlFor: 'say-it' }, office ? 'Ask something, note a cash donation, or add a file' : 'What happened at the centre?'), text, files,
    h('div.acts.left', btn('Send', send, 'pri'), btn(office ? 'Choose a file or photo' : 'Add a photo', () => files.click())),
    note(money ? 'Bank statement, Razorpay list, expense sheet, the exported WhatsApp chat of a centre, or a photo of a payment. You can also drop files anywhere on this page.' : office ? 'The exported WhatsApp chat of a centre, or the payment screenshot of a donor. You can also drop files anywhere on this page.' : 'The number of children, and what they did. Please do not write names of children.'), out, office && examples(app.me.examples));
  text.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send().catch((x) => say(x.message, true)); } };
  return { node: box, add, choose: () => files.click(), who: app.me.login };
}
let box = null; // kept while the page is drawn again, with whatever is typed in it
const here = () => box && /^#?(today)?$/.test(location.hash) && !document.querySelector('dialog');
addEventListener('dragover', (e) => { if (here()) e.preventDefault(); });
addEventListener('drop', (e) => { if (here() && e.dataTransfer.files.length) { e.preventDefault(); box.add([...e.dataTransfer.files]); } });
addEventListener('paste', (e) => { if (here() && e.clipboardData.files.length) { e.preventDefault(); box.add([...e.clipboardData.files]); } });

const doneList = (list) => card('Done without you', note('Since yesterday morning'), list.length ? h('ul.rows', list.map((x) => h('li', x.list?.length ? h('details', h('summary', x.text), h('ul.rows', x.list.map((g) => h('li.bar', h('span', link(`#person/${g.donor}`, g.text), h('small', g.more)), g.undo && btn('Not right', () => undo(g.undo, 'Taken back. It is a question now.')))))) : x.text))) : h('p.empty', 'Nothing yet.'));

// What leaves by itself, with a button that stops it.
const when24 = (at) => new Date(at).toLocaleString('en-IN', { weekday: 'long', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const STATE = (x, phones) => (x.status === 'gone' ? `Sent ${when24(x.at)}${x.left ? `. ${plural(x.left, 'message')} still waiting` : ''}` : x.status === 'stopped' ? 'Stopped' : x.at ? `Goes out ${when24(x.at)}` : x.told ? 'Waits until a phone has received the preview' : phones ? 'The preview goes to your phones next' : 'Waits: no phone for the preview');
function nextUp(d) {
  const { on, phones, list } = d.next, change = async (x, what, text) => { await api(`/api/outgoing/${x.id}/${what}`, {}); await done({ say: text }); };
  if (!on) return card('Going out next', h('p', 'The autopilot is off, so the app asks before it sends anything.'), can('settings') && h('p', link('#settings', 'Turn it on in the settings')));
  const row = (x) => h('li.bar', h('span', `${x.text[0].toUpperCase()}${x.text.slice(1)}`, h('small', STATE(x, phones)), (x.sample || x.photo) && h('details', h('summary', 'See it'), x.photo && h('img.shown', { src: x.photo, alt: 'The photo of the post', loading: 'lazy' }), x.sample && bubble(x.sample)), x.read && h('small', link(`#${x.read}`, 'Read it all'))),
    h('div.acts', x.status !== 'gone' && btn(x.status === 'stopped' ? 'Send it after all' : 'Send now', () => change(x, 'send', 'Sent.'), 'plainbtn'), (x.status === 'waiting' || x.left > 0) && btn('Stop', () => change(x, 'stop', x.status === 'gone' ? 'Stopped. What was still waiting is not sent.' : 'Stopped. It does not go out.'))));
  return card('Going out next', note('You need not do anything. A phone of your team gets a preview, and a day later it goes out.'), !phones && h('p.warnbox', 'Nobody can get the preview yet, so nothing goes out. Add a WhatsApp number to a fundraising person in the settings.'),
    list.length ? h('ul.rows', list.slice(0, 3).map(row)) : h('p.empty', 'Nothing is planned.'), list.length > 3 && h('details', h('summary', `Show ${list.length - 3} more`), h('ul.rows', list.slice(3).map(row))));
}
const worked = (list) => card('What worked', list.length ? h('ul.rows', list.map((t) => h('li', t))) : h('p.empty', 'The first result comes 30 days after a request. One in ten suitable donors is not asked, so you see what asking really brings.'));

export default {
  title: 'Today', live: true,
  same: (d) => [d.cards.map((c) => [c.id, c.text]), d.done.map((x) => x.text), d.problems, d.today, d.worked, d.next && [d.next.on, d.next.phones, d.next.list.map((x) => [x.id, x.text, x.sample, x.status, x.at, x.told, x.left])]], // links to photos change all the time
  load: () => api('/api/today'),
  view(d) {
    if (box?.who !== app.me.login) box = makeBox();
    const [first] = d.cards, office = can('donors');
    return [
      ...d.problems.map((p) => h('p.warnbox', `${p.text} `, p.go && link(`#${p.go}`, 'Open settings'))),
      h('div', { className: office ? 'split' : 'narrow' },
        h('div.view', said(), d.next && nextUp(d), first ? question(first, { step: office && d.next?.on ? `${plural(d.cards.length, 'thing')} only a person can decide` : `${plural(d.cards.length, 'question')} for you`, done, chooseFile: box.choose }) : h('section.card.question', h('h2', { tabIndex: -1, 'data-focus': '' }, office ? 'No open questions.' : 'All done. Thank you!'), note(office ? 'The app goes on by itself. A new question appears here.' : 'Write here when something happens at the centre.')), box.node),
        office && h('div.view', d.today && card('Today so far', h('p.sum', inr(d.today.paise)), note(`from ${plural(d.today.donations, 'donation')}, ${day(app.me.today)}`)), d.next && worked(d.worked), doneList(d.done))),
    ];
  },
};
