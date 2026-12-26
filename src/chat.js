// The WhatsApp conversations: donors giving, and centre coordinators sending updates.
// Every reply here is fixed wording. AI only helps to understand a message; it cannot pay, send or delete.
import QRCode from 'qrcode';
import { all, get, run, addTask, setting, istDay, rootOf } from './db.js';
import { readDonor, readUpdate, readAmount, readCause, readDate, numbers, isMemorial, niceDate } from './text.js';
import { upsertDonor, findDonor, openIntent, reportUtr, donorHistory, upiLink, inr, rupees, UserError } from './payments.js';
import { requestPayment, checkPayment, razorpayTest } from './razorpay.js';
import { transport, incoming, inOrder } from './whatsapp.js';
import { queue, sendSaved } from './outbox.js';
import { setConsent, stopOutreach, resumeOutreach } from './donors.js';
import { newActivity, readText, getActivity, setFields, withCause, missing, confirmActivity, savePhoto, setPhotoConsent } from './activities.js';
import { canStorePan } from './secure.js';
import { donationState, donationToken } from './ledger.js';
import { sortDonorMessage } from './ai.js';

const env = process.env, ORG = env.ORG_NAME || 'UPAY';
const site = () => (env.PUBLIC_URL?.startsWith('https://') ? env.PUBLIC_URL : null); // a phone cannot open http://localhost
const opt = (id, title, more) => ({ id, title, more });

const load = (key) => { const r = get("SELECT state FROM chat WHERE key = ? AND updated_at > datetime('now', '-2 days')", key); return r ? JSON.parse(r.state) : {}; };
const save = (key, state) => run(`INSERT INTO chat(key, state) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET state = excluded.state, updated_at = datetime('now')`, key, JSON.stringify(state));

async function reply(c, msg) {
  c.state.options = msg.options?.map(({ id, title }) => ({ id, title }));
  if (c.donorId) return sendSaved(queue({ donorId: c.donorId, category: 'chat', body: msg.text }), msg);
  await transport.send({ ...c.to, open: true }, msg).catch((e) => console.error('Reply failed:', e.message));
}
// Phones without buttons get a numbered list, so "2" or the option's own words count as a tap.
function tapped(m, options = []) {
  const t = m.text.trim().toLowerCase();
  return m.choice ?? (/^\d$/.test(t) ? options[t - 1]?.id : options.find((o) => o.title.toLowerCase() === t)?.id) ?? null;
}

