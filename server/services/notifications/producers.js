// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the parts of iHub tell a person through the notification center: one
 * function per producer, each building the fields `notify()` takes. The
 * producers call these and never write a notification themselves, so the
 * texts, links and dedupe keys of one kind live in one place.
 *
 * Every function here returns what `notify()` returned and never throws.
 *
 * @module services/notifications/producers
 */
import { notify, MAX_PARAM_LENGTH } from './notify.js';

/** The end states of a scheduled run that become a notification. */
const TASK_RUN_KINDS = { succeeded: 'run.finished', failed: 'run.failed' };

function short(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length > MAX_PARAM_LENGTH ? `${text.slice(0, MAX_PARAM_LENGTH - 1)}…` : text;
}

function chatLink(appId, chatId) {
  return appId && chatId
    ? `/apps/${encodeURIComponent(appId)}/c/${encodeURIComponent(chatId)}`
    : null;
}

/**
 * The runs a task write added to its unseen runs (the task's own rule, its
 * `notify` setting, already decided that the owner should hear of them).
 *
 * @param {Object|null} before - the task as it was
 * @param {Object|null} after - the task as stored
 * @returns {Object[]}
 */
export function newUnseenRuns(before, after) {
  const listOf = task => (Array.isArray(task?.unseenRuns) ? task.unseenRuns : []);
  const keyOf = entry => `${entry?.id}:${entry?.status}`;
  const known = new Set(listOf(before).map(keyOf));
  return listOf(after).filter(entry => entry?.id && !known.has(keyOf(entry)));
}

/**
 * A scheduled run ended that its owner did not watch. A run that waits for an
 * approval is not one: the bell shows it live as waiting, from the runs.
 *
 * @param {Object} task
 * @param {{id: string, status: string, chatId?: string|null}} run
 * @param {Object} [deps] - `notify()`'s deps (tests)
 */
export async function notifyTaskRunEnded(task, run, deps) {
  const kind = TASK_RUN_KINDS[run?.status];
  if (!kind || !task?.ownerId) return { created: false, reason: 'ignored' };
  const taskName = short(task.name) || task.id;
  const failed = kind === 'run.failed';
  return notify(
    {
      ownerId: task.ownerId,
      kind,
      textKey: failed ? 'notifications.taskRun.failed' : 'notifications.taskRun.finished',
      params: { taskName, taskId: task.id },
      fallback: failed ? `"${taskName}" failed` : `"${taskName}" finished`,
      link: chatLink(task.appId, run.chatId) || `/scheduled/${encodeURIComponent(task.id)}`,
      source: { type: 'task', id: task.id },
      groupKey: `task:${task.id}`,
      dedupeKey: `task-run:${run.id}:${run.status}`
    },
    deps
  );
}

/**
 * Tell the owner of a task about the runs a write of the task added to its
 * unseen runs. Fire and forget: the write is already stored.
 *
 * @param {Object|null} before
 * @param {Object|null} after
 * @param {Object} [deps]
 * @returns {Promise<Object[]>}
 */
export function notifyNewTaskRuns(before, after, deps) {
  const runs = newUnseenRuns(before, after);
  return Promise.all(runs.map(run => notifyTaskRunEnded(after, run, deps)));
}

/**
 * A run a follow-up woke told the chat's owner something (`notify_user`).
 * The model's text goes into `modelText` only.
 *
 * @param {Object} params
 * @param {string} params.ownerId
 * @param {string} params.chatId
 * @param {string|null} [params.appId]
 * @param {string} params.runId
 * @param {string} params.text - plain text, already checked by `notify_user`
 * @param {Object} [deps]
 */
export function notifyNotice({ ownerId, chatId, appId, runId, text }, deps) {
  return notify(
    {
      ownerId,
      kind: 'notice',
      textKey: 'notifications.notice',
      params: {},
      fallback: 'A task sent you a message',
      modelText: text,
      link: chatLink(appId, chatId),
      source: { type: 'chat', id: chatId },
      groupKey: `chat:${chatId}`,
      dedupeKey: `notice:${runId}`
    },
    deps
  );
}

/** Whether a stream of a workflow run is open anywhere (never throws). */
async function executionWatched(executionId) {
  try {
    const { hasChatClient } = await import('../../sse.js');
    return hasChatClient(executionId) === true;
  } catch {
    return false;
  }
}

/** A person's chat turn shorter than this was waited for: no notification. */
export const AWAY_TURN_MS = 30_000;

/** The kind a chat turn's end becomes, by what started the turn. */
const CHAT_TURN_KINDS = { person: 'chat.answered', followup: 'followup.woke' };

