// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The scheduler: slot planning (run, overlap skip, catch-up, missed),
 * run outcomes (completion, auto-pause), the task source over a real
 * filesystem store handing its runs to the run executor (one job per slot,
 * also when two due-finders plan it; the switch-over from the runner of an
 * earlier version), the owner-only tick, and workflow schedule triggers read
 * from the config.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { normalizeSchedule } from '../services/scheduler/schedule.js';
import { ScheduledTaskRepository } from '../services/scheduler/tasks/ScheduledTaskRepository.js';
import {
  applyRunOutcome,
  newRunDocument,
  newTaskDocument,
  planDueSlot,
  resolveRunContext,
  runContextVariables,
  attachQueuedRun
} from '../services/scheduler/tasks/taskModel.js';
import { ScheduledTaskSource } from '../services/scheduler/tasks/taskSource.js';
import { RunExecutor } from '../services/run/jobs/RunExecutor.js';
import { JobStore } from '../services/run/jobs/JobStore.js';
import { createJobSeal } from '../services/run/jobs/jobSeal.js';
import { Admission, AdmissionStore } from '../services/run/jobs/admission.js';
import { scheduledRunSpec } from '../services/run/jobs/recipes.js';
import { stalledWriter } from './helpers/stalledWriter.js';
import { createFakeClock } from './helpers/fakeClock.js';
import { SchedulerService } from '../services/scheduler/SchedulerService.js';
import { WorkflowTriggerSource } from '../services/scheduler/workflowTriggerSource.js';
import { DEFAULT_SCHEDULED_TASK_SETTINGS } from '../services/scheduler/tasks/taskPolicy.js';
import { formatZonedIso } from '../services/scheduler/schedule.js';

const SETTINGS = { ...DEFAULT_SCHEDULED_TASK_SETTINGS, staggerMinutes: 0 };
const T0 = Date.parse('2026-10-23T08:00:00Z');
const HOUR = 3_600_000;

function task(
  scheduleInput,
  { now = T0, id = 'st-00000000-0000-4000-8000-000000000001', settings = SETTINGS } = {}
) {
  return newTaskDocument(
    {
      name: 'Digest',
      instructions: 'Summarize since {{last_successful_run_at}} at {{run_time}}',
      appId: 'chat',
      schedule: normalizeSchedule(scheduleInput, { now, timezone: 'UTC' }),
      notify: 'always'
    },
    {
      id,
      ownerId: 'user-1',
      owner: { userId: 'user-1', groups: ['users'] },
      now,
      staggerMinutes: settings.staggerMinutes
    }
  );
}

