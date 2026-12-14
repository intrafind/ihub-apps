// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The switch-over from the runner of v5.7.2 to the run executor, on task and
 * run documents as v5.7.2 writes them (`fixtures/tasks-5.7.2/`, a
 * synthetic fixture without customer data):
 *
 * - at the first start a run the old runner left `running` or `queued` is
 *   closed as failed and interrupted, and nothing starts twice;
 * - owner snapshots get `capturedAt` (the time of that start): no task pauses
 *   at the upgrade;
 * - on day 31 without a request of the owner, the tasks of an OIDC owner and
 *   of a proxy-auth owner pause with the reason; a local owner's do not;
 * - the owner's next authenticated request resumes them (for the proxy owner
 *   through `middleware/authRequired.js`);
 * - a run left waiting for an approval is answered after the upgrade and
 *   continues exactly once, as a job.
 *
 * Run: node --test server/tests/run/jobs/switchOver.test.js
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// The harness first: it isolates the contents directory before the server loads.
import { startGoldenEnv } from '../../golden/harness.js';
import { getScheduledTaskRepository } from '../../../services/scheduler/tasks/ScheduledTaskRepository.js';
import { ScheduledTaskSource } from '../../../services/scheduler/tasks/taskSource.js';
import { applyApprovalAnswer } from '../../../services/scheduler/tasks/taskService.js';
import { closeTaskRun } from '../../../services/scheduler/tasks/taskExecution.js';
import { JobStore } from '../../../services/run/jobs/JobStore.js';
import { createJobSeal } from '../../../services/run/jobs/jobSeal.js';
import { Admission, AdmissionStore } from '../../../services/run/jobs/admission.js';
import { RunExecutor } from '../../../services/run/jobs/RunExecutor.js';
import { DEFAULT_SCHEDULED_TASK_SETTINGS } from '../../../services/scheduler/tasks/taskPolicy.js';
import {
  noteAuthenticatedRequest,
  pendingRefresh,
  resetPrincipalRefreshForTests
} from '../../../services/run/principalRefresh.js';
import { authRequired } from '../../../middleware/authRequired.js';

const FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/tasks-5.7.2'
);
const tasks = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'tasks.json'), 'utf8'));
const runs = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'runs.json'), 'utf8'));
const byName = word => tasks.find(task => task.name.includes(word));

const DAY = 24 * 60 * 60 * 1000;
/** The first start after the upgrade. */
const BOOT = Date.parse('2026-12-01T08:00:00.000Z');
const SETTINGS = { ...DEFAULT_SCHEDULED_TASK_SETTINGS, staggerMinutes: 0 };
const PLATFORM = { runs: { principalMaxAgeDays: 30 } };
/** The platform the executor and the due-finder read (one case switches the rule off). */
let platform = PLATFORM;

let env;
let repository;
let clock = BOOT;
const executed = [];

/** A host that ends the run the way a run does, and counts it (the model calls). */
const host = {
  async execute({ head }) {
    executed.push(head.recipe.taskRunId);
    await closeTaskRun(
      head.recipe.taskId,
      head.recipe.taskRunId,
      { status: 'succeeded', code: 'DONE', message: 'Done' },
      { repository, now: () => clock }
    );
    return { state: 'done', code: 'DONE' };
  }
};

let executor;
let source;

before(async () => {
  env = await startGoldenEnv({
    apps: [{ id: 'desk', name: { en: 'Desk' }, enabled: true }],
    platform: PLATFORM
  });
  repository = getScheduledTaskRepository();
  for (const task of tasks) await repository.createTask(structuredClone(task));
  for (const run of runs) await repository.putRun(structuredClone(run));
  const documents = env.storage.provider.documents;
  executor = new RunExecutor({
    store: new JobStore({
      documents,
      seal: createJobSeal({ keySource: () => '78'.repeat(32) }),
      now: () => clock,
      onIntegrity: () => {}
    }),
    admission: new Admission({ store: new AdmissionStore({ documents }) }),
    recipeFor: () => host,
    workerId: 'boot572:0:900',
    now: () => clock,
    platform: () => platform,
    claimOptions: {
      documents,
      lookupUser: userId =>
        userId === 'lou'
          ? { found: true, record: { id: 'lou', active: true, internalGroups: ['users'] } }
          : { found: false }
    },
    groundOf: async () => null,
    bus: { publish: () => true, subscribe: () => () => {}, request: async () => null }
  });
  source = new ScheduledTaskSource({
    repository: () => repository,
    executor: () => executor,
    policy: () => ({ configured: true, settings: SETTINGS, platform })
  });
});

after(async () => {
  await executor?.shutdown({ graceMs: 50 });
  await env?.stop();
});

/** Let the executor finish what it claimed and ran (no timer), then check. */
async function until(check, what) {
  for (let round = 0; round < 5; round += 1) {
    await executor.idle();
    if (await check()) return;
  }
  assert.fail(`expected ${what}`);
}

/** The refresh the middleware started in the background has written. */
async function flushRefresh() {
  for (let round = 0; round < 20; round += 1) {
    await new Promise(resolve => setImmediate(resolve));
    await pendingRefresh();
  }
}

