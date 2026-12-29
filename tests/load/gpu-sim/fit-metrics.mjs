#!/usr/bin/env node
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Fits the card model to a real run: how long a prompt token and a step take,
 * for example with 16,384 tokens per step, which the probe never measured.
 *
 *   node tests/load/gpu-sim/fit-metrics.mjs --before before.txt --after after.txt \
 *     --traces DIR --mix capacity-gpu --users 20,40,60 --card a [--results shard-0.json]
 *
 *   --before, --after  the card's /metrics around the run
 *   --users            the levels of the run between the two files, in order
 *   --traces, --mix    a recording of the iHub version that ran, and its workload
 *   --card, --set      the settings the card ran with (blocks from its /metrics)
 *   --times            seconds of a level: ramp:settle:hold (default 60:120:300)
 *   --results          the load test's result file: its first words CHECK the fit
 *
 * Fitted are only times vLLM measures inside: the time between the steps of an
 * answer, and the time a request spends reading, per token it had to read. The
 * waiting time and the first word people see are never used for fitting. The
 * check says whether the fitted card also explains them.
 *
 * `iteration_tokens_total` is not used: vLLM books a whole prompt in the step
 * that ends it. Other people's requests between the two files blur the result.
 */

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parsePromText } from '../lib/observers.mjs';
import { DEFAULT_PARAMS, STEP_BUCKETS } from './engine.mjs';
import { cardParams, loadMix, loadTraces, percentile, setOption, simulate } from './replay.mjs';

const total = (samples, name) =>
  samples.filter(s => s.name === name).reduce((sum, s) => sum + s.value, 0);

/** Difference of two /metrics texts, as `Engine.times` and the tokens read and written. */
export function measured(beforeText, afterText) {
  const [before, after] = [beforeText, afterText].map(parsePromText);
  const delta = name => {
    const value = total(after, name) - total(before, name);
    if (value < 0) throw new Error(`${name} went down: the server was restarted in between`);
    return value;
  };
  const steps = 'vllm:inter_token_latency_seconds';
  const upTo = le => {
    const of = samples =>
      samples
        .filter(s => s.name === `${steps}_bucket` && Number(s.labels.le) === le)
        .reduce((sum, s) => sum + s.value, 0);
    return of(after) - of(before);
  };
  const cumulative = STEP_BUCKETS.map(upTo);
  const stepCount = delta(`${steps}_count`);
  // Older versions only count hits of the card's own cache.
  const cached = ['vllm:prompt_tokens_cached_total', 'vllm:prefix_cache_hits_total'].find(name =>
    after.some(s => s.name === name)
  );
  const read = delta('vllm:prompt_tokens_total') - (cached ? delta(cached) : 0);
  const drafts = delta('vllm:spec_decode_num_drafts_total');
  const accepted = {};
  for (const samples of [before, after]) {
    for (const s of samples) {
      if (s.name !== 'vllm:spec_decode_num_accepted_tokens_per_pos_total') continue;
      const sign = samples === after ? 1 : -1;
      accepted[s.labels.position] = (accepted[s.labels.position] ?? 0) + sign * s.value;
    }
  }
  const result = {
    read,
    written: delta('vllm:generation_tokens_total'),
    prefillSum: delta('vllm:request_prefill_time_seconds_sum'),
    prefillCount: delta('vllm:request_prefill_time_seconds_count'),
    stepSum: delta(`${steps}_sum`),
    stepCount,
    shares: cumulative.map(count => count / stepCount),
    acceptance:
      drafts > 0
        ? Object.keys(accepted)
            .sort((a, b) => a - b)
            .map(position => accepted[position] / drafts)
        : null
  };
  if (!(read > 0 && stepCount > 0 && result.prefillCount > 0)) {
    throw new Error('the two files hold no finished requests in between');
  }
  return result;
}

