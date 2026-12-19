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

  it('a backtracking pattern still stops', () => {
    assert.throws(
      () => runCustomRegex({ pattern: '(a+)+$' }, `${'a'.repeat(40)}!`),
      error => error.code === 'GUARDRAIL_TIMEOUT'
    );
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
