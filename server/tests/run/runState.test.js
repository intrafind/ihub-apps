// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where a run stands (`services/run/runState.js`): the fields
 * `GET /api/runs/{runId}` adds, read from the job of a stored run and from
 * the ledger of any other run.
 *
 * Run: node --test server/tests/run/runState.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  isJobStalled,
  jobRunState,
  runStateOf,
  stateOfLedgerStatus
} from '../../services/run/runState.js';

const jobsOf = job => ({ isJobRunId: () => true, read: async () => job });
const noJobs = { isJobRunId: () => true, read: async () => null };
const summariesOf = summary => ({ get: async () => summary });

describe('runStateOf: a stored job', () => {
  it('a job that waits for its first start is queued, attempt 0', async () => {
    const job = {
      head: { runId: 'chat-1', parentRunId: 'chat-0' },
      latest: null,
      state: 'queued',
      integrity: null
    };
    assert.deepEqual(await runStateOf('chat-1', { jobs: jobsOf(job) }), {
      state: 'queued',
      attempt: 0,
      parentRunId: 'chat-0',
      needs: [],
      endReason: null
    });
  });

  it('a running job reports its attempt and what it waits for', async () => {
    const needs = [{ reason: 'signIn', expectedAction: 'signIn' }];
    const job = {
      head: { runId: 'chat-1' },
      latest: { state: 'waiting', attempt: 2, needs, endState: null },
      state: 'waiting',
      integrity: null
    };
    assert.deepEqual(await runStateOf('chat-1', { jobs: jobsOf(job) }), {
      state: 'waiting',
      attempt: 2,
      parentRunId: null,
      needs,
      endReason: null
    });
  });

  it('an ended job names its end code', async () => {
    const job = {
      head: { runId: 'chat-1' },
      latest: { state: 'cancelled', attempt: 1, needs: [], endState: { code: 'SUPERSEDED' } },
      state: 'cancelled',
      integrity: null
    };
    const state = await runStateOf('chat-1', { jobs: jobsOf(job) });
    assert.equal(state.state, 'cancelled');
    assert.equal(state.endReason, 'SUPERSEDED');
  });

  it('a job whose record does not verify reads as failed for JOB_INTEGRITY', () => {
    assert.deepEqual(jobRunState({ head: null, latest: null, state: null, integrity: 'epoch' }), {
      state: 'failed',
      attempt: 0,
      parentRunId: null,
      needs: [],
      endReason: 'JOB_INTEGRITY'
    });
  });

  it('a running job whose holder missed two heartbeats reads as stalled; a stop requested as cancelRequested', () => {
    const now = Date.parse('2026-12-01T10:00:00.000Z');
    const running = beatAt => ({
      head: { runId: 'chat-1' },
      latest: { state: 'running', attempt: 1, heartbeatAt: beatAt },
      state: 'running'
    });
    const options = { now, heartbeatMs: 45_000 };
    assert.equal(isJobStalled(running('2026-12-01T09:59:00.000Z'), options), false, '60 s');
    assert.equal(isJobStalled(running('2026-12-01T09:58:20.000Z'), options), true, '100 s');
    assert.equal(jobRunState(running('2026-12-01T09:58:20.000Z'), options).stalled, true);
    assert.equal('stalled' in jobRunState(running('2026-12-01T09:59:50.000Z'), options), false);
    const waiting = { ...running('2026-12-01T09:00:00.000Z'), state: 'waiting' };
    assert.equal(isJobStalled(waiting, options), false, 'only a running job can stall');
    const stopping = { ...running('2026-12-01T09:59:50.000Z'), cancelRequested: true };
    assert.equal(jobRunState(stopping, options).cancelRequested, true);
    const ended = { ...stopping, state: 'cancelled', latest: { state: 'cancelled' } };
    assert.equal('cancelRequested' in jobRunState(ended, options), false, 'an ended run is not');
  });

  it('a head that is gone is no job: the ledger answers', async () => {
    const jobs = jobsOf({ head: null, headMissing: true, latest: null, state: 'queued' });
    const state = await runStateOf('chat-1', {
      jobs,
      summaries: summariesOf({ status: 'completed' })
    });
    assert.equal(state.state, 'done');
    assert.equal(state.attempt, 1);
  });
});

