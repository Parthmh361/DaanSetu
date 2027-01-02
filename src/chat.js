// The WhatsApp conversations: donors giving, and centre coordinators sending updates.
// Every reply here is fixed wording. AI only helps to understand a message; it cannot pay, send or delete.
import QRCode from 'qrcode';
import { all, get, run, audit, addTask, setting, istDay, rootOf, MINE } from './db.js';
import { readDonor, readUpdate, readAmount, readCash, readCause, readDate, numbers, isMemorial, niceDate } from './text.js';
import { upsertDonor, findDonor, openIntent, reportUtr, donorHistory, upiLink, inr, rupees, UserError } from './payments.js';
import { requestPayment, checkPayment, razorpayTest } from './razorpay.js';
import { startMonthly, openDue } from './dues.js';
import { transport, incoming, inOrder, cloudOn } from './whatsapp.js';
import { staffSays, handled, noted, readFile } from './staff.js';
import { readScreenshot, paymentRef } from './screenshot.js';
import { claimPayment } from './imports.js';
import { claimSays } from './claims.js';
import { queue, sendSaved, windowOpen, tellStaff } from './outbox.js';
import { setConsent, stopOutreach, resumeOutreach } from './donors.js';
import { newActivity, readText, getActivity, setFields, withCause, missing, confirmActivity, savePhoto, setPhotoConsent } from './activities.js';
import { canStorePan } from './secure.js';
import { donationState, donationToken } from './ledger.js';
import { ai, sortDonorMessage } from './ai.js';
import { latestReport, personal, personalPdf } from './reports.js';

const env = process.env, ORG = env.ORG_NAME || 'UPAY';
export const site = () => (env.PUBLIC_URL?.startsWith('https://') ? env.PUBLIC_URL : null); // a phone cannot open http://localhost
const opt = (id, title, more) => ({ id, title, more });

const load = (key) => { const r = get("SELECT state FROM chat WHERE key = ? AND updated_at > datetime('now', '-2 days')", key); return r ? JSON.parse(r.state) : {}; };
export const save = (key, state) => run(`INSERT INTO chat(key, state) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET state = excluded.state, updated_at = datetime('now')`, key, JSON.stringify(state));

export async function reply(c, msg) {
  c.state.options = msg.options?.map(({ id, title }) => ({ id, title }));
  if (c.donorId) return sendSaved(queue({ donorId: c.donorId, category: 'chat', body: msg.text }), msg);
  await transport.send({ ...c.to, open: true }, msg).catch((e) => { if (c.must) throw e; console.error('Reply failed:', e.message); });
}
// Phones without buttons get a numbered list, so "2" or the option's own words count as a tap.
export function tapped(m, options = []) {
  const t = m.text.trim().toLowerCase();
  return m.choice ?? (/^\d\d?$/.test(t) ? options[t - 1]?.id : options.find((o) => o.title.toLowerCase() === t)?.id) ?? null;
}

incoming.message = async (m) => {
  const staff = m.phone && get('SELECT s.*, c.name AS centre FROM staff s LEFT JOIN centre c ON c.id = s.centre_id WHERE s.phone = ? AND s.active = 1', m.phone);
  const donorId = staff ? null : findDonor({ phone: m.phone, waUserId: m.waUserId });
  // WhatsApp repeats a message until it gets an answer; the unique wa_id lets each one in once.
  if (!run("INSERT INTO message(donor_id, direction, category, body, status, wa_id) VALUES (?, 'in', 'chat', ?, 'received', ?) ON CONFLICT(wa_id) DO NOTHING", donorId, m.text || (m.photo ? '[photo]' : m.file ? '[file]' : '[voice note]'), m.id).changes) return;
  if (donorId) run("UPDATE donor SET last_inbound_at = datetime('now'), jid = coalesce(?, jid), wa_user_id = coalesce(?, wa_user_id) WHERE id = ?", m.jid, m.waUserId, donorId);
  const key = m.phone ?? m.waUserId ?? m.jid, c = { m, key, staff, donorId, to: { phone: m.phone, waUserId: m.waUserId, jid: m.jid }, state: { ...load(key), wrote: Date.now() } };
  try {
    await (!staff ? donorSays(c) : staff.role === 'coordinator' ? coordinatorSays(c) : staffSays(c));
  } catch (e) {
    if (!(e instanceof UserError)) console.error('Chat failed:', e);
    await reply(c, { text: e instanceof UserError ? e.message : 'Sorry, something went wrong. Please try again.' });
  }
  save(key, c.state);
};

// ---------- Donors ----------
const MENU = [opt('give', 'Donate'), opt('status', 'My donations'), opt('ask', 'Ask a question')];
const menu = (c, text = `🙏 Namaste! Welcome to *${ORG}*. How can I help?\n\nYou can also just type, for example: *500 for education*`) => reply(c, { text, options: MENU });
const YES = /^(?:y|yes|yeah|haa?n|ha|ji|ok|okay|sure|confirm|theek|thik|send)\b/i, NO = /^(?:n|no|nahi+n?|cancel|rehne do|later)\b/i;
// Only when the whole message asks for it: "I want to report a problem" goes to a person.
const REPORT = /^\W*(?:please )?(?:send (?:me )?)?(?:my |the |meri |mera )?report(?: please| bhejo| bhej do| do)?\W*$/i;

