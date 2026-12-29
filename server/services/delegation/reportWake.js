// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reports of background sub-agents wake their parent chat (#3196, #3781): a
 * source of the scheduler (`scheduler/SchedulerService.js`), so only the
 * process that holds the scheduler lock starts wakes. Every step is decided
 * by a create-only write, so a second process or a restart neither loses a
 * report nor takes it into two runs.
 *
 * A background sub-agent that ends writes a `delegate.report` event to its
 * parent chat's queue (`childRun.js`). For a chat with pending reports:
 *
 * 1. The run id of the wake is derived from the oldest report pending as
 *    stored ({@link reportWakeRunId}). The chat's run claim is taken under it
 *    (`chatRunClaim.js`, create-only `<chatId>__<n+1>`): a chat with a run
 *    leaves the reports pending, and they wake it at a later look, after that
 *    run ended. Of two processes that saw the same reports, one creates the
 *    claim; the other fails at that create and starts nothing.
 * 2. The holder of the run claim checks the wake limits (`events/wakeLimits.js`);
 *    over them the reports end cancelled with the reason and the claim ends.
 * 3. It claims every report of the chat that is pending at that moment, each
 *    with the outcome `fire` and the run id of the wake (create-only per
 *    report). A report another run claimed first stays that run's. When it
 *    won none, the claim ends and nothing runs: no wake without a report.
 * 4. It admits the job under that run id (`RunExecutor.submit`, a run id that
 *    exists is one job), in the unattended pool, recipe source `event`, origin
 *    `child_report`. Once admitted, every claimed report gets its `done` mark.
 *
 * **Complete.** A `fire` claim without `done` older than {@link STALE_CLAIM_MS}
 * (its holder stopped, or the admission was refused) is admitted again under
 * the same run id by any process that holds the lock; the woken turn's start
 * mark makes sure only one job runs it (`followups/followUpTurn.js`). Past
 * {@link MAX_UNADMITTED_MS} the reports end cancelled and the chat is let go of.
 *
 * Reports that arrive together produce one wake, and the wakes of a chat run
 * one after the other: a report that arrives while a wake runs waits for it to
 * end and wakes the chat again.
 *
 * @module services/delegation/reportWake
 */
import logger from '../../utils/logger.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import { wakeLimitsOf } from '../run/events/wakeLimits.js';
import { AGENT_PAUSED } from '../agents/agentPause.js';
import { EventWakeSource, eventTurnJobSpec } from '../run/events/eventWakeSource.js';
import { announceEventWritten } from '../run/events/eventAnnounce.js';
import { resolve as resolveLimits } from '../run/limits.js';
import { chatJobs, chatOnRunService } from '../run/RunService.js';

const COMPONENT = 'ReportWake';

/** The type of a report event. */
export const REPORT_EVENT_TYPE = 'delegate.report';

/** The origin of a report event and of the run it wakes. */
export const REPORT_ORIGIN = 'child_report';

/** The id of the source on the scheduler. */
export const REPORT_WAKE_SOURCE_ID = 'sub-agent-reports';

/** Who the server's own decisions on a report are recorded as. */
export const REPORT_ACTOR = 'system:sub-agents';

/** How old a `fire` claim without `done` must be before another process admits it again. */
export const STALE_CLAIM_MS = 60_000;

/** How long a claimed report may stay without an admitted wake before it ends. */
export const MAX_UNADMITTED_MS = 60 * 60_000;

/** Why the server ended a report without a run. */
export const REPORT_END_CODES = Object.freeze({
  CHAT_GONE: 'REPORT_CHAT_GONE',
  UNAVAILABLE: 'REPORT_UNAVAILABLE',
  NOT_ADMITTED: 'REPORT_NOT_ADMITTED'
});

/** The prefix of the run ids of wakes. */
const RUN_ID_PREFIX = 'subagent-wake-';

/**
 * The run id of the wake a report starts: the same on every process.
 *
 * @param {Object} event - the oldest pending report of the chat
 * @returns {string}
 */
export function reportWakeRunId(event) {
  return `${RUN_ID_PREFIX}${event.id}.g${event.generation}`;
}

/**
 * Whether background sub-agents can run and wake their chat: the feature
 * `subAgents` is on, `platform.runs.subAgents.background` is on, and chat
 * turns run as jobs on the run service.
 *
 * @param {Object} [features]
 * @param {Object} [platform]
 * @returns {boolean}
 */
export function areBackgroundSubAgentsConfigured(features, platform) {
  if (!isFeatureEnabled('subAgents', features || {})) return false;
  if (resolveLimits('subAgent', null, null, { platform })?.background !== true) return false;
  return Boolean(chatJobs(platform) && chatOnRunService(platform));
}

