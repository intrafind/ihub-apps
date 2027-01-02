#!/usr/bin/env node
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Fits the time a step takes to the direct probe of the card (#3631, "vLLM
 * parallel probe"): N requests at a time in a closed loop, every prompt
 * different, no iHub. Nothing else is fitted, and no user table is looked at.
 *
 *   node tests/load/gpu-sim/calibrate.mjs         # the shipped parameters against the probe
 *   node tests/load/gpu-sim/calibrate.mjs --fit   # search them again
 *
 * The `thinking` rows are answers of 3,000 tokens: they fix what an answer token costs.
 */

import { pathToFileURL } from 'node:url';
import { DEFAULT_PARAMS, Engine } from './engine.mjs';

/** type, parallel requests, measured output tokens/s, first token p50 (s), KV max (%) */
export const PROBE = [
  ['chat', 1, 151, 0.2, 3],
  ['chat', 2, 224, 0.3, 8],
  ['chat', 4, 334, 0.3, 12],
  ['chat', 8, 475, 0.3, 23],
  ['chat', 12, 594, 0.3, 34],
  ['chat', 16, 654, 0.3, 48],
  ['chat', 24, 801, 0.4, 65],
  ['chat', 32, 879, 0.6, 89],
  ['chat', 48, 863, 2.0, 100],
  ['project', 1, 62, 1.4, 17],
  ['project', 2, 78, 2.2, 30],
  ['project', 4, 94, 3.5, 49],
  ['file', 1, 35, 4.0, 28],
  ['file', 2, 43, 4.3, 53],
  ['file', 4, 47, 5.1, 88],
  ['thinking', 1, 183, 0.2, 5],
  ['thinking', 4, 423, 0.3, 17],
  ['thinking', 8, 670, 0.3, 33],
  ['thinking', 16, 888, 0.3, 63],
  ['thinking', 24, 1130, 0.5, 94]
];

/** Prompt sizes are the probe's nominal ones; answers = output tokens ÷ requests of its rows. */
const SHAPES = {
  chat: { prompt: 1000, output: 165 },
  project: { prompt: 14_000, output: 160 },
  file: { prompt: 28_000, output: 156 },
  thinking: { prompt: 1000, output: 3000 }
};

const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;

/** The probe's closed loop on the engine: the first 60 s from an empty card, as measured. */
export function probe(type, parallel, params) {
  const engine = new Engine(params);
  const { prompt, output } = SHAPES[type];
  const [from, to] = type === 'thinking' ? [0, 120_000] : [0, 60_000];
  let serial = 0;
  let now = 0;
  let tokens = 0;
  let kvMax = 0;
  const first = [];
  /** When the next requests arrive: after the answer has reached its sender. */
  const coming = [];
  const next = at => {
    const id = serial++;
    // Answers differ a little in length, so that the loop does not run in lockstep.
    const length = Math.round(output * (0.8 + 0.4 * ((id * 0.618) % 1)));
    engine.submit(
      {
        prompt,
        output: length,
        key: count => `${id}/${count}`,
        onToken: when => {
          if (when > from && when <= to) tokens += 1;
        },
        onEnd: (when, request) => {
          if (when > from && when <= to) first.push(request.firstTokenAt - request.arrivedAt);
          coming.push(when);
        }
      },
      at
    );
  };
  for (let i = 0; i < parallel; i++) next(i);
  while (now < to) {
    while (coming.length && coming[0] <= now) next(coming.shift());
    const step = engine.step(now);
    now += step ? step.ms : 1;
    kvMax = Math.max(kvMax, engine.gauges().kvUsage);
  }
  return {
    tokensPerSec: tokens / ((to - from) / 1000),
    firstSec: median(first) / 1000,
    kvMax: kvMax * 100
  };
}

/**
 * Root mean square of the relative errors: output tokens/s of every row,
 * and the first token where the probe's 0.1 s rounding still says something.
 */
export function fitError(params) {
  let sum = 0;
  let count = 0;
  for (const [type, parallel, tokensPerSec, firstSec] of PROBE) {
    const simulated = probe(type, parallel, params);
    sum += Math.log(simulated.tokensPerSec / tokensPerSec) ** 2;
    count += 1;
    if (firstSec >= 1) {
      sum += Math.log(simulated.firstSec / firstSec) ** 2;
      count += 1;
    }
  }
  return Math.sqrt(sum / count);
}

/** Coordinate search over the three times, everything else held. */
export function fit(start = DEFAULT_PARAMS) {
  const names = ['stepBaseMs', 'decodeMsPerRequest', 'prefillMsPerToken'];
  let best = { ...start };
  let error = fitError(best);
  for (let step = 0.2; step > 0.02; step /= 2) {
    for (let moved = true; moved;) {
      moved = false;
      for (const name of names) {
        for (const factor of [1 + step, 1 / (1 + step)]) {
          const candidate = { ...best, [name]: best[name] * factor };
          const candidateError = fitError(candidate);
          if (candidateError < error - 1e-4) {
            [best, error, moved] = [candidate, candidateError, true];
          }
        }
      }
    }
  }
  return { params: best, error };
}

export function table(params) {
  const lines = [
    '| Probe | N | Output tok/s measured | simulated | Difference | First token p50 measured (s) | simulated | KV max measured | simulated |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
  ];
  for (const [type, parallel, rate, first, kv] of PROBE) {
    const s = probe(type, parallel, params);
    const diff = Math.round((s.tokensPerSec / rate - 1) * 100);
    lines.push(
      `| ${type} | ${parallel} | ${rate} | ${Math.round(s.tokensPerSec)} | ${diff > 0 ? '+' : ''}${diff} % | ${first.toFixed(1)} | ${s.firstSec.toFixed(1)} | ${kv} % | ${Math.round(s.kvMax)} % |`
    );
  }
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  let params = { ...DEFAULT_PARAMS };
  if (process.argv.includes('--fit')) {
    let least = Infinity;
    const variants = [128, 192, 256, 384, 512, 2048, 8192].map(maxBatchTokens => ({
      maxBatchTokens
    }));
    variants.push({ maxBatchTokens: 192, prefillStepMs: 3 });
    for (const variant of variants) {
      const result = fit({ ...DEFAULT_PARAMS, ...variant });
      const { stepBaseMs, decodeMsPerRequest, prefillMsPerToken } = result.params;
      console.log(
        `${JSON.stringify(variant)}: error ${(result.error * 100).toFixed(1)} % · ` +
          `stepBaseMs ${stepBaseMs.toFixed(2)} · decodeMsPerRequest ${decodeMsPerRequest.toFixed(3)} · ` +
          `prefillMsPerToken ${prefillMsPerToken.toFixed(4)}`
      );
      if (result.error < least) [least, params] = [result.error, result.params];
    }
  }
  console.log(`rms error: ${(fitError(params) * 100).toFixed(1)} %\n`);
  console.log(table(params));
}
