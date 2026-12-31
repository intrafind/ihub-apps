// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A scheduled run whose model is overloaded or unreachable (#4588): it moves
 * to a backup without asking, else waits, and an administrator starts again
 * what still failed. Nothing that may have changed something runs twice.
 *
 * Run: node --test server/tests/scheduled-tasks-model-outage.test.js
 */
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import configCache from '../configCache.js';
import * as tasks from '../services/scheduler/tasks/taskService.js';
import { executeTaskRun } from '../services/scheduler/tasks/taskExecution.js';
import { getScheduledTaskRepository } from '../services/scheduler/tasks/ScheduledTaskRepository.js';
import { ScheduledTaskSource } from '../services/scheduler/tasks/taskSource.js';
import { ModelRecovery, outageOf, waitAfter } from '../services/scheduler/tasks/modelWait.js';
import {
  listModelOutages,
  recentModelOutages,
  restartOutage
} from '../services/scheduler/tasks/modelOutages.js';
import { applyRunOutcome } from '../services/scheduler/tasks/taskModel.js';
import { chatFailoverPlan } from '../services/run/hosts/ChatHost.js';
import { resetModelCircuitsForTests } from '../services/routing/modelCircuit.js';
import { setRunExecutorForTests } from '../services/run/jobs/RunExecutor.js';
import { ServiceError } from '../utils/ServiceError.js';
import { outcomeOfTaskRun } from '../services/run/jobs/recipes.js';
import { getChatRepository } from '../services/chat/ChatRepository.js';
import { METRIC_LABEL_KEYS } from '../telemetry/metrics.js';
import {
  cleanup,
  MODELS,
  principal,
  scriptedChatService,
  setPlatform,
  setupHarness,
  taskInput,
  teardownHarness
} from './helpers/scheduledTaskHarness.js';
import { fixtureTool, registerFixtureTools } from './helpers/integrationToolFixture.js';
import { turn } from './helpers/scriptedModel.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const HOURLY = { type: 'interval', every: 1, unit: 'hours', timezone: 'UTC' };

let user;
let repository;
before(async () => {
  await setupHarness();
  await registerFixtureTools([
    fixtureTool('dangerous', { requiresApproval: true, sideEffect: 'write' })
  ]);
  repository = getScheduledTaskRepository();
});
after(() => teardownHarness());
beforeEach(() => {
  resetModelCircuitsForTests();
  user = principal({ id: 'user-ada', name: 'Ada' });
});
afterEach(async () => {
  setPlatform();
  await cleanup(user);
});

/** The model is down for every attempt of one run. */
const down = (status = 503) => Array.from({ length: 6 }, () => turn.error(status, 'overloaded'));

const execute = (task, run, script) => {
  const chat = scriptedChatService(script);
  return executeTaskRun({ taskId: task.id, runId: run.id }, chat.deps).then(ended => ({
    ended,
    ...chat
  }));
};

/** A source whose models answer as the test says, without an executor. */
function sourceWith({ ready = true } = {}) {
  const source = new ScheduledTaskSource({
    executor: () => null,
    recovery: { isReady: () => ready, keepOnly() {} }
  });
  return source;
}

const later = ms => Date.now() + ms;

/**
 * A daily schedule whose next slot is twelve hours away, for a test that moves
 * the clock by hours and must not meet a planned run on the way.
 */
function dailyFarFromNow() {
  const far = new Date(Date.now() + 12 * HOUR);
  const two = n => String(n).padStart(2, '0');
  return {
    type: 'daily',
    time: `${two(far.getUTCHours())}:${two(far.getUTCMinutes())}`,
    timezone: 'UTC'
  };
}

