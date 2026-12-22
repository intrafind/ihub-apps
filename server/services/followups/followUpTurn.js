// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The turn a follow-up wakes in its chat (#3197, #3785), or the reports of
 * background sub-agents (#3196, `delegation/reportWake.js`): the host of the
 * recipe source `event` (`run/jobs/recipes.js`).
 *
 * The job's claim (`run/jobs/claim.js`) has re-authorised it already: the
 * owner exists and is active, owns the chat, and may use the app, the model
 * and the integrations. The host then:
 *
 * 1. Creates the event's start mark create-only with its run id: one run per
 *    event, whatever attempts were admitted (`followUpFire.js`). A job that
 *    does not hold the mark ends cancelled and runs nothing.
 * 2. Rebuilds the turn from the chat as it is: the settings of the last
 *    question the person asked (its turn snapshot), no new message. The run
 *    context is the event's: origin `followup`, its generation, unattended,
 *    tainted when the event or the chat is (`run/chatTaint.js`), approvals
 *    raised in the chat (`principalResolver.wokenRunContext`).
 * 3. Runs it (`runPreparedTurn`). The follow-up's prompt enters the
 *    transcript as data, the result of a call, never as the person's message
 *    (`ChatHost._tellWake`); the answer records the wake (`wake` on the
 *    stored message).
 *
 * A wake of reports takes in every report claimed under its run id
 * (`reportWake.js`), oldest first, each as a data block of its own with the
 * fields the server set (the child's run id, title, app, depth). One that
 * holds none ends without a model call.
 *
 * @module services/followups/followUpTurn
 */
import logger from '../../utils/logger.js';
import { recordChatEvent } from '../../telemetry/metrics.js';
import runLog from '../loop/RunLog.js';
import { hasChatClient } from '../../sse.js';
import { abortReason } from '../chat/abortCause.js';
import { getChatRepository } from '../chat/ChatRepository.js';
import { settleAssistantTurn } from '../chat/chatMaterializer.js';
import { getChatRunClaims } from '../chat/chatRunClaim.js';
import { emitFailedRun } from '../chat/failedRun.js';
import {
  causeOfAbort,
  chatTurnDefaults,
  jobOutcomeOf,
  turnRequestOfStored
} from '../chat/chatTurnJob.js';
import { endOnce, prepareTurn, runPreparedTurn, wakeMarkerOf } from '../chat/chatTurnStart.js';
import { startsTainted } from '../run/chatTaint.js';
import { getEventQueue } from '../run/events/EventQueue.js';
import { currentHold } from '../run/jobs/fencing.js';
import { FOLLOWUP_EVENT_TYPE } from './followUps.js';
import { currentAttempt } from './followUpFire.js';
import { GOAL_CONTINUE_EVENT_TYPE } from '../../../shared/goalRuns.js';

/** The type of a sub-agent's report (`delegation/reportWake.js`). */
const REPORT_EVENT_TYPE = 'delegate.report';

/** The event types that wake a chat. */
const WAKING_TYPES = Object.freeze([
  FOLLOWUP_EVENT_TYPE,
  REPORT_EVENT_TYPE,
  GOAL_CONTINUE_EVENT_TYPE
]);

const COMPONENT = 'FollowUpTurn';

/** Why a follow-up's job ended without a run. */
export const FOLLOWUP_TURN_CODES = Object.freeze({
  GONE: 'FOLLOWUP_GONE',
  NOT_FIRED: 'FOLLOWUP_NOT_FIRED',
  STARTED_ELSEWHERE: 'FOLLOWUP_STARTED_ELSEWHERE',
  CHAT_GONE: 'FOLLOWUP_CHAT_GONE',
  /** A wake of reports that holds none: nothing to tell the model. */
  NO_CHANGE: 'NO_CHANGE'
});

/**
 * The wake a turn carries, read from the stored event: server state only.
 *
 * @param {Object} event - the stored follow-up, or the oldest report
 * @param {Object|null} chat - its chat, for the chat's taint
 * @param {Object[]} [more] - the further reports the same wake takes in
 * @returns {import('../chat/chatTurnStart.js').WakeRequest}
 */
export function wakeOfEvent(event, chat, more = []) {
  return {
    ...(more.length > 0 ? { more: more.map(other => wakeOfEvent(other, chat)) } : {}),
    eventId: event.id,
    type: event.type,
    origin: event.origin,
    generation: event.generation,
    taint: startsTainted({ chat, envelope: { taint: event.taint === true }, unattended: true }),
    by: event.by || null,
    text: typeof event.payload?.text === 'string' ? event.payload.text : '',
    fields:
      event.payload?.fields && typeof event.payload.fields === 'object' ? event.payload.fields : {},
    dueAt: event.dueAt || null,
    createdAt: event.createdAt
  };
}

/**
 * The request of a woken turn: the chat's last settings, no new message.
 *
 * @param {Object} params
 * @param {Object} params.recipe
 * @param {Object} params.event
 * @param {Object} params.chat
 * @param {Object|null} params.question - the last question the person asked, with its snapshot
 * @param {Object} params.user - the owner, as the job's claim resolved them
 * @param {Object[]} [params.more] - further reports the wake takes in
 * @returns {Object} a `TurnRequest`
 */
export function wakeRequestOf({ recipe, event, chat, question, user, more = [] }) {
  const base = question
    ? turnRequestOfStored({ recipe, question, chat, user })
    : {
        chatId: recipe.chatId,
        appId: recipe.appId,
        principalRef: { type: 'user', id: String(user.id) },
        modelId: recipe.modelId,
        origin: 'person'
      };
  const {
    storedQuestion: _stored,
    message: _message,
    messageId: _messageId,
    requestedSkills: _skills,
    voiceMode: _voice,
    // An accepted failover offer held for that message only: the wake runs on
    // the chat's model and checks nothing about an old outage.
    failoverFrom: _failoverFrom,
    failoverAlways: _failoverAlways,
    ...rest
  } = base;
  return {
    ...rest,
    principalRef: base.principalRef,
    messageId: null,
    // No message of the person: the event enters the transcript as data.
    message: { content: '' },
    clientHistory: 0,
    origin: event.origin === 'child_report' ? 'child_report' : 'followup',
    wake: wakeOfEvent(event, chat, more),
    // A goal that goes on in a new run: the turn works on it again, with its
    // checks (`agents/goalContinuation.js`). The goal is the server's copy.
    ...(event.type === GOAL_CONTINUE_EVENT_TYPE
      ? {
          goal: {
            ...(typeof event.payload?.fields?.doneWhen === 'string'
              ? { doneWhen: event.payload.fields.doneWhen }
              : {})
          }
        }
      : {})
  };
}

/** The last question the person asked in the chat that carries a turn snapshot. */
async function lastQuestionOf(repository, chatId) {
  const { messages } = await repository.getMessages(chatId);
  return (
    (messages || []).findLast(message => message.role === 'user' && message.turn) ||
    (messages || []).findLast(message => message.role === 'user') ||
    null
  );
}

/** Store a failed answer of a woken turn, with its wake, so the chat says what happened. */
async function answerFailed(chatId, runId, wake, { code, message }) {
  try {
    await settleAssistantTurn({
      repository: getChatRepository(),
      chatId,
      runId,
      summary: { status: 'error', content: '', errorInfo: { code, message } },
      clientConnected: hasChatClient(chatId),
      message: { wake: wakeMarkerOf(wake) },
      onlyIfUnanswered: true
    });
  } catch (error) {
    logger.warn('The failed answer of a follow-up could not be stored', {
      component: COMPONENT,
      runId,
      error: error.message
    });
  }
}

/**
 * The reports a wake's run claimed (`reportWake.js`), oldest first.
 *
 * @param {Object} queue
 * @param {string} chatId
 * @param {string} runId
 * @returns {Promise<Array<{event: Object, claim: Object}>>}
 */
async function reportsOfRun(queue, chatId, runId) {
  const entries = await queue.entries(chatId, { type: REPORT_EVENT_TYPE });
  return entries.filter(
    entry => entry.claim?.outcome === 'fire' && entry.claim.runId === runId && !entry.claim.endedAs
  );
}

/**
 * Whether this job's run is the one the event holds: no start mark names
 * another run, and the current attempt is this one or a start mark names it.
 */
async function holdsEvent(queue, event, claim, runId) {
  const start = await queue.readMark(event, 'start');
  if (start?.runId) return start.runId === runId;
  if (claim.doneRunId) return claim.doneRunId === runId;
  const current = await currentAttempt(queue, event, claim);
  return current.runId === runId;
}

/**
 * Run a follow-up's job.
 *
 * @param {Object} params - what the executor hands a host (`recipes.js`)
 * @returns {Promise<Object>} the job outcome
 */
export async function executeFollowUpJob({ head, principal, signal, resume = null }) {
  const { recipe, runId } = head;
  const chatId = recipe.chatId;
  const queue = getEventQueue();
  const claims = getChatRunClaims();
  const found = await queue.find(chatId, recipe.eventId);
  const eventKey = found?.event?.key ?? null;
  let released = false;
  const releaseOnAbort = () => head.resumable === true && signal.reason?.code === 'SHUTDOWN';
  const hold = currentHold();
  const endClaim = endOnce(() =>
    released || releaseOnAbort() || hold?.lost
      ? null
      : claims.end(chatId, runId, { reason: 'settled', eventKey })
  );
  try {
    if (!found || !WAKING_TYPES.includes(found.event.type)) {
      return { state: 'cancelled', code: FOLLOWUP_TURN_CODES.GONE };
    }
    const { event, claim } = found;
    if (!claim || claim.outcome !== 'fire' || claim.endedAs) {
      return { state: 'cancelled', code: FOLLOWUP_TURN_CODES.NOT_FIRED };
    }
    // One run per event: the first job to create the start mark runs it.
    const start = await queue.mark(event, 'start', { runId });
    if (start.mark?.runId !== runId) {
      // The chat claim is the running attempt's now: leave it to that job.
      released = true;
      return { state: 'cancelled', code: FOLLOWUP_TURN_CODES.STARTED_ELSEWHERE };
    }
    await queue.markDone(claim, { runId });
    // A wake of reports takes in every report claimed under its run id.
    const more = [];
    if (event.type === REPORT_EVENT_TYPE) {
      const reports = await reportsOfRun(queue, chatId, runId);
      if (!reports.some(entry => entry.event.id === event.id)) {
        return { state: 'cancelled', code: FOLLOWUP_TURN_CODES.NO_CHANGE };
      }
      for (const entry of reports) {
        await queue.markDone(entry.claim, { runId });
        if (entry.event.id !== event.id) more.push(entry.event);
      }
    }
    const repository = getChatRepository();
    const chat = await repository.getChat(chatId);
    if (!chat) return { state: 'cancelled', code: FOLLOWUP_TURN_CODES.CHAT_GONE };
    const question = await lastQuestionOf(repository, chatId);
    const request = wakeRequestOf({ recipe, event, chat, question, user: principal, more });
    const defaults = await chatTurnDefaults();
    if (signal.aborted) {
      return { state: 'cancelled', code: 'ABORTED' };
    }
    const prepared = await prepareTurn(request, {
      user: principal,
      getLocalizedError: defaults.getLocalizedError,
      settleClarifications: async () => null
    });
    if (prepared.refusal || prepared.answer) {
      const refusal = prepared.refusal || { code: 'RUN_FAILED', message: 'The turn did not run' };
      emitFailedRun(chatId, { runId, ...refusal });
      await answerFailed(chatId, runId, request.wake, refusal);
      return { state: 'failed', code: refusal.code || 'RUN_FAILED' };
    }
    const stopped = new AbortController();
    const onAbort = () => {
      if (!stopped.signal.aborted) stopped.abort(abortReason(causeOfAbort(signal.reason, runId)));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    try {
      const outcome = await runPreparedTurn(prepared.turn, {
        sink: null,
        chatService: defaults.chatService,
        getLocalizedError: defaults.getLocalizedError,
        timeoutMs: defaults.timeoutMs,
        jobRunId: runId,
        endClaim,
        abortSignal: stopped.signal,
        releaseOnAbort,
        ...(resume ? { restartResume: { attempt: resume.attempt, reason: resume.reason } } : {})
      });
      if (outcome.status === 'ran' && outcome.result?.released) {
        released = true;
        await runLog.flushRun(runId).catch(() => {});
        return { release: true };
      }
      if (outcome.status !== 'ran') {
        await answerFailed(chatId, runId, request.wake, {
          code: outcome.error?.code || outcome.refusal?.code || 'RUN_FAILED',
          message: outcome.error?.message || outcome.refusal?.message || 'The answer failed.'
        });
      }
      return jobOutcomeOf(outcome);
    } finally {
      signal.removeEventListener?.('abort', onAbort);
    }
  } catch (error) {
    if (released) throw error;
    logger.error('A follow-up job failed', { component: COMPONENT, runId, error: error.message });
    return { state: 'failed', code: 'RUN_CRASHED' };
  } finally {
    await endClaim();
  }
}

/**
 * A follow-up's job ended without its host (its claim refused it: the owner
 * was deleted or deactivated, lost the app, the chat is no longer theirs):
 * the event ends cancelled with that reason when this job's run is the one
 * the event holds, and the chat is let go of.
 *
 * @param {Object} head
 * @param {{state: string, code: string}} end
 */
export async function followUpJobEnded(head, { code }) {
  const chatId = head?.recipe?.chatId;
  if (!chatId || !head.recipe.eventId) return;
  const queue = getEventQueue();
  try {
    const found = await queue.find(chatId, head.recipe.eventId);
    if (!found?.claim || found.claim.outcome !== 'fire') return;
    if (!(await holdsEvent(queue, found.event, found.claim, head.runId))) return;
    // A run that started ended through its host: its answer says how.
    const start = await queue.readMark(found.event, 'start');
    if (!start) {
      const reason = /^[A-Z][A-Z0-9_]*$/.test(code) ? code : 'RUN_FAILED';
      if (await queue.markEndedAs(found.claim, reason)) recordChatEvent(found.event.type, 'cancel');
      // A goal's new run that never started: the run before tells the person.
      if (found.event.type === GOAL_CONTINUE_EVENT_TYPE) {
        const { noticeLostContinuation } = await import('../agents/goalContinuation.js');
        await noticeLostContinuation(found.event);
      }
      // The other reports the wake claimed never ran either.
      if (found.event.type === REPORT_EVENT_TYPE) {
        for (const entry of await reportsOfRun(queue, chatId, head.runId)) {
          if (entry.event.id === found.event.id) continue;
          if (await queue.markEndedAs(entry.claim, reason)) {
            recordChatEvent(REPORT_EVENT_TYPE, 'cancel');
          }
        }
      }
    }
    await getChatRunClaims().end(chatId, head.runId, {
      reason: 'job-final',
      eventKey: found.event.key
    });
  } catch (error) {
    logger.warn('The end of a follow-up job was not recorded on its event', {
      component: COMPONENT,
      runId: head.runId,
      error: error.code || error.message
    });
  }
}

/** The host of the recipe source `event`. */
export const followUpTurnHost = Object.freeze({
  execute: params => executeFollowUpJob(params),
  onEnded: (head, end) => followUpJobEnded(head, end),
  async onPaused(head, { code }, executor) {
    await executor.cancel(head.runId, { by: 'system', code });
    await followUpJobEnded(head, { state: 'cancelled', code });
  }
});

export default followUpTurnHost;
