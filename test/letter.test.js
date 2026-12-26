// The method of scripts/letter-test.js on invented donors, where the truth is known.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { zip } from '../src/zip.js';
import { random } from '../scripts/random.js';
import { analyse, readCsv } from '../scripts/letter-test.js';

const dir = fileURLToPath(new URL('../.tmp/letter-test', import.meta.url)), q = (a) => a.map((v) => `"${v}"`).join(','), date = (d) => new Date(d * 864e5).toISOString().slice(0, 19).replace('T', ' ');
mkdirSync(dir, { recursive: true });
test.after(() => rmSync(dir, { recursive: true }));

// effect: how many times as often a donor gives again in the 8 weeks after the package. loyal: the same for the donors of quick teachers, with or without a package. One project in ten never sends one.
function invent({ effect, loyal, donors, seed }) {
  const next = random(seed), first = Date.UTC(2010, 0, 1) / 864e5, projects = [], donations = [], count = () => ({ donors: 0, again: 0, toAnotherTeacher: 0, beforeThePackage: 0 }), usual = { withPackage: count(), without: count() };
  for (let p = 0; p < donors / 5; p++) { const wait = 40 + Math.floor(next() * 200), f = first + Math.floor(next() * 900); projects.push(p % 10 ? { f, m: f + wait, lift: loyal ** ((240 - wait) / 56) } : { f, m: Infinity, lift: 1 }); }
  const line = (p, d, day, pay = 'creditcard', teacher = 'f') => donations.push(q([`p${p}`, `d${d}`, teacher, date(day), 40, pay, 'f', 'f', next() < 0.01 ? 'For the \\"best\\" class,\nwith love' : '']));
  for (let d = 0; d < donors; d++) {
    const p = Math.floor(next() * projects.length), { f, m, lift } = projects[p];
    const day1 = f - Math.floor(next() * 20), tally = usual[m < Infinity ? 'withPackage' : 'without'];
    line(p, d, day1); tally.donors++;
    for (let day = f + 1; day < f + 420; day++) if (next() < 0.0008 * lift * (day >= m && day < m + 56 ? effect : 1)) {
      line((p + 1) % projects.length, d, day);
      if (day <= day1 + 365) { tally.again++; tally.toAnotherTeacher++; if (m < Infinity && day < m) tally.beforeThePackage++; }
      break;
    }
    if (d % 50 === 0) line(p, `t${d}`, f, 'creditcard', 't'); // teachers and gift cards must not count
    if (d % 40 === 0) line((p + 2) % projects.length, d, f + 300, 'no_cash_received');
  }
  line(0, 'last', first + 1500);
  writeFileSync(join(dir, 'projects.zip'), zip({ 'projects.csv': `_projectid,_teacher_acctid,funding_status,date_completed,date_thank_you_packet_mailed\n${projects.map((x, i) => q([`p${i}`, `teacher${i}`, 'completed', date(x.f), x.m < Infinity ? date(x.m) : ''])).join('\n')}\n` }));
  // the real file has no line break after the column names
  writeFileSync(join(dir, 'donations.zip'), zip({ 'donations.csv': `_projectid, _donor_acctid, is_teacher_acct, donation_timestamp, donation_total, payment_method, via_giving_page, thank_you_packet_mailed, donation_message${donations.join('\n')}\n` }));
  return { lines: donations.length, usual };
}

test('the letter test finds a real effect, finds none where there is none, and is not fooled by quick teachers with loyal donors', async () => {
  for (const [effect, loyal, seed] of [[1.6, 1, 1], [1, 1, 2], [1, 1.25, 3]]) {
    const { lines, usual } = invent({ effect, loyal, donors: 40000, seed }), r = await analyse(dir), { plain, check, fair } = r.toAnotherTeacher, near = (x, truth) => x.low < truth && truth < x.high;
    assert.equal(r.donations, lines);
    assert.deepEqual(r.usual, usual);
    assert.ok(near(fair, effect) && near(plain, effect * loyal) && near(check, loyal), JSON.stringify({ effect, loyal, plain, check, fair }));
  }
});

test('the reader keeps quotes, commas and line breaks inside a field', async () => {
  const rows = [];
  writeFileSync(join(dir, 'x.zip'), zip({ 'x.csv': 'a,b,c"1","say \\"hi\\", twice\nplease","x"\n"2","","y"\n' }));
  await readCsv(join(dir, 'x.zip'), ['c', 'a'], (t) => rows.push(`${t(1)}${t(0)}`));
  assert.deepEqual(rows, ['1x', '2y']);
});