describe('a scheduled run whose model does not answer', () => {
  it('waits, holds no place, counts as no failure, and runs from the start afterwards', async () => {
    const task = await tasks.createTask(user, taskInput());
    const queued = await tasks.requestRun(user, task.id);
    const { ended } = await execute(task, queued, down());
    assert.equal(ended.status, 'waiting_for_model', JSON.stringify(ended.reason));
    assert.deepEqual(outcomeOfTaskRun(ended), { wait: { kind: 'model' } });
    assert.equal(ended.outage.modelId, 'oa');
    assert.equal(ended.outage.reason, 'overloaded');
    assert.equal(ended.finishedAt, null);
    let stored = await repository.getTask(task.id);
    assert.equal(stored.consecutiveFailures, 0);
    assert.equal(stored.activeRun.status, 'waiting_for_model');
    assert.equal(stored.unseenRuns.length, 0, 'nothing to tell yet');

    const source = sourceWith();
    await source.rebuild({ now: Date.now(), reason: 'test' });
    await source.runDue({ now: Date.now() });
    assert.equal(
      (await repository.getRun(task.id, queued.id)).status,
      'waiting_for_model',
      'not at once'
    );
    await source.runDue({ now: later(2 * MINUTE) });
    const again = await repository.getRun(task.id, queued.id);
    assert.equal(again.status, 'queued');
    assert.equal(again.outage.passed, true);

    const { ended: done } = await execute(task, queued, [turn.text('All good.')]);
    assert.equal(done.status, 'succeeded', JSON.stringify(done.reason));
    const { messages } = await getChatRepository().getMessages(done.chatId);
    assert.equal(messages.filter(message => message.role === 'user').length, 1, 'one question');
    stored = await repository.getTask(task.id);
    assert.equal(stored.activeRun, null);
    assert.equal(stored.status, 'active');
  });

  it('fails when the model stays away longer than allowed, and still counts no failure', async () => {
    const task = await tasks.createTask(user, taskInput());
    const queued = await tasks.requestRun(user, task.id);
    await execute(task, queued, down());
    const source = sourceWith({ ready: false });
    const now = later(25 * HOUR);
    await source.rebuild({ now, reason: 'test' });
    await source.runDue({ now });
    const run = await repository.getRun(task.id, queued.id);
    assert.equal(run.status, 'failed');
    assert.equal(run.reason.code, 'MODEL_WAIT_EXPIRED');
    const stored = await repository.getTask(task.id);
    assert.equal(stored.activeRun?.id === queued.id, false);
    assert.equal(stored.consecutiveFailures, 0);
  });

  it('fails at once when it may have changed something, or when waiting is switched off', async () => {
    const task = await tasks.createTask(user, taskInput());
    await repository.mutateTask(task.id, stored => ({
      ...stored,
      allowedTools: [{ toolId: 'dangerous' }]
    }));
    const first = await tasks.requestRun(user, task.id);
    const { ended, ran } = await execute(task, first, [
      turn.toolCalls([{ name: 'dangerous', args: {} }]),
      ...down()
    ]);
    assert.deepEqual(ran, ['dangerous']);
    assert.equal(ended.status, 'failed');
    assert.equal(ended.mayHaveChanged, true);
    assert.equal(ended.outage.modelId, 'oa');
    assert.equal((await repository.getTask(task.id)).consecutiveFailures, 0);

    setPlatform({ scheduledTasks: { modelWaitHours: 0 } });
    const second = await tasks.requestRun(user, task.id);
    const { ended: off } = await execute(task, second, down());
    assert.equal(off.status, 'failed');
    assert.equal(off.mayHaveChanged, undefined);
  });

  it('a failure that is not an outage counts as before', async () => {
    const task = await tasks.createTask(user, taskInput());
    const queued = await tasks.requestRun(user, task.id);
    const { ended } = await execute(task, queued, [turn.error(400, 'bad request')]);
    assert.equal(ended.status, 'failed');
    assert.equal(ended.outage, undefined);
    assert.equal((await repository.getTask(task.id)).consecutiveFailures, 1);
  });

  it('an hourly task with an outage of 5 hours stays active, and only its newest run waits', async () => {
    const task = await tasks.createTask(user, taskInput({ schedule: HOURLY }));
    const source = sourceWith({ ready: false });
    const waitingRuns = [];
    for (let hour = 0; hour < 5; hour += 1) {
      const { nextRunAt } = await repository.getTask(task.id);
      const now = Date.parse(nextRunAt) + 1000;
      if (hour === 0) await source.rebuild({ now, reason: 'test' });
      else await source.refresh(task.id);
      await source.runDue({ now });
      const { activeRun } = await repository.getTask(task.id);
      assert.equal(activeRun.status, 'queued');
      waitingRuns.push(activeRun.id);
      const { ended } = await execute(task, activeRun, down());
      assert.equal(ended.status, 'waiting_for_model');
    }
    assert.equal(new Set(waitingRuns).size, 5);
    const stored = await repository.getTask(task.id);
    assert.equal(stored.status, 'active');
    assert.equal(stored.consecutiveFailures, 0);
    assert.equal(stored.activeRun.id, waitingRuns.at(-1));
    const { items } = await repository.listRuns(task.id);
    const states = items.map(run => run.status);
    assert.deepEqual(states.filter(state => state === 'waiting_for_model').length, 1);
    assert.deepEqual(states.filter(state => state === 'skipped').length, 4);
    assert.ok(
      items
        .filter(run => run.status === 'skipped')
        .every(run => run.reason.code === 'NEWER_RUN_WAITS')
    );
  });

  it('"Run now" takes the place of the run that waits', async () => {
    const task = await tasks.createTask(user, taskInput());
    const first = await tasks.requestRun(user, task.id);
    await execute(task, first, down());
    const second = await tasks.requestRun(user, task.id);
    assert.equal(second.supersedes, first.id);
    assert.equal((await repository.getRun(task.id, first.id)).status, 'skipped');
    assert.equal((await repository.getTask(task.id)).activeRun.id, second.id);
  });
});

