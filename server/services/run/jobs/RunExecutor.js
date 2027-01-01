// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The run executor: one per server process. It admits runs, claims them,
 * runs them, writes their heartbeat and ends them (#3777).
 *
 * - **Submit.** Admission in three steps (`admission.js`): a reservation in
 *   the principal's quota record (over the quota: `RUN_QUEUE_FULL`, 429), the
 *   job head, created create-only (`JobStore`), and the reservation turned
 *   into `queued`. A run is acknowledged only after the third step. A second
 *   submit of the same run id is one job.
 * - **Claim.** The submitting process claims at once; any process claims what
 *   is queued at its sweep and when one of its runs ended. A claim is
 *   `claim.js` (re-authorisation) with the admission steps right before the
 *   epoch is created: the entry names the epoch, a pool slot is taken for that
 *   epoch, and only then the epoch is created. A claim that loses its create
 *   starts nothing and gives back what it took.
 * - **Run.** The job's recipe names the host that runs it (`recipes.js`). The
 *   holder writes a heartbeat into its own epoch every `heartbeatMs` and reads
 *   the stop marker each time; a stop request on the bus is only the hint.
 * - **End.** The holder writes the end into its own epoch, then removes the
 *   run from its principal's record and frees its slot. A run that waits (an
 *   approval) gives its slot back and keeps its entry as `waiting`; a wake is
 *   a claim with the full re-authorisation.
 * - **Sweep.** Every 30 s, in any process, transitions only: entries whose
 *   job ended or is gone are removed, a reservation or a claim that stopped
 *   before its create is recovered at its second sighting (the claim behind a
 *   fence: the sweep creates the planned epoch as `recovered`), a slot nobody
 *   holds is freed at its second sighting, and a job held by a process that
 *   has ended (the ground `exited`) is picked up again when it can be
 *   resumed (`resume.js`: resumable, younger than `resumeMaxAgeMinutes` (the
 *   time unattended runs were paused does not count), of
 *   this record format, picked up fewer than `maxAttempts` times), and
 *   otherwise settled as failed with the code that says why.
 * - **Takeover.** A job whose heartbeat sequence the sweep has seen unchanged
 *   for `takeoverMs` on its own clock (the ground `silent`) is taken over: the
 *   sweep claims the next epoch with the reason `takeover`, one transition
 *   moves the entry and one moves the pool slot to that epoch, and a job that
 *   can be resumed continues from its journal; any other is settled. The old
 *   holder may be alive: it is stopped at its next chokepoint by the fencing
 *   of `fencing.js` (`assertHolder`), aborts with `lease_lost`, and writes
 *   nothing more into the job's records, its own epoch included (the higher
 *   epoch supersedes it; a final state there would end the takeover).
 *
 * A process ended when the cluster primary saw its exit (it announces the
 * worker id, and answers with the list), or when its worker id carries the
 * boot id of an earlier start whose process is gone (`processRegister.js`).
 * A heartbeat that stands still does not prove that a holder ended; it is the
 * ground of a takeover only because a holder that continues is fenced.
 *
 * At shutdown the process stops claiming, aborts the runs it holds, waits
 * until each has returned, and writes their end as its last act: a run that
 * can be resumed is put back (`released`, its attempt kept) and the next
 * process picks it up; any other run ends. A run that has not returned when
 * the grace ends is not written by this process at all (its epoch stays
 * `running`, and it is picked up or settled on the ground `exited`). A call
 * that may change something and has no result is never repeated
 * (`resume.js`).
 *
 * @module services/run/jobs/RunExecutor
 */
import configCache from '../../../configCache.js';
import logger from '../../../utils/logger.js';
import { runAgentIdOf } from '../../agents/runAgentRef.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import { publish, request, subscribe } from '../../../clusterBus.js';
import {
  recordRunJobEvent,
  recordRunJobSweep,
  recordRunQueued,
  setRunsStuck
} from '../../../telemetry/metrics.js';
import { resolve as resolveLimits, runLimitSettings } from '../limits.js';
import { JobGoneError, JobRecordError, getJobStore, workerIdOf } from './JobStore.js';
import {
  canTakeOver,
  epochKey,
  isFinalState,
  observeHeartbeat,
  REFUSALS,
  releasedByHolder
} from './lease.js';
import { Hold, LEASE_LOST, isLeaseLost, runWithHold } from './fencing.js';
import { RUN_CLAIMS_NAMESPACE } from './JobStore.js';
import { claimJob, describeEndState } from './claim.js';
import { JobIntegrityError } from './jobSeal.js';
import {
  CLAIM_REFUSALS,
  RUN_QUEUE_FULL,
  capOf,
  getAdmission,
  providerSupportsAdmission
} from './admission.js';
import { recipeFor } from './recipes.js';
import { PARKED, releasesRun } from './abortCodes.js';
import {
  drainOver,
  onUnattendedPauseChange,
  pauseAgeFloor,
  readUnattendedPause
} from '../unattendedPause.js';
import {
  TRANSLATION_JOB_KIND,
  TRANSLATION_POOL,
  translationSettings
} from '../../translation/translationSettings.js';
import { CHAT_EXPORT_JOB_KIND, CHAT_EXPORT_POOL } from '../../chatExport/chatExportSettings.js';
import {
  INVESTIGATION_JOB_KIND,
  INVESTIGATION_POOL,
  investigationSettings
} from '../../investigation/investigationSettings.js';
import { PICKUP_REASON, pickupVerdict } from './resume.js';
import {
  BUS_ENDED_WORKERS,
  BUS_QUEUED,
  BUS_STOP,
  BUS_WORKER_EXITED,
  bootDirectory,
  earlierWorkerState,
  listBootRecords,
  parseWorkerId,
  selfIdentity
} from './processRegister.js';

const COMPONENT = 'RunExecutor';

/** How often the sweep runs. */
export const SWEEP_MS = 30_000;

/** The default `takeoverMs` (`platform.runs.takeoverMs`). */
export const TAKEOVER_MS = 180_000;

/** The default `heartbeatMs` (`platform.runs.heartbeatMs`). */
export const HEARTBEAT_MS = 45_000;

/**
 * The takeover time is at least this many heartbeats: a holder whose
 * heartbeat is merely slow is never taken for one that stopped.
 */
export const HEARTBEATS_PER_TAKEOVER = 3;

/** The sweep runs at least this often per `takeoverMs`, so a takeover is not late by a sweep. */
export const SWEEPS_PER_TAKEOVER = 6;

/** How long a shutdown waits for the runs it aborted. */
export const SHUTDOWN_GRACE_MS = 3_000;

/** The end code of a run whose process stopped while it ran. */
export const INTERRUPTED = 'INTERRUPTED';

/** What a run waits on when its model does not answer; it goes on without a person. */
const WAIT_FOR_MODEL = 'model';
const waitsForModel = record => record?.waitingOn?.kind === WAIT_FOR_MODEL;
/** The end code of a run that would wait while its owner has `maxWaitingPerUser` waiting. */
export const TOO_MANY_WAITING = 'TOO_MANY_WAITING';

/** The refusal of a claim while unattended runs are paused: the job stays queued. */
export const RUNS_PAUSED = 'RUNS_PAUSED';

export { PARKED, releasesRun };

/**
 * The end code of a run whose end the job record refused (an outcome the
 * store cannot hold): it ends as failed instead of being written again.
 */
export const END_REFUSED = 'JOB_RECORD_INVALID';

/** A submit while this process shuts down: the run is not refused, it is to be tried again. */
export const SHUTTING_DOWN = 'SERVICE_UNAVAILABLE';

/**
 * How long a run a person waits for is left to the process that submitted it:
 * that process claims it at once and tells the person on their own request
 * (a chat turn streamed on its POST). Another process's pump takes it only
 * after this, when the submitter did not (it ended, or the pool was full).
 */
export const SUBMITTER_GRACE_MS = 10_000;

/** End codes must be codes (`JobStore`); anything else is reported as this. */
const CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
export function endCodeOf(code, fallback = 'RUN_FAILED') {
  return typeof code === 'string' && CODE_PATTERN.test(code) ? code : fallback;
}

/** Why the executor aborted a run (the signal's reason). */
export class RunAbort extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AbortError';
    this.code = code;
  }
}

/** The pool a job runs in: a person waits for it, or nobody does; translations, exports and case files have their own. */
export function poolOfHead(head) {
  if (head?.kind === TRANSLATION_JOB_KIND) return TRANSLATION_POOL;
  if (head?.kind === CHAT_EXPORT_JOB_KIND) return CHAT_EXPORT_POOL;
  if (head?.kind === INVESTIGATION_JOB_KIND) return INVESTIGATION_POOL;
  return head?.origin === 'person' ? 'interactive' : 'unattended';
}

/** The limit origin of a pool (`services/run/limits.js`). */
function limitOrigin(pool) {
  return pool === 'unattended' ? 'unattended' : 'interactive';
}

/**
 * The run executor of one process.
 */
