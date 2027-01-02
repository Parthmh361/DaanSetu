// WhatsApp in and out: Meta's Cloud API when its keys are set, otherwise a normal number linked by QR (Baileys).
import QRCode from 'qrcode';
import pino from 'pino';
import { hmac, safeEq } from './secure.js';
import { UserError } from './payments.js';

const env = process.env, GRAPH = 'https://graph.facebook.com/v27.0';
export const cloudOn = () => !!(env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_ID);
export const wa = { status: 'off', qr: null, sock: null, number: null };
export const incoming = { message: async () => {}, status: () => {}, reads: () => false, group: async () => {} }; // set by the chat and group modules
export const transport = { send }; // tests put a stand-in here

// Donor numbers made up by the seed script start with 910, which no real Indian mobile does. They are never dialled.
export const isSynthetic = (phone) => /^910/.test(phone ?? '');

// to: {phone, jid, waUserId, open}; msg: {text, options, link:{title,url}, image, file:{data,name}, template:{name,values}}
async function send(to, msg) {
  if (isSynthetic(to.phone) || (env.DEMO === '1' && env.WHATSAPP === 'off')) return { simulated: true };
  if (cloudOn()) return cloudSend(to, msg);
  if (wa.status !== 'connected') throw new Error('WhatsApp is not connected');
  const jid = to.jid || (to.phone && (await wa.sock.onWhatsApp(`${to.phone}@s.whatsapp.net`))?.find((r) => r.exists)?.jid);
  if (!jid) throw new Error('This number is not on WhatsApp');
  // A linked number cannot show buttons, so options become a numbered list.
  const text = [msg.text, msg.options && msg.options.map((o, n) => `*${n + 1}.* ${o.title}${o.more ? ` (${o.more})` : ''}`).join('\n') + '\n\n_Reply with a number._', msg.link && `${msg.link.title}: ${msg.link.url}`].filter(Boolean).join('\n\n');
  const sent = await wa.sock.sendMessage(jid, msg.file ? { document: msg.file.data, mimetype: msg.file.type ?? 'application/pdf', fileName: msg.file.name, caption: text } : msg.image ? { image: msg.image, caption: text } : { text });
  return { id: sent?.key?.id };
}