async function donorSays(c) {
  const { m, state: s } = c, tap = tapped(m, s.options), day = istDay();
  if (s.day !== day) Object.assign(s, { day, aiCalls: 0, pictures: 0 }); // nobody can keep this computer or the AI busy by flooding the chat
  if (m.voice) return menu(c, 'Sorry, I cannot listen to voice notes yet. Please type your message or choose:');
  if (m.file && !m.text) return menu(c, 'Sorry, I cannot open files. If it shows a payment, please send a screenshot, or type its 12-digit UPI reference number. Or choose:');
  if (m.photo) { // nearly always the screenshot of a payment
    const ref = s.pictures++ < 10 ? paymentRef(await m.photo().then(readScreenshot).catch((e) => { console.error('Picture not read:', e.message); return ''; })) : null;
    if (ref) return claimed(c, ref);
    if (!m.text) return menu(c, 'Thank you. I cannot find a payment reference in this picture. If it shows a payment, please type its 12-digit UPI reference number. Or choose:');
  }
  if (tap) return onTap(c, tap);
  const causes = setting('causes'), read = readDonor(m.text, causes), ref = paymentRef(m.text);
  if (read.intent === 'stop' || read.intent === 'start') return DO[read.intent](c);
  if (ref) return claimed(c, ref);
  if (REPORT.test(m.text)) return sendReport(c);
  if (s.ask === 'confirm' && YES.test(m.text)) return onTap(c, 'yes');
  if (s.ask === 'confirm' && NO.test(m.text)) return onTap(c, 'no');
  if (/^\s*pay\b/i.test(m.text) && c.donorId && openDue(c.donorId)) return onTap(c, 'pay');
  if (s.ask === 'monthly' && readAmount(m.text).amount) return DO.monthly(c, readAmount(m.text));
  if (s.ask === 'monthly' && YES.test(m.text) && s.options?.[0]?.id.startsWith('month:')) return onTap(c, s.options[0].id);
  if (s.ask === 'monthly' && NO.test(m.text)) return onTap(c, 'no');
  if (s.ask === 'amount' && readAmount(m.text).amount) return startDonation(c, { ...s.donation, ...pickDonation(read), amount: readAmount(m.text).amount });
  if (s.ask === 'cause' && readCause(m.text, causes).cause) return startDonation(c, { ...s.donation, cause: readCause(m.text, causes).cause });
  if (read.intent !== 'unknown' && read.intent !== 'question') return DO[read.intent](c, read);
  if (/\b(?:aaye|aae|present|attendance|attended|came|hazir|upasthit)\b/i.test(m.text) && readUpdate(m.text, istDay()).child_count)
    return reply(c, { text: 'This number is not registered for centre updates, so nothing was saved. Please ask the office to add your number.' });

  const smart = s.aiCalls++ < 15 ? await sortDonorMessage(m.text, causes, verifiedFacts()) : null;
  if (smart?.intent === 'question') return smart.fact ? answer(c, smart.fact) : handOver(c, 'Question', NO_ANSWER);
  if (smart && smart.intent !== 'other') return DO[smart.intent](c, { ...read, amount: smart.amount ?? read.amount, cause: smart.cause ?? read.cause });
  return read.intent === 'question' ? listFacts(c) : menu(c);
}

// The donor says which payment is theirs. That settles who paid; the receipt waits until the bank shows the money.
function claimed(c, utr) {
  if (!c.donorId) remember(c, upsertDonor({ ...c.to, name: c.m.name, trusted: true }));
  const i = reportUtr(c.donorId, utr), { state, donation: id } = claimPayment(c.donorId, { utr }), g = id && donation(id);
  if (state === 'found') return thankNow(id, c);
  if (state === 'known') return reply(c, { text: `Yes, we have it: ${inr(g.amount_paise)} on ${niceDate(g.received_at)}${g.receipt_no ? `, receipt ${g.receipt_no}` : ''}. Thank you!` });
  if (state === 'wait') return reply(c, { text: `Thank you. I noted reference ${utr}${i ? ` for ₹${rupees(i.payable_paise)}` : ''}. Your receipt comes here as soon as the bank confirms the payment.` });
  return handOver(c, 'Check payment', 'Thank you. A team member will check this payment and reply here.', state === 'other' ? `They sent payment reference ${utr}, but it is recorded for another donor (donation ${id})` : `They sent many payment references today. The last one is ${utr}`);
}