export class RunExecutor {
  /**
   * @param {Object} [options]
   * @param {Object} [options.store] - The job store
   * @param {import('./admission.js').Admission} [options.admission]
   * @param {(head: Object) => Object} [options.recipeFor] - The host of a job
   * @param {string} [options.workerId] - Default `<BOOT_ID>:<WORKER_INDEX>:<pid>`
   * @param {string} [options.bootId] - Default `BOOT_ID`
   * @param {() => number} [options.now]
   * @param {() => Object} [options.platform] - The platform configuration
   * @param {Function} [options.limits] - `limits.resolve`
   * @param {Function} [options.claim] - `claimJob`
   * @param {Object} [options.claimOptions] - Passed to every claim (`access`, `lookupUser`, …)
   * @param {(workerId: string) => Promise<'exited'|null>} [options.groundOf] - Whether the
   *   process of a worker id ended; default: the primary's list and the boot records
   * @param {Object} [options.bus] - `{ publish, subscribe, request }`
   * @param {(point: string, info: Object) => (void|Promise<void>)} [options.pause] - Tests stall
   *   a submit at `submit.afterReserve` and a claim at `claim.afterEntry` and `claim.afterSlot`
   * @param {number} [options.sweepMs]
   * @param {number} [options.shutdownGraceMs]
   * @param {number} [options.submitterGraceMs] - {@link SUBMITTER_GRACE_MS}
   * @param {{setTimeout: Function, clearTimeout: Function}} [options.timers] - The timer of the
   *   pump due when a submitter's grace ends; tests fire it themselves
   * @param {() => Promise<Object>} [options.unattendedPause] - The pause of unattended runs as
   *   it stands (`unattendedPause.js`); default: read from this executor's admission records
   */
  constructor({
    store,
    admission,
    recipeFor: recipeLookup = recipeFor,
    workerId,
    bootId,
    now = Date.now,
    platform = () => configCache.getPlatform?.() || {},
    limits = resolveLimits,
    claim = claimJob,
    claimOptions = {},
    groundOf,
    bus = { publish, subscribe, request },
    pause,
    sweepMs = SWEEP_MS,
    shutdownGraceMs = SHUTDOWN_GRACE_MS,
    submitterGraceMs = SUBMITTER_GRACE_MS,
    timers = { setTimeout, clearTimeout },
    unattendedPause
  } = {}) {
    this.store = store || getJobStore();
    this.admission = admission || getAdmission();
    this.recipeFor = recipeLookup;
    this.workerId = workerId || workerIdOf();
    this.bootId = bootId ?? parseWorkerId(this.workerId)?.bootId ?? 'local';
    this.now = now;
    this.platform = platform;
    this.limits = limits;
    this.claim = claim;
    this.claimOptions = claimOptions;
    this.bus = bus;
    this._groundOf = groundOf || (workerIdArg => this._defaultGround(workerIdArg));
    this._pause = typeof pause === 'function' ? pause : null;
    /** The takeover time last raised to three heartbeats (warned once per value). */
    this._takeoverRaisedFrom = null;
    this.sweepMs = sweepMs;
    this.shutdownGraceMs = shutdownGraceMs;
    this.submitterGraceMs = submitterGraceMs;
    this._timers = timers;
    /** runId → the claim in flight */
    this._claiming = new Map();
    /** runId → what this process holds */
    this._held = new Map();
    /** Worker ids of this start the primary announced as ended. */
    this._endedWorkers = new Set();
    /** runId → a run whose end could not be written yet (the sweep writes it again). */
    this._unended = new Map();
    /** runId → heartbeat observation of another holder, on this process's clock (`lease.js`). */
    this._observed = new Map();
    this._stopping = false;
    /** Set once a shutdown gave up waiting: a claim that ends after that starts nothing. */
    this._shutDown = false;
    this._timer = null;
    this._unsubscribe = [];
    this._sweeping = null;
    this._pumping = null;
    this._pumpAgain = false;
    /** Run ids the submitter in this process gave up on: no grace for them here. */
    this._released = new Set();
    /** The pump that runs when the grace of a skipped entry ends. */
    this._graceTimer = null;
    this._graceDueAt = null;
    this._readPause =
      unattendedPause ||
      (() => readUnattendedPause({ admission: this.admission, now: this.now() }));
  }

  /**
   * Whether unattended runs are paused (`unattendedPause.js`), with the drain.
   * A record that cannot be read throws: a claim on an unknown pause is not
   * made (the sweep tries again).
   *
   * @returns {Promise<{paused: boolean, draining: boolean}>}
   */
  async unattendedPause() {
    return this._readPause();
  }

  async _stall(point, info) {
    if (this._pause) await this._pause(point, info);
  }

  /** The caps that apply to a principal's run in a pool, for a model. */
  caps(pool, principal, model) {
    const resolved = this.limits(
      limitOrigin(pool),
      principal || null,
      model ? { id: model } : null,
      { platform: this.platform() }
    );
    // A translation runs for a long time and keeps a model busy: few at once, one per person.
    if (pool === TRANSLATION_POOL) {
      return {
        maxQueued: capOf(resolved.maxQueuedPerUser),
        maxWaiting: capOf(resolved.maxWaitingPerUser),
        perUser: 1,
        poolMax: translationSettings(this.platform()).maxConcurrentJobs,
        perModel: null
      };
    }
    // A case file keeps the model busy for up to hours: few at once, one per person.
    if (pool === INVESTIGATION_POOL) {
      return {
        maxQueued: capOf(resolved.maxQueuedPerUser),
        maxWaiting: capOf(resolved.maxWaitingPerUser),
        perUser: 1,
        poolMax: investigationSettings(this.platform()).maxConcurrentJobs,
        perModel: null
      };
    }
    // An export reads and packs every chat: one at a time, the others wait.
    if (pool === CHAT_EXPORT_POOL) {
      return { maxQueued: null, maxWaiting: null, perUser: 1, poolMax: 1, perModel: null };
    }
    return {
      maxQueued: capOf(resolved.maxQueuedPerUser),
      maxWaiting: capOf(resolved.maxWaitingPerUser),
      perUser: capOf(resolved.maxConcurrentPerUser),
      poolMax: capOf(resolved.maxConcurrent),
      perModel: capOf(resolved.maxConcurrentPerModel)
    };
  }

  _settings() {
    return runLimitSettings(this.platform());
  }

  _heartbeatMs() {
    return this._settings().heartbeatMs || HEARTBEAT_MS;
  }

  /**
   * The takeover time in effect: `takeoverMs`, but never less than
   * {@link HEARTBEATS_PER_TAKEOVER} heartbeats. A configuration whose
   * heartbeat comes as rarely as the takeover time (both are admin settings,
   * validated one by one) would otherwise take over every healthy run that
   * lasts longer than that; it is raised here, with a warning once.
   */
  _takeoverMs() {
    const configured = this._settings().takeoverMs || TAKEOVER_MS;
    const floor = HEARTBEATS_PER_TAKEOVER * this._heartbeatMs();
    if (configured >= floor) return configured;
    if (this._takeoverRaisedFrom !== configured) {
      this._takeoverRaisedFrom = configured;
      logger.warn('The takeover time is shorter than three heartbeats; it is raised', {
        component: COMPONENT,
        takeoverMs: configured,
        heartbeatMs: this._heartbeatMs(),
        effectiveTakeoverMs: floor
      });
    }
    return floor;
  }

  /**
   * Whether the heartbeat of a job's running epoch stood still for
   * `takeoverMs` on this process's clock (the ground `silent`), from what the
   * sweeps of this process observed.
   */
  _silent(job) {
    if (!job?.latest || job.state !== 'running') return false;
    const epochDoc = { ...job.latest, epoch: job.latestEpoch };
    return canTakeOver(this._observed.get(job.runId) || null, epochDoc, {
      now: this.now(),
      takeoverMs: this._takeoverMs()
    });
  }

  /** Start the sweep and listen on the bus. */
  start() {
    this._unsubscribe.push(
      this.bus.subscribe(BUS_WORKER_EXITED, payload => {
        if (typeof payload?.workerId === 'string') {
          this._endedWorkers.add(payload.workerId);
          void this.sweepSoon();
        }
      }),
      this.bus.subscribe(BUS_STOP, payload => {
        const held = this._held.get(payload?.runId);
        if (held) this._abortHeld(held, new RunAbort('STOP_REQUESTED', 'A stop was requested'));
      }),
      // Another process put a run back (its shutdown): it is claimed now.
      this.bus.subscribe(BUS_QUEUED, () => {
        if (!this._stopping) this._pumpSoon().catch(() => {});
      }),
      // Unattended runs were resumed: what waited is claimed now. A pump in
      // flight may have read the pause before the resume: `_pumpSoon` runs
      // one more pass after it, which reads the pause again. A pause stops
      // claims by itself (every claim of an unattended run reads it).
      onUnattendedPauseChange(
        view => {
          if (this._stopping) return;
          if (view?.paused === false) this._pumpSoon().catch(() => {});
          // A pause without drain time puts back what runs here now.
          else if (view?.paused === true && view.draining !== true) this._sweepAfterCurrent();
        },
        { bus: this.bus }
      )
    );
    // Often enough that a silent holder is taken over within a sweep of its
    // takeover time: every 30 s at the default of 3 minutes.
    const takeoverMs = this._takeoverMs();
    const interval = Math.min(
      this.sweepMs,
      Math.max(1_000, Math.floor(takeoverMs / SWEEPS_PER_TAKEOVER))
    );
    this._timer = setInterval(() => this.sweepSoon()?.catch(() => {}), interval);
    this._timer.unref?.();
    // The boot scan: what an earlier start left is settled now.
    void this.sweepSoon();
    return this;
  }

