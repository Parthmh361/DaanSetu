// What the donations did: reads the centres' monthly expense sheets and decides which donation is counted for which expense.
// One rule for everybody: in each fund the oldest donation is used first, and money given for one purpose never pays for another.
import { randomBytes } from 'node:crypto';
import { all, get, run, tx, audit, setting, saveSetting, istDay } from './db.js';
import { sha256 } from './secure.js';
import { readCause } from './text.js';
import { snake, pickColumn, day, monthFirst } from './sheet.js';
import { inr, clean, UserError } from './payments.js';

// ---------- What a line in the sheet means ----------
// UPAY's budget heads (Financial Policy, Form 1): name, the kind of cause it serves (null = running costs), and what donors read.
export const HEADS = {
  BH01: ['Center Operations', 'education', 'running the classes'], BH02: ['Center Development', 'education', 'furniture and repairs'],
  BH03: ['Child Development Activity', 'education', 'activities for the children'], BH04: ['Social Awareness Events', null, 'awareness events'],
  BH05: ['Center Expansions', 'education', 'opening new centres'], BH06: ['Fundraiser Events', null, 'fundraising events'], BH07: ['Legal & Statutory', null, 'audit and legal costs'],
  BH08: ['Publicity & Promotion', null, 'printing and publicity'], BH09: ['Training & Research', null, 'training and research'], BH10: ['Administrative', null, 'office costs'],
  BH11: ['Library Operations', 'education', 'libraries'], BH12: ['Skill Development', 'skill', 'skill training'],
};
// The first one that fits wins. Donors read these words and nothing else from the sheet, so a name typed there can never reach them.
const ITEMS = [
  [/sanitary|napkin|menstrua|\bgirls?\b.*\bpads?\b|\bpads?\b.*\bgirls?\b/i, 'sanitary pads', 'women'],
  [/sewing|silai|tailor|stitch|beautic|parlou?r|vocational|livelihood/i, 'sewing and job training', 'skill'],
  [/computer|laptop|tablet|digital/i, 'computers and computer training'],
  [/medicin|doctor|health|medical|check-?up|first.?aid|hospital|spectacles|dental/i, 'health care', 'health'],
  [/snack|\bmeals?\b|food|\bmilk\b|biscuit|fruit|lunch|nutrition|ration\b|grocer|khichdi|\beggs?\b/i, 'snacks and meals', 'food'],
  [/travel|\bauto\b|\bbus\b|\btrain\b|petrol|diesel|\bfuel\b|transport|conveyance|\btaxi\b|\bcab\b|tickets?\b/i, 'travel'],
  [/\brent\b/i, 'room rent'],
  [/salar|honorari|stipend|teacher|remunerat|\bwages\b/i, 'teachers’ pay'],
  [/exam(?! pads?)|\bfees?\b|admission|tuition|scholarship/i, 'school and exam fees'],
  [/note ?books?|stationer|\bbooks?\b|pencil|\bpens?\b|\bpads?\b|copies|chalk|slates?\b|worksheet|drawing|colou?r|craft|\bpaper\b/i, 'notebooks and books'],
  [/uniform|shoes|\bbags?\b|sweater|clothes|blanket|socks/i, 'uniforms and school bags'],
  [/sport|cricket|football|\bevents?\b|celebrat|festival|picnic|\btrips?\b|outing|annual day|competition|prizes?\b/i, 'sports and outings'],
  [/electric|light bill|\bwater\b|clean|repair|maintenance|plumb|\bpaint|broom|internet|wi-?fi|recharge|\bgas\b/i, 'electricity, water and upkeep'],
  [/\bmats?\b|board|furniture|chairs?\b|\btables?\b|bench|\bfans?\b|cupboard|almirah|shel(?:f|ves)|\btent\b|\bshed\b/i, 'boards, mats and furniture'],
];
export const LABELS = [...new Set([...ITEMS.map((i) => i[1]), ...Object.values(HEADS).map((h) => h[2]), 'running costs'])];

