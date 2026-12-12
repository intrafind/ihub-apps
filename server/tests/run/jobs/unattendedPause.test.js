// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The pause of unattended runs (#3782, `services/run/unattendedPause.js`)
 * over the real job store, admission records and claim, with a probe host in
 * place of a model run.
 *
 * Covered: the record (stored, read back by a new process, the drain time
 * validated, a second pause keeps its start); while paused a scheduled run
 * stays queued and keeps its place, an interactive run (a chat answer) is
 * claimed as before; the pause survives a restart (a new executor over the same
 * storage claims nothing unattended); resume claims what waited, also when a
 * pump in flight read the pause before the resume; the drain: a
 * run that runs when the pause begins goes on until the drain time ends, then
 * a run that can be continued is put back in the queue (`parked`, counted as
 * a run job event) and continues after the resume, also after a pause longer
 * than `resumeMaxAgeMinutes`, any other ends as interrupted; a pause without
 * drain time puts back at once through the started executor's listener; the
 * gauge `ihub.run_job.unattended_paused`.
 *
 * Run: node --test server/tests/run/jobs/unattendedPause.test.js
 */
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// The harness first: it isolates the contents directory before the server loads.
import { startGoldenEnv } from '../../golden/harness.js';
import { JobStore } from '../../../services/run/jobs/JobStore.js';
import { createJobSeal } from '../../../services/run/jobs/jobSeal.js';
import { Admission, AdmissionStore, PAUSE_SCOPE } from '../../../services/run/jobs/admission.js';
import { RunExecutor, PARKED, releasesRun } from '../../../services/run/jobs/RunExecutor.js';
import {
  MAX_DRAIN_MINUTES,
  drainMinutesOf,
  pauseAgeFloor,
  pauseUnattended,
  pauseViewOf,
  readUnattendedPause,
  resumeUnattended
} from '../../../services/run/unattendedPause.js';
import { pickupVerdict, RESUME_CODES } from '../../../services/run/jobs/resume.js';
import { JOB_FORMAT_VERSION } from '../../../services/run/jobs/JobStore.js';
import { initializeMetrics, unattendedPausedForTests } from '../../../telemetry/metrics.js';
import { createFakeClock } from '../../helpers/fakeClock.js';
import { byCodeUnit } from '../../golden/byCodeUnit.js';

const KEY = '56'.repeat(32);
const BOOT = 'bootp';
const A = `${BOOT}:0:5101`;
const B = `${BOOT}:1:5102`;

const GROUPS = {
  groups: {
    users: { id: 'users', permissions: { apps: ['desk'], models: ['gpt'], prompts: [] } }
  }
};

let env;
let documents;
let platform;
const users = { ada: { id: 'ada', active: true, internalGroups: ['users'] } };
const lookupUser = userId =>
  Object.hasOwn(users, userId) ? { found: true, record: users[userId] } : { found: false };

/** The run job events the executors record (`ihub.run_job.events`), by event. */
const events = [];
const eventCount = name => events.filter(event => event === name).length;
/** The callbacks of the observable gauges, by name. */
const gauges = {};
/** What a gauge observes now. */
function observe(name) {
  const seen = [];
  gauges[name]({ observe: value => seen.push(value) });
  return seen;
}

before(async () => {
  // A meter that keeps the run job events and the gauges, so a case reads the metrics.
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
      createObservableGauge: name => ({
        addCallback: callback => {
          gauges[name] = callback;
        }
      })
    })
  });
  env = await startGoldenEnv({
    apps: [{ id: 'desk', name: { en: 'Desk' }, enabled: true }],
    groups: GROUPS
  });
  documents = env.storage.provider.documents;
});

after(async () => {
  await env?.stop();
});

beforeEach(async () => {
  platform = { runs: { unattended: { maxConcurrent: 4, maxConcurrentPerUser: 4 } } };
  for (const namespace of ['run-admission', 'run-pools']) {
    const page = await documents.list(namespace, { limit: 1000 });
    for (const item of page.items) await documents.delete(namespace, item.key);
  }
});

const created = [];
afterEach(async () => {
  for (const executor of created.splice(0)) await executor.shutdown({ graceMs: 50 });
});