  /**
   * Run a sweep after the one running now, or now when none runs: the one
   * running may have read the state before a change it has to act on (a
   * pause that began while it ran).
   */
  _sweepAfterCurrent() {
    const running = this._sweeping;
    (running ? running.then(() => this.sweepSoon()) : Promise.resolve(this.sweepSoon())).catch(
      () => {}
    );
  }

  /** Run a sweep unless one is running. */
  sweepSoon() {
    if (this._stopping || this._sweeping) return this._sweeping;
    const startedAt = performance.now();
    this._sweeping = this.sweep()
      .then(() => recordRunJobSweep('ok', (performance.now() - startedAt) / 1000))
      .catch(error => {
        recordRunJobSweep('failed', (performance.now() - startedAt) / 1000);
        logger.warn('The run sweep failed', { component: COMPONENT, error: error.message });
      })
      .finally(() => {
        this._sweeping = null;
      });
    return this._sweeping;
  }

  // -------------------------------------------------------------------------
  // Submit
  // -------------------------------------------------------------------------

  /**
   * Admit a run: reserve, create the job, mark it queued. Throws
   * `RUN_QUEUE_FULL` (429) over the quota; a run id submitted before is the
   * same job.
   *
   * @param {Object} spec - What `JobStore.create` takes, plus:
   * @param {string} [spec.pool] - Default from the origin
   * @param {string} [spec.model] - The model the pool counts it under
   * @param {Object} [options]
   * @param {boolean} [options.poke=true] - Claim it right away (false: the caller pokes it
   *   once what the run reads is stored)
   * @returns {Promise<{runId: string, created: boolean, state?: string}>}
   * @throws {ServiceError} `RUN_QUEUE_FULL` over the quota; `SERVICE_UNAVAILABLE` (503) while
   *   this process shuts down, which is no refusal: the caller keeps the run for the next process
   */
  async submit(spec, { poke = true } = {}) {
    if (this._stopping) {
      throw new ServiceError(SHUTTING_DOWN, 'The server is shutting down; try again shortly');
    }
    const principalId = String(spec.ownerId ?? spec.principalRef?.id ?? spec.principal?.id ?? '');
    const pool = spec.pool || (spec.origin === 'person' ? 'interactive' : 'unattended');
    const model = spec.model ?? spec.recipe?.modelId ?? null;
    const caps = this.caps(pool, spec.principal || spec.principalRef, model);
    const reserved = await this.admission.reserve(
      principalId,
      {
        runId: spec.runId,
        kind: spec.kind,
        origin: spec.origin,
        pool,
        model,
        parentRunId: spec.parentRunId,
        agentId: runAgentIdOf({ agentId: spec.agentId, appId: spec.recipe?.appId })
      },
      { maxQueued: caps.maxQueued }
    );
    if (!reserved.ok) {
      recordRunJobEvent('refused', spec.kind);
      throw queueFull();
    }
    await this._stall('submit.afterReserve', { runId: spec.runId });
    let created;
    try {
      const { pool: _pool, model: _model, ...jobSpec } = spec;
      created = await this.store.create({ ...jobSpec, ownerId: principalId });
    } catch (error) {
      if (!reserved.existing) {
        await this.admission.remove(principalId, spec.runId, {
          onlyIf: entry => entry.state === 'reserved'
        });
      }
      throw error;
    }
    if (!created.created) {
      // Submitted before: one job. A job that ended already takes no place.
      const job = await this.store.read(spec.runId);
      if (!job || isFinalState(job.state)) {
        if (!reserved.existing) await this.admission.remove(principalId, spec.runId);
        return { runId: spec.runId, created: false, state: job?.state ?? null };
      }
    }
    const marked = await this.admission.markQueued(principalId, spec.runId);
    if (!marked.ok) {
      // The reservation was given away while this admission stalled: the run
      // was never acknowledged, so its job goes.
      if (created.created) await this.store.delete(spec.runId);
      recordRunJobEvent('refused', spec.kind);
      throw queueFull();
    }
    if (created.created) recordRunJobEvent('admitted', spec.kind);
    // The claim reports its own failures (`poke`); the submit does not wait for it.
    if (poke) void this.poke(spec.runId);
    return { runId: spec.runId, created: created.created };
  }

  // -------------------------------------------------------------------------
  // Claim
  // -------------------------------------------------------------------------

  /**
   * Try to claim and run a job here, unless a claim of it is in flight or it
   * runs here already.
   *
   * @param {string} runId
   * @param {Object} [options]
   * @param {Object} [options.principalRefresh] - Groups the user brought at a sign-in
   * @param {boolean} [options.takeover] - Take the job over when its holder is silent (the sweep)
   * @returns {Promise<Object|null>} The claim's result, or null when nothing was tried
   */
  poke(runId, options = {}) {
    if (this._stopping || this._claiming.has(runId) || this._held.has(runId)) return null;
    const attempt = this._tryClaim(runId, options)
      .catch(error => {
        logger.error('A run could not be claimed', {
          component: COMPONENT,
          runId,
          error: error.code || error.message
        });
        return null;
      })
      .finally(() => {
        if (this._claiming.get(runId) === attempt) this._claiming.delete(runId);
      });
    this._claiming.set(runId, attempt);
    return attempt;
  }

  async _tryClaim(runId, { principalRefresh, takeover = false } = {}) {
    let job;
    try {
      job = await this.store.read(runId);
    } catch (error) {
      if (!(error instanceof JobIntegrityError)) throw error;
    }
    if (job && isFinalState(job.state)) return { ok: false, code: REFUSALS.FINAL };
    let reason = job?.state === 'waiting' ? 'wake' : 'start';
    let ground;
    if (job?.state === 'running') {
      // Held by a process that ended: the sweep put its place back, and the
      // job is picked up (on the ground `exited`). Held by one that lives, or
      // by this one: not claimed.
      const holder = job.latest?.workerId;
      ground = holder && holder !== this.workerId ? await this.groundOf(holder) : null;
      if (ground === 'exited') {
        reason = 'pickup';
      } else if (takeover && holder && holder !== this.workerId && this._silent(job)) {
        // Alive or not, its heartbeat stood still for the takeover time: the
        // job is taken over, and the holder is fenced (`fencing.js`).
        ground = 'silent';
        reason = 'takeover';
      } else {
        return { ok: false, code: REFUSALS.HELD, retry: true };
      }
    } else if (job?.state === 'queued' && releasedByHolder(job.latest)) {
      // It ran before and its holder put it back at a shutdown: a pickup. A
      // job behind the sweep's fence (`recovered`: a claim that never created
      // its epoch) is started again, as before.
      if (Number.isInteger(job.latest.attempt) && job.latest.attempt >= 1) reason = 'pickup';
    }
    // Unattended runs are paused: nothing of the pool starts, continues or is
    // taken over. The job keeps its place; the resume claims it. Read before
    // the pickup verdict: the time spent paused does not age the run.
    let ageFloor = null;
    if (job?.head && poolOfHead(job.head) === 'unattended') {
      const pause = await this.unattendedPause();
      if (pause.paused) return { ok: false, code: RUNS_PAUSED, retry: true };
      ageFloor = pauseAgeFloor(pause, this.now());
    }
    if ((reason === 'pickup' || reason === 'takeover') && job.head) {
      const verdict = pickupVerdict({
        head: job.head,
        latest: job.latest,
        now: this.now(),
        settings: this._settings(),
        ageFloor
      });
      if (!verdict.pickup) {
        const principalId = String(job.ownerId ?? job.head.principalRef?.id ?? '');
        let entry = null;
        if (ground) {
          // Its holder ended. While its entry still runs, the sweep settles it
          // with the slot it holds; once the sweep put it back in the queue
          // (a pickup that found no free slot, and later no longer passes the
          // verdict), nothing else would: it is settled here.
          entry =
            (await this.admission.quotaOf(principalId)).entries.find(
              item => item.runId === runId
            ) || {};
          // Taken over (the ground `silent`): it is settled here, with the slot
          // its entry names; the holder, if it continues, is fenced.
          if (entry.state === 'running' && ground === 'exited') {
            return { ok: false, code: verdict.code, retry: true };
          }
        }
        const ended = await this._settleInterrupted(runId, {
          principalId,
          entry,
          head: job.head,
          code: verdict.code,
          ground
        });
        return { ok: false, code: verdict.code, ended };
      }
    }
    // Every claim path (a hand-over, a wake, the pump) judges the principal by
    // what its host holds now: a job's own reference is as old as its submit.
    const refresh =
      principalRefresh || (job?.head ? await this._principalRefreshOf(job.head) : null);
    let admitted = null;
    const result = await this.claim(runId, {
      workerId: this.workerId,
      reason,
      ...(ground ? { ground } : {}),
      store: this.store,
      now: this.now,
      platform: this.platform(),
      ...this.claimOptions,
      ...(refresh ? { principalRefresh: refresh } : {}),
      admit: async ({ plan, head, principal }) => {
        const principalId = String(plan.ownerId ?? head.principalRef.id);
        const pool = poolOfHead(head);
        const caps = this.caps(pool, principal, head.recipe?.modelId || null);
        if (reason === 'takeover') {
          return this._admitTakeover({ runId, plan, head, principalId, pool, caps }).then(
            result => {
              if (result.admitted) admitted = result.admitted;
              return result.verdict;
            }
          );
        }
        const entry = await this.admission.startClaim(principalId, runId, {
          epoch: plan.epoch,
          claimBy: this.workerId,
          maxConcurrentPerUser: caps.perUser
        });
        if (!entry.ok) {
          // Not in the record: never acknowledged (a restored backup, a record
          // removed by hand). The job ends.
          const end = entry.code === CLAIM_REFUSALS.NOT_ADMITTED;
          return { ok: false, code: end ? RUN_QUEUE_FULL : entry.code, end };
        }
        // The model the run was admitted under (its pool counts per model).
        const model = entry.entry.model ?? head.recipe?.modelId ?? null;
        await this._stall('claim.afterEntry', { runId, epoch: plan.epoch });
        const slot = await this.admission.takeSlot(
          pool,
          { runId, epoch: plan.epoch, model },
          { maxConcurrent: caps.poolMax, maxPerModel: caps.perModel }
        );
        if (!slot.ok) {
          await this.admission.backToQueued(principalId, runId, plan.epoch);
          return { ok: false, code: slot.code };
        }
        admitted = { principalId, pool, epoch: plan.epoch, model };
        // How long the run waited for its place: since it was queued, woken,
        // or put back (a shutdown, the sweep), not since its first submit.
        const waitedFrom = waitStartOf(entry.entry);
        if (waitedFrom !== null) {
          recordRunQueued(head.kind, Math.max(0, this.now() - waitedFrom) / 1000);
        }
        await this._stall('claim.afterSlot', { runId, epoch: plan.epoch });
        return { ok: true };
      }
    });
    if (result.ok) {
      if (reason === 'takeover') {
        recordRunJobEvent('taken_over', job.head?.kind);
        logger.warn('A run whose holder showed no sign of life was taken over', {
          component: COMPONENT,
          runId,
          epoch: result.handle.epoch,
          from: job.latest?.workerId
        });
      }
      this._run(result, admitted);
      return result;
    }
    await this._afterRefusal(runId, result, admitted, job);
    return result;
  }

