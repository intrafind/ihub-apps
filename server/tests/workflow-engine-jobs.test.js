// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A new-engine workflow execution as a job of the run executor, with durable
 * step start (#3788 PR 4, #3777): over the real job store, admission, claim
 * and fencing, with two "workers" (an executor and an engine each) on one
 * storage.
 *
 * - A person's execution is a job and ends with it.
 * - **Killed at a write step.** The holder died after the step's state
 *   `running` and its call were on disk: the worker that picks the job up does
 *   not run the step again, the run ends as needs attention, and "Run again"
 *   runs the step exactly once more.
 * - **Stalled at a write step** (a pause after `assertHolder`, past
 *   `takeoverMs` on the fake clock): the new holder ends the run as needs
 *   attention, the step ran once (the old holder's call), the old holder
 *   writes nothing once it continues, and a late write into its own epoch
 *   changes nothing the new holder reads.
 * - **Restarted at a read-only step:** the step runs again and the run ends.
 * - An execution of a trigger runs in process, without a job.
 *
 * Run: node --test server/tests/workflow-engine-jobs.test.js
 */
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// The harness first: it isolates the contents directory before the server loads.
import { startGoldenEnv } from './golden/harness.js';
import { JobStore } from '../services/run/jobs/JobStore.js';
import { createJobSeal } from '../services/run/jobs/jobSeal.js';
import { Admission, AdmissionStore } from '../services/run/jobs/admission.js';
import { RunExecutor } from '../services/run/jobs/RunExecutor.js';
import { WORKFLOW_SOURCE, createWorkflowHost } from '../services/run/jobs/recipes.js';
import { WorkflowStateRepository } from '../services/workflow/WorkflowStateRepository.js';
import { StateManager, WorkflowStatus } from '../services/workflow/StateManager.js';
import { WorkflowEngineV2, unattendedStartOf } from '../services/workflow/v2/engine.js';
import { withoutAdminRights } from '../services/run/principalResolver.js';
import { DefinitionStore } from '../services/workflow/v2/DefinitionStore.js';
import { StepStateStore } from '../services/workflow/v2/stepState.js';
import { executorFor as defaultExecutorFor } from '../services/workflow/v2/steps/executors.js';
import { createFakeClock } from './helpers/fakeClock.js';

const KEY = '9a'.repeat(32);
const BOOT = 'wfjob';
const A = `${BOOT}:0:7101`;
const B = `${BOOT}:1:7102`;
const TAKEOVER_MS = 180_000;
const PAST_TAKEOVER = TAKEOVER_MS + 60_000;
const USER = Object.freeze({ id: 'ada', groups: ['users'], authMode: 'local' });
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** Start, then a report an action writes from the input: the report is a write step. */
const WRITING = Object.freeze({
  id: 'writing',
  name: { en: 'Writing' },
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: { topic: { type: 'text' } } },
    {
      id: 'report',
      kind: 'action',
      action: 'archive:store',
      name: 'r.md',
      template: '# {{topic}}',
      variables: { topic: 'input.topic' }
    }
  ],
  results: { text: 'steps.report.output.artifact.text' }
});

/** Start, a read-only search, then the report. */
const READING = Object.freeze({
  ...WRITING,
  id: 'reading',
  steps: [
    WRITING.steps[0],
    { id: 'find', kind: 'find-documents', queries: ['input.topic'] },
    { ...WRITING.steps[1], variables: { topic: 'steps.find.output.text' } }
  ]
});

/** Start, a question to a person, then the report. */
const ASKING = Object.freeze({
  ...WRITING,
  id: 'asking',
  steps: [
    WRITING.steps[0],
    { id: 'ask', kind: 'ask-person', message: 'Go on?', needs: 'input' },
    WRITING.steps[1]
  ]
});

let env;
let documents;
let locks;
let platform;
const lookupUser = userId =>
  userId === USER.id
    ? { found: true, record: { id: USER.id, active: true, internalGroups: ['users'] } }
    : { found: false };

before(async () => {
  env = await startGoldenEnv({
    groups: {
      groups: { users: { id: 'users', permissions: { apps: [], models: [], prompts: [] } } }
    }
  });
  documents = env.storage.provider.documents;
  locks = env.storage.provider.locks;
});

after(async () => {
  await env?.stop();
});

