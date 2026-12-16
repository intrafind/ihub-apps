// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Follow-ups that came due become runs in their chat (#3197, #3781): a source
 * of the scheduler (`scheduler/SchedulerService.js`), so only the process that
 * holds the scheduler lock fires, and every step is decided by a create-only
 * write, so a second process or a restart neither loses a follow-up nor fires
 * it twice.
 *
 * **Fire.** For a pending follow-up that is due:
 *
 * 1. More than `maxLatenessMinutes` late (the server was down, a backup was
 *    restored): it ends cancelled with the reason `FOLLOWUP_LATE`, and nothing
 *    runs. A chat that is gone or no longer the owner's ends it cancelled too.
 * 2. The chat's run claim is taken for the event (`chatRunClaim.js`, with the
 *    event's key): a chat with a run leaves the follow-up pending, and it
 *    fires at a later look. A follow-up never starts beside another turn.
 * 3. The event's claim with the outcome `fire` is created create-only and
 *    holds the run id of attempt 1, derived from the event id and its
 *    generation ({@link followUpRunId}). A cancel that came first wins: the
 *    chat's claim is ended and nothing runs.
 * 4. The wake limits are checked (`events/wakeLimits.js`); over them the event
 *    ends cancelled with the reason.
 * 5. The job is admitted under that run id (`RunExecutor.submit`, steps
 *    reserve, create, confirm; a run id that exists is one job), in the
 *    unattended pool, recipe source `event`. Once the admission is confirmed,
 *    the event's claim gets its `done` mark, naming the run.
 *
 * **Complete.** A `fire` claim without `done` older than {@link STALE_CLAIM_MS}
 * (its holder stopped, or the admission was refused) is completed by any
 * process that holds the lock, under the chat claim the event holds:
 *
 * - A run started already (its start mark, see `followUpTurn.js`): the
 *   claim gets `done`, naming that run.
 * - The admission of the current attempt is confirmed (its quota entry is
 *   queued or later, or its job is final): `done`.
 * - It is reserved and its job head exists: the completer confirms it
 *   (step 3 again, idempotent per run id), then `done`.
 * - It is reserved without a head: the creator may still continue, or the
 *   sweep removes the reservation; the completer waits.
 * - No reservation and no confirmed job: the attempt was never acknowledged.
 *   Attempt n+1 is decided by a create-only mark (`admit<n+1>`) beside the
 *   claim, which names a new run id, or, when the event is more than
 *   `maxLatenessMinutes` late by now, the lapse. Two completers meet at that
 *   create, and the loser reads the winner. A lapse ends the event cancelled
 *   with `FOLLOWUP_LATE`; a new run id is admitted as in step 5.
 *
 * A run id is never admitted twice under another attempt, so a sweep that
 * removes an old attempt's head cannot remove the job of a later one. Should
 * two attempts both be admitted (a creator stalled since before its
 * reservation), only one runs: the job host creates the event's start mark
 * create-only, and the job that does not hold it ends cancelled.
 *
 * Nothing here reads a person's text: the prompt stays in the event until the
 * job's host frames it as data (`followUpTurn.js`).
 *
 * @module services/followups/followUpFire
 */
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { getChatRepository } from '../chat/ChatRepository.js';
import { getChatRunClaims } from '../chat/chatRunClaim.js';
import { getEventQueue } from '../run/events/EventQueue.js';
import { getWakeCounter, wakeLimitsOf } from '../run/events/wakeLimits.js';
import { chatJobs, chatOnRunService } from '../run/RunService.js';
import { recordChatEvent } from '../../telemetry/metrics.js';
import { announceEventWritten } from '../run/events/eventAnnounce.js';
import { EVENT_TURN_SOURCE } from '../run/jobs/recipes.js';
import { areFollowUpsConfigured, followUpSettings } from './followUpSettings.js';
import { FOLLOWUP_EVENT_TYPE } from './followUps.js';

const COMPONENT = 'FollowUpFire';

/** The id of the source on the scheduler. */
export const FOLLOWUP_SOURCE_ID = 'follow-ups';

/** The source of a woken turn's recipe (`run/jobs/recipes.js`). */
export { EVENT_TURN_SOURCE };

/** The kind of a woken turn's job: a chat turn. */
export const FOLLOWUP_JOB_KIND = 'chat';

/** Who the server's own decisions on an event are recorded as. */
export const FOLLOWUP_ACTOR = 'system:followups';