  /**
   * The admission steps of a takeover: the entry, running under the silent
   * holder's epoch, is moved to the planned epoch, then its pool slot is
   * moved to it in one transition. The pool never counts the run twice.
   */
  async _admitTakeover({ runId, plan, head, principalId, pool, caps }) {
    const from = plan.previous?.epoch;
    const moved = await this.admission.moveClaim(principalId, runId, {
      from,
      to: plan.epoch,
      claimBy: this.workerId
    });
    if (!moved.ok) {
      const end = moved.code === CLAIM_REFUSALS.NOT_ADMITTED;
      return { verdict: { ok: false, code: end ? RUN_QUEUE_FULL : moved.code, end } };
    }
    const model = moved.entry.model ?? head.recipe?.modelId ?? null;
    await this._stall('claim.afterEntry', { runId, epoch: plan.epoch });
    const slot = await this.admission.moveSlot(
      pool,
      { runId, from, to: plan.epoch, model },
      { maxConcurrent: caps.poolMax, maxPerModel: caps.perModel }
    );
    // The entry names the planned epoch either way: without a slot, the sweep
    // fences that epoch at its second sighting and the run is queued again.
    if (!slot.ok) return { verdict: { ok: false, code: slot.code } };
    const admitted = { principalId, pool, epoch: plan.epoch, model };
    await this._stall('claim.afterSlot', { runId, epoch: plan.epoch });
    return { admitted, verdict: { ok: true } };
  }

  /**
   * The newest groups the job's host holds for the job's principal (a
   * scheduled task's owner snapshot, refreshed at each sign-in), for the
   * claim's `principalRefresh`. Null when the host has none, names another
   * principal, or cannot be asked: the claim then judges the job's own
   * reference.
   */
  async _principalRefreshOf(head) {
    const host = this.recipeFor(head);
    if (typeof host?.principalRefreshFor !== 'function') return null;
    try {
      const refresh = await host.principalRefreshFor(head);
      return refresh && refresh.id === head.principalRef?.id ? refresh : null;
    } catch (error) {
      logger.warn('The host of a run could not name its principal’s current groups', {
        component: COMPONENT,
        runId: head.runId,
        error: error.code || error.message
      });
      return null;
    }
  }

  /** Give back what a refused claim took, and tell the host when the job ended or waits. */
  async _afterRefusal(runId, result, admitted, jobBefore) {
    if (admitted) {
      await this.admission.releaseSlot(admitted.pool, runId, admitted.epoch);
      const job = await this._readQuietly(runId);
      if (!job || isFinalState(job.state)) {
        await this.admission.remove(admitted.principalId, runId);
      } else {
        const doc = await this.store.documents.get(
          RUN_CLAIMS_NAMESPACE,
          epochKey(runId, admitted.epoch)
        );
        if (!doc || doc.data?.state === 'released') {
          await this.admission.backToQueued(admitted.principalId, runId, admitted.epoch);
        }
      }
    }
    if (result.code === REFUSALS.WAITING_MEANWHILE && admitted) {
      // A takeover whose holder wrote its wait in between: the new epoch
      // copied the wait, the slot was given back above, and the entry waits.
      // The holder's host recorded the pause before it wrote it.
      await this.admission.toWaiting(admitted.principalId, runId, {
        epoch: admitted.epoch,
        forModel: waitsForModel((await this._readQuietly(runId))?.latest)
      });
    }
    if (result.ended || result.paused) {
      const job = await this._readQuietly(runId);
      const head = job?.head || jobBefore?.head || null;
      const principalId = String(job?.ownerId ?? head?.principalRef?.id ?? '');
      if (result.ended && principalId) await this.admission.remove(principalId, runId);
      if (result.paused && principalId) {
        await this.admission.toWaiting(principalId, runId, {
          forModel: waitsForModel(job?.latest)
        });
      }
      if (head) {
        const host = this.recipeFor(head);
        try {
          if (result.ended) {
            await host?.onEnded?.(head, {
              state: 'failed',
              code: endCodeOf(result.code),
              message: result.message
            });
          } else {
            await host?.onPaused?.(head, { code: result.code, message: result.message }, this);
          }
        } catch (error) {
          logger.warn('The host of a refused run could not record it', {
            component: COMPONENT,
            runId,
            error: error.message
          });
        }
      }
    }
    if (!result.retry && !result.lost && !result.ended && !result.paused) {
      logger.info('A run was not claimed', { component: COMPONENT, runId, code: result.code });
    }
  }

  async _readQuietly(runId) {
    try {
      return await this.store.read(runId);
    } catch {
      return null;
    }
  }

  // -------------------------------------------------------------------------
  // Run
  // -------------------------------------------------------------------------

  _abortHeld(held, reason) {
    if (!held.controller.signal.aborted) held.controller.abort(reason);
  }

  _run(claimed, admitted) {
    const { handle, head, principal } = claimed;
    const runId = handle.runId;
    const controller = new AbortController();
    // A claim that ended after the shutdown began: the run is aborted before it
    // starts, so its host records the interruption and nothing else happens.
    if (this._stopping) controller.abort(new RunAbort('SHUTDOWN', 'The server is shutting down'));
    const held = {
      runId,
      handle,
      head,
      // Who the run acts as (its groups lower the caps checked at its end).
      principal,
      admitted,
      controller,
      hold: null,
      // After the shutdown gave up waiting nothing is run or written for it:
      // its epoch stays `running` and is settled on the ground `exited`.
      abandoned: this._shutDown,
      returned: false,
      /** The heartbeat in flight, if any. */
      beating: null,
      ended: null
    };
    // The fence of this execution: every chokepoint of the run checks that
    // its epoch is still the highest one (`fencing.js`).
    held.hold = new Hold({
      runId,
      epoch: handle.epoch,
      store: this.store,
      kind: head.kind,
      ownerId: handle.ownerId ?? null,
      pause: this._pause,
      onLost: () =>
        this._abortHeld(held, new RunAbort(LEASE_LOST, 'Another server process continued this run'))
    });
    this._held.set(runId, held);
    recordRunJobEvent('claimed', head.kind);
    // A pickup or a takeover continues the run where its journal says it
    // stands (`resume.js`).
    const claimReason = handle.record?.reason;
    const resume =
      claimReason === 'pickup' || claimReason === 'takeover'
        ? {
            attempt: handle.record.attempt,
            reason: claimReason === 'takeover' ? 'takeover' : PICKUP_REASON
          }
        : null;
    if (claimReason === 'pickup') recordRunJobEvent('picked_up', head.kind);
    const heartbeatMs = this._heartbeatMs();
    // One heartbeat at a time, and the end waits for the one in flight: its
    // write (`running`) must not land after the end's write.
    const beat = setInterval(() => {
      if (held.beating) return;
      held.beating = this._heartbeat(held)
        .catch(() => {})
        .finally(() => {
          held.beating = null;
        });
    }, heartbeatMs);
    beat.unref?.();
    held.ended = (async () => {
      let outcome;
      try {
        const host = this.recipeFor(head);
        if (!host?.execute) throw new Error(`No host runs the recipe ${head.recipe?.source}`);
        if (held.abandoned) {
          logger.warn('A run claimed after the shutdown grace ended is left to the next start', {
            component: COMPONENT,
            runId
          });
        } else {
          outcome = await runWithHold(held.hold, () =>
            host.execute({
              head,
              handle,
              principal,
              signal: controller.signal,
              executor: this,
              ...(resume ? { resume } : {})
            })
          );
        }
      } catch (error) {
        logger.error('A run crashed', { component: COMPONENT, runId, error: error.message });
        outcome = { state: 'failed', code: 'RUN_CRASHED' };
      } finally {
        clearInterval(beat);
        held.returned = true;
      }
      if (held.beating) await held.beating;
      try {
        // The end is the last act for this run; a shutdown whose grace ended
        // before the run returned leaves it to the ground `exited`.
        if (!held.abandoned) await this._end(held, outcome || { state: 'done', code: 'DONE' });
      } catch (error) {
        // `_end` reports its own failures; this is the last guard, so the run
        // never stays held (the sweep recovers what was not given back).
        logger.error('The end of a run could not be completed', {
          component: COMPONENT,
          runId,
          error: error.code || error.message
        });
      } finally {
        held.hold.ended = true;
        this._held.delete(runId);
        if (!this._stopping) void this._pumpSoon();
      }
      return outcome;
    })();
  }