beforeEach(async () => {
  platform = {
    runs: {
      maxQueuedPerUser: 50,
      interactive: { maxConcurrent: 10, maxConcurrentPerUser: 10 },
      unattended: { maxConcurrent: 10, maxConcurrentPerUser: 10 }
    }
  };
  for (const namespace of ['run-admission', 'run-pools']) {
    const page = await documents.list(namespace, { limit: 1000 });
    for (const item of page.items) await documents.delete(namespace, item.key);
  }
});

const created = [];
afterEach(async () => {
  for (const executor of created.splice(0)) await executor.shutdown({ graceMs: 50 });
});

function busOf() {
  return {
    publish: () => true,
    subscribe: () => () => {},
    request: async () => null
  };
}

/** A bus the workers share: what one publishes reaches the others' subscribers. */
function sharedBus() {
  const subscribers = new Map();
  return {
    publish(channel, payload) {
      for (const fn of subscribers.get(channel) || []) fn(payload);
      return true;
    },
    subscribe(channel, fn) {
      if (!subscribers.has(channel)) subscribers.set(channel, new Set());
      subscribers.get(channel).add(fn);
      return () => subscribers.get(channel).delete(fn);
    },
    request: async () => null
  };
}

/**
 * What the steps did, shared by the workers: the report's calls by call id,
 * the search's calls, and gates that hold a call until the test lets it go.
 */
function world() {
  const calls = [];
  const actors = [];
  const rights = [];
  const groups = [];
  const reads = [];
  let searches = 0;
  /** The call whose key each run of the action carried on, when it did. */
  const keys = [];
  const gates = new Map();
  const reached = new Map();
  /** The ledger and the run summaries as the real ones keep them, in memory. */
  const ledger = [];
  const attention = new Map();
  const gate = key => {
    let release;
    const promise = new Promise(resolve => (release = resolve));
    let arrive;
    reached.set(key, new Promise(resolve => (arrive = resolve)));
    gates.set(key, { promise, arrive });
    return release;
  };
  const pass = async key => {
    const held = gates.get(key);
    if (!held) return;
    held.arrive();
    await held.promise;
  };
  const executors = {
    action: async ({ step, scope, callId, keyCallId = null, user }) => {
      await pass(callId);
      calls.push(callId);
      keys.push(keyCallId);
      actors.push(user?.id ?? null);
      groups.push(user?.groups ?? null);
      rights.push({
        isAdmin: user?.isAdmin ?? null,
        adminAccess: user?.permissions?.adminAccess ?? null
      });
      const result = await defaultExecutorFor('write-result')({
        step: { ...step, kind: 'write-result' },
        scope
      });
      return result;
    },
    'find-documents': async ({ executionId }) => {
      searches += 1;
      await pass(`find#${searches}`);
      reads.push(executionId);
      return { output: { text: 'found' } };
    }
  };
  const summaries = {
    async changeAttention(runId, change) {
      const next = change(attention.get(runId) ?? null);
      if (next === undefined) return { changed: false, attention: attention.get(runId) ?? null };
      attention.set(runId, next);
      return { changed: true, attention: next };
    }
  };
  const fakeLedger = {
    append: (runId, type, data) => ledger.push({ op: 'append', runId, type, data }),
    endRun: (runId, end) => {
      ledger.push({ op: 'end', runId, end });
      if (end.attention) attention.set(runId, end.attention);
    },
    flushRun: async runId => ledger.push({ op: 'flush', runId }),
    resumeRun: async () => null,
    resumeAfterRestart: async () => null
  };
  return {
    calls,
    keys,
    reads,
    actors,
    rights,
    groups,
    gate,
    reached,
    ledger,
    attention,
    executors,
    summaries,
    fakeLedger
  };
}

