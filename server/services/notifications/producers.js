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