  async _heartbeat(held) {
    if (held.returned) return;
    try {
      await this.store.heartbeat(held.handle);
    } catch (error) {
      if (error instanceof JobGoneError) {
        this._abortHeld(held, new RunAbort('JOB_GONE', 'The run was removed'));
        return;
      }
      logger.warn('A heartbeat could not be written', {
        component: COMPONENT,
        runId: held.runId,
        error: error.code || error.message
      });
    }
    if (await this.store.isStopRequested(held.runId).catch(() => false)) {
      this._abortHeld(held, new RunAbort('STOP_REQUESTED', 'A stop was requested'));
    }
    // Taken over while this process did not run (it stalled): the run stops now.
    if (!held.returned) await held.hold.check('heartbeat').catch(() => {});
  }

  /**
   * Whether this process still holds a run it is about to end (`transition`).
   * A holder that was taken over writes nothing at all, not even into its own
   * epoch: the epoch stays `running` and the higher one supersedes it. A
   * final state there would be read by the claim of the new holder while it
   * is still under way (`JobStore.claim` copies an end of the epoch it
   * claimed over), and would end the run it took over. The entry and the
   * slot belong to the new holder. A check that could not be read
   * (`HolderUnknownError`) is thrown: the end is not written on an unknown
   * hold, and the run is taken over once its heartbeat stood still.
   */
  async _stillHolds(held, outcome) {
    try {
      await held.hold.check('transition');
      return true;
    } catch (error) {
      if (!isLeaseLost(error)) throw error;
    }
    logger.warn('A run taken over by another server process ended here without effect', {
      component: COMPONENT,
      runId: held.runId,
      epoch: held.handle.epoch,
      outcome: outcome?.state || (outcome?.release ? 'released' : outcome?.wait ? 'waiting' : null)
    });
    return false;
  }

  /**
   * Write how a held run ended, then give back its place. A write that
   * fails (other than for a job that is gone) keeps the place: the entry
   * stays `running` with its slot, and every sweep of this process writes the
   * end again until it lands (after this process ended, the ground `exited`
   * settles the run). Giving the place back without the end written would
   * leave a job that reads `running` and that no sweep looks at again.
   *
   * A write the record refuses (`JobRecordError`: an outcome it cannot hold)
   * would be refused again by every sweep: the run ends as failed
   * (`END_REFUSED`) instead, and its host is told. When even that is refused,
   * the place is given back, and the ground `exited` settles the job once
   * this process ended.
   */
  async _end(held, outcome) {
    const { handle, admitted, runId } = held;
    const principalId = admitted?.principalId ?? String(handle.ownerId ?? '');
    if (!(await this._stillHolds(held, outcome))) return;
    if (outcome.release) {
      // The host stopped the run for the shutdown, or for the end of the drain
      // time of a pause, and kept nothing of it as an end: it is put back, and
      // the next process (or the resume) picks it up.
      const putBack = this._stopping || held.parked === true;
      if (
        putBack &&
        held.head.resumable === true &&
        (await this._release(held, {
          event: held.parked && !this._stopping ? 'parked' : 'released'
        }))
      ) {
        return;
      }
      outcome = { state: 'failed', code: INTERRUPTED };
    }
    const state = ['done', 'failed', 'cancelled'].includes(outcome.state)
      ? outcome.state
      : 'failed';
    try {
      if (outcome.wait) {
        await this.store.transition(handle, 'wait', {
          waitingOn: outcome.wait,
          ...(outcome.needs ? { needs: outcome.needs } : {})
        });
      } else {
        await this.store.transition(handle, 'finish', {
          state,
          endState: { code: endCodeOf(outcome.code, state === 'done' ? 'DONE' : 'RUN_FAILED') },
          // What the run needs to go on (a call whose outcome is unknown): ids only.
          ...(Array.isArray(outcome.needs) && outcome.needs.length > 0
            ? { needs: outcome.needs }
            : {})
        });
      }
    } catch (error) {
      if (error instanceof JobGoneError) {
        this._unended.delete(runId);
        await this._giveBack(held, principalId);
        return;
      }
      if (error instanceof JobRecordError) {
        logger.error('The job record refused the end of a run', {
          component: COMPONENT,
          runId,
          error: error.code,
          ...(outcome.refused ? {} : { fallback: END_REFUSED })
        });
        if (!outcome.refused) {
          await this._end(held, { state: 'failed', code: END_REFUSED, refused: true });
          return;
        }
        this._unended.delete(runId);
        await this._giveBack(held, principalId);
        return;
      }
      if (!this._unended.has(runId)) {
        logger.error('The end of a run could not be written; the sweep writes it again', {
          component: COMPONENT,
          runId,
          error: error.code || error.message
        });
      }
      this._unended.set(runId, { held, outcome });
      return;
    }
    this._unended.delete(runId);
    if (!outcome.wait) {
      recordRunJobEvent(state, held.head.kind);
      await this._giveBack(held, principalId);
      if (outcome.refused) {
        // The host recorded another end (a wait, a success): it learns this one.
        try {
          await this.recipeFor(held.head)?.onEnded?.(held.head, {
            state: 'failed',
            code: END_REFUSED,
            message: 'The end of the run could not be recorded; it was ended as failed.'
          });
        } catch (error) {
          logger.warn('The host of a run could not record its end', {
            component: COMPONENT,
            runId,
            error: error.code || error.message
          });
        }
      }
      return;
    }
    // The wait is written: the slot goes, the entry waits. A failure from here
    // on leaves the entry `running`; the sweep sees the epoch `waiting` and
    // moves it.
    try {
      if (admitted) await this.admission.releaseSlot(admitted.pool, runId, admitted.epoch);
      recordRunJobEvent('waiting', held.head.kind);
      const caps = this.caps(
        poolOfHead(held.head),
        held.principal || held.head.principalRef || null,
        admitted?.model
      );
      const waiting = await this.admission.toWaiting(principalId, runId, {
        maxWaiting: caps.maxWaiting,
        epoch: handle.epoch,
        forModel: outcome.wait.kind === WAIT_FOR_MODEL
      });
      if (waiting.moved) {
        // Taken over after the check: the new holder copies this wait into
        // its epoch and moves the entry (`JobStore.claim`, `WAITING_MEANWHILE`).
        return;
      }
      if (!waiting.ok) {
        // Too many runs wait for this user: this one ends instead.
        const settled = await this.store.settle(runId, {
          workerId: this.workerId,
          state: 'failed',
          endState: { code: TOO_MANY_WAITING }
        });
        await this._giveBack(held, principalId, { slot: false });
        if (settled.ok) {
          await this.recipeFor(held.head)?.onEnded?.(held.head, {
            state: 'failed',
            code: TOO_MANY_WAITING,
            message: 'Too many of your runs were waiting for approval; this one was ended.'
          });
        }
      }
    } catch (error) {
      logger.error('A waiting run could not give back its slot; the sweep moves it', {
        component: COMPONENT,
        runId,
        error: error.code || error.message
      });
    }
  }

  /**
   * Whether a refused fence means the claimer never created its epoch, as
   * opposed to having created it first (`SUPERSEDED`, or an epoch at or
   * above the one the entry names). A fence is refused as well over an epoch
   * that still runs (`HELD`): a pickup claims over the epoch of a holder
   * that ended. The claimer is then known not to come back only when its
   * process ended too (or it was this one, and holds no claim in flight).
   *
   * @private
   */
  async _claimNeverCreated(fence, job, entry) {
    if (fence.code === REFUSALS.SUPERSEDED) return false;
    if (!(job.latestEpoch < entry.claimEpoch)) return false;
    const claimer = entry.claimBy;
    if (typeof claimer !== 'string' || !claimer) return false;
    if (claimer === this.workerId) return !this._claiming.has(entry.runId);
    return (await this.groundOf(claimer)) === 'exited';
  }

