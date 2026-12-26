import test from 'node:test';
import assert from 'node:assert/strict';
import { scenario, groupSize, compare, verdict } from '../public/ui/scenario.js';

test('the scenario page gives the figures of the plan, and never counts a change downwards as a gain', () => {
  const plan = { donors: 1000, yearly: 2000, repeat: 30, target: 35, monthly: 5, perMonth: 500, back: 2 };
  assert.deepEqual(scenario(plan), { base: 600000, kept: 50, plan: 17, returned: 14, stay: 100000, regular: 68000, won: 28000 });
  const worse = scenario({ ...plan, target: 20, perMonth: 100 });
  assert.deepEqual([worse.stay, worse.regular], [0, 0]);
});

test('donors needed for a fair test match the plan (95% confidence, 80% power)', () => {
  assert.deepEqual([[30, 35], [30, 40], [30, 45]].map(([a, b]) => Math.round(groupSize(a, b) / 10) * 10), [1380, 360, 160]);
  assert.equal(groupSize(30, 30), null);
});

test('the range of a difference matches the published example (Newcombe 1998: 56 of 70 against 48 of 80)', () => {
  const { by, low, high } = compare({ again: 56, n: 70 }, { again: 48, n: 80 });
  assert.deepEqual([by, low, high].map((x) => x.toFixed(4)), ['0.2000', '0.0524', '0.3339']);
});

test('group sizes for the effects in the trials: 18.9 of 100 give again today', () => {
  assert.deepEqual([groupSize(18.9, 18.9 * 1.31), groupSize(18.9, 18.9 * 1.31, 4), groupSize(18.9, 18.9 * 1.1)], [780, 498, 6990]);
});

test('the trial says "works" only with enough donors, and "hurts" as soon as it is very clear', () => {
  const say = (again, n, heldAgain, heldN) => verdict({ again, n }, { again: heldAgain, n: heldN }).verdict;
  assert.equal(say(0, 0, 0, 0), 'early');
  assert.equal(say(30, 100, 2, 25), 'early', 'a lucky start proves nothing');
  assert.equal(say(740, 5000, 141, 1250), 'works');
  assert.equal(say(565, 5000, 141, 1250), 'no difference');
  assert.equal(say(400, 5000, 170, 1250), 'hurts');
  assert.equal(say(4, 400, 20, 100), 'hurts', 'a clear loss does not wait for the full number');
});