/** One worker: an executor and an engine of its own, on the shared storage. */
function workerOf(workerId, w, { clock, pause, groundOf, events, bus, resolveActor } = {}) {
  const now = clock?.now || Date.now;
  const repository = new WorkflowStateRepository({ documents, locks, logger: quiet });
  const stateManager = new StateManager({ repository });
  const stepStates = new StepStateStore({ documents: () => documents });
  let executor = null;
  const engine = new WorkflowEngineV2({
    stateManager,
    definitions: new DefinitionStore({ documents: () => documents }),
    stepStates,
    events: events || { emit() {} },
    ledger: w.fakeLedger,
    registry: () => ({ updateStatus() {} }),
    controller: async () => ({ startControllerRun: async () => null }),
    executorFor: kind => w.executors[kind] ?? defaultExecutorFor(kind),
    evidence: async () => null,
    jobs: async () => executor,
    summaries: async () => w.summaries,
    readActions: async () => new Set(['archive:find']),
    ...(resolveActor ? { resolveActor } : {})
  });
  const host = createWorkflowHost({ engine: async () => engine });
  executor = new RunExecutor({
    store: new JobStore({
      documents,
      seal: createJobSeal({ keySource: () => KEY }),
      now,
      onIntegrity: () => {}
    }),
    admission: new Admission({ store: new AdmissionStore({ documents, now }), now }),
    recipeFor: head => (head?.recipe?.source === WORKFLOW_SOURCE ? host : null),
    workerId,
    now,
    platform: () => platform,
    claimOptions: { lookupUser, documents },
    groundOf: groundOf || (async () => null),
    bus: bus || busOf(),
    pause
  });
  created.push(executor);
  return { engine, executor, stateManager, stepStates };
}

/** A worker that died: nothing it holds returns, and it writes nothing more. */
function kill(worker) {
  worker.executor._stopping = true;
  created.splice(created.indexOf(worker.executor), 1);
}