const pickDonation = ({ amount, cause, dedication }) => Object.fromEntries(Object.entries({ amount, cause, dedication }).filter(([, v]) => v));
const DO = {
  donate: (c, read) => startDonation(c, { ...(c.state.ask && c.state.donation), ...pickDonation(read) }),
  stop(c) {
    if (c.donorId) stopOutreach(c.donorId, `WhatsApp message ${c.m.id}`);
    c.state = {};
    return reply(c, { text: 'Done. We will not send you news or requests any more. You still get a receipt if you donate. To hear from us again, send *START*.' });
  },
  start(c) {
    if (c.donorId) { resumeOutreach(c.donorId, `WhatsApp message ${c.m.id}`); return askConsent(c, 'Welcome back! '); }
    return menu(c);
  },
  async paid(c) {
    const i = c.donorId && openIntent(c.donorId);
    if (i?.link_id) {
      const id = await checkPayment(i).catch((e) => { console.error('Payment check failed:', e.message); return null; });
      if (id) return thankNow(id, c);
      return reply(c, { text: `Thank you! Your payment of ${inr(i.payable_paise)} has not reached us yet. I am checking again every few seconds and will confirm here.` });
    }
    if (i) return reply(c, { text: `Thank you! I am waiting for the bank to confirm ₹${rupees(i.payable_paise)}. If you have the 12-digit UPI reference number, please send it here.` });
    const last = c.donorId && donorHistory(c.donorId)[0];
    if (last && last.received_at > istDay(Date.now() - 2 * 864e5)) return reply(c, { text: `Yes, we have it: ${inr(last.amount_paise)} on ${niceDate(last.received_at)}${last.receipt_no ? `, receipt ${last.receipt_no}` : ''}. Thank you!` });
    return handOver(c, 'Says they paid', 'Thank you! I cannot find an open payment request for this number. A team member will check and reply here.');
  },
  status(c, { note = '' } = {}) {
    const rows = c.donorId ? donorHistory(c.donorId) : [];
    if (!rows.length) return menu(c, 'I do not see any donations from this number yet.');
    return reply(c, { options: note ? undefined : [opt('report', 'My report')], text: note + 'Your recent donations:\n' + rows.map((g) => `• ${inr(g.amount_paise)}${g.cause ? ` for ${g.cause}` : ''}, ${niceDate(g.received_at)}${g.status === 'refunded' ? ' (refunded)' : whereIs(g.id)}${g.receipt_no ? `\n   Receipt ${g.receipt_no}${g.token && site() ? `: ${site()}/r/${g.token}` : ''}` : ''}`).join('\n') });
  },
  // No standing order with the bank: we remind, the donor pays. So nothing is ever taken without them.
  monthly(c, read = {}) {
    const last = c.donorId && donorHistory(c.donorId)[0], amount = read.amount ?? (last ? Math.round(last.amount_paise / 100) : null);
    c.state.ask = 'monthly';
    if (!amount) return reply(c, { text: 'Thank you! How much would you like to give every month? Choose, or type any amount.', options: [300, 500, 1000].map((n) => opt(`month:${n}`, inr(n * 100))) });
    return reply(c, { text: `Thank you! I can remind you here every month with a payment link for *${inr(amount * 100)}*. You pay only when you want to. Is that right?`, options: [opt(`month:${amount}`, 'Yes, every month'), opt('month:', 'Another amount'), opt('no', 'Not now')] });
  },
  foreign: (c) => handOver(c, 'Foreign donor', 'Thank you for thinking of us. Donations from outside India follow special rules, so a team member will reply here before you pay anything.'),
  corporate: (c) => handOver(c, 'Company donor', 'Thank you! Company donations are handled by our team. Someone will reply here soon.'),
  complaint: (c) => handOver(c, 'Complaint', 'I am sorry about this. A team member will look into it and reply here. We will not send you any requests in the meantime.'),
};
DO.question = listFacts;

// The donor's own report as a PDF, as soon as they ask. They asked, so this is an answer and no news: it goes without consent to news.
async function sendReport(c) {
  const r = c.donorId && latestReport(c.donorId);
  if (!r) return DO.status(c, { note: 'There is no report for your donations yet. Reports are written after each quarter.\n\n' });
  return reply(c, { text: personal(r, c.donorId).body, file: await personalPdf(r, c.donorId) });
}
// The answer to "what happened to my money?"
function whereIs(donationId) {
  const { state } = donationState(donationId), word = { used: ', used', part: ', partly used', waiting: ', waiting to be used' }[state];
  return word ? `${word}${site() ? `: ${site()}/g/${donationToken(donationId)}` : ''}` : '';
}

// First contact: they have just written, so free-form replies are allowed for the next 24 hours.
function remember(c, id) { c.donorId = id; run("UPDATE donor SET last_inbound_at = datetime('now') WHERE id = ?", id); }
function handOver(c, kind, text, note = `They wrote: "${c.m.text.slice(0, 300)}"`) {
  if (!c.donorId) remember(c, upsertDonor({ ...c.to, name: c.m.name, trusted: true }));
  addTask(kind, c.donorId, note);
  return reply(c, { text });
}

