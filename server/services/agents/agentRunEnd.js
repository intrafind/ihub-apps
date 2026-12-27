// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How a run of an agent ends (feature `agents`).
 *
 * Every run of an agent ends in one of four end states: `done`, `no_change`,
 * `blocked` or `needs_attention`. The model names it with the tool
 * `finish_run`; when it does not, the server decides from how the run ended
 * ({@link fallbackEnd}). The end is written to the agent's chat index (what
 * the feed and the next chat read) and, when the model named it, onto the
 * stored answer (`agentRun`).
 *
 * `blocked` and `needs_attention` carry a reason code and the action the user
 * is expected to take, and tell the user with a notice in the app;
 * `no_change` tells nobody.
 *
 * A call of `finish_run` is kept in this process until the answer of its run
 * is stored: the tool runs in the process of the run, and so does the
 * materializer.
 *
 * @module services/agents/agentRunEnd
 */
import logger from '../../utils/logger.js';
import {
  AGENT_END_STATES,
  agentOfChat,
  getAgentChatIndex,
  normalizeOpenItems
} from './agentChats.js';
import { chatTextOf, getAgentChatTextIndex } from './chatSearch.js';
import { AGENT_ATTENTION_REASONS } from './agentToolIds.js';
import { chatIsTainted } from '../run/chatTaint.js';
import { END_ACTIONS, END_RESULTS } from './endTexts.js';

const COMPONENT = 'AgentRunEnd';

/** End states that tell the user with a notice. */
export const NOTIFYING_END_STATES = Object.freeze(['blocked', 'needs_attention']);

/** Characters of a result. */
const RESULT_CHARS = 1000;

/** Characters of an expected action. */
const ACTION_CHARS = 300;

/** Runs that named their end, by run id; taken when the answer is stored. */
const pending = new Map();

/** At most this many pending ends; the oldest go first. */
const MAX_PENDING = 1000;

/** Plain text of at most `max` characters, without control characters. */
function plain(value, max) {
  if (typeof value !== 'string') return '';

  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);
}

/**
 * The end of a run as the model named it, checked; or why it was refused.
 *
 * @param {Object} params - The arguments of `finish_run`.
 * @returns {{ok: true, end: Object} | {ok: false, message: string}}
 */
export function normalizeEnd(params = {}) {
  const endState = params.endState;
  if (!AGENT_END_STATES.includes(endState)) {
    return { ok: false, message: `endState must be one of ${AGENT_END_STATES.join(', ')}.` };
  }
  const result = plain(params.result, RESULT_CHARS);
  if (!result) return { ok: false, message: 'result must say what the run achieved or found.' };
  const end = { endState, result, open: normalizeOpenItems(params.open) };
  if (NOTIFYING_END_STATES.includes(endState)) {
    const reason = AGENT_ATTENTION_REASONS.includes(params.reason) ? params.reason : null;
    const action = plain(params.action, ACTION_CHARS);
    if (!reason || !action) {
      return {
        ok: false,
        message: `For ${endState} give reason (${AGENT_ATTENTION_REASONS.join(', ')}) and action, what the user should do.`
      };
    }
    end.reason = reason;
    end.action = action;
  }
  return { ok: true, end };
}

/**
 * Keep the end a run named, until its answer is stored. A later call of the
 * same run replaces it.
 *
 * @param {string} runId
 * @param {Object} end - From {@link normalizeEnd}.
 */
export function rememberRunEnd(runId, end) {
  if (typeof runId !== 'string' || !runId) return;
  pending.delete(runId);
  pending.set(runId, end);
  while (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value);
}

/** The end a run named, without taking it. */
export function peekRunEnd(runId) {
  return pending.get(runId) || null;
}

/** The end a run named, taken: a second call answers null. */
export function takeRunEnd(runId) {
  const end = pending.get(runId) || null;
  pending.delete(runId);
  return end;
}

/**
 * The end of a run that named none, from how it ended. A run the person
 * stopped has none: it is not the agent's end.
 *
 * @param {Object} params
 * @param {string} [params.status] - `success`, `error`, `aborted`, `paused`, …
 * @param {string} [params.content] - The answer.
 * @returns {Object|null}
 */
export function fallbackEnd({ status, content } = {}) {
  if (status === 'aborted') return null;
  if (status === 'error') {
    return {
      endState: 'needs_attention',
      result: END_RESULTS.run_failed,
      open: [],
      reason: 'tool_failed',
      action: END_ACTIONS.send_task_again,
      fallback: true
    };
  }
  if (status === 'paused') {
    return {
      endState: 'needs_attention',
      result: END_RESULTS.run_waits,
      open: [],
      reason: 'needs_input',
      action: END_ACTIONS.answer_in_chat,
      fallback: true
    };
  }
  const answer = plain(content, RESULT_CHARS).replace(/\s+/g, ' ');
  return { endState: 'done', result: answer || END_RESULTS.run_ended, open: [], fallback: true };
}

