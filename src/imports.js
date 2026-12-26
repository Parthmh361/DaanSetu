// One way in for every outside record: bank SMS, bank statements, Razorpay exports, the offline form and platform donor files.
// Matching order: payment ID, then phone or email, then a suggestion by amount and date that staff must confirm.
import { all, get, run, tx, audit, addTask, setting, istDay } from './db.js';
import { sha256 } from './secure.js';
import { readCause, sameName, nameWords, niceDate } from './text.js';
import { readTable, snake, pickColumn, day, monthFirst } from './sheet.js';
import { looksLikeExpenses, importExpenses } from './ledger.js';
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

const PLATFORM = /give ?india|milaap|ketto|impact ?guru|danamojo|give\.?do|benevity/i;
const NOT_NAMES = new Set(['upi', 'neft', 'imps', 'rtgs', 'cash', 'deposit', 'dep', 'by', 'to', 'from', 'transfer', 'trf', 'bank', 'donation', 'the', 'ref', 'no', 'cr', 'dr', 'self', 'cdm', 'okaxis', 'oksbi', 'okhdfcbank', 'okicici', 'ybl', 'paytm', 'ibl', 'axl']);
const mentions = (text, name) => { const said = nameWords(text), want = nameWords(name); return want.length > 0 && want.every((w) => w.length > 2 && said.includes(w)); };

// Donor names for one file: by word, to search a bank narration, and whole, to compare two names. Built once, so large files stay fast.
const put = (map, key, d) => (map.has(key) ? map.get(key).push(d) : map.set(key, [d]));
const wholeName = (words) => [...words].sort().join(' ');
function addName(ix, { id, name }) {
  const words = nameWords(name), d = { id, name, words };
  put(ix.whole, wholeName(words), d);
  if (words.length > 1 && words.every((w) => w.length > 2)) for (const w of words) put(ix.word, w, d);
}
function nameIndex() {
  const ix = { word: new Map(), whole: new Map() };
  for (const d of all('SELECT id, name FROM donor WHERE name IS NOT NULL AND merged_into IS NULL')) addName(ix, d);
  return ix;
}
function namedIn(ix, text) {
  const said = new Set(nameWords(text)), hits = new Map();
  for (const w of said) if (!NOT_NAMES.has(w)) for (const d of ix.word.get(w) ?? []) if (d.words.every((x) => said.has(x))) hits.set(d.id, d);
  return [...hits.values()];
}

