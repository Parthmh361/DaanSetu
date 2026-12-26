// Does telling donors what their donation did bring them back? Tested on real donations of money: DonorsChoose's open data,
// which holds every donation to a US school project and the day the package "what your donation did" was mailed to its donors.
// The method was fixed before the first look at a result:
//   Who: people whose first donation ever was their own money for one project that was then funded. No teachers.
//   Left out: packages dated less than 4 weeks after the funding. From 2006 to 2008 only 1 in 100 came that fast; since 2010 up to a third are dated in the first week, which looks like an automatic entry without a package.
//   Fair pairs: projects funded in the same week, seen in the same month, similar donations. Some donors got the package in the last 8 weeks, the others get it in the coming 8.
//   Counted: the second donation, above all to another teacher's class, because the same teacher may simply ask again.
//   Counter-check: the same comparison 8 weeks earlier, when nobody has the package yet. A difference there comes from the teachers (quick ones may have more loyal donors), so the result is divided by it.
// Added after the first result, to see why the usual comparison looks so good: who gave again within a year, with and without a package, and how many of those donations came before the package was even sent.
// Usage: npm run letter-test [-- folder]      Downloads about 750 MB the first time; a stopped download goes on where it was.
import { createReadStream, createWriteStream, existsSync, mkdirSync, statSync, renameSync, openSync, readSync, closeSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createInflateRaw } from 'node:zlib';

const FILES = [
  ['projects.zip', 127830853, 'https://web.archive.org/web/20160322013515id_/https://s3.amazonaws.com/open_data/csv/opendata_projects.zip'],
  ['donations.zip', 617299644, 'https://web.archive.org/web/20160322014319id_/https://s3.amazonaws.com/open_data/csv/opendata_donations.zip'],
];
// One file after the other, with a long pause before the next request: the archive turns away anyone who asks again soon.
let asked = false;
async function download(dir, [name, size, url]) {
  const file = join(dir, name), part = `${file}.part`, have = () => (existsSync(part) ? statSync(part).size : 0);
  while (!existsSync(file)) {
    if (have() < size) {
      if (asked) await new Promise((ok) => setTimeout(ok, 420e3));
      asked = true;
      try {
        const from = have(), r = await fetch(url, { headers: { ...(from && { range: `bytes=${from}-` }), 'user-agent': 'Mozilla/5.0 (compatible; data-reader/1.0)' } });
        if (r.status !== (from ? 206 : 200)) throw new Error(`HTTP ${r.status}`);
        await pipeline(Readable.fromWeb(r.body), createWriteStream(part, { flags: 'a' }));
      } catch (e) { console.log(`${name}: ${e.message}. The next request goes out in 7 minutes.`); }
      console.log(`${name}: ${(have() / 1e6).toFixed(0)} of ${(size / 1e6).toFixed(0)} MB`);
    }
    if (have() === size) renameSync(part, file);
  }
}

// Reads a zipped CSV row by row without unpacking it to the disk. In these files a quote inside a field is written as \".
export async function readCsv(file, names, each) {
  const fd = openSync(file, 'r'), head = Buffer.alloc(30);
  readSync(fd, head, 0, 30, 0); closeSync(fd);
  let buf = Buffer.alloc(0), at = null, cells = [];
  const text = (k) => { const [a, b] = [cells[2 * at[k]], cells[2 * at[k] + 1]]; return buf[a] === 34 ? buf.toString('latin1', a + 1, b - 1) : buf.toString('latin1', a, b); };
  for await (const chunk of createReadStream(file, { start: 30 + head.readUInt16LE(26) + head.readUInt16LE(28), highWaterMark: 1 << 20 }).pipe(createInflateRaw({ chunkSize: 1 << 20 }))) {
    buf = Buffer.concat([buf, chunk]);
    let i = 0;
    if (!at) { // the column names come first, in one of the files without a line break after them
      i = buf.indexOf(34);
      if (i < 0) continue;
      const heads = buf.toString('latin1', 0, i).split(',').map((s) => s.trim());
      at = names.map((n) => heads.indexOf(n));
      if (at.includes(-1)) throw new Error(`Column not found: ${names[at.indexOf(-1)]}. The file has ${heads.join(', ')}`);
    }
    let row = i, start = i, quoted = false;
    cells = [];
    for (; i < buf.length; i++) {
      const c = buf[i];
      if (quoted) { if (c === 92) i++; else if (c === 34) quoted = false; continue; }
      if (c === 34) quoted = true;
      else if (c === 44 || c === 10) {
        cells.push(start, i); start = i + 1;
        if (c === 10) { if (cells.length > 2) each(text); cells = []; row = i + 1; }
      }
    }
    buf = buf.subarray(row);
  }
}