/** A host that counts executions and holds a run until the test ends it. */
function probe() {
  const executed = [];
  const ended = [];
  const aborts = [];
  const gates = new Map();
  const host = {
    async execute({ head, signal }) {
      executed.push(head.runId);
      const gate = gates.get(head.runId);
      gates.delete(head.runId);
      if (!gate) return { state: 'done', code: 'DONE' };
      return gate.wait(signal);
    },
    async onEnded(head, end) {
      ended.push([head.runId, end.code]);
    }
  };
  /** Hold `runId` open; on an abort it answers as a scheduled run's host does. */
  const hold = runId => {
    let release;
    let started;
    const startedP = new Promise(resolve => (started = resolve));
    const done = new Promise(resolve => (release = resolve));
    gates.set(runId, {
      wait(signal) {
        started();
        signal.addEventListener('abort', () => {
          aborts.push([runId, signal.reason?.code]);
          // Put back at a shutdown or at the end of the drain time.
          release(
            releasesRun(signal.reason) ? { release: true } : { state: 'failed', code: 'STOPPED' }
          );
        });
        return done;
      }
    });
    return { started: startedP, release: outcome => release(outcome || { state: 'done' }) };
  };
  return { host, executed, ended, aborts, hold };
}

/** A bus that delivers nothing (the pause reaches this process through its local listeners). */
const quietBus = () => ({
  publish: () => true,
  subscribe: () => () => {},
  request: async () => null
});

function admissionOf(now = Date.now) {
  return new Admission({ store: new AdmissionStore({ documents, now }), now });
}

function executorOf(workerId, { hosts, clock, unattendedPause } = {}) {
  const now = clock?.now || Date.now;
  const executor = new RunExecutor({
    store: new JobStore({
      documents,
      seal: createJobSeal({ keySource: () => KEY }),
      now,
      onIntegrity: () => {}
    }),
    admission: admissionOf(now),
    recipeFor: () => hosts?.host ?? null,
    workerId,
    now,
    platform: () => platform,
    claimOptions: { lookupUser, documents },
    groundOf: async () => null,
    bus: quietBus(),
    ...(unattendedPause ? { unattendedPause } : {})
  });
  created.push(executor);
  return executor;
}

let sequence = 0;
function specOf({ origin = 'schedule', resumable = false } = {}) {
  sequence += 1;
  return {
    resumable,
    runId: `p${sequence}-${Date.now().toString(36)}`,
    kind: 'test',
    origin,
    recipe: { source: 'probe' },
    principalRef: {
      type: 'user',
      id: 'ada',
      authMode: 'local',
      groups: ['users'],
      capturedAt: new Date().toISOString()
    },
    ownerId: 'ada',
    model: 'gpt'
  };
}

async function until(check, what, executors = created) {
  for (let round = 0; round < 5; round += 1) {
    await Promise.all(executors.map(executor => executor.idle()));
    if (await check()) return;
  }
  assert.fail(`expected ${what}`);
}

/**
 * Wait for the sweep an executor runs now, and for each one it starts right
 * after it (`_sweepAfterCurrent`); starts none.
 */
async function sweepsSettled(executor) {
  for (let sweeping = executor._sweeping; sweeping; sweeping = executor._sweeping) {
    await sweeping;
  }
}

const stateOf = async (executor, runId) => (await executor.store.read(runId))?.state ?? null;
const entriesOf = async executor => (await executor.admission.quotaOf('ada')).entries;