const KINDS = { education: [/educ|school|learn/i], skill: [/skill|livelihood/i], health: [/health|medic/i], food: [/nutri|meal|food/i, /health/i], women: [/wom[ae]n/i] };
const causeOfKind = (kind) => { for (const re of KINDS[kind] ?? []) { const c = setting('causes').find((x) => re.test(x)); if (c) return c; } return null; };
export const headCauses = () => ({ ...Object.fromEntries(Object.entries(HEADS).map(([code, [, kind]]) => [code, causeOfKind(kind)])), ...setting('heads') }); // the treasurer's own choices win

const plain = (s) => ` ${s.toLowerCase().replace(/centre/g, 'center').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim()} `;
function readHead(text) {
  const code = `BH${text.match(/\bBH[\s-]*0*(\d{1,2})\b/i)?.[1]?.padStart(2, '0')}`, said = plain(text);
  return HEADS[code] ? code : Object.keys(HEADS).find((k) => said.includes(plain(HEADS[k][0]))) ?? null;
}
function classify({ head, item, cause, centre }, causes) {
  const code = readHead(head), h = HEADS[code], known = !h || h[1] ? ITEMS.find(([re]) => re.test(h ? item : `${item} ${head}`)) : null, own = cause && readCause(cause, setting('causes')).cause;
  return {
    head: h ? `${code} ${h[0]}` : head || null, label: known?.[1] ?? h?.[2] ?? 'running costs', unsure: !h && !known,
    // Rent or pay without a budget head belongs to the classes at a centre, but to running costs at the head office.
    cause: own ? (/needed most/i.test(own) ? null : own) : known?.[2] ? causeOfKind(known[2]) : h ? causes[code] ?? null : known && centre !== null ? causeOfKind('education') : null,
  };
}

// ---------- Reading the sheet ----------
const COLUMNS = {
  amount: [/(?:amount|amt)_(?:spent|paid)|(?:spent|paid)_(?:amount|amt)|^actual/, /^(?:total_)?(?:amount|amt)(?!_in_words)/, /spent|debit|(?<!nature_of_)expenditure|expenses?(?!_?(?:head|type|detail|categor))/, /amount|amt|^(?:rs|inr|rupees)$/],
  head: [/budget_?head|account_?head|expense_?head|^heads?$/, /(?<!sub_?|cent(?:re|er)_|zonal?_)heads?(?:_|$)|categor/], item: [/particular|^items?(?:_|$)|descr|detail/, /nature|narration|purpose|remark/, /sub_?head/],
  date: [/date/], code: [/cent(?:re|er)_?(?:code|no|id)/], centre: [/cent(?:re|er)(?!_?(?:code|no|id|head|in_?charge))/], voucher: [/voucher|\bbill|invoice|form_?n|receipt/, /^ref/], cause: [/cause|project|programme?$/],
};
function columnsOf(row) {
  const heads = row.map(snake), has = (re) => heads.some((h) => re.test(h)), col = Object.fromEntries(Object.entries(COLUMNS).map(([k, tries]) => [k, pickColumn(heads, tries)]));
  const lines = col.item >= 0 || col.date >= 0 || col.voucher >= 0, comesIn = has(/credit|deposit|donor|donation|collected/);
  // Without a budget head, a list with vouchers and names could also be a list of donations, so a person has to say what it is.
  return { col, usable: col.amount >= 0 && (lines || col.head >= 0), sure: col.amount >= 0 && !comesIn && (col.head >= 0 ? lines : col.voucher >= 0 && col.item >= 0 && !has(/name|paid_to|phone|mobile/)), total: col.amount >= 0 && !comesIn && col.head >= 0 };
}
const headerIn = (rows, kind) => rows.slice(0, 40).findIndex((r) => columnsOf(r)[kind]);
export const looksLikeExpenses = (sheets) => sheets.some((s) => headerIn(s.rows, 'sure') >= 0) || (sheets.length === 1 && headerIn(sheets[0].rows, 'total') >= 0);