async function startDonation(c, donation) {
  const s = c.state;
  s.donation = donation;
  if (donation.amount >= setting('largeDonation')) {
    delete s.donation;
    return handOver(c, 'Large donation', `Thank you so much! For a donation of ${inr(donation.amount * 100)} a team member will contact you personally and help with the payment.`);
  }
  if (!donation.amount) {
    s.ask = 'amount';
    return reply(c, { text: `Thank you! How much would you like to give${donation.cause ? ` for ${donation.cause}` : ''}? Choose, or type any amount.`, options: [500, 1000, 2500].map((n) => opt(`amount:${n}`, inr(n * 100))) });
  }
  if (!donation.cause) {
    s.ask = 'cause';
    return reply(c, { text: `${inr(donation.amount * 100)}, thank you! What should your donation support?`, options: setting('causes').map((x) => opt(`cause:${x}`, x)) });
  }
  s.ask = 'confirm';
  return reply(c, { text: `*${inr(donation.amount * 100)}* for *${donation.cause}*${donation.dedication ? `, ${donation.dedication}` : ''}.\n\nShall I send the payment link?`, options: [opt('yes', 'Yes, send it'), opt('change', 'Change'), opt('no', 'Not now')] });
}

// Where new donors come from: asked once, right after they agreed to hear from us.
export const VIA = { social: 'Instagram or Facebook', friend: 'A friend or volunteer', web: 'Google or website', event: 'Event or camp' };
const foundOptions = (c) => (c.donorId && !get('SELECT found_via FROM donor WHERE id = ?', c.donorId).found_via ? Object.entries(VIA).map(([k, v]) => opt(`via:${k}`, v)) : undefined);
async function onTap(c, id) {
  const { state: s } = c, [what, ...rest] = id.split(':'), value = rest.join(':');
  if (what === 'amount') return startDonation(c, { ...s.donation, amount: Number(value) });
  if (what === 'cause') return startDonation(c, { ...s.donation, cause: value });
  if (what === 'give' || what === 'change') return startDonation(c, what === 'change' && s.donation?.dedication ? { dedication: s.donation.dedication } : {});
  if (what === 'month') {
    if (!Number(value)) { s.ask = 'monthly'; return reply(c, { text: 'How much would you like to give every month? Please type the amount.' }); }
    delete s.ask;
    if (!c.donorId) remember(c, upsertDonor({ ...c.to, name: c.m.name, trusted: true }));
    return reply(c, { text: `Done, thank you! I write to you on ${niceDate(startMonthly(c.donorId, Number(value) * 100, 'donor'))}, and then every month. Send *STOP* at any time to end it.` });
  }
  if (what === 'pay') { const d = c.donorId && openDue(c.donorId); if (!d) return startDonation(c, {}); s.donation = { amount: Math.round(d.amount_paise / 100), cause: d.cause ?? setting('causes').at(-1) }; return sendPayment(c); }
  if (what === 'no') { delete s.donation; delete s.ask; return reply(c, { text: 'No problem. Send a message here whenever you like.' }); }
  if (what === 'yes') return sendPayment(c);
  if (what === 'status') return DO.status(c);
  if (what === 'report') return sendReport(c);
  if (what === 'ask') return listFacts(c);
  if (what === 'fact') { const f = verifiedFacts().find((x) => x.id === Number(value)); return f ? answer(c, f) : handOver(c, 'Question', NO_ANSWER); }
  if (what === 'person') return handOver(c, 'Question', NO_ANSWER);
  if (what === 'for') return chooseCause(c, Number(rest[0]), rest.slice(1).join(':'));
  if (what === 'agree') {
    delete s.ask;
    if (c.donorId) setConsent(c.donorId, { updates: value !== 'none', appeals: value === 'all' }, `WhatsApp message ${c.m.id}: "${c.m.text}"`);
    return reply(c, { text: value === 'none' ? 'Understood. You will only get receipts.' : `Thank you! We will share news from the centres here${value === 'all' ? ', and ask for support at most once a month' : ''}. Send *STOP* at any time to end this.${value !== 'none' && foundOptions(c) ? '\n\nMay I ask one thing: how did you find us?' : ''}`, options: value === 'none' ? undefined : foundOptions(c) });
  }
  if (what === 'via') {
    if (c.donorId && VIA[value]) run('UPDATE donor SET found_via = ? WHERE id = ?', VIA[value], c.donorId);
    return reply(c, { text: 'Thank you, that helps us.' });
  }
  return menu(c);
}

async function sendPayment(c) {
  const { state: s, m } = c, g = s.donation;
  if (!g?.amount || !g.cause) return startDonation(c, g ?? {});
  delete s.ask;
  const open = c.donorId && openIntent(c.donorId), again = open && open.amount_paise === g.amount * 100 && open.purpose === g.cause;
  const i = again ? open : await requestPayment({ ...c.to, name: m.name, amount: g.amount, purpose: g.cause, dedication: g.dedication, channel: 'whatsapp' });
  delete s.donation;
  if (!c.donorId) remember(c, findDonor(c.to));
  if (i.link_url) {
    return reply(c, {
      text: `Here is your secure payment link for *${inr(i.payable_paise)}* (${i.purpose}). It stays open for 24 hours, and I will confirm here as soon as the money arrives.${razorpayTest() ? '\n\n_Test mode: no real money moves._' : ''}\n\nPlease never type card or bank details in this chat.`,
      link: { title: `Pay ${inr(i.payable_paise)}`, url: i.link_url },
    });
  }
  return reply(c, {
    image: await QRCode.toBuffer(upiLink(i), { width: 512, margin: 2 }),
    text: `Please pay *₹${rupees(i.payable_paise)}* to *${env.UPI_VPA}* from any UPI app. The extra ${i.payable_paise % 100} paise helps us find your payment.\n\nSave this QR and open it in GPay, PhonePe, Paytm or BHIM${site() ? `, or pay here: ${site()}/p/${i.token}` : ''}.\n\nYour receipt comes here when the bank confirms it.`,
  });
}