describe('"Run now" over the limit of queued runs', () => {
  it('is refused and leaves the run that waits in its place', async () => {
    const task = await tasks.createTask(user, taskInput());
    const first = await tasks.requestRun(user, task.id);
    await execute(task, first, down());
    const before = await repository.getTask(task.id);
    setRunExecutorForTests({
      submit: async () => {
        throw new ServiceError('RUN_QUEUE_FULL', 'Full');
      },
      cancel: () => assert.fail('ended a job')
    });
    try {
      await assert.rejects(tasks.requestRun(user, task.id), { code: 'RUN_QUEUE_FULL' });
    } finally {
      setRunExecutorForTests(null);
    }
    const stored = await repository.getTask(task.id);
    assert.deepEqual(stored.activeRun, before.activeRun);
    assert.equal(stored.activeRun.waiting.modelId, 'oa');
    assert.equal(stored.runNumber, before.runNumber);
    assert.equal((await repository.getRun(task.id, first.id)).status, 'waiting_for_model');
    assert.equal((await repository.listRuns(task.id)).items.length, 1);
  });
});

describe('waitAfter', () => {
  const outage = { modelId: 'oa', reason: 'overloaded', at: '2026-12-23T00:00:00.000Z' };
  const now = Date.parse(outage.at);

  it('counts the time from the first failure and tries less and less often', () => {
    const first = waitAfter({}, outage, { now, waitHours: 24 });
    const second = waitAfter({ waiting: first }, outage, { now: now + HOUR, waitHours: 24 });
    assert.equal(second.until, first.until);
    assert.equal(second.tries, 2);
    assert.equal(Date.parse(second.notBefore) - now - HOUR, 2 * MINUTE);
    assert.equal(
      waitAfter({ waiting: first }, outage, { now: now + 24 * HOUR, waitHours: 24 }),
      null
    );
  });

  it('a run that waited and fails again is still in its first outage', () => {
    const error = Object.assign(new Error('overloaded'), { status: 503, httpStatus: 503 });
    const first = outageOf(error, 'oa', now);
    assert.equal(first.at, first.lastAt);
    const waited = { outage: { ...first, passed: true }, waiting: { modelId: 'oa' } };
    const again = outageOf(error, 'oa', now + HOUR, waited);
    assert.equal(again.at, first.at);
    assert.equal(Date.parse(again.lastAt), now + HOUR);
    assert.equal(again.passed, undefined);
    assert.equal(Date.parse(outageOf(error, 'other', now + HOUR, waited).at), now + HOUR);
  });

  it('never for a run that goes on after an approval', () => {
    assert.equal(waitAfter({ continuations: 1 }, outage, { now, waitHours: 24 }), null);
    assert.equal(waitAfter({}, null, { now, waitHours: 24 }), null);
  });
});

