// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Fencing: a holder that was taken over stops at its next chokepoint (#3777).
 *
 * From the takeover on, a job can be taken from a holder that is alive: its
 * heartbeat stood still for `takeoverMs` (the ground `silent`, `lease.js`),
 * and another process claimed the next epoch. Nothing tells the old holder.
 * When it continues, every chokepoint it reaches asks the store whether its
 * epoch is still the highest one ({@link assertHolder}); when it is not, the
 * holder aborts with the cause `lease_lost` and writes nothing more into the
 * job's records (its own epoch stays `running`; the higher one supersedes
 * it). Its journal records after the takeover are late
 * ({@link dropLateRecords}), and its end leaves the run's summary alone.
 *
 * The chokepoints (`assertHolder` "at"):
 *
 * | Point | Where |
 * |---|---|
 * | `model` | before every model call of the loop (`AgentLoop`) |
 * | `step` | before every step of an engine execution (none yet) |
 * | `tool` | after the call of a tool that is not a trusted read was flushed to the ledger, before it runs |
 * | `settleUserTurn` | the chat lock section that stores the question (`chatMaterializer.js`) |
 * | `materializeAssistantTurn` | the chat lock section that stores the answer, before the answer claim |
 * | `transition` | a job transition of the holder that gives back or moves its place (`RunExecutor`) |
 * | `runEnd` | before the run's end is written to the ledger (`ChatHost`): a stale holder leaves the run's summary alone |
 * | `heartbeat` | every heartbeat (a holder that continues learns it at once) |
 *
 * The check fails closed: when the listing cannot be read (a storage error),
 * it is read again a few times; when it still cannot be read, the check throws
 * {@link HolderUnknownError} and the holder starts nothing. Only the
 * `heartbeat` passes then: it starts nothing itself.
 *
 * The order at a tool is fixed: the call is flushed to the ledger with its
 * epoch, then `assertHolder`, then the tool runs. What the check cannot
 * exclude: a holder that stalls between the check and the effect performs
 * the effect late, once; the new holder finds the flushed call without a
 * result and stops at the unknown-outcome rule instead of repeating it.
 *
 * A model call is a check followed by an act, too: a holder that passed the
 * check and stalled can send its call after the takeover, next to the new
 * holder's call. That call changes nothing (its result is written only into
 * the old holder's own epoch and is ignored by resume) and costs tokens. It is
 * counted (`stale_call` on `ihub.run_job.events`) when the holder fails its
 * next check.
 *
 * The holder of a run is found through the async context the executor runs
 * its host in ({@link runWithHold}, {@link currentHold}), so the loop, the
 * chat materializer and the ledger need no parameter for it. Code outside a
 * job (an in-memory chat turn, a workflow, an API call) has no hold and
 * checks nothing.
 *
 * @module services/run/jobs/fencing
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { RUN_LOG_EVENTS } from '../../../../shared/runEvents.js';
import logger from '../../../utils/logger.js';
import { recordRunJobEvent } from '../../../telemetry/metrics.js';

const COMPONENT = 'RunFencing';

/** The chokepoints a holder is checked at. */
export const FENCE_POINTS = Object.freeze([
  'model',
  'step',
  'tool',
  'settleUserTurn',
  'materializeAssistantTurn',
  'transition',
  'runEnd',
  'heartbeat'
]);

/** How often a check reads the listing before it gives up (a storage failure). */
export const HOLD_READ_ATTEMPTS = 3;

/** The pause before the first read again; it doubles with every read. */
export const HOLD_READ_RETRY_MS = 100;

/** The code a holder that was taken over aborts with (`RunAbort`, `abortCause('lease_lost')`). */
export const LEASE_LOST = 'LEASE_LOST';

/**
 * A holder that is no longer the highest epoch of its job. An `AbortError` by
 * name: the loop treats it as the abort it is.
 */
export class LeaseLostError extends Error {
  constructor({ runId, epoch, highest, point }) {
    super('Another server process continued this run; this one stops');
    this.name = 'AbortError';
    this.code = LEASE_LOST;
    this.runId = runId;
    this.epoch = epoch;
    this.highest = highest;
    this.point = point ?? null;
  }
}

/** The code of a {@link HolderUnknownError}. */
export const HOLDER_UNKNOWN = 'HOLDER_UNKNOWN';

/**
 * Whether this process still holds a run could not be read (the listing of
 * `run-claims` failed, also after reading it again). Not a lease loss: the
 * holder may still hold the run, so it is not told that another process
 * continues it; it only starts nothing on an unknown hold (the error fails
 * the step it was thrown at).
 */
