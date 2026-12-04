// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A scheduled run end to end on the run executor: the registered host of a
 * scheduled run (`recipes.createScheduledTaskHost`, with a scripted chat
 * service in place of a provider), the real `executeTaskRun`, the task
 * service and the due-finder (`taskSource.js`).
 *
 * - A run whose tool needs approval waits as a job that holds no slot; once
 *   approved, the due-finder hands it over, the job is woken under its next
 *   epoch, the approved tool runs exactly once and the run ends `succeeded`.
 * - A rejected approval ends the waiting job and removes the owner's entry.
 * - `outcomeOfTaskRun`: how a run's end becomes the job's.
 * - The executor's abort reaches the run: the shutdown and the end of a
 *   pause's drain time (`PARKED`) end it as failed and interrupted, a stop
 *   request as cancelled; a run that can be continued is put back instead
 *   (no end of its own).
 * - A pause without drain time while a claimed run has not started its turn:
 *   the run goes back to the queue with its attempt kept, and the resume runs it.
 * - 'Run now' over the owner's quota: `429 RUN_QUEUE_FULL` as problem+json,
 *   and the run leaves no trace (no history entry, no active run, the run
 *   number unchanged).
 *
 * Run: node --test server/tests/run/jobs/scheduledHost.test.js
 */
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runHandler } from '../../helpers/runHandler.js';

const harness = await import('../../helpers/scheduledTaskHarness.js');
const { openaiText } = await import('../../loop/helpers/llmFixtures.js');
const { default: registerRoutes } = await import('../../../routes/scheduledTasks.js');
const tasks = await import('../../../services/scheduler/tasks/taskService.js');
const { executeTaskRun } = await import('../../../services/scheduler/tasks/taskExecution.js');
const { getScheduledTaskRepository } =
  await import('../../../services/scheduler/tasks/ScheduledTaskRepository.js');
const { ScheduledTaskSource } = await import('../../../services/scheduler/tasks/taskSource.js');
const { getStorage } = await import('../../../storage/bootstrap.js');
const { JobStore } = await import('../../../services/run/jobs/JobStore.js');
const { createJobSeal } = await import('../../../services/run/jobs/jobSeal.js');
const { Admission, AdmissionStore } = await import('../../../services/run/jobs/admission.js');
const { RunAbort, RunExecutor, setRunExecutorForTests } =
  await import('../../../services/run/jobs/RunExecutor.js');
const {
  createScheduledTaskHost,
  outcomeOfTaskRun,
  registerRecipe,
  scheduledRunSpec,
  SCHEDULED_TASK_SOURCE
} = await import('../../../services/run/jobs/recipes.js');
const { pauseUnattended, resumeUnattended } =
  await import('../../../services/run/unattendedPause.js');

const { principal, scriptedChatService, taskInput, toolCall, cleanup, setPlatform } = harness;

let executor;
let source;
let unregisterHost;
/** The scripted chat service the host's next run talks to. */
let current = null;

before(async () => {
  await harness.setupHarness();
  const documents = getStorage().documents;
  executor = new RunExecutor({
    store: new JobStore({
      documents,
      seal: createJobSeal({ keySource: () => '5a'.repeat(32) }),
      onIntegrity: () => {}
    }),
    admission: new Admission({ store: new AdmissionStore({ documents }) }),
    workerId: 'bootsh:0:5100',
    claimOptions: { documents },
    groundOf: async () => null,
    bus: { publish: () => true, subscribe: () => () => {}, request: async () => null }
  });
  // The executor reads its host from the registry, as in the product.
  unregisterHost = registerRecipe(
    SCHEDULED_TASK_SOURCE,
    createScheduledTaskHost({ deps: () => current?.deps || {} })
  );
  setRunExecutorForTests(executor);
  source = new ScheduledTaskSource({ executor: () => executor });
});

after(async () => {
  setRunExecutorForTests(null);
  unregisterHost?.();
  await executor?.shutdown({ graceMs: 50 });
  await harness.teardownHarness();
});

afterEach(() => {
  setPlatform();
  current = null;
});

const ada = () => principal({ id: 'user-ada', name: 'Ada' });
const entriesOf = async ownerId =>
  (await executor.admission.quotaOf(ownerId)).entries.map(entry => [entry.runId, entry.state]);
