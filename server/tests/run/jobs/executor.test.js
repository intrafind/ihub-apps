// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The run executor (`services/run/jobs/RunExecutor.js`) over the real job
 * store, admission records and claim (`claim.js`), with a probe host in place
 * of a model run: it counts how often a run executes (the model-call counter
 * of these cases) and holds a run open until the test lets it end.
 *
 * Covered: admission in three steps (`RUN_QUEUE_FULL` over the quota, a job
 * that cannot be created gives its place back, a sweep against an admission
 * in flight), the pools (a full unattended pool does not block an interactive
 * run; a waiting run holds no slot), the sweep (lost settles, claims stopped
 * before their create, recovered behind a fence, stray slots), the ground
 * `exited` (a killed worker, an earlier start; a silent but live holder is
 * left alone), and the shutdown order (the end is the last act; a run that
 * does not return within the grace is settled once on the ground `exited`).
 *
 * Run: node --test server/tests/run/jobs/executor.test.js
 */
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// The harness first: it isolates the contents directory before the server loads.
import { startGoldenEnv } from '../../golden/harness.js';
import {
  JobRecordError,
  JobStore,
  RUN_CLAIMS_NAMESPACE
} from '../../../services/run/jobs/JobStore.js';
import { createJobSeal } from '../../../services/run/jobs/jobSeal.js';
import { Admission, AdmissionStore, RUN_QUEUE_FULL } from '../../../services/run/jobs/admission.js';
import {
  END_REFUSED,
  RunExecutor,
  SHUTTING_DOWN,
  TOO_MANY_WAITING,
  poolOfHead
} from '../../../services/run/jobs/RunExecutor.js';
import { epochKey } from '../../../services/run/jobs/lease.js';
import { stalledWriter } from '../../helpers/stalledWriter.js';
import { createFakeClock } from '../../helpers/fakeClock.js';

const KEY = '34'.repeat(32);
const BOOT = 'bootx';
const A = `${BOOT}:0:4101`;
const B = `${BOOT}:1:4102`;

const GROUPS = {
  groups: {
    users: { id: 'users', permissions: { apps: ['desk'], models: ['gpt'], prompts: [] } },
    interns: {
      id: 'interns',
      inherits: ['users'],
      permissions: { apps: ['desk'], models: ['gpt'], prompts: [] },
      runLimits: { maxWaitingPerUser: 1, unattended: { maxConcurrentPerUser: 1 } }
    }
  }
};

let env;
let documents;
let platform;
let users;
const lookupUser = userId =>
  Object.hasOwn(users, userId) ? { found: true, record: users[userId] } : { found: false };

before(async () => {
  env = await startGoldenEnv({
    apps: [{ id: 'desk', name: { en: 'Desk' }, enabled: true }],
    groups: GROUPS
  });
  documents = env.storage.provider.documents;
});

after(async () => {
  await env?.stop();
});

let sequence = 0;
beforeEach(() => {
  platform = { runs: { unattended: { maxConcurrent: 4, maxConcurrentPerUser: 4 } } };
  users = {
    ada: { id: 'ada', active: true, internalGroups: ['users'] },
    ivy: { id: 'ivy', active: true, internalGroups: ['interns'] }
  };
});

/** A host that counts executions and holds a run until the test ends it. */
function probe() {
  const executed = [];
  const ended = [];
  const paused = [];
  const gates = new Map();
  const host = {
    async execute({ head, signal }) {
      executed.push(head.runId);
      const gate = gates.get(head.runId);
      if (!gate) return { state: 'done', code: 'DONE' };
      return gate.wait(signal);
    },
    async onEnded(head, end) {
      ended.push([head.runId, end.code]);
    },
    async onPaused(head, refusal) {
      paused.push([head.runId, refusal.code]);
    }
  };
  /** Hold `runId` open: `release(outcome)` ends it; it ends on abort unless `deaf`. */
  const hold = (runId, { deaf = false } = {}) => {
    let release;
    let started;
    const startedP = new Promise(resolve => (started = resolve));
    const done = new Promise(resolve => (release = resolve));
    gates.set(runId, {
      wait(signal) {
        started();
        if (!deaf) {
          signal.addEventListener('abort', () =>
            release({
              state: 'failed',
              code: signal.reason?.code === 'SHUTDOWN' ? 'INTERRUPTED' : 'STOPPED'
            })
          );
        }
        return done;
      }
    });
    return {
      started: startedP,
      release: outcome => release(outcome || { state: 'done', code: 'DONE' })
    };
  };
  return { host, executed, ended, paused, hold };
}

const quietBus = () => ({
  published: [],
  publish(type, payload) {
    this.published.push([type, payload]);
    return true;
  },
  subscribe: () => () => {},
  request: async () => null
});

/**
 * The executors of the current case; stopped after it, so none claims in the next one.
 * The shutdown's grace can end before a claim in flight has decided, and that claim
 * still writes its quota entry and slot. Each case clears those records first, so
 * wait for the claims (and a pump or sweep in flight) too: nothing of this case may
 * write into the next one's records. Not `idle()`: a held run whose host never
 * returns would keep it pending.
 */
const created = [];
afterEach(async () => {
  for (const executor of created.splice(0)) {
    await executor.shutdown({ graceMs: 50 });
    await Promise.allSettled([
      ...executor._claiming.values(),
      ...(executor._pumping ? [executor._pumping] : []),
      ...(executor._sweeping ? [executor._sweeping] : [])
    ]);
  }
});