export class HolderUnknownError extends Error {
  constructor({ runId, epoch, point, cause }) {
    super('Whether this server process still holds the run could not be read');
    this.name = 'HolderUnknownError';
    this.code = HOLDER_UNKNOWN;
    this.runId = runId;
    this.epoch = epoch;
    this.point = point ?? null;
    this.cause = cause;
  }
}

/** Whether an error is a {@link LeaseLostError}. */
export function isLeaseLost(error) {
  return error instanceof LeaseLostError || error?.code === LEASE_LOST;
}

/**
 * Pass only when `epoch` is the highest epoch of the job: one listing of its
 * keys in `run-claims`.
 *
 * @param {Object} store - The job store (`highestEpoch`)
 * @param {string} runId
 * @param {number} epoch
 * @param {Object} [options]
 * @param {string} [options.point] - The chokepoint, for the error and the log
 * @returns {Promise<void>}
 * @throws {LeaseLostError} When a higher epoch exists (or none does: the job is gone)
 */
export async function assertHolder(store, runId, epoch, { point } = {}) {
  const highest = await store.highestEpoch(runId);
  if (highest !== epoch) throw new LeaseLostError({ runId, epoch, highest, point });
}

/**
 * What a process holds of one job while its host runs it: the run id, the
 * epoch, and how to check it. One per execution, made by the executor.
 */
export class Hold {
  /**
   * @param {Object} params
   * @param {string} params.runId
   * @param {number} params.epoch
   * @param {Object} params.store - The job store
   * @param {string} [params.kind] - The job's kind (metrics)
   * @param {string|null} [params.ownerId] - Whom the job's records are filed under
   * @param {(error: LeaseLostError) => void} [params.onLost] - Told once when a check fails
   * @param {(point: string, info: Object) => (void|Promise<void>)} [params.pause] - Tests stall
   *   a holder at `<point>.afterAssert` and at `answer.beforeClaim` / `answer.beforeWrite`
   * @param {number} [params.retryMs] - The pause before a failed listing is read again
   */
  constructor({
    runId,
    epoch,
    store,
    kind = null,
    ownerId = null,
    onLost,
    pause,
    retryMs = HOLD_READ_RETRY_MS
  }) {
    this.runId = runId;
    this.epoch = epoch;
    this.store = store;
    this.kind = kind;
    this.ownerId = ownerId;
    this._onLost = typeof onLost === 'function' ? onLost : null;
    this._pause = typeof pause === 'function' ? pause : null;
    this._retryMs = Number.isFinite(retryMs) && retryMs >= 0 ? retryMs : HOLD_READ_RETRY_MS;
    /** The error of the first failed check; every later check throws it. */
    this.lost = null;
    /** Set once the run returned: nothing of it runs any more, checks pass. */
    this.ended = false;
    /** The point of the last check that passed (`model` makes a stale call countable). */
    this.lastPassed = null;
    /** Set when the holder was taken over with a model call out since its last check. */
    this.staleCall = false;
  }

  /** Let a test stall the holder at `point`. */
  async stall(point, info = {}) {
    if (this._pause) await this._pause(point, { runId: this.runId, epoch: this.epoch, ...info });
  }

  /**
   * Check that this holder still holds its job (see the table of the module).
   *
   * Fails closed: a listing that cannot be read is read again
   * ({@link HOLD_READ_ATTEMPTS} times in all); one that still fails throws
   * {@link HolderUnknownError}, except at the `heartbeat`, which starts
   * nothing and passes with a warning.
   *
   * @param {string} point - One of {@link FENCE_POINTS}
   * @returns {Promise<void>}
   * @throws {LeaseLostError} When a higher epoch exists
   * @throws {HolderUnknownError} When the listing could not be read
   */
  async check(point) {
    if (this.lost) throw this.lost;
    if (this.ended) return;
    let failure = null;
    for (let attempt = 1; attempt <= HOLD_READ_ATTEMPTS; attempt += 1) {
      try {
        await assertHolder(this.store, this.runId, this.epoch, { point });
        failure = null;
        break;
      } catch (error) {
        if (isLeaseLost(error)) {
          this._lose(error);
          throw error;
        }
        failure = error;
        if (point === 'heartbeat' || attempt === HOLD_READ_ATTEMPTS) break;
        await delay(this._retryMs * 2 ** (attempt - 1));
      }
    }
    if (failure) {
      logger.warn('Whether this process still holds a run could not be read', {
        component: COMPONENT,
        runId: this.runId,
        point,
        error: failure.code || failure.message,
        // The heartbeat starts nothing and goes on; every other point stops.
        stops: point !== 'heartbeat'
      });
      if (point === 'heartbeat') return;
      throw new HolderUnknownError({
        runId: this.runId,
        epoch: this.epoch,
        point,
        cause: failure
      });
    }
    this.lastPassed = point;
    await this.stall(`${point}.afterAssert`);
  }