async function until(check, what) {
  for (let round = 0; round < 200_000; round += 1) {
    if (await check()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail(`expected ${what}`);
}

const storedState = async id =>
  new WorkflowStateRepository({ documents, locks, logger: quiet }).read(id);

let sequence = 0;
const nextId = () => `wf-exec-job-${(sequence += 1)}-${Date.now().toString(36)}`;

describe('a person’s execution runs as a job', () => {
  it('is admitted, claimed and ended with the job; the step state is kept per epoch', async () => {
    const w = world();
    const a = workerOf(A, w);
    const id = nextId();
    const started = await a.engine.start(
      WRITING,
      { topic: 'Jobs' },
      { user: USER, executionId: id }
    );
    assert.equal(started.job, true);
    await until(async () => (await a.executor.store.read(id))?.state === 'done', 'the job to end');
    const job = await a.executor.store.read(id);
    assert.deepEqual(job.head.recipe, { source: WORKFLOW_SOURCE, executionId: id });
    assert.equal(job.head.kind, 'workflow');
    const state = await storedState(id);
    assert.equal(state.status, WorkflowStatus.COMPLETED);
    assert.equal(state.results.text, '# Jobs');
    assert.deepEqual(w.calls, ['report.1']);
    // The step acted for the principal the executor rebuilt for the job.
    assert.deepEqual(w.actors, [USER.id]);
    const latest = await a.stepStates.latest(id);
    assert.equal(latest.epoch, 1);
    assert.equal(latest.record.copiedFrom, 0);
    assert.equal(latest.record.steps.report.status, 'completed');
    // The durable start: the call was flushed to the ledger before the step ran.
    const ops = w.ledger.filter(entry => entry.runId === id).map(e => e.type || e.op);
    assert.ok(ops.indexOf('tool/call') < ops.indexOf('flush'));
    assert.ok(ops.indexOf('flush') < ops.indexOf('tool/result'));
  });

  it('a stored state that cannot be read fails the job; the run is not cancelled', async () => {
    const w = world();
    const a = workerOf(A, w);
    const id = nextId();
    const repository = a.engine.stateManager.repository;
    const read = repository.read.bind(repository);
    repository.read = async (executionId, options) => {
      if (executionId === id && options?.strict) {
        repository.read = read;
        throw new Error('storage unreachable');
      }
      return read(executionId, options);
    };
    await a.engine.start(WRITING, { topic: 'Unreadable' }, { user: USER, executionId: id });
    await until(
      async () => (await a.executor.store.read(id))?.state === 'failed',
      'the job to fail'
    );
    await until(
      async () => (await storedState(id))?.status === WorkflowStatus.FAILED,
      'the run to fail'
    );
    assert.deepEqual(w.calls, []);
  });

  it('an execution of a trigger runs in process, without a job', async () => {
    const w = world();
    const a = workerOf(A, w);
    const id = nextId();
    const started = await a.engine.start(
      WRITING,
      { topic: 'Cron' },
      { user: USER, executionId: id, triggeredBy: 'schedule' }
    );
    assert.equal(started.job, false);
    await a.engine.settled(id);
    assert.equal((await storedState(id)).status, WorkflowStatus.COMPLETED);
    assert.equal(await a.executor.store.read(id), null);
  });

  it('an execution of a trigger acts as its owner without admin rights, and remembers what started it', async () => {
    const w = world();
    const a = workerOf(A, w);
    const id = nextId();
    const admin = Object.freeze({
      id: 'root',
      groups: ['admins'],
      authMode: 'local',
      isAdmin: true,
      permissions: Object.freeze({ adminAccess: true, contentAdmin: true })
    });
    await a.engine.start(
      WRITING,
      { topic: 'Cron', _workflow: { triggeredBy: 'person' } },
      { user: admin, executionId: id, triggeredBy: 'webhook' }
    );
    await a.engine.settled(id);
    const state = await storedState(id);
    assert.equal(state.status, WorkflowStatus.COMPLETED);
    assert.equal(state.data._workflow.triggeredBy, 'webhook', 'the server says what started it');
    assert.deepEqual(w.actors, ['root']);
    assert.deepEqual(w.rights, [{ isAdmin: false, adminAccess: false }]);
    // The caller's own object is left as it is.
    assert.equal(admin.isAdmin, true);
    assert.equal(unattendedStartOf(null, state), 'webhook');
    assert.equal(unattendedStartOf({ triggeredBy: 'mail' }), 'mail');
    assert.equal(unattendedStartOf({ triggeredBy: 'chat' }), null);
    assert.equal(unattendedStartOf({}, { data: { _workflow: {} } }), null);
  });
});

describe('a run without admin rights goes on in another process', () => {
  const ROOT = Object.freeze({
    id: 'root',
    groups: ['admins', 'finance'],
    authMode: 'local',
    isAdmin: true,
    permissions: Object.freeze({ adminAccess: true, contentAdmin: true })
  });
  /** The account as it is now: still an admin, no longer in `finance`. */
  const now = () => ({ ok: true, user: { ...ROOT, groups: ['admins'] } });

  async function pausedRun(w, options) {
    const a = workerOf(A, w);
    const id = nextId();
    const state = await a.engine.start(ASKING, { topic: 'Wait' }, { executionId: id, ...options });
    await until(
      async () => (await storedState(id))?.status === WorkflowStatus.PAUSED,
      'the run to wait'
    );
    await a.engine.settled(id);
    kill(a);
    return { id, state };
  }

  it('after an answer: as its owner with the groups of today, without admin rights', async () => {
    const w = world();
    const { id } = await pausedRun(w, { user: ROOT, triggeredBy: 'schedule' });
    const b = workerOf(B, w, { resolveActor: now });
    await b.engine.resume(id, { stepId: 'ask', answer: 'yes' });
    await b.engine.settled(id);
    assert.equal((await storedState(id)).status, WorkflowStatus.COMPLETED);
    assert.deepEqual(w.actors, ['root']);
    assert.deepEqual(w.groups, [['admins']]);
    assert.deepEqual(w.rights, [{ isAdmin: false, adminAccess: false }]);
  });

  it('after a restart of the server: the same', async () => {
    const w = world();
    const a = workerOf(A, w);
    const id = nextId();
    w.gate('find#1'); // the server stops inside the read-only step
    await a.engine.start(
      READING,
      { topic: 'Boot' },
      { user: ROOT, executionId: id, triggeredBy: 'mail' }
    );
    await w.reached.get('find#1');
    kill(a);
    const b = workerOf(B, w, { resolveActor: now });
    await b.engine.resumeFromCheckpoint(null, id);
    await b.engine.settled(id);
    assert.equal((await storedState(id)).status, WorkflowStatus.COMPLETED);
    assert.deepEqual(w.actors, ['root']);
    assert.deepEqual(w.groups, [['admins']]);
    assert.deepEqual(w.rights, [{ isAdmin: false, adminAccess: false }]);
  });

  it('fails with the reason when its owner cannot act any more', async () => {
    const w = world();
    const { id } = await pausedRun(w, { user: ROOT, triggeredBy: 'webhook' });
    const b = workerOf(B, w, {
      resolveActor: () => ({ ok: false, code: 'OWNER_DELETED', message: 'The account is gone' })
    });
    await b.engine.resume(id, { stepId: 'ask', answer: 'yes' });
    const state = await storedState(id);
    assert.equal(state.status, WorkflowStatus.FAILED);
    assert.match(JSON.stringify(state.errors), /OWNER_DELETED/);
    assert.deepEqual(w.calls, []);
  });

  it('a trigger without an owner goes on as system, with no rights looked up', async () => {
    const w = world();
    const system = { id: 'system', name: 'System Trigger', groups: [] };
    const { id } = await pausedRun(w, { user: system, triggeredBy: 'schedule' });
    const b = workerOf(B, w, { resolveActor: () => assert.fail('system has no account') });
    await b.engine.resume(id, { stepId: 'ask', answer: 'yes' });
    await b.engine.settled(id);
    assert.equal((await storedState(id)).status, WorkflowStatus.COMPLETED);
    assert.deepEqual(w.actors, ['system']);
  });

  it('a workflow such a run starts gets no admin rights back, at its start or after an answer', async () => {
    const w = world();
    // What a step of the run hands to the workflow tool: its principal, no trigger.
    const { id, state } = await pausedRun(w, { user: withoutAdminRights(ROOT) });
    assert.equal(state.job, false, 'a job would rebuild the person with all their rights');
    const b = workerOf(B, w, { resolveActor: now });
    await b.engine.resume(id, { stepId: 'ask', answer: 'yes' });
    await b.engine.settled(id);
    assert.deepEqual(w.actors, ['root']);
    assert.deepEqual(w.rights, [{ isAdmin: false, adminAccess: false }]);
  });
});

describe('a write step in flight is never run twice', () => {
  it('killed at the step: the pickup does not run it, the run needs attention, Run again runs it once more', async () => {
    const w = world();
    const a = workerOf(A, w);
    const id = nextId();
    w.gate('report.1'); // never let go: the worker dies inside the step
    await a.engine.start(WRITING, { topic: 'Kill' }, { user: USER, executionId: id });
    await w.reached.get('report.1');
    assert.equal((await a.stepStates.latest(id)).record.steps.report.callId, 'report.1');
    kill(a);

    const b = workerOf(B, w, { groundOf: async workerId => (workerId === A ? 'exited' : null) });
    const report = await b.executor.sweep();
    assert.deepEqual(report.pickedUp, [id]);
    await until(async () => (await b.executor.store.read(id))?.state === 'failed', 'the end');

    const job = await b.executor.store.read(id);
    assert.equal(job.latest.endState.code, 'UNKNOWN_OUTCOME');
    assert.deepEqual(job.latest.needs, [
      {
        kind: 'unknown_outcome',
        callId: 'report.1',
        toolId: 'workflow-step.action',
        action: 'report'
      }
    ]);
    const state = await storedState(id);
    assert.equal(state.status, WorkflowStatus.FAILED);
    assert.equal(state.attention.code, 'UNKNOWN_OUTCOME');
    assert.equal(state.steps.report.status, 'unknown');
    assert.deepEqual(w.calls, [], 'the step was not run again');
    const latest = await b.stepStates.latest(id);
    assert.equal(latest.epoch, 2);
    assert.equal(latest.record.steps.report.status, 'unknown');
    // The run's end names what it needs: the card of the run offers the choice.
    assert.equal(w.attention.get(id).needs[0].callId, 'report.1');
    await assert.rejects(b.engine.resumeFromTerminated(id), { code: 'INVALID_STATE_FOR_RESUME' });

    const again = await b.engine.runAgain(id, { callId: 'report.1' });
    assert.equal(again.callId, 'report.2');
    await b.engine.settled(id);
    assert.deepEqual(w.calls, ['report.2'], 'run again ran the step exactly once more');
    assert.deepEqual(w.keys, ['report.1'], 'the other system sees the key of the first call');
    const ended = await storedState(id);
    assert.equal(ended.status, WorkflowStatus.COMPLETED);
    assert.equal(ended.results.text, '# Kill');
    assert.equal(w.attention.get(id).resolution, 'rerun');
    await assert.rejects(b.engine.runAgain(id, { callId: 'report.1' }), {
      code: 'RUN_AGAIN_NOT_AVAILABLE'
    });
  });

  it('stalled past the takeover after assertHolder: the new holder ends it as needs attention; the step ran once; the late write changes nothing', async () => {
    const w = world();
    const clock = createFakeClock();
    let releaseStall;
    const stalled = new Promise(resolve => (releaseStall = resolve));
    let arrived;
    const atStall = new Promise(resolve => (arrived = resolve));
    const pause = async point => {
      if (point !== 'step.started') return;
      arrived();
      await stalled;
    };
    const a = workerOf(A, w, { clock, pause });
    const b = workerOf(B, w, { clock });
    const id = nextId();
    await a.engine.start(WRITING, { topic: 'Stall' }, { user: USER, executionId: id });
    await atStall;

    await b.executor.sweep();
    clock.advance(PAST_TAKEOVER);
    const report = await b.executor.sweep();
    assert.deepEqual(report.takenOver, [id]);
    await until(async () => (await b.executor.store.read(id))?.state === 'failed', 'the end');
    assert.equal((await storedState(id)).attention.code, 'UNKNOWN_OUTCOME');
    assert.deepEqual(w.calls, []);

    // The old holder goes on: its step runs (the effect the check cannot
    // exclude), then its next check fails and it writes nothing.
    releaseStall();
    await until(() => a.executor.describe().held.length === 0, 'A to return');
    assert.deepEqual(w.calls, ['report.1'], 'the step counter is 1');
    const state = await storedState(id);
    assert.equal(state.status, WorkflowStatus.FAILED, 'A did not write its result');
    assert.equal(state.steps.report.status, 'unknown');
    assert.equal((await a.stepStates.latest(id)).epoch, 2);

    // A late write of the old holder lands in its own epoch: the new holder's is unchanged.
    await a.stepStates.write(id, 1, { report: { status: 'completed', output: 'late' } });
    const latest = await b.stepStates.latest(id);
    assert.equal(latest.epoch, 2);
    assert.equal(latest.record.steps.report.status, 'unknown');
    const job = await b.executor.store.read(id);
    assert.equal(job.latestEpoch, 2);
    assert.equal(job.latest.endState.code, 'UNKNOWN_OUTCOME');
  });

  it('a job that ends while a write step runs needs attention, decided on the fenced step state', async () => {
    const w = world();
    const a = workerOf(A, w);
    const id = nextId();
    w.gate('report.1'); // never let go: the worker dies inside the step
    await a.engine.start(WRITING, { topic: 'Expired' }, { user: USER, executionId: id });
    await w.reached.get('report.1');
    kill(a);

    // The executor gives up on the run (too old to resume, or past the pickup limit).
    const b = workerOf(B, w);
    await b.engine.jobEnded(id, { state: 'failed', code: 'EXPIRED', message: 'too old' });
    const state = await storedState(id);
    assert.equal(state.status, WorkflowStatus.FAILED);
    assert.equal(state.attention.code, 'UNKNOWN_OUTCOME');
    assert.equal(state.steps.report.status, 'unknown');
    assert.equal((await b.stepStates.latest(id)).record.steps.report.status, 'unknown');
    assert.equal(w.attention.get(id).needs[0].callId, 'report.1');
    await assert.rejects(b.engine.resumeFromTerminated(id), { code: 'INVALID_STATE_FOR_RESUME' });

    // A stalled holder's late write puts `running` back into the mirror: the
    // fenced step state still decides.
    await b.stateManager.update(id, {
      steps: { ...state.steps, report: { status: 'running', callId: 'report.1' } }
    });
    await assert.rejects(b.engine.resumeFromTerminated(id), { code: 'INVALID_STATE_FOR_RESUME' });
    const again = await b.engine.runAgain(id, { callId: 'report.1' });
    assert.equal(again.callId, 'report.2');
    await b.engine.settled(id);
    assert.deepEqual(w.calls, ['report.2'], 'the step ran exactly once more');
    assert.equal((await storedState(id)).status, WorkflowStatus.COMPLETED);
  });

  it('a system stop of the job while a write step runs needs attention too, not a restartable cancel', async () => {
    const w = world();
    const a = workerOf(A, w);
    const id = nextId();
    w.gate('report.1');
    await a.engine.start(WRITING, { topic: 'Stop' }, { user: USER, executionId: id });
    await w.reached.get('report.1');
    kill(a);
    const b = workerOf(B, w);
    await b.engine.jobEnded(id, { state: 'cancelled', code: 'AUTH_REQUIRED' });
    const state = await storedState(id);
    assert.equal(state.status, WorkflowStatus.FAILED);
    assert.equal(state.attention.code, 'UNKNOWN_OUTCOME');
    assert.deepEqual(w.calls, []);
  });

  it('Restart of an in-process run that ended while a write step ran asks its owner instead', async () => {
    const w = world();
    const a = workerOf(A, w);
    const id = nextId();
    w.gate('report.1');
    await a.engine.start(
      WRITING,
      { topic: 'Swept' },
      { user: USER, executionId: id, triggeredBy: 'schedule' }
    );
    await w.reached.get('report.1');
    // The orphan sweep of another process marks the run failed; the step stays `running`.
    const b = workerOf(B, w);
    await a.stateManager.update(id, { status: WorkflowStatus.FAILED, currentNodes: ['report'] });
    await a.stateManager.checkpoint(id, 'orphan_swept');
    assert.equal((await storedState(id)).steps.report.status, 'running');
    await assert.rejects(b.engine.resumeFromTerminated(id), { code: 'INVALID_STATE_FOR_RESUME' });
    const state = await storedState(id);
    assert.equal(state.attention.code, 'UNKNOWN_OUTCOME');
    assert.equal(state.steps.report.status, 'unknown');
    assert.deepEqual(w.calls, [], 'the write step was not run a second time');
  });

  it('restarted at a step that changes nothing outside the run: it runs again and the run ends', async () => {
    const steps = {
      'write-result': { kind: 'write-result' },
      'a model call without tools': { kind: 'agent-step', instructions: 'Report' },
      'an action that only reads': { kind: 'action', action: 'archive.find' }
    };
    for (const [what, step] of Object.entries(steps)) {
      const w = world();
      w.executors[step.kind] = w.executors.action;
      const a = workerOf(A, w);
      const id = nextId();
      const release = w.gate('report.1');
      const { action: _action, ...report } = WRITING.steps[1];
      const workflow = { ...WRITING, steps: [WRITING.steps[0], { ...report, ...step }] };
      await a.engine.start(workflow, { topic: 'Again' }, { user: USER, executionId: id });
      await w.reached.get('report.1');
      kill(a);

      const b = workerOf(B, w, { groundOf: async workerId => (workerId === A ? 'exited' : null) });
      assert.deepEqual((await b.executor.sweep()).pickedUp, [id]);
      await until(async () => (await b.executor.store.read(id))?.state === 'done', 'the end');
      assert.deepEqual(w.calls, ['report.2'], what);
      assert.equal((await storedState(id)).status, WorkflowStatus.COMPLETED, what);
      // The call that was cut off has an end on the ledger.
      const results = w.ledger.filter(entry => entry.type === 'tool/result');
      assert.deepEqual(
        results.map(({ data }) => [data.callId, data.error?.code ?? null]),
        [
          ['report.1', 'STEP_INTERRUPTED'],
          ['report.2', null]
        ],
        what
      );
      release();
    }
  });

  it('a shutdown during a step that throws on the stop puts the run back, not into failed', async () => {
    const w = world();
    let running;
    const reached = new Promise(resolve => (running = resolve));
    const search = w.executors['find-documents'];
    w.executors['find-documents'] = ({ signal }) => {
      running();
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('The run was stopped')))
      );
    };
    const a = workerOf(A, w);
    const id = nextId();
    await a.engine.start(READING, { topic: 'Restart' }, { user: USER, executionId: id });
    await reached;
    await a.executor.shutdown({ graceMs: 5000 });
    assert.equal((await storedState(id)).status, WorkflowStatus.RUNNING);

    w.executors['find-documents'] = search;
    const b = workerOf(B, w, { groundOf: async workerId => (workerId === A ? 'exited' : null) });
    await b.executor.sweep();
    await until(async () => (await b.executor.store.read(id))?.state === 'done', 'the end');
    assert.equal((await storedState(id)).results.text, '# found');
  });

  it('restarted at a read-only step: the step runs again and the run ends', async () => {
    const w = world();
    const a = workerOf(A, w);
    const id = nextId();
    w.gate('find#1');
    await a.engine.start(READING, { topic: 'Read' }, { user: USER, executionId: id });
    await w.reached.get('find#1');
    kill(a);

    const b = workerOf(B, w, { groundOf: async workerId => (workerId === A ? 'exited' : null) });
    assert.deepEqual((await b.executor.sweep()).pickedUp, [id]);
    await until(async () => (await b.executor.store.read(id))?.state === 'done', 'the end');
    assert.equal(w.reads.length, 1, 'the search ran (again) in the new holder');
    assert.deepEqual(w.calls, ['report.1']);
    const state = await storedState(id);
    assert.equal(state.status, WorkflowStatus.COMPLETED);
    assert.equal(state.results.text, '# found');
    assert.ok(
      w.ledger.some(
        entry =>
          entry.runId === id && entry.type === 'run/resumed' && entry.data.reason === 'pickup'
      ),
      'the ledger says the run continues'
    );
  });
});

