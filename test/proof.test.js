// Did asking bring the money? One in ten is not asked, and only a difference larger than luck counts.
import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:', UPI_VPA: 'ngo@bank', PUBLIC_URL: 'https://donate.example.org', ORG_NAME: 'UPAY', SEND_ANY_TIME: '1' });
const { all, get, run, tx, istDay } = await import('../src/db.js');
const { transport } = await import('../src/whatsapp.js');
const { setConsent } = await import('../src/donors.js');
const { whyNot } = await import('../src/outbox.js');
const { scoreDonors } = await import('../src/growth.js');
const R = await import('../src/reports.js'), { proof, proofText, verdict, useless } = await import('../src/proof.js');
transport.send = async () => ({ id: `m-${Math.random()}` });
const id = (r) => Number(r.lastInsertRowid), ago = (n) => `${istDay(Date.now() - n * 864e5)} 06:00:00`;
let n = 0;
const donor = () => { const d = id(run('INSERT INTO donor(name, phone) VALUES (?,?)', `D ${++n}`, `91${9000000000 + n}`)); setConsent(d, { updates: true, appeals: true }, 'test'); return d; };
const gave = (d, days, rupees = 500) => run("INSERT INTO donation(donor_id, amount_paise, method, channel, cause, status, received_at) VALUES (?,?,'upi','razorpay','Child Education','received',?)", d, rupees * 100, ago(days));
const request = (segment = 'winback') => id(run("INSERT INTO report(kind, segment, sentences, facts, written_by) VALUES ('appeal',?,'[{\"text\":\"You supported {cause} with us.\",\"sources\":[]}]','{\"records\":[]}','template')", segment));

test('one in ten is not asked, gets no other request for a month, but still gets reports', () => {
  const people = tx(() => Array.from({ length: 200 }, () => { const d = donor(); gave(d, 500); run("INSERT INTO score(donor_id, segment, action, reason) VALUES (?,'Lapsed','winback','x')", d); return d; }));
  const r = request();
  assert.equal(R.decideReport(r, { approve: true }, 'fund').queued, 180);
  const left = all('SELECT donor_id AS id FROM unasked WHERE report_id = ?', r).map((x) => x.id);
  assert.equal(left.length, 20);
  assert.equal(get(`SELECT count(*) AS n FROM message WHERE donor_id IN (${left}) AND category = 'appeal'`).n, 0);
  for (const d of left) { assert.match(whyNot(d, 'appeal'), /Not asked on purpose/); assert.equal(whyNot(d, 'update'), null); }
  assert.ok(people.includes(left[0]));
  assert.match(proofText(proof()[0], 'Welcome back'), /first result comes 30 days after/);
  assert.match(get("SELECT body FROM message WHERE category = 'appeal' LIMIT 1").body, /Last time you gave ₹500\. Any amount helps\./);
});

test('a real effect is found, donations of others and later ones do not count', () => {
  const [r] = all('SELECT id FROM report');
  run('UPDATE report SET decided_at = ? WHERE id = ?', ago(40), r.id);
  tx(() => {
    for (let i = 0; i < 1800; i++) { const d = donor(); run("INSERT INTO message(donor_id, category, body, report_id, status) VALUES (?,'appeal','x',?,'sent')", d, r.id); if (i % 10 === 0) gave(d, 35); if (i % 7 === 0) gave(d, 5); }
    for (let i = 0; i < 200; i++) { const d = donor(); run('INSERT INTO unasked(report_id, donor_id) VALUES (?,?)', r.id, d); if (i % 100 === 0) gave(d, 35); }
  });
  const [k] = proof();
  assert.deepEqual([k.asked.n, k.asked.gave, k.unasked.n, k.unasked.gave, k.verdict], [1980, 180, 220, 2, 'works']);
  assert.match(proofText(k, 'Welcome back'), /of 1,980 people we asked, 9\.1% gave within 30 days, ₹4,545 per 100 people\. Of 220 we did not ask, 0\.9% gave, ₹455 per 100 people\. Asking works/);
});

test('without any real effect it stays quiet, although it looks every night', () => {
  let seed = 7, wrong = 0; // a fixed row of chance numbers, so the test gives the same answer every time
  const chance = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let run = 0; run < 300; run++) {
    const a = { n: 0, gave: 0 }, b = { n: 0, gave: 0 };
    let fooled = false;
    for (let round = 0; round < 12; round++) { for (let i = 0; i < 900; i++) { a.n++; a.gave += chance() < 0.05; } for (let i = 0; i < 100; i++) { b.n++; b.gave += chance() < 0.05; } fooled ||= verdict(a, b) === 'works'; }
    wrong += fooled;
  }
  assert.ok(wrong <= 6, `${wrong} of 300 useless requests were praised`);
  assert.equal(verdict({ n: 90, gave: 60 }, { n: 10, gave: 0 }), 'unknown', 'too few people');
  assert.equal(verdict({ n: 90000, gave: 4500 }, { n: 60000, gave: 3300 }), 'no');
});

test('a request that brings nothing is not written again', () => {
  tx(() => { run('DELETE FROM message'); run('DELETE FROM unasked'); run("UPDATE donation SET status = 'void'"); const { id: r } = get('SELECT id FROM report LIMIT 1'); run("UPDATE donor SET merged_into = NULL");
    const ids = all('SELECT id FROM donor').map((d) => d.id); ids.forEach((d, i) => { if (i < 1000) run("INSERT INTO message(donor_id, category, body, report_id, status) VALUES (?,'appeal','x',?,'sent')", d, r); else run('INSERT INTO unasked(report_id, donor_id) VALUES (?,?)', r, d); if (i < 5 || i > 2100) gave(d, 35); }); });
  assert.equal(useless('winback'), true);
  assert.equal(useless('ask'), false);
});

test('who gave once gets one request after a report, and only one; monthly giving is offered after three donations', () => {
  const once = donor(), thrice = donor(), twice = donor();
  gave(once, 120, 100); for (const d of [40, 130, 220]) gave(thrice, d, 100); for (const d of [40, 130]) gave(twice, d, 100);
  const action = (d) => get('SELECT action FROM score WHERE donor_id = ?', d).action;
  scoreDonors();
  assert.equal(action(once), 'report', 'first the report');
  run("INSERT INTO message(donor_id, category, body, cycle, status, sent_at) VALUES (?,'update','x','2026-Q3','sent',?)", once, ago(20));
  scoreDonors();
  assert.deepEqual([action(once), action(thrice), action(twice)], ['second', 'autopay', 'report']);
  const r = request('second');
  assert.deepEqual(R.audience(R.getReport(r)), [once]);
  R.decideReport(r, { approve: true }, 'fund');
  run("UPDATE message SET status = 'sent', sent_at = ? WHERE category = 'appeal' AND donor_id = ?", ago(80), once);
  assert.deepEqual(R.audience(R.getReport(request('second'))), []);
});