const taskOf = word => repository.getTask(byName(word).id);

describe('the first start after the upgrade from v5.7.2', () => {
  it('closes the runs the old runner left running or queued as failed and interrupted', async () => {
    await source.rebuild({ now: BOOT, reason: 'owner' });
    for (const word of ['running at the upgrade', 'queued at the upgrade']) {
      const task = await taskOf(word);
      assert.equal(task.activeRun, null, word);
      assert.equal(task.lastRun.status, 'failed', word);
      const run = await repository.getRun(task.id, task.lastRun.id);
      assert.equal(run.status, 'failed');
      assert.equal(run.reason.code, 'INTERRUPTED');
      assert.equal(run.execution, undefined, 'the old lease is gone');
      // The next fire time is the schedule's.
      assert.equal(task.nextRunAt, '2026-12-01T09:00:00.000Z');
    }
  });

  it('gives every owner snapshot the time of this start', async () => {
    for (const task of tasks) {
      const stored = await repository.getTask(task.id);
      assert.equal(stored.owner.capturedAt, new Date(BOOT).toISOString(), task.name);
    }
  });

  it('pauses no task at the upgrade, and starts nothing twice', async () => {
    clock = Date.parse('2026-12-01T09:00:30.000Z');
    await source.runDue({ now: clock });
    for (const word of ['OIDC owner', 'proxy owner', 'local owner']) {
      const task = await taskOf(word);
      assert.equal(task.status, 'active', word);
    }
    await until(() => executed.length >= 5, 'the five slots of nine o’clock');
    const closed = runs.filter(run => run.status !== 'awaiting_approval').map(run => run.id);
    assert.ok(
      closed.every(id => !executed.includes(id)),
      'an interrupted run never starts again'
    );
    await source.runDue({ now: clock + 1000 });
    await executor.idle();
    assert.equal(new Set(executed).size, executed.length, 'every run once');
  });
});

describe('principalMaxAgeDays', () => {
  it('on day 31 the tasks of an OIDC owner and of a proxy owner pause with the reason', async () => {
    clock = BOOT + 31 * DAY + 2 * 60 * 60 * 1000;
    const before = executed.length;
    await source.runDue({ now: clock });
    for (const word of ['OIDC owner', 'proxy owner']) {
      const task = await taskOf(word);
      assert.equal(task.status, 'paused', word);
      assert.equal(task.statusReason.code, 'PRINCIPAL_STALE', word);
      assert.match(task.statusReason.message, /^Sign in again/);
      assert.equal(task.nextRunAt, null);
    }
    // A local owner's groups are read at every run: it keeps running.
    assert.equal((await taskOf('local owner')).status, 'active');
    await until(() => executed.length > before, 'the local owner’s run');
  });

  it('the OIDC owner’s next authenticated request resumes their tasks', async () => {
    resetPrincipalRefreshForTests();
    const ana = {
      id: 'oidc-ana',
      authMode: 'oidc',
      provider: 'entra',
      groups: ['users', 'authenticated']
    };
    const refreshed = await noteAuthenticatedRequest(ana, { now: clock });
    assert.ok(refreshed.resumed.includes(byName('OIDC owner').id));
    const task = await taskOf('OIDC owner');
    assert.equal(task.status, 'active');
    assert.equal(task.owner.capturedAt, new Date(clock).toISOString());
    assert.ok(task.nextRunAt, 'its next run is computed from now');
    // Within the hour a second request does not write again.
    assert.equal(await noteAuthenticatedRequest(ana, { now: clock + 1000 }), null);
  });

  it('a proxy-auth owner has no sign-in event: any authenticated request counts', async t => {
    resetPrincipalRefreshForTests();
    // The middleware reads the time itself: the request is made at the
    // scenario's time, day 31.
    t.mock.timers.enable({ apis: ['Date'], now: clock });
    const req = {
      url: '/api/apps',
      method: 'GET',
      headers: {},
      user: {
        id: 'proxy-ben',
        authMethod: 'proxy',
        authenticated: true,
        groups: ['users', 'authenticated']
      }
    };
    let passed = false;
    authRequired(req, {}, () => {
      passed = true;
    });
    assert.equal(passed, true, 'the request was not held up');
    // The middleware started the refresh without waiting for it.
    try {
      await flushRefresh();
    } finally {
      t.mock.timers.reset();
    }
    const task = await taskOf('proxy owner');
    assert.equal(task.status, 'active');
    assert.equal(task.statusReason, null);
    assert.equal(task.owner.capturedAt, new Date(clock).toISOString(), 'seen at the request');
    // Its next slot runs, and it is not paused again.
    const runsBefore = (await repository.listRuns(task.id)).items.length;
    clock = Date.parse(task.nextRunAt) + 30_000;
    await source.refresh(task.id);
    await source.runDue({ now: clock });
    await until(
      async () =>
        (await repository.listRuns(task.id)).items.some(
          run => run.status === 'succeeded' && Date.parse(run.queuedAt) >= clock - 30_000
        ),
      'the proxy owner’s next run'
    );
    const after = await taskOf('proxy owner');
    assert.equal(after.status, 'active');
    assert.ok((await repository.listRuns(task.id)).items.length > runsBefore);
  });

  it('a personal API key does not count as the owner being seen', async () => {
    resetPrincipalRefreshForTests();
    const refreshed = await noteAuthenticatedRequest(
      { id: 'oidc-ana', authMode: 'oauth_personal_key', groups: ['users'] },
      { now: clock }
    );
    assert.equal(refreshed, null);
  });
});