const MONTH = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?:[\s,.'’-]*(20\d\d|\d\d)\b)?/i, SHORT = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
// "December 2026", "Dec-26", "12/2026" or just "December" (then the latest one that is not in the future) -> 2026-12
export function readMonth(text) {
  const m = text.match(MONTH), n = text.match(/\b(0?[1-9]|1[0-2])[/.-](20\d\d)\b/), now = istDay().slice(0, 7);
  if (!m) return n ? `${n[2]}-${n[1].padStart(2, '0')}` : null;
  const month = String(SHORT.indexOf(m[1].slice(0, 3).toLowerCase()) + 1).padStart(2, '0'), year = m[2] && Number(m[2].length === 2 ? `20${m[2]}` : m[2]);
  return `${year || (`${now.slice(0, 4)}-${month}` > now ? now.slice(0, 4) - 1 : now.slice(0, 4))}-${month}`;
}
export const lastDay = (month) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

// Finds the centre named in a cell or title: its id, null for the central or a zone office, undefined when nothing fits.
export function centreReader() {
  const list = all('SELECT id, name, code FROM centre').map((c) => ({ ...c, key: plain(c.name).replace(/ (?:center|upay) /g, ' ') })).sort((a, b) => b.key.length - a.key.length);
  return (text) => {
    const code = text.match(/^\s*(\d{1,4})(?!\d)/)?.[1].padStart(4, '0'), said = plain(text).replace(/ (?:center|upay) /g, ' ');
    const hit = list.find((c) => (code && c.code === code)) ?? list.find((c) => c.key.trim() && said.includes(c.key)); // the longest name first: "Wardhaman Nagar SDC" is not "Wardhaman Nagar"
    return hit ? hit.id : code?.endsWith('00') || / (?:central(?! account)|head office|zone|zonal|registered office) /.test(said) ? null : undefined;
  };
}
// "Rs. 1,250/-" -> 125000. Sheets hold rounded formulas, so more than two decimals are fine here.
function money(v) {
  const t = v.replace(/₹|rs\.?|inr|rupees?|[,\s]|\/[-=]/gi, ''), m = t.match(/^(\(|-)?(\d+(?:\.\d+)?)\)?$/);
  return m ? Math.round(Number(m[2]) * 100) * (m[1] ? -1 : 1) : null;
}
const TOTAL = /^\W*(?:(?:grand|sub|net)[\s-]*)?total\b/i, BALANCE = /^\W*(?:(?:opening|closing|cash|bank)\s+)?balance\W*$|^\W*(?:opening|closing)\s+balance\b|^\W*(?:balance\s+)?(?:brought|carried)\s+(?:forward|down)\b|^\W*[bc]\/f\W*$/i;
const ask = (what, text) => { throw Object.assign(new UserError(text), { ask: what }); };

// One worksheet -> lines to count, plus everything that could not be counted and why.
function readSheet({ name, rows }, at, given, readCentre, causes) {
  const { col } = columnsOf(rows[at]), title = [name, ...rows.slice(0, at).flat()].join(' '), cell = (r, k) => (r[col[k]] ?? '').trim(), body = rows.slice(at + 1).filter((r) => r.join() !== rows[at].join());
  const americans = monthFirst(body.map((r) => cell(r, 'date'))), month = readMonth(title) ?? given.month, titled = readCentre(title), seen = new Map(), today = istDay(), first = start();
  const out = { lines: [], skipped: [], notes: [] }, above = { head: '', date: '', centre: '' };
  let sum = 0, block = 0;
  for (const r of body) {
    const text = r.filter((c, i) => i !== col.amount && c.trim()).join(', ').slice(0, 160), paise = money(cell(r, 'amount')), others = r.filter((_, i) => i !== col.amount);
    if (others.some((c) => BALANCE.test(c))) continue;
    if (others.some((c) => TOTAL.test(c))) {
      if (paise !== null && paise !== sum && paise !== block) out.notes.push(`${name ? `${name}: the` : 'The'} sheet gives a total of ${inr(paise)}, but the lines above it add up to ${inr(sum)}.`);
      block = 0;
      continue;
    }
    for (const [k, v] of [['head', cell(r, 'head')], ['date', cell(r, 'date')], ['centre', `${cell(r, 'code')} ${cell(r, 'centre')}`.trim()]]) if (v) above[k] = v; // people fill these in once and leave the cells below empty
    const skip = (why) => out.skipped.push({ text: `${text}${paise ? `, ${inr(Math.abs(paise))}` : ''}`, why });
    if (paise === null) { if (cell(r, 'amount')) skip('The amount is not a number'); else if (cell(r, 'item') && (cell(r, 'voucher') || cell(r, 'date'))) skip('No amount'); continue; }
    if (!paise) continue;
    sum += paise; block += paise;
    if (paise < 0) { skip('Below zero. Remove or change the line it corrects instead'); continue; }
    const date = above.date ? day(above.date, americans) : null, centre = above.centre ? readCentre(above.centre) : titled !== undefined ? titled : given.centre;
    if (above.date && !date) { skip(`"${above.date}" is not a date`); continue; }
    if (above.centre && centre === undefined) { skip(`No centre called "${above.centre}" in Settings`); continue; }
    if (centre === undefined) ask('centre', `Which centre sent ${name ? `the sheet "${name}"` : 'this sheet'}? It does not say.`);
    if (!date && !month) ask('month', 'Which month is this sheet for? It has no dates.');
    const spent = date ?? (month === today.slice(0, 7) ? today : lastDay(month));
    if (spent > today) { skip('The date is in the future'); continue; }
    if (spent < first) { skip(`Before ${first}, when this list starts`); continue; }
    const line = { spent, dated: !!date, centre, item: cell(r, 'item').slice(0, 300), voucher: cell(r, 'voucher').slice(0, 60), paise, ...classify({ head: above.head, item: cell(r, 'item'), cause: cell(r, 'cause'), centre }, causes) };
    const key = ['expense', date ?? month, centre ?? 'central', line.head, line.item.toLowerCase().replace(/\s+/g, ' '), paise, line.voucher].join('|'), nth = (seen.get(key) ?? 0) + 1;
    seen.set(key, nth); // counted per worksheet: two equal lines are two purchases, but a sheet that repeats the others is not
    out.lines.push({ ...line, text, hash: sha256(`${key}|${nth}`) });
  }
  return out;
}

export const start = () => setting('ledgerStart') ?? `${istDay().slice(5) >= '04-01' ? istDay().slice(0, 4) : istDay().slice(0, 4) - 1}-04-01`;

// centre and month are what staff answered when the sheet itself did not say.
export function importExpenses(sheets, { centre, month, file = null }, by) {
  const kind = sheets.some((s) => headerIn(s.rows, 'sure') >= 0) ? 'sure' : 'usable', used = sheets.map((s) => [s, headerIn(s.rows, kind)]).filter(([, at]) => at >= 0);
  if (!used.length) throw new UserError('Could not find the row with the column names. An expense sheet needs at least an amount and a budget head, item or voucher column.');
  if (month && !/^20\d\d-(?:0[1-9]|1[0-2])$/.test(month)) throw new UserError('Please choose the month.');
  const given = { month: month || undefined, centre: centre === 'central' ? null : centre ? Number(centre) : undefined };
  if (given.centre && !get('SELECT 1 FROM centre WHERE id = ?', given.centre)) throw new UserError('That centre was not found.');
  return tx(() => {
    const readCentre = centreReader(), causes = headCauses(), read = used.map(([s, at]) => readSheet(s, at, given, readCentre, causes)), before = get('SELECT coalesce(max(id), 0) AS id FROM expense').id;
    const out = { source: 'expense', rows: 0, added: 0, repeated: 0, paise: 0, unsure: 0, skipped: read.flatMap((r) => r.skipped), notes: read.flatMap((r) => r.notes), months: new Set() };
    if (!setting('ledgerStart')) saveSetting('ledgerStart', start());
    const paidBack = new Set();
    for (const l of read.flatMap((r) => r.lines)) {
      out.rows++;
      // A bill that was paid back is counted already; its centre may write it into the monthly sheet as well.
      const claim = !get('SELECT 1 FROM expense WHERE row_hash = ?', l.hash) && all("SELECT id, voucher FROM expense WHERE row_hash LIKE 'claim:%' AND status = 'counted' AND centre_id IS ? AND amount_paise = ? AND substr(spent_on, 1, ?) = ?", l.centre, l.paise, l.dated ? 10 : 7, l.dated ? l.spent : l.spent.slice(0, 7)).find((e) => !paidBack.has(e.id));
      if (claim) { paidBack.add(claim.id); out.skipped.push({ text: `${l.text}, ${inr(l.paise)}`, why: `Counted already as “${claim.voucher}”, a bill that was paid back` }); continue; }
      const changed = l.voucher && get(`SELECT amount_paise AS paise FROM expense WHERE id <= ? AND status = 'counted' AND voucher = ? AND centre_id IS ? AND substr(spent_on, 1, 7) = ? AND lower(item) = ? AND amount_paise != ?
        AND NOT EXISTS (SELECT 1 FROM expense WHERE row_hash = ?)`, before, l.voucher, l.centre, l.spent.slice(0, 7), l.item.toLowerCase(), l.paise, l.hash);
      if (changed) { out.skipped.push({ text: `${l.text}, ${inr(l.paise)}`, why: `Voucher ${l.voucher} was already counted with ${inr(changed.paise)}. If the amount was corrected, remove the old line first` }); continue; }
      const added = run(`INSERT INTO expense(row_hash, file, spent_on, centre_id, head, item, label, cause, amount_paise, voucher, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(row_hash) DO NOTHING`,
        l.hash, file, l.spent, l.centre, l.head, l.item || null, l.label, l.cause, l.paise, l.voucher || null, by).changes;
      if (!added) { out.repeated++; continue; }
      out.added++; out.paise += l.paise; out.unsure += l.unsure ? 1 : 0; out.months.add(l.spent.slice(0, 7));
    }
    out.finished = allocate();
    out.months = [...out.months].sort();
    audit(by, 'expense.import', file, { ...out, skipped: out.skipped.length });
    return out;
  });
}

// One bill that was paid back. null: it is from before the list starts. Inside a transaction of the caller.
export function addExpense({ key, voucher, spent, centre, item, paise }, by) {
  if (!setting('ledgerStart')) saveSetting('ledgerStart', start());
  if (spent < start()) return null;
  const known = sheetLine({ spent, centre, paise });
  if (known) return { ...known, before: true };
  const l = classify({ head: '', item, cause: null, centre }, headCauses());
  const id = Number(run('INSERT INTO expense(row_hash, spent_on, centre_id, head, item, label, cause, amount_paise, voucher, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)', key, spent, centre, l.head, item, l.label, l.cause, paise, voucher, by).lastInsertRowid);
  allocate();
  return { id, label: l.label, cause: l.cause };
}
// The same bill in a centre's sheet, unless another claim stands for that line already. Lines without a day are kept on the last day of their month.
export const sheetLine = ({ spent, centre, paise }) => get("SELECT id, label, cause FROM expense e WHERE row_hash NOT LIKE 'claim:%' AND status = 'counted' AND spent_on IN (?, ?) AND centre_id IS ? AND amount_paise = ? AND NOT EXISTS (SELECT 1 FROM bill WHERE expense_id = e.id)", spent, lastDay(spent.slice(0, 7)), centre, paise) ?? null;

// ---------- Which donation paid for what ----------
// What a donation may be used for: a cause, '' for anything, '-' for money that is kept (corpus), '?' when we do not understand it, because nobody but the donor or staff may decide that.
export function wishReader() {
  const causes = setting('causes'), said = setting('wishes'), known = new Map();
  const read = (text) => {
    const c = said[text.toLowerCase()] ?? causes.find((x) => x.toLowerCase() === text.toLowerCase()) ?? (/corpus|endowment|membership|subscription by|sale of/i.test(text) ? '-' : readCause(text, causes).cause ?? '?');
    return /needed most/i.test(c) ? '' : c;
  };
  return (text) => { if (!text?.trim()) return ''; if (!known.has(text)) known.set(text, read(text.trim())); return known.get(text); };
}
const DONATION_DAY = "date(g.received_at, '+330 minutes')";
// Every received donation since the list began, oldest first, with how much of it is used.
function donations() {
  const wish = wishReader();
  return all(`SELECT g.id, ${DONATION_DAY} AS day, coalesce(g.centre_id, p.centre_id) AS centre, coalesce(g.cause, p.cause) AS cause, g.amount_paise - g.refunded_paise AS paise, coalesce(u.paise, 0) AS used, u.done
    FROM donation g LEFT JOIN campaign p ON p.id = g.campaign_id LEFT JOIN (SELECT x.donation_id, sum(x.paise) AS paise, max(e.spent_on) AS done FROM used x JOIN expense e ON e.id = x.expense_id GROUP BY x.donation_id) u ON u.donation_id = g.id
    WHERE g.status = 'received' AND g.received_at >= datetime(?, '-330 minutes') ORDER BY g.received_at, g.id`, start()).map((g) => ({ ...g, wish: wish(g.cause) }));
}

// Pairs open expenses with unused donations and returns how many donations are now used up. Repeating it changes nothing: a pair stays, unless a refund or a correction took the money away.
// shortcut: money carried over from before the start is not in the list, add an opening balance per fund if the treasurer wants it counted first
export function allocate() {
  for (const g of all(`SELECT u.donation_id AS id, sum(u.paise) - max(CASE g.status WHEN 'received' THEN g.amount_paise - g.refunded_paise ELSE 0 END) AS over FROM used u JOIN donation g ON g.id = u.donation_id GROUP BY u.donation_id HAVING over > 0`)) {
    let over = g.over;
    for (const u of all('SELECT u.expense_id, u.paise FROM used u JOIN expense e ON e.id = u.expense_id WHERE u.donation_id = ? ORDER BY e.spent_on DESC, e.id DESC', g.id)) {
      if (!over) break;
      const back = Math.min(over, u.paise);
      if (back === u.paise) run('DELETE FROM used WHERE expense_id = ? AND donation_id = ?', u.expense_id, g.id); else run('UPDATE used SET paise = paise - ? WHERE expense_id = ? AND donation_id = ?', back, u.expense_id, g.id);
      over -= back;
    }
  }
  const pools = new Map(), wish = wishReader();
  for (const g of donations()) if (g.used < g.paise) { const key = `${g.centre ?? ''}|${g.wish}`, p = pools.get(key) ?? pools.set(key, { list: [], at: 0 }).get(key); p.list.push({ id: g.id, day: g.day, left: g.paise - g.used }); }
  let finished = 0;
  for (const e of all(`SELECT e.id, e.spent_on AS day, e.centre_id AS centre, e.cause, e.amount_paise - coalesce(u.paise, 0) AS need FROM expense e LEFT JOIN (SELECT expense_id, sum(paise) AS paise FROM used GROUP BY expense_id) u ON u.expense_id = e.id
      WHERE e.status = 'counted' AND e.amount_paise > coalesce(u.paise, 0) ORDER BY e.spent_on, e.id`)) {
    const said = wish(e.cause), cause = said === '?' || said === '-' ? '' : said, at = e.centre ?? '', keys = new Set([`${at}|${cause}`, `${at}|`, `|${cause}`, '|']); // the narrowest wish first, "where needed most" last
    for (const key of keys) {
      const p = pools.get(key);
      while (p && e.need && p.at < p.list.length && p.list[p.at].day <= e.day) { // a donation cannot pay for something bought before it came
        const g = p.list[p.at], paise = Math.min(g.left, e.need);
        run('INSERT INTO used(expense_id, donation_id, paise) VALUES (?,?,?) ON CONFLICT(expense_id, donation_id) DO UPDATE SET paise = paise + excluded.paise', e.id, g.id, paise);
        e.need -= paise; g.left -= paise;
        if (!g.left) { p.at++; finished++; }
      }
    }
  }
  return finished;
}

// Staff change what a line was for, take it out, or put it back. The amount never changes: take the line out and import the right one.
export function changeExpense(id, { cause, label, remove, reason }, by) {
  const e = get('SELECT * FROM expense WHERE id = ?', Number(id)), why = clean(reason, 200), to = cause === undefined ? e?.cause : clean(cause) && !/needed most/i.test(cause) ? cause : null;
  if (!e || !why) throw new UserError(e ? 'Please say why.' : 'That line was not found.');
  if ((to && to !== e.cause && !setting('causes').includes(to)) || (label && !LABELS.includes(label))) throw new UserError('Please choose from the list.');
  run('DELETE FROM used WHERE expense_id = ?', e.id);
  run('UPDATE expense SET cause = ?, label = ?, status = ?, note = ? WHERE id = ?', to, label || e.label, remove ? 'void' : 'counted', why, e.id);
  audit(by, remove ? 'expense.remove' : 'expense.change', `expense:${e.id}`, { before: { cause: e.cause, label: e.label, status: e.status }, after: { cause: to, label: label || e.label }, reason: why });
  allocate();
}
// Staff say once what a donor's own words mean, for example a campaign title from another website.
export function saveWish(text, cause, by) {
  if (!clean(text, 200) || (cause !== '-' && !setting('causes').includes(cause))) throw new UserError('Please choose from the list.');
  tx(() => { saveSetting('wishes', { ...setting('wishes'), [text.trim().toLowerCase()]: cause }); audit(by, 'wish.save', null, { text, cause }); allocate(); });
}

// ---------- What came of it ----------
const median = (a) => (a.length ? a.sort((x, y) => x - y)[Math.floor(a.length / 2)] : null), days = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5);
// Per fund, since the start: what came in, what was used, what waits, and how long it takes.
export function funds() {
  const by = new Map(), unknown = new Map();
  for (const g of donations()) {
    const f = by.get(g.wish) ?? by.set(g.wish, { wish: g.wish, donations: 0, received: 0, used: 0, waiting: 0, oldest: null, took: [] }).get(g.wish);
    f.donations++; f.received += g.paise; f.used += g.used;
    if (g.used < g.paise) { f.waiting++; f.oldest ??= g.day; } else if (g.done) f.took.push(days(g.day, g.done));
    if (g.wish === '?') { const u = unknown.get(g.cause) ?? unknown.set(g.cause, { text: g.cause, donations: 0, paise: 0 }).get(g.cause); u.donations++; u.paise += g.paise; }
  }
  const spent = get("SELECT coalesce(sum(amount_paise), 0) AS paise FROM expense WHERE status = 'counted'").paise, covered = get('SELECT coalesce(sum(paise), 0) AS paise FROM used').paise;
  return { since: start(), spent, covered, unknown: [...unknown.values()], funds: [...by.values()].map(({ took, ...f }) => ({ ...f, days: median(took) })).sort(inOrder()) };
}
const inOrder = () => { const order = [...setting('causes').map((c) => (/needed most/i.test(c) ? '' : c)), '-', '?']; return (a, b) => order.indexOf(a.wish) - order.indexOf(b.wish); };
// Per fund, for any period: what was there on the first day, what came in, what was used, and what is left after the last day.
export function fundFlow(from, to) {
  const wish = wishReader(), by = new Map(), fund = (cause) => { const w = wish(cause); return by.get(w) ?? by.set(w, { wish: w, opening: 0, received: 0, used: 0 }).get(w); };
  for (const r of all(`SELECT coalesce(g.cause, p.cause) AS cause, ${DONATION_DAY} < ? AS before, sum(g.amount_paise - g.refunded_paise) AS paise FROM donation g LEFT JOIN campaign p ON p.id = g.campaign_id
      WHERE g.status = 'received' AND ${DONATION_DAY} BETWEEN ? AND ? GROUP BY 1, 2`, from, start(), to)) fund(r.cause)[r.before ? 'opening' : 'received'] += r.paise;
  for (const r of all(`SELECT coalesce(g.cause, p.cause) AS cause, e.spent_on < ? AS before, sum(u.paise) AS paise FROM used u JOIN expense e ON e.id = u.expense_id JOIN donation g ON g.id = u.donation_id LEFT JOIN campaign p ON p.id = g.campaign_id
      WHERE e.spent_on <= ? GROUP BY 1, 2`, from, to)) if (r.before) fund(r.cause).opening -= r.paise; else fund(r.cause).used += r.paise;
  return [...by.values()].map((f) => ({ ...f, left: f.opening + f.received - f.used })).sort(inOrder());
}

