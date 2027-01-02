// Staff on WhatsApp: the same questions and the same box as on the Today page, answered with a number.
import { all, setting, saveSetting, istDay } from './db.js';
import { can } from './auth.js';
import { inr, normalPhone, UserError } from './payments.js';
import { readDate } from './text.js';
import { centreReader, readMonth } from './ledger.js';
import { reply, tapped, save, site } from './chat.js';
import { transport, cloudOn } from './whatsapp.js';
import { tellStaff } from './outbox.js';
import { cards, answer, person, takeBack } from './cards.js';
import { say, saveCash, drop } from './box.js';
import { searchPeople } from './people.js';
import { proposal } from './documents.js';
import { week } from './ask.js';
import { ideasInShort } from './suggest.js';
import { stopByText } from './autopilot.js';
import { claimSays } from './claims.js';

const opt = (id, title, more) => ({ id, title, more }), lines = (...x) => x.flat().filter(Boolean).join('\n'), parts = (...x) => x.filter(Boolean).join('\n\n');
// A photo from a centre is not sent round once more: it is looked at in the app. One that is public already comes with its address. An id with "|" could not be told apart in an answer.
const mine = (staff) => cards(staff).filter((c) => (!c.photo || c.url) && !c.id.includes('|'));
const page = (go) => (site() ? `Please open it here: ${site()}/admin#${go}` : 'Please open the app on the computer for this.');

// ---------- Questions ----------
// The question's own id is part of every button, so an old button can never answer a newer question.
async function show(c, card, before, count) {
  if (before?.length > 500) { await reply(c, { text: before }); before = null; } // a message with buttons must be short
  if (card.sample) { await reply(c, { text: parts(before, 'This is the message:', card.sample) }); before = null; }
  const list = [...card.options, ...(card.rest ?? [])].slice(0, 9).map((o) => opt(`q|${card.id}|${o.id}`, o.label, o.more));
  return reply(c, { text: parts(before, count > 1 && `_${count} questions for you_`, `*${card.text}*`, card.more, card.url), options: [...list, opt(`q|${card.id}|later`, 'Ask me tomorrow')] });
}
async function next(c, before) {
  delete c.state.typing;
  const list = mine(c.staff);
  if (!list.length) return reply(c, { text: parts(before, c.staff.role === 'coordinator' ? null : 'No open questions now.') || 'Thank you!' });
  return show(c, list[0], before, list.length);
}
// What has to be typed after a choice. The next message is the answer; "back" returns to the question.
const HOW = {
  person: (o) => `Who is it? Type a name or a phone number.${o.name ? ` The payment says “${o.name}”.` : ''}`,
  ticks: (o) => lines(o.ticks.map((t, i) => `*${i + 1}.* ${t.label}${t.more ? ` (${t.more})` : ''}`), '', `Type the numbers, for example: 1 3.${o.ticks.some((t) => t.on) ? ` Or type *ok* for ${o.ticks.flatMap((t, i) => (t.on ? [i + 1] : [])).join(' and ')}.` : ''}`),
  file: () => 'Please send the file here.',
};
async function choose(c, cardId, choice, b) {
  const card = mine(c.staff).find((x) => x.id === cardId), o = card && [...card.options, ...(card.rest ?? [])].find((x) => x.id === choice);
  if (!card) return next(c, 'Somebody has answered this already.');
  if (o?.need && !b) {
    if (o.need !== 'file') c.state.typing = { card: cardId, choice, need: o.need, value: o.value, ahead: o.ahead, ticks: o.ticks?.map((t) => ({ id: t.id, on: !!t.on })) };
    return reply(c, { text: parts((HOW[o.need] ?? (() => o.hint))(o), o.value && `${o.value}\n\nType *ok* to use these words, or write your own.`, o.need !== 'file' && '_Type back to choose again._') });
  }
  const out = await answer(cardId, choice, b ?? {}, c.staff);
  delete c.state.typing;
  if (out.undo) c.state.undo = out.undo;
  if (out.go) return show(c, card, page(out.go));
  if (out.file) { // the proposal: it comes as a Word file right here
    const f = await proposal(Object.fromEntries(new URL(out.file, 'http://x').searchParams));
    await transport.send({ ...c.to, open: true }, { text: f.name, file: f });
  }
  return next(c, parts(out.say, out.undo && '_Type undo if that was wrong._'));
}