/** How old a `fire` claim without `done` must be before another process completes it. */
export const STALE_CLAIM_MS = 60_000;

/** Attempts of one event at most; past them the event ends cancelled. */
export const MAX_ATTEMPTS = 8;

/** Why the server ended a follow-up without running it (`shared/apiErrors.js` names none). */
export const FOLLOWUP_END_CODES = Object.freeze({
  LATE: 'FOLLOWUP_LATE',
  CHAT_GONE: 'FOLLOWUP_CHAT_GONE',
  UNAVAILABLE: 'FOLLOWUP_UNAVAILABLE',
  NOT_ADMITTED: 'FOLLOWUP_NOT_ADMITTED'
});

/** The prefix of a follow-up's run ids. */
const RUN_ID_PREFIX = 'followup-';

/**
 * The run id of attempt `attempt` of a follow-up: the same on every process,
 * so the job of one attempt is one job.
 *
 * @param {string} eventId
 * @param {number} generation
 * @param {number} [attempt=1]
 * @returns {string}
 */
export function followUpRunId(eventId, generation, attempt = 1) {
  return `${RUN_ID_PREFIX}${eventId}.g${generation}.a${attempt}`;
}

/** The name of the mark that decides attempt `n` (n ≥ 2). */
function attemptMark(n) {
  return `admit${n}`;
}

/**
 * The attempt of an event that is current: attempt 1 is the run id of its
 * `fire` claim; each later one is named by its mark.
 *
 * @param {Object} queue
 * @param {Object} event
 * @param {Object} claim - the event's `fire` claim
 * @returns {Promise<{n: number, runId?: string, lapsed?: string}>}
 */
export async function currentAttempt(queue, event, claim) {
  let current = { n: 1, runId: claim.runId };
  // Through MAX_ATTEMPTS + 1: the mark past the last attempt can only hold a lapse.
  for (let n = 2; n <= MAX_ATTEMPTS + 1; n += 1) {
    const mark = await queue.readMark(event, attemptMark(n));
    if (!mark) break;
    current = mark.lapsed ? { n, lapsed: mark.lapsed } : { n, runId: mark.runId };
  }
  return current;
}

/**
 * The run of an event that holds it: the one its start mark names, else the
 * current attempt's. Null when the event ended without a run.
 *
 * @param {Object} queue
 * @param {Object} event
 * @param {Object} claim
 * @returns {Promise<string|null>}
 */
export async function runOfEvent(queue, event, claim) {
  if (!claim || claim.outcome !== 'fire' || claim.endedAs) return null;
  const start = await queue.readMark(event, 'start');
  if (start?.runId) return start.runId;
  if (claim.doneRunId) return claim.doneRunId;
  const current = await currentAttempt(queue, event, claim);
  return current.runId || null;
}

/** Whether a quota entry state means the admission was confirmed. */
function confirmedState(state) {
  return state === 'queued' || state === 'running' || state === 'waiting';
}

/** Whether a job state is final. */
function finalState(state) {
  return state === 'done' || state === 'failed' || state === 'cancelled';
}

/**
 * Where the admission of a run stands: `confirmed` (its entry is queued or
 * later, or its job ran or ended), `reserved` (step 2 or 3 is missing;
 * `head` says whether the job exists) or `none`.
 *
 * @returns {Promise<{state: 'confirmed'|'reserved'|'none', head: boolean}>}
 */
async function admissionOf(executor, principalId, runId) {
  const [quota, job] = await Promise.all([
    executor.admission.quotaOf(principalId),
    executor.store.read(runId).catch(() => null)
  ]);
  const entry = (quota?.entries || []).find(item => item.runId === runId) || null;
  const head = Boolean(job && !job.headMissing);
  if (entry && confirmedState(entry.state)) return { state: 'confirmed', head };
  if (job && (finalState(job.state) || job.state === 'running' || job.state === 'waiting')) {
    return { state: 'confirmed', head };
  }
  if (entry?.state === 'reserved') return { state: 'reserved', head };
  return { state: 'none', head };
}

/**
 * The spec a follow-up's job is submitted with.
 *
 * @param {Object} event - the stored follow-up
 * @param {Object} chat - its chat
 * @param {string} runId
 * @returns {Object} for `RunExecutor.submit`
 */