let kept = { at: 0 }; // adding up every donation for each visitor of a public page would be slow
export function usualDays(wish) {
  if (Date.now() - kept.at > 600e3) kept = { at: Date.now(), days: new Map(funds().funds.map((f) => [f.wish, f.days])) };
  return kept.days.get(wish) ?? null;
}

// What was spent between two days, added up by cause, label, head and centre. Holds nothing that could name a person.
export const spending = (from, to, centreId = null) => all(`SELECT e.cause, e.label, e.head, c.id AS centre_id, c.name AS centre, c.children, count(*) AS lines, sum(e.amount_paise) AS paise FROM expense e LEFT JOIN centre c ON c.id = e.centre_id
  WHERE e.status = 'counted' AND e.spent_on BETWEEN ? AND ? AND (? IS NULL OR e.centre_id = ?) GROUP BY e.cause, e.label, e.head, e.centre_id ORDER BY paise DESC`, from, to, centreId, centreId);
export function addUp(rows, key) {
  const by = new Map();
  for (const r of rows) by.set(r[key], (by.get(r[key]) ?? 0) + r.paise);
  return [...by].map(([name, paise]) => ({ name, paise })).sort((a, b) => b.paise - a.paise);
}

export function donationState(id) {
  const g = get(`SELECT g.id, g.donor_id, g.status, g.dedication, ${DONATION_DAY} AS day, coalesce(g.cause, p.cause) AS cause, coalesce(g.centre_id, p.centre_id) AS centre_id, g.amount_paise - g.refunded_paise AS paise FROM donation g LEFT JOIN campaign p ON p.id = g.campaign_id WHERE g.id = ?`, id);
  if (!g) return null;
  const parts = all(`SELECT substr(e.spent_on, 1, 7) AS month, c.name AS centre, c.children, c.source_url, e.label, sum(u.paise) AS paise, max(e.spent_on) AS done FROM used u JOIN expense e ON e.id = u.expense_id LEFT JOIN centre c ON c.id = e.centre_id
    WHERE u.donation_id = ? GROUP BY month, e.centre_id, e.label ORDER BY month, paise DESC`, id), used = parts.reduce((n, p) => n + p.paise, 0), wish = wishReader()(g.cause);
  const others = parts.length ? get(`SELECT count(DISTINCT coalesce(d.merged_into, d.id)) AS n FROM used u JOIN donation g ON g.id = u.donation_id JOIN donor d ON d.id = g.donor_id
    WHERE u.expense_id IN (SELECT expense_id FROM used WHERE donation_id = ?)`, id).n - 1 : 0;
  const state = g.status !== 'received' ? g.status : used ? (used < g.paise ? 'part' : 'used') : g.day < start() ? 'before' : wish === '-' ? 'kept' : wish === '?' ? 'unknown' : 'waiting';
  return { ...g, wish, state, used, others, parts, centre: g.centre_id && get('SELECT name FROM centre WHERE id = ?', g.centre_id).name };
}
// The address of a donation's own page. It is unguessable, and made only when somebody needs it.
export function donationToken(id) {
  run('UPDATE donation SET view_token = coalesce(view_token, ?) WHERE id = ?', randomBytes(16).toString('base64url'), id);
  return get('SELECT view_token AS t FROM donation WHERE id = ?', id).t;
}
