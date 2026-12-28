// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Takeover across workers with fencing (`RunExecutor`, `fencing.js`), over
 * the real job store, admission records and claim, with a work host in place
 * of a model run: it checks its hold before every "model call" as the loop
 * does (`checkHold('model')`) and counts the calls it makes.
 *
 * The workers share one fake clock (or two that are 30 s apart); a sweep sees
 * a holder's heartbeat sequence and takes the job over once it stood still for
 * `takeoverMs` on the sweeping worker's own clock.
 *
 * Covered: the pause of PR 22 and PR 26, now with takeover (the slot moves to
 * the new epoch; the old holder starts no work); a stall between the check
 * and the model call (a stale call, counted once per superseded holder, also
 * with two takeovers in a row); two workers racing 200 jobs without a double
 * run; a clock 30 s ahead or behind changes nothing; a heartbeat that moves
 * keeps a holder; a stop request reads as `cancelRequested` and reaches the
 * holder over the bus; the fencing helpers.
 *
 * Run: node --test server/tests/run/jobs/takeover.test.js
 */
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// The harness first: it isolates the contents directory before the server loads.
import { startGoldenEnv } from '../../golden/harness.js';
import { JobStore, RUN_CLAIMS_NAMESPACE } from '../../../services/run/jobs/JobStore.js';
import { createJobSeal } from '../../../services/run/jobs/jobSeal.js';
import { Admission, AdmissionStore } from '../../../services/run/jobs/admission.js';
import { RunExecutor } from '../../../services/run/jobs/RunExecutor.js';
import { epochKey } from '../../../services/run/jobs/lease.js';
import {
  HOLD_READ_ATTEMPTS,
  Hold,
  HolderUnknownError,
  LeaseLostError,
  assertHolder,
  checkHold,
  currentEpoch,
  currentHold,
  dropLateRecords,
  isLeaseLost,
  runWithHold
} from '../../../services/run/jobs/fencing.js';
import { readJournal } from '../../../services/run/jobs/resume.js';
import { BUS_STOP } from '../../../services/run/jobs/processRegister.js';
import { RUN_LOG_EVENTS } from '../../../../shared/runEvents.js';
import { stalledWriter } from '../../helpers/stalledWriter.js';
import { FAKE_CLOCK_START, createFakeClock } from '../../helpers/fakeClock.js';
import { byCodeUnit } from '../../golden/byCodeUnit.js';
import { initializeMetrics, runsStuckForTests } from '../../../telemetry/metrics.js';

const KEY = '78'.repeat(32);
const BOOT = 'boott';
const A = `${BOOT}:0:6101`;
const B = `${BOOT}:1:6102`;
const C = `${BOOT}:2:6103`;
const TAKEOVER_MS = 180_000;
const PAST_TAKEOVER = TAKEOVER_MS + 60_000;
const PRINCIPALS = Array.from({ length: 20 }, (_, index) => `u${index}`);

/** The run job events the executors record (`ihub.run_job.events`), by event. */
const events = [];
const eventCount = name => events.filter(event => event === name).length;
const byNumber = (a, b) => a - b;

let env;
let documents;
let platform;
let users;
const lookupUser = userId =>
  Object.hasOwn(users, userId) ? { found: true, record: users[userId] } : { found: false };

before(async () => {
  env = await startGoldenEnv({
    apps: [{ id: 'desk', name: { en: 'Desk' }, enabled: true }],
    groups: {
      groups: {
        users: { id: 'users', permissions: { apps: ['desk'], models: ['gpt'], prompts: [] } }
      }
    }
  });
  documents = env.storage.provider.documents;
  // A meter that keeps the run job events, so a case counts the metric itself.
  const instrument = name => ({
    add: (value, labels) => {
      if (name === 'ihub.run_job.events') events.push(labels['ihub.run_job.event']);
    },
    record: () => {}
  });
  initializeMetrics({
    getMeter: () => ({
      createHistogram: instrument,
      createCounter: instrument,
      createUpDownCounter: instrument,
      createObservableGauge: () => ({ addCallback: () => {} })
    })
  });
});

after(async () => {
  await env?.stop();
});

