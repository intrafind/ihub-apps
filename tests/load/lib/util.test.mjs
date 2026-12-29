// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { between, pick, random, sessionSeed, sleep, withSeed } from './util.mjs';

const choices = async () => {
  const out = [];
  for (let i = 0; i < 20; i++) {
    out.push(between([1, 1000]), pick(['a', 'b', 'c']));
    await sleep(random() * 2);
  }
  return out;
};

test('the same seed gives a user the same choices, also with others running beside it', async () => {
  const alone = await withSeed(7, choices);
  const [again, other] = await Promise.all([withSeed(7, choices), withSeed(8, choices)]);
  assert.deepEqual(again, alone);
  assert.notDeepEqual(other, alone);
});

test('each session of each user has a seed of its own', () => {
  const first = (user, no) => withSeed(sessionSeed(7, user, no), random);
  const drawn = new Set();
  for (let user = 0; user < 120; user++) for (let no = 0; no < 30; no++) drawn.add(first(user, no));
  assert.ok(drawn.size > 3590);
  assert.equal(first(3, 4), first(3, 4));
});

test('draws stay in [0, 1) and differ without a seed', async () => {
  const drawn = withSeed(1, () => Array.from({ length: 5000 }, random));
  assert.ok(drawn.every(x => x >= 0 && x < 1));
  const mean = drawn.reduce((a, b) => a + b) / drawn.length;
  assert.ok(Math.abs(mean - 0.5) < 0.03);
  assert.notDeepEqual(await choices(), await choices());
});