function executorOf(
  workerId,
  { hosts, clock, pause, groundOf, storePause, admissionPause, submitterGraceMs, timers } = {}
) {
  const now = clock?.now || Date.now;
  const executor = new RunExecutor({
    store: new JobStore({
      documents,
      seal: createJobSeal({ keySource: () => KEY }),
      now,
      pause: storePause,
      onIntegrity: () => {}
    }),
    admission: new Admission({
      store: new AdmissionStore({ documents, now, pause: admissionPause }),
      now
    }),
    recipeFor: () => hosts?.host ?? null,
    workerId,
    now,
    platform: () => platform,
    claimOptions: { lookupUser, documents },
    groundOf: groundOf || (async () => null),
    bus: quietBus(),
    pause,
    ...(submitterGraceMs !== undefined ? { submitterGraceMs } : {}),
    ...(timers ? { timers } : {})
  });
  created.push(executor);
  return executor;
}

function specOf({ principal = 'ada', origin = 'schedule', model = 'gpt', runId } = {}) {
  sequence += 1;
  return {
    runId: runId || `x${sequence}-${Date.now().toString(36)}`,
    kind: 'test',
    origin,
    recipe: { source: 'probe' },
    principalRef: {
      type: 'user',
      id: principal,
      authMode: 'local',
      groups: users[principal]?.internalGroups || ['users'],
      capturedAt: new Date().toISOString()
    },
    ownerId: principal,
    model
  };
}

/**
 * Let the executors finish what they claimed and run, then check. No timer:
 * `idle()` resolves once nothing is in flight in that executor.
 */
async function until(check, what, executors = created) {
  for (let round = 0; round < 5; round += 1) {
    await Promise.all(executors.map(executor => executor.idle()));
    if (await check()) return;
  }
  assert.fail(`expected ${what}`);
}

const stateOf = async (executor, runId) => (await executor.store.read(runId))?.state ?? null;
const entriesOf = async (executor, principal = 'ada') =>
  (await executor.admission.quotaOf(principal)).entries;
const slotsOf = async (executor, pool = 'unattended') =>
  (await executor.admission.poolOf(pool)).slots;

async function clearRecords() {
  for (const namespace of ['run-admission', 'run-pools']) {
    const page = await documents.list(namespace, { limit: 1000 });
    for (const item of page.items) await documents.delete(namespace, item.key);
  }
}

describe('admission', () => {
  beforeEach(clearRecords);

  it('submits, claims, runs and ends a run, and gives back its place', async () => {
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const spec = specOf();
    const submitted = await executor.submit(spec);
    assert.deepEqual(submitted, { runId: spec.runId, created: true });
    await until(async () => (await stateOf(executor, spec.runId)) === 'done', 'the run to end');
    assert.deepEqual(hosts.executed, [spec.runId]);
    // The end is written first, then the place is given back.
    await until(async () => (await entriesOf(executor)).length === 0, 'the place to be free');
    assert.deepEqual(await slotsOf(executor), []);
  });

  it('over the quota a new run is refused with RUN_QUEUE_FULL (429)', async () => {
    platform.runs.maxQueuedPerUser = 1;
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const first = specOf();
    const gate = hosts.hold(first.runId);
    await executor.submit(first);
    await gate.started;
    await assert.rejects(executor.submit(specOf()), error => {
      assert.equal(error.code, RUN_QUEUE_FULL);
      assert.equal(error.status, 429);
      return true;
    });
    assert.equal((await entriesOf(executor)).length, 1);
    gate.release();
    await until(async () => (await entriesOf(executor)).length === 0, 'the place to be free');
    const next = specOf();
    await executor.submit(next);
    await until(async () => (await stateOf(executor, next.runId)) === 'done', 'the next run');
  });

  it('a submit made twice is one job (two due-finders, one slot)', async () => {
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const spec = specOf();
    const gate = hosts.hold(spec.runId);
    await executor.submit(spec);
    await gate.started;
    const again = await executor.submit(spec);
    assert.equal(again.created, false);
    gate.release();
    await until(async () => (await stateOf(executor, spec.runId)) === 'done', 'the run to end');
    assert.equal((await executor.submit(spec)).created, false);
    assert.deepEqual(hosts.executed, [spec.runId], 'executed once');
    await until(async () => (await entriesOf(executor)).length === 0, 'the place to be free');
  });

  it('a job document that cannot be created releases the place: the next submit is admitted', async () => {
    platform.runs.maxQueuedPerUser = 1;
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const create = executor.store.create.bind(executor.store);
    let fail = true;
    executor.store.create = async spec => {
      if (fail) {
        fail = false;
        throw new Error('disk full');
      }
      return create(spec);
    };
    await assert.rejects(executor.submit(specOf()), /disk full/);
    assert.deepEqual(await entriesOf(executor), []);
    const next = specOf();
    await executor.submit(next);
    await until(async () => (await stateOf(executor, next.runId)) === 'done', 'the next run');
  });

  it('a sweep during an admission in flight leaves it; past two sweeps the late admitter refuses', async () => {
    platform.runs.maxQueuedPerUser = 1;
    const hosts = probe();
    // One sweep in the pause: the run is acknowledged and counted once.
    let stall = stalledWriter({ at: 'submit.afterReserve' });
    let admitter = executorOf(A, { hosts, pause: stall.pause });
    const sweeper = executorOf(B, { hosts });
    const spec = specOf();
    const gate = hosts.hold(spec.runId);
    let submitted = admitter.submit(spec);
    await stall.reached;
    await sweeper.sweep();
    stall.release();
    assert.equal((await submitted).created, true);
    await gate.started;
    assert.equal((await entriesOf(admitter)).length, 1);
    gate.release();
    await until(async () => (await entriesOf(admitter)).length === 0, 'the first run to end');

    // Longer than two sweeps: the reservation is removed and given away.
    stall = stalledWriter({ at: 'submit.afterReserve' });
    admitter = executorOf(A, { hosts, pause: stall.pause });
    const late = specOf();
    submitted = admitter.submit(late);
    await stall.reached;
    await sweeper.sweep();
    await sweeper.sweep();
    assert.deepEqual(await entriesOf(sweeper), []);
    const other = specOf();
    const otherGate = hosts.hold(other.runId);
    await sweeper.submit(other);
    await otherGate.started;
    stall.release();
    await assert.rejects(submitted, error => error.code === RUN_QUEUE_FULL);
    assert.equal(await stateOf(admitter, late.runId), null, 'the late job was deleted');
    assert.equal(
      (await entriesOf(admitter)).length,
      1,
      'never more acknowledged runs than the quota'
    );
    otherGate.release();
    await until(async () => (await entriesOf(admitter)).length === 0, 'the other run to end');
    assert.ok(!hosts.executed.includes(late.runId));
  });

  it('a claim for a run that is not in the record ends it as RUN_QUEUE_FULL, with no run', async () => {
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const spec = specOf();
    await executor.submit(spec, { poke: false });
    // The record is restored from a backup without the run.
    await clearRecords();
    await executor.poke(spec.runId);
    assert.equal(await stateOf(executor, spec.runId), 'failed');
    assert.equal((await executor.store.read(spec.runId)).latest.endState.code, RUN_QUEUE_FULL);
    assert.deepEqual(hosts.executed, []);
    assert.deepEqual(hosts.ended, [[spec.runId, RUN_QUEUE_FULL]]);
  });
});

