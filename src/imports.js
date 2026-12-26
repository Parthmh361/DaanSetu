// One way in for every outside record: bank SMS, bank statements, Razorpay exports, the offline form and platform donor files.
// Matching order: payment ID, the donor's own request or payment reference, phone or email, a UPI ID staff have named before. What is left becomes one question.
import { all, get, run, tx, audit, addTask, setting, istDay, MINE } from './db.js';
import { sha256 } from './secure.js';
import { readCause, sameName, nameWords, niceDate } from './text.js';
import { readTable, snake, pickColumn, day, monthFirst } from './sheet.js';
import { looksLikeExpenses, importExpenses } from './ledger.js';
import { correctDonation, mergeDonors } from './donors.js';
import { findIntent, settle, recordRefund, findDonor, upsertDonor, normalPhone, normalEmail, toPaise, inr, clean, nextReceiptNo, UserError } from './payments.js';

// Which column holds what, tried in order against the header in lower_snake_case.
const FIELDS = {
  razorpay: {
    id: [/^payment_id$/, /^id$/], amount: [/^amount$/], refunded: [/^amount_refunded$/], status: [/^status$/], method: [/method$/], date: [/^captured_at$/, /^created_at$/],
    name: [/name$/], phone: [/contact|phone|mobile/], email: [/email/], text: [/^description$/], currency: [/^currency$/], abroad: [/^international$/],
  },
  offline: {
    date: [/^date/, /timestamp|date/], name: [/donor.*name|^name/], phone: [/phone|mobile|contact|whatsapp/], email: [/e_?mail/], amount: [/amount/], method: [/mode|method/],
    cause: [/cause|purpose/], centre: [/cent(re|er)/], collected: [/collected/], banked: [/deposited/], id: [/ref|utr|transaction/],
  },
  bank: { date: [/date/], text: [/narration|description|particulars|remarks/], amount: [/credit|deposit/, /amount/], id: [/utr|ref/] },
  platform: {
    id: [/(donation|transaction|txn|payment|order)_?(id|no|number)/, /^id$/], date: [/date/, /created/], name: [/donor.*name|^name|full_name/], phone: [/phone|mobile|contact/], email: [/e_?mail/],
    amount: [/amount/], cause: [/cause|purpose|campaign|project/], currency: [/^currency$/],
  },
};
function detect(heads) {
  const has = (re) => heads.some((h) => re.test(h)), words = has(/narration|description|particulars|remarks/);
  return has(/^(payment_id|id)$/) && has(/^(amount_refunded|customer_contact|order_id|card_id)$/) ? 'razorpay'
    : words && has(/credit|deposit(?!ed_by)/) ? 'bank'
    : words && has(/amount/) && has(/voucher|paid_to/) ? 'unclear' // money going out can look like a list of donations: a person must say which it is
    : has(/amount/) && has(/collected|deposited_by|mode/) && has(/name/) ? 'offline'
    : has(/amount/) && has(/name|e_?mail|phone|mobile/) ? 'platform'
    : words && has(/amount/) ? 'unclear' : null;
}
const fieldsOf = (source, row) => {
  const names = Object.keys(row), heads = names.map(snake);
  return Object.fromEntries(Object.entries(FIELDS[source] ?? {}).map(([k, tries]) => [k, clean(row[names[pickColumn(heads, tries)]], 500)]));
};

const METHODS = [[/upi|gpay|google ?pay|phone ?pe|paytm|bhim/i, 'upi'], [/cash|cdm/i, 'cash'], [/che?que|chq|clg/i, 'cheque'], [/card/i, 'card'], [/wallet/i, 'wallet'], [/net ?bank/i, 'netbanking'], [/neft|imps|rtgs|bank|transfer/i, 'bank']];
const methodOf = (s, other) => METHODS.find(([re]) => re.test(s ?? ''))?.[1] ?? other;
// Short references (cheque numbers, "0000") repeat across banks and years, so they cannot prove that two rows are one payment.
const uniqueRef = (v) => (/^(?=.*[1-9])[a-z0-9_]{10,}$/i.test(v ?? '') ? v : null);

const ask = (what, text) => { throw Object.assign(new UserError(text), { ask: what }); };
// One worksheet -> rows ready to import. Throws a UserError the page can show.
export function readFile(rows, { source, unit } = {}) {
  if (!Array.isArray(rows)) rows = readTable(rows)[0]?.rows ?? [];
  const h = rows.slice(0, 40).findIndex((r) => (source ? pickColumn(r.map(snake), FIELDS[source]?.amount ?? []) >= 0 && r.filter((c) => c.trim()).length > 2 : detect(r.map(snake))));
  if (h < 0) throw new UserError('Could not find the row with the column names. Please choose above what is in the file, or add a row with column names.');
  const heads = rows[h].map((c, i) => c.trim() || `column ${i + 1}`);
  source ??= detect(heads.map(snake));
  if (source === 'unclear') ask('source', 'Is this money that came in, or money that was spent? The columns do not say.');
  const raw = rows.slice(h + 1).map((r) => Object.fromEntries(heads.map((c, i) => [c, (r[i] ?? '').trim()])));
  const read = raw.map((row) => ({ row, f: fieldsOf(source, row) })).filter(({ f }) => toPaise(f.amount ?? '')); // debits and blank lines have no amount
  if (source === 'razorpay') unit ??= razorpayUnit(read.map(({ f }) => f));
  const americans = monthFirst(read.map(({ f }) => f.date)), seen = new Map(), paise = (v) => (unit === 'paise' ? Math.round(Number(v)) : toPaise(v)) || 0;
  return {
    source,
    rows: read.map(({ row, f }) => {
      const date = day(f.date, americans), amount = paise(f.amount), refunded = f.refunded ? paise(f.refunded) : 0;
      const same = JSON.stringify([source, date, amount, refunded, ...Object.entries(f).filter(([k]) => !['date', 'amount', 'refunded'].includes(k))]), nth = (seen.get(same) ?? 0) + 1; // CSV and Excel write "500" and "500.00" for one amount
      seen.set(same, nth); // two people can give the same cash amount on the same day: equal rows stay separate, yet a repeated file is recognised
      return {
        source, json: JSON.stringify(row), hash: sha256(`${same}|${nth}`), date, amount, refunded,
        ref: source === 'bank' ? uniqueRef(f.id) ?? f.text?.match(/(?<!\d)\d{12}(?!\d)/)?.[0] ?? null : uniqueRef(f.id),
        name: f.name?.slice(0, 100) ?? null, phone: normalPhone(f.phone), email: normalEmail(f.email), text: f.text ?? '', f,
      };
    }),
  };
}

