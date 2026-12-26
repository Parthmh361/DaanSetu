import test from 'node:test';
import assert from 'node:assert/strict';
import { readDonor, readUpdate, readDate, numbers, redact, checkSentence, isMemorial, readCause, readCash } from '../src/text.js';

const CAUSES = ['Education', 'Meals', 'Health', 'Where needed most'];
const [E, M, H, W] = CAUSES;

// 30 donor messages: [text, intent, amount, cause]. null = the bot must ask, never guess.
const DONOR = [
  ['I want to give 500 for education', 'donate', 500, E],
  ['donate 1000', 'donate', 1000, null],
  ['500', 'donate', 500, null],
  ['Rs.1,500/- for meals', 'donate', 1500, M],
  ['five hundred for school kids', 'donate', 500, E],
  ['1k for food', 'donate', 1000, M],
  ['1.5k padhai ke liye', 'donate', 1500, E],
  ['mujhe paanch sau rupaye dena hai bachon ki padhai ke liye', 'donate', 500, E],
  ['dhai hazaar khana ke liye', 'donate', 2500, M],
  ['5oo for eduction', 'donate', 500, E],
  ['i wnat to donat 2000 for helth', 'donate', 2000, H],
  ['ek hazar dena chahta hun', 'donate', 1000, null],
  ['₹2,000 where it is needed most', 'donate', 2000, W],
  ['1000 kahin bhi laga do', 'donate', 1000, W],
  ['I would like to donate', 'donate', null, null],
  ['want to support education', 'donate', null, E],
  ['500 or 1000 for books', 'donate', null, E],
  ['500 no 1000 for books', 'donate', 1000, E],
  ['300 for food and education', 'donate', 300, null],
  ['5 lakh for class 5 students', 'donate', 500000, E],
  ['1100 in memory of my father', 'donate', 1100, null],
  ['१५०० शिक्षा के लिए 1500 education', 'donate', 1500, E],
  ['i paid 500 yesterday', 'paid', 500, null],
  ['send my receipt', 'status', null, null],
  ['STOP', 'stop', null, null],
  ['can i give monthly', 'monthly', null, null],
  ['Is this genuine? How do I know it is not a scam?', 'question', null, null],
  ['where does my money go?', 'question', null, null],
  ['I want to give 100 dollars from USA', 'foreign', 100, null],
  ['we are a pvt ltd company, need csr proposal', 'corporate', null, null],
];

test('30 donor messages: intent, amount and cause, with unclear parts left for the bot to ask', () => {
  const wrong = DONOR.flatMap(([text, intent, amount, cause]) => {
    const r = readDonor(text, CAUSES);
    return r.intent === intent && r.amount === amount && r.cause === cause ? [] : [`${text}\n   want ${intent}/${amount}/${cause}\n   got  ${r.intent}/${r.amount}/${r.cause}`];
  });
  assert.deepEqual(wrong, []);
});

test('ordinary sentences are not mistaken for commands or amounts', () => {
  const r = (t) => readDonor(t, CAUSES);
  assert.equal(r('I want to stop hunger, 500 for meals').intent, 'donate');
  assert.equal(r('call me on 9876543210').amount, null);
  assert.equal(r('do you help 2 children?').amount, null);
  assert.equal(r('hi').intent, 'unknown');
  assert.equal(r('I will give 500 so please call').amount, 500); // "so" is also Hindi for hundred
  assert.equal(r('my receipt for 500 donation').intent, 'status');
  assert.equal(isMemorial(r('1100 in memory of my father').dedication), true);
  assert.equal(isMemorial(r('500 for my daughter\'s birthday').dedication), false);
  assert.match(r('500 for my daughter\'s birthday').dedication, /birthday/);
});

// 20 typed field updates on 2026-12-25 (a Friday): [text, date, type, children]
const T = '2026-12-25', Y = '2026-12-24';
const UPDATES = [
  ['Aaj 42 bachche aaye, maths ka test liya', T, 'maths test', 42],
  ['42, no, 24 children came today for reading class', T, 'reading class', 24],
  ['42 nahi 24 bachche the, khana diya', null, 'meal', 24],
  ['kal english class thi, 35 students present', Y, 'english class', 35],
  ['24 Dec health checkup, 61 children', Y, 'health check-up', 61],
  ['25/12/2026 Christmas celebration, attendance 58', T, 'event', 58],
  ['Diwali event 12-11-2026: 70 kids', '2026-11-12', 'event', 70],
  ['20 ladke aur 22 ladkiyan aaye, class 5 maths', null, 'maths class', null],
  ['forty two children, science class today', T, 'science class', 42],
  ['bees bachche aaj drawing', T, 'drawing class', 20],
  ['class 7 ke 18 bachon ko notebooks baanti', null, 'distribution of supplies', 18],
  ['sports day tha, 55 bachhe, bahut maza aaya', null, 'sports session', 55],
  ['aaj 10 baje se 12 baje tak padhai, 31 bachche', T, 'class', 31],
  ['computer class', null, 'computer class', null],
  ['aaj ek bachche ko chot lagi, 40 present the', T, null, 40],
  ['42 bachon ne test diya, sorry 44', null, 'test', 44],
  ['parso 27 children had lunch, 27 plates', '2026-12-23', 'meal', 27],
  ['४२ बच्चे 42 children aaj hindi class', T, 'hindi class', 42],
  ['present: 39, reading', null, 'reading class', 39],
  ['good morning', null, null, null],
];