describe('the pause record', () => {
  it('is stored, read back by another process, and names no person', async () => {
    const admission = admissionOf();
    const now = Date.parse('2026-12-01T10:00:00.000Z');
    const { pause, changed } = await pauseUnattended(
      { drainMinutes: 15 },
      { admission, now, bus: {} }
    );
    assert.equal(changed, true);
    assert.deepEqual(pause, {
      paused: true,
      since: '2026-12-01T10:00:00.000Z',
      drainMinutes: 15,
      drainEndsAt: '2026-12-01T10:15:00.000Z',
      draining: true,
      resumedAt: null
    });
    assert.equal(unattendedPausedForTests(), 1, 'the gauge says paused');
    assert.deepEqual(observe('ihub.run_job.unattended_paused'), [1]);

    // A restart: a new admission over the same storage reads it.
    const again = await readUnattendedPause({ admission: admissionOf(), now: now + 60_000 });
    assert.equal(again.paused, true);
    assert.equal(again.draining, true);
    const later = await readUnattendedPause({ admission: admissionOf(), now: now + 16 * 60_000 });
    assert.equal(later.draining, false, 'the drain time ended');

    const stored = await new AdmissionStore({ documents }).read('run-pools', PAUSE_SCOPE);
    assert.deepEqual(Object.keys(stored.data).sort(byCodeUnit), [
      'drainEndsAt',
      'drainMinutes',
      'paused',
      'seq',
      'since',
      'v',
      'writtenAt'
    ]);
  });

  it('keeps the start of a pause that is on already and counts the new drain time from now', async () => {
    const admission = admissionOf();
    const t0 = Date.parse('2026-12-01T10:00:00.000Z');
    await pauseUnattended({ drainMinutes: 15 }, { admission, now: t0, bus: {} });
    const { pause, changed } = await pauseUnattended(
      { drainMinutes: 0 },
      { admission, now: t0 + 5 * 60_000, bus: {} }
    );
    assert.equal(changed, false);
    assert.equal(pause.since, '2026-12-01T10:00:00.000Z');
    assert.equal(pause.drainEndsAt, '2026-12-01T10:05:00.000Z');
    assert.equal(pause.draining, false);
  });

  it('resumes once: a second resume changes nothing', async () => {
    const admission = admissionOf();
    await pauseUnattended({ drainMinutes: 1 }, { admission, bus: {} });
    const first = await resumeUnattended({ admission, bus: {} });
    assert.equal(first.changed, true);
    assert.equal(first.pause.paused, false);
    assert.equal(typeof first.pause.resumedAt, 'string', 'when the pause ended');
    assert.equal(unattendedPausedForTests(), 0);
    assert.deepEqual(observe('ihub.run_job.unattended_paused'), [0]);
    const second = await resumeUnattended({ admission, bus: {} });
    assert.equal(second.changed, false);
    assert.equal((await readUnattendedPause({ admission: admissionOf() })).paused, false);
  });

  it('takes a whole number of minutes from 0 to a day, nothing else', () => {
    assert.equal(drainMinutesOf(0), 0);
    assert.equal(drainMinutesOf(MAX_DRAIN_MINUTES), MAX_DRAIN_MINUTES);
    for (const bad of [undefined, null, -1, 1.5, '10', MAX_DRAIN_MINUTES + 1, Number.NaN]) {
      assert.throws(
        () => drainMinutesOf(bad),
        error => error.code === 'VALIDATION_FAILED',
        String(bad)
      );
    }
  });

  it('reads a record that was never written as not paused', () => {
    assert.deepEqual(pauseViewOf(null), {
      paused: false,
      since: null,
      drainMinutes: null,
      drainEndsAt: null,
      draining: false,
      resumedAt: null
    });
  });

  it('does not count the time spent paused against the age of a run that waits for a pickup', () => {
    const t0 = Date.parse('2026-12-01T10:00:00.000Z');
    const settings = { maxAttempts: 2, resumeMaxAgeMinutes: 30 };
    const head = {
      resumable: true,
      formatVersion: JOB_FORMAT_VERSION,
      createdAt: '2026-12-01T09:00:00.000Z'
    };
    // Put back at 10:00, the pause lasted until 10:45; picked up at 10:50.
    const latest = { attempt: 1, state: 'released', heartbeatAt: new Date(t0).toISOString() };
    const now = t0 + 50 * 60_000;
    assert.deepEqual(pickupVerdict({ head, latest, now, settings }), {
      pickup: false,
      code: RESUME_CODES.EXPIRED
    });
    const resumed = pauseViewOf({
      paused: false,
      resumedAt: new Date(t0 + 45 * 60_000).toISOString()
    });
    assert.equal(pauseAgeFloor(resumed, now), t0 + 45 * 60_000);
    assert.equal(
      pickupVerdict({ head, latest, now, settings, ageFloor: pauseAgeFloor(resumed, now) }).pickup,
      true
    );
    // While paused the run does not age at all.
    const paused = pauseViewOf({ paused: true, since: new Date(t0).toISOString() }, now);
    assert.equal(pauseAgeFloor(paused, now), now);
    // A resume long ago does not make an old run young.
    const longAgo = pauseViewOf({
      paused: false,
      resumedAt: new Date(t0 - 60 * 60_000).toISOString()
    });
    assert.equal(
      pickupVerdict({ head, latest, now, settings, ageFloor: pauseAgeFloor(longAgo, now) }).code,
      RESUME_CODES.EXPIRED
    );
    assert.equal(pauseAgeFloor(pauseViewOf(null), now), null);
  });
});