// Razorpay does not document whether exported amounts are rupees or paise, and guessing wrong is a 100x error.
function razorpayUnit(rows) {
  if (rows.some((f) => f.amount.includes('.'))) return 'rupees';
  for (const f of rows) {
    const known = f.id && get('SELECT amount_paise FROM donation WHERE gateway_id = ?', f.id)?.amount_paise;
    if (known) return Number(f.amount) === known ? 'paise' : 'rupees';
  }
  if (rows.length) ask('unit', `Is the first amount in this file ${inr(Number(rows[0].amount) * 100)} or ${inr(Number(rows[0].amount))}? Razorpay files do not say.`);
}

const PLATFORM = /give ?india|milaap|ketto|impact ?guru|danamojo|give\.?do|benevity/i, INTEREST = /\bint(?:erest)?\.?[\s:-]*(?:pd|paid|cr|credit(?:ed)?)\b|\b(?:sb|sbi|savings?) int(?:erest)?\b/i;
const NOT_NAMES = new Set(['upi', 'neft', 'imps', 'rtgs', 'cash', 'deposit', 'dep', 'by', 'to', 'from', 'transfer', 'trf', 'bank', 'donation', 'the', 'ref', 'no', 'cr', 'dr', 'self', 'cdm', 'okaxis', 'oksbi', 'okhdfcbank', 'okicici', 'ybl', 'paytm', 'ibl', 'axl']);
const mentions = (text, name) => { const said = nameWords(text), want = nameWords(name); return want.length > 0 && want.every((w) => w.length > 2 && said.includes(w)); };

// Donor names for one file: by word, to search a bank narration, and whole, to compare two names. Built once, so large files stay fast.
const put = (map, key, d) => (map.has(key) ? map.get(key).push(d) : map.set(key, [d]));
const wholeName = (words) => [...words].sort().join(' ');
function addName(ix, { id, name }) {
  const words = nameWords(name), d = { id, name, words };
  put(ix.whole, wholeName(words), d);
  if (words.length > 1 && words.every((w) => w.length > 2)) { ix.list.push(d); for (const w of words) put(ix.word, w, d); }
}
function nameIndex() {
  const ix = { word: new Map(), whole: new Map(), list: [] };
  for (const d of all('SELECT id, name FROM donor WHERE name IS NOT NULL AND merged_into IS NULL')) addName(ix, d);
  return ix;
}