describe('planDueSlot', () => {
  it('does nothing before the slot', () => {
    const t = task({ type: 'daily', time: '09:00' });
    assert.equal(planDueSlot(t, { now: T0, settings: SETTINGS }), null);
  });

  it('queues the slot that is due and moves to the next one', () => {
    const t = task({ type: 'daily', time: '09:00' });
    const plan = planDueSlot(t, { now: T0 + HOUR + 1000, settings: SETTINGS });
    assert.equal(plan.queued.trigger, 'schedule');
    assert.equal(plan.queued.scheduledFor, '2026-10-23T09:00:00.000Z');
    assert.equal(plan.task.activeRun.id, plan.queued.id);
    assert.equal(plan.task.nextSlotAt, '2026-10-24T09:00:00.000Z');
    assert.equal(plan.task.runNumber, 1);
    assert.equal(plan.task.scheduledRunCount, 1);
  });

  it('skips the slot while the previous run is still in flight', () => {
    const t = task({ type: 'daily', time: '09:00' });
    t.activeRun = { id: 'r-prev', status: 'running' };
    const plan = planDueSlot(t, { now: T0 + HOUR + 1000, settings: SETTINGS });
    assert.equal(plan.queued, null);
    assert.equal(plan.runs.length, 1);
    assert.equal(plan.runs[0].status, 'skipped');
    assert.equal(plan.runs[0].reason.code, 'PREVIOUS_RUN_ACTIVE');
    assert.equal(plan.task.activeRun.id, 'r-prev');
    assert.equal(plan.task.nextSlotAt, '2026-10-24T09:00:00.000Z');
  });

  it('catches up the latest missed slot inside the window and records the rest', () => {
    const t = task({ type: 'daily', time: '09:00' });
    // Down from before the 09:00 slot on day 1 until 10:00 on day 4.
    const now = Date.parse('2026-10-26T10:00:00Z');
    const plan = planDueSlot(t, { now, settings: SETTINGS });
    assert.equal(plan.queued.trigger, 'catch-up');
    assert.equal(plan.queued.scheduledFor, '2026-10-26T09:00:00.000Z');
    const skipped = plan.runs.filter(run => run.status === 'skipped');
    assert.equal(skipped.length, 1);
    assert.equal(skipped[0].reason.code, 'MISSED');
    assert.equal(skipped[0].missedSlots, 3);
    assert.equal(plan.task.nextSlotAt, '2026-10-27T09:00:00.000Z');
  });

  it('runs nothing when the latest missed slot is outside the window', () => {
    const t = task({ type: 'weekly', time: '09:00', days: [5] });
    const now = Date.parse('2026-10-26T10:00:00Z'); // the Friday 09:00 was three days ago
    const plan = planDueSlot(t, { now, settings: { ...SETTINGS, catchUpWindowHours: 24 } });
    assert.equal(plan.queued, null);
    assert.equal(plan.runs[0].reason.code, 'MISSED');
    assert.equal(plan.task.status, 'active');
    assert.equal(plan.task.nextSlotAt, '2026-10-30T09:00:00.000Z');
  });

  it('a one-time task missed outside the window completes', () => {
    const t = task({ type: 'once', at: '2026-10-23T09:00' });
    const plan = planDueSlot(t, { now: Date.parse('2026-10-25T09:00:00Z'), settings: SETTINGS });
    assert.equal(plan.queued, null);
    assert.equal(plan.task.status, 'completed');
    assert.equal(plan.task.statusReason.code, 'MISSED');
  });

  it('a one-time task missed inside the window runs once', () => {
    const t = task({ type: 'once', at: '2026-10-23T09:00' });
    const plan = planDueSlot(t, { now: Date.parse('2026-10-23T12:00:00Z'), settings: SETTINGS });
    assert.equal(plan.queued.trigger, 'catch-up');
    assert.equal(plan.task.nextRunAt, null);
  });

  it('applies the stagger to the start, not to the slot', () => {
    const staggered = { ...SETTINGS, staggerMinutes: 5 };
    const t = task({ type: 'daily', time: '09:00' }, { settings: staggered });
    const offset = Date.parse(t.nextRunAt) - Date.parse(t.nextSlotAt);
    assert.ok(offset >= 0 && offset < 5 * 60_000);
    // Due only once the staggered start has passed.
    const due = Date.parse(t.nextRunAt);
    if (offset > 0) assert.equal(planDueSlot(t, { now: due - 1, settings: staggered }), null);
    assert.ok(planDueSlot(t, { now: due, settings: staggered }).queued);
  });
});

describe('applyRunOutcome', () => {
  it('completes a one-time task after its run', () => {
    const t = task({ type: 'once', at: '2026-10-23T09:00' });
    const plan = planDueSlot(t, { now: Date.parse('2026-10-23T09:00:01Z'), settings: SETTINGS });
    const run = { ...plan.queued, status: 'succeeded', startedAt: '2026-10-23T09:00:02Z' };
    const next = applyRunOutcome(plan.task, run, { now: Date.now(), settings: SETTINGS });
    assert.equal(next.status, 'completed');
    assert.equal(next.statusReason.code, 'ONCE');
    assert.equal(next.activeRun, null);
    assert.equal(next.lastSuccessfulRunAt, '2026-10-23T09:00:02Z');
  });

  it('completes after max runs', () => {
    let t = task({ type: 'daily', time: '09:00', maxRuns: 1 });
    const plan = planDueSlot(t, { now: T0 + HOUR, settings: SETTINGS });
    assert.equal(plan.task.nextRunAt, null);
    t = applyRunOutcome(
      plan.task,
      { ...plan.queued, status: 'succeeded', startedAt: 'x' },
      {
        now: T0 + HOUR,
        settings: SETTINGS
      }
    );
    assert.equal(t.status, 'completed');
    assert.equal(t.statusReason.code, 'MAX_RUNS');
  });

  it('pauses after too many failures in a row, and a success resets the count', () => {
    let t = task({ type: 'daily', time: '09:00' });
    const fail = () => {
      const run = newRunDocument(t, { trigger: 'manual', status: 'queued', now: T0 });
      attachQueuedRun(t, run);
      t = applyRunOutcome(
        t,
        { ...run, status: 'failed', startedAt: 'x', reason: { message: 'boom' } },
        {
          now: T0,
          settings: SETTINGS
        }
      );
    };
    fail();
    fail();
    const ok = newRunDocument(t, { trigger: 'manual', status: 'queued', now: T0 });
    attachQueuedRun(t, ok);
    t = applyRunOutcome(
      t,
      { ...ok, status: 'succeeded', startedAt: 'x' },
      { now: T0, settings: SETTINGS }
    );
    assert.equal(t.consecutiveFailures, 0);
    fail();
    fail();
    fail();
    assert.equal(t.status, 'paused');
    assert.equal(t.statusReason.code, 'TOO_MANY_FAILURES');
    assert.equal(t.nextRunAt, null);
  });

  it('notifies according to the task setting', () => {
    const t = task({ type: 'manual' });
    t.notify = 'failure';
    const run = {
      ...newRunDocument(t, { trigger: 'manual', status: 'queued', now: T0 }),
      startedAt: 'x'
    };
    applyRunOutcome(t, { ...run, status: 'succeeded' }, { now: T0, settings: SETTINGS });
    assert.equal(t.unseenRuns.length, 0);
    applyRunOutcome(t, { ...run, id: 'r-2', status: 'failed' }, { now: T0, settings: SETTINGS });
    assert.equal(t.unseenRuns.length, 1);
  });
});

