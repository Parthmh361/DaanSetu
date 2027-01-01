// Reads donation messages and field updates with plain rules. AI is asked only when these are unsure.

const DEVANAGARI = '०१२३४५६७८९';
const ascii = (s) => String(s ?? '').replace(/[०-९]/g, (c) => DEVANAGARI.indexOf(c))
  .replace(/\b\d[\doO]*[oO][\doO]*\b/g, (m) => m.replace(/o/gi, '0')); // "5oo" typed with the letter o

const UNITS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fourty: 40,
  fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const HINDI = {
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10, gyarah: 11, barah: 12,
  pandrah: 15, bees: 20, pachees: 25, pachis: 25, tees: 30, chalis: 40, chaalis: 40, pachas: 50, pachaas: 50, dedh: 1.5, dhai: 2.5, dhaai: 2.5,
};
const SCALES = {
  hundred: 100, hundrd: 100, hundered: 100, sau: 100, so: 100, thousand: 1000, thousnd: 1000, thousend: 1000, hazar: 1000, hazaar: 1000,
  hajar: 1000, hajaar: 1000, k: 1000, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5,
};
const fits = (part, unit) => part === 0 || (part % 100 === 0 && unit < 100) || (part % 100 >= 20 && part % 10 === 0 && unit < 10);