/**
 * A chat turn ended while nobody had the chat open: a person's question that
 * took 30 s or more ("answered while you were away"), or a turn a follow-up
 * woke. A stopped or paused turn is not one (the person stopped it, or the
 * bell shows what it waits for).
 *
 * @param {Object} params
 * @param {string} params.ownerId
 * @param {string} params.chatId
 * @param {string|null} [params.appId]
 * @param {string} params.runId
 * @param {'person'|'followup'} params.origin
 * @param {string} params.status - the turn's end status (`completed`, `error`, …)
 * @param {number} params.durationMs
 * @param {boolean} params.watched - a stream of the chat was open at the end
 * @param {string|null} [params.chatTitle]
 * @param {Object} [deps]
 */
export function notifyChatTurnEnded(params, deps) {
  const { ownerId, chatId, appId, runId, origin, status, durationMs, watched } = params;
  const kind = CHAT_TURN_KINDS[origin];
  const ended = status === 'completed' || status === 'error';
  if (!kind || !ended || watched || !ownerId || !chatId || !runId) {
    return Promise.resolve({ created: false, reason: 'ignored' });
  }
  if (origin === 'person' && !(durationMs >= AWAY_TURN_MS)) {
    return Promise.resolve({ created: false, reason: 'ignored' });
  }
  const chatTitle = short(params.chatTitle);
  const followUp = origin === 'followup';
  let fallback = followUp ? 'A follow-up answered in your chat' : 'Your chat has an answer';
  if (chatTitle) {
    fallback = followUp ? `A follow-up answered in "${chatTitle}"` : `"${chatTitle}" has an answer`;
  }
  return notify(
    {
      ownerId,
      kind,
      textKey: followUp ? 'notifications.followUp.answered' : 'notifications.chat.answered',
      params: chatTitle ? { chatTitle } : {},
      fallback,
      link: chatLink(appId, chatId),
      source: { type: 'chat', id: chatId },
      groupKey: `chat:${chatId}`,
      dedupeKey: `chat-turn:${runId}`
    },
    deps
  );
}

/**
 * A person's workflow run ended while nobody had its page open. A run started
 * from a chat is told by the chat's own answer, and one that needs its owner
 * (an unknown outcome) is shown live as waiting.
 *
 * @param {Object} params
 * @param {string|null} params.ownerId
 * @param {string} params.executionId
 * @param {string|null} [params.workflowName]
 * @param {boolean} params.failed
 * @param {boolean} [params.watched] - read from the open streams when left out
 * @param {boolean} [params.fromChat]
 * @param {Object} [deps]
 */
export async function notifyWorkflowEnded(params, deps) {
  const { ownerId, executionId, failed, fromChat } = params;
  if (!ownerId || !executionId || fromChat) return { created: false, reason: 'ignored' };
  // A run's page follows it on a stream keyed by the execution id.
  const watched =
    typeof params.watched === 'boolean' ? params.watched : await executionWatched(executionId);
  if (watched) return { created: false, reason: 'ignored' };
  const workflowName = short(params.workflowName) || 'Your workflow';
  return notify(
    {
      ownerId,
      kind: failed ? 'workflow.failed' : 'workflow.finished',
      textKey: failed ? 'notifications.workflow.failed' : 'notifications.workflow.finished',
      params: { workflowName },
      fallback: failed ? `"${workflowName}" failed` : `"${workflowName}" finished`,
      link: `/workflows/runs/${encodeURIComponent(executionId)}`,
      source: { type: 'workflow-run', id: executionId },
      dedupeKey: `workflow-run:${executionId}`
    },
    deps
  );
}

/**
 * Someone shared a chat or a file of it with named people. Each recipient but
 * the sharer gets one notification; the sharer's name only when the share
 * shows it.
 *
 * @param {Object} share - as `createShare` stored it
 * @param {Object} [deps]
 * @returns {Promise<Object[]>}
 */
export function notifyShareReceived(share, deps) {
  if (share?.mode !== 'users' || !share.id) return Promise.resolve([]);
  const recipients = [...new Set((share.recipients || []).map(String))].filter(
    id => id && id !== String(share.ownerId)
  );
  const title = short(share.title) || 'a chat';
  const sharer = share.showOwnerName ? short(share.ownerName) : '';
  const fallback = sharer
    ? `${sharer} shared "${title}" with you`
    : `"${title}" was shared with you`;
  return Promise.all(
    recipients.map(ownerId =>
      notify(
        {
          ownerId,
          kind: 'share.received',
          textKey: sharer ? 'notifications.share.receivedFrom' : 'notifications.share.received',
          params: sharer ? { title, sharer } : { title },
          fallback,
          link: `/share/${encodeURIComponent(share.id)}`,
          source: { type: 'share', id: share.id },
          dedupeKey: `share:${share.id}:${ownerId}`
        },
        deps
      )
    )
  );
}