// ---------- Whose UPI ID is it? ----------
// The ID as the bank writes it. SBI cuts it off, so there its first part counts together with the bank and the name.
export function payerKey(text) {
  const t = String(text ?? ''), own = (process.env.UPI_VPA ?? '').toLowerCase();
  const id = t.split(/^UPI-/i.test(t) ? /[\s/*|,:;()-]+/ : /[\s/*|,:;()]+/).map((w) => w.toLowerCase().replace(/\.$/, '')).find((w) => /^[\w.-]{2,}@[a-z][a-z0-9]{2,}$/.test(w) && w !== own);
  const cut = t.match(/UPI\/CR\/\d{12}\/([^/]{2,})\/([A-Z]{4})\/([\w.-]{3,})/i);
  return id ?? (cut ? cut.slice(1).join('|').toLowerCase().trim() : null);
}
// The payer's name, read only where a bank always writes it: HDFC, Axis and SBI, ICICI and Kotak, NEFT at HDFC, NEFT and IMPS elsewhere.
const NAME = '([A-Z][A-Z .]{2,60}?)', IFSC = '[A-Z]{4}0[A-Z0-9]{6}';
const NAMED = [`UPI-${NAME}-[\\w.-]+@`, `UPI/(?:P2[AM]|CR)/\\d{12}/${NAME}/`, `UPI/${NAME}/(?:[\\w.-]+@|\\d{12})`, `NEFT[ /-]*CR[ /-]*${IFSC}[ /-]+${NAME}(?:[/-]|$)`, `(?:NEFT|RTGS|IMPS)(?:/P2A)?[/*-](?:${IFSC}[/*-])?[A-Z0-9]{8,22}[/*-]${NAME}(?:[/*-]|$)`].map((re) => new RegExp(re, 'i'));
export function payerName(text) {
  const name = NAMED.map((re) => text.match(re)?.[1].trim()).find((n) => n && !/\b(?:upi|payment|paid|sent|using|bank|transfer|donation|collect|request)\b/i.test(n));
  return name?.toLowerCase().replace(/(?<![a-z])[a-z]/g, (c) => c.toUpperCase()) ?? null;
}
const COMPANY = /\b(?:pvt|private|ltd|limited|llp|foundation|trust|enterprises?|industries|technologies|software|corporation)\b/i;
const ROOT = 'coalesce(d.merged_into, d.id)';
const knownPayer = (key) => key && get(`SELECT p.collector, ${ROOT} AS donor FROM payer p LEFT JOIN donor d ON d.id = p.donor_id WHERE p.key = ?`, key);
function phoneIn(key) { // many UPI IDs start with the payer's mobile number
  const mobile = key?.split('|').at(-1).split('@')[0].match(/(?<!\d)(?:91)?([6-9]\d{9})(?!\d)/)?.[1], hit = mobile ? all(`SELECT DISTINCT ${ROOT} AS id FROM donor d WHERE d.phone = ?`, `91${mobile}`) : [];
  return hit.map((d) => d.id);
}
const asked = (r) => r.key && get("SELECT 1 FROM raw_import WHERE payer = ? AND id != ? AND status = 'review' AND ask = 'who'", r.key, r.rawId); // its question is still open: one answer settles both
const learn = (key, { donor = null, collector = null }, by) => key && run(`INSERT INTO payer(key, donor_id, collector, learned_by) VALUES (?,?,?,?)
  ON CONFLICT(key) DO UPDATE SET donor_id = excluded.donor_id, collector = excluded.collector, learned_by = excluded.learned_by, learned_at = datetime('now')`, key, donor, collector, by);

// Up to three donors a payment could come from, by name, usual amount and rhythm. It only suggests: staff decide.
function likely(ix, r) {
  const said = nameWords(r.text).filter((w) => !NOT_NAMES.has(w)), joined = (r.key?.split('|').at(-1).split('@')[0] ?? '').replace(/[^a-z]/g, ''), near = new Map();
  for (const w of new Set(said)) for (const d of ix.word.get(w) ?? []) {
    const rest = d.words.filter((x) => !said.includes(x));
    if (!rest.length) near.set(d.id, 5); else if (d.words.length - rest.length === 1 && rest.every((x) => said.some((s) => s !== w && s[0] === x[0] && s.length < 4))) near.set(d.id, Math.max(near.get(d.id) ?? 0, 2)); // "rk.sharma" can be Rakesh Sharma
  }
  if (joined.length > 5) for (const d of ix.list) if (!near.has(d.id) && d.words.every((w) => joined.includes(w))) near.set(d.id, 4); // "rakeshsharma82"
  return [...near].map(([id, points]) => {
    const g = get(`SELECT max(amount_paise = ?) AS same, julianday(?) - julianday(max(date(received_at))) AS ago FROM donation WHERE status = 'received' AND donor_id ${MINE}`, r.amount, r.date ?? istDay(), id, id);
    return { id, points: points + (g.same ? 3 : 0) + ((g.ago > 24 && g.ago < 36) || (g.ago > 350 && g.ago < 380) ? 2 : 0) };
  }).filter((d) => d.points > 3).sort((a, b) => b.points - a.points || a.id - b.id).slice(0, 3).map((d) => d.id);
}

// ---------- What a line becomes ----------
// Payments from before the app's first day are recorded as they are: that cash was banked and those donors had their receipt long ago.
const old = (r) => !!setting('thankFrom') && r.date < setting('thankFrom');
const numbered = (r) => !['razorpay', 'platform'].includes(r.source) && !old(r); // those two number their receipts themselves
const thanks = (r, id) => (setting('thankFrom') && !old(r) && r.source !== 'platform' && r.date > istDay(Date.now() - 31 * 864e5) ? [id] : []);
const BIG = 500000; // paise. A smaller payment from somebody new gets a record of its own without a question
const waits = (r) => r.source === 'offline' && !old(r); // money on the offline form is with a volunteer until the bank shows it
function addDonation(r, donorId, { status, by, payer = null, note = null, method, receipt = false }) {
  const f = r.f ?? {}, cause = f.cause ? readCause(f.cause, setting('causes')).cause ?? f.cause.slice(0, 80) : null, isBank = r.source === 'bank' || r.source === 'sms';
  const centre = f.centre && get('SELECT id FROM centre WHERE lower(name) = lower(?)', f.centre), campaign = get("SELECT id FROM campaign WHERE instr(lower(?), lower(name)) ORDER BY id DESC", `${f.cause ?? ''} ${r.source === 'razorpay' ? r.text : ''}`);
  const id = Number(run(`INSERT INTO donation(donor_id, amount_paise, method, channel, cause, centre_id, campaign_id, status, gateway_id, received_at, payer_name, deposited_by, receipt_no, confirmed_by, note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    donorId, r.amount, method ?? methodOf(isBank ? r.text : f.method, isBank ? 'bank' : 'other'),
    r.source === 'sms' ? 'bank' : r.source, cause, centre?.id ?? null, campaign?.id ?? null, status, r.ref, `${r.date ?? istDay()} 06:30:00`, payer, f.banked ?? f.collected ?? null,
    receipt ? nextReceiptNo() : null, by, note ?? (f.centre && !centre ? `Centre on the form: ${f.centre}` : null)).lastInsertRowid);
  if (r.refunded && r.ref) recordRefund(r.ref, r.refunded, by);
  if (r.amount >= setting('largeDonation') * 100 && r.date > istDay(Date.now() - 30 * 864e5)) addTask('Large donation', donorId, `Call to thank for ${inr(r.amount)} received on ${niceDate(r.date)}`);
  return id;
}
// Cash that staff confirmed with the deposit slip, before the bank line came. The same money must not count twice.
function slipFor(r) {
  const by = new Map();
  for (const g of all(`SELECT id, amount_paise, deposited_by FROM donation WHERE status = 'received' AND channel = 'offline' AND method IN ('cash','cheque') AND gateway_id IS NULL AND receipt_no IS NOT NULL
    AND date(received_at) BETWEEN date(?, '-30 days') AND date(?, '+1 day')`, r.date ?? istDay(), r.date ?? istDay())) put(by, g.deposited_by, g);
  for (const list of by.values()) { const one = list.filter((g) => g.amount_paise === r.amount); if (list.reduce((n, g) => n + g.amount_paise, 0) === r.amount) return list; if (one.length) return one.slice(0, 1); }
  return null;
}
// The bank shows money that donors gave in cash. How they gave (cash) does not change.
const refs = (r, i) => `${r.ref ?? `line ${r.rawId}`}${i ? `#${i + 1}` : ''}`;
const banked = (donations, r, by) => donations.map((g, i) => {
  run("UPDATE donation SET status = 'received', gateway_id = coalesce(gateway_id, ?), receipt_no = ?, confirmed_by = ? WHERE id = ?", refs(r, i), g.receipt_no ?? nextReceiptNo(), by, g.id);
  return g.id;
});

const unsure = (ids) => `${ids.length === 1 ? `It could be ${get('SELECT name FROM donor WHERE id = ?', ids[0]).name}` : `It could be one of ${ids.length} donors`}, but a name alone is not proof`;
// ask names the question staff get. paid: donations whose donors are thanked now.
function decide(r, by, index) {
  const review = (ask, reason, { donor, donation, likely: who } = {}) => ({ status: 'review', ask, reason, donor, donation, who }), isBank = r.source === 'bank' || r.source === 'sms';
  if (r.ref) {
    const known = get('SELECT id FROM donation WHERE gateway_id = ?', r.ref);
    if (known) {
      const refunded = recordRefund(r.ref, r.refunded, by);
      return { status: 'duplicate', reason: refunded ? `Already donation ${known.id}; its refund is now recorded` : `Already recorded as donation ${known.id}`, done: known.id };
    }
    const earlier = get(`SELECT id, source, status FROM raw_import WHERE external_id = ? AND id != ? AND status != 'duplicate' AND (source = ? OR (? AND source IN ('sms','bank'))) ORDER BY id LIMIT 1`,
      r.ref, r.rawId, r.source, isBank ? 1 : 0);
    // The statement says who paid, the SMS often does not. So an SMS nobody has decided yet gives way to its statement line.
    if (earlier && r.source === 'bank' && earlier.source === 'sms' && ['review', 'unidentified'].includes(earlier.status)) run("UPDATE raw_import SET status = 'duplicate', reason = ? WHERE id = ?", `The bank statement has it as line ${r.rawId}`, earlier.id);
    else if (earlier) return { status: 'duplicate', reason: `Same payment reference as line ${earlier.id}` };
  }
  const { status, abroad, currency } = r.f ?? {};
  if (r.source === 'razorpay' && !/^(captured|refunded|partially_refunded)$/i.test(status ?? 'captured')) return { status: 'ignored', reason: `Payment ${status}: no money was received` };
  if (isBank && /razorpay/i.test(r.text)) return { status: 'ignored', reason: 'Razorpay settlement: the donations inside it come from the Razorpay file' };
  if (isBank && INTEREST.test(r.text)) return { status: 'ignored', reason: 'Bank interest, not a donation' };
  if (isBank && PLATFORM.test(r.text)) return review('payout', 'Payout from a giving website: import its donor file, then set this line aside');

  const link = r.source === 'razorpay' && r.text.match(/^#(\w{10,})$/)?.[1];
  const intent = link ? get("SELECT * FROM intent WHERE link_id = 'plink_' || ? AND payable_paise = ?", link, r.amount) : isBank ? findIntent({ amount_paise: r.amount, narration: r.text, utr: r.ref }) : null;
  if (intent) {
    const paid = settle(intent.id, { ref: r.ref, by, method: link ? methodOf(r.f.method, 'other') : 'upi' });
    if (paid) { if (isBank) remember(r, intent.donor_id, by); return { status: 'matched', reason: `Payment request ${intent.ref_code}`, done: paid, paid: [paid] }; }
    const donation = get('SELECT id, gateway_id FROM donation WHERE intent_id = ? ORDER BY id DESC LIMIT 1', intent.id);
    if (donation && r.ref && donation.gateway_id && donation.gateway_id !== r.ref) return review('twice', `Same amount as donation ${donation.id} but a new bank reference: the donor may have paid twice`, { donor: intent.donor_id, donation: donation.id });
    if (donation && r.ref && !donation.gateway_id) run('UPDATE donation SET gateway_id = ? WHERE id = ?', r.ref, donation.id);
    return { status: 'duplicate', reason: `Confirms donation ${donation?.id ?? ''}`.trim(), done: donation?.id };
  }
  if (/^(true|yes|1)$/i.test(abroad ?? '') || (currency && !/^inr$/i.test(currency))) return review('abroad', 'Foreign payment: check that UPAY may accept it (FCRA) before recording it');

  const nameOf = (id) => get('SELECT name FROM donor WHERE id = ?', id).name;
  const claims = isBank && r.ref ? all(`SELECT ${ROOT} AS donor, max(c.amount_paise) AS paise FROM claim c JOIN donor d ON d.id = c.donor_id WHERE c.utr = ? GROUP BY 1`, r.ref) : [];
  if (claims.length > 1 || (claims[0]?.paise && claims[0].paise !== r.amount)) return review('who', claims.length > 1 ? `${claims.length} donors say they made this payment` : `${nameOf(claims[0].donor) ?? 'The donor'} says it was ${inr(claims[0].paise)}`, { likely: claims.slice(0, 3).map((c) => c.donor) });
  const byPhone = r.phone && findDonor({ phone: r.phone }), byEmail = r.email && findDonor({ email: r.email }), payer = isBank ? knownPayer(r.key) : null, mobiles = isBank && !payer ? phoneIn(r.key) : [], byMobile = mobiles.length === 1 ? mobiles[0] : null;
  if (byPhone && byEmail && byPhone !== byEmail) return review('who', `The phone belongs to ${nameOf(byPhone) ?? 'one donor'} and the email to ${nameOf(byEmail) ?? 'another'}`, { donor: byPhone, likely: [byPhone, byEmail] });
  const donor = claims[0]?.donor || byPhone || byEmail || payer?.donor || byMobile;
  if (donor) {
    const name = nameOf(donor);
    if (name && r.name && !sameName(name, r.name)) return review('family', `This ${byPhone ? 'phone' : 'email'} belongs to ${name}, but the row says ${r.name}. Families often share one`, { donor });
    // The same donation may be on the offline form and in a payment file.
    const twin = r.source !== 'razorpay' && r.date && get(`SELECT g.id FROM donation g JOIN donor d ON d.id = g.donor_id WHERE ${ROOT} = ? AND g.amount_paise = ?
      AND g.status IN ('received','pending') AND g.channel != ? AND date(g.received_at) BETWEEN date(?, '-3 days') AND date(?, '+3 days') LIMIT 1`, donor, r.amount, r.source === 'sms' ? 'bank' : r.source, r.date, r.date);
    if (twin) return review('same', `Looks like donation ${twin.id}: same donor and amount within 3 days`, { donor, donation: twin.id });
    if (isBank) {
      remember(r, donor, by, !claims.length);
      return create(donor, claims.length ? 'The donor sent this payment reference' : payer ? 'This UPI ID is known' : 'The UPI ID holds the donor’s mobile number');
    }
  }
  if (isBank) {
    const waiting = all(`SELECT g.id, g.donor_id, g.method, g.deposited_by, g.amount_paise, g.receipt_no, d.name, date(g.received_at) AS day FROM donation g JOIN donor d ON d.id = g.donor_id
      WHERE g.status = 'pending' AND date(g.received_at) BETWEEN date(?, '-30 days') AND date(?, '+1 day') ORDER BY g.id`, r.date ?? istDay(), r.date ?? istDay()), sum = (list) => list.reduce((n, g) => n + g.amount_paise, 0);
    if (payer) { // a volunteer who banks collected cash
      const theirs = waiting.filter((g) => sameName(g.deposited_by, payer.collector)), same = theirs.filter((g) => g.amount_paise === r.amount), fits = sum(theirs) === r.amount ? theirs : same.length === 1 ? same : null;
      if (fits?.length) { const ids = banked(fits, r, by); return { status: 'matched', reason: `Cash banked by ${payer.collector}`, done: ids[0], paid: ids.flatMap((id) => thanks(r, id)) }; }
      return review('cashes', `${payer.collector} banked ${inr(r.amount)}, but the cash waiting from them is ${inr(sum(theirs))}`, { donation: theirs[0]?.id });
    }
    // A UPI payment or transfer from somebody else is their own donation, even if cash of the same amount is waiting: that comes from the person who has it.
    const theirOwn = payerName(r.text) && !/cash|cdm|\bdep\b|deposit|che?que|chq|clg/i.test(r.text), equal = waiting.filter((g) => g.amount_paise === r.amount), named = equal.filter((g) => mentions(r.text, g.deposited_by) || mentions(r.text, g.name)), same = theirOwn && !named.length ? equal.filter((g) => !g.deposited_by) : equal;
    const one = named.length === 1 ? named[0] : same.length === 1 ? same[0] : null;
    if (one) return review('cash', `${one.method === 'cash' ? 'Cash' : 'Donation'} from ${one.name ?? 'a donor'} on ${niceDate(one.day)} is waiting for this amount${named.length ? `, and the name in this entry matches (${mentions(r.text, one.deposited_by) ? one.deposited_by : one.name})` : ''}`, { donor: one.donor_id, donation: one.id });
    if (same.length) return review('cashes', `${same.length} donations of this amount are waiting for a bank entry`, { donation: same[0].id });
    const mine = waiting.filter((g) => mentions(r.text, g.deposited_by));
    if (mine.length) return review('cashes', `${mine[0].deposited_by} still has ${inr(sum(mine))} from ${mine.length} ${mine.length === 1 ? 'donor' : 'donors'}`, { donation: mine[0].id }); // a volunteer who banks collected cash is not its donor
  }
  const slip = isBank && slipFor(r);
  if (slip) return review('same', `${slip[0].deposited_by ?? 'Staff'} already confirmed this cash with a deposit slip`, { donation: slip[0].id });
  if (donor) return create(donor, 'Matched by ' + (byPhone ? 'phone' : 'email'));
  const alike = mobiles.length ? mobiles.slice(0, 3) : isBank ? likely(index(), r) : r.name ? (index().whole.get(wholeName(nameWords(r.name))) ?? []).slice(0, 3).map((d) => d.id) : [];
  if (alike.length) return review('who', mobiles.length ? `${mobiles.length} donors share the mobile number in this UPI ID` : unsure(alike), { donor: alike.length === 1 ? alike[0] : null, likely: alike });
  // An SMS seldom names the payer, so it waits for its statement line. There a new payer becomes a person as the bank writes them, and the next payment from this ID is theirs.
  const name = r.source === 'bank' ? payerName(r.text) ?? r.key?.split('|').at(-1) : isBank ? null : r.name;
  if (!(r.phone || r.email || name) || /^anonym/i.test(name ?? '')) return { status: 'unidentified', ask: 'who', reason: 'No phone, email, reference or known name' };
  if (isBank && (r.amount >= BIG || asked(r))) return review('who', `Nobody called ${name} has given before`);
  const added = isBank ? Number(run('INSERT INTO donor(name, type) VALUES (?,?)', name, COMPANY.test(name) ? 'corporate' : 'individual').lastInsertRowid) : upsertDonor({ phone: r.phone, email: r.email, name, trusted: true });
  if (name) addName(index(), { id: added, name }); // the next line of this file may name the same person
  if (isBank) learn(r.key, { donor: added }, by);
  return create(added, 'New donor');

  function create(donorId, reason) {
    upsertDonor({ phone: r.phone, email: r.email, name: r.name, trusted: true });
    const wait = waits(r), done = addDonation(r, donorId, { status: wait ? 'pending' : 'received', by, receipt: !wait && numbered(r) });
    return { status: 'matched', reason: wait ? `${reason}; waiting for the bank entry` : reason, done, paid: wait ? [] : thanks(r, done) };
  }
}
// The donor proved this payment, so its UPI ID is theirs too, as long as the bank names nobody else. A known ID stays with the person staff chose.
function remember(r, donorId, by, sure = false) {
  const name = get('SELECT name FROM donor WHERE id = ?', donorId)?.name;
  if (r.key && !knownPayer(r.key) && (sure || (name && nameWords(name).every((w) => r.text.toLowerCase().includes(w))))) learn(r.key, { donor: donorId }, by);
}

const write = (rawId, d) => run('UPDATE raw_import SET status = ?, ask = ?, likely = ?, reason = ?, suggest_donor_id = ?, suggest_donation_id = ?, donation_id = ? WHERE id = ?',
  d.status, d.ask ?? null, d.who?.length ? JSON.stringify(d.who) : null, d.reason, d.donor ?? null, d.donation ?? null, d.done ?? null, rawId);
function importRows(rows, { by, file = null }) {
  let names;
  const index = () => (names ??= nameIndex());
  return rows.map((r) => {
    if (r.source === 'bank' || r.source === 'sms') r.key = payerKey(r.text);
    const ins = run(`INSERT INTO raw_import(source, file, row_json, row_hash, txn_date, amount_paise, external_id, name, phone, email, payer, status) VALUES (?,?,?,?,?,?,?,?,?,?,?, 'review') ON CONFLICT(row_hash) DO NOTHING`,
      r.source, file, r.json, r.hash, r.date, r.amount, r.ref, r.name ?? null, r.phone ?? null, r.email ?? null, r.key ?? null);
    if (!ins.changes) return { status: 'duplicate', repeated: true };
    r.rawId = Number(ins.lastInsertRowid);
    const d = decide(r, by, index);
    write(r.rawId, d);
    return { ...d, rawId: r.rawId };
  });
}

// The whole file goes in or none of it does.
export function importFile(data, { source, unit, centre, month, file }, by) {
  const sheets = readTable(data);
  if (source === 'expense' || (!source && looksLikeExpenses(sheets))) return importExpenses(sheets, { centre, month, file: clean(file, 120) }, by);
  const read = readFile(sheets[0]?.rows ?? [], { source, unit });
  const results = tx(() => importRows(read.rows, { by, file: clean(file, 120) }));
  const out = { source: read.source, rows: results.length, matched: 0, review: 0, duplicate: 0, unidentified: 0, ignored: 0 };
  for (const r of results) out[r.status]++;
  audit(by, 'import', clean(file, 120), out);
  return { ...out, paid: results.flatMap((r) => r.paid ?? []) }; // their donors are thanked now
}

// A single credit read from the bank's SMS.
export function recordCredit({ amount_paise, narration = '', utr = null, txn_date = null }, by) {
  const [r] = tx(() => importRows([{
    source: 'sms', json: JSON.stringify({ narration, date: txn_date }), hash: sha256(['sms', txn_date, amount_paise, narration, utr].join('|')),
    date: day(txn_date) ?? istDay(), amount: amount_paise, ref: utr, text: narration, refunded: 0,
  }], { by }));
  return { status: r.status, paid: r.paid ?? [] };
}
// A payment on the NGO's own Razorpay page, told by Razorpay's signed webhook.
export function recordPayment(p, by) {
  const row = { payment_id: p.id, status: p.status, method: p.method, currency: p.currency, international: String(!!p.international), description: p.description ?? '', name: p.notes?.name ?? p.card?.name ?? '', contact: p.contact ?? '', email: p.email ?? '' };
  const [r] = tx(() => importRows([{
    source: 'razorpay', json: JSON.stringify(row), hash: sha256(`razorpay|${p.id}`), date: istDay(p.created_at * 1000), amount: p.amount, refunded: p.amount_refunded ?? 0, ref: p.id,
    name: clean(row.name), phone: normalPhone(row.contact), email: normalEmail(row.email), text: row.description, f: fieldsOf('razorpay', row),
  }], { by }));
  return r.paid ?? [];
}
// Cash typed as one sentence. It goes the same way as a line of the offline form. nth: staff said it is a second donation, not the same one again.
export function recordCash({ paise, name, phone, cause, centre, collected, method = 'cash', text, nth = 1 }, by) {
  const row = { typed: text, mode: method, cause: cause ?? '', centre: centre ?? '', collected_by: collected ?? '' }; // as on the paper form, so a later answer still knows that it is cash and who has it
  const [r] = tx(() => importRows([{
    source: 'offline', json: JSON.stringify(row), hash: sha256(['typed', istDay(), text.toLowerCase().replace(/\s+/g, ' ').trim(), nth].join('|')), date: istDay(), amount: paise, ref: null, refunded: 0, name, phone, email: null, text: '', f: fieldsOf('offline', row),
  }], { by }));
  return r;
}

const OPEN = "status IN ('review','unidentified')";
export function lineOf(raw) {
  const row = JSON.parse(raw.row_json), f = fieldsOf(raw.source, row);
  return { rawId: raw.id, source: raw.source, amount: raw.amount_paise, ref: raw.external_id, date: raw.txn_date, name: raw.name, phone: raw.phone, email: raw.email, key: raw.payer, text: f.text ?? row.narration ?? '', refunded: 0, f };
}
// Something new is known (whose UPI ID it is, or that a donor made this payment): the open lines it explains are decided again.
function again(lines, by, change = (r) => r) {
  let names;
  return lines.flatMap((raw) => { const d = decide(change(lineOf(raw)), by, () => (names ??= nameIndex())); write(raw.id, d); return d.status === 'matched' ? { done: d.done, paid: d.paid ?? [] } : []; });
}
const sameKey = (key, by) => (key ? again(all(`SELECT * FROM raw_import WHERE payer = ? AND ${OPEN} AND ask = 'who'`, key), by).flatMap((x) => x.paid) : []);

// A donor typed a payment reference or sent a screenshot. It never makes a donation by itself: the bank has to show the money.
export function claimPayment(donorId, { utr, paise = null }, by = 'donor') {
  const g = get(`SELECT g.id, g.amount_paise, r.id AS donor, r.name, r.anonymous, coalesce(r.phone, r.email, r.jid, r.wa_user_id) IS NULL AS nobody FROM donation g JOIN donor d ON d.id = g.donor_id JOIN donor r ON r.id = ${ROOT} WHERE g.gateway_id = ?`, utr);
  if (g?.nobody && g.donor !== donorId && (!paise || paise === g.amount_paise)) { // so far we knew this payer only from the bank
    const own = get('SELECT name FROM donor WHERE id = ?', donorId).name;
    if (g.anonymous || (own && !g.name.includes('@') && !sameName(own, g.name))) return { state: 'found', donation: correctDonation(g.id, { donorId, reason: 'The donor sent the payment reference' }, by) }; // paid by somebody else in the family
    mergeDonors(g.donor, donorId, by);
    return { state: 'found', donation: g.id };
  }
  if (g) return { state: g.donor === donorId ? 'known' : 'other', donation: g.id };
  return tx(() => {
    if (get("SELECT count(*) AS n FROM claim WHERE donor_id = ? AND at > datetime('now', '-1 day')", donorId).n >= 5) return { state: 'many' };
    run('INSERT INTO claim(utr, donor_id, amount_paise) VALUES (?,?,?) ON CONFLICT(utr, donor_id) DO UPDATE SET amount_paise = coalesce(excluded.amount_paise, amount_paise)', utr, donorId, paise);
    const [hit] = again(all(`SELECT * FROM raw_import WHERE external_id = ? AND source IN ('bank','sms') AND ${OPEN}`, utr), by);
    return hit ? { state: 'found', donation: hit.done } : { state: 'wait' };
  });
}

// Donations given in cash or by cheque that a bank entry could belong to, best guess first.
export function waitingFor(raw) {
  const { text } = lineOf(raw), who = knownPayer(raw.payer)?.collector;
  return all(`SELECT g.id, g.amount_paise, g.method, g.deposited_by, d.name, date(g.received_at, '+330 minutes') AS day FROM donation g JOIN donor d ON d.id = g.donor_id
    WHERE g.status = 'pending' ORDER BY g.id = ? DESC, g.amount_paise = ? DESC, g.id DESC LIMIT 500`, raw.suggest_donation_id, raw.amount_paise)
    .map((g) => ({ ...g, likely: g.id === raw.suggest_donation_id || mentions(text, g.deposited_by) || (!!who && sameName(who, g.deposited_by)) })).sort((a, b) => b.likely - a.likely).slice(0, 60);
}

// Staff decide what the software only suggested. Returns the donations that may now be thanked.
export function resolveImport(rawId, b, by) {
  return tx(() => {
    const raw = get(`SELECT * FROM raw_import WHERE id = ? AND ${OPEN}`, rawId);
    if (!raw) throw new UserError('This was already answered.');
    const r = lineOf(raw);
    r.f = { ...r.f, cause: clean(b.cause) ?? r.f.cause, centre: clean(b.centre) ?? r.f.centre };
    const close = (status, reason, donationId) => {
      run("UPDATE raw_import SET status = ?, reason = ?, donation_id = ?, reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?", status, reason, donationId ?? null, by, rawId);
      audit(by, 'import.resolve', `line:${rawId}`, { action: b.action, donation: donationId });
    };
    if (b.action === 'ignore') {
      if (!clean(b.reason)) throw new UserError('Please say why this line is set aside.');
      close('ignored', clean(b.reason, 200));
      return [];
    }
    if (b.action === 'who') { run("UPDATE raw_import SET ask = 'who', suggest_donation_id = NULL WHERE id = ?", rawId); return []; } // it is not that cash: ask who paid instead
    if (b.action === 'accept') return again([raw], by, (x) => ({ ...x, f: { ...x.f, abroad: null, currency: null } })).flatMap((x) => x.paid);
    if (b.action === 'collector') { // collected cash, sent by the volunteer who collected it
      if (!clean(b.name)) throw new UserError('Please enter the name of the volunteer.');
      learn(raw.payer, { collector: clean(b.name) }, by);
      const [hit] = raw.payer ? again([raw], by) : [];
      if (!hit) run("UPDATE raw_import SET ask = 'cashes' WHERE id = ?", rawId);
      return hit?.paid ?? [];
    }
    if (b.action === 'same') {
      const g = get("SELECT id, gateway_id FROM donation WHERE id = ? AND status != 'void'", Number(b.donationId));
      if (!g) throw new UserError('That donation was not found.');
      if (!g.gateway_id) (slipFor(r)?.some((x) => x.id === g.id) ? slipFor(r) : [g]).forEach((x, i) => run('UPDATE donation SET gateway_id = ? WHERE id = ?', refs(r, i), x.id));
      close('duplicate', `Staff: same as donation ${g.id}`, g.id);
      return [];
    }
    if (b.action === 'confirm') {
      const ids = [...new Set((b.donationIds ?? []).map(Number))];
      const donations = ids.map((id) => get("SELECT id, amount_paise, receipt_no, deposited_by FROM donation WHERE id = ? AND status = 'pending'", id));
      if (!donations.length || donations.some((g) => !g)) throw new UserError('Choose the waiting donations this entry belongs to.');
      const sum = donations.reduce((n, g) => n + g.amount_paise, 0), collectors = new Set(donations.map((g) => g.deposited_by));
      if (sum !== r.amount) throw new UserError(`The chosen donations add up to ${inr(sum)}, but the bank entry is ${inr(r.amount)}.`);
      banked(donations, r, by);
      if (collectors.size === 1 && donations[0].deposited_by) learn(raw.payer, { collector: donations[0].deposited_by }, by); // the same volunteer is not asked about again
      close('matched', `Staff: bank entry for donation ${ids.join(', ')}`, ids[0]);
      return ids.flatMap((id) => thanks(r, id));
    }
    if (b.action !== 'donor') throw new UserError('Unknown action.');
    let donorId = Number(b.donorId) || null;
    if (donorId) donorId = get('SELECT coalesce(merged_into, id) AS id FROM donor WHERE id = ?', donorId)?.id;
    else if (b.anonymous) donorId = anonymousDonor();
    else {
      const name = clean(b.name) ?? r.name, phone = normalPhone(b.phone ?? r.phone), email = normalEmail(b.email ?? r.email);
      if (!name) throw new UserError('Please enter the donor’s name, or record the donation as anonymous.');
      donorId = Number(run('INSERT INTO donor(name, phone, email) VALUES (?,?,?)', name, phone, email).lastInsertRowid); // staff said it is a new person, even on a shared phone
    }
    if (!donorId) throw new UserError('That donor was not found.');
    const donorName = get('SELECT name FROM donor WHERE id = ?', donorId).name, wait = waits(r); // no receipt number before the money is confirmed
    const id = addDonation(r, donorId, { status: wait ? 'pending' : 'received', by, receipt: !wait && numbered(r), payer: r.name && !sameName(r.name, donorName) ? r.name : null });
    if (!b.anonymous) learn(raw.payer, { donor: donorId }, by);
    close('matched', 'Staff matched this line', id);
    return [...(wait || b.anonymous ? [] : thanks(r, id)), ...(b.anonymous ? [] : sameKey(raw.payer, by))];
  });
}

// "Not right": the donation is cancelled, the UPI ID forgotten, and the bank line becomes a question again.
export function undoMatch(donationId, by) {
  const raw = get("SELECT r.* FROM raw_import r JOIN donation g ON g.id = r.donation_id WHERE g.id = ? AND r.status = 'matched' AND r.source IN ('bank','sms') AND g.intent_id IS NULL AND g.channel = 'bank' AND g.status = 'received'", Number(donationId));
  if (!raw) throw new UserError('Please correct this donation on the page of the donor.');
  correctDonation(donationId, { cancel: true, reason: 'It was matched to the wrong person' }, by);
  tx(() => {
    if (raw.payer) run('DELETE FROM payer WHERE key = ?', raw.payer);
    const near = likely(nameIndex(), lineOf(raw)); // an empty list still asks about this one payment, not about all payments without a name
    run("UPDATE raw_import SET status = 'review', ask = 'who', likely = ?, suggest_donor_id = NULL, donation_id = NULL, reviewed_by = NULL, reason = ? WHERE id = ?", JSON.stringify(near), near.length ? unsure(near) : 'The first match was wrong', raw.id);
  });
}

// Donations nobody can be thanked for share one record, so they count in totals but never as a loyal donor.
export const anonymousDonor = () => get("SELECT id FROM donor WHERE anonymous = 1 AND phone IS NULL AND email IS NULL AND wa_user_id IS NULL ORDER BY id LIMIT 1")?.id
  ?? Number(run("INSERT INTO donor(name, anonymous) VALUES ('Anonymous', 1)").lastInsertRowid);