const slots = async () => (await executor.admission.poolOf('unattended')).slots;

/** Let the due-finder hand over what is queued, and the executor finish it. */
async function tick() {
  const now = Date.now();
  await source.rebuild({ now, reason: 'owner' });
  await source.runDue({ now });
  await executor.idle();
}

describe('a scheduled run that asks for approval, on the run executor', () => {
  it('waits holding no slot; approved, it is woken once and the tool runs exactly once', async () => {
    const user = ada();
    const task = await tasks.createTask(user, taskInput());
    current = scriptedChatService([toolCall('dangerous')]);
    const queued = await tasks.requestRun(user, task.id);
    await executor.idle();
    const first = current;

    let job = await executor.store.read(queued.jobRunId);
    assert.equal(job.state, 'waiting', 'awaiting_approval is a wait, not an end');
    assert.equal(job.latestEpoch, 1);
    assert.deepEqual(await slots(), [], 'a waiting run holds no slot');
    assert.deepEqual(await entriesOf(task.ownerId), [[queued.jobRunId, 'waiting']]);
    let run = await tasks.getRun(user, task.id, queued.id);
    assert.equal(run.status, 'awaiting_approval');
    assert.deepEqual(first.ran, [], 'nothing ran before the approval');

    current = scriptedChatService([toolCall('dangerous'), openaiText(['Done.'])]);
    const answered = await tasks.answerApproval(user, task.id, queued.id, { decision: 'approve' });
    assert.equal(answered.status, 'queued');
    // The due-finder hands the approved run over: its job is woken.
    await tick();
    job = await executor.store.read(queued.jobRunId);
    assert.equal(job.state, 'done');
    assert.equal(job.latestEpoch, 2, 'woken under the next epoch');
    run = await tasks.getRun(user, task.id, queued.id);
    assert.equal(run.status, 'succeeded');
    assert.deepEqual(current.ran, ['dangerous'], 'the approved tool ran once');
    assert.deepEqual(await entriesOf(task.ownerId), []);
    assert.deepEqual(await slots(), []);
    const stored = await getScheduledTaskRepository().getTask(task.id);
    assert.equal(stored.activeRun, null);
    assert.equal(stored.lastRun.status, 'succeeded');

    // A second hand-over (another tick, a failover) changes nothing.
    await tick();
    assert.deepEqual(current.ran, ['dangerous']);
    assert.equal((await executor.store.read(queued.jobRunId)).latestEpoch, 2);
    await cleanup(user);
  });

  it('rejected, the waiting job is cancelled and the owner’s entry removed', async () => {
    const user = ada();
    const task = await tasks.createTask(user, taskInput());
    current = scriptedChatService([toolCall('dangerous')]);
    const queued = await tasks.requestRun(user, task.id);
    await executor.idle();
    assert.equal((await executor.store.read(queued.jobRunId)).state, 'waiting');

    const rejected = await tasks.answerApproval(user, task.id, queued.id, { decision: 'reject' });
    assert.equal(rejected.status, 'cancelled');
    assert.equal(rejected.reason.code, 'APPROVAL_REJECTED');
    const job = await executor.store.read(queued.jobRunId);
    assert.equal(job.state, 'cancelled');
    assert.equal(job.latest.endState.code, 'APPROVAL_REJECTED');
    assert.deepEqual(await entriesOf(task.ownerId), []);
    await tick();
    assert.deepEqual(current.ran, [], 'the tool never ran');
    assert.equal((await getScheduledTaskRepository().getTask(task.id)).activeRun, null);
    await cleanup(user);
  });
});

