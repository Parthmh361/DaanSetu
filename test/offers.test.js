// What somebody is asked for: in proportion to what they give, for the cause they care about, and near a day that fits.
import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:' });
const { offerFor, dayFor, usually } = await import('../src/offers.js');
const { run } = await import('../src/db.js');
const { occasions } = await import('../src/posts.js');

test('the largest way to give that is not more than somebody usually gives', () => {
  const ask = (cause, rupees) => offerFor(cause, rupees * 100)?.text;
  assert.equal(ask('Child Education', 400), 'give books for a library');
  assert.equal(ask('Child Education', 4999), 'give books for a library');
  assert.equal(ask('Child Education', 5000), 'sponsor a teacher (₹5,000 a month)');
  assert.equal(ask('Child Education', 90000), 'sponsor a library (₹15,000 a month)');
  assert.equal(ask('Health & Nutrition', 3500), 'sponsor health check-up camps (₹3,000 a month)');
  assert.equal(ask('Skill Development', 100), 'support a skill development center');
  assert.equal(ask('Women Empowerment', 9000), undefined, 'the page has nothing for it, so nothing is made up');
});

test('a day is named only for its own cause, and the end of the financial year only for companies', () => {
  const year = occasions(0, 366);
  assert.equal(dayFor('Child Education', 0, 366).name, year.find((o) => o.cause === 'Child Education').name);
  assert.equal(dayFor('Health & Nutrition', 0, 366), null);
  assert.equal(dayFor('Health & Nutrition', 0, 366, true).name, 'the end of the financial year');
});

test('the usual amount is the middle one, so one large donation does not raise it', () => {
  const id = Number(run("INSERT INTO donor(name) VALUES ('Asha')").lastInsertRowid);
  assert.equal(usually(id), 0);
  for (const rupees of [500, 400, 50000]) run("INSERT INTO donation(donor_id, amount_paise, method, channel, status, received_at) VALUES (?,?,'upi','bank','received',datetime('now'))", id, rupees * 100);
  assert.equal(usually(id), 50000);
});