// ---------- Typed answers ----------
const BACK = /^(?:back|wapas|cancel)$/i, OK = /^(?:ok|okay|yes|haa?n)$/i, DAYS = [[/^(?:today|aaj)$/i, 0], [/^(?:yesterday|kal)$/i, 1]];
function typedDate(text, ahead) {
  const near = DAYS.find(([re]) => re.test(text)), on = near && !(ahead && near[1]) ? istDay(Date.now() - near[1] * 864e5) : readDate(text, ahead ? istDay(Date.now() + 364 * 864e5) : istDay());
  if (!on) throw new UserError('Please type the day, for example: 5 January.');
  return on;
}
async function typed(c, text) {
  const t = c.state.typing, give = (b) => (t.card ? choose(c, t.card, t.choice, b) : readFile(c, b.donorId ? { donor: b.donorId } : b));
  if (BACK.test(text)) { waiting.delete(c.key); return next(c); }
  if (t.need === 'ticks') {
    const ids = OK.test(text) ? t.ticks.filter((x) => x.on).map((x) => x.id) : (text.match(/\d+/g) ?? []).map((n) => t.ticks[n - 1]?.id);
    if (!ids.length || ids.includes(undefined)) throw new UserError('Please type the numbers from the list, for example: 1 3.');
    return give({ ids });
  }
  if (t.need === 'date') return give({ text: typedDate(text, t.ahead) });
  if (t.need === 'number') return give({ text: text.match(/\d+/)?.[0] ?? '' });
  if (t.need === 'centre') { const centre = /^several$/i.test(text) && t.several ? 'several' : centreReader()(`- ${text}`); if (!centre) throw new UserError('I do not know this centre. Please type its name as on the website.'); return give({ centre }); }
  if (t.need === 'month') { const month = readMonth(text); if (!month) throw new UserError('Please type the month, for example: December 2026.'); return give({ month }); }
  if (t.need !== 'person') return give({ text: OK.test(text) && t.value ? t.value : text });
  // A person: first those we know, then a new one.
  if (t.name !== undefined || t.phone) {
    if (t.phone) return give({ name: text, phone: t.phone });
    const phone = /^(?:no|none|nahi+n?)$/i.test(text) ? undefined : normalPhone(text);
    if (phone === null) throw new UserError('This is not a full phone number. Type it again, or type *none*.');
    return give({ name: t.name, phone });
  }
  const found = searchPeople({ q: text, limit: 6 });
  return reply(c, { text: found.length ? 'Is it one of these?' : `I do not know “${text}” yet.`, options: [...found.map((d) => { const p = person(d.id); return opt(`p|${d.id}`, p.name, p.more); }), opt(`p|new|${text.slice(0, 100)}`, 'Add as a new person', text)] });
}
const pick = (c, id, text) => {
  const t = c.state.typing, phone = normalPhone(text);
  if (!t) return next(c);
  if (id !== 'new') return t.card ? choose(c, t.card, t.choice, { donorId: Number(id) }) : readFile(c, { donor: Number(id) });
  Object.assign(t, phone ? { phone } : { name: text });
  return reply(c, { text: phone ? 'What is their name?' : `What is the WhatsApp number of ${text}, for the receipt? Type *none* if you do not have it.` });
};

// ---------- Cash in one sentence ----------
const cashText = (x) => parts(`${inr(x.amount * 100)} ${x.method === 'cheque' ? 'by cheque' : 'in cash'}${x.name ? ` from ${x.name}` : ''}${x.phone ? `, +${x.phone}` : ''}${x.cause ? `, for ${x.cause}` : ''}${x.centre ? `, ${x.centre}` : ''}. ${x.collected} has the money. Save it?`,
  !x.phone && 'There is no phone number, so no slip and no receipt can go out. You can type the number now.');