describe('a run that waited longer than the owner age, approved after a sign-in', () => {
  const DAY = 24 * 60 * 60 * 1000;

  it('is woken with the owner of the task as it is now: it runs, and the task stays active', async () => {
    const user = ada();
    const task = await tasks.createTask(user, taskInput());
    current = scriptedChatService([toolCall('dangerous')]);
    const queued = await tasks.requestRun(user, task.id);
    await executor.idle();
    assert.equal((await executor.store.read(queued.jobRunId)).state, 'waiting');

    // 31 days later the owner signs in (the task's snapshot is refreshed, not
    // the job) and approves.
    const later = Date.now() + 31 * DAY;
    const realNow = executor.now;
    executor.now = () => later;
    try {
      const repository = getScheduledTaskRepository();
      await repository.mutateTask(task.id, stored => ({
        ...stored,
        owner: { ...stored.owner, capturedAt: new Date(later).toISOString() }
      }));
      current = scriptedChatService([toolCall('dangerous'), openaiText(['Done.'])]);
      await tasks.answerApproval(user, task.id, queued.id, { decision: 'approve' });
      await tick();
      const job = await executor.store.read(queued.jobRunId);
      assert.equal(job.state, 'done', 'not paused for the age of the submit-time snapshot');
      assert.equal((await tasks.getRun(user, task.id, queued.id)).status, 'succeeded');
      const stored = await repository.getTask(task.id);
      assert.equal(stored.status, 'active');
    } finally {
      executor.now = realNow;
    }
    await cleanup(user);
  });

  it('a queued run held past the owner age is claimed by the pump with the task’s owner as it is now', async () => {
    const user = ada();
    const task = await tasks.createTask(user, taskInput());
    // Submitted but not claimed (a full pool held it): no hand-over pokes it again.
    const poke = executor.poke;
    executor.poke = () => null;
    let queued;
    try {
      queued = await tasks.requestRun(user, task.id);
    } finally {
      executor.poke = poke;
    }
    assert.equal((await executor.store.read(queued.jobRunId)).state, 'queued');

    // 31 days later: the owner signed in since (the task's snapshot is refreshed,
    // not the job), and the pump claims the run.
    const later = Date.now() + 31 * DAY;
    const realNow = executor.now;
    executor.now = () => later;
    try {
      const repository = getScheduledTaskRepository();
      await repository.mutateTask(task.id, stored => ({
        ...stored,
        owner: { ...stored.owner, capturedAt: new Date(later).toISOString() }
      }));
      current = scriptedChatService([openaiText(['Done.'])]);
      await executor._pump();
      await executor.idle();
      const job = await executor.store.read(queued.jobRunId);
      assert.equal(job.state, 'done', 'not refused PRINCIPAL_STALE for the submit-time snapshot');
      assert.equal((await tasks.getRun(user, task.id, queued.id)).status, 'succeeded');
      assert.equal((await repository.getTask(task.id)).status, 'active');
    } finally {
      executor.now = realNow;
    }
    await cleanup(user);
  });

  it('a skipped run for an old snapshot pauses the task only while its stored snapshot is old', async () => {
    const { pauseTaskForSignIn } =
      await import('../../../services/scheduler/tasks/taskExecution.js');
    const user = ada();
    const task = await tasks.createTask(user, taskInput());
    const repository = getScheduledTaskRepository();
    // Fresh (the owner signed in since the claim): the task stays active.
    await pauseTaskForSignIn(task.id, null, { repository });
    assert.equal((await repository.getTask(task.id)).status, 'active');
    // Old: the task pauses for a sign-in.
    await repository.mutateTask(task.id, stored => ({
      ...stored,
      owner: { ...stored.owner, capturedAt: new Date(Date.now() - 31 * DAY).toISOString() }
    }));
    await pauseTaskForSignIn(task.id, null, { repository });
    const paused = await repository.getTask(task.id);
    assert.equal(paused.status, 'paused');
    assert.equal(paused.statusReason.code, 'PRINCIPAL_STALE');
    await cleanup(user);
  });
});

