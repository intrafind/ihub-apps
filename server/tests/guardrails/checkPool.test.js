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
  hasCheckThread,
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

  it('records nothing for a check with record: false, and a later call still records', () => {
    const recorded = [];
    const guardrails = make({
      record: async ({ results }) => {
        recorded.push(results.length);
        return results.length;
      }
    });
    const blocked = { ...call(`key ${SECRET}`), runId: 'run-1' };
    assert.throws(
      () => guardrails.checkInput({ ...blocked, record: false }),
      error => error.code === 'GUARDRAIL_BLOCKED'
    );
    assert.deepEqual(recorded, [], 'a vetting check is not recorded');
    // Not remembered either: the call that is really sent is checked and recorded.
    assert.throws(
      () => guardrails.checkInput(blocked),
      error => error.code === 'GUARDRAIL_BLOCKED'
    );
    assert.equal(recorded.length, 1);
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

  it('a cancelled job keeps its place until the thread answers it', async () => {
    await resetCheckPool({ workerUrl: STUCK, timeoutMs: 60_000 });
    const reason = Object.assign(new Error('stop'), { name: 'AbortError' });
    for (let i = 0; i < MAX_THREAD_JOBS; i++) {
      const controller = new AbortController();
      const pending = runChainOffThread(job(), { signal: controller.signal });
      controller.abort(reason);
      await assert.rejects(pending, error => error === reason);
    }
    // The thread still holds all of them: one more is refused.
    await assert.rejects(runChainOffThread(job()), error => error.code === 'THREAD_QUEUE_FULL');
    await resetCheckPool();
  });

  it('a falsy abort reason still rejects', async () => {
    await resetCheckPool({ workerUrl: STUCK, timeoutMs: 60_000 });
    const controller = new AbortController();
    const pending = runChainOffThread(job(), { signal: controller.signal });
    controller.abort(false);
    await assert.rejects(pending, error => error === false);
    await resetCheckPool();
  });

  it('the watchdog keeps running for a cancelled job the thread still holds', async () => {
    await resetCheckPool({ workerUrl: STUCK, timeoutMs: 100 });
    const controller = new AbortController();
    const cancelled = runChainOffThread(job(), { signal: controller.signal }).catch(() => {});
    controller.abort(new Error('stop'));
    await cancelled;
    // Nothing else is sent: the cancelled job alone keeps the watchdog
    // running, and it stops the stuck thread.
    assert.equal(hasCheckThread(), true);
    const deadline = Date.now() + 2000;
    while (hasCheckThread() && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(hasCheckThread(), false);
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

  it('a second caller that gives up stops waiting for the shared check', async () => {
    let release;
    const guardrails = createContentGuardrails({
      resolve: () => [guardrail({ action: 'observe' })],
      secrets: () => [],
      record: async () => 0,
      configIdentity: () => 'fixed',
      offThread: () =>
        new Promise(resolve => {
          release = () => resolve({ verdict: 'pass', results: [] });
        })
    });
    const first = guardrails.checkInput(longCall());
    const controller = new AbortController();
    const second = guardrails.checkInput(longCall({ signal: controller.signal }));
    controller.abort(false);
    await assert.rejects(second, error => error === false);
    release();
    assert.deepEqual(await first, { verdict: 'pass' });
  });

  it('a failed secrets lookup is checked on the event loop, and only when a guardrail needs it', async () => {
    let threadCalls = 0;
    const lookups = [];
    const make = detectors =>
      createContentGuardrails({
        resolve: () => [guardrail({ action: 'observe', detectors })],
        secrets: () => {
          lookups.push(detectors.length);
          throw new Error('store down');
        },
        record: async () => 0,
        configIdentity: () => Math.random(),
        offThread: async () => {
          threadCalls++;
          return { verdict: 'pass', results: [] };
        }
      });
    // Built-in patterns only: the secrets are not read, the thread checks.
    await make([{ type: 'builtin', patterns: ['email'] }]).checkInput(longCall());
    assert.equal(threadCalls, 1);
    assert.deepEqual(lookups, []);
    // A secrets detector whose lookup fails: the event loop path applies the
    // guardrail's error policy instead of failing the request.
    const outcome = await make([{ type: 'secrets' }]).checkInput(longCall({ runId: null }));
    assert.equal(threadCalls, 1);
    assert.ok(lookups.length >= 1);
    assert.ok(outcome);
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

describe('prepareMasking with a long transcript', () => {
  const masker = deps =>
    createContentGuardrails({
      resolve: () => [
        guardrail({ action: 'mask', detectors: [{ type: 'builtin', patterns: ['email'] }] })
      ],
      secrets: () => [],
      record: async () => 0,
      configIdentity: () => 'fixed',
      ...deps
    });
  const EMAIL = 'anna.schmidt@example.com';
  const call = text => ({
    messages: [{ role: 'user', content: text }],
    model: { id: 'm' },
    language: 'en'
  });

  it('masks a long transcript in the thread with the same result as on the event loop', async () => {
    const text = longText(OFF_THREAD_MIN_CHARS + 10, EMAIL);
    const threaded = await masker().prepareMasking(call(text));
    const inline = await masker({ offThread: null }).prepareMasking(call(text));
    assert.ok(threaded && inline);
    assert.deepEqual(threaded.messages, inline.messages);
    assert.ok(!JSON.stringify(threaded.messages).includes(EMAIL));
    assert.equal(threaded.map.byToken.get('EMAIL_1'), EMAIL);
    assert.deepEqual(threaded.notice.counts, { email: 1 });
  });

  it('keeps the event loop free while a 5 MB transcript is masked', async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    try {
      await masker().prepareMasking(call(longText(5_000_000, EMAIL)));
    } finally {
      clearInterval(timer);
    }
    assert.ok(ticks >= 3, `the event loop ran ${ticks} times during the masking`);
  });

  it('masks on the event loop when the thread fails', async () => {
    const failing = masker({
      offThread: async () => {
        throw Object.assign(new Error('thread down'), { code: 'THREAD_FAILED' });
      }
    });
    const masked = await failing.prepareMasking(call(longText(OFF_THREAD_MIN_CHARS + 10, EMAIL)));
    assert.ok(!JSON.stringify(masked.messages).includes(EMAIL));
  });
});