incoming.message = async (m) => {
  const staff = m.phone && get("SELECT s.*, c.name AS centre FROM staff s JOIN centre c ON c.id = s.centre_id WHERE s.phone = ? AND s.active = 1 AND s.role = 'coordinator'", m.phone);
  const donorId = staff ? null : findDonor({ phone: m.phone, waUserId: m.waUserId });
  // WhatsApp repeats a message until it gets an answer; the unique wa_id lets each one in once.
  if (!run("INSERT INTO message(donor_id, direction, category, body, status, wa_id) VALUES (?, 'in', 'chat', ?, 'received', ?) ON CONFLICT(wa_id) DO NOTHING", donorId, m.text || (m.photo ? '[photo]' : '[voice note]'), m.id).changes) return;
  if (donorId) run("UPDATE donor SET last_inbound_at = datetime('now'), jid = coalesce(?, jid), wa_user_id = coalesce(?, wa_user_id) WHERE id = ?", m.jid, m.waUserId, donorId);
  const key = m.phone ?? m.waUserId ?? m.jid, c = { m, key, staff, donorId, to: { phone: m.phone, waUserId: m.waUserId, jid: m.jid }, state: load(key) };
  try {
    await (staff ? coordinatorSays(c) : donorSays(c));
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

async function donorSays(c) {
  const { m, state: s } = c, tap = tapped(m, s.options);
  if (m.voice) return menu(c, 'Sorry, I cannot listen to voice notes yet. Please type your message or choose:');
  if (m.photo && !m.text) return menu(c, 'Thank you. I cannot read pictures. Please type your message or choose:');
  if (tap) return onTap(c, tap);
  const causes = setting('causes'), read = readDonor(m.text, causes), utr = m.text.match(/(?<!\d)\d{12}(?!\d)/)?.[0];
  if (read.intent === 'stop' || read.intent === 'start') return DO[read.intent](c);
  if (utr && c.donorId) {
    const i = reportUtr(c.donorId, utr);
    if (i) return reply(c, { text: `Got it. I noted reference ${utr} for ₹${rupees(i.payable_paise)}. Your receipt comes here as soon as the bank confirms the payment.` });
  }
  if (s.ask === 'confirm' && YES.test(m.text)) return onTap(c, 'yes');
  if (s.ask === 'confirm' && NO.test(m.text)) return onTap(c, 'no');
  if (s.ask === 'amount' && readAmount(m.text).amount) return startDonation(c, { ...s.donation, ...pickDonation(read), amount: readAmount(m.text).amount });
  if (s.ask === 'cause' && readCause(m.text, causes).cause) return startDonation(c, { ...s.donation, cause: readCause(m.text, causes).cause });
  if (read.intent !== 'unknown' && read.intent !== 'question') return DO[read.intent](c, read);
  if (/\b(?:aaye|aae|present|attendance|attended|came|hazir|upasthit)\b/i.test(m.text) && readUpdate(m.text, istDay()).child_count)
    return reply(c, { text: 'This number is not registered for centre updates, so nothing was saved. Please ask the office to add your number.' });

  const day = istDay();
  if (s.aiDay !== day) Object.assign(s, { aiDay: day, aiCalls: 0 });
  const smart = s.aiCalls++ < 15 ? await sortDonorMessage(m.text, causes, verifiedFacts()) : null; // nobody can run up the AI bill by flooding the chat
  if (smart?.intent === 'question') return smart.fact ? answer(c, smart.fact) : handOver(c, 'Question', NO_ANSWER);
  if (smart && smart.intent !== 'other') return DO[smart.intent](c, { ...read, amount: smart.amount ?? read.amount, cause: smart.cause ?? read.cause });
  return read.intent === 'question' ? listFacts(c) : menu(c);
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
  status(c) {
    const rows = c.donorId ? donorHistory(c.donorId) : [];
    if (!rows.length) return menu(c, 'I do not see any donations from this number yet.');
    return reply(c, { text: 'Your recent donations:\n' + rows.map((g) => `• ${inr(g.amount_paise)}${g.cause ? ` for ${g.cause}` : ''}, ${niceDate(g.received_at)}${g.status === 'refunded' ? ' (refunded)' : whereIs(g.id)}${g.receipt_no ? `\n   Receipt ${g.receipt_no}${g.token && site() ? `: ${site()}/r/${g.token}` : ''}` : ''}`).join('\n') });
  },
  monthly: (c) => handOver(c, 'Monthly giving', 'Thank you! Monthly giving works through UPI AutoPay. A team member will set it up with you here.'),
  foreign: (c) => handOver(c, 'Foreign donor', 'Thank you for thinking of us. Donations from outside India follow special rules, so a team member will reply here before you pay anything.'),
  corporate: (c) => handOver(c, 'Company donor', 'Thank you! Company donations are handled by our team. Someone will reply here soon.'),
  complaint: (c) => handOver(c, 'Complaint', 'I am sorry about this. A team member will look into it and reply here. We will not send you any requests in the meantime.'),
};
DO.question = listFacts;

// The answer to "what happened to my money?"
function whereIs(donationId) {
  const { state } = donationState(donationId), word = { used: ', used', part: ', partly used', waiting: ', waiting to be used' }[state];
  return word ? `${word}${site() ? `: ${site()}/g/${donationToken(donationId)}` : ''}` : '';
}

// First contact: they have just written, so free-form replies are allowed for the next 24 hours.
function remember(c, id) { c.donorId = id; run("UPDATE donor SET last_inbound_at = datetime('now') WHERE id = ?", id); }
function handOver(c, kind, text) {
  if (!c.donorId) remember(c, upsertDonor({ ...c.to, name: c.m.name, trusted: true }));
  addTask(kind, c.donorId, `They wrote: "${c.m.text.slice(0, 300)}"`);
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

async function onTap(c, id) {
  const { state: s } = c, [what, ...rest] = id.split(':'), value = rest.join(':');
  if (what === 'amount') return startDonation(c, { ...s.donation, amount: Number(value) });
  if (what === 'cause') return startDonation(c, { ...s.donation, cause: value });
  if (what === 'give' || what === 'change') return startDonation(c, what === 'change' && s.donation?.dedication ? { dedication: s.donation.dedication } : {});
  if (what === 'no') { delete s.donation; delete s.ask; return reply(c, { text: 'No problem. Send a message here whenever you like.' }); }
  if (what === 'yes') return sendPayment(c);
  if (what === 'status') return DO.status(c);
  if (what === 'ask') return listFacts(c);
  if (what === 'fact') { const f = verifiedFacts().find((x) => x.id === Number(value)); return f ? answer(c, f) : handOver(c, 'Question', NO_ANSWER); }
  if (what === 'person') return handOver(c, 'Question', NO_ANSWER);
  if (what === 'agree') {
    delete s.ask;
    if (c.donorId) setConsent(c.donorId, { updates: value !== 'none', appeals: value === 'all' }, `WhatsApp message ${c.m.id}: "${c.m.text}"`);
    return reply(c, { text: value === 'none' ? 'Understood. You will only get receipts.' : `Thank you! We will share news from the centres here${value === 'all' ? ', and ask for support at most once a month' : ''}. Send *STOP* at any time to end this.` });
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

function askConsent(c, hello = '', memorial = false) {
  c.state.ask = 'consent';
  const news = [opt('agree:updates', 'News only'), opt('agree:none', 'Receipts only')];
  if (memorial) return reply(c, { text: 'If you wish, we can send you short reports from the centres here. We will not ask you for anything.', options: news });
  return reply(c, { text: `${hello}May we write to you here? We share short reports from the centres, and may ask for support at most once a month.`, options: [opt('agree:all', 'News and requests'), ...news] });
}

const donation = (id) => get(`SELECT g.*, i.token, i.wants, i.donor_pan, coalesce(i.donor_name, d.name) AS name, coalesce(d.merged_into, d.id) AS root, r.phone, r.jid, r.wa_user_id, r.last_inbound_at FROM donation g
  JOIN donor d ON d.id = g.donor_id JOIN donor r ON r.id = coalesce(d.merged_into, d.id) LEFT JOIN intent i ON i.id = g.intent_id WHERE g.id = ?`, id);
const keyOf = (d) => d.phone ?? d.wa_user_id ?? d.jid;

async function thankNow(id, c) {
  const g = donation(id);
  if (!g || get("SELECT 1 FROM message WHERE donation_id = ? AND category = 'receipt' AND status != 'failed'", id)) return; // one acknowledgement per donation
  const lines = [
    `✅ We received your ${g.method === 'cash' ? 'cash ' : ''}donation of *${inr(g.amount_paise)}*${g.cause ? ` for *${g.cause}*` : ''}${g.dedication ? `, ${g.dedication}` : ''}.`,
    `${g.receipt_no ? `Acknowledgement no. ${g.receipt_no}, ` : ''}${niceDate(g.received_at)}`,
    isMemorial(g.dedication) ? `Thank you${g.name ? `, ${g.name}` : ''}. We are honoured to remember them with you.` : `Thank you${g.name ? `, ${g.name}` : ''}!`,
    g.token && site() && `Receipt: ${site()}/r/${g.token}`,
    site() && `See what your donation does: ${site()}/g/${donationToken(id)}`,
    // The tax certificate is a separate yearly document, so this message never claims to be one.
    g.token && site() && env.ORG_80G_NO && !g.donor_pan && canStorePan() && `For a tax certificate, add your PAN here (please never send it in this chat): ${site()}/p/${g.token}`,
  ];
  await sendSaved(queue({ donorId: g.root, category: 'receipt', body: lines.filter(Boolean).join('\n\n'), donationId: id }),
    { template: { name: 'donation_ack', values: [g.name || 'friend', inr(g.amount_paise), g.cause || 'our work', niceDate(g.received_at), g.receipt_no || 'pending', ORG] } });
  if (g.wants) return setConsent(g.root, Object.fromEntries(g.wants.split(',').map((w) => [w, true])), `Donate page, donation ${id}`);
  if (g.wants !== null || !keyOf(g) || !g.last_inbound_at || get('SELECT 1 FROM consent WHERE donor_id = ?', g.root)) return;
  const own = c ?? { key: keyOf(g), donorId: g.root, state: load(keyOf(g)) };
  await askConsent(own, '', isMemorial(g.dedication));
  if (!c) save(own.key, own.state);
}
const forDonor = (d, job) => inOrder(keyOf(d) ?? `donor:${d.root ?? d.id}`, job);
export const thank = (donationId) => { const g = donation(donationId); return g ? forDonor(g, () => thankNow(donationId)) : null; };

const tell = (donorId, text) => sendSaved(queue({ donorId, category: 'chat', body: text }));
export const tellFailed = (i) => tell(rootOf(i.donor_id), `Your payment of ${inr(i.payable_paise)} did not go through. If any money left your account, your bank normally returns it within a few days. You can try again with the same link: ${i.link_url}`);
export const tellRefund = (donationId) => { const g = donation(donationId); return tell(g.root, `${inr(g.refunded_paise)} of your donation from ${niceDate(g.received_at)} has been refunded to you. Banks normally need a few days to show it. If you did not expect this, please reply here.`); };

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

  if (m.photo) {
    if (!a && m.text) a = await newActivity(staff.centre_id, staff.id, m.text);
    a ??= get("SELECT * FROM activity WHERE staff_id = ? AND status != 'void' AND created_at > datetime('now', '-1 day') ORDER BY id DESC LIMIT 1", staff.id) ?? null;
    if (!a) return reply(c, { text: 'Please type what happened first, for example: *aaj 42 bachche aaye, maths test hua*. Then send the photo again.' });
    if (a.status === 'draft') s.activity = a.id;
    s.photos = [...(s.photos ?? []), savePhoto(a.id, await m.photo())];
    const n = s.photos.length;
    return reply(c, { text: `${n > 1 ? `${n} photos` : 'Photo'} received. Can any child be recognised in ${n > 1 ? 'them' : 'it'}?`, options: [opt('photo:no child shown', 'No child in it'), opt('photo:recorded', 'Consent on file'), opt('photo:refused', 'No consent')] });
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
    if (x.phone) await transport.send({ phone: x.phone, open: false }, { text: `Namaste! We have no update from ${x.name} for ${days} days. Please type what happened, for example: aaj 42 bachche aaye, maths test hua`, template: { name: 'centre_reminder', values: [x.name, String(days)] } }).catch(() => {});
  }
}

// Alerts for the person running the system (phone offline, unreadable bank SMS).
export async function notifyAdmin(text) {
  const phone = (env.ADMIN_WHATSAPP || '').replace(/\D/g, '').replace(/^(?=\d{10}$)/, '91');
  if (!phone) return console.warn('[admin alert]', text);
  await transport.send({ phone, open: true }, { text: `⚠️ ${ORG}: ${text}` }).catch((e) => console.error('Admin alert failed:', e.message, '|', text));
}