  /**
   * Put a held run back at a shutdown: `released` into its own epoch (the
   * attempt is kept), its slot freed and its entry queued again. False when
   * the release could not be written; the run then ends instead.
   */
  async _release({ handle, admitted, runId, head }, { event = 'released' } = {}) {
    try {
      await this.store.transition(handle, 'release');
    } catch (error) {
      if (!(error instanceof JobGoneError)) {
        logger.error('A run could not be put back at the shutdown', {
          component: COMPONENT,
          runId,
          error: error.code || error.message
        });
      }
      return false;
    }
    recordRunJobEvent(event, head.kind);
    if (!admitted) return true;
    try {
      await this.admission.releaseSlot(admitted.pool, runId, admitted.epoch);
      await this.admission.backToQueued(admitted.principalId, runId, admitted.epoch);
      // The other processes continue it at once, not at their next sweep.
      this.bus.publish?.(BUS_QUEUED, { runId });
    } catch (error) {
      // The sweep of the next process recovers a released epoch whose entry
      // still runs.
      logger.warn('The place of a run put back at the shutdown is left to the sweep', {
        component: COMPONENT,
        runId,
        error: error.code || error.message
      });
    }
    return true;
  }

  /**
   * Free a held run's slot and remove its entry. A storage failure is logged
   * and not thrown: the sweep frees what a lost settle left (its job is final).
   */
  async _giveBack({ admitted, runId, handle }, principalId, { slot = true } = {}) {
    const epoch = handle?.epoch;
    try {
      if (slot && admitted) await this.admission.releaseSlot(admitted.pool, runId, admitted.epoch);
      // An entry a takeover moved to its own epoch after this holder's check
      // is the new holder's: it is not removed here.
      if (principalId) {
        await this.admission.remove(principalId, runId, {
          onlyIf: item =>
            !(
              item.state === 'running' &&
              Number.isInteger(item.claimEpoch) &&
              Number.isInteger(epoch) &&
              item.claimEpoch !== epoch
            )
        });
      }
    } catch (error) {
      logger.error('The place of an ended run could not be given back; the sweep frees it', {
        component: COMPONENT,
        runId,
        error: error.code || error.message
      });
    }
  }

  /** Claim what is queued, oldest first (after a run ended, and at the sweep). */
  /** A pump when the grace of a skipped entry ends (one timer, the earliest). */
  _pumpAt(at) {
    if (this._stopping) return;
    if (this._graceTimer && this._graceDueAt !== null && this._graceDueAt <= at) return;
    if (this._graceTimer) this._timers.clearTimeout(this._graceTimer);
    this._graceDueAt = at;
    this._graceTimer = this._timers.setTimeout(
      () => {
        this._graceTimer = null;
        this._graceDueAt = null;
        if (!this._stopping) void this._pumpSoon();
      },
      Math.max(0, at - this.now()) + 1
    );
    this._graceTimer.unref?.();
  }

  _pumpSoon() {
    if (this._pumping) {
      // A run that ended during a pass may have freed a slot that pass looked
      // at already: one more pass follows.
      this._pumpAgain = true;
      return this._pumping;
    }
    this._pumping = new Promise(resolve => {
      setImmediate(async () => {
        do {
          this._pumpAgain = false;
          await this._pump().catch(error =>
            logger.warn('Queued runs could not be claimed', {
              component: COMPONENT,
              error: error.message
            })
          );
        } while (this._pumpAgain && !this._stopping);
        this._pumping = null;
        resolve();
      });
    });
    return this._pumping;
  }

  /**
   * Resolves once this process claims and runs nothing any more: every claim
   * in flight decided, every run it holds ended and gave back its place, and
   * the queue was looked at again. For tests and diagnostics; a run that
   * never returns keeps it pending.
   *
   * @returns {Promise<void>}
   */
  async idle() {
    for (;;) {
      const pending = [
        ...this._claiming.values(),
        ...[...this._held.values()].map(held => held.ended),
        ...(this._pumping ? [this._pumping] : []),
        ...(this._sweeping ? [this._sweeping] : [])
      ];
      if (pending.length === 0) return;
      await Promise.allSettled(pending);
    }
  }

  /**
   * The submitter in this process could not claim a run a person waits for
   * (its pool was full): the queue takes it at the next free place here,
   * without the submitter's grace. Other processes take it once the grace
   * ended (a pump is due then).
   *
   * @param {string} runId
   */
  releaseToQueue(runId) {
    if (typeof runId === 'string' && runId) this._released.add(runId);
  }

  async _pump(snapshot) {
    if (this._stopping) return;
    const { quotas } = snapshot || (await this.admission.snapshot());
    // While unattended runs are paused their queue is left as it is; a pause
    // that cannot be read leaves it too (the claim would refuse them anyway).
    let unattendedHeld = false;
    try {
      unattendedHeld = (await this.unattendedPause()).paused;
    } catch {
      unattendedHeld = true;
    }
    const queued = [];
    const now = this.now();
    const seen = new Set();
    let graceEndsAt = null;
    for (const quota of quotas) {
      for (const entry of quota.entries) {
        if (entry.state !== 'queued') continue;
        seen.add(entry.runId);
        if (unattendedHeld && entry.pool === 'unattended') continue;
        // A run a person waits for is the submitter's for a moment (it pokes
        // it at once); the queue takes it after that, or at once when the
        // submitter here gave it up.
        // A run that was claimed before and put back (`requeued`) is nobody's
        // to wait for.
        const graced =
          entry.pool === 'interactive' &&
          !entry.claimEpoch &&
          entry.requeued !== true &&
          !this._released.has(entry.runId) &&
          withinGrace(entry, now, this.submitterGraceMs);
        if (graced) {
          const endsAt = graceEndOf(entry, this.submitterGraceMs);
          graceEndsAt = graceEndsAt === null ? endsAt : Math.min(graceEndsAt, endsAt);
          continue;
        }
        queued.push(entry);
      }
    }
    // Only runs that still wait keep their mark.
    for (const runId of this._released) if (!seen.has(runId)) this._released.delete(runId);
    if (graceEndsAt !== null) this._pumpAt(graceEndsAt);
    queued.sort(byQueuedAt);
    // A pool (or its share for a model) that answered POOL_FULL in this pass
    // stays full for the rest of it: its other runs are not claimed in vain.
    // Keyed by pool and model, since the same code covers the per-model cap.
    const full = new Set();
    for (const entry of queued) {
      if (this._stopping) return;
      const pair = typeof entry.model === 'string' ? `${entry.pool}|${entry.model}` : null;
      if (pair && full.has(pair)) continue;
      const result = await this.poke(entry.runId);
      if (pair && result?.code === CLAIM_REFUSALS.POOL_FULL) full.add(pair);
    }
  }

  // -------------------------------------------------------------------------
  // Wake, cancel
  // -------------------------------------------------------------------------

  /**
   * Continue a waiting run: its entry goes back to `queued` and it is claimed
   * with the reason `wake` (full re-authorisation).
   *
   * @param {string} runId
   * @param {Object} [options]
   * @param {Object} [options.principalRefresh]
   * @returns {Promise<{ok: boolean, code?: string}>}
   */
  async wake(runId, { principalRefresh } = {}) {
    const job = await this._readQuietly(runId);
    if (!job || job.state !== 'waiting') return { ok: false, code: 'RUN_NOT_WAITING' };
    const principalId = String(job.ownerId ?? job.head?.principalRef?.id ?? '');
    await this.admission.wake(principalId, runId);
    const result = await this.poke(runId, { principalRefresh });
    return result || { ok: true };
  }

  /**
   * Stop a run: a held run is aborted, a queued or waiting one is settled as
   * cancelled, and a run another process holds gets the stop marker (and the
   * hint on the bus).
   *
   * @param {string} runId
   * @param {Object} [options]
   * @param {'owner'|'admin'|'system'} [options.by='owner']
   * @param {string} [options.code='CANCELLED']
   * @returns {Promise<{state: string|null, settled?: boolean, stopRequested?: boolean}>}
   */
  async cancel(runId, { by = 'owner', code = 'CANCELLED' } = {}) {
    const held = this._held.get(runId);
    if (held) {
      await this.store.requestStop(runId, { by }).catch(() => false);
      this._abortHeld(held, new RunAbort('STOP_REQUESTED', 'A stop was requested'));
      return { state: 'running', stopRequested: true };
    }
    const job = await this._readQuietly(runId);
    if (!job || isFinalState(job.state)) return { state: job?.state ?? null };
    if (job.state === 'queued' || job.state === 'waiting') {
      const settled = await this.store.settle(runId, {
        workerId: this.workerId,
        state: 'cancelled',
        endState: { code: endCodeOf(code, 'CANCELLED') }
      });
      if (settled.ok) {
        const principalId = String(job.ownerId ?? job.head?.principalRef?.id ?? '');
        if (principalId) await this.admission.remove(principalId, runId);
        return { state: 'cancelled', settled: true };
      }
    }
    await this.store.requestStop(runId, { by });
    this.bus.publish?.(BUS_STOP, { runId });
    return { state: 'running', stopRequested: true };
  }

