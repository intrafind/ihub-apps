// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARDS } from './cards.mjs';
import { Engine } from './engine.mjs';
import {
  balance,
  capacity,
  cardParams,
  level,
  random,
  sessionSource,
  simulate
} from './replay.mjs';

const UNIT = 16;
const UNITS = 200;

/** Chats of two turns; the first 1,600 tokens are the same in all of them. */
function chats(count) {
  const sessions = Array.from({ length: count }, (_, chat) => ({
    project: null,
    calls: [0, 1].map(turn => ({
      turn: turn + 1,
      prompt: UNITS * UNIT * (turn + 1) - 100,
      output: 100,
      hashes: Float64Array.from({ length: UNITS * (turn + 1) }, (_unused, i) =>
        i < 100 ? i + 1 : (chat + 1) * 10_000 + i
      )
    }))
  }));
  return {
    traces: { chat: { name: 'chat', unit: UNIT, sessions } },
    isShared: hash => hash <= 100,
    isCommon: hash => hash <= 100,
    unit: UNIT
  };
}

const mix = {
  name: 'test',
  weights: { chat: 100 },
  thinkSec: [10, 20],
  pauseSec: [5, 10],
  traceOf: name => name
};
const times = { rampSec: 20, settleSec: 20, holdSec: 120 };
const options = { traces: chats(20), mix, params: {}, times };

test('a level can be repeated exactly, and another seed gives another one', () => {
  const run = seed => simulate({ ...options, users: 10, seed });
  assert.deepEqual(run(1), run(1));
  assert.notDeepEqual(run(1).turns, run(2).turns);
});

test('second turns and new chats reuse what the cache holds', () => {
  const { turns } = simulate({ ...options, users: 5 });
  assert.ok(turns.length > 10);
  // The first turn shares one full block; the second resumes where the answer before
  // crossed its last block boundary.
  assert.deepEqual([...new Set(turns.filter(t => t.turn === 1).map(t => t.hit))], [1056]);
  assert.deepEqual([...new Set(turns.filter(t => t.turn === 2).map(t => t.hit))], [3168]);
});

test('more users wait longer, and the capacity lies in between', () => {
  const slow = { prefillMsPerToken: 1 };
  const at = users => level({ ...options, params: slow, users }, 3).p95;
  const most = capacity({ ...options, params: slow }, { limitSec: 6, seeds: 3 });
  assert.ok(most > 0 && most < 100, `${most} users`);
  assert.ok(at(most) <= 6);
  assert.ok(at(most * 3) > 6);
});

test('every named card runs', () => {
  for (const name of Object.keys(CARDS)) {
    const engine = new Engine(cardParams(name).params);
    let ended = 0;
    for (let i = 0; i < 5; i++) {
      engine.submit({ prompt: 9000, output: 50, key: n => `${i}/${n}`, onEnd: () => ended++ }, 0);
    }
    for (let now = 0; !engine.idle && now < 1e6;) now += engine.step(now)?.ms ?? 1;
    assert.equal(ended, 5, name);
    assert.equal(engine.pool.used, 0, name);
  }
});

test('--set changes one parameter', () => {
  assert.equal(cardParams('today', 'poolBlocks=400').params.poolBlocks, 400);
  assert.equal(cardParams('today', 'prefixCaching=false').params.prefixCaching, false);
  assert.equal(cardParams('today', 'preserveThinking=true').preserveThinking, true);
  assert.throws(() => cardParams('none'));
});

test('a message that is too large for the card counts as one that came too late', () => {
  const small = { ...options, params: { poolBlocks: 8 }, users: 5 };
  const run = simulate(small);
  assert.ok(run.refused > 0);
  assert.equal(run.firstP95, Infinity);
  assert.equal(capacity(small, { seeds: 2 }), 0);
});

test('the capacity search ends at its maximum', () => {
  const free = { ...options, params: { prefillMsPerToken: 0.001 } };
  assert.equal(capacity(free, { seeds: 1, max: 12 }), 12);
  assert.equal(capacity(free, { seeds: 1, max: 3 }), 3);
});

test('users share the start of the prompt, not the text of their own projects', () => {
  const hashes = Float64Array.from([1, 2]);
  const call = { turn: 1, prompt: 30, output: 2, hashes };
  const traces = {
    traces: { chat: { sessions: [{ project: 'LT-chat own', calls: [call] }] } },
    isShared: () => true,
    isCommon: hash => hash === 1,
    unit: UNIT
  };
  const draw = sessionSource(traces, mix, random(1));
  const [a, b] = [draw(1), draw(2)].map(session => session.calls[0].key);
  assert.equal(a(16), b(16));
  assert.notEqual(a(32), b(32));
});

test('recordings with different luck get the same share of long files', () => {
  const recording = sizes => ({
    traces: { chatFile: { sessions: sizes.map(prompt => ({ calls: [{ prompt }] })) } }
  });
  const both = [recording([5000, 5000, 5000, 150_000]), recording([5000, 150_000])];
  balance(both, ['chatFile']);
  for (const { traces } of both) {
    const { sessions } = traces.chatFile;
    const total = sessions.reduce((sum, s) => sum + s.weight, 0);
    assert.ok(Math.abs(sessions.at(-1).weight / total - 2 / 6) < 1e-9);
  }
});

test('recordings cannot be balanced when one has no chat of a size another has', () => {
  const recording = sizes => ({
    traces: { chatFile: { sessions: sizes.map(prompt => ({ calls: [{ prompt }] })) } }
  });
  const both = [recording([1000, 120_000]), recording([1000, 2000])];
  assert.throws(() => balance(both, ['chatFile']), /recording 2 of 2 .* 100000 or more tokens/);
  const { sessions } = both[0].traces.chatFile;
  assert.ok(sessions.every(session => session.weight === undefined));
});