const NO_ANSWER = 'I do not have a verified answer to that. A team member will reply here.';
const verifiedFacts = () => all('SELECT id, question, answer, source FROM fact WHERE verified_by IS NOT NULL ORDER BY id');
const answer = (c, f) => reply(c, { text: `${f.answer}\n\n_Source: ${f.source}_` }); // word for word, never rephrased
function listFacts(c) {
  const said = new Set(c.m.text.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []), score = (f) => `${f.question} ${f.answer}`.toLowerCase().match(/[a-z0-9]{4,}/g)?.filter((w) => said.has(w)).length ?? 0;
  const facts = verifiedFacts().sort((a, b) => score(b) - score(a)).slice(0, 5);
  return facts.length ? reply(c, { text: 'Which question is closest to yours?', options: [...facts.map((f) => opt(`fact:${f.id}`, f.question.slice(0, 24), f.question)), opt('person', 'Ask a team member')] }) : handOver(c, 'Question', NO_ANSWER);
}

const newsOptions = (memorial) => [...(memorial ? [] : [opt('agree:all', 'News and requests')]), opt('agree:updates', 'News only'), opt('agree:none', 'Receipts only')];
function askConsent(c, hello = '', memorial = false) {
  c.state.ask = 'consent';
  const news = newsOptions(memorial);
  if (memorial) return reply(c, { text: 'If you wish, we can send you short reports from the centres here. We will not ask you for anything.', options: news });
  return reply(c, { text: `${hello}May we write to you here? We share short reports from the centres, and may ask for support at most once a month.`, options: news });
}

const donation = (id) => get(`SELECT g.*, i.token, i.wants, i.donor_pan, coalesce(i.donor_name, d.name) AS name, coalesce(d.merged_into, d.id) AS root, r.phone, r.jid, r.wa_user_id, r.last_inbound_at, r.pan_enc FROM donation g
  JOIN donor d ON d.id = g.donor_id JOIN donor r ON r.id = coalesce(d.merged_into, d.id) LEFT JOIN intent i ON i.id = g.intent_id WHERE g.id = ?`, id);
const keyOf = (d) => d.phone ?? d.wa_user_id ?? d.jid;

const ASK_CAUSE = 'What should your donation support?';
// Money that came straight to the bank does not say what it is for. The donor is asked, not the staff, and at most twice a year.
const causeMissing = (g) => !g.cause && keyOf(g) && (!cloudOn() || windowOpen(g.last_inbound_at))
  && !get(`SELECT 1 FROM message WHERE donor_id ${MINE} AND category = 'receipt' AND created_at > datetime('now', '-180 days') AND instr(body, ?)`, g.root, g.root, ASK_CAUSE);
// Who pays on the NGO's own Razorpay page never writes to us first, so the receipt itself asks, once, whether we may write again.
const ASK_NEWS = 'May we send you short news from the centres here?';
const newsMissing = (g) => g.wants === null && keyOf(g) && !g.last_inbound_at && !cloudOn() && !chose(g.root)
  && !get(`SELECT 1 FROM message WHERE donor_id ${MINE} AND category = 'receipt' AND instr(body, ?)`, g.root, g.root, ASK_NEWS);
const receiptText = (g) => [
  `✅ We received your ${g.method === 'cash' ? 'cash ' : ''}donation of *${inr(g.amount_paise)}*${g.cause ? ` for *${g.cause}*` : ''}${g.dedication ? `, ${g.dedication}` : ''}.`,
  `${g.receipt_no ? `Acknowledgement no. ${g.receipt_no}, ` : ''}${niceDate(g.received_at)}`,
  isMemorial(g.dedication) ? `Thank you${g.name ? `, ${g.name}` : ''}. We are honoured to remember them with you.` : `Thank you${g.name ? `, ${g.name}` : ''}!`,
  g.token && site() && `Receipt: ${site()}/r/${g.token}`,
  site() && `See what your donation does: ${site()}/g/${donationToken(g.id)}`,
  // The tax certificate is a separate yearly document, so this message never claims to be one.
  site() && env.ORG_80G_NO && !g.donor_pan && !g.pan_enc && canStorePan() && `For a tax certificate, add your PAN here (please never send it in this chat): ${site()}/${g.token ? `p/${g.token}` : `g/${donationToken(g.id)}`}`,
  causeMissing(g) ? ASK_CAUSE : newsMissing(g) && ASK_NEWS,
].filter(Boolean).join('\n\n');
const saveReceipt = (g) => (get("SELECT 1 FROM message WHERE donation_id = ? AND category = 'receipt' AND status != 'failed'", g.id) ? null : queue({ donorId: g.root, category: 'receipt', body: receiptText(g), donationId: g.id })); // one per donation

