// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Long texts (large attachments) in the guardrail checks.
 *
 * Pinned here: a custom pattern's time budget grows with the text, so a plain
 * pattern on a large attachment does not run out of time and refuse the
 * message; a long request is checked in the check thread with the same result
 * as on the event loop, and the event loop keeps running meanwhile; a failing
 * thread falls back to the event loop, so no guardrail is skipped.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { compileGuardrail } from '../../services/guardrails/guardrailConfig.js';
import { guardrailSchema } from '../../validators/guardrailsConfigSchema.js';
import {
  CUSTOM_REGEX_MAX_TIMEOUT_MS,
  CUSTOM_REGEX_TIMEOUT_MS,
  regexBudgetMs,
  runCustomRegex
} from '../../services/guardrails/detectors/customRegex.js';
import { runChain } from '../../services/guardrails/runChain.js';
import {
  MAX_THREAD_JOBS,
  OFF_THREAD_MIN_CHARS,
  resetCheckPool,
  runChainOffThread
} from '../../services/guardrails/checkPool.js';
import { createContentGuardrails } from '../../services/guardrails/contentGuardrails.js';

const SECRET = 'q8Zr2LmXv0Tn5Kp9Wd3Yh7Bs'; // gitleaks:allow (test value)
const LINE = 'Das Projekt wurde im März besprochen, Kontakt über die Zentrale und das Formular. ';

function longText(chars, inject = '') {
  const body = LINE.repeat(Math.ceil(chars / LINE.length)).slice(0, chars);
  return `${body.slice(0, chars / 2)} ${inject} ${body.slice(chars / 2)}`;
}

function guardrail(overrides = {}) {
  return compileGuardrail(
    guardrailSchema.parse({
      id: 'test',
      name: { en: 'Test' },
      stages: ['input'],
      detectors: [{ type: 'builtin', patterns: ['email', 'iban'] }, { type: 'secrets' }],
      action: 'block',
      message: { en: 'Found something.' },
      appliesTo: { platform: true },
      ...overrides
    })
  );
}

after(() => resetCheckPool());

describe('regexBudgetMs', () => {
  it('starts at the short-text budget, grows with the text and stops at the cap', () => {
    assert.equal(regexBudgetMs(0), CUSTOM_REGEX_TIMEOUT_MS);
    assert.equal(regexBudgetMs(2_000), CUSTOM_REGEX_TIMEOUT_MS);
    assert.equal(regexBudgetMs(1_000_000), CUSTOM_REGEX_TIMEOUT_MS + 50);
    assert.equal(regexBudgetMs(5_000_000), CUSTOM_REGEX_TIMEOUT_MS + 250);
    assert.equal(regexBudgetMs(1e9), CUSTOM_REGEX_MAX_TIMEOUT_MS);
  });

  it('a plain pattern on a 5 MB attachment does not run out of time', () => {
    const text = longText(5_000_000, 'max@intrafind.de');
    const ranges = runCustomRegex({ pattern: '[\\w.+-]+@intrafind\\.de' }, text);
    assert.equal(ranges.length, 1);
  });
});

describe('the check thread', () => {
  it('gives the result of the event loop', async () => {
    const parts = [
      { part: 'userMessage', text: 'Please summarise' },
      { part: 'attachments', text: longText(600_000, `IBAN DE89370400440532013000 ${SECRET}`) }
    ];
    const guardrails = [guardrail()];
    const inline = runChain(guardrails, parts, { unattended: true, secrets: () => [SECRET] });
    const threaded = await runChainOffThread({
      guardrails,
      parts,
      unattended: true,
      secrets: [SECRET]
    });
    assert.equal(threaded.verdict, 'block');
    assert.deepEqual(
      threaded.results.map(({ ms: _ms, ...rest }) => rest),
      inline.results.map(({ ms: _ms, ...rest }) => rest)
    );
  });
});

describe('checkInput with a long request', () => {
  const make = deps =>
    createContentGuardrails({
      resolve: () => [guardrail()],
      secrets: () => [SECRET],
      record: async () => 0,
      configIdentity: () => 'fixed',
      ...deps
    });
  const call = text => ({
    messages: [{ role: 'user', content: text }],
    model: { id: 'm' },
    language: 'en'
  });

  it('checks a short request on the event loop and a long one in the thread', async () => {
    const guardrails = make();
    assert.deepEqual(guardrails.checkInput(call('Hello')), { verdict: 'pass' });
    const pending = guardrails.checkInput(call(longText(OFF_THREAD_MIN_CHARS + 10)));
    assert.equal(typeof pending.then, 'function');
    assert.deepEqual(await pending, { verdict: 'pass' });
  });

  it('keeps the event loop free while a 5 MB request is checked', async () => {
    const guardrails = make();
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    try {
      await guardrails.checkInput(call(longText(5_000_000)));
    } finally {
      clearInterval(timer);
    }
    assert.ok(ticks >= 3, `the event loop ran ${ticks} times during the check`);
  });

  it('refuses a long request that a blocking guardrail finds something in', async () => {
    await assert.rejects(
      make().checkInput(call(longText(OFF_THREAD_MIN_CHARS + 10, SECRET))),
      error => error.code === 'GUARDRAIL_BLOCKED'
    );
  });

  it('checks on the event loop when the thread fails', async () => {
    const guardrails = make({
      offThread: () => Promise.reject(Object.assign(new Error('gone'), { code: 'THREAD_EXIT' }))
    });
    await assert.rejects(
      guardrails.checkInput(call(longText(OFF_THREAD_MIN_CHARS + 10, SECRET))),
      error => error.code === 'GUARDRAIL_BLOCKED'
    );
  });
});

