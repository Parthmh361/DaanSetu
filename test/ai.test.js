// How many requests a day go to the AI service: 100 with the free key, as many as we set with a paid one.
import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DB_PATH: ':memory:', AI_KEY: 'test', AI_PER_DAY: '1000' });
const { ai, writeAppeal } = await import('../src/ai.js');

test('a paid key may ask more than the free one, and still not without end', async () => {
  let asked = 0;
  ai.post = async () => { asked++; return { choices: [{ finish_reason: 'stop', message: { content: '{"message":"Thank you"}' } }] }; };
  for (let i = 0; i < 100; i++) await writeAppeal({ situation: 'gave once', story: 'A class' });
  assert.ok(asked > 60 && asked < 80, `${asked} in one minute`); // the free key stops at 8
});