// After the receipt comes one question at most: what the donation is for, or else whether we may write again.
async function deliver(messageId, c) {
  const { donation_id: id, body } = get('SELECT donation_id, body FROM message WHERE id = ?', messageId), g = donation(id), key = keyOf(g);
  const own = c ?? { key, donorId: g.root, state: key ? load(key) : {} }, options = body.includes(ASK_CAUSE) ? setting('causes').map((x) => opt(`for:${id}:${x}`, x)) : body.includes(ASK_NEWS) ? newsOptions(isMemorial(g.dedication)) : undefined;
  if (body.includes(ASK_NEWS)) own.state.ask = 'consent';
  if (options) own.state.options = options.map(({ id: tap, title }) => ({ id: tap, title }));
  await sendSaved(messageId, { options, template: { name: 'donation_ack', values: [g.name || 'friend', inr(g.amount_paise), g.cause || 'our work', niceDate(g.received_at), g.receipt_no || 'pending', ORG] } });
  if (g.wants) setConsent(g.root, Object.fromEntries(g.wants.split(',').map((w) => [w, true])), `Donate page, donation ${id}`);
  else if (!options && g.wants === null && key && g.last_inbound_at && !chose(g.root)) await askConsent(own, '', isMemorial(g.dedication));
  if (!c && key) save(key, own.state);
}
const chose = (donorId) => !!get('SELECT 1 FROM consent WHERE donor_id = ?', donorId);
const thankNow = (id, c) => { const g = donation(id), m = g && saveReceipt(g); return m && deliver(m, c); };
const forDonor = (g, job) => inOrder(keyOf(g) ?? `donor:${g.root}`, job);
export const thank = (id) => { const g = donation(id); return g ? forDonor(g, () => thankNow(id)) : null; };
// A bank file with 40 payments must not send 40 messages in a second: WhatsApp blocks numbers that do. From four on they wait in the queue.
export const thankAll = (ids) => (ids.length < 4 ? Promise.all(ids.map(thank)) : ids.forEach((id) => { const g = donation(id); if (g) saveReceipt(g); }));
// A reminder about money that is due. Its buttons are kept, so an answer hours later is still understood.
export const sendDue = (m) => { const root = rootOf(m.donor_id), d = get('SELECT * FROM donor WHERE id = ?', root); return !m.body.includes('*PAY*') ? sendSaved(m.id, { template: { name: 'reminder', values: [d.name || 'friend', m.body.replace(/^Namaste[^\n]*\n+/, '')] } }) : forDonor({ ...d, root }, async () => {
  const key = keyOf(d), state = key ? load(key) : {}, options = [opt('pay', 'Pay now')];
  state.options = options.map(({ id, title }) => ({ id, title }));
  await sendSaved(m.id, { options, template: { name: 'reminder', values: [d.name || 'friend', m.body.replace(/^Namaste[^\n]*\n+/, '')] } });
  if (key) save(key, state);
}); };
export const sendReceipt = (m) => forDonor(donation(m.donation_id), () => deliver(m.id)); // from the queue

async function chooseCause(c, id, cause) {
  const open = c.donorId && setting('causes').includes(cause) && run(`UPDATE donation SET cause = ? WHERE id = ? AND donor_id ${MINE} AND cause IS NULL AND status IN ('received','pending') AND NOT EXISTS (SELECT 1 FROM used WHERE donation_id = donation.id)`, cause, id, c.donorId, c.donorId).changes;
  if (!open) return reply(c, { text: 'Thank you. This donation is already helping where it is needed most.' });
  audit('donor', 'donation.cause', `donation:${id}`, { cause });
  const text = `Noted: your donation is for *${cause}*.`;
  return chose(c.donorId) ? reply(c, { text: `${text} Thank you!` }) : askConsent(c, `${text}\n\n`);
}