  _lose(error) {
    if (this.lost) return;
    this.lost = error;
    recordRunJobEvent('lease_lost', this.kind);
    // A model call was sent after the last check that passed: it may have been
    // in flight beside the new holder's call.
    if (this.lastPassed === 'model') {
      this.staleCall = true;
      recordRunJobEvent('stale_call', this.kind);
    }
    logger.warn('A run was continued by another server process; this one stops', {
      component: COMPONENT,
      runId: this.runId,
      epoch: this.epoch,
      highest: error.highest,
      point: error.point
    });
    try {
      this._onLost?.(error);
    } catch {
      // The abort is best effort; the error is thrown to the caller either way.
    }
  }
}

const context = new AsyncLocalStorage();

/**
 * Run `fn` with `hold` as the hold of everything it starts (the host of a job).
 *
 * @template T
 * @param {Hold} hold
 * @param {() => T} fn
 * @returns {T}
 */
export function runWithHold(hold, fn) {
  return context.run(hold, fn);
}

/** The hold of the job the current code runs for, or null outside a job. */
export function currentHold() {
  const hold = context.getStore();
  return hold instanceof Hold ? hold : null;
}

/**
 * Check the current hold at `point`; nothing outside a job.
 *
 * @param {string} point
 * @returns {Promise<void>}
 * @throws {LeaseLostError}
 */
export async function checkHold(point) {
  const hold = currentHold();
  if (hold) await hold.check(point);
}

/** The epoch the current code holds, for the records it writes (ledger events), or null. */
export function currentEpoch() {
  return currentHold()?.epoch ?? null;
}

/**
 * A run's journal without the late records of a holder that was taken over.
 *
 * Every record a holder writes names its epoch, and the first record of a
 * holder that continues a run (a pickup, a takeover) is `run/resumed` with
 * its epoch, written right after the highest sequence number it read. A
 * record of a lower epoch at or after that position was written after the
 * takeover by the old holder, which no longer holds the run: resume ignores
 * it (and the evidence lists it as late). A holder that found no journal on
 * disk (the old holder had flushed nothing yet) starts the run afresh: its
 * `run/start` with its epoch marks the position the same way. A record
 * without an epoch (written outside a job) is kept.
 *
 * An end a holder writes after it learned that it was taken over (`run/end`
 * with `holdLost`, whatever its status: the `lease_lost` abort, or an error of
 * a model stream that failed during the stall) belongs to that takeover, not
 * to the run: it is late as well when it landed before the new holder's
 * marker, as soon as a higher epoch is known (a marker of a higher epoch, or
 * the `epoch` of the holder that reads the journal to continue it). An end of
 * a lower epoch written before its holder knew of the loss stands: a holder
 * that completed and wrote its answer, then stalled before storing it, ended
 * the run.
 *
 * @param {Object[]} events - The journal, by ascending `seq`
 * @param {Object} [options]
 * @param {number|null} [options.epoch] - The epoch of the holder that reads the journal (a
 *   takeover that has not written its marker yet)
 * @returns {{events: Object[], late: Object[]}}
 */
export function dropLateRecords(events, { epoch = null } = {}) {
  const list = Array.isArray(events) ? events : [];
  const markers = list
    .filter(
      event =>
        (event?.type === RUN_LOG_EVENTS.RUN_RESUMED || event?.type === RUN_LOG_EVENTS.RUN_START) &&
        Number.isInteger(event.epoch)
    )
    .map(event => ({ epoch: event.epoch, seq: event.seq }));
  const highest = Math.max(
    Number.isInteger(epoch) ? epoch : -Infinity,
    ...markers.map(marker => marker.epoch)
  );
  if (markers.length === 0 && !Number.isFinite(highest)) return { events: list, late: [] };
  const kept = [];
  const late = [];
  for (const event of list) {
    const isLate =
      Number.isInteger(event?.epoch) &&
      (markers.some(marker => event.epoch < marker.epoch && event.seq >= marker.seq) ||
        (event.epoch < highest && isHoldLostEnd(event)));
    (isLate ? late : kept).push(event);
  }
  return { events: kept, late };
}

/**
 * Whether a record is an end its holder wrote knowing that it was taken over:
 * marked `holdLost` by `RunLog.append`, or the `lease_lost` abort itself.
 */
function isHoldLostEnd(event) {
  if (event?.type !== RUN_LOG_EVENTS.RUN_END) return false;
  if (event.holdLost === true) return true;
  return event.data?.status === 'aborted' && event.data?.cause?.kind === 'lease_lost';
}
