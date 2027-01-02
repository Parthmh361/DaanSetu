// The texts Meta must approve: what its rules refuse, and what the app sends, must fit together.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

Object.assign(process.env, { DB_PATH: ':memory:', UPI_VPA: 'ngo@bank' });
const texts = JSON.parse(readFileSync('data/templates.json', 'utf8'));
const { run } = await import('../src/db.js');
const { transport, incoming } = await import('../src/whatsapp.js');
const { tellStaff } = await import('../src/outbox.js');
const { watched, broken } = await import('../src/alerts.js');
await import('../src/chat.js');

test('every template the app names has a text that Meta accepts', () => {
  const used = new Set(readdirSync('src').flatMap((f) => [...readFileSync(`src/${f}`, 'utf8').matchAll(/template: \{ name: '(\w+)'/g)].map((m) => m[1])));
  assert.deepEqual([...used].sort(), Object.keys(texts).sort());
  for (const [name, t] of Object.entries(texts)) {
    const found = [...t.text.matchAll(/\{\{(\d)\}\}/g)].map((m) => Number(m[1]));
    assert.deepEqual(found, t.sample.map((_, i) => i + 1), `${name}: one example for each value, in order`);
    assert.doesNotMatch(t.text, /^\{\{|\}\}\W*$|\}\}\s*\{\{/, `${name}: may not start or end with a value or have two side by side`);
    assert.ok(t.text.split(/\s+/).length > found.length * 3, `${name}: too few fixed words`);
  }
});

test('staff get free words only within a day after they wrote', async () => {
  const sent = [];
  transport.send = async (to, m) => { sent.push({ ...to, ...m }); return { id: `x${sent.length}` }; };
  run("INSERT INTO staff(login, name, role, phone, pass_hash) VALUES ('ravi', 'Ravi', 'accounts', '919830000099', 'x')");
  await tellStaff('919830000099', { text: 'a' });
  assert.equal(sent.at(-1).open, false);
  await incoming.message({ id: 'in-1', phone: '919830000099', waUserId: null, jid: null, name: 'Ravi', text: 'hello', choice: null, voice: false, photo: null, file: null });
  await tellStaff('919830000099', { text: 'b' });
  assert.equal(sent.at(-1).open, true);
  run("UPDATE chat SET state = json_set(state, '$.wrote', ?) WHERE key = '919830000099'", Date.now() - 24 * 3600e3);
  await tellStaff('919830000099', { text: 'c' });
  assert.equal(sent.at(-1).open, false);
});

test('a job that keeps failing is reported once, and forgotten when it works', async () => {
  const told = [], tell = async (t) => { told.push(t); }, bad = async () => { throw new Error('no answer'); };
  await watched('Website', bad, tell, 0);
  assert.equal(told.length, 0, 'one failure is normal');
  await watched('Website', bad, tell, 16 * 60e3);
  await watched('Website', bad, tell, 60 * 60e3);
  assert.equal(told.length, 1);
  assert.equal(broken.get('Website').told, true);
  await watched('Website', async () => {}, tell);
  assert.equal(broken.size, 0);
});