describe('pools', () => {
  beforeEach(clearRecords);

  it('with the unattended pool full an interactive run on the same model still starts', async () => {
    platform.runs.unattended.maxConcurrent = 1;
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const first = specOf();
    const gate = hosts.hold(first.runId);
    await executor.submit(first);
    await gate.started;
    const second = specOf();
    await executor.submit(second);
    await executor.sweep();
    assert.equal(await stateOf(executor, second.runId), 'queued', 'the unattended pool is full');
    const interactive = specOf({ origin: 'person' });
    assert.equal(poolOfHead({ origin: 'person' }), 'interactive');
    const interactiveGate = hosts.hold(interactive.runId);
    await executor.submit(interactive);
    await interactiveGate.started; // it runs while the unattended pool is full
    assert.equal(await stateOf(executor, second.runId), 'queued');
    interactiveGate.release();
    gate.release();
    await until(async () => (await stateOf(executor, second.runId)) === 'done', 'the queued run');
  });

  it("a member of a lowering group runs one at a time, the group's cap", async () => {
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const first = specOf({ principal: 'ivy' });
    const gate = hosts.hold(first.runId);
    await executor.submit(first);
    await gate.started;
    const second = specOf({ principal: 'ivy' });
    await executor.submit(second);
    assert.equal(await stateOf(executor, second.runId), 'queued');
    gate.release();
    await until(async () => (await stateOf(executor, second.runId)) === 'done', 'the second run');
  });

  it('a waiting run holds no slot; a wake continues it with a new claim', async () => {
    platform.runs.unattended.maxConcurrent = 1;
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const waiter = specOf();
    let firstTime = true;
    const execute = hosts.host.execute;
    hosts.host.execute = async args => {
      if (args.head.runId === waiter.runId && firstTime) {
        firstTime = false;
        hosts.executed.push(waiter.runId);
        return { wait: { kind: 'approval', id: 'int-1' } };
      }
      return execute(args);
    };
    await executor.submit(waiter);
    await until(async () => (await entriesOf(executor))[0]?.state === 'waiting', 'the wait');
    assert.equal(await stateOf(executor, waiter.runId), 'waiting');
    assert.deepEqual(await slotsOf(executor), []);
    const other = specOf();
    await executor.submit(other);
    await until(async () => (await stateOf(executor, other.runId)) === 'done', 'the other run');
    await executor.wake(waiter.runId);
    await until(async () => (await stateOf(executor, waiter.runId)) === 'done', 'the wake');
    const job = await executor.store.read(waiter.runId);
    assert.equal(job.latestEpoch, 2);
    assert.deepEqual(
      hosts.executed.filter(id => id === waiter.runId).length,
      2,
      'executed before the wait and after the wake'
    );
  });
});

describe("the submitter's grace", () => {
  beforeEach(clearRecords);

  /** The interactive pool full with one held run; a second run queued without a poke. */
  async function fullPoolAndQueued(executor, hosts) {
    platform.runs.maxConcurrent = 1;
    const first = specOf({ origin: 'person' });
    const gate = hosts.hold(first.runId);
    await executor.submit(first);
    await gate.started;
    const second = specOf({ origin: 'person' });
    await executor.submit(second, { poke: false });
    return { gate, second };
  }

  it('a run its submitter could not claim takes the next free place at once', async () => {
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const { gate, second } = await fullPoolAndQueued(executor, hosts);
    // The submitter pokes, the pool is full, and it gives the run to the queue.
    assert.notEqual((await executor.poke(second.runId))?.ok, true);
    executor.releaseToQueue(second.runId);
    gate.release();
    // No sweep and no grace: the place the first run gave back is the second's.
    await until(async () => (await stateOf(executor, second.runId)) === 'done', 'the second run');
  });

  it('a run still in its grace is taken by a pump when the grace ends, not at the next sweep', async () => {
    const hosts = probe();
    const clock = createFakeClock();
    // The timer of the pump due at the end of the grace, fired by the test.
    const due = [];
    const timers = {
      setTimeout: (fn, ms) => {
        const timer = { fn, ms, unref() {} };
        due.push(timer);
        return timer;
      },
      clearTimeout: timer => {
        const at = due.indexOf(timer);
        if (at !== -1) due.splice(at, 1);
      }
    };
    const executor = executorOf(A, { hosts, clock, submitterGraceMs: 10_000, timers });
    const { gate, second } = await fullPoolAndQueued(executor, hosts);
    clock.advance(2000);
    gate.release();
    await executor.idle();
    // Within the grace the pump left it to its submitter, and set a pump for its end.
    assert.equal(await stateOf(executor, second.runId), 'queued');
    assert.equal(due.length, 1);
    assert.ok(due[0].ms > 7000 && due[0].ms <= 8001, `due in ${due[0].ms} ms`);
    // The grace ends: that pump, not the next sweep, takes the run.
    clock.advance(8001);
    due.shift().fn();
    await until(async () => (await stateOf(executor, second.runId)) === 'done', 'the second run');
  });
});