const DAY = 864e5, SPAN = 56, FASTEST = 28, WINDOWS = [-2, -1, 0, 1, 2], WEEKS = 52, GROUPS = 50, FROM = Date.UTC(2009, 0, 1) / DAY; // a window is 8 weeks; window 0 starts on the day of the package
const seen = new Map(), dayOf = (s) => { if (s.length < 10) return -1; const d = s.slice(0, 10); if (!seen.has(d)) seen.set(d, Date.parse(d) / DAY); return seen.get(d); };
const ids = () => { const m = new Map(); return Object.assign((s) => { let n = m.get(s); if (n === undefined) m.set(s, n = m.size); return n; }, { find: (s) => m.get(s) ?? -1, count: () => m.size }); };
const grow = (a, n) => { if (n < a.length) return a; const b = new a.constructor(a.length * 2); b.set(a); return b; };
const OWN = new Set(['creditcard', 'paypal', 'amazon', 'check']); // not: matching money, gift cards and returned credit

export async function analyse(dir) {
  // Projects: the day they were funded, the day the package was mailed, and the teacher
  const project = ids(), teacher = ids();
  let funded = new Int32Array(1 << 16), mailed = new Int32Array(1 << 16), by = new Int32Array(1 << 16);
  await readCsv(join(dir, 'projects.zip'), ['_projectid', '_teacher_acctid', 'funding_status', 'date_completed', 'date_thank_you_packet_mailed'], (t) => {
    const p = project(t(0));
    [funded, mailed, by] = [grow(funded, p), grow(mailed, p), grow(by, p)];
    by[p] = teacher(t(1)); funded[p] = t(2) === 'completed' ? dayOf(t(3)) : -1; mailed[p] = dayOf(t(4));
  });
  // Donations, in the order of the file
  const donor = ids();
  let who = new Int32Array(1 << 20), what = new Int32Array(1 << 20), when = new Int32Array(1 << 20), dollars = new Float32Array(1 << 20), marks = new Uint8Array(1 << 20), n = 0, last = 0;
  await readCsv(join(dir, 'donations.zip'), ['_projectid', '_donor_acctid', 'is_teacher_acct', 'donation_timestamp', 'donation_total', 'payment_method', 'via_giving_page', 'thank_you_packet_mailed'], (t) => {
    const day = dayOf(t(3));
    if (day < 0) return;
    [who, what, when, dollars, marks] = [who, what, when, dollars, marks].map((a) => grow(a, n));
    who[n] = donor(t(1)); what[n] = project.find(t(0)); when[n] = day; dollars[n] = Number(t(4)) || 0; last = Math.max(last, day);
    marks[n++] = (OWN.has(t(5)) ? 1 : 0) | (t(2) === 't' ? 2 : 0) | (t(6) === 't' ? 4 : 0) | (t(7) === 't' ? 8 : 0);
  });
  // The donations of each donor side by side
  const start = new Int32Array(donor.count() + 1), order = new Int32Array(n);
  for (let i = 0; i < n; i++) start[who[i] + 1]++;
  for (let d = 0; d < donor.count(); d++) start[d + 1] += start[d];
  const fill = start.slice();
  for (let i = 0; i < n; i++) order[fill[who[i]]++] = i;

  // Days watched and second donations, for each window around the package, in each group of comparable donors. GROUPS is only for the range of the result.
  const months = Math.ceil((last - FROM) / 30.4375) + 1, STRATA = months * WEEKS * 12, size = STRATA * WINDOWS.length * GROUPS;
  const time = new Uint32Array(size), any = new Uint16Array(size), other = new Uint16Array(size), waits = [], out = { donations: n, donors: donor.count(), projects: project.count(), first: 0, used: 0 };
  const people = []; // [stratum without time, funded, mailed, second donation, to another teacher, group]
  const usual = Object.fromEntries(['withPackage', 'without'].map((k) => [k, { donors: 0, again: 0, toAnotherTeacher: 0, beforeThePackage: 0 }]));
  for (let d = 0; d < donor.count(); d++) {
    let first = Infinity, second = Infinity, elsewhere = false, one = -1, fine = true;
    for (let k = start[d]; k < start[d + 1]; k++) first = Math.min(first, when[order[k]]);
    for (let k = start[d]; k < start[d + 1]; k++) { const i = order[k]; if (when[i] === first) { fine &&= (marks[i] & 3) === 1 && what[i] >= 0 && (one < 0 || what[one] === what[i]); one = i; } else if (marks[i] & 1 && when[i] < second) second = when[i]; }
    if (!fine || first < FROM) continue;
    out.first++;
    const p = what[one], f = funded[p], m = mailed[p];
    if (second < Infinity) for (let k = start[d]; k < start[d + 1]; k++) { const i = order[k]; if (when[i] === second && marks[i] & 1 && what[i] >= 0 && by[what[i]] !== by[p]) elsewhere = true; }
    if (f >= first && first + 365 <= last) { const s = usual[m < 0 ? 'without' : 'withPackage']; s.donors++; if (second <= first + 365) { s.again++; s.toAnotherTeacher += elsewhere ? 1 : 0; s.beforeThePackage += second < m ? 1 : 0; } }
    if (f < first || m - f < FASTEST || f + WEEKS * 7 > last || second <= f) continue; // funded after the donation, a package that can be real, a full year to watch, and still a one-time donor when it was funded
    out.used++; waits.push(m - f);
    people.push([((marks[one] & 4 ? 1 : 0) * 3 + (dollars[one] < 50 ? 0 : dollars[one] < 100 ? 1 : 2)) * 2 + (marks[one] & 8 ? 1 : 0), f, m, second, elsewhere, p % GROUPS]);
  }
  const cell = (kind, day, f, k, g) => (((Math.floor((day - FROM) / 30.4375) * WEEKS + Math.floor((day - f - 1) / 7)) * 12 + kind) * WINDOWS.length + k + 2) * GROUPS + g;
  for (const [kind, f, m, second, elsewhere, g] of people) {
    for (let day = Math.max(f + 1, m - 2 * SPAN), end = Math.min(f + WEEKS * 7, m + 3 * SPAN - 1, second); day <= end; day++) time[cell(kind, day, f, Math.floor((day - m) / SPAN), g)]++;
    if (second <= f + WEEKS * 7 && second >= m - 2 * SPAN && second < m + 3 * SPAN) { const c = cell(kind, second, f, Math.floor((second - m) / SPAN), g); any[c]++; other[c] += elsewhere ? 1 : 0; }
  }

  // How often donors in window a gave again compared with window b (Mantel-Haenszel), with a 95% range from leaving out one fiftieth of the projects at a time
  function compare(events, a, b, keep = () => true) {
    const num = new Float64Array(GROUPS + 1), den = new Float64Array(GROUPS + 1), got = [0, 0], watched = [0, 0];
    const at = (s, w) => (s * WINDOWS.length + w + 2) * GROUPS;
    for (let s = 0; s < STRATA; s++) {
      if (!keep(s % 12)) continue;
      const [i, j] = [at(s, a), at(s, b)];
      let ea = 0, eb = 0, ta = 0, tb = 0;
      for (let g = 0; g < GROUPS; g++) { ea += events[i + g]; eb += events[j + g]; ta += time[i + g]; tb += time[j + g]; }
      if (!ta || !tb) continue;
      got[0] += ea; got[1] += eb; watched[0] += ta; watched[1] += tb;
      for (let g = 0; g <= GROUPS; g++) { // the last round leaves nothing out
        const [x, y, p, q] = g < GROUPS ? [ea - events[i + g], eb - events[j + g], ta - time[i + g], tb - time[j + g]] : [ea, eb, ta, tb];
        if (p && q) { num[g] += (x * q) / (p + q); den[g] += (y * p) / (p + q); }
      }
    }
    const log = Array.from(num, (v, g) => Math.log(v / den[g]));
    return { log, donations: got, rate: (got[0] / watched[0]) * SPAN * 100 }; // rate: second donations of 100 donors in 8 weeks
  }
  const round = (v) => Math.round(v * 1000) / 1000;
  function range(log) {
    const all = log.at(-1), parts = log.slice(0, -1), mean = parts.reduce((x, y) => x + y) / GROUPS, se = Math.sqrt(((GROUPS - 1) / GROUPS) * parts.reduce((x, y) => x + (y - mean) ** 2, 0));
    return { times: round(Math.exp(all)), low: round(Math.exp(all - 1.96 * se)), high: round(Math.exp(all + 1.96 * se)) };
  }
  // The comparison, the counter-check, and the comparison divided by the counter-check
  function result(events, keep) {
    const main = compare(events, 0, -1, keep), check = compare(events, -1, -2, keep), fair = main.log.map((v, g) => v - check.log[g]);
    return { plain: range(main.log), check: range(check.log), fair: range(fair), donations: main.donations, with: round(main.rate), without: round(main.rate / Math.exp(fair.at(-1))) };
  }
  return {
    ...out, until: new Date(last * DAY).toISOString().slice(0, 10), waitDays: waits.sort((a, b) => a - b)[Math.floor(waits.length / 2)],
    toAnotherTeacher: result(other), toAnyone: result(any), later: [1, 2].map((w) => range(compare(other, w, -1).log)),
    foundItself: result(other, (k) => k < 6), throughAPage: result(other, (k) => k >= 6), gotThePackage: result(other, (k) => k % 2 === 1), sawItOnline: result(other, (k) => k % 2 === 0), usual,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] || 'data/donorschoose';
  mkdirSync(dir, { recursive: true });
  for (const f of FILES) await download(dir, f);
  const result = await analyse(dir);
  writeFileSync(new URL('../data/letter-test.json', import.meta.url), `${JSON.stringify({ source: 'DonorsChoose.org open data, August 2015', ...result }, null, 1)}\n`);
  console.log(JSON.stringify(result, null, 1));
}