/**
 * The spec a wake's job is submitted with.
 *
 * @param {Object} event - the report that names the job (its recipe's `eventId`)
 * @param {Object} chat - the parent chat
 * @param {string} runId
 * @returns {Object} for `RunExecutor.submit`
 */
export function reportWakeJobSpec(event, chat, runId) {
  return eventTurnJobSpec(event, chat, runId, { kind: 'chat', origin: REPORT_ORIGIN });
}

/**
 * Wake parent chats with the reports of their background sub-agents. One per
 * process; it acts only while its process holds the scheduler lock.
 */
export class ReportWakeSource extends EventWakeSource {
  /**
   * @param {Object} [deps] - see `EventWakeSource`
   */
  constructor(deps = {}) {
    super(REPORT_WAKE_SOURCE_ID, REPORT_EVENT_TYPE, deps);
    this._lost = deps.lost || null;
  }

  /**
   * The scheduler's rebuild (when this process takes the lock, and every 10
   * minutes): first the sub-agents that a restart ended are reported to
   * their chats (`lostSubAgents.js`), then the reports are listed again.
   */
  async rebuild(ctx) {
    await super.rebuild(ctx);
    if (!this.queue.available || !this.configured()) return;
    try {
      const lost = this._lost || (await import('./lostSubAgents.js')).reportLostSubAgents;
      await lost({ queue: this.queue, chats: this.chats });
    } catch (error) {
      logger.warn('The sub-agents that a restart ended could not be looked at', {
        component: COMPONENT,
        error: error.code || error.message
      });
    }
  }

  defaultConfigured(features, platform) {
    return areBackgroundSubAgentsConfigured(features, platform);
  }

  /**
   * Wake the chats that have reports, and admit again what was left.
   *
   * @param {{now: number}} ctx
   */
  async runDue({ now }) {
    if (!this.queue.available || !this.configured()) return;
    const listed = await this.entries();
    const chats = new Map();
    for (const entry of listed) {
      const list = chats.get(entry.event.chatId) || [];
      list.push(entry);
      chats.set(entry.event.chatId, list);
    }
    const kept = [];
    for (const [chatId, entries] of chats) {
      let keep = entries;
      try {
        keep = await this._chat(chatId, entries, now);
      } catch (error) {
        logger.warn('A sub-agent report could not wake its chat', {
          component: COMPONENT,
          error: error.code || error.message
        });
      }
      kept.push(...keep);
    }
    this._entries = kept;
  }

  /** The reports of one chat: the ones to look at again at the next tick. */
  async _chat(chatId, entries, now) {
    const pending = entries.filter(entry => entry.state === 'pending');
    const stale = entries.filter(
      entry =>
        entry.state === 'claimed' &&
        entry.claim?.outcome === 'fire' &&
        !entry.claim.done &&
        now - Date.parse(entry.claim.at) >= STALE_CLAIM_MS
    );
    const waiting = entries.filter(
      entry => entry.state === 'claimed' && !stale.includes(entry) && !entry.claim?.done
    );
    const keep = [...waiting];
    if (stale.length > 0) {
      const done = await this.complete(chatId, stale, now);
      if (!done) keep.push(...stale);
    }
    if (pending.length > 0) {
      const woke = await this.wake(chatId, pending);
      if (!woke) keep.push(...pending);
    }
    return keep;
  }

  /**
   * Wake a chat with its pending reports.
   *
   * @param {string} chatId
   * @param {Array<{event: Object}>} _pending - as last listed (the stored ones decide)
   * @returns {Promise<boolean>} whether the reports are settled (false: look again)
   */
  async wake(chatId, _pending) {
    const queue = this.queue;
    const platform = this.platform();
    // As stored now, not as last listed: a report another wake took is not ours to name.
    const current = await queue.entries(chatId, { state: 'pending', type: REPORT_EVENT_TYPE });
    if (current.length === 0) return true;
    const oldest = current[0].event;
    if (!chatJobs(platform) || !chatOnRunService(platform)) {
      await this._cancelAll(current, REPORT_END_CODES.UNAVAILABLE);
      return true;
    }
    const executor = await this.executor();
    if (!executor) return false;
    const chat = await this.chats.getChat(chatId);
    if (!chat || String(chat.ownerId) !== String(oldest.ownerId) || chat.temporary === true) {
      await this._cancelAll(current, REPORT_END_CODES.CHAT_GONE);
      return true;
    }
    // The agent of the chat is paused: the report stays in the chat, nothing wakes.
    const paused = await this.pauseRefusalOf(chat);
    if (paused) {
      if (paused.code !== AGENT_PAUSED) return false;
      await this._cancelAll(current, paused.code);
      return true;
    }
    const runId = reportWakeRunId(oldest);
    // Not tied to a report's event: the wake ends with its job (or its process).
    const claimed = await this.claims.claim({
      chatId,
      runId,
      ownerId: oldest.ownerId,
      origin: REPORT_ORIGIN
    });
    // The chat has a run: the reports wait for its end.
    if (!claimed.ok) return false;
    const generation = Math.max(...current.map(entry => entry.event.generation || 1));
    const wake = await this.wakes.admit(chatId, generation, wakeLimitsOf(platform), {
      ownerId: oldest.ownerId
    });
    if (!wake.ok) {
      await this._cancelAll(current, wake.code);
      await this._endChatClaim(chatId, runId);
      return true;
    }
    // Every report of the chat that is pending now, also one that arrived since.
    const fresh = await queue.entries(chatId, { state: 'pending', type: REPORT_EVENT_TYPE });
    const won = [];
    for (const { event } of fresh) {
      const result = await queue.claim(event, { outcome: 'fire', runId, by: REPORT_ACTOR });
      if (result.won) won.push({ event, claim: result.claim });
    }
    if (won.length === 0) {
      // Another run took them: no wake without a report.
      await this._endChatClaim(chatId, runId);
      return true;
    }
    await this._admit(executor, won, chat, runId);
    return true;
  }