describe('ModelRecovery', () => {
  it('asks a model once at a time, less and less often, and says when it answers', async () => {
    let now = 0;
    let answers = false;
    let asked = 0;
    let told = 0;
    const recovery = new ModelRecovery({
      now: () => now,
      inBreak: () => false,
      onReady: () => (told += 1),
      ask: async () => {
        asked += 1;
        if (!answers) throw new Error('down');
      }
    });
    assert.equal(recovery.isReady('oa'), false);
    assert.equal(recovery.isReady('oa'), false);
    await recovery.settled();
    assert.equal(asked, 1);
    now += 30_000;
    recovery.isReady('oa');
    assert.equal(asked, 1, 'not before a minute');
    now += MINUTE;
    recovery.isReady('oa');
    await recovery.settled();
    now += MINUTE;
    recovery.isReady('oa');
    assert.equal(asked, 2, 'then after two');
    answers = true;
    now += MINUTE;
    recovery.isReady('oa');
    await recovery.settled();
    assert.equal(told, 1);
    assert.equal(recovery.isReady('oa'), true);
    now += 2 * MINUTE;
    assert.equal(recovery.isReady('oa'), false, 'asked anew later');
  });

  it('does not ask a model in its break', () => {
    const recovery = new ModelRecovery({
      inBreak: () => true,
      ask: () => assert.fail('asked')
    });
    assert.equal(recovery.isReady('oa'), false);
  });
});

describe('a restart after an outage', () => {
  /** A task with a run that failed in an outage and did not wait. */
  async function failedTask({ script = down(), before: prepare } = {}) {
    setPlatform({ scheduledTasks: { modelWaitHours: 0 } });
    const task = await tasks.createTask(user, taskInput({ schedule: dailyFarFromNow() }));
    if (prepare) await repository.mutateTask(task.id, prepare);
    const run = await tasks.requestRun(user, task.id);
    const { ended } = await execute(task, run, script);
    assert.equal(ended.status, 'failed');
    return { task, run };
  }

  it('starts the newest run of a task once, and lists what it leaves out', async () => {
    const good = await failedTask();
    const olderId = good.run.id;
    const newer = await tasks.requestRun(user, good.task.id);
    await execute(good.task, newer, down());
    const wrote = await failedTask({
      before: stored => ({ ...stored, allowedTools: [{ toolId: 'dangerous' }] }),
      script: [turn.toolCalls([{ name: 'dangerous', args: {} }]), ...down()]
    });
    const paused = await failedTask();
    await tasks.setTaskStatus(user, paused.task.id, 'paused');

    const [outage, ...others] = await listModelOutages();
    assert.deepEqual(others, []);
    assert.equal(outage.modelId, 'oa');
    assert.equal(outage.failed, 4);
    assert.equal(outage.restartable, 1);
    assert.deepEqual(outage.leftOut, { newer_run: 1, may_have_changed: 1, not_active: 1 });
    assert.ok(!JSON.stringify(outage).includes('Release watch'), 'no task is named');

    const [first, second] = [await restartOutage(outage.id), await restartOutage(outage.id)];
    assert.equal(first.started, 1);
    assert.equal(second.started, 0, 'a second click starts nothing');
    assert.equal(second.leftOut.already_restarted, 1);
    const { items } = await repository.listRuns(good.task.id);
    const started = items.filter(run => run.trigger === 'restart');
    assert.equal(started.length, 1);
    assert.equal(started[0].restartOf, newer.id);
    assert.notEqual(started[0].restartOf, olderId);
    assert.equal(started[0].status, 'waiting_for_model', 'it starts when the model answers');
    assert.equal((await repository.listRuns(wrote.task.id)).items.length, 1);

    const source = sourceWith();
    await source.rebuild({ now: Date.now(), reason: 'test' });
    await source.runDue({ now: later(1000) });
    const { ended } = await execute(good.task, started[0], [turn.text('Fine.')]);
    assert.equal(ended.status, 'succeeded', JSON.stringify(ended.reason));
  });

  it('stays in the outage, and can start again, when the model does not come back', async () => {
    const { task, run } = await failedTask();
    const [outage] = await listModelOutages();
    await restartOutage(outage.id);
    const [during] = await listModelOutages();
    assert.equal(during.id, outage.id);
    assert.equal(during.waiting, 1);

    const source = sourceWith({ ready: false });
    const now = later(2 * HOUR);
    await source.rebuild({ now, reason: 'test' });
    await source.runDue({ now });
    const { items } = await repository.listRuns(task.id);
    const restarted = items.find(item => item.restartOf === run.id);
    assert.equal(restarted.reason.code, 'MODEL_WAIT_EXPIRED');
    assert.equal((await repository.getTask(task.id)).consecutiveFailures, 0);
    const [after] = await listModelOutages();
    assert.equal(after.id, outage.id);
    assert.equal(after.failed, 2);
    assert.equal(after.restartable, 1, 'the restarted run, not the first one');
  });

  it('reads no runs of a task without an outage, and the page reads once for many', async () => {
    const quiet = await tasks.createTask(user, taskInput());
    const { task } = await failedTask();
    const read = [];
    const watched = {
      scanTasks: () => repository.scanTasks(),
      listRuns: (id, options) => (read.push(id), repository.listRuns(id, options))
    };
    assert.equal((await listModelOutages({ repository: watched })).length, 1);
    assert.deepEqual(read, [task.id]);
    assert.notEqual(quiet.id, task.id);
    assert.equal('lastOutageAt' in tasks.toPublicTask(await repository.getTask(task.id)), false);

    let reads = 0;
    const counted = async () => [(reads += 1)];
    const at = later(HOUR);
    await Promise.all([1, 2].map(() => recentModelOutages({ now: at, read: counted })));
    assert.equal(reads, 1);
    await recentModelOutages({ now: at + MINUTE, read: counted });
    assert.equal(reads, 2);
    const failing = () => Promise.reject(new Error('storage'));
    await assert.rejects(recentModelOutages({ now: at + 2 * MINUTE, read: failing }));
    await recentModelOutages({ now: at + 2 * MINUTE, read: counted });
    assert.equal(reads, 3);
  });

  it('starts nothing when a later run succeeded, and knows no other outage', async () => {
    const { task } = await failedTask();
    const next = await tasks.requestRun(user, task.id);
    const { ended } = await execute(task, next, [turn.text('Fine.')]);
    assert.equal(ended.status, 'succeeded');
    const [outage] = await listModelOutages();
    assert.deepEqual(outage.leftOut, { later_success: 1 });
    assert.equal((await restartOutage(outage.id)).started, 0);
    assert.equal(await restartOutage('out-unknown'), null);
  });

  it('counts by closed labels only', () => {
    assert.ok(METRIC_LABEL_KEYS.includes('ihub.model_wait.outcome'));
    assert.ok(METRIC_LABEL_KEYS.includes('ihub.outage_restart.outcome'));
  });
});