/** The same numbers for simulated levels, one after the other. */
export function simulated({ traces, mix, params, users, times, seeds = 3 }) {
  const sum = { read: 0, written: 0, prefillSum: 0, prefillCount: 0, stepSum: 0, stepCount: 0 };
  const steps = new Array(STEP_BUCKETS.length + 1).fill(0);
  for (const count of users) {
    for (let seed = 1; seed <= seeds; seed++) {
      const { engine } = simulate({ traces, mix, params, users: count, seed, times });
      sum.read += engine.totals.promptTokens - engine.totals.hitTokens;
      sum.written += engine.totals.generatedTokens;
      for (const name of ['prefillSum', 'prefillCount', 'stepSum', 'stepCount']) {
        sum[name] += engine.times[name];
      }
      engine.times.steps.forEach((value, i) => (steps[i] += value));
    }
  }
  let below = 0;
  const shares = STEP_BUCKETS.map((_, i) => (below += steps[i]) / sum.stepCount);
  return { ...sum, shares };
}

/** Distance of two such results: relative for the means, plain for the shares of steps. */
export function distance(a, b) {
  const relative = of => Math.log(of(a) / of(b)) ** 2;
  const reading = relative(r => r.prefillSum / r.read);
  const step = relative(r => r.stepSum / r.stepCount);
  const shape = a.shares.reduce((sum, share, i) => sum + (share - b.shares[i]) ** 2, 0);
  return Math.sqrt((reading + step + shape) / 3);
}

/**
 * Searches one factor on the reading times (both of them) and one factor on the step times
 * (`stepBaseMs`, `decodeMsPerRequest`), everything else held.
 */
export function fitCard(target, { params: card, ...workload }) {
  // A named card only holds what differs from the standard one.
  const params = { ...DEFAULT_PARAMS, ...card };
  const at = ({ reading, writing }) => ({
    ...params,
    ...(target.acceptance && params.draftTokens ? { draftAcceptance: target.acceptance } : {}),
    prefillMsPerToken: params.prefillMsPerToken * reading,
    prefillMsPerTokenAt1k: params.prefillMsPerTokenAt1k * reading,
    stepBaseMs: params.stepBaseMs * writing,
    decodeMsPerRequest: params.decodeMsPerRequest * writing
  });
  const errorOf = factors => distance(simulated({ ...workload, params: at(factors) }), target);
  let best = null;
  let error = Infinity;
  const attempt = next => {
    const nextError = errorOf(next);
    if (nextError >= error - 1e-4) return false;
    [best, error] = [next, nextError];
    return true;
  };
  const descend = () => {
    for (let step = 0.3; step > 0.03; step /= 2) {
      for (let moved = true; moved;) {
        moved = false;
        for (const name of ['reading', 'writing']) {
          for (const factor of [1 + step, 1 / (1 + step)]) {
            if (attempt({ ...best, [name]: best[name] * factor })) moved = true;
          }
        }
      }
    }
  };
  const factors = [0.4, 0.55, 0.7, 0.85, 1, 1.2, 1.45, 1.8, 2.3];
  for (const reading of factors) attempt({ reading, writing: 1 });
  descend();
  // The shares of steps jump at a bucket's edge, where the descent gets stuck: look
  // beyond it with the reading time found so far, as often as that helps.
  for (let round = 0; round < 3; round++) {
    const { reading, writing } = best;
    const jumps = factors.map(factor => attempt({ reading, writing: writing * factor }));
    if (!jumps.includes(true)) break;
    descend();
  }
  return { params: at(best), error };
}

/** What `fitCard` may have changed, rounded: all a replay needs besides the card's name. */
export function fittedValues(params) {
  const round = (value, digits) => Number(value.toFixed(digits));
  return {
    prefillMsPerToken: round(params.prefillMsPerToken, 4),
    prefillMsPerTokenAt1k: round(params.prefillMsPerTokenAt1k, 5),
    stepBaseMs: round(params.stepBaseMs, 2),
    decodeMsPerRequest: round(params.decodeMsPerRequest, 3),
    ...(params.draftTokens
      ? { draftAcceptance: params.draftAcceptance.map(share => round(share, 3)) }
      : {})
  };
}

