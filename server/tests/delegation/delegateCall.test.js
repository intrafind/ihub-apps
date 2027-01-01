// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A `delegate` call (`services/delegation/childRun.js`) up to the start of its
 * child, with the run service replaced: what is refused before a sub-agent
 * starts, always as a result the model reads, and how repeated and parallel
 * calls are counted.
 *
 * Run: node --test server/tests/delegation/delegateCall.test.js
 */
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

import configCache from '../../configCache.js';
import {
  DELEGATION_CODES,
  MIN_TASK_CHARS,
  _resetDelegationState,
  childRunIdOf,
  delegate,
  fileExcerpt,
  workingCount
} from '../../services/delegation/childRun.js';
import { createRunContext, withToolGrant } from '../../services/run/RunContext.js';
import { DELEGATION_ERROR_CODES, isApiErrorCode } from '../../../shared/apiErrors.js';

const TASK = 'Find the three most recent changes to the travel expense policy and their dates.';
const OTHER_TASK = 'List the documents that describe how to book a business trip abroad.';

const principal = { id: 'u1', groups: ['users'], permissions: { apps: new Set(['*']) } };
const app = { id: 'assistant', delegation: 'normal' };

/** A parent run of a chat turn: depth 0, with its run id and grant. */
const parentRun = (fields = {}) =>
  withToolGrant(createRunContext({ principal, ...fields }), ['lookup', 'delegate'], {
    runId: 'chat-parent-1'
  });

let platform;
let features;

beforeEach(() => {
  _resetDelegationState();
  platform = { runs: { subAgents: {} } };
  features = { subAgents: true };
  mock.method(configCache, 'getPlatform', () => platform);
  mock.method(configCache, 'getFeatures', () => features);
});

afterEach(() => mock.restoreAll());

/** A run service whose children end at once with a report. */
function stubService(
  answer = '## Findings\n\nfound\n\n## Evidence\n\ne\n\n## Open questions\n\nnone\n\n## Not done\n\nNothing'
) {
  const calls = [];
  return {
    calls,
    async spawnChild(parent, params, host) {
      calls.push({ parent, params, host });
      return { status: 'ok', finalMessage: { role: 'assistant', content: answer }, toolCalls: [] };
    }
  };
}

/** Wait until `check` holds, one turn of the event loop at a time. */
async function until(check) {
  for (let i = 0; i < 1000 && !check(); i += 1) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(check(), 'the condition came true');
}

const call = (args = {}, { run = parentRun(), key = 'chat-parent-1:call-1', runService } = {}) =>
  delegate(
    { task: TASK, appConfig: app, chatId: 'not-stored', language: 'en', ...args },
    { run, idempotencyKey: key },
    { runService }
  );

describe('the codes of a refused delegation', () => {
  it('are in the API error registry', () => {
    for (const code of Object.values(DELEGATION_CODES)) {
      assert.ok(isApiErrorCode(code), code);
      assert.ok(Object.hasOwn(DELEGATION_ERROR_CODES, code), code);
    }
  });
});