describe('paused: no unattended run starts', () => {
  it('a scheduled run stays queued with its place; a chat answer runs; resume starts it', async () => {
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    await pauseUnattended({ drainMinutes: 0 }, { admission: executor.admission, bus: {} });

    const scheduled = specOf();
    await executor.submit(scheduled);
    const chat = specOf({ origin: 'person' });
    await executor.submit(chat);
    await until(async () => (await stateOf(executor, chat.runId)) === 'done', 'the chat answer');
    await executor.sweep();
    await executor.idle();
    assert.equal(await stateOf(executor, scheduled.runId), 'queued');
    assert.deepEqual(hosts.executed, [chat.runId], 'only the chat answer ran');
    assert.deepEqual(
      (await entriesOf(executor)).map(entry => [entry.runId, entry.state]),
      [[scheduled.runId, 'queued']],
      'the scheduled run keeps its place'
    );

    await resumeUnattended({ admission: executor.admission, bus: {} });
    await executor.sweep();
    await until(
      async () => (await stateOf(executor, scheduled.runId)) === 'done',
      'the held run after the resume'
    );
  });

  it('survives a restart: the next process claims nothing unattended until the resume', async () => {
    const hosts = probe();
    const first = executorOf(A, { hosts });
    await pauseUnattended({ drainMinutes: 0 }, { admission: first.admission, bus: {} });
    const scheduled = specOf({ resumable: true });
    await first.submit(scheduled);
    await first.idle();
    await first.shutdown({ graceMs: 50 });

    // The next start: new objects over the same storage, the boot sweep.
    const next = executorOf(B, { hosts });
    await next.sweep();
    await next.idle();
    assert.equal(await stateOf(next, scheduled.runId), 'queued');
    assert.deepEqual(hosts.executed, []);

    // The resume is made by the started executor's own listener (no sweep here).
    next.start();
    await resumeUnattended({ admission: next.admission, bus: {} });
    await until(
      async () => (await stateOf(next, scheduled.runId)) === 'done',
      'the run after the resume'
    );
    assert.deepEqual(hosts.executed, [scheduled.runId]);
  });
  it('a resume while a pump reads the pause is not swallowed by that pump', async () => {
    const hosts = probe();
    // A pump reads the pause before the resume and returns that view only
    // after the resume was stored: it claims nothing unattended itself.
    let holdNext = false;
    let reached;
    const atRead = new Promise(resolve => {
      reached = resolve;
    });
    let letGo;
    const goOn = new Promise(resolve => {
      letGo = resolve;
    });
    let executor = null;
    const unattendedPause = async () => {
      const view = await readUnattendedPause({ admission: executor.admission });
      if (holdNext) {
        holdNext = false;
        reached();
        await goOn;
      }
      return view;
    };
    executor = executorOf(A, { hosts, unattendedPause });
    await pauseUnattended({ drainMinutes: 0 }, { admission: executor.admission, bus: {} });
    const scheduled = specOf();
    await executor.submit(scheduled, { poke: false });
    executor.start();
    await sweepsSettled(executor);
    await executor.idle();
    assert.equal(await stateOf(executor, scheduled.runId), 'queued');

    // A pump in flight (as one a run's end or another process starts).
    holdNext = true;
    const pumping = executor._pumpSoon();
    await atRead;
    await resumeUnattended({ admission: executor.admission, bus: {} });
    letGo();
    await pumping;
    // No sweep: the periodic one comes only every 30 s.
    await executor.idle();
    assert.equal(
      await stateOf(executor, scheduled.runId),
      'done',
      'claimed by a pump after the one that read the pause before the resume'
    );
    assert.deepEqual(hosts.executed, [scheduled.runId]);
  });
});