describe('a user deletion on another worker', () => {
  it('waits until the worker that holds the run stopped, so its last write is not undone', async () => {
    const w = world();
    const a = workerOf(A, w);
    const id = nextId();
    const releaseStep = w.gate('report.1');
    await a.engine.start(WRITING, { topic: 'Far' }, { user: USER, executionId: id });
    await w.reached.get('report.1');

    // A's save after the step has passed its checks and is on its way to
    // storage (held here) when the deletion starts on worker B.
    const write = a.stepStates.write.bind(a.stepStates);
    let releaseWrite;
    const held = new Promise(resolve => (releaseWrite = resolve));
    let arrived;
    const inWrite = new Promise(resolve => (arrived = resolve));
    a.stepStates.write = async (...args) => {
      arrived();
      await held;
      return write(...args);
    };
    releaseStep();
    await inWrite;

    const b = workerOf(B, w);
    assert.equal(await b.engine.runningElsewhere(id), true);
    assert.equal(await a.engine.runningElsewhere(id), false, 'A runs it itself');
    await b.engine.cancelAnywhere(id, 'user_deleted');
    let stopped = false;
    const waiting = b.engine
      .waitUntilStoppedElsewhere(id, { timeoutMs: 20_000, pollMs: 5 })
      .then(done => {
        stopped = true;
        return done;
      });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(stopped, false, 'B waits while A still writes');

    releaseWrite();
    assert.equal(await waiting, true);
    assert.equal(await b.engine.runningElsewhere(id), false);

    // Only now does the deletion remove what the run stored.
    await new WorkflowStateRepository({ documents, locks, logger: quiet }).remove(id);
    await b.stepStates.removeAll(id);
    await a.engine.settled(id);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(await storedState(id), null, 'no state written back');
    assert.equal(await a.stepStates.latest(id), null, 'no step state written back');
  });
});

