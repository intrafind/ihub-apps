// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Who may claim a job, and what its holder may write: the transition table of
 * the job store, without any storage (pure; time is a parameter).
 *
 * A job is a head and its epochs (claim by create, section 2.8 of the
 * implementation plan). The head says what to run; each epoch is a claim,
 * created create-only under `<runId>__<epoch>` by the worker that claims the
 * job, and written by that worker alone afterwards. The highest epoch says
 * what state the job is in:
 *
 * | Highest epoch | Job state |
 * |---|---|
 * | none, or `released` | `queued` |
 * | `running`, `waiting` | the same |
 * | `done`, `failed`, `cancelled` | the same, final |
 *
 * Claiming means creating the next epoch. {@link CLAIM_TABLE} says, for the
 * state the claimer saw at its listing, which reason of a claim is allowed,
 * which needs a ground (a proof that the holder's process ended), and which
 * is refused. {@link HOLDER_TABLE} says what the holder of an epoch may write
 * into its own document. Both tables cover every pair, the illegal ones
 * included; the tests walk them whole.
 *
 * A ground is named by the caller and checked by the caller: this module only
 * knows which grounds count. `exited` (the holder's process is gone, seen by
 * the primary or by a boot record) counts, and so does `silent` (a heartbeat
 * that stood still for `takeoverMs` on the observer's clock,
 * {@link canTakeOver}). A silent holder may be alive: acting on it is safe
 * only through the fencing of `fencing.js`, which stops that holder at its
 * next chokepoint.
 *
 * @module services/run/jobs/lease
 */

/** States an epoch document can be in. */
export const EPOCH_STATES = Object.freeze([
  'running',
  'waiting',
  'released',
  'done',
  'failed',
  'cancelled'
]);

/** States a job reads as. `released` reads as `queued`. */
export const JOB_STATES = Object.freeze([
  'queued',
  'running',
  'waiting',
  'done',
  'failed',
  'cancelled'
]);

/** States nothing leaves. */
export const FINAL_STATES = Object.freeze(['done', 'failed', 'cancelled']);

/**
 * Why an epoch was created:
 * - `start`: the first run of a queued job, or a run after a recovered epoch;
 * - `wake`: a waiting job continues (a wake is an epoch, not an attempt);
 * - `pickup`: a job is run again after its holder ended (a new attempt);
 * - `takeover`: a running job is taken from a holder whose heartbeat stood
 *   still (the ground `silent`; a new attempt);
 * - `settle`: a worker that does not hold the job ends it;
 * - `recovered`: the sweep fences a key a claimer planned and did not create.
 */
export const CLAIM_REASONS = Object.freeze([
  'start',
  'wake',
  'pickup',
  'takeover',
  'settle',
  'recovered'
]);

/** What the holder of an epoch writes into its own document. */
export const HOLDER_EVENTS = Object.freeze(['heartbeat', 'wait', 'release', 'finish']);

/**
 * The grounds a caller can name for acting on a job another worker holds as
 * `running`, and whether each counts yet.
 */
export const GROUNDS = Object.freeze({
  /** The holder's process ended: the primary saw its exit, or a boot record shows it gone. */
  exited: true,
  /**
   * The holder's heartbeat stood still for `takeoverMs` on the observer's clock.
   * The holder may be alive; fencing (`fencing.js`) stops it at its next chokepoint.
   */
  silent: true
});

/** Why a claim or a holder write is refused. */
export const REFUSALS = Object.freeze({
  /** The job is final; nothing claims it again. */
  FINAL: 'JOB_FINAL',
  /** Another worker holds the job as running and no ground was named. */
  HELD: 'JOB_HELD',
  /** The ground named does not count (yet). */
  GROUND_NOT_ACCEPTED: 'JOB_GROUND_NOT_ACCEPTED',
  /** The caller holds the job already; it writes into its own epoch instead. */
  HELD_BY_CALLER: 'JOB_HELD_BY_CALLER',
  /** The reason does not fit the state (a wake of a queued job, a start of a waiting one). */
  WRONG_STATE: 'JOB_WRONG_STATE',
  /** A holder write into an epoch that no longer runs. */
  NOT_RUNNING: 'JOB_NOT_RUNNING',
  /** The epoch planned was created by somebody else first. */
  LOST: 'JOB_CLAIM_LOST',
  /** The head of the job is gone (deleted after the listing); the claim is void. */
  HEAD_MISSING: 'JOB_HEAD_MISSING',
  /** A higher epoch exists after the create; the claim is void. */
  SUPERSEDED: 'JOB_SUPERSEDED',
  /** The epoch the claim was planned over became final in between. */
  ENDED_MEANWHILE: 'JOB_ENDED_MEANWHILE',
  /**
   * The running epoch a takeover was planned over started to wait in between
   * (its holder was only stalled, and wrote its wait before it learnt of the
   * takeover): the new epoch copies the wait and runs nothing.
   */
  WAITING_MEANWHILE: 'JOB_WAITING_MEANWHILE',
  /** There is no job under this id. */
  NOT_FOUND: 'JOB_NOT_FOUND'
});

const ALLOW = 'allow';
const NEEDS_GROUND = 'ground';

/**
 * The situations a claimer can see at its listing: the job state, with
 * `running` split by whose epoch it is.
 */
export const CLAIM_SITUATIONS = Object.freeze([
  'queued',
  'waiting',
  'running:other',
  'running:self',
  'done',
  'failed',
  'cancelled'
]);

const finalRow = () =>
  Object.freeze(Object.fromEntries(CLAIM_REASONS.map(reason => [reason, REFUSALS.FINAL])));

/**
 * Situation × reason → `allow`, `ground` (allowed with a ground that counts),
 * or the refusal code.
 *
 * @type {Readonly<Record<string, Readonly<Record<string, string>>>>}
 */
export const CLAIM_TABLE = Object.freeze({
  queued: Object.freeze({
    start: ALLOW,
    wake: REFUSALS.WRONG_STATE,
    pickup: ALLOW,
    takeover: REFUSALS.WRONG_STATE,
    settle: ALLOW,
    recovered: ALLOW
  }),
  waiting: Object.freeze({
    start: REFUSALS.WRONG_STATE,
    wake: ALLOW,
    pickup: REFUSALS.WRONG_STATE,
    takeover: REFUSALS.WRONG_STATE,
    settle: ALLOW,
    recovered: ALLOW
  }),
  'running:other': Object.freeze({
    start: REFUSALS.HELD,
    wake: REFUSALS.HELD,
    pickup: NEEDS_GROUND,
    takeover: NEEDS_GROUND,
    settle: NEEDS_GROUND,
    recovered: REFUSALS.HELD
  }),
  'running:self': Object.freeze(
    Object.fromEntries(CLAIM_REASONS.map(reason => [reason, REFUSALS.HELD_BY_CALLER]))
  ),
  done: finalRow(),
  failed: finalRow(),
  cancelled: finalRow()
});

/**
 * The states a claim of each reason may create its epoch in. The first is
 * what it is created in when the caller names none.
 */
export const CLAIM_INITIAL_STATES = Object.freeze({
  start: Object.freeze(['running', 'waiting']),
  wake: Object.freeze(['running', 'waiting']),
  pickup: Object.freeze(['running', 'waiting']),
  takeover: Object.freeze(['running', 'waiting']),
  settle: Object.freeze(['failed', 'cancelled', 'done']),
  recovered: Object.freeze(['released'])
});

/**
 * Epoch state × holder event → `allow` or the refusal code. A holder writes
 * only while its epoch runs: once it waits, released the job or ended it,
 * continuing is a new claim (a wake) with full re-authorisation.
 *
 * @type {Readonly<Record<string, Readonly<Record<string, string>>>>}
 */
export const HOLDER_TABLE = Object.freeze(
  Object.fromEntries(
    EPOCH_STATES.map(state => {
      let row;
      if (state === 'running') {
        row = Object.fromEntries(HOLDER_EVENTS.map(event => [event, ALLOW]));
      } else if (FINAL_STATES.includes(state)) {
        row = Object.fromEntries(HOLDER_EVENTS.map(event => [event, REFUSALS.FINAL]));
      } else {
        row = Object.fromEntries(HOLDER_EVENTS.map(event => [event, REFUSALS.NOT_RUNNING]));
      }
      return [state, Object.freeze(row)];
    })
  )
);

/** The state a holder event leaves the epoch in (`finish` names its own). */
export const HOLDER_EVENT_STATES = Object.freeze({
  heartbeat: Object.freeze(['running']),
  wait: Object.freeze(['waiting']),
  release: Object.freeze(['released']),
  finish: Object.freeze(['done', 'failed', 'cancelled'])
});

/** Whether a state is final. */
export function isFinalState(state) {
  return FINAL_STATES.includes(state);
}

/** The state a job reads as, from its highest epoch (or none). */
export function jobStateOf(latest) {
  if (!latest) return 'queued';
  return latest.state === 'released' ? 'queued' : latest.state;
}

/** Digits of an epoch in its key: sorts as a number does. */
export const EPOCH_DIGITS = 8;

/** Highest epoch a job can reach. */
export const MAX_EPOCH = 10 ** EPOCH_DIGITS - 1;

/** The key of epoch `epoch` of a job. */
export function epochKey(runId, epoch) {
  return `${runId}__${String(epoch).padStart(EPOCH_DIGITS, '0')}`;
}

/** The key of a job's stop marker. */
export function stopKey(runId) {
  return `${runId}__stop`;
}

/**
 * The key of a job's answer claim: which flushed ledger record is the answer
 * of the run, decided by a create (not an epoch; `JobStore.claimAnswer`).
 */
export function answerKey(runId) {
  return `${runId}__answer`;
}

const EPOCH_SUFFIX = new RegExp(`^\\d{${EPOCH_DIGITS}}$`);

/**
 * The epoch a key of `run-claims` names for a run, or null for any other key
 * (the stop marker, another run whose id starts alike).
 *
 * @param {string} runId
 * @param {*} key - A key as a listing gave it
 * @returns {number|null}
 */
export function epochOfKey(runId, key) {
  const prefix = `${runId}__`;
  if (typeof key !== 'string' || !key.startsWith(prefix)) return null;
  const rest = key.slice(prefix.length);
  if (!EPOCH_SUFFIX.test(rest)) return null;
  return Number(rest);
}

/**
 * The situation a claimer sees.
 *
 * @param {Object|null} latest - The highest epoch document (data), or null
 * @param {string} workerId - The claimer
 * @returns {string} One of {@link CLAIM_SITUATIONS}
 */
export function claimSituation(latest, workerId) {
  const state = jobStateOf(latest);
  if (state !== 'running') return state;
  return latest.workerId === workerId ? 'running:self' : 'running:other';
}

/**
 * Decide a claim from the table.
 *
 * @param {string} situation - From {@link claimSituation}
 * @param {string} reason - One of {@link CLAIM_REASONS}
 * @param {string|null|undefined} ground - The ground the caller names, if any
 * @returns {{ok: true} | {ok: false, code: string}}
 */
export function decideClaim(situation, reason, ground) {
  const row = CLAIM_TABLE[situation];
  if (!row || !Object.hasOwn(row, reason)) {
    throw new TypeError(`Unknown claim: ${String(situation)} / ${String(reason)}`);
  }
  const cell = row[reason];
  if (cell === ALLOW) return { ok: true };
  if (cell === NEEDS_GROUND) {
    if (!ground) return { ok: false, code: REFUSALS.HELD };
    if (GROUNDS[ground] !== true) return { ok: false, code: REFUSALS.GROUND_NOT_ACCEPTED };
    return { ok: true };
  }
  return { ok: false, code: cell };
}

/**
 * Whether an epoch was put back by its holder at a shutdown (`released` in
 * its own epoch), as opposed to the sweep's fence over a claim that never
 * created its epoch, which is `released` as well but with the reason
 * `recovered`: the job behind a fence is started again (`start`), not
 * picked up. A fence laid over a holder's release (the pickup claim that
 * followed it never created its epoch) covers that release
 * (`coversRelease`) and counts as it: the job is still picked up, with its
 * attempt kept.
 *
 * @param {Object|null} epoch - An epoch (data)
 * @returns {boolean}
 */
export function releasedByHolder(epoch) {
  if (epoch?.state !== 'released') return false;
  // A fence over a holder's release keeps what it covers (`coversRelease`).
  return epoch.reason !== 'recovered' || epoch.coversRelease === true;
}

/**
 * The attempt an epoch of `reason` carries over the previous epoch. A start
 * counts as the first attempt, a wake and a settle carry the attempt over, a
 * pickup and a takeover raise it, and a recovered epoch leaves it unchanged.
 * A pickup of a job its holder put back at a shutdown ({@link releasedByHolder})
 * keeps the attempt: the run did not fail, its process was asked to stop.
 *
 * @param {string} reason
 * @param {Object|null} previous - The highest epoch (data), or null
 * @returns {number}
 */
export function nextAttempt(reason, previous) {
  const base = Number.isInteger(previous?.attempt) ? previous.attempt : 0;
  if (reason === 'pickup' && releasedByHolder(previous)) return Math.max(base, 1);
  if (reason === 'pickup' || reason === 'takeover') return base + 1;
  if (reason === 'start') return Math.max(base, 1);
  return base;
}

/**
 * Plan a claim from a listing: the epoch to create and what it carries. Pure:
 * the caller creates the key (and only that key) and learns from the create
 * whether it won.
 *
 * @param {Object} params
 * @param {Object|null} params.latest - The highest epoch document (data), or null
 * @param {number} params.latestEpoch - Its epoch (0 when there is none)
 * @param {string} params.reason
 * @param {string} params.workerId
 * @param {string} [params.ground]
 * @returns {{ok: true, epoch: number, attempt: number, situation: string} |
 *   {ok: false, code: string, situation: string}}
 */
export function planClaim({ latest, latestEpoch, reason, workerId, ground }) {
  if (!CLAIM_REASONS.includes(reason)) throw new TypeError(`Unknown claim reason: ${reason}`);
  const situation = claimSituation(latest, workerId);
  const decision = decideClaim(situation, reason, ground);
  if (!decision.ok) return { ...decision, situation };
  const epoch = (Number.isInteger(latestEpoch) ? latestEpoch : 0) + 1;
  if (epoch > MAX_EPOCH) throw new RangeError('A job has no epoch left');
  return {
    ok: true,
    epoch,
    attempt: nextAttempt(reason, latest),
    situation,
    // A fence over a holder's release keeps that it covers one.
    ...(reason === 'recovered' && releasedByHolder(latest) ? { coversRelease: true } : {})
  };
}

/**
 * Decide a holder write from the table.
 *
 * @param {string} state - The state of the holder's epoch as it stands
 * @param {string} event - One of {@link HOLDER_EVENTS}
 * @param {string} [nextState] - The state the write leaves (for `finish`)
 * @returns {{ok: true, state: string} | {ok: false, code: string}}
 */
export function decideHolderWrite(state, event, nextState) {
  const row = HOLDER_TABLE[state];
  if (!row || !Object.hasOwn(row, event)) {
    throw new TypeError(`Unknown holder write: ${String(state)} / ${String(event)}`);
  }
  const cell = row[event];
  if (cell !== ALLOW) return { ok: false, code: cell };
  const allowed = HOLDER_EVENT_STATES[event];
  const target = nextState ?? allowed[0];
  if (!allowed.includes(target)) {
    throw new TypeError(`A ${event} cannot leave the epoch ${target}`);
  }
  return { ok: true, state: target };
}

/**
 * What an observer saw of a holder's heartbeat, on the observer's own clock.
 * The sequence number is compared, never the holder's time: the clocks of two
 * workers are not compared.
 *
 * @param {Object|null} previous - The observation before, or null
 * @param {{epoch: number, heartbeatSeq: number}} epochDoc - The epoch as read now
 * @param {number} now - The observer's clock (ms)
 * @returns {{epoch: number, heartbeatSeq: number, seenAt: number}}
 */
export function observeHeartbeat(previous, epochDoc, now) {
  const same =
    previous &&
    previous.epoch === epochDoc.epoch &&
    previous.heartbeatSeq === epochDoc.heartbeatSeq;
  return {
    epoch: epochDoc.epoch,
    heartbeatSeq: epochDoc.heartbeatSeq,
    seenAt: same ? previous.seenAt : now
  };
}

/**
 * Whether a running epoch's heartbeat stood still for `takeoverMs` on the
 * observer's clock: the ground `silent`. The sweep takes such a job over
 * (`RunExecutor`); the holder, if it continues, fails `assertHolder` at its
 * next chokepoint (`fencing.js`).
 *
 * @param {Object|null} observation - From {@link observeHeartbeat}
 * @param {Object|null} epochDoc - The epoch as read now
 * @param {Object} params
 * @param {number} params.now - The observer's clock (ms)
 * @param {number} params.takeoverMs
 * @returns {boolean}
 */
export function canTakeOver(observation, epochDoc, { now, takeoverMs }) {
  if (!observation || !epochDoc || epochDoc.state !== 'running') return false;
  if (observation.epoch !== epochDoc.epoch) return false;
  if (observation.heartbeatSeq !== epochDoc.heartbeatSeq) return false;
  if (!Number.isFinite(takeoverMs) || takeoverMs <= 0) return false;
  return now - observation.seenAt >= takeoverMs;
}