let sequence = 0;
beforeEach(async () => {
  platform = {
    runs: {
      maxQueuedPerUser: 50,
      unattended: { maxConcurrent: 100, maxConcurrentPerUser: 50 }
    }
  };
  users = Object.fromEntries(
    ['ada', ...PRINCIPALS].map(id => [id, { id, active: true, internalGroups: ['users'] }])
  );
  events.length = 0;
  for (const namespace of ['run-admission', 'run-pools']) {
    const page = await documents.list(namespace, { limit: 1000 });
    for (const item of page.items) await documents.delete(namespace, item.key);
  }
});

/**
 * A host that does `steps` units of work, each one a "model call" after
 * `checkHold('model')`. A run can be held before its work starts (`gate`).
 */
function workHost({ steps = 2 } = {}) {
  const calls = [];
  const executions = [];
  const holds = [];
  const gates = new Map();
  const host = {
    async execute({ head, handle, resume }) {
      executions.push({ runId: head.runId, epoch: handle.epoch, resume: resume ?? null });
      holds.push(currentHold());
      const gate = gates.get(`${head.runId}#${handle.epoch}`);
      if (gate) await gate.promise;
      for (let step = 0; step < steps; step += 1) {
        try {
          await checkHold('model');
        } catch (error) {
          if (isLeaseLost(error)) return { state: 'cancelled', code: 'LEASE_LOST' };
          throw error;
        }
        calls.push({ runId: head.runId, epoch: handle.epoch });
      }
      return { state: 'done', code: 'DONE' };
    },
    async onEnded() {},
    async onPaused() {}
  };
  /** Hold the execution of epoch `epoch` before its work starts. */
  const gate = (runId, epoch) => {
    let release;
    const promise = new Promise(resolve => (release = resolve));
    gates.set(`${runId}#${epoch}`, { promise });
    return release;
  };
  return { host, calls, executions, holds, gate };
}

const created = [];
afterEach(async () => {
  for (const executor of created.splice(0)) await executor.shutdown({ graceMs: 50 });
});

function busOf() {
  return {
    published: [],
    handlers: new Map(),
    publish(type, payload) {
      this.published.push([type, payload]);
      return true;
    },
    subscribe(type, fn) {
      this.handlers.set(type, fn);
      return () => this.handlers.delete(type);
    },
    request: async () => null
  };
}

function executorOf(workerId, { hosts, clock, pause, bus } = {}) {
  const now = clock?.now || Date.now;
  const executor = new RunExecutor({
    store: new JobStore({
      documents,
      seal: createJobSeal({ keySource: () => KEY }),
      now,
      onIntegrity: () => {}
    }),
    admission: new Admission({ store: new AdmissionStore({ documents, now }), now }),
    recipeFor: () => hosts?.host ?? null,
    workerId,
    now,
    platform: () => platform,
    claimOptions: { lookupUser, documents },
    groundOf: async () => null,
    bus: bus || busOf(),
    pause
  });
  created.push(executor);
  return executor;
}

function specOf({ principal = 'ada', resumable = true } = {}) {
  sequence += 1;
  return {
    resumable,
    runId: `t${sequence}-${Date.now().toString(36)}`,
    kind: 'test',
    origin: 'schedule',
    recipe: { source: 'work' },
    principalRef: {
      type: 'user',
      id: principal,
      authMode: 'local',
      groups: ['users'],
      capturedAt: new Date(FAKE_CLOCK_START).toISOString()
    },
    ownerId: principal,
    model: 'gpt'
  };
}

/**
 * Wait until `check` holds, letting pending storage callbacks run between two
 * looks. Not `idle()`: a run held at a gate keeps its executor busy on purpose.
 * The cap only ends a wait that would never end, so the case fails. It
 * is a time, not a number of looks: a busy machine makes many looks before one write lands.
 */