test('20 field updates: date, activity and child count, with corrections and nothing invented', () => {
  const wrong = UPDATES.flatMap(([text, date, type, count]) => {
    const r = readUpdate(text, T);
    return r.date === date && r.type === type && r.child_count === count ? [] : [`${text}\n   want ${date}/${type}/${count}\n   got  ${r.date}/${r.type}/${r.child_count}`];
  });
  assert.deepEqual(wrong, []);
});

test('incidents are flagged, and girls plus boys is a question, not a sum', () => {
  assert.equal(readUpdate('aaj ek bachche ko chot lagi, 40 present the', T).concern, 'chot');
  assert.equal(readUpdate('Aaj 42 bachche aaye', T).concern, null);
  assert.equal(readUpdate('20 ladke aur 22 ladkiyan aaye', T).unclear, true);
});

test('numbers in words and digits, Indian style', () => {
  const v = (t) => numbers(t).map((n) => n.value);
  assert.deepEqual(v('one thousand five hundred'), [1500]);
  assert.deepEqual(v('1,00,000 and 2.5 lakh'), [100000, 250000]);
  assert.deepEqual(v('twenty two, 5 hundred, dedh sau'), [22, 500, 150]);
  assert.deepEqual(v('five hundred and fifty'), [550]);
  assert.deepEqual(v('a hundred people'), [100]);
});

test('dates are day first, never in the future', () => {
  assert.equal(readDate('05/11/26', T), '2026-11-05');
  assert.equal(readDate('28 Dec', T), '2025-12-28'); // no year given: the last one that has happened
  assert.equal(readDate('31-02-2026', T), null);
  assert.equal(readDate('26-Nov-2026 10:15:00', T), '2026-11-26');
});

test('nothing identifying reaches the AI, but counts and amounts survive', () => {
  const out = redact('Asha 98765 43210, asha.k@mail.com, ABCDE1234F, asha@okaxis: Ravi and 42 children got ₹1,500', ['Ravi']);
  assert.equal(out, 'Asha [number], [email], [pan], [upi id]: [child] and 42 children got ₹1,500');
  assert.equal(redact('Ravina came', ['Ravi']), 'Ravina came');
});

test('a drafted sentence may only use numbers from its source record', () => {
  const ok = new Set([42, 24, 2026]);
  assert.deepEqual(checkSentence('On 24 December 2026, 42 children sat a maths test.', ok), []);
  assert.deepEqual(checkSentence('Forty-two children came, and one of them read aloud.', ok), []);
  for (const bad of ['45 children came.', 'Forty children came.', 'Nearly 90% passed.', 'Dozens of children came.', 'Hundreds came.', 'Attendance doubled: double last month.',
    'Your gift taught 42 children.', 'Your donation taught 42 children.', '₹500 fed 42 children.', '४५ children came.'])
    assert.ok(checkSentence(bad, ok).length, bad);
  assert.match(checkSentence('Ravi came with 42 children.', ok, ['Ravi'])[0], /child's name/);
});

test('UPAY’s own causes, in the words donors use', () => {
  const causes = ['Child Education', 'Skill Development', 'Health & Nutrition', 'Women Empowerment', 'Where needed most'];
  const said = { 'for school books': 0, 'bachchon ki padhai': 0, 'one sewing machine': 1, 'silai class ke liye skill': null, 'khana for kids': 2, 'health camp': 2, 'sanitary pads': 3, 'mahila': 3, 'anywhere you need it': 4, 'aap decide karo': 4, 'my friend told me': null };
  for (const [text, i] of Object.entries(said)) assert.equal(readCause(text, causes).cause, i === null ? null : causes[i], text);
});

test('a cash sentence is taken apart the way volunteers type it', () => {
  const read = (s) => { const r = readCash(s, { causes: CAUSES, centres: [{ name: 'Nagpur' }, { name: 'Jagdish Nagar' }] }); return r && [r.amount, r.name, r.phone, r.cause, r.collected, r.centre, r.method]; };
  for (const [text, ...want] of [
    ['cash 500 Ramesh education 9876543210', 500, 'Ramesh', '919876543210', E, null, null, 'cash'],
    ['500 cash Ramesh Kumar 98765 43210 meals by Deepak Jain', 500, 'Ramesh Kumar', '919876543210', M, 'Deepak Jain', null, 'cash'],
    ['cheque 5000 from Sunita Rao for education at Jagdish Nagar centre collected by rakesh kumar', 5000, 'Sunita Rao', null, E, 'Rakesh Kumar', 'Jagdish Nagar', 'cheque'],
    ['ramesh ne 500 rupaye cash diye', 500, 'Ramesh', null, null, null, null, 'cash'],
    ['cash 75000 98765 43210 Asha', 75000, 'Asha', '919876543210', null, null, null, 'cash'],
    ['Rs.1,500/- cash Smt. Leela Nair khana ke liye, given to Deepak', 1500, 'Smt. Leela Nair', null, M, 'Deepak', null, 'cash'],
    ['paanch sau nakad hari +91 9876543210', 500, 'Hari', '919876543210', null, null, null, 'cash'],
    ['cash 250', 250, null, null, null, null, null, 'cash'],
  ]) assert.deepEqual(read(text), want, text);
  for (const text of ['how much cash came this month?', 'December me kitna cash aaya', 'cash register', '500 for education']) assert.equal(read(text), null, text);
});