  /**
   * Admit the wake's job and mark its reports done once it is admitted. A
   * refusal leaves the claims without `done`; the completer takes it from there.
   */
  async _admit(executor, won, chat, runId) {
    try {
      await executor.submit(reportWakeJobSpec(won[0].event, chat, runId), { poke: true });
    } catch (error) {
      logger.warn('The wake of a sub-agent report was not admitted; it is tried again', {
        component: COMPONENT,
        runId,
        error: error.code || error.message
      });
      return false;
    }
    for (const { claim } of won) await this.queue.markDone(claim, { runId });
    logger.info('Sub-agent reports woke their chat', {
      component: COMPONENT,
      runId,
      reports: won.length
    });
    return true;
  }

  /**
   * Admit again the wake of reports whose holder did not mark them done.
   *
   * @returns {Promise<boolean>} whether they are settled
   */
  async complete(chatId, stale, now) {
    const byRun = new Map();
    for (const entry of stale) {
      const claim = await this.queue.readClaim(entry.event);
      if (!claim || claim.outcome !== 'fire' || claim.done || !claim.runId) continue;
      const list = byRun.get(claim.runId) || [];
      list.push({ event: entry.event, claim });
      byRun.set(claim.runId, list);
    }
    let settled = true;
    for (const [runId, won] of byRun) {
      const chat = await this.chats.getChat(chatId);
      const first = won[0];
      if (!chat || String(chat.ownerId) !== String(first.event.ownerId)) {
        await this._endClaimed(won, REPORT_END_CODES.CHAT_GONE, chatId, runId);
        continue;
      }
      if (now - Date.parse(first.claim.at) > MAX_UNADMITTED_MS) {
        await this._endClaimed(won, REPORT_END_CODES.NOT_ADMITTED, chatId, runId);
        continue;
      }
      const executor = await this.executor();
      if (!executor || !(await this._admit(executor, won, chat, runId))) settled = false;
    }
    return settled;
  }

  /** End pending reports cancelled, with the reason. */
  async _cancelAll(pending, code) {
    for (const { event } of pending) {
      await this.queue.claim(event, { outcome: 'cancel', by: REPORT_ACTOR, reason: code });
    }
    logger.info('Sub-agent reports ended without a wake', { component: COMPONENT, reason: code });
  }

  /** End claimed reports that could not start, and let go of their chat. */
  async _endClaimed(won, code, chatId, runId) {
    for (const { claim } of won) {
      await this.queue.markDone(claim, { endedAs: { state: 'cancelled', code } });
    }
    await this._endChatClaim(chatId, runId);
    logger.info('Sub-agent reports ended without a run', { component: COMPONENT, reason: code });
  }

  async _endChatClaim(chatId, runId) {
    try {
      await this.claims.end(chatId, runId, { reason: 'settled' });
    } catch (error) {
      logger.warn('The chat claim of a sub-agent wake could not be ended', {
        component: COMPONENT,
        error: error.code || error.message
      });
    }
  }
}

let source = null;

/** The source of this process (registered on the scheduler at boot). */
export function getReportWakeSource() {
  return source;
}

/** Register the source of this process (`scheduler/index.js`); tests pass their own. */
export function setReportWakeSource(next) {
  source = next;
}

/**
 * A report was written in this process: the source of this process looks at
 * it now, and the other workers are told, so the one that holds the
 * scheduler lock looks at it too.
 *
 * @param {Object} event
 */
export function noteReportWritten(event) {
  source?.note(event);
  announceEventWritten(event);
}

export default ReportWakeSource;