async function until(check, what) {
  const deadline = performance.now() + 20_000;
  while (performance.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail(`expected ${what}`);
}

const slotsOf = async executor => (await executor.admission.poolOf('unattended')).slots;
const ownEpoch = async (runId, epoch) =>
  (await documents.get(RUN_CLAIMS_NAMESPACE, epochKey(runId, epoch)))?.data ?? null;

/** Two sweeps of `observer` with the takeover time between them. */
async function silentFor(observer, clock) {
  await observer.sweep();
  clock.advance(PAST_TAKEOVER);
  return observer.sweep();
}

describe('takeover of a holder that stands still', () => {
  it('paused after its claim and before its work (one slot): B takes the job and the slot; A starts nothing when it continues', async () => {
    platform.runs.unattended.maxConcurrent = 1;
    const clock = createFakeClock();
    const hosts = workHost();
    const holder = executorOf(A, { hosts, clock });
    const observer = executorOf(B, { hosts, clock });
    const spec = specOf();
    const releaseA = hosts.gate(spec.runId, 1);
    const releaseB = hosts.gate(spec.runId, 2);
    await holder.submit(spec);
    await until(() => hosts.executions.length === 1, 'A to start');
    const other = specOf();
    await observer.submit(other, { poke: false });

    const report = await silentFor(observer, clock);
    assert.deepEqual(report.takenOver, [spec.runId]);
    assert.equal(runsStuckForTests(), 1, 'the sweep counted the silent run');
    await until(() => hosts.executions.length === 2, 'B to start');
    assert.equal(eventCount('taken_over'), 1, 'taken_over counts the takeover');
    const job = await observer.store.read(spec.runId);
    assert.equal(job.latestEpoch, 2);
    assert.equal(job.latest.reason, 'takeover');
    assert.equal(job.latest.workerId, B);
    assert.deepEqual(hosts.executions[1].resume, { attempt: 2, reason: 'takeover' });
    // The slot names B's epoch, and the pool counts one running job.
    assert.deepEqual(
      (await slotsOf(observer)).map(slot => [slot.runId, slot.epoch]),
      [[spec.runId, 2]]
    );
    const entry = (await observer.admission.quotaOf('ada')).entries.find(
      item => item.runId === spec.runId
    );
    assert.deepEqual([entry.state, entry.claimEpoch, entry.claimBy], ['running', 2, B]);
    assert.equal((await observer.store.read(other.runId)).state, 'queued');

    // A continues: it fails assertHolder at the start of its work.
    releaseA();
    await until(() => holder.describe().held.length === 0, 'A to return');
    // A looks at the queue once its run returned (`_pumpSoon`). That look
    // ends now, while B holds the only slot: A claims nothing. Left pending,
    // a slow look (a loaded machine) reached the pool after B freed the slot
    // and A ran the queued job, which the idle of B below does not wait for.
    await holder.idle();
    assert.equal((await observer.store.read(other.runId)).state, 'queued', 'A took nothing');
    assert.deepEqual(
      hosts.calls.filter(call => call.epoch === 1),
      [],
      'A made no model call'
    );
    assert.ok(hosts.holds[0].lost instanceof LeaseLostError);
    assert.equal(hosts.holds[0].staleCall, false, 'no call was out');
    assert.equal(eventCount('lease_lost'), 1);
    assert.equal(eventCount('stale_call'), 0);
    // A wrote nothing, not even into its own epoch: the higher one supersedes it.
    const own = await ownEpoch(spec.runId, 1);
    assert.deepEqual([own.state, own.endState], ['running', null]);
    assert.equal((await slotsOf(observer)).length, 1, 'A gave back nothing');

    releaseB();
    await until(
      async () => (await observer.store.read(spec.runId)).state === 'done',
      'B to end the job'
    );
    assert.deepEqual(
      hosts.calls.map(call => call.epoch),
      [2, 2]
    );
    // B gave back its place (its end is written before its slot is freed);
    // a sweep then gives the slot to the queued run.
    await until(
      async () => (await slotsOf(observer)).every(slot => slot.runId !== spec.runId),
      'B to give back its slot'
    );
    await observer.sweep();
    await observer.idle();
    const ran = await observer.store.read(other.runId);
    assert.deepEqual([ran.state, ran.latest.workerId], ['done', B], 'the queued run ran, on B');
    assert.equal((await observer.store.read(spec.runId)).latestEpoch, 2, 'ended once, as B');
    assert.equal(runsStuckForTests(), 0, 'no run is silent any more');
  });

  it('a stall between the check and the model call: both calls are out, the old holder does nothing further, one stale call', async () => {
    const clock = createFakeClock();
    const hosts = workHost();
    const stall = stalledWriter({ at: 'model.afterAssert', match: info => info.epoch === 1 });
    const holder = executorOf(A, { hosts, clock, pause: stall.pause });
    const observer = executorOf(B, { hosts, clock });
    const spec = specOf();
    const releaseB = hosts.gate(spec.runId, 2);
    await holder.submit(spec);
    await stall.reached;
    await silentFor(observer, clock);
    await until(() => hosts.executions.length === 2, 'B to start');
    assert.deepEqual(
      (await slotsOf(observer)).map(slot => slot.epoch),
      [2]
    );
    stall.release();
    releaseB();
    await until(() => holder.describe().held.length === 0, 'A to return');
    await until(
      async () => (await observer.store.read(spec.runId)).state === 'done',
      'B to end the job'
    );
    // A's one call was in flight beside B's; A's next check failed.
    assert.deepEqual(hosts.calls.map(call => call.epoch).sort(byNumber), [1, 2, 2]);
    assert.equal(hosts.holds.filter(hold => hold.staleCall).length, 1);
    assert.equal(eventCount('stale_call'), 1, 'run.takeover.stale_call counts 1');
    const job = await observer.store.read(spec.runId);
    assert.deepEqual([job.state, job.latestEpoch], ['done', 2]);
    assert.equal((await ownEpoch(spec.runId, 1)).state, 'running', 'A wrote nothing');
  });

  it('two takeovers in a row, each earlier holder stalled after its check: two stale calls, the pool names the third epoch only', async () => {
    const clock = createFakeClock();
    const hosts = workHost();
    const stallA = stalledWriter({ at: 'model.afterAssert', match: info => info.epoch === 1 });
    const stallB = stalledWriter({ at: 'model.afterAssert', match: info => info.epoch === 2 });
    const first = executorOf(A, { hosts, clock, pause: stallA.pause });
    const second = executorOf(B, { hosts, clock, pause: stallB.pause });
    const third = executorOf(C, { hosts, clock });
    const spec = specOf();
    const releaseC = hosts.gate(spec.runId, 3);
    await first.submit(spec);
    await stallA.reached;
    await silentFor(second, clock);
    await stallB.reached;
    await silentFor(third, clock);
    await until(() => hosts.executions.length === 3, 'C to start');
    assert.deepEqual(
      (await slotsOf(third)).map(slot => [slot.runId, slot.epoch]),
      [[spec.runId, 3]]
    );
    stallA.release();
    stallB.release();
    await until(
      () => first.describe().held.length === 0 && second.describe().held.length === 0,
      'A and B to return'
    );
    releaseC();
    await until(
      async () => (await third.store.read(spec.runId)).state === 'done',
      'C to end the job'
    );
    assert.equal(hosts.holds.filter(hold => hold.staleCall).length, 2);
    assert.equal(eventCount('stale_call'), 2, 'run.takeover.stale_call counts 2');
    const byEpoch = epoch => hosts.calls.filter(call => call.epoch === epoch).length;
    assert.deepEqual([byEpoch(1), byEpoch(2), byEpoch(3)], [1, 1, 2]);
    const job = await third.store.read(spec.runId);
    assert.deepEqual([job.state, job.latestEpoch], ['done', 3]);
  });

  it('a holder whose heartbeat moves is never taken over', async () => {
    const clock = createFakeClock();
    const hosts = workHost();
    const holder = executorOf(A, { hosts, clock });
    const observer = executorOf(B, { hosts, clock });
    const spec = specOf();
    const release = hosts.gate(spec.runId, 1);
    await holder.submit(spec);
    await until(() => hosts.executions.length === 1, 'A to start');
    for (let round = 0; round < 10; round += 1) {
      await holder._heartbeat(holder._held.get(spec.runId));
      const report = await observer.sweep();
      assert.deepEqual(report.takenOver, []);
      clock.advance(TAKEOVER_MS / 2);
    }
    release();
    await until(async () => (await holder.store.read(spec.runId)).state === 'done', 'A to end');
    assert.equal((await holder.store.read(spec.runId)).latestEpoch, 1);
  });
});

describe('a holder that writes while it is taken over', () => {
  it("its end lands between the taker's create and its read of the epoch it claimed over: the takeover stands", async () => {
    const clock = createFakeClock();
    const hosts = workHost();
    const holder = executorOf(A, { hosts, clock });
    const observer = executorOf(B, { hosts, clock });
    // B stands still right after it created epoch 2, before it reads epoch 1.
    const stall = stalledWriter({ at: 'claim.afterCreate', match: info => info.epoch === 2 });
    observer.store._pause = stall.pause;
    const spec = specOf();
    const releaseA = hosts.gate(spec.runId, 1);
    await holder.submit(spec);
    await until(() => hosts.executions.length === 1, 'A to start');
    await silentFor(observer, clock);
    await stall.reached;
    // A continues: it fails its check against epoch 2 and ends without effect.
    releaseA();
    await until(() => holder.describe().held.length === 0, 'A to return');
    assert.ok(hosts.holds[0].lost instanceof LeaseLostError);
    const own = await ownEpoch(spec.runId, 1);
    assert.deepEqual([own.state, own.endState], ['running', null], 'nothing final in epoch 1');
    // B reads epoch 1 now: still running, so its claim stands and it runs the job.
    stall.release();
    await until(
      async () => (await observer.store.read(spec.runId)).state === 'done',
      'B to end the job'
    );
    const job = await observer.store.read(spec.runId);
    assert.deepEqual([job.latestEpoch, job.latest.workerId], [2, B]);
    assert.deepEqual(
      hosts.calls.map(call => call.epoch),
      [2, 2],
      'only B worked'
    );
    await observer.idle();
    assert.deepEqual(await slotsOf(observer), []);
  });

  it("its wait lands between the takeover's plan and its create: the new epoch copies the wait and runs nothing", async () => {
    const clock = createFakeClock();
    const hosts = workHost();
    const waits = [];
    const work = hosts.host.execute;
    hosts.host.execute = async args => {
      const outcome = await work(args);
      if (args.handle.epoch !== 1) return outcome;
      waits.push(args.head.runId);
      return { wait: { kind: 'approval', id: 'int-1' } };
    };
    const holder = executorOf(A, { hosts, clock });
    const observer = executorOf(B, { hosts, clock });
    // B moved the entry and the slot to epoch 2 and stands still before it creates it.
    const stall = stalledWriter({ at: 'claim.beforeCreate', match: info => info.epoch === 2 });
    observer.store._pause = stall.pause;
    const spec = specOf();
    const releaseA = hosts.gate(spec.runId, 1);
    await holder.submit(spec);
    await until(() => hosts.executions.length === 1, 'A to start');
    await silentFor(observer, clock);
    await stall.reached;
    const moved = (await observer.admission.quotaOf('ada')).entries.find(
      item => item.runId === spec.runId
    );
    assert.deepEqual([moved.state, moved.claimEpoch], ['running', 2]);
    // A goes on, passes its checks (epoch 2 does not exist yet) and writes its wait.
    releaseA();
    await until(() => holder.describe().held.length === 0, 'A to return');
    assert.deepEqual(waits, [spec.runId]);
    assert.equal((await ownEpoch(spec.runId, 1)).state, 'waiting');
    const untouched = (await observer.admission.quotaOf('ada')).entries.find(
      item => item.runId === spec.runId
    );
    assert.deepEqual(
      [untouched.state, untouched.claimEpoch],
      ['running', 2],
      'A leaves the entry the takeover moved to B'
    );
    // B creates epoch 2, finds epoch 1 waiting, and copies the wait.
    stall.release();
    await until(
      async () => (await observer.store.read(spec.runId)).latestEpoch === 2,
      'B to create its epoch'
    );
    await observer.idle();
    const job = await observer.store.read(spec.runId);
    assert.equal(job.state, 'waiting');
    assert.deepEqual(job.latest.waitingOn, { kind: 'approval', id: 'int-1' });
    assert.equal(hosts.executions.length, 1, 'B ran nothing');
    const entry = (await observer.admission.quotaOf('ada')).entries.find(
      item => item.runId === spec.runId
    );
    assert.equal(entry.state, 'waiting');
    assert.deepEqual(await slotsOf(observer), [], 'a waiting run holds no slot');
  });
});

describe('a stale holder whose listing cannot be read', () => {
  it('starts no model call and runs no tool: the check fails closed', async () => {
    const clock = createFakeClock();
    const tools = [];
    const hosts = workHost();
    // The work of this case: a write tool after a model call, as the loop orders them.
    hosts.host.execute = async ({ head, handle }) => {
      hosts.executions.push({ runId: head.runId, epoch: handle.epoch });
      hosts.holds.push(currentHold());
      const gate = gates.get(`${head.runId}#${handle.epoch}`);
      if (gate) await gate;
      await checkHold('model');
      hosts.calls.push({ runId: head.runId, epoch: handle.epoch });
      await checkHold('tool');
      tools.push(handle.epoch);
      return { state: 'done', code: 'DONE' };
    };
    const gates = new Map();
    const holder = executorOf(A, { hosts, clock });
    const observer = executorOf(B, { hosts, clock });
    const spec = specOf();
    let releaseA;
    gates.set(`${spec.runId}#1`, new Promise(resolve => (releaseA = resolve)));
    await holder.submit(spec);
    await until(() => hosts.executions.length === 1, 'A to start');
    await silentFor(observer, clock);
    await until(
      async () => (await observer.store.read(spec.runId)).state === 'done',
      'B to end the job'
    );
    // A comes back while its listing of the run's claims fails.
    hosts.holds[0]._retryMs = 0;
    holder.store.highestEpoch = async () => {
      throw Object.assign(new Error('EMFILE'), { code: 'EMFILE' });
    };
    releaseA();
    await until(() => holder.describe().held.length === 0, 'A to return');
    assert.deepEqual(
      hosts.calls.map(call => call.epoch),
      [2],
      'A made no model call'
    );
    assert.deepEqual(tools, [2], 'A ran no tool');
    const job = await observer.store.read(spec.runId);
    assert.deepEqual([job.state, job.latestEpoch], ['done', 2]);
    assert.equal((await ownEpoch(spec.runId, 1)).state, 'running', 'A wrote nothing');
    assert.equal(eventCount('lease_lost'), 0, 'an unknown hold is not counted as lost');
  });
});

describe('the takeover time', () => {
  it('is never less than three heartbeats: a slow heartbeat is not taken for a stopped one', async () => {
    // Valid one by one, and a takeover of every healthy run together.
    platform.runs.heartbeatMs = 300_000;
    platform.runs.takeoverMs = 180_000;
    const clock = createFakeClock();
    const hosts = workHost();
    const holder = executorOf(A, { hosts, clock });
    const observer = executorOf(B, { hosts, clock });
    assert.equal(observer._takeoverMs(), 900_000);
    const spec = specOf();
    const release = hosts.gate(spec.runId, 1);
    await holder.submit(spec);
    await until(() => hosts.executions.length === 1, 'A to start');
    await observer.sweep();
    // Past the configured takeover time, before the next heartbeat is even due.
    clock.advance(240_000);
    assert.deepEqual((await observer.sweep()).takenOver, []);
    // Three heartbeats without a sign of life.
    clock.advance(900_000 - 240_000);
    assert.deepEqual((await observer.sweep()).takenOver, [spec.runId]);
    await until(() => hosts.executions.length === 2, 'B to start');
    release();
    await until(() => holder.describe().held.length === 0, 'A to return');
    await observer.idle();
  });
});

describe('two workers', () => {
  it('race 200 jobs without a double run', async () => {
    const hosts = workHost({ steps: 1 });
    const clock = createFakeClock();
    const workers = [executorOf(A, { hosts, clock }), executorOf(B, { hosts, clock })];
    const specs = Array.from({ length: 200 }, (_, index) =>
      specOf({ principal: PRINCIPALS[index % PRINCIPALS.length] })
    );
    for (const [index, spec] of specs.entries()) {
      await workers[index % 2].submit(spec, { poke: false });
    }
    // Both claim everything at once, then sweep until all ended.
    await Promise.all(specs.flatMap(spec => workers.map(worker => worker.poke(spec.runId))));
    for (let round = 0; round < 20; round += 1) {
      await Promise.all(workers.map(worker => worker.idle()));
      const states = await Promise.all(specs.map(spec => workers[0].store.read(spec.runId)));
      if (states.every(job => job.state === 'done')) break;
      await Promise.all(workers.map(worker => worker.sweep()));
    }
    const runs = new Map();
    for (const execution of hosts.executions) {
      runs.set(execution.runId, (runs.get(execution.runId) || 0) + 1);
    }
    assert.equal(runs.size, 200);
    assert.deepEqual(
      [...runs.values()].filter(count => count !== 1),
      [],
      'no job ran twice'
    );
    assert.equal(hosts.calls.length, 200);
    // Each ended once. A claim that lost a record transition to the other
    // worker can leave an epoch the sweep fenced (`recovered`); the job then
    // ran under the next one, still once.
    for (const spec of specs) {
      const job = await workers[0].store.read(spec.runId);
      assert.equal(job.state, 'done', spec.runId);
      const ran = hosts.executions.find(execution => execution.runId === spec.runId);
      assert.equal(ran.epoch, job.latestEpoch, spec.runId);
    }
  });

  for (const skewMs of [30_000, -30_000]) {
    it(`a clock ${skewMs > 0 ? 'ahead' : 'behind'} by 30 s changes nothing: no takeover while the heartbeat moves, takeover only after takeoverMs on the observer's clock`, async () => {
      const holderClock = createFakeClock();
      const observerClock = createFakeClock({ start: FAKE_CLOCK_START + skewMs });
      const hosts = workHost({ steps: 1 });
      const holder = executorOf(A, { hosts, clock: holderClock });
      const observer = executorOf(B, { hosts, clock: observerClock });
      const specs = [specOf(), specOf(), specOf()];
      const releases = specs.map(spec => hosts.gate(spec.runId, 1));
      for (const spec of specs) await holder.submit(spec);
      await until(() => hosts.executions.length === 3, 'A to start all');
      const advance = ms => {
        holderClock.advance(ms);
        observerClock.advance(ms);
      };
      for (let round = 0; round < 8; round += 1) {
        for (const held of holder._held.values()) await holder._heartbeat(held);
        assert.deepEqual((await observer.sweep()).takenOver, [], `round ${round}`);
        advance(60_000);
      }
      // The last heartbeat, seen by the observer; then the heartbeat stops. Just
      // under the takeover time on the observer's clock, nothing happens.
      for (const held of holder._held.values()) await holder._heartbeat(held);
      await observer.sweep();
      advance(TAKEOVER_MS - 1_000);
      assert.deepEqual((await observer.sweep()).takenOver, []);
      advance(1_000);
      assert.deepEqual(
        (await observer.sweep()).takenOver.sort(byCodeUnit),
        specs.map(spec => spec.runId).sort(byCodeUnit)
      );
      await until(() => hosts.executions.length === 6, 'B to continue all');
      for (const release of releases) release();
      await until(() => holder.describe().held.length === 0, 'A to return');
      await observer.idle();
      for (const spec of specs) {
        const job = await observer.store.read(spec.runId);
        assert.deepEqual([job.state, job.latestEpoch], ['done', 2]);
      }
      assert.deepEqual(
        hosts.calls.map(call => call.epoch),
        [2, 2, 2],
        'only the new holder worked'
      );
    });
  }
});

describe('stop', () => {
  it('a stop of a run another worker holds sets cancelRequested and reaches that worker over the bus', async () => {
    const hosts = workHost();
    const bus = busOf();
    const holder = executorOf(A, { hosts, bus });
    const other = executorOf(B, { hosts, bus: busOf() });
    holder.start();
    const spec = specOf();
    const release = hosts.gate(spec.runId, 1);
    await holder.submit(spec);
    await until(() => hosts.executions.length === 1, 'A to start');
    const result = await other.cancel(spec.runId);
    assert.deepEqual(result, { state: 'running', stopRequested: true });
    assert.equal((await other.store.read(spec.runId)).cancelRequested, true);
    assert.deepEqual(other.bus.published, [[BUS_STOP, { runId: spec.runId }]]);
    // The bus delivers the hint to the holder, which aborts its run.
    bus.handlers.get(BUS_STOP)({ runId: spec.runId });
    assert.equal(holder._held.get(spec.runId).controller.signal.reason.code, 'STOP_REQUESTED');
    release();
    await until(() => holder.describe().held.length === 0, 'A to return');
  });
});

describe('fencing helpers', () => {
  it('assertHolder passes for the highest epoch only', async () => {
    const store = { highestEpoch: async () => 3 };
    await assertHolder(store, 'r', 3);
    await assert.rejects(assertHolder(store, 'r', 2, { point: 'tool' }), error => {
      assert.ok(isLeaseLost(error));
      assert.equal(error.name, 'AbortError', 'the loop reads it as an abort');
      assert.deepEqual([error.epoch, error.highest, error.point], [2, 3, 'tool']);
      return true;
    });
  });

  it('a hold that failed once keeps failing; an unreadable listing stops every point but the heartbeat; an ended hold passes', async () => {
    let highest = 1;
    let failReads = 0;
    let reads = 0;
    const store = {
      highestEpoch: async () => {
        reads += 1;
        if (failReads > 0) {
          failReads -= 1;
          throw Object.assign(new Error('EIO'), { code: 'EIO' });
        }
        return highest;
      }
    };
    const lost = [];
    const hold = new Hold({
      runId: 'r',
      epoch: 1,
      store,
      retryMs: 0,
      onLost: error => lost.push(error)
    });
    await hold.check('model');
    // A read that fails once is read again, and passes.
    failReads = 1;
    reads = 0;
    await hold.check('model');
    assert.equal(reads, 2, 'read again');
    // A listing that cannot be read at all: the point stops (fails closed).
    for (const point of ['model', 'step', 'tool', 'materializeAssistantTurn', 'transition']) {
      failReads = HOLD_READ_ATTEMPTS;
      reads = 0;
      await assert.rejects(hold.check(point), error => {
        assert.ok(error instanceof HolderUnknownError, point);
        assert.equal(isLeaseLost(error), false, 'not told that another process continues');
        assert.equal(error.point, point);
        return true;
      });
      assert.equal(reads, HOLD_READ_ATTEMPTS, `${point}: read ${HOLD_READ_ATTEMPTS} times`);
    }
    // The heartbeat starts nothing: it passes after one failed read.
    failReads = HOLD_READ_ATTEMPTS;
    reads = 0;
    await hold.check('heartbeat');
    assert.equal(reads, 1);
    failReads = 0;
    // An unknown hold is not a lost one: the next check that reads passes.
    assert.equal(hold.lost, null);
    await hold.check('model');
    highest = 2;
    await assert.rejects(hold.check('tool'), LeaseLostError);
    highest = 1;
    await assert.rejects(hold.check('tool'), LeaseLostError, 'stays lost');
    assert.equal(lost.length, 1, 'told once');
    assert.equal(hold.staleCall, true, 'a model call was out since the last check');
    const done = new Hold({ runId: 'r', epoch: 1, store: { highestEpoch: async () => 9 } });
    done.ended = true;
    await done.check('model');
  });

  it('the async context carries the hold; outside a job nothing is checked', async () => {
    await checkHold('model');
    assert.equal(currentEpoch(), null);
    const hold = new Hold({ runId: 'r', epoch: 4, store: { highestEpoch: async () => 4 } });
    await runWithHold(hold, async () => {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(currentHold(), hold);
      assert.equal(currentEpoch(), 4);
      await checkHold('model');
    });
  });

  it('late records of a superseded holder are left out of the journal', () => {
    const at = new Date().toISOString();
    const event = (seq, type, epoch, data = {}) => ({ seq, ts: at, runId: 'r', type, data, epoch });
    const events = [
      event(1, RUN_LOG_EVENTS.RUN_START, 1),
      event(2, RUN_LOG_EVENTS.MESSAGE_ASSISTANT, 1, { content: 'before', toolCalls: [] }),
      // The new holder read up to seq 2 and continued.
      event(3, RUN_LOG_EVENTS.RUN_RESUMED, 2, { attempt: 2, reason: 'takeover' }),
      // The old holder went on writing after the takeover.
      event(3, RUN_LOG_EVENTS.TOOL_CALL, 1, { callId: 'late' }),
      event(4, RUN_LOG_EVENTS.RUN_END, 1, { status: 'completed' }),
      event(4, RUN_LOG_EVENTS.REQUEST_HEADER, 2, {
        reason: 'initial',
        messages: [],
        messageCount: 0
      })
    ];
    const { events: kept, late } = dropLateRecords(events);
    assert.deepEqual(
      late.map(e => [e.seq, e.type]),
      [
        [3, RUN_LOG_EVENTS.TOOL_CALL],
        [4, RUN_LOG_EVENTS.RUN_END]
      ]
    );
    assert.equal(kept.length, 4);
    // The old holder's late end does not end the journal.
    assert.equal(readJournal(events).ended, null);
    // Without a takeover nothing is dropped.
    assert.equal(dropLateRecords(events.slice(0, 2)).events.length, 2);
    // A new holder that found nothing on disk starts afresh: its run/start
    // marks the position, and the old holder's records flushed later are late.
    const fresh = [
      event(1, RUN_LOG_EVENTS.RUN_START, 2),
      event(1, RUN_LOG_EVENTS.RUN_START, 1),
      event(2, RUN_LOG_EVENTS.TOOL_CALL, 1, { callId: 'late' }),
      event(2, RUN_LOG_EVENTS.TOOL_CALL, 2, { callId: 'own' })
    ];
    assert.deepEqual(
      dropLateRecords(fresh).late.map(e => [e.seq, e.epoch]),
      [
        [1, 1],
        [2, 1]
      ]
    );
  });
});