describe('the pump', () => {
  beforeEach(clearRecords);

  it('claims no further run of a pool and model that answered POOL_FULL in the same pass', async () => {
    platform.runs.unattended.maxConcurrent = 1;
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const first = specOf();
    const gate = hosts.hold(first.runId);
    await executor.submit(first);
    await gate.started;
    const queued = [];
    for (let i = 0; i < 5; i += 1) {
      const spec = specOf();
      queued.push(spec.runId);
      await executor.submit(spec, { poke: false });
    }
    const startClaim = executor.admission.startClaim.bind(executor.admission);
    const claimed = [];
    executor.admission.startClaim = async (principalId, runId, options) => {
      claimed.push(runId);
      return startClaim(principalId, runId, options);
    };
    await executor._pump();
    assert.equal(claimed.length, 1, 'one claim learns that the pool is full');
    for (const runId of queued) assert.equal(await stateOf(executor, runId), 'queued');
    gate.release();
    await until(
      async () =>
        (await Promise.all(queued.map(id => stateOf(executor, id)))).every(s => s === 'done'),
      'the queued runs'
    );
  });
});

describe('the sweep', () => {
  beforeEach(clearRecords);

  it('frees the place of a lost settle (the job ended, its holder died before it gave it back)', async () => {
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const spec = specOf();
    await executor.submit(spec, { poke: false });
    const planned = await executor.store.planClaim(spec.runId, { reason: 'start', workerId: A });
    await executor.admission.startClaim('ada', spec.runId, { epoch: 1, claimBy: A });
    await executor.admission.takeSlot('unattended', { runId: spec.runId, epoch: 1, model: 'gpt' });
    const claimed = await executor.store.claim(planned.plan);
    await executor.store.transition(claimed.handle, 'finish', {
      state: 'done',
      endState: { code: 'DONE' }
    });
    const report = await executorOf(B, { hosts }).sweep();
    assert.deepEqual(report.removed, [spec.runId]);
    assert.deepEqual(await slotsOf(executor), []);
    assert.deepEqual(await entriesOf(executor), []);
  });

  it('a claim stopped between its record and its job is back to queued at the second sweep', async () => {
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const spec = specOf();
    await executor.submit(spec, { poke: false });
    await executor.admission.startClaim('ada', spec.runId, { epoch: 1, claimBy: A });
    await executor.admission.takeSlot('unattended', { runId: spec.runId, epoch: 1, model: 'gpt' });
    const sweeper = executorOf(B, { hosts });
    // The pump after the sweep would claim it; keep it out to see the record.
    sweeper._pump = async () => {};
    assert.deepEqual((await sweeper.sweep()).recovered, []);
    assert.deepEqual((await sweeper.sweep()).recovered, [`${spec.runId}#1`]);
    const [entry] = await entriesOf(executor);
    assert.equal(entry.state, 'queued');
    assert.deepEqual(await slotsOf(executor), []);
    const fence = await documents.get(RUN_CLAIMS_NAMESPACE, epochKey(spec.runId, 1));
    assert.equal(fence.data.reason, 'recovered');
    assert.equal(fence.data.state, 'released');
    // The next claim takes the following epoch.
    await executor.poke(spec.runId);
    await until(async () => (await stateOf(executor, spec.runId)) === 'done', 'the run');
    // Epoch 1 is the fence; the next claim took epoch 2.
    assert.equal((await executor.store.read(spec.runId)).latestEpoch, 2);
  });

  it('a claimer paused after its entry: the fence makes its create fail; it starts nothing', async () => {
    platform.runs.unattended.maxConcurrent = 1;
    const hosts = probe();
    const stall = stalledWriter({ at: 'claim.afterEntry' });
    const claimer = executorOf(A, { hosts, pause: stall.pause });
    const other = executorOf(B, { hosts });
    other._pump = async () => {};
    const first = specOf();
    await claimer.submit(first, { poke: false });
    const claiming = claimer.poke(first.runId);
    await stall.reached;
    await other.sweep();
    await other.sweep();
    // Worker B takes the only slot for another run.
    const second = specOf();
    const gate = hosts.hold(second.runId);
    await other.submit(second);
    await gate.started;
    stall.release();
    await claiming;
    assert.deepEqual(hosts.executed, [second.runId], 'the paused claimer made no run');
    assert.ok((await slotsOf(claimer)).length <= 1, 'never more running runs than slots');
    gate.release();
    await until(async () => (await stateOf(other, second.runId)) === 'done', 'the second run');
    await other._pumpSoon?.();
    await claimer.poke(first.runId);
    await until(async () => (await stateOf(claimer, first.runId)) === 'done', 'the first run');
    assert.ok((await claimer.store.read(first.runId)).latestEpoch >= 2, 'under the next epoch');
  });

  it('a claimer paused after its slot: the sweep frees the slot; the claimer starts nothing', async () => {
    platform.runs.unattended.maxConcurrent = 1;
    const hosts = probe();
    const stall = stalledWriter({ at: 'claim.afterSlot' });
    const claimer = executorOf(A, { hosts, pause: stall.pause });
    const other = executorOf(B, { hosts });
    other._pump = async () => {};
    const first = specOf();
    await claimer.submit(first, { poke: false });
    const claiming = claimer.poke(first.runId);
    await stall.reached;
    await other.sweep();
    const report = await other.sweep();
    assert.deepEqual(report.recovered, [`${first.runId}#1`]);
    assert.deepEqual(await slotsOf(claimer), [], 'the slot of the fenced epoch is free');
    const second = specOf();
    const gate = hosts.hold(second.runId);
    await other.submit(second);
    await gate.started;
    stall.release();
    const result = await claiming;
    assert.equal(result.ok, false);
    assert.deepEqual(hosts.executed, [second.runId]);
    assert.equal((await slotsOf(claimer)).length, 1, 'only the slot of the run that runs');
    gate.release();
    await until(async () => (await stateOf(other, second.runId)) === 'done', 'the second run');
  });

  it('a claimer that creates its epoch just before the fence keeps the job and the slot', async () => {
    const hosts = probe();
    const fenceStall = stalledWriter({
      at: 'claim.beforeCreate',
      match: info => info.reason === 'recovered'
    });
    const claimStall = stalledWriter({ at: 'claim.afterSlot' });
    const claimer = executorOf(A, { hosts, pause: claimStall.pause });
    const sweeper = executorOf(B, { hosts, storePause: fenceStall.pause });
    sweeper._pump = async () => {};
    const spec = specOf();
    const gate = hosts.hold(spec.runId);
    await claimer.submit(spec, { poke: false });
    const claiming = claimer.poke(spec.runId);
    await claimStall.reached;
    await sweeper.sweep();
    const sweeping = sweeper.sweep();
    await fenceStall.reached; // the sweep is about to create the fence
    claimStall.release();
    await claiming; // the claimer created its epoch first
    await gate.started;
    fenceStall.release();
    const report = await sweeping;
    assert.deepEqual(report.recovered, []);
    const [entry] = await entriesOf(claimer);
    assert.equal(entry.state, 'running');
    assert.equal(entry.sightings, 0, 'the sweep cleared its count');
    assert.equal((await slotsOf(claimer)).length, 1);
    gate.release();
    await until(async () => (await stateOf(claimer, spec.runId)) === 'done', 'the run');
  });

  it('frees a slot nobody holds at its second sighting', async () => {
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    await executor.admission.takeSlot('unattended', { runId: 'ghost', epoch: 1, model: 'gpt' });
    assert.deepEqual((await executor.sweep()).slotsFreed, []);
    assert.deepEqual((await executor.sweep()).slotsFreed, ['ghost#1']);
  });
});