function addDonation(r, donorId, { status, by, payer = null, note = null, method, receipt = false }) {
  const f = r.f ?? {}, cause = f.cause ? readCause(f.cause, setting('causes')).cause ?? f.cause.slice(0, 80) : null;
  const centre = f.centre && get('SELECT id FROM centre WHERE lower(name) = lower(?)', f.centre);
  const id = Number(run(`INSERT INTO donation(donor_id, amount_paise, method, channel, cause, centre_id, status, gateway_id, received_at, payer_name, deposited_by, receipt_no, confirmed_by, note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    donorId, r.amount, method ?? methodOf(r.source === 'bank' || r.source === 'sms' ? r.text : f.method, r.source === 'bank' || r.source === 'sms' ? 'bank' : 'other'),
    r.source === 'sms' ? 'bank' : r.source, cause, centre?.id ?? null, status, r.ref, `${r.date ?? istDay()} 06:30:00`, payer, f.banked ?? f.collected ?? null,
    receipt ? nextReceiptNo() : null, by, note ?? (f.centre && !centre ? `Centre on the form: ${f.centre}` : null)).lastInsertRowid);
  if (r.refunded && r.ref) recordRefund(r.ref, r.refunded, by);
  if (r.amount >= setting('largeDonation') * 100 && r.date > istDay(Date.now() - 30 * 864e5)) addTask('Large donation', donorId, `Call to thank for ${inr(r.amount)} received on ${niceDate(r.date)}`);
  return id;
}

function decide(r, by, index, banked) {
  const review = (reason, donor, donation) => ({ status: 'review', reason, donor, donation }), isBank = r.source === 'bank' || r.source === 'sms';
  if (r.ref) {
    const known = get('SELECT id FROM donation WHERE gateway_id = ?', r.ref);
    if (known) {
      const refunded = recordRefund(r.ref, r.refunded, by);
      return { status: 'duplicate', reason: refunded ? `Already donation ${known.id}; its refund is now recorded` : `Already recorded as donation ${known.id}`, done: known.id };
    }
    const earlier = get(`SELECT id FROM raw_import WHERE external_id = ? AND id != ? AND status != 'duplicate' AND (source = ? OR (? AND source IN ('sms','bank'))) ORDER BY id LIMIT 1`,
      r.ref, r.rawId, r.source, isBank ? 1 : 0);
    if (earlier) return { status: 'duplicate', reason: `Same payment reference as line ${earlier.id}` };
  }
  const { status, abroad, currency } = r.f ?? {};
  if (r.source === 'razorpay' && !/^(captured|refunded|partially_refunded)$/i.test(status ?? 'captured')) return { status: 'ignored', reason: `Payment ${status}: no money was received` };
  if (isBank && /razorpay/i.test(r.text)) return { status: 'ignored', reason: 'Razorpay settlement: the donations inside it come from the Razorpay file' };
  if (isBank && PLATFORM.test(r.text)) return review('Payout from a giving platform: import its donor file, then set this line aside');

  const link = r.source === 'razorpay' && r.text.match(/^#(\w{10,})$/)?.[1];
  const intent = link ? get("SELECT * FROM intent WHERE link_id = 'plink_' || ? AND payable_paise = ?", link, r.amount) : isBank ? findIntent({ amount_paise: r.amount, narration: r.text, utr: r.ref }) : null;
  if (intent) {
    const paid = settle(intent.id, { ref: r.ref, by, method: link ? methodOf(r.f.method, 'other') : 'upi' });
    if (paid) return { status: 'matched', reason: `Payment request ${intent.ref_code}`, done: paid, paid };
    const donation = get('SELECT id, gateway_id FROM donation WHERE intent_id = ? ORDER BY id DESC LIMIT 1', intent.id);
    if (donation && r.ref && donation.gateway_id && donation.gateway_id !== r.ref) return review(`Same amount as donation ${donation.id} but a new bank reference: the donor may have paid twice`, intent.donor_id, donation.id);
    if (donation && r.ref && !donation.gateway_id) run('UPDATE donation SET gateway_id = ? WHERE id = ?', r.ref, donation.id);
    return { status: 'duplicate', reason: `Confirms donation ${donation?.id ?? ''}`.trim(), done: donation?.id };
  }
  if (/^(true|yes|1)$/i.test(abroad ?? '') || (currency && !/^inr$/i.test(currency))) return review('Foreign payment: check that UPAY may accept it (FCRA) before recording it');

  const byPhone = r.phone && findDonor({ phone: r.phone }), byEmail = r.email && findDonor({ email: r.email }), donor = byPhone || byEmail;
  const nameOf = (id) => get('SELECT name FROM donor WHERE id = ?', id).name;
  if (byPhone && byEmail && byPhone !== byEmail) return review(`The phone belongs to ${nameOf(byPhone) ?? 'one donor'} and the email to ${nameOf(byEmail) ?? 'another'}`, byPhone);
  if (donor) {
    const name = nameOf(donor);
    if (name && r.name && !sameName(name, r.name)) return review(`This ${byPhone ? 'phone' : 'email'} belongs to ${name}, but the row says ${r.name}. Families often share one`, donor);
    // The same donation may be on the offline form and in a payment file.
    const twin = r.source !== 'razorpay' && r.date && get(`SELECT g.id FROM donation g JOIN donor d ON d.id = g.donor_id WHERE coalesce(d.merged_into, d.id) = ? AND g.amount_paise = ?
      AND g.status IN ('received','pending') AND g.channel != ? AND date(g.received_at) BETWEEN date(?, '-3 days') AND date(?, '+3 days') LIMIT 1`, donor, r.amount, r.source, r.date, r.date);
    if (twin) return review(`Looks like donation ${twin.id}: same donor and amount within 3 days`, donor, twin.id);
  }
  if (isBank) {
    const waiting = all(`SELECT g.id, g.donor_id, g.method, g.deposited_by, g.amount_paise, d.name, date(g.received_at) AS day FROM donation g JOIN donor d ON d.id = g.donor_id
      WHERE g.status = 'pending' AND date(g.received_at) BETWEEN date(?, '-30 days') AND date(?, '+1 day') ORDER BY g.id`, r.date ?? istDay(), r.date ?? istDay());
    const same = waiting.filter((g) => g.amount_paise === r.amount), named = same.filter((g) => mentions(r.text, g.deposited_by) || mentions(r.text, g.name));
    const one = named.length === 1 ? named[0] : same.length === 1 ? same[0] : null;
    if (one) return review(`${one.method === 'cash' ? 'Cash' : 'Donation'} from ${one.name ?? 'a donor'} on ${niceDate(one.day)} is waiting for this amount${named.length ? `, and the name in this entry matches (${mentions(r.text, one.deposited_by) ? one.deposited_by : one.name})` : ''}`, one.donor_id, one.id);
    if (same.length) return review(`${same.length} donations of this amount are waiting for a bank entry`, null, same[0].id);
    const mine = waiting.filter((g) => mentions(r.text, g.deposited_by));
    if (mine.length > 1 && mine.reduce((n, g) => n + g.amount_paise, 0) === r.amount) return review(`Equals the ${mine.length} donations waiting from ${mine[0].deposited_by}`, null, mine[0].id);
  }
  if (donor) return create(donor, 'Matched by ' + (byPhone ? 'phone' : 'email'));
  const alike = isBank ? namedIn(index(), r.text) : r.name ? index().whole.get(wholeName(nameWords(r.name))) ?? [] : [];
  if (alike.length) return review(`${alike.length === 1 ? `The name matches ${alike[0].name}` : `${alike.length} donors have this name`}, but a name alone is not proof`, alike.length === 1 ? alike[0].id : null);
  if (isBank || !(r.phone || r.email || r.name) || /^anonym/i.test(r.name ?? '')) return { status: 'unidentified', reason: 'No phone, email, reference or known name' };
  const added = upsertDonor({ phone: r.phone, email: r.email, name: r.name, trusted: true });
  if (r.name) addName(index(), { id: added, name: r.name }); // the next line of this file may name the same person
  return create(added, 'New donor');

  function create(donorId, reason) {
    upsertDonor({ phone: r.phone, email: r.email, name: r.name, trusted: true });
    // Money on the offline form is with a volunteer until the bank shows it, unless staff say these are past, banked donations.
    const waits = r.source === 'offline' && !banked;
    return { status: 'matched', reason: waits ? `${reason}; waiting for the bank entry` : reason, done: addDonation(r, donorId, { status: waits ? 'pending' : 'received', by }) };
  }
}

function importRows(rows, { by, file = null, banked = false }) {
  let names;
  const index = () => (names ??= nameIndex());
  return rows.map((r) => {
    const ins = run(`INSERT INTO raw_import(source, file, row_json, row_hash, txn_date, amount_paise, external_id, name, phone, email, status) VALUES (?,?,?,?,?,?,?,?,?,?, 'review') ON CONFLICT(row_hash) DO NOTHING`,
      r.source, file, r.json, r.hash, r.date, r.amount, r.ref, r.name ?? null, r.phone ?? null, r.email ?? null);
    if (!ins.changes) return { status: 'duplicate', repeated: true };
    r.rawId = Number(ins.lastInsertRowid);
    const d = decide(r, by, index, banked);
    run('UPDATE raw_import SET status = ?, reason = ?, suggest_donor_id = ?, suggest_donation_id = ?, donation_id = ? WHERE id = ?', d.status, d.reason, d.donor ?? null, d.donation ?? null, d.done ?? null, r.rawId);
    return d;
  });
}

// The whole file goes in or none of it does.
export function importFile(data, { source, unit, banked, centre, month, file }, by) {
  const sheets = readTable(data);
  if (source === 'expense' || (!source && looksLikeExpenses(sheets))) return importExpenses(sheets, { centre, month, file: clean(file, 120) }, by);
  const read = readFile(sheets[0]?.rows ?? [], { source, unit });
  const results = tx(() => importRows(read.rows, { by, file: clean(file, 120), banked }));
  const out = { source: read.source, rows: results.length, matched: 0, review: 0, duplicate: 0, unidentified: 0, ignored: 0 };
  for (const r of results) out[r.status]++;
  audit(by, 'import', clean(file, 120), out);
  return { ...out, paid: results.flatMap((r) => r.paid ?? []) }; // payment requests this file settled: their donors are thanked now
}

// A single credit read from the bank's SMS.
export function recordCredit({ amount_paise, narration = '', utr = null, txn_date = null }, by) {
  const [r] = tx(() => importRows([{
    source: 'sms', json: JSON.stringify({ narration, date: txn_date }), hash: sha256(['sms', txn_date, amount_paise, narration, utr].join('|')),
    date: day(txn_date) ?? istDay(), amount: amount_paise, ref: utr, text: narration, refunded: 0,
  }], { by }));
  return { status: r.status, paid: r.paid ?? null };
}

export const listImports = (status) => all(`SELECT r.*, d.name AS suggest_name FROM raw_import r LEFT JOIN donor d ON d.id = r.suggest_donor_id
  WHERE r.status = ? ORDER BY r.id DESC LIMIT 200`, status);

// Donations from the offline form that a bank entry could belong to, best guess first.
export function waitingFor(rawId) {
  const r = get('SELECT * FROM raw_import WHERE id = ?', rawId);
  if (!r) return [];
  const text = fieldsOf(r.source, JSON.parse(r.row_json)).text ?? JSON.parse(r.row_json).narration ?? '';
  return all(`SELECT g.id, g.amount_paise, g.method, g.deposited_by, d.name, date(g.received_at, '+330 minutes') AS day FROM donation g JOIN donor d ON d.id = g.donor_id
    WHERE g.status = 'pending' ORDER BY g.id = ? DESC, g.amount_paise = ? DESC, g.id DESC LIMIT 50`, r.suggest_donation_id, r.amount_paise)
    .map((g) => ({ ...g, likely: g.id === r.suggest_donation_id || mentions(text, g.deposited_by) }));
}

// Staff decide what the software only suggested. Returns the donations that may now be thanked.
export function resolveImport(rawId, b, by) {
  return tx(() => {
    const raw = get("SELECT * FROM raw_import WHERE id = ? AND status IN ('review','unidentified')", rawId);
    if (!raw) throw new UserError('This line has already been dealt with.');
    const row = JSON.parse(raw.row_json), f = fieldsOf(raw.source, row), r = {
      source: raw.source, amount: raw.amount_paise, ref: raw.external_id, date: raw.txn_date, name: raw.name, phone: raw.phone, email: raw.email, text: f.text ?? row.narration ?? '',
      refunded: 0, f: { ...f, cause: clean(b.cause) ?? f.cause, centre: clean(b.centre) ?? f.centre },
    };
    const close = (status, reason, donationId) => {
      run("UPDATE raw_import SET status = ?, reason = ?, donation_id = ?, reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?", status, reason, donationId ?? null, by, rawId);
      audit(by, 'import.resolve', `line:${rawId}`, { action: b.action, donation: donationId });
    };
    if (b.action === 'ignore') {
      if (!clean(b.reason)) throw new UserError('Please say why this line is set aside.');
      close('ignored', clean(b.reason, 200));
      return [];
    }
    if (b.action === 'same') {
      const g = get("SELECT id, gateway_id FROM donation WHERE id = ? AND status != 'void'", Number(b.donationId));
      if (!g) throw new UserError('That donation was not found.');
      if (!g.gateway_id && r.ref) run('UPDATE donation SET gateway_id = ? WHERE id = ?', r.ref, g.id);
      close('duplicate', `Staff: same as donation ${g.id}`, g.id);
      return [];
    }
    if (b.action === 'confirm') { // the bank entry is money from donations on the offline form; how the donor gave (cash) does not change
      const ids = [...new Set((b.donationIds ?? []).map(Number))];
      const donations = ids.map((id) => get("SELECT id, amount_paise, receipt_no FROM donation WHERE id = ? AND status = 'pending'", id));
      if (!donations.length || donations.some((g) => !g)) throw new UserError('Choose the waiting donations this entry belongs to.');
      const sum = donations.reduce((n, g) => n + g.amount_paise, 0);
      if (sum !== r.amount) throw new UserError(`The chosen donations add up to ${inr(sum)}, but the bank entry is ${inr(r.amount)}.`);
      donations.forEach((g, i) => run("UPDATE donation SET status = 'received', gateway_id = coalesce(gateway_id, ?), receipt_no = ?, confirmed_by = ? WHERE id = ?",
        r.ref && (i ? `${r.ref}#${i + 1}` : r.ref), g.receipt_no ?? nextReceiptNo(), by, g.id));
      close('matched', `Staff: bank entry for donation ${ids.join(', ')}`, ids[0]);
      return ids;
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
    const donorName = get('SELECT name FROM donor WHERE id = ?', donorId).name, waits = raw.source === 'offline' && !b.banked; // no receipt number before the money is confirmed
    const id = addDonation(r, donorId, { status: waits ? 'pending' : 'received', by, receipt: !waits && raw.source !== 'razorpay' && raw.source !== 'platform', payer: r.name && !sameName(r.name, donorName) ? r.name : null });
    close('matched', 'Staff matched this line', id);
    return waits ? [] : [id];
  });
}

// Donations nobody can be thanked for share one record, so they count in totals but never as a loyal donor.
export const anonymousDonor = () => get("SELECT id FROM donor WHERE anonymous = 1 AND phone IS NULL AND email IS NULL AND wa_user_id IS NULL ORDER BY id LIMIT 1")?.id
  ?? Number(run("INSERT INTO donor(name, anonymous) VALUES ('Anonymous', 1)").lastInsertRowid);
