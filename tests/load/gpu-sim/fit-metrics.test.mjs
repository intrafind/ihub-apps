// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Engine } from './engine.mjs';
import { firstWords, fitCard, fittedValues, measured, simulated } from './fit-metrics.mjs';
import { cardParams, setOption, simulate } from './replay.mjs';
import { metricsText } from './serve.mjs';

const UNIT = 16;
/** Chats of two turns with 9,600 and 19,200 prompt tokens, nothing shared. */
const traces = {
  traces: {
    chat: {
      sessions: Array.from({ length: 12 }, (_, chat) => ({
        project: null,
        calls: [1, 2].map(turn => ({
          turn,
          prompt: turn * 9600,
          output: 120,
          hashes: Float64Array.from({ length: turn * 600 + 8 }, (_unused, i) => chat * 10_000 + i)
        }))
      }))
    }
  },
  isShared: () => false,
  isCommon: () => false,
  unit: UNIT
};
const mix = { weights: { chat: 1 }, thinkSec: [10, 20], pauseSec: [5, 10], traceOf: name => name };
const workload = { traces, mix, users: [6], times: { rampSec: 10, settleSec: 10, holdSec: 100 } };

/** /metrics of a card after a run on it. */
function metricsOf(params, seed) {
  const { engine } = simulate({ ...workload, users: 6, params, seed });
  const card = Object.assign(new Engine(params), engine);
  return metricsText(card, 'm');
}

test('finds the reading speed of a card from its /metrics alone', () => {
  const { params } = cardParams('a');
  const real = { ...params, prefillMsPerToken: 0.045, stepBaseMs: 7, decodeMsPerRequest: 0.6 };
  const target = measured(metricsText(new Engine(real), 'm'), metricsOf(real, 77));
  assert.ok(target.read > 0 && target.stepCount > 0);
  const { params: found } = fitCard(target, { ...workload, params });
  assert.ok(Math.abs(found.prefillMsPerToken / 0.045 - 1) < 0.15, `${found.prefillMsPerToken}`);
  assert.ok(Math.abs(found.stepBaseMs / 7 - 1) < 0.15, `${found.stepBaseMs}`);
});

test('counts what happened between the two files, not before', () => {
  const { params } = cardParams('today');
  const [one, both] = [metricsOf(params, 1), metricsOf(params, 1)];
  assert.throws(() => measured(one, both), /no finished requests/);
  assert.throws(() => measured(one, metricsText(new Engine(params), 'm')), /restarted/);
  const from0 = measured(metricsText(new Engine(params), 'm'), one);
  const direct = simulated({ ...workload, params, seeds: 1 });
  assert.equal(from0.read, direct.read);
  assert.deepEqual(from0.shares, direct.shares);
});

test('reads the first words of each level from a load test result', () => {
  const shard = {
    meta: { config: { stages: [{ vus: 10 }, { vus: 20 }] } },
    metrics: { trends: { 'chat.ttft': { 0: [500], 1: [900] }, 'model.x.ttft': { 0: [500] } } }
  };
  assert.deepEqual(firstWords(shard), [[0.5], [0.9]]);
});

test('fits a card that names no step times of its own', () => {
  const { params } = cardParams('today');
  assert.equal(params.stepBaseMs, undefined);
  const target = measured(metricsText(new Engine(params), 'm'), metricsOf(params, 5));
  const start = { ...params, prefillMsPerToken: 0.06 };
  const { params: found, error } = fitCard(target, { ...workload, params: start });
  assert.ok(Math.abs(found.prefillMsPerToken / 0.1211 - 1) < 0.15, `${found.prefillMsPerToken}`);
  assert.ok(error < 0.1, `${error}`);
});

test('the printed --set gives a replay every value that was fitted', () => {
  const { params: card } = cardParams('a');
  const target = {
    ...measured(metricsText(new Engine(card), 'm'), metricsOf(card, 3)),
    acceptance: [0.91, 0.523]
  };
  const { params: found } = fitCard(target, { ...workload, params: card });
  assert.deepEqual(found.draftAcceptance, [0.91, 0.523]);
  const { params: replayed } = cardParams('a', setOption(fittedValues(found)));
  assert.deepEqual(replayed.draftAcceptance, found.draftAcceptance);
  for (const [name, value] of Object.entries(found)) {
    if (typeof value !== 'number' || replayed[name] === undefined) continue;
    assert.ok(Math.abs(replayed[name] - value) <= Math.abs(value) * 0.01, name);
  }
});