export function followUpJobSpec(event, chat, runId) {
  const owner = event.payload?.owner || {};
  const groups = Array.isArray(owner.groups) ? owner.groups.map(String) : [];
  const modelId = typeof chat.modelId === 'string' && chat.modelId ? chat.modelId : null;
  return {
    runId,
    kind: FOLLOWUP_JOB_KIND,
    origin: 'followup',
    recipe: {
      source: EVENT_TURN_SOURCE,
      appId: chat.appId,
      chatId: chat.id,
      eventId: event.id,
      ...(modelId ? { modelId } : {})
    },
    principalRef: {
      type: 'user',
      id: String(owner.id || event.ownerId),
      authMode: owner.authMode || null,
      provider: owner.provider || null,
      groups,
      recorded: owner.recorded === true,
      capturedAt: owner.capturedAt || event.createdAt
    },
    principal: { id: String(owner.id || event.ownerId), groups },
    ownerId: event.ownerId,
    chatId: chat.id,
    pool: 'unattended',
    model: modelId,
    resumable: false
  };
}

/**
 * Fire and complete follow-ups. One per process; it acts only while its
 * process holds the scheduler lock.
 */
export class FollowUpSource {
  /**
   * @param {Object} [deps]
   * @param {Object} [deps.queue]
   * @param {Object} [deps.claims] - the chats' run claims
   * @param {Object} [deps.chats] - the chat repository
   * @param {() => Object|null} [deps.executor] - the run executor of this process
   * @param {Object} [deps.wakes] - the wake counter
   * @param {() => boolean} [deps.configured] - follow-ups are on and can run
   * @param {() => Object} [deps.platform]
   * @param {() => (void|Promise<void>)} [deps.poke] - ask the scheduler to look now
   */
  constructor(deps = {}) {
    this.id = FOLLOWUP_SOURCE_ID;
    this._queue = deps.queue || null;
    this._claims = deps.claims || null;
    this._chats = deps.chats || null;
    this._executor = deps.executor || null;
    this._wakes = deps.wakes || null;
    this._configured = deps.configured || null;
    this._platform = deps.platform || null;
    this._poke = deps.poke || null;
    this._entries = null;
  }

  get queue() {
    return this._queue || getEventQueue();
  }

  get claims() {
    return this._claims || getChatRunClaims();
  }

  get chats() {
    return this._chats || getChatRepository();
  }

  get wakes() {
    return this._wakes || getWakeCounter();
  }

  platform() {
    return this._platform ? this._platform() : configCache.getPlatform?.() || {};
  }

  async executor() {
    if (this._executor) return this._executor();
    const { getRunExecutor } = await import('../run/jobs/RunExecutor.js');
    return getRunExecutor();
  }

  configured() {
    if (this._configured) return this._configured();
    return areFollowUpsConfigured(configCache.getFeatures?.() || {}, this.platform());
  }

  /** The scheduler's rebuild: list again at the next look. */
  async rebuild() {
    this._entries = null;
  }

  /** This process lost the lock. */
  clear() {
    this._entries = null;
  }

  /** A follow-up was scheduled in this process: look at it without waiting for the next list. */
  note(event) {
    if (event?.type !== FOLLOWUP_EVENT_TYPE) return;
    if (this._entries && !this._entries.some(entry => entry.event.id === event.id)) {
      this._entries.push({ event, claim: null, state: 'pending' });
    }
    if (this._poke) Promise.resolve(this._poke()).catch(() => {});
  }

  /**
   * A follow-up was written on some worker (`eventAnnounce.js`): read it from
   * the queue and look at it. Until the first list there is nothing to add it to.
   *
   * @param {{chatId: string, eventId: string, type: string}} written
   */
  async noteWritten({ chatId, eventId, type }) {
    if (type !== FOLLOWUP_EVENT_TYPE || !this._entries) return;
    if (this._entries.some(entry => entry.event.id === eventId)) return;
    const found = await this.queue.find(chatId, eventId);
    if (found?.state === 'pending') this.note(found.event);
  }

  /** What the source has scheduled (the scheduler's admin view): counts only. */
  describe() {
    const entries = this._entries || [];
    return [
      {
        pending: entries.filter(entry => entry.state === 'pending').length,
        claimed: entries.filter(entry => entry.state === 'claimed').length
      }
    ];
  }

