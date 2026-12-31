// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInThread } from '../../services/parliamentaryAnswers/parliamentThread.js';

const STUCK = new URL('data:text/javascript,for(;;){}');
const BROKEN = new URL('data:text/javascript,process.exit(3)');

test('a task that takes too long is stopped with its thread', async () => {
  const started = Date.now();
  await assert.rejects(runInThread('check', {}, { workerUrl: STUCK, timeoutMs: 300 }), {
    code: 'STEP_TIMED_OUT'
  });
  assert.ok(Date.now() - started < 5000);
});

test('stopping the run stops the task at once', async () => {
  const stop = new AbortController();
  const waiting = runInThread('check', {}, { workerUrl: STUCK, signal: stop.signal });
  stop.abort();
  await assert.rejects(waiting, { code: 'STEP_CANCELLED' });
  await assert.rejects(runInThread('check', {}, { signal: AbortSignal.abort() }), {
    code: 'STEP_CANCELLED'
  });
});

test('a thread that ends without an answer fails the step', async () => {
  await assert.rejects(runInThread('check', {}, { workerUrl: BROKEN }), {
    code: 'STEP_ACTION_FAILED'
  });
});

test('an error for a person keeps its code, any other says nothing about itself', async () => {
  await assert.rejects(runInThread('split', { files: [] }), {
    code: 'STEP_INPUT_MISSING',
    message: 'The inquiry has no readable text'
  });
  await assert.rejects(runInThread('check', {}), {
    code: 'STEP_ACTION_FAILED',
    message: 'The text could not be checked. Try again'
  });
});

test('a very long question is shortened, and the report says so', async () => {
  const text = `Wir fragen die Bundesregierung:\n\n1. Wie viele Anträge gab es ${'im Jahr 2024 '.repeat(2000)}?\n\n2. Wie viele Anträge wurden im Jahr 2023 bewilligt?\n`;
  const inquiry = await runInThread('split', { files: [], text }, {});
  assert.equal(inquiry.questions.length, 2);
  assert.equal(inquiry.questions[0].text.length, 8000);
  assert.match(inquiry.warnings.join('\n'), /Frage 1 ist sehr lang/);
});