  // -------------------------------------------------------------------------
  // Ground `exited`
  // -------------------------------------------------------------------------

  /**
   * Whether the process of a worker id ended (the ground `exited`): the
   * primary saw its exit, or it belongs to an earlier start whose process is
   * gone. A chat run claim without a job is ended on this ground
   * (`chatRunClaim.js`).
   *
   * @param {string} workerId
   * @returns {Promise<'exited'|null>}
   */
  async groundOf(workerId) {
    if (workerId === this.workerId) return null;
    try {
      return await this._groundOf(workerId);
    } catch {
      return null;
    }
  }

  async _defaultGround(workerId) {
    const parts = parseWorkerId(workerId);
    if (!parts) return null;
    if (parts.bootId === this.bootId) {
      if (this._endedWorkers.has(workerId)) return 'exited';
      const reply = await this.bus.request?.(BUS_ENDED_WORKERS, {}, { primaryOnly: true });
      if (Array.isArray(reply?.ended) && reply.ended.includes(workerId)) {
        this._endedWorkers.add(workerId);
        return 'exited';
      }
      return null;
    }
    const reply = await this.bus.request?.(BUS_ENDED_WORKERS, {}, { primaryOnly: true });
    const currentPids = new Set([process.pid, process.ppid, ...(reply?.live || [])]);
    const state = earlierWorkerState(workerId, {
      currentBootId: this.bootId,
      records: listBootRecords(bootDirectory()),
      self: selfIdentity({ pid: Number(process.env.BOOT_PID) || process.pid }),
      currentPids
    });
    return state === 'ended' ? 'exited' : null;
  }

  /**
   * Settle a run whose holder ended (or stood silent past the takeover time)
   * and that is not picked up: failed, with `code` (`INTERRUPTED`, or why it
   * could not be resumed, `resume.js`), by a `settle` epoch (on the ground
   * `exited`, or `silent`, when its epoch still runs); then tell the host and
   * give back its place. A silent holder that continues is fenced.
   */
  async _settleInterrupted(runId, { principalId, entry, head, code = INTERRUPTED, ground }) {
    const settled = await this.store.settle(runId, {
      workerId: this.workerId,
      state: 'failed',
      endState: { code },
      ...(entry ? { ground: ground || 'exited' } : {})
    });
    const job = await this._readQuietly(runId);
    if (!settled.ok && job && !isFinalState(job.state)) return false;
    if (Number.isInteger(entry?.claimEpoch)) {
      await this.admission.releaseSlot(entry.pool, runId, entry.claimEpoch);
    }
    if (principalId) await this.admission.remove(principalId, runId);
    if (settled.ok) recordRunJobEvent('interrupted', head?.kind);
    if (settled.ok && head) {
      logger.warn('A run held by a process that ended was settled', {
        component: COMPONENT,
        runId,
        code
      });
      try {
        await this.recipeFor(head)?.onEnded?.(head, {
          state: 'failed',
          code,
          message: describeEndState(code)
        });
      } catch (error) {
        logger.warn('The host of an interrupted run could not record it', {
          component: COMPONENT,
          runId,
          error: error.message
        });
      }
    }
    return settled.ok;
  }

  // -------------------------------------------------------------------------
  // Sweep
  // -------------------------------------------------------------------------

  /**
   * One sweep: transitions on the records only, then the queued runs.
   *
   * @returns {Promise<Object>} What it did, for tests and logs
   */
  async sweep() {
    const report = {
      removed: [],
      reservations: [],
      recovered: [],
      slotsFreed: [],
      interrupted: [],
      pickedUp: [],
      silent: [],
      takenOver: [],
      parked: []
    };
    if (this._stopping) return report;
    try {
      // Ends this process could not write: written again first, before their
      // entries are looked at.
      for (const [runId, { held, outcome }] of [...this._unended]) {
        await this._guarded('end', runId, report, () => this._end(held, outcome));
      }
      await this._parkAfterDrain(report);
      const snapshot = await this.admission.snapshot();
      const byRun = new Map();
      for (const quota of snapshot.quotas) {
        for (const entry of quota.entries) {
          byRun.set(entry.runId, { principalId: quota.principalId, entry });
        }
      }
      for (const { principalId, entry } of byRun.values()) {
        if (this._held.has(entry.runId) || this._claiming.has(entry.runId)) continue;
        // One entry that cannot be handled (an unreadable record) must not
        // keep the sweep from the others, or the queue from being looked at.
        await this._guarded('entry', entry.runId, report, () =>
          this._sweepEntry(principalId, entry, report)
        );
      }
      for (const pool of snapshot.pools) {
        for (const slot of pool.slots) {
          await this._guarded('slot', slot.runId, report, () =>
            this._sweepSlot(pool.pool, slot, byRun, report)
          );
        }
      }
      // Observations of runs this sweep no longer saw running are dropped.
      for (const runId of this._observed.keys()) {
        const entry = byRun.get(runId)?.entry;
        if (!entry || entry.state !== 'running') this._observed.delete(runId);
      }
      setRunsStuck(report.silent.length);
    } finally {
      await this._pump();
    }
    return report;
  }

  /**
   * The earliest time the age of a job that waits to be picked up is counted
   * from (`unattendedPause.pauseAgeFloor`): for an unattended run the time
   * spent paused does not count. Null for any other run, or when the pause
   * cannot be read.
   *
   * @param {Object} head
   * @returns {Promise<number|null>}
   */
  async _ageFloorOf(head) {
    if (!head || poolOfHead(head) !== 'unattended') return null;
    try {
      return pauseAgeFloor(await this.unattendedPause(), this.now());
    } catch {
      return null;
    }
  }

  /**
   * Put back the unattended runs this process still holds once the drain
   * time of a pause ended (`unattendedPause.js`): each is aborted as
   * {@link PARKED}, its host stops it without an end of its own, and
   * {@link RunExecutor#_end} puts a run that can be continued back in the
   * queue (it continues after the resume). Any other ends as interrupted.
   *
   * @param {Object} report - The sweep's report (`parked`)
   */
  async _parkAfterDrain(report) {
    const unattended = [...this._held.values()].filter(
      held => poolOfHead(held.head) === 'unattended' && held.parked !== true && !held.returned
    );
    if (unattended.length === 0) return;
    let pause;
    try {
      pause = await this.unattendedPause();
    } catch (error) {
      logger.warn('The pause of unattended runs could not be read; nothing is put back now', {
        component: COMPONENT,
        error: error.message
      });
      return;
    }
    if (!drainOver(pause)) return;
    for (const held of unattended) {
      held.parked = true;
      this._abortHeld(
        held,
        new RunAbort(PARKED, 'Unattended runs are paused; the run was put back in the queue')
      );
      report.parked.push(held.runId);
    }
    logger.info('Unattended runs still running when the drain time ended were put back', {
      component: COMPONENT,
      count: unattended.length
    });
  }

  /** Run one step of a sweep; a failure is logged and counted, not thrown. */
  async _guarded(what, runId, report, fn) {
    try {
      await fn();
    } catch (error) {
      report.failed = [...(report.failed || []), runId];
      logger.warn(`The sweep could not handle a run's ${what}; the next sweep tries again`, {
        component: COMPONENT,
        runId,
        error: error.code || error.message
      });
    }
  }

  async _sweepSlot(pool, slot, byRun, report) {
    const owner = byRun.get(slot.runId)?.entry;
    const holds = owner && owner.state === 'running' && owner.claimEpoch === slot.epoch;
    if (holds || this._held.get(slot.runId)?.admitted?.epoch === slot.epoch) return;
    const seen = await this.admission.sightSlot(pool, slot.runId, slot.epoch);
    if (seen === null || seen < 2) return;
    // Read the entry again: a claim may have named this epoch since.
    const quota = owner ? await this.admission.quotaOf(byRun.get(slot.runId).principalId) : null;
    const now = quota?.entries.find(item => item.runId === slot.runId);
    if (now?.state === 'running' && now.claimEpoch === slot.epoch) {
      await this.admission.sightSlot(pool, slot.runId, slot.epoch, { clear: true });
      return;
    }
    if (await this.admission.releaseSlot(pool, slot.runId, slot.epoch)) {
      recordRunJobEvent('slot_freed', owner?.kind);
      report.slotsFreed.push(`${slot.runId}#${slot.epoch}`);
    }
  }