  /**
   * Fire what is due and complete what was left.
   *
   * @param {{now: number}} ctx
   */
  async runDue({ now }) {
    if (!this.queue.available || !this.configured()) return;
    // Every stored event is listed only at the first look and at the scheduler's
    // rebuild (every 10 minutes, and when this process takes the lock); new
    // follow-ups come in through `note` and `noteWritten`.
    if (!this._entries) {
      this._entries = (await this.queue.scan({ type: FOLLOWUP_EVENT_TYPE })).filter(
        entry => entry.state === 'pending' || entry.state === 'claimed'
      );
    }
    const kept = [];
    for (const entry of this._entries) {
      let keep = true;
      try {
        keep = await this._step(entry, now);
      } catch (error) {
        logger.warn('A follow-up could not be fired', {
          component: COMPONENT,
          error: error.code || error.message
        });
      }
      if (keep) kept.push(entry);
    }
    this._entries = kept;
  }

  /** One follow-up: whether to look at it again at the next tick. */
  async _step(entry, now) {
    if (entry.state === 'pending') {
      const due = Date.parse(entry.event.dueAt);
      if (!Number.isFinite(due) || due > now) return true;
      return this.fire(entry.event, now);
    }
    const claim = entry.claim;
    if (claim?.outcome !== 'fire' || claim.done) return false;
    if (now - Date.parse(claim.at) < STALE_CLAIM_MS) return true;
    return this.complete(entry.event, now);
  }

  /** How late an event is allowed to start. */
  _latenessMs() {
    return followUpSettings(this.platform()).maxLatenessMinutes * 60_000;
  }

  /**
   * Fire a due follow-up.
   *
   * @param {Object} event - the stored follow-up
   * @param {number} now
   * @returns {Promise<boolean>} whether to look at it again (the chat was busy)
   */
  async fire(event, now) {
    const queue = this.queue;
    if (now - Date.parse(event.dueAt) > this._latenessMs()) {
      await this._cancel(event, FOLLOWUP_END_CODES.LATE);
      return false;
    }
    const platform = this.platform();
    if (!chatJobs(platform) || !chatOnRunService(platform)) {
      await this._cancel(event, FOLLOWUP_END_CODES.UNAVAILABLE);
      return false;
    }
    const executor = await this.executor();
    if (!executor) return true;
    const chat = await this.chats.getChat(event.chatId);
    if (!chat || String(chat.ownerId) !== String(event.ownerId) || chat.temporary === true) {
      await this._cancel(event, FOLLOWUP_END_CODES.CHAT_GONE);
      return false;
    }
    const runId = followUpRunId(event.id, event.generation, 1);
    const claimed = await this.claims.claim({
      chatId: event.chatId,
      runId,
      ownerId: event.ownerId,
      origin: 'followup',
      eventKey: event.key
    });
    // The chat has a run: the follow-up waits for its end.
    if (!claimed.ok) return true;
    const fired = await queue.claim(event, { outcome: 'fire', runId, by: FOLLOWUP_ACTOR });
    if (!fired.won) {
      // Cancelled first (or the event was deleted): nothing runs.
      await this._endChatClaim(event, runId);
      return false;
    }
    const wake = this.wakes.admit(event.chatId, event.generation, wakeLimitsOf(platform));
    if (!wake.ok) {
      await this._endCancelled(event, fired.claim, wake.code, runId);
      return false;
    }
    await this._admit(executor, event, fired.claim, chat, runId);
    return false;
  }

  /**
   * Admit the job of an attempt and mark the event done once it is confirmed.
   * A refusal leaves the claim without `done`; the completer takes it from there.
   */
  async _admit(executor, event, claim, chat, runId) {
    try {
      await executor.submit(followUpJobSpec(event, chat, runId), { poke: true });
    } catch (error) {
      logger.warn('The run of a follow-up was not admitted; it is tried again', {
        component: COMPONENT,
        runId,
        error: error.code || error.message
      });
      return false;
    }
    await this.queue.markDone(claim, { runId });
    logger.info('Follow-up fired', { component: COMPONENT, runId, generation: event.generation });
    return true;
  }