/**
 * A turn of an agent chat starts: how the last one ended no longer says how
 * the chat stands, so a chat that works is not shown as done. Never throws.
 *
 * @param {Object} chat - The chat as stored.
 * @param {Object} [deps] - `index` (tests).
 * @returns {Promise<void>}
 */
export async function noteAgentRunStarted(chat, deps = {}) {
  const agent = agentOfChat(chat);
  if (!agent) return;
  try {
    const index = deps.index || getAgentChatIndex();
    const entry = await index.get(agent.id, chat.id);
    if (!entry?.endState) return;
    await index.upsert(agent.id, chat.id, {
      endState: null,
      reason: null,
      action: null,
      continues: false
    });
  } catch (error) {
    logger.warn('The start of an agent run was not recorded', {
      component: COMPONENT,
      agentId: agent.id,
      error: error.message
    });
  }
}

/** The text of the notice of an end that tells the user. */
function noticeText(end, agentName) {
  const name = agentName ? `${agentName}: ` : '';
  const what = end.endState === 'blocked' ? 'is blocked' : 'needs your attention';
  return `${name}${what}. ${end.action}`.slice(0, 300);
}

/**
 * Record how a run of an agent chat ended: in the chat index, in the text the
 * search reads, and, for `blocked` and `needs_attention`, as a notice to the
 * user. Never throws: the answer is stored already.
 *
 * @param {Object} params
 * @param {Object} params.chat - The chat as stored after the run.
 * @param {string} params.runId
 * @param {string} [params.status]
 * @param {string} [params.content]
 * @param {Object} [params.repository] - The chat store, for the transcript.
 * @param {boolean} [params.watched] - Whether the user watched the turn: no notice then.
 * @param {boolean} [params.tainted] - Whether the run read untrusted content.
 * @param {Object} [deps] - `index`, `textIndex`, `queue`, `agentName` (tests).
 * @returns {Promise<Object|null>} The end recorded, or null.
 */
export async function settleAgentRun(
  { chat, runId, status, content, repository, watched = false, tainted = false, personId = null },
  deps = {}
) {
  const agent = agentOfChat(chat);
  if (!agent) return null;
  // A run that paused waits for the person, whatever end it named before.
  const named = takeRunEnd(runId);
  const end = (status !== 'paused' && named) || fallbackEnd({ status, content });
  const now = new Date().toISOString();
  try {
    await (deps.index || getAgentChatIndex()).upsert(agent.id, chat.id, {
      ownerId: chat.ownerId,
      kind: agent.kind,
      title: chat.title || '',
      agentVersion: agent.version,
      activityAt: chat.lastMessageAt || now,
      tainted: tainted === true || chatIsTainted(chat),
      ...(end
        ? {
            endState: end.endState,
            result: end.result,
            openItems: end.open,
            endedAt: now,
            reason: end.reason ?? null,
            action: end.action ?? null,
            continues: end.continues === true
          }
        : {})
    });
  } catch (error) {
    logger.warn('The end of an agent run was not recorded', {
      component: COMPONENT,
      agentId: agent.id,
      error: error.message
    });
  }
  try {
    const transcript = repository ? await repository.getMessages(chat.id) : null;
    if (transcript) {
      await (deps.textIndex || getAgentChatTextIndex()).put(agent.id, chat.id, {
        ownerId: chat.ownerId,
        title: chat.title || '',
        kind: agent.kind,
        text: chatTextOf(transcript.messages),
        activityAt: chat.lastMessageAt || now
      });
    }
  } catch (error) {
    logger.warn('The words of an agent chat were not indexed', {
      component: COMPONENT,
      agentId: agent.id,
      error: error.message
    });
  }
  // An end the agent named itself; one that only says the run failed or waits
  // is known from the run (`agentHealth.js`).
  if (named && end === named && !watched && end.continues !== true) {
    const { noteAgentEnd } = await import('./agentHealth.js');
    await noteAgentEnd({
      agentId: agent.id,
      runId,
      end,
      personId: personId || (chat.identityMode === 'pseudonymized' ? null : chat.ownerId)
    });
  }
  // A turn the user watched needs no notice: they saw how it ended. A goal
  // that goes on in a new run needs none yet: that run's end tells them.
  if (end && !watched && end.continues !== true && NOTIFYING_END_STATES.includes(end.endState)) {
    await notifyEnd({ chat, runId, end, tainted, personId, agentName: deps.agentName }, deps).catch(
      error =>
        logger.warn('The notice of an agent run was not sent', {
          component: COMPONENT,
          agentId: agent.id,
          error: error.message
        })
    );
  }
  return end;
}

/**
 * Tell the user about a run that ended blocked or needing attention. The
 * limits of `notify_user` hold here too: one notice per run, and none past
 * the cap of unseen notices. A tainted run's notice is marked tainted.
 */