// Every number in a text, written as digits or words: "1,500", "1.5k", "five hundred", "dhai hazaar".
export function numbers(text) {
  const t = ascii(text).toLowerCase(), out = [];
  let cur = null, last = '';
  const flush = () => { if (cur && !cur.open) out.push({ value: cur.total + cur.part, start: cur.start, end: cur.end, words: cur.words, scaled: cur.scaled }); cur = null; };
  const start = (m, part, words) => { flush(); cur = { total: 0, part, start: m.index, end: m.index + m[0].length, words, scaled: false, open: !Number.isInteger(part) && words }; };
  for (const m of t.matchAll(/\d{1,3}(?:,\d{2})*,\d{3}(?:\.\d+)?|\d+(?:\.\d+)?|[a-z]+/g)) {
    const w = m[0], end = m.index + w.length, near = cur && /^[\s-]*$/.test(t.slice(cur.end, m.index)), unit = UNITS[w] ?? HINDI[w], scale = SCALES[w];
    if (/^\d/.test(w)) start(m, Number(w.replace(/,/g, '')), false);
    else if (unit) {
      if (near && cur.words && fits(cur.part, unit)) { cur.part += unit; cur.end = end; } else start(m, unit, true);
    } else if (scale && (w === 'k' ? near && !cur.words : w === 'so' ? near && last in HINDI : true)) {
      if (!near) start(m, 0, true);
      if (scale === 100) cur.part = (cur.part || 1) * 100; else { cur.total += (cur.part || 1) * scale; cur.part = 0; }
      Object.assign(cur, { end, scaled: true, open: false });
    } else if (w === 'and' && near && cur.scaled) cur.end = end;
    else flush();
    last = w;
  }
  flush();
  return out;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*';
const DATES = [
  [/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/i, (m) => [m[1], m[2], m[3]]],
  [/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/i, (m) => [m[3], m[2], m[1]]],
  [new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s-]*${MONTH}(?:[\\s,-]*(\\d{4}|\\d{2})\\b)?`, 'i'), (m) => [m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, m[1]]],
  [new RegExp(`\\b${MONTH}\\s*(\\d{1,2})(?:st|nd|rd|th)?\\b(?:[\\s,]*(\\d{4})\\b)?`, 'i'), (m) => [m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, m[2]]],
  [/\b(\d{1,2})\/(\d{1,2})\b/i, (m) => [null, m[2], m[1]]],
];
const iso = (y, mo, d) => {
  const s = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`, t = new Date(s + 'T00:00:00Z');
  return !isNaN(t) && t.toISOString().slice(0, 10) === s ? s : null;
};
// Shows a stored day, or a stored UTC time, as an Indian date: 24 Dec 2026.
const SHORT_DATE = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' }); // made once: this is slow
export const niceDate = (d) => SHORT_DATE.format(new Date(d.length > 10 ? d.replace(' ', 'T') + 'Z' : d + 'T06:30:00Z'));
const shift = (day, n) => new Date(Date.parse(day) + n * 864e5).toISOString().slice(0, 10);

// First date in a text as YYYY-MM-DD, day before month as in India. Without a year, the latest one that is not in the future.
export function readDate(text, today) {
  const t = ascii(text);
  for (const [re, parts] of DATES) {
    const m = t.match(re);
    if (!m) continue;
    const [y, mo, d] = parts(m);
    if (y) return iso(String(y).length === 2 ? '20' + y : y, mo, d);
    const thisYear = iso(today.slice(0, 4), mo, d);
    return thisYear && thisYear > today ? iso(Number(today.slice(0, 4)) - 1, mo, d) : thisYear;
  }
  return null;
}
export const blankDates = (t) => DATES.reduce((s, [re]) => s.replace(new RegExp(re.source, 'gi'), (m) => ' '.repeat(m.length)), t)
  .replace(/\b\d{1,2}(?::\d\d)?\s*(?:am|pm|baje)\b|\b\d{1,2}:\d\d\b/gi, (m) => ' '.repeat(m.length));

const CORRECTION = /\b(?:no|nahi+n?|sorry|actually|matlab|i mean|correction|galti|oops)\b/i;
// Of several candidates, a spoken correction ("42, no, 24") keeps the last one; otherwise we must ask.
function pickOne(items, t) {
  const values = [...new Set(items.map((i) => i.value))];
  if (values.length < 2) return { value: values[0] ?? null, unclear: false };
  const [a, b] = items.slice(-2);
  return CORRECTION.test(t.slice(a.end, b.start)) ? { value: b.value, unclear: false } : { value: null, unclear: true };
}

const BEFORE_MONEY = /(?:\brs\.?|\binr|₹|\brupees?|\brupaye?)\s*$/i;
const AFTER_MONEY = /^\s*(?:\/-|₹|(?:rs|inr|rupees?|rupaye?|rupaiya|bucks)\b)/i;
const NOT_MONEY = /^\s*(?:%|(?:percent|child\w*|kids?|bach+\w*|students?|years?|yrs?|saal|months?|mahin\w*|days?|din|weeks?|people|persons?|log|meals?|centres?|times?|st|nd|rd|th)\b)/i;

export function readAmount(text) {
  const t = blankDates(ascii(text));
  const found = numbers(t).filter((n) => n.value >= 1 && n.value < 1e7 && !NOT_MONEY.test(t.slice(n.end)) && !/\b(?:class|std|grade|standard)\s*$/i.test(t.slice(0, n.start)));
  const marked = found.filter((n) => BEFORE_MONEY.test(t.slice(0, n.start)) || AFTER_MONEY.test(t.slice(n.end)));
  const { value, unclear } = pickOne(marked.length ? marked : found.filter((n) => n.scaled || !n.words), t);
  return Number.isInteger(value) ? { amount: value, unclear } : { amount: null, unclear: unclear || value !== null };
}

const CAUSE_WORDS = [
  [/\b(?:edu\w*|ed[a-z]*tion|school\w*|s[h]?iksha|padh\w*|study|studies|books?|kitab\w*|teach\w*|class(?:es)?|learning|literacy)\b/i, /educ|school|learn/i],
  [/\b(?:meals?|food|kh+a*n[ae]|bhookh?\w*|lunch|dinner|nutrition|bhojan|ration|hunger|hungry|feed(?:ing)?)\b/i, /meal|food|nutri/i],
  [/\b(?:hea?l\w*th\w*|medic\w*|dawa\w*|ilaa?j|sehat|treatment|doctors?|check-?ups?|hygiene|hospital)\b/i, /health|medic/i],
  [/\b(?:skills?|sewing|silai|tailor\w*|vocational|livelihood|rojgar|rozgar)\b/i, /skill|livelihood/i],
  [/\b(?:wom[ae]n\w*|mahila\w*|sanitary|pads?|menstrual)\b/i, /wom[ae]n/i],
  [/where.{0,14}need|\bany ?(?:where|thing|cause)\b|\b(?:kahin|kuch|jahan?|kisi) bhi\b|\bgeneral\b|\b(?:you|aap) decide\b|no preference/i, /needed most|general/i],
];
export function readCause(text, causes) {
  const hit = new Set(causes.filter((c) => String(text).toLowerCase().includes(c.toLowerCase())));
  for (const [said, name] of CAUSE_WORDS) if (said.test(text)) { const c = causes.find((x) => name.test(x)); if (c) hit.add(c); }
  return { cause: hit.size === 1 ? [...hit][0] : null, unclear: hit.size > 1 };
}

// "cash 500 Ramesh education 98765 43210 by Deepak": what a volunteer types after taking cash. Staff see it before it is saved, so a wrong guess costs one correction. null = something else.
const CASH = /\b(?:cash|nakad|nagad|naqad|naqd|rokda|cheque|chq)\b|नकद|कैश/i, ASKS = /\?|\b(?:how|which|who|when|total|show|list|kitn[aei]|kaun|kab)\b/i;
const FILLER = new Set(`cash nakad nagad naqad naqd rokda cheque chq नकद कैश rs inr rupee rupees rupaye received receive got collected taken mila mile mili aaya aaye diya diye di de ne se ko ka ki ke liye from for at in of the a an on by to and
  donation donated daan given gave give gift through via phone mobile number no name centre center cause`.split(/\s+/));
const properly = (words) => { const s = words.join(' ').trim(); return !s ? null : /\p{Lu}/u.test(s) ? s : s.replace(/(?<!\p{L})\p{L}/gu, (c) => c.toUpperCase()); };
export function readCash(text, { causes, centres = [] }) {
  let t = ascii(text).replace(/\s+/g, ' ');
  if (!CASH.test(t) || !numbers(t).length || ASKS.test(t)) return null;
  const phone = t.match(/(?<!\d)(?:\+?91[ -]?|0)?([6-9]\d{9})(?!\d)/) ?? t.match(/.*((?<!\d)[6-9]\d{4}[ -]\d{5})(?!\d)/);
  if (phone) t = t.replace(phone[1], ' ').replace(/\+91\b/, ' ');
  const { amount } = readAmount(t), said = numbers(t).find((n) => n.value === amount), { cause } = readCause(t, causes), centre = centres.find((c) => t.toLowerCase().includes(c.name.toLowerCase())) ?? null;
  if (said) t = `${t.slice(0, said.start)} ${t.slice(said.end)}`;
  if (centre) t = t.replace(new RegExp(centre.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), ' ');
  const real = (words) => (words.match(/[\p{L}\p{M}.']+/gu) ?? []).filter((w) => /\p{L}/u.test(w)), about = (w) => FILLER.has(w.toLowerCase().replace(/\.$/, '')) || CAUSE_WORDS.some(([re]) => re.test(w)) || causes.some((c) => c.toLowerCase().split(/\W+/).includes(w.toLowerCase()));
  const by = t.match(/\b(?:by|given to|through|via)\s+(.+)/i), after = by ? real(by[1]) : [], end = after.findIndex(about), taker = after.slice(0, end < 0 ? 3 : Math.min(end, 3));
  if (taker.length) t = t.replace(taker.join(' '), ' ');
  return { amount, method: /cheque|chq/i.test(t) ? 'cheque' : 'cash', phone: phone ? `91${phone[1].replace(/\D/g, '')}` : null, cause, centre: centre?.name ?? null, collected: properly(taker), name: properly(real(t).filter((w) => !about(w)).slice(0, 5)) };
}

const DEDICATION = /\b(?:in (?:the |loving )*memory of|in honou?r of|on behalf of|on (?:the occasion of )?(?:my|his|her|our)\s[\w' ]{0,30}?(?:birthday|anniversary)|for (?:my|his|her|our)\s[\w' ]{0,30}?(?:birthday|anniversary)|[\w']+(?: [\w']+)? ki (?:yaad|smriti)|(?:birthday|anniversary) of)\b[^.,!?\n₹\d]{0,60}/i;
export const isMemorial = (d) => /memory|yaad|smriti/i.test(d || '');

// What a donor's message is about. 'unknown' means: ask the AI if there is one, otherwise show the menu.
export function readDonor(text, causes) {
  const t = String(text).trim(), short = t.split(/\s+/).length <= 3, is = (re) => re.test(t);
  const { amount, unclear: amountUnclear } = readAmount(t), { cause, unclear: causeUnclear } = readCause(t, causes);
  const gives = is(/\b(?:donat\w*|donet\w*|dona\w*|daan|dhaan|giv(?:e|ing)|gift|contribut\w*|support|sponsor\w*|dena|deni|dunga|dungi|bhejn\w*|madad|help)\b/i);
  const read = { amount, cause, unclear: amountUnclear || causeUnclear, dedication: t.match(DEDICATION)?.[0].trim() ?? null };
  const intent =
    short && is(/^(?:stop|unsubscribe|opt ?out|band kar\w*|mat bhej\w*)\b/i) ? 'stop'
    : short && is(/^(?:start|resume|shuru)\b/i) ? 'start'
    : is(/[$€£]|\b(?:usd|dollars?|euros?|gbp|aed|dirhams?|nri|foreign|abroad|from (?:the )?(?:us|usa|uk|uae|canada|australia|singapore|dubai|london))\b/i) && (gives || amount) ? 'foreign'
    : is(/\b(?:csr|corporate|pvt|private limited|ltd|llp|my company|our company|our firm)\b/i) ? 'corporate'
    : is(/\b(?:complain\w*|shikayat|disappoint\w*|not happy|unhappy|cheat\w*|fraud|nobody (?:repl|answer|call)\w*|no (?:reply|response|answer)|naraz|dhokha|refund|paise? wapas|wrong amount|galat|deducted twice|do baar|double payment|charged twice)\b/i) ? 'complaint'
    : is(/\b(?:already paid|i(?: have|'ve)? paid|paid|payment (?:done|complete\w*|ho gaya|kar diya|successful)|kar diya|bhej diya|de diya|transferred)\b/i) || is(/^(?:done|ho gaya)[.! ]*$/i) ? 'paid'
    : is(/\b(?:receipts?|reciept|ras[ie]+d|status|80g|certificate|my donations?|history)\b/i) && !(amount && is(/\b(?:donate|give|giving|dena|deni|dunga|dungi|contribute)\b/i)) ? 'status'
    : is(/\b(?:monthly|every month|each month|per month|har mahin\w*|auto ?pay)\b/i) ? 'monthly'
    : (amount || amountUnclear) && (gives || cause || causeUnclear || read.dedication || is(/^\D{0,12}[\d,.]+\D{0,12}$/) || BEFORE_MONEY.test(t.slice(0, t.search(/\d/))) || numbers(t).some((n) => n.scaled)) ? 'donate'
    : gives && !is(/\?|^(?:how|what|where|why|when|who|is|are|kya|kaise|kahan|kaun)\b/i) ? 'donate'
    : is(/\?|^(?:how|what|where|why|when|who|which|is|are|do|does|can|kya|kaise|kahan|kaun)\b/i) || is(/\b(?:genuine|trust\w*|fraud|scam|fake|registered|registration)\b/i) ? 'question'
    : 'unknown';
  return { intent, ...read };
}

const CHILD = /^\s*(?:\w+\s+){0,2}?(?:child\w*|kids?|bach+\w*|students?|chhatra\w*|ladk\w+|girls?|boys?|attend\w*|present|aaye|aae|the)\b/i;
const CHILD_BEFORE = /\b(?:attendance|present|total|count|bach+e|children|students)\s*(?:was|is|:|-|=|tha|the)?\s*$/i;
const NOT_COUNT = /^\s*(?:%|\/|(?:percent|years?|yrs?|saal|std|baje|am|pm|min\w*|ghant\w*|hours?|books?|copies|kits?|bags?|meals?|plates?|rupees?|rs|marks?|out of|mein se|me se|st|nd|rd|th)\b)/i;
const SUBJECT = /\b(maths?|english|hindi|marathi|science|computers?|reading|writing|drawing|art|music|dance|craft)\b/i;
const TYPES = [
  // The monthly activities on UPAY's own report form come first: "Bal Sabha class" is a Bal Sabha.
  [/\bbal ?sabha\b/i, 'Bal Sabha'], [/\b(?:ptm|parents?[’']?s? ?(?:teachers? ?)?meet\w*|palak sabha)\b/i, 'parents’ meeting'], [/\bseva ?(?:day|diwas)\b/i, 'Seva Day'], [/\b(?:clean\w*|swach+h?ta\w*|safai)\b/i, 'cleaning day'],
  [/\b(?:test|exam\w*|pariksha|quiz)\b/i, 'test'], [/\b(?:health|check-?up|doctor|medical|dental|eye camp)\b/i, 'health check-up'],
  [/\b(?:kh+a*na|meals?|lunch|dinner|food|bhojan|snacks?)\b/i, 'meal'], [/\b(?:distribut\w*|baan?t\w*|kits?|uniforms?|bags?|notebooks?|stationery)\b/i, 'distribution of supplies'],
  [/\b(?:festival|celebrat\w*|diwali|holi|christmas|utsav|event|function|annual day|picnic|trip|visit)\b/i, 'event'],
  [/\b(?:khel\w*|sports?|games?|cricket|football|kho-?kho|race)\b/i, 'sports session'], [/\b(?:class|classes|lesson|session|padh\w*|taught|teaching)\b/i, 'class'],
];
const CONCERN = /\b(?:accident|injur\w*|hurt|chot|fight|ladai|jhagda|sick|bimar|ill|hospital|police|missing|gayab|died|death|maut|fire|theft|chori|abuse\w*|unsafe|closed|band (?:tha|raha|hai))\b/i;

// Field update from a coordinator. Whatever is missing stays null, and the bot asks for it.
export function readUpdate(text, today) {
  const t = ascii(text), clean = blankDates(t);
  const items = numbers(clean).filter((n) => Number.isInteger(n.value) && n.value > 0 && n.value < 2000 && !NOT_COUNT.test(clean.slice(n.end)) && !/\b(?:class|std|grade|age|rs\.?|₹)\s*$/i.test(clean.slice(0, n.start)));
  const named = items.filter((n) => CHILD.test(clean.slice(n.end)) || CHILD_BEFORE.test(clean.slice(0, n.start)));
  const children = named.some((n) => n.value > 1) ? named.filter((n) => n.value > 1) : named; // "one child fell, 40 present" means 40
  // "42, no, 24 children": the number being corrected has no noun of its own, so look at all numbers then.
  const { value, unclear } = pickOne(CORRECTION.test(clean) || !children.length ? items.filter((n) => !n.words || children.includes(n)) : children, clean);
  const type = TYPES.find(([re]) => re.test(t))?.[1] ?? null, subject = t.match(SUBJECT)?.[1].toLowerCase().replace(/^math$/, 'maths');
  const day = /\b(?:parso|day before yesterday)\b/i.test(t) ? shift(today, -2) : /\b(?:kal|yesterday)\b/i.test(t) ? shift(today, -1) : /\b(?:aaj|today)\b/i.test(t) ? today : null;
  return {
    date: readDate(t, today) ?? day,
    type: subject && (!type || /^(?:test|class)$/.test(type)) ? `${subject} ${type ?? 'class'}` : type,
    child_count: value, unclear,
    concern: t.match(CONCERN)?.[0].toLowerCase() ?? null,
  };
}

// Removes what an AI provider must never see. Numbers that matter (counts, amounts) survive.
export function redact(text, names = []) {
  let t = String(text)
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]').replace(/[\w.-]+@[a-z]{2,}\b/gi, '[upi id]')
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, '[pan]').replace(/(?<!\d)\+?\d(?:[\s-]?\d){9,}(?!\d)/g, '[number]');
  for (const n of names) if (n?.length > 1) t = t.replace(new RegExp(`(?<![\\p{L}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'giu'), '[child]');
  return t;
}

const ORDINARY = new Set(`monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december
  jan feb mar apr jun jul aug sep sept oct nov dec math maths english hindi marathi urdu science computer computers art music drawing dance reading writing
  diwali holi christmas eid dussehra navratri rakhi republic independence day gandhi jayanti new year children child teacher teachers school centre center class std grade
  bal sabha sabhas seva days upay whatsapp india the and aaj kal`.split(/\s+/));
// Capitalised words in mid-sentence that may be somebody's name. Masked before AI, and shown to staff before approval.
export function possibleNames(text, known = '') {
  const skip = new Set(nameWords(known));
  return [...new Set([...String(text).matchAll(/(?<=[^.!?:\n\s]\s)\p{Lu}\p{Ll}{2,}/gu)].map((m) => m[0]))].filter((w) => !ORDINARY.has(w.toLowerCase()) && !skip.has(w.toLowerCase()));
}

const VAGUE = /\b(?:dozens?|hundreds|thousands|lakhs|half|quarter|third|double|twice|triple|most of|majority|percent|every child|all (?:the )?children)\b|%/i;
// Problems in one drafted sentence, given the numbers and names its source records allow. Empty list = safe to approve.
// quote: copied word for word from a page the NGO has already published, so "hundreds" is its own claim, not ours.
export function checkSentence(text, allowed, childNames = [], appeal = false, quote = false) {
  const problems = [];
  for (const n of numbers(text)) {
    if (n.words && !n.scaled && n.value < 2) continue; // "one of them", "do" are ordinary words
    if (!allowed.has(n.value)) problems.push(`"${ascii(text).slice(n.start, n.end)}" is not in the source record`);
  }
  const vague = !quote && text.match(VAGUE)?.[0];
  if (vague) problems.push(`"${vague}" is a claim about quantity that the source record does not make`);
  if (/₹|\brs\.?\s*\d|\brupees?\b/i.test(text) || (!appeal && /\byour (?:gift|donation|money|contribution|support)\b/i.test(text)))
    problems.push('Leave money and "your donation" out; that line is added for each donor in approved wording');
  const child = childNames.find((n) => new RegExp(`(?<![\\p{L}])${n}(?![\\p{L}])`, 'iu').test(text));
  if (child) problems.push(`"${child}" is a child's name without recorded consent`);
  return problems;
}

const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'shri', 'smt', 'sri', 'kumari', 'ji', 'the']);
export const nameWords = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{M}\s]/gu, ' ').split(/\s+/).filter((w) => w && !TITLES.has(w));
function oneTypo(a, b) {
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0;
  while (i < a.length && a[i] === b[i]) i++;
  while (j < Math.min(a.length, b.length) - i && a.at(-1 - j) === b.at(-1 - j)) j++;
  return Math.max(a.length, b.length) - i - j <= 1;
}
const sameWord = (a, b) => a === b || ((a.length === 1 || b.length === 1) && a[0] === b[0]) || oneTypo(a, b);
// "A. Rao", "Asha Rao" and "Aasha Rao" can be one person. This only supports a match made another way, never a merge.
export function sameName(a, b) {
  const [short, long] = [nameWords(a), nameWords(b)].sort((x, y) => x.length - y.length);
  return short.length > 0 && short.every((w) => long.some((x) => sameWord(w, x)));
}