describe('the ground `exited`', () => {
  beforeEach(clearRecords);

  it('a killed worker: its run is settled as interrupted at the next sweep, and its slot is free', async () => {
    const hosts = probe();
    const dead = executorOf(A, { hosts });
    const spec = specOf();
    const gate = hosts.hold(spec.runId, { deaf: true });
    await dead.submit(spec);
    await gate.started;
    assert.equal(await stateOf(dead, spec.runId), 'running');
    // The primary saw A exit and announced it (or answers with its list).
    const ended = new Set();
    const survivor = executorOf(B, {
      hosts,
      groundOf: async workerId => (ended.has(workerId) ? 'exited' : null)
    });
    assert.deepEqual((await survivor.sweep()).interrupted, [], 'alive: left alone');
    ended.add(A);
    assert.deepEqual((await survivor.sweep()).interrupted, [spec.runId]);
    const job = await survivor.store.read(spec.runId);
    assert.equal(job.state, 'failed');
    assert.equal(job.latest.endState.code, 'INTERRUPTED');
    assert.deepEqual(hosts.ended, [[spec.runId, 'INTERRUPTED']]);
    assert.deepEqual(await slotsOf(survivor), []);
    assert.deepEqual(await entriesOf(survivor), []);
    // Nothing is started a second time.
    await survivor.sweep();
    assert.deepEqual(hosts.executed, [spec.runId]);
  });

  it('asks the primary for the list when the announcement was dropped', async () => {
    const executor = executorOf(B);
    executor.bus.request = async type =>
      type === 'run-jobs:ended-workers' ? { ended: [A], live: [] } : null;
    assert.equal(await executor._defaultGround(A), 'exited');
    assert.equal(await executor._defaultGround(`${BOOT}:2:4103`), null);
  });

  it('a live worker paused past the takeover time keeps its run, its slot, and is the only holder', async () => {
    platform.runs.unattended.maxConcurrent = 1;
    const clock = createFakeClock();
    const hosts = probe();
    const holder = executorOf(A, { hosts, clock });
    const observer = executorOf(B, { hosts, clock });
    const spec = specOf();
    const gate = hosts.hold(spec.runId, { deaf: true });
    await holder.submit(spec);
    await gate.started;
    const queued = specOf();
    await observer.submit(queued);
    await observer.sweep();
    clock.advance(10 * 60 * 1000); // far past takeoverMs, no heartbeat
    const report = await observer.sweep();
    assert.deepEqual(report.interrupted, []);
    assert.deepEqual(report.silent, [spec.runId], 'logged, never acted on');
    const job = await observer.store.read(spec.runId);
    assert.equal(job.state, 'running');
    assert.equal(job.latestEpoch, 1, 'no epoch above the holder');
    assert.equal((await slotsOf(observer))[0].runId, spec.runId);
    assert.equal(await stateOf(observer, queued.runId), 'queued');
    gate.release();
    await until(async () => (await stateOf(holder, spec.runId)) === 'done', 'the held run');
    assert.deepEqual(
      hosts.executed.filter(id => id === spec.runId),
      [spec.runId]
    );
    await observer.sweep();
    await until(async () => (await stateOf(observer, queued.runId)) === 'done', 'the queued run');
  });

  it('forgets the heartbeat observation of a run once it ended', async () => {
    const hosts = probe();
    const holder = executorOf(A, { hosts });
    const observer = executorOf(B, { hosts });
    const spec = specOf();
    const gate = hosts.hold(spec.runId);
    await holder.submit(spec);
    await gate.started;
    await observer.sweep();
    assert.equal(observer._observed.size, 1, 'the live holder is observed');
    gate.release();
    await until(async () => (await stateOf(holder, spec.runId)) === 'done', 'the held run');
    await observer.sweep();
    assert.equal(observer._observed.size, 0);
  });
});