describe('drain: what runs may finish, then it is put back', () => {
  it('a run that runs when the pause begins goes on until the drain time ends', async () => {
    const clock = createFakeClock();
    const hosts = probe();
    const executor = executorOf(A, { hosts, clock });
    const spec = specOf({ resumable: true });
    const gate = hosts.hold(spec.runId);
    await executor.submit(spec);
    await gate.started;

    await pauseUnattended(
      { drainMinutes: 10 },
      { admission: executor.admission, now: clock.now(), bus: {} }
    );
    clock.advance(9 * 60_000);
    assert.deepEqual((await executor.sweep()).parked, [], 'within the drain time');
    assert.deepEqual(hosts.aborts, []);
    gate.release();
    await until(async () => (await stateOf(executor, spec.runId)) === 'done', 'its own end');
  });

  it('after the drain time a run that can be continued goes back to the queue and continues after the resume', async () => {
    const clock = createFakeClock();
    const hosts = probe();
    const executor = executorOf(A, { hosts, clock });
    const spec = specOf({ resumable: true });
    const gate = hosts.hold(spec.runId);
    await executor.submit(spec);
    await gate.started;

    await pauseUnattended(
      { drainMinutes: 10 },
      { admission: executor.admission, now: clock.now(), bus: {} }
    );
    clock.advance(11 * 60_000);
    const parkedBefore = eventCount('parked');
    assert.deepEqual((await executor.sweep()).parked, [spec.runId]);
    await executor.idle();
    assert.deepEqual(hosts.aborts, [[spec.runId, PARKED]]);
    assert.equal(eventCount('parked') - parkedBefore, 1, 'the run job event `parked`');
    const job = await executor.store.read(spec.runId);
    assert.equal(job.state, 'queued', 'put back');
    assert.equal(job.latest.state, 'released');
    assert.deepEqual(hosts.ended, [], 'nothing ended it');
    assert.deepEqual(
      (await entriesOf(executor)).map(entry => entry.state),
      ['queued']
    );
    assert.deepEqual((await executor.admission.poolOf('unattended')).slots, [], 'its slot is free');

    await resumeUnattended({ admission: executor.admission, now: clock.now(), bus: {} });
    await executor.sweep();
    await until(async () => (await stateOf(executor, spec.runId)) === 'done', 'the continuation');
    const after = await executor.store.read(spec.runId);
    assert.equal(after.latest.reason, 'pickup');
    assert.deepEqual(hosts.executed, [spec.runId, spec.runId]);
  });

  it('a parked run continues after a pause longer than resumeMaxAgeMinutes', async () => {
    const clock = createFakeClock();
    const hosts = probe();
    const executor = executorOf(A, { hosts, clock });
    const spec = specOf({ resumable: true });
    const gate = hosts.hold(spec.runId);
    await executor.submit(spec);
    await gate.started;
    await pauseUnattended(
      { drainMinutes: 0 },
      { admission: executor.admission, now: clock.now(), bus: {} }
    );
    assert.deepEqual((await executor.sweep()).parked, [spec.runId]);
    await executor.idle();
    assert.equal(await stateOf(executor, spec.runId), 'queued');

    // An upgrade that takes 45 minutes (the default resumeMaxAgeMinutes is 30).
    clock.advance(45 * 60_000);
    await executor.sweep();
    await executor.idle();
    assert.equal(await stateOf(executor, spec.runId), 'queued', 'not ended while paused');
    clock.advance(5 * 60_000);
    await resumeUnattended({ admission: executor.admission, now: clock.now(), bus: {} });
    await executor.sweep();
    await until(async () => (await stateOf(executor, spec.runId)) === 'done', 'the continuation');
    assert.equal((await executor.store.read(spec.runId)).latest.reason, 'pickup');
    assert.deepEqual(hosts.ended, [], 'not ended as expired');
  });

  it('a pause without drain time puts back what runs at once (the started executor listens)', async () => {
    const hosts = probe();
    const executor = executorOf(A, { hosts });
    const spec = specOf({ resumable: true });
    const gate = hosts.hold(spec.runId);
    await executor.submit(spec);
    await gate.started;
    executor.start();
    // Once the boot sweep is over only the executor's own listener can put the
    // run back, well before its periodic sweep (every 30 s).
    await sweepsSettled(executor);
    assert.deepEqual(hosts.aborts, []);
    await pauseUnattended({ drainMinutes: 0 }, { admission: executor.admission, bus: {} });
    await sweepsSettled(executor);
    if (hosts.aborts.length === 0) gate.release();
    assert.deepEqual(hosts.aborts, [[spec.runId, PARKED]], 'put back by the pause');
    await until(
      async () => (await executor.store.read(spec.runId))?.latest?.state === 'released',
      'the run put back by the pause'
    );
    assert.equal(await stateOf(executor, spec.runId), 'queued');
    await resumeUnattended({ admission: executor.admission, bus: {} });
    await until(async () => (await stateOf(executor, spec.runId)) === 'done', 'the continuation');
  });

  it('a pause that begins while a sweep runs is not swallowed by that sweep', async () => {
    const hosts = probe();
    // The boot sweep reads the pause before it begins and returns that view
    // only after the pause was stored: it puts nothing back itself.
    let holdNext = false;
    let reached;
    const atRead = new Promise(resolve => {
      reached = resolve;
    });
    let letGo;
    const goOn = new Promise(resolve => {
      letGo = resolve;
    });
    let executor = null;
    const unattendedPause = async () => {
      const view = await readUnattendedPause({ admission: executor.admission });
      if (holdNext) {
        holdNext = false;
        reached();
        await goOn;
      }
      return view;
    };
    executor = executorOf(A, { hosts, unattendedPause });
    const spec = specOf({ resumable: true });
    const gate = hosts.hold(spec.runId);
    await executor.submit(spec);
    await gate.started;
    holdNext = true;
    executor.start();
    await atRead;
    await pauseUnattended({ drainMinutes: 0 }, { admission: executor.admission, bus: {} });
    letGo();
    await sweepsSettled(executor);
    if (hosts.aborts.length === 0) gate.release();
    assert.deepEqual(hosts.aborts, [[spec.runId, PARKED]], 'put back by the pause');
    await until(
      async () => (await executor.store.read(spec.runId))?.latest?.state === 'released',
      'the run put back by a sweep after the one that read the state before the pause'
    );
    await resumeUnattended({ admission: executor.admission, bus: {} });
    await until(async () => (await stateOf(executor, spec.runId)) === 'done', 'the continuation');
  });

  it('after the drain time a run that cannot be continued ends as interrupted', async () => {
    const clock = createFakeClock();
    const hosts = probe();
    const executor = executorOf(A, { hosts, clock });
    const spec = specOf({ resumable: false });
    const gate = hosts.hold(spec.runId);
    await executor.submit(spec);
    await gate.started;

    await pauseUnattended(
      { drainMinutes: 0 },
      { admission: executor.admission, now: clock.now(), bus: {} }
    );
    assert.deepEqual((await executor.sweep()).parked, [spec.runId]);
    await until(async () => (await stateOf(executor, spec.runId)) === 'failed', 'its end');
    assert.equal((await executor.store.read(spec.runId)).latest.endState.code, 'INTERRUPTED');
    assert.deepEqual(await entriesOf(executor), []);
  });

  it('leaves a chat answer alone at the end of the drain time', async () => {
    const clock = createFakeClock();
    const hosts = probe();
    const executor = executorOf(A, { hosts, clock });
    const spec = specOf({ origin: 'person', resumable: true });
    const gate = hosts.hold(spec.runId);
    await executor.submit(spec);
    await gate.started;
    await pauseUnattended(
      { drainMinutes: 0 },
      { admission: executor.admission, now: clock.now(), bus: {} }
    );
    assert.deepEqual((await executor.sweep()).parked, []);
    assert.deepEqual(hosts.aborts, []);
    gate.release();
    await until(async () => (await stateOf(executor, spec.runId)) === 'done', 'the answer');
  });
});

describe('the start of the server', () => {
  it('says that unattended runs are paused, and nothing when they are not', async () => {
    const { logUnattendedPauseAtBoot } = await import('../../../services/run/unattendedPause.js');
    const lines = [];
    const log = { warn: (message, meta) => lines.push([message, meta]) };
    const admission = admissionOf();
    await resumeUnattended({ admission, bus: {} });
    assert.equal((await logUnattendedPauseAtBoot({ admission, log })).paused, false);
    assert.deepEqual(lines, []);
    await pauseUnattended({ drainMinutes: 0 }, { admission, bus: {} });
    assert.equal((await logUnattendedPauseAtBoot({ admission: admissionOf(), log })).paused, true);
    assert.equal(lines.length, 1);
    assert.match(lines[0][0], /^Unattended runs are paused/);
    await resumeUnattended({ admission, bus: {} });
  });
});