describe('outcomeOfTaskRun', () => {
  it('turns the end of a run into the end of its job', () => {
    assert.deepEqual(outcomeOfTaskRun(null), { state: 'cancelled', code: 'TASK_DELETED' });
    assert.deepEqual(
      outcomeOfTaskRun({ status: 'awaiting_approval', approval: { interactionId: 'i-1' } }),
      { wait: { kind: 'approval', id: 'i-1' } }
    );
    assert.deepEqual(outcomeOfTaskRun({ status: 'awaiting_approval' }), {
      wait: { kind: 'approval' }
    });
    assert.deepEqual(outcomeOfTaskRun({ status: 'succeeded' }), { state: 'done', code: 'DONE' });
    assert.deepEqual(outcomeOfTaskRun({ status: 'failed', reason: { code: 'INTERRUPTED' } }), {
      state: 'failed',
      code: 'INTERRUPTED'
    });
    assert.deepEqual(outcomeOfTaskRun({ status: 'failed' }), {
      state: 'failed',
      code: 'RUN_FAILED'
    });
    assert.deepEqual(outcomeOfTaskRun({ status: 'skipped', reason: { code: 'APP_GONE' } }), {
      state: 'cancelled',
      code: 'APP_GONE'
    });
    assert.deepEqual(
      outcomeOfTaskRun({ status: 'cancelled', reason: { code: 'APPROVAL_REJECTED' } }),
      { state: 'cancelled', code: 'APPROVAL_REJECTED' }
    );
    assert.deepEqual(outcomeOfTaskRun({ status: 'queued' }), {
      state: 'cancelled',
      code: 'NOT_STARTED'
    });
  });
});

describe('the executor’s abort reaches the run', () => {
  /** A queued run (no executor submits it) and a model call that waits for the abort. */
  async function hangingRun(user) {
    setRunExecutorForTests(null);
    try {
      const task = await tasks.createTask(user, taskInput());
      const queued = await tasks.requestRun(user, task.id);
      return { task, queued };
    } finally {
      setRunExecutorForTests(executor);
    }
  }

  for (const [reason, status, code] of [
    ['SHUTDOWN', 'failed', 'INTERRUPTED'],
    // The drain time of a pause ended; a run that cannot be continued is not a stop.
    ['PARKED', 'failed', 'INTERRUPTED'],
    ['STOP_REQUESTED', 'cancelled', 'ABORTED']
  ]) {
    it(`${reason} ends the run as ${status} (${code})`, async () => {
      const user = ada();
      const { task, queued } = await hangingRun(user);
      const controller = new AbortController();
      const chat = scriptedChatService([openaiText(['Never sent.'])], {
        onRequest: (_req, ctx) => {
          controller.abort(new RunAbort(reason, 'The executor aborted the run'));
          return new Promise(resolve => {
            if (ctx.signal.aborted) resolve();
            else ctx.signal.addEventListener('abort', resolve, { once: true });
          });
        }
      });
      const run = await executeTaskRun(
        { taskId: task.id, runId: queued.id },
        { ...chat.deps, signal: controller.signal }
      );
      assert.equal(run.status, status);
      assert.equal(run.reason.code, code);
      await cleanup(user);
    });
  }

  for (const reason of ['SHUTDOWN', 'PARKED']) {
    it(`${reason} puts back a run that can be continued, with no end of its own`, async () => {
      const user = ada();
      const { task, queued } = await hangingRun(user);
      const controller = new AbortController();
      const chat = scriptedChatService([openaiText(['Never sent.'])], {
        onRequest: (_req, ctx) => {
          controller.abort(new RunAbort(reason, 'The executor aborted the run'));
          return new Promise(resolve => {
            if (ctx.signal.aborted) resolve();
            else ctx.signal.addEventListener('abort', resolve, { once: true });
          });
        }
      });
      const run = await executeTaskRun(
        { taskId: task.id, runId: queued.id },
        { ...chat.deps, signal: controller.signal, releasable: true }
      );
      assert.equal(run.released, true, 'put back, not ended');
      assert.equal(run.status, 'running', 'no end recorded');
      assert.equal(outcomeOfTaskRun(run).release, true);
      await cleanup(user);
    });
  }
});