describe('run-context variables', () => {
  it('fills the known variables and leaves app variables alone', () => {
    const t = task({ type: 'manual' });
    t.schedule.timezone = 'Europe/Berlin';
    const run = { runNumber: 3, trigger: 'manual', scheduledFor: '2026-10-23T07:00:00Z' };
    const values = runContextVariables(t, run, {
      now: Date.parse('2026-10-23T07:00:00Z'),
      format: formatZonedIso
    });
    const text = resolveRunContext(
      'Run {{run_number}} at {{run_time}} since {{last_successful_run_at}} for {{topic}}',
      values
    );
    assert.equal(text, 'Run 3 at 2026-10-23T09:00:00+02:00 since never for {{topic}}');
  });
});

// ── the source over a real store, handing runs to the run executor ──────────

let baseDir;
let provider;
let repository;

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-scheduled-tasks-'));
  provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  repository = new ScheduledTaskRepository({
    documents: provider.documents,
    locks: provider.locks
  });
});

after(async () => {
  await provider.shutdown?.();
  await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

const SEAL_KEY = '56'.repeat(32);

/**
 * The claim of the executor without the principal checks (`claim.js` has its
 * own tests): plan, take the place, create the epoch.
 */
async function bareClaim(runId, { workerId, reason, store, admit }) {
  const planned = await store.planClaim(runId, { reason, workerId });
  if (!planned.ok) return { ok: false, code: planned.code };
  const { plan } = planned;
  const principal = { id: plan.head.principalRef.id, groups: plan.head.principalRef.groups };
  const admitted = await admit({ plan, head: plan.head, principal });
  if (!admitted.ok) return { ok: false, code: admitted.code, retry: true };
  const claimed = await store.claim(plan);
  if (!claimed.ok) return { ok: false, code: claimed.code, lost: true };
  return { ok: true, handle: claimed.handle, head: plan.head, principal };
}

/**
 * A run executor over the same store; its host counts executions (the model
 * calls of a run) and ends the run document the way a run does.
 */
function testExecutor({ workerId = 'boot1:0:101', platform = {}, endTask = false } = {}) {
  const executed = [];
  const submitted = [];
  const host = {
    async execute({ head }) {
      executed.push(head.recipe.taskRunId);
      const at = Date.now();
      const ended = await repository.mutateRun(head.recipe.taskId, head.recipe.taskRunId, stored =>
        stored.status === 'queued'
          ? {
              ...stored,
              status: 'succeeded',
              startedAt: new Date(at).toISOString(),
              finishedAt: new Date(at).toISOString()
            }
          : null
      );
      // `endTask`: the end reaches the task as well, as at the end of a real run.
      if (endTask && ended) {
        await repository.mutateTask(head.recipe.taskId, stored =>
          applyRunOutcome(stored, ended, { now: at, settings: SETTINGS })
        );
      }
      return { state: 'done', code: 'DONE' };
    }
  };
  const executor = new RunExecutor({
    store: new JobStore({
      documents: provider.documents,
      seal: createJobSeal({ keySource: () => SEAL_KEY }),
      onIntegrity: () => {}
    }),
    admission: new Admission({ store: new AdmissionStore({ documents: provider.documents }) }),
    recipeFor: () => host,
    workerId,
    platform: () => platform,
    claim: bareClaim,
    groundOf: async () => null,
    bus: { publish: () => true, subscribe: () => () => {}, request: async () => null }
  });
  const submit = executor.submit.bind(executor);
  executor.submit = async (spec, options) => {
    submitted.push(spec);
    return submit(spec, options);
  };
  return { executor, executed, submitted };
}

const executors = [];
afterEach(async () => {
  for (const executor of executors.splice(0)) await executor.shutdown({ graceMs: 50 });
});

function source(executor, { repo = repository } = {}) {
  executors.push(executor);
  return new ScheduledTaskSource({
    repository: () => repo,
    executor: () => executor,
    policy: () => ({ configured: true, settings: SETTINGS, platform: {} })
  });
}

/** Let the executors finish what they claimed and ran (no timer), then check. */
async function until(check, what) {
  for (let round = 0; round < 5; round += 1) {
    await Promise.all(executors.map(executor => executor.idle()));
    if (await check()) return;
  }
  assert.fail(`expected ${what}`);
}

let counter = 0;
function freshId() {
  counter += 1;
  return `st-00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
}

describe('ScheduledTaskSource', () => {
  it('sweeps the taken webhook calls also while scheduled tasks are off', async () => {
    const swept = [];
    const src = new ScheduledTaskSource({
      policy: () => ({ configured: false, settings: SETTINGS, platform: {} }),
      sweepNonces: async now => swept.push(now)
    });
    await src.runDue({ now: T0 });
    await src.runDue({ now: T0 + 60_000 });
    await src.runDue({ now: T0 + HOUR });
    assert.deepEqual(swept, [T0, T0 + HOUR]);
  });

  it('claims a due slot exactly once, even when two ticks race', async () => {
    const t = task({ type: 'daily', time: '09:00' }, { id: freshId() });
    await repository.createTask(t);
    const { executor, executed, submitted } = testExecutor();
    const src = source(executor);
    await src.rebuild({ now: T0, reason: 'owner' });
    const now = T0 + HOUR + 1000;
    await Promise.all([src.runDue({ now }), src.runDue({ now })]);
    assert.equal(submitted.filter(spec => spec.recipe.taskId === t.id).length, 1);
    const { items } = await repository.listRuns(t.id);
    assert.equal(items.length, 1);
    await until(() => executed.length === 1, 'the run');
    const stored = await repository.getTask(t.id);
    assert.equal(stored.nextSlotAt, '2026-10-24T09:00:00.000Z');
  });

  it("submits the run with the groups of the task's owner, which can lower the owner's cap", async () => {
    // A claimed slot.
    const claimed = task({ type: 'daily', time: '09:00' }, { id: freshId() });
    claimed.owner = { ...claimed.owner, groups: ['interns', 'users'] };
    await repository.createTask(claimed);
    // A run queued before (run-now, or one whose submit did not get through).
    const queued = task({ type: 'daily', time: '09:00' }, { id: freshId() });
    queued.owner = { ...queued.owner, groups: ['researchers'] };
    const run = newRunDocument(queued, { trigger: 'manual', status: 'queued', now: T0 });
    attachQueuedRun(queued, run);
    await repository.createTask(queued);
    await repository.putRun(run);

    const { executor, submitted } = testExecutor();
    const src = source(executor);
    await src.rebuild({ now: T0, reason: 'owner' });
    await src.runDue({ now: T0 + HOUR + 1000 });

    const specOf = taskId => submitted.find(spec => spec.recipe.taskId === taskId);
    assert.deepEqual(specOf(claimed.id)?.principalRef.groups, ['interns', 'users'], 'the slot');
    assert.deepEqual(specOf(queued.id)?.principalRef.groups, ['researchers'], 'the queued run');
    assert.equal(specOf(queued.id)?.recipe.taskRunId, run.id);
    assert.equal(specOf(queued.id)?.runId, run.jobRunId);
    assert.equal(specOf(queued.id)?.origin, 'schedule');
  });

  it('a second source (another owner after failover) does not plan the same slot again', async () => {
    const t = task({ type: 'daily', time: '09:00' }, { id: freshId() });
    await repository.createTask(t);
    const now = T0 + HOUR + 1000;
    const firstExecutor = testExecutor();
    const first = source(firstExecutor.executor);
    await first.rebuild({ now: T0, reason: 'owner' });
    await first.runDue({ now });
    const second = testExecutor({ workerId: 'boot1:1:102' });
    const next = source(second.executor);
    await next.rebuild({ now, reason: 'owner' });
    await next.runDue({ now });
    const { items } = await repository.listRuns(t.id);
    assert.equal(items.length, 1);
    const ofThisRun = () =>
      [...firstExecutor.executed, ...second.executed].filter(id => id === items[0].id).length;
    await until(() => ofThisRun() === 1, 'one execution');
  });

  /**
   * A due-finder whose plan stalls 20 s inside `mutateTask` on the fake clock,
   * after its compare, and whose task write then lands anyway.
   */
  function stalledDueFinder(t, clock, executor) {
    let armed = false;
    const stall = stalledWriter({
      at: 'mutateTask',
      clock,
      match: info => armed && info.taskId === t.id
    });
    // The stalled due-finder's conditional write passed its compare before the
    // stall and lands after the other one's (the hole of an advisory lease the
    // other side took over): its documents ignore an etag string. A create
    // (`etag: null`) is decided by the file system at the write, stall or not.
    const stalledDocuments = Object.create(provider.documents);
    stalledDocuments.put = (namespace, key, data, options = {}) => {
      if (typeof options.etag !== 'string') {
        return provider.documents.put(namespace, key, data, options);
      }
      const { etag: _etag, ...rest } = options;
      return provider.documents.put(namespace, key, data, rest);
    };
    const stalledRepository = new ScheduledTaskRepository({
      documents: stalledDocuments,
      locks: { withLock: (_key, fn) => fn() }
    });
    const mutate = stalledRepository.mutateTask.bind(stalledRepository);
    stalledRepository.mutateTask = (taskId, fn) =>
      mutate(taskId, async stored => {
        const next = await fn(stored);
        await stall.pause('mutateTask', { taskId });
        return next;
      });
    return {
      stall,
      source: source(executor, { repo: stalledRepository }),
      arm: () => {
        armed = true;
      }
    };
  }

  it('two due-finders that plan the same slot (one stalled 20 s inside mutateTask) run it once', async () => {
    const t = task({ type: 'daily', time: '09:00' }, { id: freshId() });
    await repository.createTask(t);
    const clock = createFakeClock({ start: T0 + HOUR + 1000 });
    const first = testExecutor();
    const second = testExecutor({ workerId: 'boot1:1:102' });
    const { stall, source: stalled, arm } = stalledDueFinder(t, clock, first.executor);
    const other = source(second.executor);
    await stalled.rebuild({ now: clock.now(), reason: 'owner' });
    await other.rebuild({ now: clock.now(), reason: 'owner' });
    arm();
    const stalledTick = stalled.runDue({ now: clock.now() });
    await stall.reached;
    await other.runDue({ now: clock.now() });
    stall.release();
    await stalledTick;
    const { items } = await repository.listRuns(t.id);
    assert.equal(items.length, 1, 'the task history shows one run');
    const executed = () =>
      [...first.executed, ...second.executed].filter(id => id === items[0].id).length;
    await until(
      async () => (await first.executor.store.read(items[0].jobRunId)).state === 'done',
      'the job to end'
    );
    assert.equal(executed(), 1, 'the counter is 1');
    assert.equal(
      (await first.executor.store.read(items[0].jobRunId)).latestEpoch,
      1,
      'one job, claimed once'
    );
    const submittedForSlot = [...first.submitted, ...second.submitted].filter(
      spec => spec.recipe.taskRunId === items[0].id
    );
    assert.equal(submittedForSlot.length, 2, 'both due-finders submitted it');
    assert.equal(new Set(submittedForSlot.map(spec => spec.runId)).size, 1, 'as one job');
    const run = await repository.getRun(t.id, items[0].id);
    assert.equal(run.status, 'succeeded', 'the run ended as it ran');
    assert.equal(run.chatId, items[0].chatId, 'with the chat of the one plan');
  });

  it('a stalled due-finder that resumes after the run ended overwrites nothing of it', async () => {
    const t = task({ type: 'daily', time: '09:00' }, { id: freshId() });
    await repository.createTask(t);
    const clock = createFakeClock({ start: T0 + HOUR + 1000 });
    const first = testExecutor({ endTask: true });
    const second = testExecutor({ workerId: 'boot1:1:102', endTask: true });
    const { stall, source: stalled, arm } = stalledDueFinder(t, clock, first.executor);
    const other = source(second.executor);
    await stalled.rebuild({ now: clock.now(), reason: 'owner' });
    await other.rebuild({ now: clock.now(), reason: 'owner' });
    arm();
    const stalledTick = stalled.runDue({ now: clock.now() });
    await stall.reached;
    await other.runDue({ now: clock.now() });
    const [planned] = (await repository.listRuns(t.id)).items;
    await until(
      async () => (await repository.getRun(t.id, planned.id)).status === 'succeeded',
      'the run to end before the stalled due-finder resumes'
    );
    const ended = await repository.getRun(t.id, planned.id);
    assert.equal((await repository.getTask(t.id)).activeRun, null);

    stall.release();
    await stalledTick;
    await until(async () => true, 'the stalled submit to settle');
    assert.deepEqual(
      await repository.getRun(t.id, planned.id),
      ended,
      'the run keeps its chat, its start and its end'
    );
    // The stalled plan's task write landed: the task points at the ended run.
    assert.equal((await repository.getTask(t.id)).activeRun?.id, planned.id);
    // The next tick releases the task from it with the run's own end.
    await other.refresh(t.id);
    await other.runDue({ now: clock.now() });
    const stored = await repository.getTask(t.id);
    assert.equal(stored.activeRun, null);
    assert.equal(stored.lastRun.id, planned.id);
    assert.equal(stored.lastRun.status, 'succeeded');
    assert.equal(
      [...first.executed, ...second.executed].filter(id => id === planned.id).length,
      1,
      'executed once'
    );
    assert.equal((await repository.listRuns(t.id)).items.length, 1);
  });

  it('closes a run the runner of an earlier version left running, at the first start', async () => {
    const t = task({ type: 'daily', time: '09:00' }, { id: freshId() });
    const run = newRunDocument(t, { trigger: 'manual', status: 'queued', now: T0 });
    delete run.jobRunId; // written by the runner before the run executor
    attachQueuedRun(t, run);
    t.activeRun.status = 'running';
    await repository.createTask(t);
    await repository.putRun({
      ...run,
      status: 'running',
      startedAt: new Date(T0).toISOString(),
      execution: { token: 'old-worker', leaseUntil: new Date(T0 + 60_000).toISOString() }
    });
    const { executor, submitted } = testExecutor();
    const src = source(executor);
    await src.rebuild({ now: T0 + 1000, reason: 'owner' });
    const stored = await repository.getTask(t.id);
    assert.equal(stored.activeRun, null);
    assert.equal(stored.lastRun.status, 'failed');
    const storedRun = await repository.getRun(t.id, run.id);
    assert.equal(storedRun.reason.code, 'INTERRUPTED');
    assert.equal(storedRun.execution, undefined);
    await src.runDue({ now: T0 + 2000 });
    assert.deepEqual(submitted, [], 'nothing starts twice');
  });

  it('leaves a run alone while its job runs elsewhere, and closes it once the job ended', async () => {
    const t = task({ type: 'daily', time: '09:00' }, { id: freshId() });
    const run = newRunDocument(t, { trigger: 'manual', status: 'queued', now: T0 });
    attachQueuedRun(t, run);
    await repository.createTask(t);
    await repository.putRun(run);
    const { executor } = testExecutor();
    // Another process holds the job.
    await executor.submit(scheduledRunSpec(t, run), { poke: false });
    const planned = await executor.store.planClaim(run.jobRunId, {
      reason: 'start',
      workerId: 'boot1:7:777'
    });
    const claimed = await executor.store.claim(planned.plan);
    await repository.mutateRun(t.id, run.id, stored => ({ ...stored, status: 'running' }));
    await repository.mutateTask(t.id, stored => {
      stored.activeRun.status = 'running';
      return stored;
    });
    const src = source(executor);
    await src.rebuild({ now: T0 + 1000, reason: 'owner' });
    assert.equal((await repository.getRun(t.id, run.id)).status, 'running');
    assert.equal((await repository.getTask(t.id)).activeRun.id, run.id);

    // The process that held it settled the job and died before it wrote the run.
    await executor.store.transition(claimed.handle, 'finish', {
      state: 'failed',
      endState: { code: 'INTERRUPTED' }
    });
    await src.rebuild({ now: T0 + 120_000, reason: 'periodic' });
    const recovered = await repository.getRun(t.id, run.id);
    assert.equal(recovered.status, 'failed');
    assert.equal(recovered.reason.code, 'INTERRUPTED');
    assert.equal((await repository.getTask(t.id)).activeRun, null);
  });

  it('releases a task whose running run has no document at all', async () => {
    const t = task({ type: 'daily', time: '09:00' }, { id: freshId() });
    const run = newRunDocument(t, { trigger: 'manual', status: 'queued', now: T0 });
    attachQueuedRun(t, run);
    t.activeRun.status = 'running';
    await repository.createTask(t);
    // The run document was never written, or was deleted out of band.
    const { executor } = testExecutor();
    const src = source(executor);
    await src.rebuild({ now: T0 + 1000, reason: 'periodic' });
    const stored = await repository.getTask(t.id);
    assert.equal(stored.activeRun, null);
    assert.equal(stored.lastRun.status, 'failed');
  });

  it("leaves a queued run without its document alone at the first rebuild ('Run now' in between)", async () => {
    const t = task({ type: 'daily', time: '09:00' }, { id: freshId() });
    const run = newRunDocument(t, { trigger: 'manual', status: 'queued', now: T0 });
    attachQueuedRun(t, run);
    // 'Run now' stored the task; its run document is not written yet.
    await repository.createTask(t);
    const { executor, executed } = testExecutor();
    const src = source(executor);
    await src.rebuild({ now: T0 + 1000, reason: 'periodic' });
    let stored = await repository.getTask(t.id);
    assert.equal(stored.activeRun?.id, run.id, 'not released at the first sighting');
    assert.equal(stored.lastRun?.status ?? null, null);
    // The run document arrives; the run executes as asked.
    await repository.putRun(run);
    await src.rebuild({ now: T0 + 2000, reason: 'periodic' });
    await src.runDue({ now: T0 + 2000 });
    await until(() => executed.includes(run.id), 'the run');
    assert.equal((await repository.getRun(t.id, run.id)).status, 'succeeded');
  });

  it('releases a queued run whose document never came at the second rebuild', async () => {
    const t = task({ type: 'daily', time: '09:00' }, { id: freshId() });
    const run = newRunDocument(t, { trigger: 'manual', status: 'queued', now: T0 });
    attachQueuedRun(t, run);
    await repository.createTask(t);
    const { executor } = testExecutor();
    const src = source(executor);
    await src.rebuild({ now: T0 + 1000, reason: 'periodic' });
    assert.equal((await repository.getTask(t.id)).activeRun?.id, run.id);
    await src.rebuild({ now: T0 + 600_000, reason: 'periodic' });
    const stored = await repository.getTask(t.id);
    assert.equal(stored.activeRun, null);
    assert.equal(stored.lastRun.status, 'failed');
  });

  it('a failed read of the job leaves a running run alone at a rebuild', async () => {
    const t = task({ type: 'daily', time: '09:00' }, { id: freshId() });
    const run = newRunDocument(t, { trigger: 'manual', status: 'queued', now: T0 });
    attachQueuedRun(t, run);
    t.activeRun.status = 'running';
    await repository.createTask(t);
    await repository.putRun({ ...run, status: 'running', startedAt: new Date(T0).toISOString() });
    const { executor } = testExecutor();
    const read = executor.store.read.bind(executor.store);
    executor.store.read = async runId => {
      if (runId === run.jobRunId) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      return read(runId);
    };
    const src = source(executor);
    await src.rebuild({ now: T0 + 1000, reason: 'periodic' });
    assert.equal((await repository.getRun(t.id, run.id)).status, 'running');
    assert.equal((await repository.getTask(t.id)).activeRun.status, 'running');
    // Readable again, and the job is not there: the run is closed as interrupted.
    executor.store.read = read;
    await src.rebuild({ now: T0 + 2000, reason: 'periodic' });
    const closed = await repository.getRun(t.id, run.id);
    assert.equal(closed.status, 'failed');
    assert.equal(closed.reason.code, 'INTERRUPTED');
  });

  it('catches up after a restart: one run for the latest missed slot', async () => {
    const t = task({ type: 'daily', time: '09:00' }, { id: freshId() });
    await repository.createTask(t);
    const { executor, submitted } = testExecutor();
    const src = source(executor);
    const now = Date.parse('2026-10-25T09:30:00Z');
    await src.rebuild({ now, reason: 'owner' });
    await src.runDue({ now });
    const { items } = await repository.listRuns(t.id);
    const runs = items.filter(run => run.trigger === 'catch-up');
    const skipped = items.filter(run => run.status === 'skipped');
    assert.equal(runs.length, 1);
    assert.equal(runs[0].scheduledFor, '2026-10-25T09:00:00.000Z');
    assert.equal(skipped[0].missedSlots, 2);
    assert.equal(submitted.filter(spec => spec.recipe.taskId === t.id).length, 1);
  });

  it('over the owner’s quota the slot is skipped with RUN_QUEUE_FULL, and the task moves on', async () => {
    const t = task({ type: 'daily', time: '09:00' }, { id: freshId() });
    await repository.createTask(t);
    const { executor, executed } = testExecutor({ platform: { runs: { maxQueuedPerUser: 1 } } });
    // The owner has a run in the queue already.
    await executor.admission.reserve('user-1', {
      runId: 'other-run',
      kind: 'scheduled',
      origin: 'schedule',
      pool: 'unattended'
    });
    const src = source(executor);
    await src.rebuild({ now: T0, reason: 'owner' });
    await src.runDue({ now: T0 + HOUR + 1000 });
    const { items } = await repository.listRuns(t.id);
    assert.equal(items.length, 1);
    assert.equal(items[0].status, 'cancelled');
    assert.equal(items[0].reason.code, 'RUN_QUEUE_FULL');
    const stored = await repository.getTask(t.id);
    assert.equal(stored.activeRun, null);
    assert.equal(stored.nextSlotAt, '2026-10-24T09:00:00.000Z');
    assert.ok(!executed.includes(items[0].id), 'it never ran');
  });

  it('lists runs newest first', async () => {
    const t = task({ type: 'manual' }, { id: freshId() });
    await repository.createTask(t);
    for (let i = 0; i < 3; i++) {
      await repository.putRun(
        newRunDocument(t, { trigger: 'manual', status: 'succeeded', now: T0 + i * 1000 })
      );
    }
    const { items } = await repository.listRuns(t.id, { limit: 2 });
    assert.equal(items.length, 2);
    assert.ok(Date.parse(items[0].queuedAt) > Date.parse(items[1].queuedAt));
  });
});

describe('SchedulerService', () => {
  it('only the lock owner ticks its sources', async () => {
    let owner = false;
    const calls = [];
    const scheduler = new SchedulerService({ isOwner: () => owner, now: () => T0 });
    scheduler.registerSource({
      id: 'probe',
      rebuild: async ({ reason }) => calls.push(`rebuild:${reason}`),
      runDue: async () => calls.push('runDue'),
      clear: () => calls.push('clear')
    });
    await scheduler.tick();
    assert.deepEqual(calls, []);
    owner = true;
    await scheduler.tick();
    await scheduler.tick();
    assert.deepEqual(calls, ['rebuild:owner', 'runDue', 'runDue']);
    owner = false;
    await scheduler.tick();
    assert.deepEqual(calls.slice(-1), ['clear']);
  });

  it('retries a failed ownership rebuild as `owner`, so recovery still runs', async () => {
    const reasons = [];
    let failures = 1;
    const scheduler = new SchedulerService({ isOwner: () => true, now: () => T0 });
    scheduler.registerSource({
      id: 'flaky',
      rebuild: async ({ reason }) => {
        reasons.push(reason);
        if (failures-- > 0) throw new Error('storage briefly unavailable');
      },
      runDue: async () => {}
    });
    await scheduler.tick();
    await scheduler.tick();
    await scheduler.tick();
    // The recovery a new owner owes is not downgraded to a periodic rebuild,
    // and once it succeeded it is not repeated.
    assert.deepEqual(reasons, ['owner', 'owner']);
  });
});

describe('WorkflowTriggerSource', () => {
  it('fires a due schedule trigger once and follows config edits without a restart', async () => {
    let workflows = [
      {
        id: 'wf',
        triggers: [{ id: 'daily', type: 'schedule', cron: '0 9 * * *', timezone: 'UTC' }]
      }
    ];
    let etag = 'v1';
    const fired = [];
    const src = new WorkflowTriggerSource({
      getWorkflows: () => ({ data: workflows, etag }),
      fire: async (workflowId, trigger) => fired.push(`${workflowId}:${trigger.id}`),
      isEnabled: () => true
    });
    await src.rebuild({ now: T0 });
    assert.equal(src.describe()[0].nextRun, '2026-10-23T09:00:00.000Z');
    await src.runDue({ now: T0 + HOUR + 1000 });
    await src.runDue({ now: T0 + HOUR + 2000 });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fired, ['wf:daily']);
    // An edit: a second trigger, picked up on the next tick.
    workflows = [
      {
        id: 'wf',
        triggers: [
          { id: 'daily', type: 'schedule', cron: '0 9 * * *', timezone: 'UTC' },
          { id: 'noon', type: 'schedule', cron: '0 12 * * *', timezone: 'UTC' }
        ]
      }
    ];
    etag = 'v2';
    await src.runDue({ now: T0 + 4 * HOUR + 1000 });
    await new Promise(resolve => setImmediate(resolve));
    // Noon was computed from the edit, after 12:00 — it runs tomorrow.
    assert.deepEqual(fired, ['wf:daily']);
    assert.equal(src.describe().length, 2);
    // Removing the workflow removes its triggers.
    workflows = [];
    etag = 'v3';
    await src.runDue({ now: T0 + 5 * HOUR });
    assert.equal(src.describe().length, 0);
  });

  it('skips a slot found long after its time instead of firing late', async () => {
    const fired = [];
    const src = new WorkflowTriggerSource({
      getWorkflows: () => ({
        data: [{ id: 'wf', triggers: [{ id: 't', type: 'schedule', cron: '0 9 * * *' }] }],
        etag: 'x'
      }),
      fire: async () => fired.push('x'),
      isEnabled: () => true
    });
    await src.rebuild({ now: T0 });
    await src.runDue({ now: T0 + 3 * HOUR });
    assert.deepEqual(fired, []);
    assert.equal(src.describe()[0].nextRun, '2026-10-24T09:00:00.000Z');
  });

  it('asks on every tick whether triggers held during a pause can fire (a resume on another server)', async () => {
    let checks = 0;
    let enabled = true;
    const src = new WorkflowTriggerSource({
      getWorkflows: () => ({ data: [], etag: 'x' }),
      fire: async () => {},
      isEnabled: () => enabled,
      fireHeld: async () => {
        checks += 1;
        if (checks === 2) throw new Error('storage down');
        return 0;
      }
    });
    await src.rebuild({ now: T0 });
    await src.runDue({ now: T0 });
    await src.runDue({ now: T0 + 1000 });
    await src.runDue({ now: T0 + 2000 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(checks, 3, 'once per tick; a failure does not stop the next tick');
    enabled = false;
    await src.runDue({ now: T0 + 3000 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(checks, 3, 'not while workflows are switched off');
  });
});