describe('runStateOf: a run without a job', () => {
  for (const [status, state, endReason] of [
    ['running', 'running', null],
    ['paused', 'waiting', 'PAUSED'],
    ['completed', 'done', 'DONE'],
    ['aborted', 'cancelled', 'ABORTED'],
    ['error', 'failed', 'RUN_FAILED'],
    ['budget_exhausted', 'failed', 'BUDGET_EXHAUSTED']
  ]) {
    it(`the ledger status ${status} reads as ${state}`, async () => {
      assert.equal(stateOfLedgerStatus(status), state);
      const read = await runStateOf('chat-1', {
        jobs: noJobs,
        summaries: summariesOf({ status, parentRunId: 'wf-1' })
      });
      assert.deepEqual(read, { state, attempt: 1, parentRunId: 'wf-1', needs: [], endReason });
    });
  }

  it('an end the ledger recorded wins over a summary not written yet', async () => {
    const read = await runStateOf('chat-1', {
      jobs: noJobs,
      summaries: summariesOf(null),
      ended: true
    });
    assert.equal(read.state, 'done');
    assert.equal(read.endReason, 'DONE');
  });

  it('a run nothing is recorded of yet runs; a store that cannot be read says nothing', async () => {
    const failing = { isJobRunId: () => true, read: async () => Promise.reject(new Error('x')) };
    const read = await runStateOf('chat-1', {
      jobs: failing,
      summaries: { get: async () => Promise.reject(new Error('y')) },
      meta: { parentRunId: 'p-1' }
    });
    assert.deepEqual(read, {
      state: 'running',
      attempt: 1,
      parentRunId: 'p-1',
      needs: [],
      endReason: null
    });
  });
});

describe('runStateOf: a stored job whose turn paused', () => {
  const paused = {
    head: { runId: 'chat-1' },
    latest: {
      state: 'done',
      attempt: 1,
      needs: [{ reason: 'approval' }],
      endState: { code: 'PAUSED' }
    },
    state: 'done',
    integrity: null
  };

  it('waits for its answer, as the same run reads without a job', async () => {
    const read = await runStateOf('chat-1', {
      jobs: jobsOf(paused),
      summaries: summariesOf({ status: 'paused' }),
      ended: true
    });
    assert.deepEqual(read, {
      state: 'waiting',
      attempt: 1,
      parentRunId: null,
      needs: [{ reason: 'approval' }],
      endReason: 'PAUSED'
    });
    const withoutJob = await runStateOf('chat-1', {
      jobs: noJobs,
      summaries: summariesOf({ status: 'paused' }),
      ended: true
    });
    assert.equal(withoutJob.state, read.state);
    assert.equal(withoutJob.endReason, read.endReason);
  });

  it('runs again once the answer continues it under its id', async () => {
    for (const options of [
      { ended: false, summaries: summariesOf({ status: 'paused' }) },
      { summaries: summariesOf({ status: 'running' }) }
    ]) {
      const read = await runStateOf('chat-1', { jobs: jobsOf(paused), ...options });
      assert.deepEqual(read, {
        state: 'running',
        attempt: 1,
        parentRunId: null,
        needs: [],
        endReason: null
      });
    }
  });

  it('ends as its continuation ended', async () => {
    const read = await runStateOf('chat-1', {
      jobs: jobsOf(paused),
      summaries: summariesOf({ status: 'completed' }),
      ended: true
    });
    assert.equal(read.state, 'done');
    assert.equal(read.endReason, 'DONE');
    assert.deepEqual(read.needs, []);
  });
});