describe('a backup model when nobody is present', () => {
  const model = (id, extra = {}) => ({ ...MODELS[0], id, ...extra });
  const planOf = (extra, { failover, models }) => {
    configCache.setCacheEntry('config/modelRouting.json', { levels: [], failover });
    configCache.setCacheEntry('config/models.json', models);
    try {
      const plan = chatFailoverPlan({ model: models[0], user, app: null, ...extra });
      return { mode: plan?.mode, next: plan?.next(models[0], new Set())?.id || null };
    } finally {
      configCache.setCacheEntry('config/models.json', MODELS);
      configCache.setCacheEntry('config/modelRouting.json', null);
    }
  };
  const pair = [model('oa', { failover: { models: ['b'] } }), model('b')];

  it('switches without asking in a scheduled run; a person is asked, and `off` stays off', () => {
    const scheduled = { spec: { context: { origin: 'schedule' } } };
    const person = { spec: { context: { origin: 'person' } } };
    const ask = { failover: { mode: 'ask' }, models: pair };
    assert.deepEqual(planOf(scheduled, ask), { mode: 'auto', next: 'b' });
    assert.equal(planOf({ user: { ...user, scheduledRun: {} } }, ask).mode, 'auto');
    assert.equal(planOf(person, ask).mode, 'ask');
    assert.equal(planOf(scheduled, { ...ask, failover: { mode: 'off' } }).mode, undefined);
  });

  it('never moves from an internal model to an external one', () => {
    const models = [
      model('oa', { failover: { models: ['b'] }, dataHandling: { hosting: 'internal' } }),
      model('b')
    ];
    const plan = planOf(
      { spec: { context: { origin: 'schedule' } } },
      { failover: { mode: 'ask' }, models }
    );
    assert.equal(plan.next, null);
  });
});

describe('the count of failures', () => {
  it('is neither raised nor cleared by an outage', () => {
    const task = { status: 'active', consecutiveFailures: 2, nextRunAt: 'x', activeRun: null };
    const settings = { maxConsecutiveFailures: 3 };
    const failed = { id: 'r1', status: 'failed', outage: { modelId: 'oa' } };
    applyRunOutcome(task, failed, { now: 0, settings, notify: false });
    assert.equal(task.consecutiveFailures, 2);
    assert.equal(task.status, 'active');
    const passed = { ...failed, outage: { modelId: 'oa', passed: true } };
    applyRunOutcome(task, passed, { now: 0, settings, notify: false });
    assert.equal(task.status, 'paused');
  });
});