describe('a delegate call that is refused', () => {
  it('refuses a sub-agent that asks for a sub-agent of its own', async () => {
    const runService = stubService();
    const child = withToolGrant(createRunContext({ principal, depth: 1 }), ['lookup'], {
      runId: 'subagent-x'
    });
    const result = await call({}, { run: child, key: 'subagent-x:c', runService });
    assert.equal(result.code, 'DELEGATION_DEPTH_EXCEEDED');
    assert.equal(result.reason, 'depth');
    assert.equal(runService.calls.length, 0);
  });

  it('refuses a task shorter than the minimum, with a readable code', async () => {
    const runService = stubService();
    const result = await call({ task: 'x'.repeat(MIN_TASK_CHARS - 1) }, { runService });
    assert.equal(result.code, 'DELEGATION_BRIEF_REJECTED');
    assert.match(result.error, /at least 40 characters/);
    assert.equal(result.reason, 'task_rejected');
    assert.equal(runService.calls.length, 0);
  });

  it('refuses a task that repeats an earlier one of the run, case and spaces aside', async () => {
    const runService = stubService();
    await call({}, { runService });
    const again = await call(
      { task: `  ${TASK.toUpperCase().replace(/ /g, '   ')} ` },
      { key: 'chat-parent-1:call-2', runService }
    );
    assert.equal(again.code, 'DELEGATION_BRIEF_REJECTED');
    assert.equal(again.reason, 'duplicate_task');
    assert.equal(runService.calls.length, 1);
  });

  it('refuses when the app delegates nothing, or the feature is off', async () => {
    const runService = stubService();
    const off = await delegate(
      { task: TASK, appConfig: { id: 'a', delegation: 'off' }, chatId: 'c' },
      { run: parentRun(), idempotencyKey: 'chat-parent-1:c' },
      { runService }
    );
    assert.equal(off.code, 'DELEGATION_LIMIT_REACHED');
    assert.equal(off.reason, 'level_off');
    features = { subAgents: false };
    const flagOff = await call({}, { key: 'chat-parent-1:c2', runService });
    assert.equal(flagOff.code, 'DELEGATION_LIMIT_REACHED');
    assert.equal(runService.calls.length, 0);
  });

  it('refuses a call without the run context of its run', async () => {
    const result = await delegate({ task: TASK, appConfig: app }, { idempotencyKey: 'k' });
    assert.equal(result.code, 'DELEGATION_LIMIT_REACHED');
    assert.equal(result.reason, 'unavailable');
  });

  it('refuses a sub-agent over the number one run may start, and starts nothing', async () => {
    platform.runs.subAgents.maxPerRun = 1;
    const runService = stubService();
    await call({}, { runService });
    const over = await call({ task: OTHER_TASK }, { key: 'chat-parent-1:call-2', runService });
    assert.equal(over.code, 'DELEGATION_LIMIT_REACHED');
    // One code for every limit; the reason tells them apart.
    assert.equal(over.reason, 'per_answer');
    assert.equal(runService.calls.length, 1);
  });

  it('starts at most three sub-agents per run at the level normal', async () => {
    const runService = stubService();
    for (let i = 0; i < 3; i += 1) {
      const result = await call(
        { task: `${OTHER_TASK} Part ${i} of the work.` },
        { key: `chat-parent-1:n${i}`, runService }
      );
      assert.equal(typeof result, 'string');
    }
    const fourth = await call({}, { key: 'chat-parent-1:n4', runService });
    assert.equal(fourth.code, 'DELEGATION_LIMIT_REACHED');
  });

  it('refuses a sub-agent over the number one user may have working', async () => {
    platform.runs.subAgents.maxConcurrentPerUser = 1;
    let release;
    const runService = {
      calls: 0,
      spawnChild() {
        this.calls += 1;
        return new Promise(resolve => {
          release = () =>
            resolve({ status: 'ok', finalMessage: { content: 'done' }, toolCalls: [] });
        });
      }
    };
    const first = call({}, { runService });
    await until(() => typeof release === 'function');
    assert.equal(workingCount('u1'), 1);
    const second = await call({ task: OTHER_TASK }, { key: 'chat-parent-1:call-2', runService });
    assert.equal(second.code, 'DELEGATION_LIMIT_REACHED');
    assert.equal(second.reason, 'per_user');
    release();
    await first;
    assert.equal(workingCount('u1'), 0);
    assert.equal(runService.calls, 1);
  });

  it('gives a sub-agent what is left of the tokens of the answer, and refuses when too little is left', async () => {
    // Normal: a sub-agent has half of maxTokens, 100,000.
    platform.runs.subAgents.maxTokensPerAnswer = 150000;
    const budgets = [];
    const ends = [];
    const runService = {
      spawnChild(parent, params) {
        budgets.push(params.budget.maxTokensPerRun);
        return new Promise(resolve => {
          ends.push(() =>
            resolve({ status: 'ok', finalMessage: { content: 'done' }, toolCalls: [] })
          );
        });
      }
    };
    const first = call({}, { runService });
    await until(() => ends.length === 1);
    const second = call({ task: OTHER_TASK }, { key: 'chat-parent-1:call-2', runService });
    await until(() => ends.length === 2);
    assert.deepEqual(budgets, [100000, 50000]);
    const third = await call(
      { task: `${OTHER_TASK} A third part.` },
      { key: 'chat-parent-1:call-3', runService }
    );
    assert.equal(third.code, 'DELEGATION_LIMIT_REACHED');
    assert.equal(third.reason, 'per_answer_tokens');
    // What a sub-agent did not use goes back to the answer.
    ends[0]();
    ends[1]();
    await Promise.all([first, second]);
    const fourth = call(
      { task: `${OTHER_TASK} A fourth part.` },
      { key: 'chat-parent-1:call-4', runService }
    );
    await until(() => ends.length === 3);
    assert.equal(budgets[2], 100000);
    ends[2]();
    await fourth;
  });

  it('refuses a sub-agent over the number the installation or one model may have working', async () => {
    const ends = [];
    const runService = {
      spawnChild() {
        return new Promise(resolve => {
          ends.push(() =>
            resolve({ status: 'ok', finalMessage: { content: 'done' }, toolCalls: [] })
          );
        });
      }
    };
    platform.runs.subAgents.maxConcurrentPerModel = 1;
    const first = call({ appConfig: { ...app, preferredModel: 'small-gpu' } }, { runService });
    await until(() => ends.length === 1);
    const sameModel = await call(
      { task: OTHER_TASK, appConfig: { ...app, preferredModel: 'small-gpu' } },
      { key: 'chat-parent-1:call-2', runService }
    );
    assert.equal(sameModel.code, 'DELEGATION_LIMIT_REACHED');
    assert.equal(sameModel.reason, 'per_model');
    // Another model has its own places; the installation has one more.
    platform.runs.subAgents.maxConcurrent = 2;
    const second = call(
      { task: OTHER_TASK, appConfig: { ...app, preferredModel: 'cloud' } },
      { key: 'chat-parent-1:call-3', runService }
    );
    await until(() => ends.length === 2);
    const third = await call(
      { task: `${OTHER_TASK} A third part.`, appConfig: { ...app, preferredModel: 'other' } },
      { key: 'chat-parent-1:call-4', runService }
    );
    assert.equal(third.reason, 'installation');
    // A refused sub-agent holds no place of its user.
    assert.equal(workingCount('u1'), 2);
    ends[0]();
    ends[1]();
    await Promise.all([first, second]);
    assert.equal(workingCount('u1'), 0);
  });

  it('tells the sub-agent when it has only the beginning of a file', () => {
    assert.equal(fileExcerpt({ text: 'whole', totalChars: 5 }), 'whole');
    assert.match(
      fileExcerpt({ text: 'x'.repeat(20000), totalChars: 50000 }),
      /first 20000 of 50000 characters/
    );
    assert.match(
      fileExcerpt({ text: 'start', totalChars: 5, note: 'Only the beginning was extracted.' }),
      /\[Only the beginning was extracted\. Say so/
    );
  });

  it('refuses a file that is not a readable file of the chat', async () => {
    const runService = stubService();
    const result = await call({ files: ['file_elsewhere'] }, { runService });
    assert.equal(result.code, 'DELEGATION_FILE_NOT_ALLOWED');
    assert.equal(runService.calls.length, 0);
  });
});

describe('a delegate call that starts a sub-agent', () => {
  it('gives the child an id derived from the run and the call', async () => {
    const runService = stubService();
    await call({}, { runService });
    const [{ params, parent }] = runService.calls;
    assert.equal(params.runId, childRunIdOf('chat-parent-1', 'call-1'));
    assert.equal(parent.runId, 'chat-parent-1');
    assert.equal(params.brief.task, TASK);
  });

  it('starts one child for a call made twice, and both get the same result', async () => {
    let release;
    const runService = {
      calls: 0,
      spawnChild() {
        this.calls += 1;
        return new Promise(resolve => {
          release = () =>
            resolve({ status: 'ok', finalMessage: { content: 'done' }, toolCalls: [] });
        });
      }
    };
    const first = call({}, { runService });
    const second = call({}, { runService });
    await until(() => typeof release === 'function');
    release();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a, b);
    const third = await call({}, { runService });
    assert.equal(third, a);
    assert.equal(runService.calls, 1);
  });

  it('runs the child under the sub-agent limits, with half the tokens at the level normal', async () => {
    Object.assign(platform.runs.subAgents, {
      maxToolRounds: 7,
      maxWallClockMinutes: 2,
      maxTokens: 1000
    });
    const runService = stubService();
    await call({}, { runService });
    assert.deepEqual(runService.calls[0].params.budget, {
      maxToolRounds: 7,
      maxWallClockMs: 120_000,
      // A fifth of two minutes is kept for the report.
      wrapUpAfterMs: 96_000,
      maxTokensPerRun: 500
    });
  });

  it('hands the stop of the parent call to the child', async () => {
    const runService = stubService();
    const controller = new AbortController();
    await delegate(
      { task: TASK, appConfig: app, chatId: 'c' },
      { run: parentRun(), idempotencyKey: 'chat-parent-1:s', signal: controller.signal },
      { runService }
    );
    assert.equal(runService.calls[0].params.signal, controller.signal);
  });
});