const tell = (donorId, text, donationId) => sendSaved(queue({ donorId, category: 'chat', body: text, donationId }));
export const tellFailed = (i) => tell(rootOf(i.donor_id), `Your payment of ${inr(i.payable_paise)} did not go through. If any money left your account, your bank normally returns it within a few days. You can try again with the same link: ${i.link_url}`);
export const tellRefund = (donationId) => { const g = donation(donationId); return tell(g.root, `${inr(g.refunded_paise)} of your donation from ${niceDate(g.received_at)} has been refunded to you. Banks normally need a few days to show it. If you did not expect this, please reply here.`); };
// Cash is with a volunteer until the bank shows it, so the donor gets a slip now and the receipt later.
export const tellSlip = (donationId) => { const g = donation(donationId); return keyOf(g) ? tell(g.root, `Thank you${g.name ? `, ${g.name}` : ''}! We noted your ${g.method === 'cheque' ? 'cheque' : 'cash'} of *${inr(g.amount_paise)}*${g.cause ? ` for *${g.cause}*` : ''}${g.deposited_by ? `, given to ${g.deposited_by}` : ''} on ${niceDate(g.received_at)}.\n\nThis is your slip. The receipt comes here when the money is in our bank account.`, donationId) : null; };
// Staff said the payment was somebody else's.
export function tellMistake(donationId) {
  const g = donation(donationId);
  if (run("UPDATE message SET status = 'skipped', detail = 'The match was wrong' WHERE donation_id = ? AND category = 'receipt' AND status = 'queued'", donationId).changes) return null;
  return get("SELECT 1 FROM message WHERE donation_id = ? AND category = 'receipt' AND status IN ('sent','delivered','read','simulated')", donationId)
    ? tell(g.root, `Sorry, our message about ${inr(g.amount_paise)} from ${niceDate(g.received_at)} was a mistake: that payment came from somebody else.${g.receipt_no ? ` Please ignore receipt ${g.receipt_no}.` : ''}`) : null;
}

// One reminder for a link that was not used, then it simply expires.
export async function remindUnpaid() {
  for (const i of all(`SELECT i.*, d.id AS root FROM intent i JOIN donor x ON x.id = i.donor_id JOIN donor d ON d.id = coalesce(x.merged_into, x.id) WHERE i.channel = 'whatsapp' AND i.status = 'created' AND i.reminded_at IS NULL
      AND i.created_at < datetime('now', '-3 hours') AND i.expires_at > datetime('now', '+1 hour') AND d.opted_out_at IS NULL AND d.last_inbound_at > datetime('now', '-23 hours')`)) {
    run("UPDATE intent SET reminded_at = datetime('now') WHERE id = ?", i.id);
    await tell(i.root, `Your payment link for ${inr(i.payable_paise)} is still open if you need it${i.link_url ? `: ${i.link_url}` : site() ? `: ${site()}/p/${i.token}` : ''}. No problem if you changed your mind; I will not remind you again.`);
  }
}

// ---------- Centre coordinators ----------
const ASK = {
  child_count: () => ({ text: 'How many children came? Please send one number.' }),
  date: () => ({ text: 'Which day was this? Choose, or type the date.', options: [opt('date:0', 'Today'), opt('date:1', 'Yesterday')] }),
  type: () => ({ text: 'What did the children do? Choose, or type a few words.', options: ['Class', 'Test', 'Meal', 'Health check-up', 'Event', 'Sports session'].map((t) => opt(`type:${t.toLowerCase()}`, t)) }),
};
function nextQuestion(c, a) {
  const gap = missing(a);
  Object.assign(c.state, { activity: a.id, ask: gap ?? 'check' });
  if (gap) return reply(c, ASK[gap]());
  return reply(c, {
    text: `Please check:\n• Centre: ${a.centre}\n• Date: ${niceDate(a.date)}\n• Activity: ${a.type}\n• Children: ${a.child_count}${a.summary ? `\n• Summary: ${a.summary}` : ''}${a.concern ? `\n• The office will be told about: ${a.concern}` : ''}`,
    options: [opt('save', 'Yes, save it'), opt('fix', 'Change something'), opt('drop', 'Delete it')],
  });
}