describe('failures while ending and sweeping', () => {
  beforeEach(clearRecords);

  it('a storage failure while giving back the place does not keep the run held', async () => {
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const releaseSlot = executor.admission.releaseSlot.bind(executor.admission);
    let failures = 0;
    executor.admission.releaseSlot = async (...args) => {
      if (failures === 0) {
        failures += 1;
        throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      }
      return releaseSlot(...args);
    };
    const spec = specOf();
    await executor.submit(spec);
    // Not `idle()`: a run that stayed held would keep it pending for good.
    // Each round lets the event loop finish pending storage callbacks; the cap
    // only ends the wait when the run stays held, so the asserts below fail.
    const settled = () => failures === 1 && executor.describe().held.length === 0;
    const giveUpAt = Date.now() + 10_000;
    while (!settled() && Date.now() < giveUpAt) {
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(failures, 1);
    assert.equal(await stateOf(executor, spec.runId), 'done', 'the end was written first');
    assert.deepEqual(executor.describe().held, [], 'the run is no longer held');
    // The sweep frees what the failed give-back left: the job is final.
    await executorOf(B, { hosts }).sweep();
    assert.deepEqual(await slotsOf(executor), []);
    assert.deepEqual(await entriesOf(executor), []);
  });

  it('a failed read in the sweep leaves the entry; the sweep goes on and claims what is queued', async () => {
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const unreadable = specOf();
    const queued = specOf();
    await executor.submit(unreadable, { poke: false });
    await executor.submit(queued, { poke: false });
    const sweeper = executorOf(B, { hosts });
    const read = sweeper.store.read.bind(sweeper.store);
    sweeper.store.read = async runId => {
      if (runId === unreadable.runId) {
        throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' });
      }
      return read(runId);
    };
    const report = await sweeper.sweep();
    assert.deepEqual(report.failed, [unreadable.runId]);
    assert.deepEqual(report.removed, [], 'a failed read is no proof that the run is gone');
    await until(async () => (await stateOf(sweeper, queued.runId)) === 'done', 'the queued run');
    const entries = await entriesOf(executor);
    assert.deepEqual(
      entries.map(entry => [entry.runId, entry.state]),
      [[unreadable.runId, 'queued']]
    );
    // Readable again: claimed and run.
    sweeper.store.read = read;
    await sweeper.sweep();
    await until(async () => (await stateOf(sweeper, unreadable.runId)) === 'done', 'the run');
  });

  it('a run that would wait while its owner has maxWaitingPerUser waiting ends as TOO_MANY_WAITING', async () => {
    platform.runs.maxWaitingPerUser = 1;
    const hosts = probe();
    hosts.host.execute = async ({ head }) => {
      hosts.executed.push(head.runId);
      return { wait: { kind: 'approval', id: `int-${head.runId}` } };
    };
    const executor = executorOf(A, { hosts });
    const first = specOf();
    const second = specOf();
    await executor.submit(first);
    await until(async () => (await stateOf(executor, first.runId)) === 'waiting', 'the wait');
    await executor.submit(second);
    await until(async () => (await stateOf(executor, second.runId)) === 'failed', 'the end');
    assert.equal((await executor.store.read(second.runId)).latest.endState.code, TOO_MANY_WAITING);
    assert.deepEqual(hosts.ended, [[second.runId, TOO_MANY_WAITING]]);
    assert.deepEqual(
      (await entriesOf(executor)).map(entry => [entry.runId, entry.state]),
      [[first.runId, 'waiting']]
    );
    assert.deepEqual(await slotsOf(executor), []);
  });

  it("a group's lower maxWaitingPerUser applies to its member's run at the wait", async () => {
    // The installation allows 50 waiting runs; the group `interns` allows one.
    const hosts = probe();
    hosts.host.execute = async ({ head }) => {
      hosts.executed.push(head.runId);
      return { wait: { kind: 'approval', id: `int-${head.runId}` } };
    };
    const executor = executorOf(A, { hosts });
    const first = specOf({ principal: 'ivy' });
    const second = specOf({ principal: 'ivy' });
    await executor.submit(first);
    await until(async () => (await stateOf(executor, first.runId)) === 'waiting', 'the wait');
    await executor.submit(second);
    await until(async () => (await stateOf(executor, second.runId)) === 'failed', 'the end');
    assert.equal((await executor.store.read(second.runId)).latest.endState.code, TOO_MANY_WAITING);
    assert.deepEqual(
      (await entriesOf(executor, 'ivy')).map(entry => [entry.runId, entry.state]),
      [[first.runId, 'waiting']]
    );
  });
});

describe('an end that could not be written', () => {
  beforeEach(clearRecords);

  const eio = () => Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });

  it('a failed wait write keeps the place; the sweep writes the wait again and the run waits', async () => {
    const hosts = probe();
    hosts.host.execute = async ({ head }) => {
      hosts.executed.push(head.runId);
      return { wait: { kind: 'approval', id: `int-${head.runId}` } };
    };
    const executor = executorOf(A, { hosts });
    const transition = executor.store.transition.bind(executor.store);
    let failures = 0;
    executor.store.transition = async (handle, event, update) => {
      if (event === 'wait' && failures === 0) {
        failures += 1;
        throw eio();
      }
      return transition(handle, event, update);
    };
    const spec = specOf();
    await executor.submit(spec);
    await executor.idle();
    assert.equal(failures, 1);
    assert.equal(await stateOf(executor, spec.runId), 'running');
    assert.deepEqual(
      (await entriesOf(executor)).map(entry => [entry.runId, entry.state]),
      [[spec.runId, 'running']],
      'the place is kept, so the run is not lost to the sweep'
    );
    assert.equal((await slotsOf(executor)).length, 1);
    await executor.sweep();
    assert.equal(await stateOf(executor, spec.runId), 'waiting');
    assert.deepEqual(
      (await entriesOf(executor)).map(entry => [entry.runId, entry.state]),
      [[spec.runId, 'waiting']]
    );
    assert.deepEqual(await slotsOf(executor), []);
  });

  it('a failed finish write is written again by the sweep, then the place is given back', async () => {
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const transition = executor.store.transition.bind(executor.store);
    let failures = 0;
    executor.store.transition = async (handle, event, update) => {
      if (event === 'finish' && failures === 0) {
        failures += 1;
        throw eio();
      }
      return transition(handle, event, update);
    };
    const spec = specOf();
    await executor.submit(spec);
    await executor.idle();
    assert.equal(await stateOf(executor, spec.runId), 'running');
    await executor.sweep();
    assert.equal(await stateOf(executor, spec.runId), 'done');
    assert.deepEqual(await entriesOf(executor), []);
    assert.deepEqual(await slotsOf(executor), []);
    assert.deepEqual(hosts.executed, [spec.runId], 'run once');
  });

  it('a failed move to waiting after a good wait write: the sweep moves it, and a wake runs it', async () => {
    const hosts = probe();
    let firstTime = true;
    const execute = hosts.host.execute;
    hosts.host.execute = async args => {
      if (firstTime) {
        firstTime = false;
        hosts.executed.push(args.head.runId);
        return { wait: { kind: 'approval', id: 'int-1' } };
      }
      return execute(args);
    };
    const executor = executorOf(A, { hosts });
    const toWaiting = executor.admission.toWaiting.bind(executor.admission);
    let failures = 0;
    executor.admission.toWaiting = async (...args) => {
      if (failures === 0) {
        failures += 1;
        throw eio();
      }
      return toWaiting(...args);
    };
    const spec = specOf();
    await executor.submit(spec);
    await executor.idle();
    assert.equal(failures, 1);
    assert.equal(await stateOf(executor, spec.runId), 'waiting');
    await executor.sweep();
    assert.deepEqual(
      (await entriesOf(executor)).map(entry => [entry.runId, entry.state]),
      [[spec.runId, 'waiting']]
    );
    await executor.wake(spec.runId);
    await until(async () => (await stateOf(executor, spec.runId)) === 'done', 'the wake');
    assert.deepEqual(hosts.ended, [], 'not ended as RUN_QUEUE_FULL');
  });

  it('an end the record refuses is not written again: the run ends as failed and the host learns it', async () => {
    const hosts = probe();
    hosts.host.execute = async ({ head }) => {
      hosts.executed.push(head.runId);
      // A kind outside the record's vocabulary: every wait write is refused.
      return { wait: { kind: 'not a token' } };
    };
    const executor = executorOf(A, { hosts });
    const spec = specOf();
    await executor.submit(spec);
    await executor.idle();
    const job = await executor.store.read(spec.runId);
    assert.equal(job.state, 'failed');
    assert.equal(job.latest.endState.code, END_REFUSED);
    assert.deepEqual(hosts.ended, [[spec.runId, END_REFUSED]]);
    assert.equal(executor._unended.size, 0, 'no sweep writes it again');
    assert.deepEqual(await entriesOf(executor), []);
    assert.deepEqual(await slotsOf(executor), []);
  });

  it('when even the failed end is refused, the place is given back instead of held for ever', async () => {
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    let refused = 0;
    executor.store.transition = async () => {
      refused += 1;
      throw new JobRecordError('A finish is not allowed: TEST');
    };
    const spec = specOf();
    await executor.submit(spec);
    await executor.idle();
    assert.equal(refused, 2, 'the end, then the failed end');
    assert.equal(executor._unended.size, 0);
    assert.deepEqual(await entriesOf(executor), []);
    assert.deepEqual(await slotsOf(executor), []);
    await executor.sweep();
    assert.equal(refused, 2, 'the sweep does not write it again');
  });
});