describe('a run left waiting for an approval by v5.7.2', () => {
  it('is answered after the upgrade and continues exactly once', async () => {
    const task = await taskOf('waiting for approval');
    const waiting = runs.find(run => run.status === 'awaiting_approval');
    assert.equal(task.activeRun.status, 'awaiting_approval', 'the switch-over left it waiting');
    await applyApprovalAnswer({
      id: waiting.approval.interactionId,
      kind: 'approval',
      source: {
        scheduledTaskId: task.id,
        scheduledRunId: waiting.id,
        toolId: waiting.approval.toolId
      },
      answer: { decision: 'approve' }
    });
    const answered = await repository.getRun(task.id, waiting.id);
    assert.equal(answered.status, 'queued');
    assert.equal(answered.continuation.approvedToolId, 'jira_create_issue');
    assert.ok(answered.jobRunId, 'it continues as a job');
    // Two hand-overs (a tick, a second due-finder after a failover).
    await source.refresh(task.id);
    await source.runDue({ now: clock });
    await source.refresh(task.id);
    await source.runDue({ now: clock + 1 });
    await until(() => executed.includes(waiting.id), 'the continuation');
    assert.equal(executed.filter(id => id === waiting.id).length, 1, 'exactly once');
    assert.equal((await repository.getRun(task.id, waiting.id)).status, 'succeeded');
    const job = await executor.store.read(answered.jobRunId);
    assert.equal(job.state, 'done');
    // A second answer is refused: the run no longer waits.
    await assert.rejects(
      applyApprovalAnswer({
        id: waiting.approval.interactionId,
        kind: 'approval',
        source: {
          scheduledTaskId: task.id,
          scheduledRunId: waiting.id,
          toolId: 'jira_create_issue'
        },
        answer: { decision: 'approve' }
      }),
      error => error.code === 'NO_PENDING_APPROVAL'
    );
  });
});

describe('the age rule after the upgrade', () => {
  /** A copy of the OIDC owner's task, as v5.7.2 wrote it, under another id. */
  async function copyOfOidcTask(id, fields = {}) {
    const task = { ...structuredClone(byName('OIDC owner')), id, ...fields };
    await repository.createTask(task);
    return task;
  }

  it("principalMaxAgeDays 0: an OIDC owner's task unseen for 31 days still runs", async () => {
    platform = { runs: { principalMaxAgeDays: 0 } };
    try {
      const task = await copyOfOidcTask('st-57200000-0000-4000-8000-0000000000a0', {
        owner: {
          ...byName('OIDC owner').owner,
          capturedAt: new Date(clock - 31 * DAY).toISOString()
        },
        nextRunAt: new Date(clock - 1000).toISOString(),
        nextSlotAt: new Date(clock - 1000).toISOString()
      });
      await source.refresh(task.id);
      await source.runDue({ now: clock });
      await until(
        async () =>
          (await repository.listRuns(task.id)).items.some(run => run.status === 'succeeded'),
        'the run of a task the rule does not judge'
      );
      const stored = await repository.getTask(task.id);
      assert.equal(stored.status, 'active');
      assert.equal(stored.statusReason, null);
    } finally {
      platform = PLATFORM;
    }
  });

  it("'Run now' before the first rebuild: a snapshot without capturedAt does not pause it", async () => {
    // v5.7.2 wrote the task and last edited it 60 days ago; this start has
    // not given it a capturedAt yet.
    const task = await copyOfOidcTask('st-57200000-0000-4000-8000-0000000000a1', {
      updatedAt: new Date(clock - 60 * DAY).toISOString(),
      createdAt: new Date(clock - 90 * DAY).toISOString()
    });
    assert.equal(task.owner.capturedAt, undefined);
    const run = {
      ...structuredClone(runs.find(item => item.status === 'awaiting_approval')),
      id: 'r1790000000000-a1a1a1a1',
      taskId: task.id,
      trigger: 'manual',
      status: 'queued',
      approval: null,
      continuation: null,
      jobRunId: `${task.id}.r1790000000000-a1a1a1a1`
    };
    await repository.putRun(run);
    await repository.mutateTask(task.id, stored => {
      stored.activeRun = { id: run.id, status: 'queued', trigger: 'manual' };
      return stored;
    });
    assert.equal(await source.submit(await repository.getTask(task.id), run, { now: clock }), true);
    await until(() => executed.includes(run.id), 'the run');
    const stored = await repository.getTask(task.id);
    assert.notEqual(stored.status, 'paused');
    assert.equal((await repository.getRun(task.id, run.id)).status, 'succeeded');
  });
});