async function coordinatorSays(c) {
  const { m, staff, state: s } = c, by = staff.login, tap = tapped(m, s.options);
  if (m.voice) return reply(c, { text: 'I cannot listen to voice notes yet, so nothing was saved. Please type it, for example: *aaj 42 bachche aaye, maths test hua*' });
  let a = s.activity ? getActivity(s.activity) : null;
  if (a?.status !== 'draft') a = null;
  if (await claimSays(c, tap) || await handled(c, tap)) return;
  if (m.file) return reply(c, { text: 'Please send this file to the office.' });
  if (m.photo && ai.on && setting('paperToAI') && !a && (!m.text || /\breport\b/i.test(m.text))) return readFile(c, { file: 'photo.jpg' }, await m.photo()); // perhaps the monthly form
  const cash = !a && !m.photo && m.text && readCash(m.text, { causes: setting('causes'), centres: all('SELECT name FROM centre') });
  if (cash) return noted(c, { cash: { ...cash, centre: cash.centre ?? staff.centre, collected: cash.collected ?? staff.name, text: m.text } });

  if (m.photo) {
    if (!a && m.text) a = await newActivity(staff.centre_id, staff.id, m.text);
    a ??= get("SELECT * FROM activity WHERE staff_id = ? AND status != 'void' AND created_at > datetime('now', '-1 day') ORDER BY id DESC LIMIT 1", staff.id) ?? null;
    if (!a) return reply(c, { text: 'Please type what happened first, for example: *aaj 42 bachche aaye, maths test hua*. Then send the photo again. Is it a bill you paid? Send it with the word *bill*.' });
    if (a.status === 'draft') s.activity = a.id;
    s.photos = [...(s.photos ?? []), savePhoto(a.id, await m.photo())];
    const n = s.photos.length;
    return reply(c, { text: `${n > 1 ? `${n} photos` : 'Photo'} received. Can any child be recognised in ${n > 1 ? 'them' : 'it'}?`, options: [opt('photo:no child shown', 'No child in it'), opt('photo:recorded', 'Consent on file'), opt('photo:refused', 'No consent'), ...(n === 1 ? [opt(`c|photo|${s.photos[0]}`, 'It is a bill')] : [])] });
  }
  if (tap?.startsWith('photo:') && s.photos) {
    for (const id of s.photos) setPhotoConsent(id, tap.slice(6), by);
    delete s.photos;
    const text = tap === 'photo:refused' ? 'Thank you for checking. The photo was deleted.' : 'Thank you. The office will look at it before any donor sees it.';
    if (!a) return reply(c, { text });
    await reply(c, { text });
    return nextQuestion(c, a);
  }
  if (tap === 'save' && a) {
    confirmActivity(a.id, by);
    c.state = {};
    return reply(c, { text: `Saved. Thank you! You can send photos of this day now, or type the next update.` });
  }
  if (tap === 'drop' && a) {
    setFields(a.id, { status: 'void' });
    c.state = {};
    return reply(c, { text: 'Deleted. Type a new update whenever you are ready.' });
  }
  if (tap === 'fix' && a) return reply(c, { text: 'What should I change?', options: [opt('fix:child_count', 'Number of children'), opt('fix:date', 'Date'), opt('fix:type', 'Activity')] });
  if (tap?.startsWith('fix:') && a) return nextQuestion(c, setFields(a.id, { [tap.slice(4)]: null }));
  if (tap?.startsWith('date:') && a) return nextQuestion(c, setFields(a.id, { date: istDay(Date.now() - Number(tap.slice(5)) * 864e5) }));
  if (tap?.startsWith('type:') && a) return nextQuestion(c, setFields(a.id, withCause(tap.slice(5))));

  if (!m.text) return reply(c, { text: 'Please type your update.' });
  if (!a) {
    if (/^(?:hi|hello|hey|namaste|help|menu|start)\b/i.test(m.text) && m.text.length < 20) return reply(c, { text: `Namaste ${staff.name}! Type what happened at ${staff.centre} today, for example: *aaj 42 bachche aaye, maths test hua*` });
    return nextQuestion(c, await newActivity(staff.centre_id, staff.id, m.text));
  }
  // An answer to the open question, or more details for the same update.
  if (s.ask === 'child_count' && numbers(m.text).length === 1) return nextQuestion(c, setFields(a.id, { child_count: Math.round(numbers(m.text)[0].value) || null }));
  if (s.ask === 'date' && readDate(m.text, istDay())) return nextQuestion(c, setFields(a.id, { date: readDate(m.text, istDay()) }));
  if (s.ask === 'type' && !numbers(m.text).length) return nextQuestion(c, setFields(a.id, withCause(m.text.toLowerCase().slice(0, 60))));
  const more = Object.fromEntries(Object.entries(await readText(staff.centre_id, m.text)).filter(([, v]) => v !== null));
  run('UPDATE activity SET raw_text = substr(raw_text || char(10) || ?, 1, 4000) WHERE id = ?', m.text, a.id);
  return nextQuestion(c, setFields(a.id, more));
}

// A centre that has gone quiet: remind its coordinator once a week, and let the office know.
export async function remindCentres(days = 14) {
  for (const x of all(`SELECT c.id, c.name, s.phone, s.id AS staff_id FROM centre c JOIN staff s ON s.centre_id = c.id AND s.role = 'coordinator' AND s.active = 1
      WHERE NOT EXISTS (SELECT 1 FROM activity WHERE centre_id = c.id AND status = 'confirmed' AND date > ?)`, istDay(Date.now() - days * 864e5))) {
    if (get("SELECT 1 FROM audit_log WHERE action = 'centre.reminder' AND target = ? AND at > datetime('now', '-7 days')", `centre:${x.id}`)) continue;
    run("INSERT INTO audit_log(actor, action, target) VALUES ('system', 'centre.reminder', ?)", `centre:${x.id}`);
    addTask('No centre update', null, `${x.name} has sent no update for ${days} days. If none comes, its donors get the organisation report.`);
    if (x.phone) await tellStaff(x.phone, { text: `Namaste! We have no update from ${x.name} for ${days} days. Please type what happened, for example: aaj 42 bachche aaye, maths test hua`, template: { name: 'centre_reminder', values: [x.name, String(days)] } }).catch(() => {});
  }
}

// Alerts for the person running the system (phone offline, unreadable bank SMS).
export async function notifyAdmin(text) {
  const phone = (env.ADMIN_WHATSAPP || '').replace(/\D/g, '').replace(/^(?=\d{10}$)/, '91');
  if (!phone) return console.warn('[admin alert]', text);
  await tellStaff(phone, { text: `⚠️ ${ORG}: ${text}`, template: { name: 'alert', values: [text] } }).catch((e) => console.error('Admin alert failed:', e.message, '|', text));
}