const askCash = (c) => reply(c, { text: cashText(c.state.cash), options: [opt('m|yes', 'Yes, save it'), opt('m|no', 'No')] });
function cash(c, tap) {
  const x = c.state.cash;
  if (!x || tap === 'no') { delete c.state.cash; return next(c, 'Not saved.'); }
  const out = saveCash({ ...x, amount: String(x.amount), second: tap === 'second' }, c.staff);
  if (out.again) return reply(c, { text: out.say, options: [opt('m|second', 'Yes, a second one'), opt('m|no', 'No, the same one')] });
  delete c.state.cash;
  return next(c, out.say);
}

// ---------- Files ----------
const waiting = new Map(); // the file stays in memory while staff answer a question about it
const ASK = {
  consent: (e) => [opt('f|consent|no child shown', 'No child to be seen'), opt('f|consent|recorded', 'Consent on file'), opt('f|consent|refused', 'No consent'), e.paper && opt('f|kind|paper', 'Monthly report on paper')],
  kind: () => [opt('f|kind|paper', 'Monthly report on paper', 'of a centre'), opt('f|no', 'A payment', 'I will send a better picture')],
  unit: () => [opt('f|unit|rupees', 'Rupees', '500 means ₹500'), opt('f|unit|paise', 'Paise', '50000 means ₹500')],
  source: () => [opt('f|source|bank', 'It came in'), opt('f|source|expense', 'It was spent')],
}, TYPE = { person: 'Type a name or a phone number.', group: 'Type the name of the centre, or *several*.', centre: 'Type the name of the centre.', month: 'Type the month, for example: December 2026.' };
export async function readFile(c, q, data) {
  const f = data ? { data, q } : waiting.get(c.key);
  if (!f) return next(c, 'Please send the file again.');
  Object.assign(f, { q: { ...f.q, ...q }, at: Date.now() });
  for (const [key, x] of waiting) if (Date.now() - x.at > 15 * 60e3) waiting.delete(key);
  delete c.state.typing;
  try {
    const out = await drop(f.data, f.q, c.staff);
    waiting.delete(c.key);
    return next(c, told(out));
  } catch (e) {
    if (!e.ask) { waiting.delete(c.key); throw e; }
    waiting.set(c.key, f);
    if (ASK[e.ask]) return reply(c, { text: e.message, options: ASK[e.ask](e).filter(Boolean) });
    c.state.typing = { need: e.ask === 'group' ? 'centre' : e.ask, several: e.ask === 'group' };
    return reply(c, { text: `${e.message}\n\n${TYPE[e.ask]}` });
  }
}

// An answer with its table, short enough for a phone.
const told = (r) => parts(r.say, lines(r.people?.map((p) => `• ${p.name}${p.more ? `: ${p.more}` : ''}`)), r.table && lines(r.table.rows.slice(0, 10).map((x) => `• ${x[0]}: ${x.slice(1).map((v, i) => (/₹/.test(v) ? v : `${v} ${r.table.heads[i + 1].toLowerCase().replace(/s$/, String(v) === '1' ? '' : 's')}`)).join(', ')}`), r.table.rows.length > 10 && `… and ${r.table.rows.length - 10} more in the app`),
  lines(r.notes?.slice(0, 5)), r.more && page(r.more.go), r.examples && `For example:\n${lines(r.examples.map((x) => `• ${x}`))}`);

// Buttons and typed answers that belong to a question, a file or cash. False: the message is about something else.
export async function handled(c, tap) {
  const { m, state: s } = c, [kind, a, ...b] = (tap ?? '').split('|');
  if (kind === 'q') { await choose(c, a, b.join('|')); return true; }
  if (kind === 'p') { await pick(c, a, b.join('|')); return true; }
  if (kind === 'm') { await cash(c, a); return true; }
  if (kind === 'f') { if (a === 'no') { waiting.delete(c.key); await next(c, 'All right.'); } else await readFile(c, { [a]: b.join('|') }); return true; }
  if (tap || m.photo || m.file || !m.text) return false;
  if (s.typing) { await typed(c, m.text); return true; }
  if (s.cash && normalPhone(m.text)) { s.cash.phone = normalPhone(m.text); await askCash(c); return true; }
  delete s.cash;
  return false;
}
// "cash 500 Ramesh 98200 00000": read, shown once, saved after a yes.
export async function noted(c, out) { c.state.cash = out.cash; return askCash(c); }

