// WhatsApp side, via Baileys (open source; links a normal WhatsApp number by QR).
import { makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import pino from 'pino';
import { createIntent, reportUtr, donorHistory, upiLink, rupees, UserError } from './payments.js';

export const wa = { status: 'starting', qr: null, sock: null, number: null };

const MENU = (org) => `🙏 Namaste! Welcome to *${org}* donations.

• Send an amount, e.g. *500*, to donate by UPI (0% commission: money goes straight to ${org}'s bank).
• After paying, send your *12-digit UTR / UPI ref no.*
• Send *status* to see your donations and receipts.`;

export async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState(process.env.WA_AUTH_DIR || 'wa_auth');
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({ auth: state, version, logger: pino({ level: 'warn' }) });
  wa.sock = sock;
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async ({ connection, qr, lastDisconnect }) => {
    if (qr) {
      wa.qr = qr;
      wa.status = 'scan';
      console.log('Scan with WhatsApp > Linked devices (also shown on the admin dashboard):\n' +
        await QRCode.toString(qr, { type: 'terminal', small: true }));
    }
    if (connection === 'open') {
      wa.status = 'connected';
      wa.qr = null;
      wa.number = sock.user?.id?.split(/[:@]/)[0] ?? null;
      console.log('WhatsApp connected as +' + wa.number);
    }
    if (connection === 'close') {
      wa.status = 'disconnected';
      if (lastDisconnect?.error?.output?.statusCode === DisconnectReason.loggedOut)
        console.error('WhatsApp logged out: delete the wa_auth folder and restart to link again.');
      else setTimeout(startBot, 2000);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) {
      const jid = m.key.remoteJid;
      if (m.key.fromMe || !jid || jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) continue;
      const text = (m.message?.conversation || m.message?.extendedTextMessage?.text || '').trim();
      if (!text) continue;
      // Chats may be addressed by LID; the alt JID carries the real phone number.
      const phone = (m.key.remoteJidAlt?.endsWith('@s.whatsapp.net') ? m.key.remoteJidAlt : jid).split('@')[0].split(':')[0];
      try {
        await handle(sock, { jid, phone, name: m.pushName, text });
      } catch (e) {
        const msg = e instanceof UserError ? e.message : 'Sorry, something went wrong. Please try again.';
        if (!(e instanceof UserError)) console.error('bot error:', e.message);
        await sock.sendMessage(jid, { text: msg });
      }
    }
  });
}

async function handle(sock, { jid, phone, name, text }) {
  const org = process.env.ORG_NAME || 'UPAY';
  const amount = text.match(/^(?:donate\s*)?(?:rs\.?|₹)?\s*(\d{1,7})$/i);
  if (amount) {
    const i = createIntent({ phone, name, jid, amount: Number(amount[1]), channel: 'whatsapp' });
    const pay = rupees(i.payable_paise);
    const link = process.env.PUBLIC_URL ? `Track this donation: ${process.env.PUBLIC_URL}/p/${i.token}\n\n` : '';
    await sock.sendMessage(jid, {
      image: await QRCode.toBuffer(upiLink(i), { width: 512, margin: 2 }),
      caption: `Thank you${name ? ' ' + name : ''}! 🙏
Please pay *₹${pay}* to *${process.env.UPI_VPA}*
(the extra ${i.payable_paise % 100} paise helps us find your payment instantly).
Ref: *${i.ref_code}*

Save this QR and open it in GPay / PhonePe / Paytm / BHIM (Scan → upload from gallery).

${link}Your receipt arrives here automatically within a minute of payment. 🧾`,
    });
    return;
  }
  if (/^\d{12}$/.test(text)) {
    const i = reportUtr(phone, text);
    await sock.sendMessage(jid, {
      text: i
        ? `Got it ✅ UTR ${text} noted for ₹${rupees(i.payable_paise)} (${i.ref_code}). We'll send your receipt as soon as the bank confirms.`
        : 'No pending donation found. Send an amount (e.g. *500*) to start one.',
    });
    return;
  }
  if (/^(donate|daan)$/i.test(text)) {
    await sock.sendMessage(jid, { text: 'How much would you like to donate? 🙏\nReply with an amount, e.g. *500*' });
    return;
  }
  if (/^(status|receipts?|history)$/i.test(text)) {
    const rows = donorHistory(phone);
    await sock.sendMessage(jid, {
      text: rows.length
        ? 'Your recent donations:\n' + rows.map((r) =>
          `• ₹${rupees(r.payable_paise)} (${r.ref_code}): ${r.status === 'paid' ? `✅ received, receipt ${r.receipt_no}` : r.status.replace('_', ' ')}`).join('\n')
        : 'No donations yet. Send an amount (e.g. *500*) to donate.',
    });
    return;
  }
  await sock.sendMessage(jid, { text: MENU(org) });
}

export async function notifyPaid(i) {
  if (!i?.jid && !i?.phone) return;
  const text = `✅ *Payment received*

Receipt no: *${i.receipt_no}*
Name: ${i.name || 'Donor'}
Amount: *₹${rupees(i.payable_paise)}*
Date: ${new Date(i.paid_at.replace(' ', 'T') + 'Z').toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}
Purpose: ${i.purpose || 'General donation'}${i.utr ? `\nUPI ref: ${i.utr}` : ''}${process.env.PUBLIC_URL ? `\n\n🧾 Print / save: ${process.env.PUBLIC_URL}/r/${i.token}` : ''}

Thank you for supporting ${process.env.ORG_NAME || 'UPAY'}! 💙`;
  if (wa.status !== 'connected') return console.warn(`WhatsApp offline; receipt ${i.receipt_no} not sent`);
  try {
    // Web donors never messaged us, so look their number up first.
    const jid = i.jid || (await wa.sock.onWhatsApp(`${i.phone}@s.whatsapp.net`))?.find((r) => r.exists)?.jid;
    if (!jid) return console.warn(`Receipt ${i.receipt_no}: donor's number is not on WhatsApp`);
    await wa.sock.sendMessage(jid, { text });
    console.log(`Receipt ${i.receipt_no} sent on WhatsApp`);
  } catch (e) { console.error('notify failed:', e.message); }
}

// Operational alerts (phone offline, unreadable bank SMS) to the admin's own WhatsApp.
export async function notifyAdmin(text) {
  const n = (process.env.ADMIN_WHATSAPP || '').replace(/\D/g, '');
  if (!n) return console.warn('[admin alert]', text);
  if (wa.status !== 'connected') return console.warn('[admin alert, WhatsApp offline]', text);
  await wa.sock.sendMessage(`${n.length === 10 ? '91' + n : n}@s.whatsapp.net`, { text: '⚠️ DaanSetu: ' + text })
    .catch((e) => console.error('admin alert failed:', e.message));
}