/** First words (s) per level of a load test result file. */
export function firstWords(shard) {
  const labels = Object.keys(shard.metrics.trends).filter(
    name => name.endsWith('.ttft') && !name.startsWith('model.')
  );
  return shard.meta.config.stages.map((_, stage) =>
    labels.flatMap(name => shard.metrics.trends[name][stage] ?? []).map(ms => ms / 1000)
  );
}

function main() {
  const option = (name, fallback) => {
    const index = process.argv.indexOf(`--${name}`);
    return index >= 0 ? process.argv[index + 1] : fallback;
  };
  const read = name => fs.readFileSync(option(name), 'utf8');
  const { params, preserveThinking } = cardParams(option('card', 'today'), option('set', ''));
  const [rampSec, settleSec, holdSec] = option('times', '60:120:300').split(':').map(Number);
  const users = option('users').split(',').map(Number);
  const workload = {
    traces: loadTraces(option('traces'), { preserveThinking }),
    mix: loadMix(option('mix', 'capacity-gpu')),
    users,
    times: { rampSec, settleSec, holdSec }
  };
  const target = measured(read('before'), read('after'));
  const start = simulated({ ...workload, params });
  const fitted = fitCard(target, { ...workload, params });
  const end = simulated({ ...workload, params: fitted.params });

  const row = (name, of, digits) =>
    `| ${name} | ${[target, start, end].map(r => of(r).toFixed(digits)).join(' | ')} |`;
  console.log('| Card | measured | model before | model fitted |\n| --- | ---: | ---: | ---: |');
  console.log(
    row(
      'Reading, ms per fresh token (with the other requests)',
      r => (r.prefillSum / r.read) * 1000,
      3
    )
  );
  console.log(row('Mean step (ms)', r => (r.stepSum / r.stepCount) * 1000, 1));
  for (const le of [0.01, 0.025, 0.05, 0.1, 0.2, 0.5]) {
    const i = STEP_BUCKETS.indexOf(le);
    console.log(row(`Steps up to ${le * 1000} ms (%)`, r => r.shares[i] * 100, 1));
  }
  console.log(row('Fresh tokens per request (not fitted)', r => r.read / r.prefillCount, 0));
  console.log(row('Answer tokens per request (not fitted)', r => r.written / r.prefillCount, 0));
  console.log(
    `\nFitted (rest error ${(fitted.error * 100).toFixed(0)} %): reading ` +
      `${Math.round(1000 / fitted.params.prefillMsPerToken)} tokens/s at the start of a prompt\n` +
      `--set ${setOption(fittedValues(fitted.params))}`
  );
  if (fitted.error > 0.1) {
    console.log(
      'The fit is poor: start from another --card or --set, or the model does not match.'
    );
  }
  if (!option('results')) return;
  const real = firstWords(JSON.parse(read('results')));
  console.log(
    '\nCheck, not fitted: first word p50 / p95 (s)\n\n| Users | measured | SIMULATED, range of p95 |\n| ---: | ---: | ---: |'
  );
  users.forEach((count, i) => {
    const runs = Array.from({ length: 9 }, (_, seed) =>
      simulate({ ...workload, params: fitted.params, users: count, seed: 500 + seed })
    );
    const all = runs.flatMap(run => run.firstWordsSec);
    const single = runs.map(run => run.firstP95).sort((a, b) => a - b);
    const show = values => [50, 95].map(p => percentile(values, p).toFixed(1)).join(' / ');
    console.log(
      `| ${count} | ${show(real[i] ?? [])} | ${show(all)} (${single[0].toFixed(1)}–${single.at(-1).toFixed(1)}) |`
    );
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