export async function staffSays(c) {
  const { m, staff, state: s } = c, tap = tapped(m, s.options);
  if (can(staff, 'approve') && /^\W*(?:stop|roko|ruko)\b/i.test(m.text)) { delete s.typing; return reply(c, { text: stopByText(m.text, staff.login) }); } // before everything else: it must always work
  if (m.voice) return reply(c, { text: 'I cannot listen to voice notes yet. Please type it.' });
  if (await claimSays(c, tap) || await handled(c, tap)) return;
  if (m.photo) return readFile(c, { file: 'photo.jpg' }, await m.photo());
  if (m.file) return readFile(c, { file: m.file.name }, await m.file.read());
  if (/^undo$/i.test(m.text) && s.undo) { for (const id of s.undo) takeBack(id, staff.login); delete s.undo; return next(c, 'Taken back.'); }
  if (/^(?:hi|hello|hey|namaste|start|help|menu|ok|yes|go|questions?|sawaa?l|next)\b[.!]*$/i.test(m.text)) return next(c, `Namaste ${staff.name}! Send me a payment screenshot or a file, type *cash 500 Ramesh 98200 00000*, or ask: *How much came this month?*`);
  if (can(staff, 'approve') && /^(?:ideas?|suggestions?)\W*$/i.test(m.text)) { const ideas = ideasInShort(); return reply(c, { text: ideas.length ? parts('Suggestions for now:', ...ideas.map((t) => `• ${t}`), page('today')) : 'I have no suggestion now.' }); }
  const out = await say(m.text, staff);
  return out.cash ? noted(c, out) : reply(c, { text: told(out) });
}

// ---------- By itself ----------
// Once a day from nine o'clock, not on Sundays: everybody who has open questions gets the first one. On Mondays the admin gets last week in five lines, and everybody who may approve gets the suggestions.
export async function morning(now = Date.now()) {
  const day = istDay(now), hour = new Date(now + 330 * 60e3).getUTCHours(), weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  if (hour < 9 || hour > 17 || !weekday) return 0;
  const kept = setting('morning'), done = kept?.day === day ? kept.to : [];
  let sent = 0;
  for (const staff of all("SELECT * FROM staff WHERE active = 1 AND phone IS NOT NULL AND role != 'coordinator'")) {
    if (done.includes(staff.phone)) continue;
    const c = { key: staff.phone, staff, state: {}, to: { phone: staff.phone } }, list = mine(staff), hello = `Good morning ${staff.name}.`, news = weekday === 1 && can(staff, 'settings') && week(now);
    try {
      // The official API needs an approved template for the first message of a day; the question follows when they answer.
      if (news) await tellStaff(staff.phone, { text: `${hello} Last week:\n\n${news.join('\n')}`, template: { name: 'week', values: [staff.name, news.join(' ')] } });
      if (list.length && cloudOn()) await tellStaff(staff.phone, { text: `${hello} ${list.length === 1 ? 'One question waits' : `${list.length} questions wait`} for your answer. Write *next* to see the first one.`, template: { name: 'questions', values: [staff.name, String(list.length)] } });
      else if (list.length) { await show({ ...c, must: true }, list[0], news ? null : hello, list.length); save(c.key, c.state); }
    } catch (e) { console.error('Morning message not sent:', e.message); continue; } // tried again in ten minutes
    done.push(staff.phone);
    saveSetting('morning', { day, to: done });
    sent++;
    // Not tried again: the messages above would come twice.
    const ideas = weekday === 1 && can(staff, 'approve') ? ideasInShort() : [];
    if (ideas.length) await tellStaff(staff.phone, { text: parts(`${hello} Suggestions for this week:`, ...ideas.map((t) => `• ${t}`), page('today')), template: { name: 'ideas', values: [staff.name, ideas.join(' ').slice(0, 700)] } }).catch((e) => console.error('Suggestions not sent:', e.message));
  }
  return sent;
}