describe('a stuck or busy check thread', () => {
  // A thread that takes jobs and never answers.
  const STUCK = new URL('data:text/javascript,setInterval(() => {}, 1000)');
  const job = () => ({ guardrails: [], parts: [], unattended: true, secrets: [] });

  after(() => resetCheckPool());

  it('a job without an answer by its deadline fails, and the thread is replaced', async () => {
    await resetCheckPool({ workerUrl: STUCK, timeoutMs: 100 });
    await assert.rejects(runChainOffThread(job()), error => error.code === 'THREAD_TIMEOUT');
  });

  it('jobs waiting behind answered ones do not time out', async () => {
    // Answers one job every 60 ms; five jobs take 300 ms, twice the deadline.
    const SLOW = new URL(
      'data:text/javascript,' +
        encodeURIComponent(
          "import { parentPort } from 'node:worker_threads';" +
            'const queue = []; let busy = false;' +
            'const next = () => { const job = queue.shift(); if (!job) { busy = false; return; }' +
            ' busy = true; setTimeout(() => { parentPort.postMessage({ id: job.id, ok: true,' +
            " result: { verdict: 'pass', results: [] } }); next(); }, 60); };" +
            'parentPort.on("message", job => { queue.push(job); if (!busy) next(); });'
        )
    );
    await resetCheckPool({ workerUrl: SLOW, timeoutMs: 150 });
    const results = await Promise.all(Array.from({ length: 5 }, () => runChainOffThread(job())));
    for (const result of results) assert.equal(result.verdict, 'pass');
  });

  it('a caller that gives up stops waiting at once', async () => {
    await resetCheckPool({ workerUrl: STUCK, timeoutMs: 60_000 });
    const controller = new AbortController();
    const pending = runChainOffThread(job(), { signal: controller.signal });
    const reason = Object.assign(new Error('stop'), { name: 'AbortError' });
    controller.abort(reason);
    await assert.rejects(pending, error => error === reason);
  });

  it(`the ${MAX_THREAD_JOBS + 1}th waiting job is refused, to be checked on the event loop`, async () => {
    await resetCheckPool({ workerUrl: STUCK, timeoutMs: 60_000 });
    const waiting = Array.from({ length: MAX_THREAD_JOBS }, () =>
      runChainOffThread(job()).catch(error => error)
    );
    await assert.rejects(runChainOffThread(job()), error => error.code === 'THREAD_QUEUE_FULL');
    await resetCheckPool();
    for (const error of await Promise.all(waiting)) assert.equal(error.code, 'THREAD_STOPPED');
  });

  it('a stopped thread fails only its own jobs, not those of the thread after it', async () => {
    await resetCheckPool({ workerUrl: STUCK, timeoutMs: 60_000 });
    const old = runChainOffThread(job()).catch(error => error);
    await resetCheckPool();
    const fresh = await runChainOffThread(job());
    assert.equal(fresh.verdict, 'pass');
    assert.equal((await old).code, 'THREAD_STOPPED');
  });
});

describe('checkInput while the thread works', () => {
  const longCall = extra => ({
    messages: [{ role: 'user', content: longText(OFF_THREAD_MIN_CHARS + 10) }],
    model: { id: 'm' },
    language: 'en',
    runId: 'run-1',
    ...extra
  });

  it('two identical checks of one run at once are run and recorded once', async () => {
    let calls = 0;
    let recorded = 0;
    let release;
    const guardrails = createContentGuardrails({
      resolve: () => [guardrail({ action: 'observe' })],
      secrets: () => [],
      record: async () => {
        recorded++;
        return 0;
      },
      configIdentity: () => 'fixed',
      offThread: () => {
        calls++;
        return new Promise(resolve => {
          release = () => resolve({ verdict: 'pass', results: [] });
        });
      }
    });
    const first = guardrails.checkInput(longCall());
    const second = guardrails.checkInput(longCall());
    release();
    assert.deepEqual(await first, { verdict: 'pass' });
    assert.deepEqual(await second, { verdict: 'pass' });
    assert.equal(calls, 1);
    assert.equal(recorded, 1); // written once, not once per caller
  });

  it('a caller that gives up gets its abort, and nothing is checked on the event loop', async () => {
    const controller = new AbortController();
    const reason = Object.assign(new Error('stop'), { name: 'AbortError' });
    const guardrails = createContentGuardrails({
      resolve: () => [guardrail()],
      secrets: () => [SECRET],
      record: async () => assert.fail('nothing is recorded'),
      configIdentity: () => 'fixed',
      offThread: (_payload, { signal }) =>
        new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(reason)))
    });
    const pending = guardrails.checkInput(longCall({ signal: controller.signal }));
    controller.abort(reason);
    await assert.rejects(pending, error => error === reason);
  });
});