async function graph(url, init = {}) {
  const r = await fetch(url, { ...init, headers: { authorization: `Bearer ${env.WHATSAPP_TOKEN}`, ...init.headers }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`WhatsApp ${r.status}: ${(await r.json().catch(() => ({}))).error?.message ?? 'no details'}`);
  return r;
}
async function upload(data, mime, name) {
  const form = new FormData();
  form.set('messaging_product', 'whatsapp');
  form.set('type', mime);
  form.set('file', new Blob([data], { type: mime }), name);
  return (await (await graph(`${GRAPH}/${env.WHATSAPP_PHONE_ID}/media`, { method: 'POST', body: form })).json()).id;
}
const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim(); // template values may not contain line breaks

async function cloudSend(to, msg) {
  const { text, options, link, image, file, template } = msg, action = (type, act) => ({ type: 'interactive', interactive: { type, body: { text }, action: act } });
  let content;
  if (!to.open) { // more than 24 hours since they wrote: only a template approved by Meta may be sent
    if (!template) throw new Error('More than 24 hours since this person wrote, and there is no approved template for this message');
    const components = [{ type: 'body', parameters: template.values.map((v) => ({ type: 'text', text: oneLine(v) })) }];
    if (file) components.unshift({ type: 'header', parameters: [{ type: 'document', document: { id: await upload(file.data, 'application/pdf', file.name), filename: file.name } }] });
    content = { type: 'template', template: { name: template.name, language: { code: env.WHATSAPP_TEMPLATE_LANG || 'en' }, components } };
  } else if (file) content = { type: 'document', document: { id: await upload(file.data, file.type ?? 'application/pdf', file.name), filename: file.name, caption: text.length > 1024 ? `${text.slice(0, 1023)}…` : text } }; // Meta refuses a longer caption; the file holds everything
  else if (image) content = { type: 'image', image: { id: await upload(image, 'image/png', 'pay.png'), caption: text } };
  else if (options?.length > 3 || options?.some((o) => o.title.length > 20)) { // a button holds 20 letters, a line of a list has room for more
    content = action('list', { button: 'Choose', sections: [{ title: 'Options', rows: options.slice(0, 10).map((o) => ({ id: o.id, title: o.title.slice(0, 24), ...((o.more || o.title.length > 24) && { description: (o.title.length > 24 ? o.title : o.more).slice(0, 72) }) })) }] });
  } else if (options?.length) content = action('button', { buttons: options.map((o) => ({ type: 'reply', reply: { id: o.id, title: o.title.slice(0, 20) } })) });
  else if (link) content = action('cta_url', { name: 'cta_url', parameters: { display_text: link.title.slice(0, 20), url: link.url } });
  else content = { type: 'text', text: { body: text } };
  const r = await graph(`${GRAPH}/${env.WHATSAPP_PHONE_ID}/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...(to.phone ? { to: to.phone } : { recipient: to.waUserId }), ...content }),
  });
  return { id: (await r.json()).messages?.[0]?.id };
}

export const verifyMeta = (raw, header) => !!env.WHATSAPP_APP_SECRET && safeEq('sha256=' + hmac(env.WHATSAPP_APP_SECRET, raw), header ?? '');

const CHATS = new Map();
// Messages of one person are handled one after another, so two quick taps cannot create two payment links.
export function inOrder(key, job) {
  const next = (CHATS.get(key) ?? Promise.resolve()).then(job).catch((e) => console.error('Chat error:', e)).finally(() => { if (CHATS.get(key) === next) CHATS.delete(key); });
  CHATS.set(key, next);
  return next;
}
const receive = (m) => inOrder(m.phone ?? m.waUserId ?? m.jid, () => incoming.message(m));

const MAX_FILE = 25e6, TOO_BIG = 'This file is too big for WhatsApp. Please add it on the Today page.';
async function download(id) {
  const { url, file_size: size } = await (await graph(`${GRAPH}/${encodeURIComponent(id)}`)).json();
  if (!/^https:\/\/[\w.-]+\.(?:fbsbx\.com|facebook\.com|whatsapp\.net)\//.test(url)) throw new Error('Unexpected media address');
  if (size > MAX_FILE) throw new UserError(TOO_BIG);
  return Buffer.from(await (await graph(url)).arrayBuffer());
}
export function cloudWebhook(body) {
  const jobs = [];
  for (const { value: v } of (body.entry ?? []).flatMap((e) => e.changes ?? [])) {
    for (const s of v?.statuses ?? []) incoming.status({ id: s.id, status: s.status, error: s.errors?.[0]?.title });
    for (const m of v?.messages ?? []) {
      const who = v.contacts?.find((c) => c.user_id && c.user_id === m.from_user_id) ?? v.contacts?.[0], pick = m.interactive?.button_reply ?? m.interactive?.list_reply;
      jobs.push(receive({
        // People with a WhatsApp username may hide their number; then only this business-scoped ID arrives.
        id: m.id, phone: m.from ?? null, waUserId: m.from_user_id ?? who?.user_id ?? null, jid: null, name: who?.profile?.name ?? null,
        text: (m.text?.body ?? m.image?.caption ?? m.document?.caption ?? pick?.title ?? m.button?.text ?? '').trim(), choice: pick?.id ?? m.button?.payload ?? null, voice: m.type === 'audio',
        photo: m.type === 'image' ? () => download(m.image.id) : null, file: m.type === 'document' ? { name: m.document.filename ?? 'file', read: () => download(m.document.id) } : null,
      }));
    }
  }
  return Promise.all(jobs);
}

// The groups this number is a member of, so the admin can choose which ones may be read. The official Cloud API has none.
export const myGroups = async () => (wa.sock && wa.status === 'connected' ? Object.values(await wa.sock.groupFetchAllParticipating()).map((g) => ({ jid: g.id, name: g.subject })) : []);

const LINKED_STATUS = { 2: 'sent', 3: 'delivered', 4: 'read', 5: 'read' };
export async function connect() {
  if (cloudOn()) {
    const me = await (await graph(`${GRAPH}/${env.WHATSAPP_PHONE_ID}?fields=display_phone_number`)).json();
    if (wa.status !== 'connected') console.log(`WhatsApp Cloud API ready as ${me.display_phone_number}`);
    return Object.assign(wa, { status: 'connected', number: me.display_phone_number?.replace(/\D/g, '') ?? null });
  }
  const { makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, downloadMediaMessage, normalizeMessageContent } = await import('@whiskeysockets/baileys');
  wa.status = 'starting';
  const { state, saveCreds } = await useMultiFileAuthState(env.WA_AUTH_DIR || 'wa_auth');
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({ auth: state, version, logger: pino({ level: 'warn' }) });
  wa.sock = sock;
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async ({ connection, qr, lastDisconnect }) => {
    if (qr) {
      Object.assign(wa, { qr, status: 'scan' });
      console.log('Scan with WhatsApp > Linked devices (also shown on the dashboard):\n' + await QRCode.toString(qr, { type: 'terminal', small: true }));
    }
    if (connection === 'open') {
      Object.assign(wa, { status: 'connected', qr: null, number: sock.user?.id?.split(/[:@]/)[0] ?? null });
      console.log('WhatsApp connected as +' + wa.number);
    }
    if (connection === 'close') {
      wa.status = 'disconnected';
      if (lastDisconnect?.error?.output?.statusCode === DisconnectReason.loggedOut) console.error('WhatsApp logged out: delete the wa_auth folder and restart to link again.');
      else setTimeout(() => connect().catch((e) => { wa.status = 'error'; console.error('WhatsApp failed to reconnect:', e.message); }), 2000);
    }
  });
  sock.ev.on('messages.update', (list) => { for (const u of list) if (u.key.fromMe && LINKED_STATUS[u.update.status]) incoming.status({ id: u.key.id, status: LINKED_STATUS[u.update.status] }); });
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) {
      const jid = m.key.remoteJid;
      if (m.key.fromMe || !jid || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) continue;
      const group = jid.endsWith('@g.us');
      if (group && !incoming.reads(jid)) continue; // a group nobody switched on is not even opened
      const c = normalizeMessageContent(m.message), text = (c?.conversation || c?.extendedTextMessage?.text || c?.imageMessage?.caption || c?.documentMessage?.caption || '').trim();
      if (!text && !c?.imageMessage && !c?.audioMessage && !c?.documentMessage) continue;
      const fetchIt = () => downloadMediaMessage(m, 'buffer', {}), photo = c.imageMessage ? fetchIt : null, doc = c.documentMessage;
      if (group) { inOrder(jid, () => incoming.group({ jid, at: Number(m.messageTimestamp) * 1000 || Date.now(), text, photo })); continue; }
      // Chats may be addressed by LID; the alt JID carries the real phone number.
      const real = m.key.remoteJidAlt?.endsWith('@s.whatsapp.net') ? m.key.remoteJidAlt : jid.endsWith('@s.whatsapp.net') ? jid : null;
      receive({ id: m.key.id, phone: real?.split('@')[0].split(':')[0] ?? null, waUserId: null, jid, name: m.pushName ?? null, text, choice: null, voice: !!c.audioMessage, photo, file: doc ? { name: doc.fileName ?? 'file', read: () => { if (Number(doc.fileLength) > MAX_FILE) throw new UserError(TOO_BIG); return fetchIt(); } } : null });
    }
  });
}
