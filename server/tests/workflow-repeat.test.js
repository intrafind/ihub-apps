// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which steps run again by themselves, and what other systems get to
 * recognise a call that is made twice (#4657).
 *
 * Run: node --test server/tests/workflow-repeat.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isBusyError,
  isRepeatableStep,
  pauseFor,
  waitMessage
} from '../services/workflow/v2/repeat.js';
import { createActionStep } from '../services/workflow/v2/steps/ActionStep.js';
import { modelError } from '../services/workflow/v2/steps/modelStep.js';
import {
  idempotencyKeyFor,
  outboundKey,
  withIdempotencyHeader
} from '../services/integrations/idempotency.js';

const { StepHost } = await import('../services/run/hosts/StepHost.js');

describe('steps that may run again by themselves', () => {
  it('are those that change nothing outside the run', () => {
    for (const step of [
      { kind: 'find-documents' },
      { kind: 'extract' },
      { kind: 'write-result' },
      { kind: 'agent-step' },
      { kind: 'agent-step', tools: ['web-search'], skills: [] },
      { kind: 'action', action: 'memory.read-section' }
    ]) {
      assert.equal(isRepeatableStep(step), true, JSON.stringify(step));
    }
    for (const step of [
      undefined,
      { kind: 'something-new' },
      { kind: 'agent-step', tools: ['jira'] },
      { kind: 'agent-step', skills: ['make-slides'] },
      { kind: 'action', action: 'jira:create-issue' }
    ]) {
      assert.equal(isRepeatableStep(step), false, JSON.stringify(step));
    }
  });

  it('leave out a model call that may change its own plan, and take in a known read', () => {
    assert.equal(isRepeatableStep({ kind: 'agent-step' }, { planned: true }), false);
    const readActions = new Set(['jira:search']);
    for (const action of ['jira:search', 'jira.search']) {
      assert.equal(isRepeatableStep({ kind: 'action', action }, { readActions }), true);
    }
    assert.equal(isRepeatableStep({ kind: 'action', action: 'jira:edit' }, { readActions }), false);
  });
});

describe('errors worth another try', () => {
  it('are a busy or unreachable system, not a time limit or a wrong address', () => {
    const stepErrorFrom = error => modelError({ error }, 'x');
    assert.equal(isBusyError({ code: 'RATE_LIMITED' }), true);
    assert.equal(isBusyError({ status: 503 }), true);
    assert.equal(
      isBusyError(stepErrorFrom({ code: 'PROVIDER_ERROR', providerCode: 'SERVICE_UNAVAILABLE' })),
      true
    );
    // A gateway error is known by its HTTP status only, which the step's host keeps.
    const badGateway = { code: 'PROVIDER_ERROR', providerCode: 'SERVICE_ERROR', status: 502 };
    const failed = new StepHost().failed({ runId: 'r', error: badGateway });
    assert.equal(isBusyError(modelError(failed, 'x')), true);
    assert.equal(isBusyError(stepErrorFrom({ ...badGateway, status: 500 })), false);
    assert.equal(isBusyError(stepErrorFrom({ code: 'NETWORK', providerCode: 'DNS' })), false);
    assert.equal(isBusyError({ code: 'TIMEOUT' }), false);
    assert.equal(isBusyError({ code: 'QUOTA_EXCEEDED' }), false);
    assert.equal(isBusyError(null), false);
  });

  it('are waited for with a word on the run page, and a stop ends the wait', async () => {
    assert.match(waitMessage(15_000, 1, 2, 'en'), /in 15 seconds \(1 of 2\)/);
    assert.match(waitMessage(60_000, 2, 2, 'de'), /in 60 Sekunden \(2 von 2\)/);
    const stop = new AbortController();
    const waiting = pauseFor(600_000, stop.signal);
    stop.abort();
    await waiting;
  });
});

describe('the idempotency key other systems get', () => {
  it('is derived from the call, and only for a call that may change something', () => {
    const options = { idempotencyKey: 'wf-exec-1:send.1' };
    const key = idempotencyKeyFor({ sideEffect: 'write' }, options);
    assert.equal(key, outboundKey('wf-exec-1:send.1'));
    assert.ok(!key.includes('wf-exec'));
    assert.equal(idempotencyKeyFor({ sideEffect: 'unknown' }, options), key);
    assert.equal(idempotencyKeyFor({ sideEffect: 'read' }, options), null);
    assert.equal(idempotencyKeyFor({ sideEffect: 'write' }, {}), null);
  });

  it('does not replace a header the integration sets itself', () => {
    assert.deepEqual(withIdempotencyHeader({ 'idempotency-key': 'own' }, 'k'), {
      'idempotency-key': 'own'
    });
    assert.deepEqual(withIdempotencyHeader({ A: '1' }, 'k'), { A: '1', 'Idempotency-Key': 'k' });
  });

  it('stays that of the first call when its outcome was unknown', async () => {
    const keys = [];
    const run = createActionStep({
      runService: {
        async runAction(_id, { idempotencyKey }) {
          keys.push(idempotencyKey);
          return { status: 'ok', result: 'done' };
        }
      }
    });
    const call = {
      step: { id: 'send', kind: 'action', action: 'mail:send' },
      scope: {},
      user: { id: 'ada' },
      executionId: 'wf-1'
    };
    await run({ ...call, callId: 'send.2', keyCallId: 'send.1' });
    await run({ ...call, callId: 'send.2' });
    assert.deepEqual(keys, ['wf-1:send.1', 'wf-1:send.2']);
  });
});