async function notifyEnd({ chat, runId, end, tainted, personId, agentName }, deps) {
  const { getEventQueue } = await import('../run/events/EventQueue.js');
  const { NOTICE_EVENT_TYPE, MAX_UNSEEN_NOTICES } = await import('../followups/notifyUser.js');
  const queue = deps.queue || getEventQueue();
  if (queue.available === false) return;
  if (runId && typeof queue.entries === 'function') {
    const ofThisRun = await queue.entries(chat.id, { type: NOTICE_EVENT_TYPE });
    if (ofThisRun.some(entry => entry.event?.runId === String(runId))) return;
  }
  if (typeof queue.pendingOfOwner === 'function') {
    const unseen = await queue.pendingOfOwner(chat.ownerId, { type: NOTICE_EVENT_TYPE });
    if (unseen.length >= MAX_UNSEEN_NOTICES) return;
  }
  let name = agentName;
  if (name === undefined) {
    const { getAgentRepository } = await import('./AgentRepository.js');
    name = (
      await getAgentRepository()
        .get(chat.agent.id)
        .catch(() => null)
    )?.content?.name;
  }
  const text = noticeText(end, name);
  const event = await queue.create({
    chatId: chat.id,
    ownerId: chat.ownerId,
    type: NOTICE_EVENT_TYPE,
    origin: 'followup',
    by: chat.ownerId,
    taint: tainted === true,
    ...(runId ? { runId: String(runId) } : {}),
    payload: {
      text,
      appId: String(chat.appId || chat.agent.id),
      agentId: chat.agent.id,
      endState: end.endState,
      reason: end.reason
    }
  });
  // The notification center keeps it too, while the feature is on, as it does
  // a notice of `notify_user`.
  // Filed under the person, who reads it by their user id; the chat's owner
  // can be a pseudonym of them, which only the queue event knows.
  const recipient = personId || (chat.identityMode === 'pseudonymized' ? null : chat.ownerId);
  if (!recipient) return;
  const { notifyNotice } = await import('../notifications/producers.js');
  await notifyNotice(
    {
      ownerId: String(recipient),
      queueOwnerId: chat.ownerId,
      chatId: chat.id,
      agentId: chat.agent.id,
      runId: runId ? String(runId) : `end:${event?.id ?? chat.id}`,
      text,
      noticeId: event?.id ? String(event.id) : null
    },
    deps.notificationDeps
  );
}

/** What the person is asked to do when a goal could not go on in a new run. */
export const LOST_CONTINUATION_ACTION =
  'The agent could not go on in a new run. Read what is still open and send the goal again to go on.';

/**
 * A goal that was to go on in a new run does not: its hand-over could not be
 * written, or the new run was cancelled before it started. The run's end
 * then tells the person after all. Still pending (the answer is not stored
 * yet), the end loses its `continues` and the materializer notifies as for
 * any other end; settled already, the chat's entry stops saying the agent
 * goes on and the notice is sent here. One notice per run either way.
 * Never throws.
 *
 * @param {Object} params
 * @param {string} params.chatId
 * @param {string|null} [params.runId] - the run that reached the limit
 * @param {string} [params.reason] - the limit's code, as the run's end had it
 * @param {Object} [deps] - `repository`, `index`, `queue`, `agentName` (tests)
 * @returns {Promise<'pending'|'notified'|null>}
 */
export async function withdrawContinuation({ chatId, runId = null, reason }, deps = {}) {
  const key = runId ? String(runId) : null;
  const waiting = key ? pending.get(key) : null;
  if (waiting?.continues) {
    delete waiting.continues;
    waiting.action = LOST_CONTINUATION_ACTION;
    return 'pending';
  }
  try {
    let repository = deps.repository;
    if (!repository) {
      const { getChatRepository } = await import('../chat/ChatRepository.js');
      repository = getChatRepository();
    }
    const chat = chatId ? await repository.getChat(chatId) : null;
    const agent = agentOfChat(chat);
    if (!agent) return null;
    const index = deps.index || getAgentChatIndex();
    const entry = await index.get(agent.id, chat.id);
    // Only the entry of a run that was to go on: a newer end stands.
    if (!entry?.continues) return null;
    const end = {
      endState: 'needs_attention',
      reason: reason || entry.reason || 'limit_reached',
      action: LOST_CONTINUATION_ACTION
    };
    await index.upsert(agent.id, chat.id, {
      continues: false,
      action: end.action,
      activityAt: entry.activityAt
    });
    await notifyEnd({ chat, runId: key, end, tainted: false, agentName: deps.agentName }, deps);
    return 'notified';
  } catch (error) {
    logger.warn('A goal that could not go on was not reported', {
      component: COMPONENT,
      error: error.message
    });
    return null;
  }
}

/** Forget every pending end (tests). */
export function resetRunEnds() {
  pending.clear();
}