describe('the heartbeat', () => {
  beforeEach(clearRecords);

  it('a heartbeat in flight when the run returns lands before the end, never after it', async () => {
    const hosts = probe();
    let stalled;
    const heartbeatStalled = new Promise(resolve => (stalled = resolve));
    let letGo;
    const heartbeatGoes = new Promise(resolve => (letGo = resolve));
    let held = false;
    const executor = executorOf(A, {
      hosts,
      storePause: async (point, info) => {
        if (point !== 'holder.beforeWrite' || info.state !== 'running' || held) return;
        held = true;
        stalled();
        await heartbeatGoes;
      }
    });
    // A short interval, below what the settings allow, so that a beat comes during the run.
    executor._settings = () => ({ heartbeatMs: 5 });
    const spec = specOf();
    const gate = hosts.hold(spec.runId);
    await executor.submit(spec);
    await gate.started;
    await heartbeatStalled;
    gate.release();
    // Give the end every chance to write before the stalled heartbeat does.
    for (let round = 0; round < 50; round += 1) {
      await new Promise(resolve => setImmediate(resolve));
    }
    letGo();
    await executor.idle();
    assert.equal(await stateOf(executor, spec.runId), 'done');
    assert.deepEqual(await entriesOf(executor), []);
  });
});

describe('shutdown', () => {
  beforeEach(clearRecords);

  it('writes the end only after the run returned; nothing else touches it meanwhile', async () => {
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    // Another worker whose ground for A is not known: it must leave A's run alone.
    const other = executorOf(B, { hosts });
    const spec = specOf();
    const seen = [];
    let started;
    const startedP = new Promise(resolve => (started = resolve));
    hosts.host.execute = async ({ head, signal }) => {
      hosts.executed.push(head.runId);
      started();
      await new Promise(resolve => signal.addEventListener('abort', resolve));
      // Aborted, and the loop has not returned yet: the job still runs here,
      // its slot is still held, and a sweep of another worker changes nothing.
      const report = await other.sweep();
      seen.push({
        reason: signal.reason?.code,
        state: await stateOf(executor, head.runId),
        epoch: (await executor.store.read(head.runId)).latestEpoch,
        slots: (await slotsOf(executor)).map(slot => slot.runId),
        entry: (await entriesOf(executor))[0]?.state,
        interrupted: report.interrupted
      });
      return { state: 'failed', code: 'INTERRUPTED' };
    };
    await executor.submit(spec);
    await startedP;
    const result = await executor.shutdown({ graceMs: 2000 });
    assert.deepEqual(result, { ended: [spec.runId], abandoned: [] });
    assert.deepEqual(seen, [
      {
        reason: 'SHUTDOWN',
        state: 'running',
        epoch: 1,
        slots: [spec.runId],
        entry: 'running',
        interrupted: []
      }
    ]);
    const job = await executor.store.read(spec.runId);
    assert.equal(job.state, 'failed');
    assert.equal(job.latest.endState.code, 'INTERRUPTED');
    assert.equal(job.latestEpoch, 1, 'the holder settled its own epoch');
    assert.deepEqual(await slotsOf(executor), []);
  });

  it('a submit while the process shuts down answers 503, not a quota refusal', async () => {
    const executor = executorOf(A, { hosts: probe() });
    await executor.shutdown({ graceMs: 50 });
    await assert.rejects(executor.submit(specOf()), error => {
      assert.equal(error.code, SHUTTING_DOWN);
      assert.equal(error.status, 503);
      return true;
    });
    assert.deepEqual(await entriesOf(executor), [], 'nothing was reserved');
  });

  it('a claim in flight when the shutdown begins: aborted before it starts, and waited for', async () => {
    const hosts = probe();
    const started = [];
    hosts.host.execute = async ({ head, signal }) => {
      started.push({ runId: head.runId, aborted: signal.aborted, reason: signal.reason?.code });
      return { state: 'failed', code: signal.reason?.code === 'SHUTDOWN' ? 'INTERRUPTED' : 'X' };
    };
    const stall = stalledWriter({ at: 'claim.afterSlot' });
    const executor = executorOf(A, { hosts, pause: stall.pause });
    const spec = specOf();
    await executor.submit(spec, { poke: false });
    const claiming = executor.poke(spec.runId);
    await stall.reached;
    const shutdown = executor.shutdown({ graceMs: 5000 });
    // The claim creates its epoch after the shutdown began.
    setImmediate(() => stall.release());
    const result = await shutdown;
    await claiming;
    assert.deepEqual(result, { ended: [spec.runId], abandoned: [] });
    assert.deepEqual(started, [{ runId: spec.runId, aborted: true, reason: 'SHUTDOWN' }]);
    const job = await executor.store.read(spec.runId);
    assert.equal(job.state, 'failed');
    assert.equal(job.latest.endState.code, 'INTERRUPTED');
    assert.deepEqual(await slotsOf(executor), []);
    assert.deepEqual(await entriesOf(executor), []);
  });

  it('a claim that wins its create after the grace ended starts nothing and writes no end', async () => {
    const hosts = probe();
    const stall = stalledWriter({ at: 'claim.afterSlot' });
    const executor = executorOf(A, { hosts, pause: stall.pause });
    const spec = specOf();
    await executor.submit(spec, { poke: false });
    const claiming = executor.poke(spec.runId);
    await stall.reached;
    const result = await executor.shutdown({ graceMs: 30 });
    assert.deepEqual(result, { ended: [], abandoned: [] });
    stall.release();
    await claiming;
    await executor.idle();
    assert.deepEqual(hosts.executed, [], 'no model call after the shutdown');
    // Its epoch stays running: it is settled on the ground `exited`.
    assert.equal(await stateOf(executor, spec.runId), 'running');
    const survivor = executorOf(B, { hosts, groundOf: async id => (id === A ? 'exited' : null) });
    assert.deepEqual((await survivor.sweep()).interrupted, [spec.runId]);
  });

  it('a run whose abort is blocked past the grace is not settled by it; the ground `exited` ends it once', async () => {
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const spec = specOf();
    const gate = hosts.hold(spec.runId, { deaf: true });
    await executor.submit(spec);
    await gate.started;
    const result = await executor.shutdown({ graceMs: 30 });
    assert.deepEqual(result, { ended: [], abandoned: [spec.runId] });
    assert.equal(await stateOf(executor, spec.runId), 'running', 'it wrote nothing');
    // The process exited; worker B settles it on the ground `exited`.
    const survivor = executorOf(B, { hosts, groundOf: async id => (id === A ? 'exited' : null) });
    assert.deepEqual((await survivor.sweep()).interrupted, [spec.runId]);
    // The abandoned loop returns late: it writes nothing.
    gate.release();
    await executor.idle();
    const job = await survivor.store.read(spec.runId);
    assert.equal(job.latest.endState.code, 'INTERRUPTED');
    assert.equal(job.latestEpoch, 2, 'settled once, by the survivor');
    assert.deepEqual(hosts.ended, [[spec.runId, 'INTERRUPTED']]);
  });

  it('a shutdown of worker A settles only its own runs; B’s run stays running and ends as done', async () => {
    const hosts = probe();
    const workerA = executorOf(A, { hosts });
    const workerB = executorOf(B, { hosts });
    const mine = specOf();
    const theirs = specOf();
    const myGate = hosts.hold(mine.runId);
    const theirGate = hosts.hold(theirs.runId);
    await workerA.submit(mine);
    await workerB.submit(theirs);
    await myGate.started;
    await theirGate.started;
    await workerA.shutdown({ graceMs: 1000 });
    assert.equal(await stateOf(workerA, mine.runId), 'failed');
    assert.equal(await stateOf(workerA, theirs.runId), 'running');
    // A worker that boots while B runs settles nothing of B.
    const booted = executorOf(`${BOOT}:3:4104`, { hosts });
    assert.deepEqual((await booted.sweep()).interrupted, []);
    theirGate.release();
    await until(async () => (await stateOf(workerB, theirs.runId)) === 'done', 'B ends');
  });
});