describe('a pause without drain time while a claimed run has not started its turn', () => {
  it('puts the run back in the queue with its attempt kept; the resume runs it', async () => {
    const user = ada();
    // Queued without the executor, then submitted as a run that can be continued.
    setRunExecutorForTests(null);
    let task;
    let queued;
    try {
      task = await tasks.createTask(user, taskInput());
      queued = await tasks.requestRun(user, task.id);
    } finally {
      setRunExecutorForTests(executor);
    }
    const spec = scheduledRunSpec(task, queued, { resumable: true });
    // The host is held after the claim, before `executeTaskRun` starts the turn.
    const real = createScheduledTaskHost({ deps: () => current?.deps || {} });
    let claimed;
    const atClaim = new Promise(resolve => (claimed = resolve));
    let open;
    const gate = new Promise(resolve => (open = resolve));
    const restore = registerRecipe(SCHEDULED_TASK_SOURCE, {
      ...real,
      async execute(args) {
        claimed();
        await gate;
        return real.execute(args);
      }
    });
    current = scriptedChatService([openaiText(['Done.'])]);
    try {
      await executor.submit(spec);
      await atClaim;
      const attempt = (await executor.store.read(spec.runId)).latest.attempt;
      assert.equal(Number.isInteger(attempt) && attempt >= 1, true, 'claimed');

      await pauseUnattended({ drainMinutes: 0 }, { admission: executor.admission, bus: {} });
      assert.deepEqual((await executor.sweep()).parked, [spec.runId]);
      open();
      await executor.idle();

      const job = await executor.store.read(spec.runId);
      assert.equal(job.state, 'queued', 'put back, not ended');
      assert.equal(job.latest.state, 'released');
      assert.equal(job.latest.attempt, attempt, 'its attempt is kept');
      const run = await tasks.getRun(user, task.id, queued.id);
      assert.equal(run.status, 'queued', 'the run did not start');
      assert.equal(run.reason ?? null, null, 'no end recorded');
      assert.deepEqual(current.requests, [], 'no model call');
      assert.deepEqual(await slots(), [], 'its slot is free');

      await resumeUnattended({ admission: executor.admission, bus: {} });
      await executor.sweep();
      await executor.idle();
      assert.equal((await executor.store.read(spec.runId)).state, 'done');
      assert.equal((await tasks.getRun(user, task.id, queued.id)).status, 'succeeded');
    } finally {
      open();
      restore();
      await resumeUnattended({ admission: executor.admission, bus: {} });
      await cleanup(user);
    }
  });
});

describe('Run now over the owner’s quota', () => {
  function captureRoutes(register) {
    const routes = [];
    const record =
      method =>
      (routePath, ...handlers) =>
        routes.push({ method, routePath, handlers });
    register({
      get: record('get'),
      post: record('post'),
      put: record('put'),
      patch: record('patch'),
      delete: record('delete'),
      use: () => {}
    });
    return routes;
  }

  it('answers 429 RUN_QUEUE_FULL as problem+json and leaves no trace of the run', async () => {
    const user = ada();
    const task = await tasks.createTask(user, taskInput());
    setPlatform({ runs: { maxQueuedPerUser: 1 } });
    // The owner has a run in the queue already.
    await executor.admission.reserve(task.ownerId, {
      runId: 'elsewhere',
      kind: 'scheduled',
      origin: 'schedule',
      pool: 'unattended'
    });
    const { handlers } = captureRoutes(registerRoutes).find(
      entry => entry.method === 'post' && entry.routePath.endsWith('/:taskId/_run')
    );
    const headers = {};
    const res = {
      statusCode: 200,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(value) {
        this.body = value;
        return this;
      },
      send(value) {
        this.body = value;
        return this;
      },
      setHeader(name, value) {
        headers[name.toLowerCase()] = value;
        return this;
      },
      type(value) {
        headers['content-type'] = value;
        return this;
      }
    };
    const req = {
      params: { taskId: task.id },
      body: {},
      query: {},
      headers: {},
      user,
      ip: '127.0.0.1',
      originalUrl: `/api/scheduled-tasks/${task.id}/_run`
    };
    await runHandler(handlers[handlers.length - 1], req, res);
    assert.equal(res.statusCode, 429);
    assert.equal(res.body.status, 429);
    assert.equal(res.body.code, 'RUN_QUEUE_FULL');
    assert.match(String(headers['content-type'] || ''), /problem\+json/);

    const repository = getScheduledTaskRepository();
    const { items } = await repository.listRuns(task.id);
    assert.deepEqual(items, [], 'no run in the history');
    const stored = await repository.getTask(task.id);
    assert.equal(stored.activeRun, null);
    assert.equal(stored.runNumber || 0, task.runNumber || 0, 'the run number is unchanged');
    assert.deepEqual(await entriesOf(task.ownerId), [['elsewhere', 'reserved']]);
    await executor.admission.remove(task.ownerId, 'elsewhere');
    await cleanup(user);
  });
});