  async _sweepEntry(principalId, entry, report) {
    const runId = entry.runId;
    // `read` answers null for a job that is not there and throws only when the
    // storage failed: a failed read says nothing about the job, so the entry
    // stays until a sweep that can read it.
    const job = await this.store.read(runId);
    const missing = !job || (job.headMissing && job.latestEpoch === 0);
    if (missing) {
      if (entry.state === 'reserved') {
        const seen = await this.admission.sightEntry(principalId, runId, { state: 'reserved' });
        if (seen !== null && seen >= 2) {
          await this.admission.remove(principalId, runId, {
            onlyIf: item => item.state === 'reserved'
          });
          report.reservations.push(runId);
        }
        return;
      }
      // Past `reserved` the job existed before the run was acknowledged, and a
      // run id is not used twice: it is gone for good.
      if (await this.admission.remove(principalId, runId)) report.removed.push(runId);
      return;
    }
    if (isFinalState(job.state)) {
      // A lost settle: the holder ended the job and died before it gave back
      // its place.
      if (Number.isInteger(entry.claimEpoch)) {
        await this.admission.releaseSlot(entry.pool, runId, entry.claimEpoch);
      }
      if (await this.admission.remove(principalId, runId)) report.removed.push(runId);
      return;
    }
    if (entry.state === 'reserved') {
      const seen = await this.admission.sightEntry(principalId, runId, { state: 'reserved' });
      if (seen !== null && seen >= 2) {
        const removed = await this.admission.remove(principalId, runId, {
          onlyIf: item => item.state === 'reserved'
        });
        // The job document left behind by an admission that never got to (3).
        if (removed && job.latestEpoch === 0) await this.store.delete(runId);
        if (removed) report.reservations.push(runId);
      }
      return;
    }
    if (entry.state !== 'running') return;
    const epoch = entry.claimEpoch;
    const doc = Number.isInteger(epoch)
      ? await this.store.documents.get(RUN_CLAIMS_NAMESPACE, epochKey(runId, epoch))
      : null;
    const record = doc?.data || null;
    if (!record || record.state === 'released') {
      // A claim that named its epoch and did not (yet) create it.
      const seen = await this.admission.sightEntry(principalId, runId, {
        state: 'running',
        epoch
      });
      if (seen === null || seen < 2) return;
      if (!record) {
        const fence = await this.store.recover(runId, epoch, { workerId: this.workerId });
        if (!fence.ok && !(await this._claimNeverCreated(fence, job, entry))) {
          // The claimer created its epoch first: it holds the job and its slot.
          await this.admission.sightEntry(principalId, runId, {
            state: 'running',
            epoch,
            clear: true
          });
          return;
        }
        // Without a fence: a pickup claimed over an epoch that still runs
        // under a holder that ended (no fence lands over a running epoch),
        // and its claimer ended too before it created its own. No epoch was
        // created, so no attempt was spent: the place goes back to the
        // queue, and the next claim is a pickup on the ground `exited`.
        if (!fence.ok) this.poke(runId)?.catch(() => {});
      }
      await this.admission.releaseSlot(entry.pool, runId, epoch);
      await this.admission.backToQueued(principalId, runId, epoch);
      recordRunJobEvent('recovered', entry.kind);
      report.recovered.push(`${runId}#${epoch}`);
      return;
    }
    if (record.state === 'waiting' && job.latestEpoch === epoch) {
      // The holder wrote its wait and stopped before it gave back its slot.
      await this.admission.releaseSlot(entry.pool, runId, epoch);
      await this.admission.toWaiting(principalId, runId, {
        forModel: waitsForModel(record)
      });
      return;
    }
    // An epoch of this process is held here, or its end is written again at
    // the start of every sweep (`_unended`).
    if (job.state !== 'running' || job.latest?.workerId === this.workerId) return;
    const holder = job.latest.workerId;
    const ground = await this._groundOf(holder);
    if (ground === 'exited') {
      const verdict = pickupVerdict({
        head: job.head,
        latest: job.latest,
        now: this.now(),
        settings: this._settings(),
        ageFloor: await this._ageFloorOf(job.head)
      });
      if (verdict.pickup) {
        // Its place goes back to the queue, and it is claimed as a pickup.
        await this.admission.releaseSlot(entry.pool, runId, epoch);
        await this.admission.backToQueued(principalId, runId, epoch);
        report.pickedUp.push(runId);
        this.poke(runId)?.catch(() => {});
        return;
      }
      if (
        await this._settleInterrupted(runId, {
          principalId,
          entry: { ...entry, claimEpoch: epoch },
          head: job.head,
          code: verdict.code
        })
      ) {
        report.interrupted.push(runId);
      }
      return;
    }
    // Alive, or not known to have ended: its heartbeat sequence is observed
    // on this process's clock. Unchanged for the takeover time, the job is
    // taken over (the ground `silent`); the holder, if it continues, is
    // fenced at its next chokepoint.
    const observation = observeHeartbeat(
      this._observed.get(runId) || null,
      { epoch: job.latestEpoch, heartbeatSeq: job.latest.heartbeatSeq },
      this.now()
    );
    this._observed.set(runId, observation);
    if (!this._silent(job)) return;
    report.silent.push(runId);
    logger.warn('A run has not shown a sign of life for longer than the takeover time', {
      component: COMPONENT,
      runId,
      workerId: holder
    });
    report.takenOver.push(runId);
    this.poke(runId, { takeover: true })?.catch(() => {});
  }

  // -------------------------------------------------------------------------
  // Shutdown
  // -------------------------------------------------------------------------

  /**
   * Stop claiming, abort what this process holds, wait for each run to
   * return (within the grace), and let each write its end as its last act.
   * A run that has not returned in time is not settled by this process.
   *
   * @param {Object} [options]
   * @param {number} [options.graceMs]
   * @returns {Promise<{ended: string[], abandoned: string[]}>}
   */
  async shutdown({ graceMs = this.shutdownGraceMs } = {}) {
    this._stopping = true;
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    if (this._graceTimer) this._timers.clearTimeout(this._graceTimer);
    this._graceTimer = null;
    for (const off of this._unsubscribe.splice(0)) off?.();
    let timer;
    const grace = new Promise(resolve => {
      timer = setTimeout(resolve, graceMs);
      timer.unref?.();
    });
    // A claim in flight decides first: one that wins its create is held (and
    // aborted at once by `_run`), so it is in the list this shutdown waits for.
    await Promise.race([Promise.allSettled([...this._claiming.values()]), grace]);
    const held = [...this._held.values()];
    for (const item of held) {
      this._abortHeld(item, new RunAbort('SHUTDOWN', 'The server is shutting down'));
    }
    await Promise.race([Promise.allSettled(held.map(item => item.ended)), grace]);
    clearTimeout(timer);
    this._shutDown = true;
    const ended = [];
    const abandoned = [];
    for (const item of held) {
      if (item.returned) ended.push(item.runId);
      else {
        item.abandoned = true;
        abandoned.push(item.runId);
      }
    }
    if (abandoned.length > 0) {
      logger.warn(
        'Runs did not stop within the shutdown grace; they are settled after this process ended',
        {
          component: COMPONENT,
          count: abandoned.length
        }
      );
    }
    // The ends of the runs that returned are written by their own loop.
    await Promise.allSettled(held.filter(item => item.returned).map(item => item.ended));
    return { ended, abandoned };
  }

  /** What this process holds (tests, diagnostics). */
  describe() {
    return {
      workerId: this.workerId,
      held: [...this._held.keys()],
      claiming: [...this._claiming.keys()]
    };
  }
}

/**
 * When the current wait of a queued entry began (ms), or null: `waitSince`
 * (set when it was woken or put back), else `queuedAt` (its submit).
 */
export function waitStartOf(entry) {
  for (const value of [entry?.waitSince, entry?.queuedAt]) {
    const at = Date.parse(value || '');
    if (Number.isFinite(at)) return at;
  }
  return null;
}

/** Whether a queued entry is still within the submitter's grace. */
function withinGrace(entry, now, graceMs) {
  const queuedAt = Date.parse(entry.queuedAt || '');
  return Number.isFinite(queuedAt) && now - queuedAt < graceMs;
}

/** When the submitter's grace of a queued entry ends. */
function graceEndOf(entry, graceMs) {
  return Date.parse(entry.queuedAt || '') + graceMs;
}

/** Oldest queued first (ISO times compare as strings). */
function byQueuedAt(a, b) {
  return String(a.queuedAt).localeCompare(String(b.queuedAt));
}

function queueFull() {
  return new ServiceError(
    RUN_QUEUE_FULL,
    'You have as many runs waiting and running as allowed; try again when one has finished'
  );
}

let defaultExecutor = null;

/**
 * Start the run executor of this process (worker start). Without a storage
 * provider that can create a document exclusively, there is none.
 *
 * @returns {RunExecutor|null}
 */
export function initRunExecutor(options = {}) {
  if (defaultExecutor) return defaultExecutor;
  if (!providerSupportsAdmission()) {
    logger.error(
      'The storage provider cannot create documents exclusively; runs are not executed',
      {
        component: COMPONENT
      }
    );
    return null;
  }
  defaultExecutor = new RunExecutor(options).start();
  logger.info('Run executor started', { component: COMPONENT, workerId: defaultExecutor.workerId });
  return defaultExecutor;
}

/** The run executor of this process, or null before it started. */
export function getRunExecutor() {
  return defaultExecutor;
}

/** Shut the executor of this process down (shutdown). */
export async function shutdownRunExecutor(options) {
  const executor = defaultExecutor;
  if (!executor) return { ended: [], abandoned: [] };
  return executor.shutdown(options);
}

/** Tests: use this executor as the process-wide one (null clears it). */
export function setRunExecutorForTests(executor) {
  defaultExecutor = executor;
}

export default RunExecutor;