describe('a stop from another worker', () => {
  it('reaches the worker that holds the run, which writes its end; the other one writes nothing', async () => {
    const w = world();
    const sent = { A: [], B: [] };
    const recorder = name => ({ emit: (_channel, frame) => sent[name].push(frame.event) });
    const bus = sharedBus();
    const a = workerOf(A, w, { events: recorder('A'), bus });
    a.executor.start();
    const id = nextId();
    const releaseStep = w.gate('report.1');
    await a.engine.start(WRITING, { topic: 'Far' }, { user: USER, executionId: id });
    await w.reached.get('report.1');

    const b = workerOf(B, w, { events: recorder('B'), bus });
    const state = await b.engine.cancelAnywhere(id, 'user_cancelled');
    assert.equal(state.cancelRelayed, true);
    assert.equal((await storedState(id)).status, 'running', 'B stored no end');
    assert.deepEqual(sent.B, [], 'B announced no end');

    releaseStep();
    await until(async () => (await storedState(id))?.status === 'cancelled', 'the end stored by A');
    await a.engine.settled(id);
    assert.equal(sent.A.filter(event => event === 'workflow.cancelled').length, 1);
    assert.deepEqual(sent.B, []);
  });

  it('cancels the run on the worker it reaches when the stop cannot be asked for', async () => {
    const w = world();
    const b = workerOf(B, w);
    const id = nextId();
    const a = workerOf(A, w);
    const releaseStep = w.gate('report.1');
    await a.engine.start(WRITING, { topic: 'Far' }, { user: USER, executionId: id });
    await w.reached.get('report.1');
    // The job store cannot take the stop: B cancels the run itself rather
    // than leave it running.
    b.executor.cancel = async () => {
      throw new Error('job store unreachable');
    };
    const state = await b.engine.cancelAnywhere(id, 'user_cancelled');
    assert.equal(state.cancelRelayed, undefined);
    assert.equal((await storedState(id)).status, 'cancelled');
    releaseStep();
    await a.engine.settled(id);
  });
});
