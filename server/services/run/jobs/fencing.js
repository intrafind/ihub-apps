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
 * holder aborts with the cause `lease_lost` and writes nothing more outside
 * its own epoch document.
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
 * | `heartbeat` | every heartbeat (a holder that continues learns it at once) |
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
  'heartbeat'
]);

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
   */
  constructor({ runId, epoch, store, kind = null, ownerId = null, onLost, pause }) {
    this.runId = runId;
    this.epoch = epoch;
    this.store = store;
    this.kind = kind;
    this.ownerId = ownerId;
    this._onLost = typeof onLost === 'function' ? onLost : null;
    this._pause = typeof pause === 'function' ? pause : null;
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
   * A storage failure of the listing is logged and passes: the takeover needs
   * the same storage, and a run is not failed for a read that failed.
   *
   * @param {string} point - One of {@link FENCE_POINTS}
   * @returns {Promise<void>}
   * @throws {LeaseLostError}
   */
  async check(point) {
    if (this.lost) throw this.lost;
    if (this.ended) return;
    try {
      await assertHolder(this.store, this.runId, this.epoch, { point });
    } catch (error) {
      if (!isLeaseLost(error)) {
        logger.warn('Whether this process still holds a run could not be read; it goes on', {
          component: COMPONENT,
          runId: this.runId,
          point,
          error: error.code || error.message
        });
        return;
      }
      this._lose(error);
      throw error;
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
 * it (and the evidence lists it as late). A record without an epoch (written
 * outside a job) is kept.
 *
 * @param {Object[]} events - The journal, by ascending `seq`
 * @returns {{events: Object[], late: Object[]}}
 */
export function dropLateRecords(events) {
  const list = Array.isArray(events) ? events : [];
  const markers = list
    .filter(event => event?.type === RUN_LOG_EVENTS.RUN_RESUMED && Number.isInteger(event.epoch))
    .map(event => ({ epoch: event.epoch, seq: event.seq }));
  if (markers.length === 0) return { events: list, late: [] };
  const kept = [];
  const late = [];
  for (const event of list) {
    const isLate =
      Number.isInteger(event?.epoch) &&
      markers.some(marker => event.epoch < marker.epoch && event.seq >= marker.seq);
    (isLate ? late : kept).push(event);
  }
  return { events: kept, late };
}