  /**
   * Complete a `fire` claim whose holder did not mark it done.
   *
   * @param {Object} event
   * @param {number} now
   * @returns {Promise<boolean>} whether to look at it again
   */
  async complete(event, now) {
    const queue = this.queue;
    const claim = await queue.readClaim(event);
    if (!claim || claim.outcome !== 'fire' || claim.done) return false;
    const start = await queue.readMark(event, 'start');
    if (start?.runId) {
      await queue.markDone(claim, { runId: start.runId });
      return false;
    }
    const current = await currentAttempt(queue, event, claim);
    if (current.lapsed) {
      await this._endCancelled(event, claim, current.lapsed, null);
      return false;
    }
    const executor = await this.executor();
    if (!executor) return true;
    const admission = await admissionOf(executor, event.ownerId, current.runId);
    if (admission.state === 'confirmed') {
      await queue.markDone(claim, { runId: current.runId });
      return false;
    }
    if (admission.state === 'reserved') {
      if (!admission.head) return true;
      const marked = await executor.admission.markQueued(event.ownerId, current.runId);
      if (marked.ok) {
        await queue.markDone(claim, { runId: current.runId });
        void executor.poke(current.runId);
        return false;
      }
      return true;
    }
    // Never acknowledged: the next attempt, under the chat claim the event holds.
    const top = await this.claims.highest(event.chatId);
    if (top?.data?.eventKey !== event.key) return true;
    return this._nextAttempt(executor, event, claim, current, now);
  }

  async _nextAttempt(executor, event, claim, current, now) {
    const queue = this.queue;
    const n = current.n + 1;
    const late = now - Date.parse(event.dueAt) > this._latenessMs();
    let decision;
    if (late || n > MAX_ATTEMPTS) {
      // A mark of its own, past the last attempt's: never one that holds a run id.
      decision = await queue.mark(event, attemptMark(n), {
        lapsed: late ? FOLLOWUP_END_CODES.LATE : FOLLOWUP_END_CODES.NOT_ADMITTED
      });
    } else {
      decision = await queue.mark(event, attemptMark(n), {
        runId: followUpRunId(event.id, event.generation, n)
      });
    }
    const mark = decision.mark;
    if (!mark) return true;
    if (mark.lapsed) {
      await this._endCancelled(event, claim, mark.lapsed, null);
      return false;
    }
    const chat = await this.chats.getChat(event.chatId);
    if (!chat || String(chat.ownerId) !== String(event.ownerId)) {
      await this._endCancelled(event, claim, FOLLOWUP_END_CODES.CHAT_GONE, null);
      return false;
    }
    await this._retarget(event, mark.runId);
    const admitted = await this._admit(executor, event, claim, chat, mark.runId);
    return !admitted;
  }

  /** Point the chat claim the event holds at the attempt that runs (for the chat list). */
  async _retarget(event, runId) {
    try {
      const top = await this.claims.highest(event.chatId);
      if (top?.data?.eventKey !== event.key || top.data.ended) return;
      await this.claims.retarget(
        { chatId: event.chatId, key: top.key, runId: top.data.runId },
        runId
      );
    } catch (error) {
      logger.warn('The chat claim of a follow-up could not name its new attempt', {
        component: COMPONENT,
        error: error.code || error.message
      });
    }
  }

  /** End a pending follow-up cancelled, with the reason. */
  async _cancel(event, code) {
    const result = await this.queue.claim(event, {
      outcome: 'cancel',
      by: FOLLOWUP_ACTOR,
      reason: code
    });
    if (result.won) {
      logger.info('Follow-up cancelled by the server', { component: COMPONENT, reason: code });
    }
  }

  /** End a fired follow-up that could not start, and let go of its chat. */
  async _endCancelled(event, claim, code, runId) {
    await this.queue.markDone(claim, { endedAs: { state: 'cancelled', code } });
    recordChatEvent(FOLLOWUP_EVENT_TYPE, 'cancel');
    await this._endChatClaim(event, runId);
    logger.info('Follow-up ended without a run', { component: COMPONENT, reason: code });
  }

  async _endChatClaim(event, runId) {
    try {
      await this.claims.end(event.chatId, runId, { reason: 'settled', eventKey: event.key });
    } catch (error) {
      logger.warn('The chat claim of a follow-up could not be ended', {
        component: COMPONENT,
        error: error.code || error.message
      });
    }
  }
}

let source = null;

/** The source of this process (registered on the scheduler at boot). */
export function getFollowUpSource() {
  return source;
}

/** Register the source of this process (`scheduler/index.js`); tests pass their own. */
export function setFollowUpSource(next) {
  source = next;
}

/**
 * A follow-up was scheduled in this process: the source of this process
 * looks at it now, and the other workers are told, so the one that holds the
 * scheduler lock looks at it too.
 *
 * @param {Object} event
 */
export function noteFollowUpScheduled(event) {
  source?.note(event);
  announceEventWritten(event);
}

export default FollowUpSource;
