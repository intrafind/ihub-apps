// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The sub-agents a chat started (#3196), as `GET /api/chats/{chatId}/delegates`
 * lists them: read from the hidden chats the parent records
 * (`delegateChatIds`), each with where its sub-agent stands (`delegate`,
 * written by `childRun.js` through `ChatRepository.recordDelegate`).
 *
 * @module services/delegation/chatDelegates
 */

import { isDelegateChat } from '../chat/chatKinds.js';
import logger from '../../utils/logger.js';
import { nextOffsetCursor, offsetFromCursor } from '../../utils/pagination.js';
import { minutesToMs, resolve as resolveRunLimits } from '../run/limits.js';

/** Hidden chats read at once. */
const READ_BATCH = 10;

/** A report is a Markdown artifact of the parent chat (`childRun.storeReport`). */
const REPORT_MIME_TYPE = 'text/markdown';

function textOrNull(value) {
  return typeof value === 'string' && value ? value : null;
}

/** Time a background sub-agent's report may take past its time limit. */
const REPORT_GRACE_MS = 5 * 60_000;

/**
 * How long a background sub-agent of this user can run at most: its time limit
 * and a little for its report. Past it, one that no process runs has ended,
 * whatever its record says (a restart leaves `running` behind).
 *
 * @param {Object} principal - the user whose sub-agents are listed
 * @returns {number|undefined} undefined when there is no time limit
 */
export function backgroundMaxRunMs(principal) {
  const limitMs = minutesToMs(resolveRunLimits('subAgent', principal).maxWallClockMinutes);
  return limitMs ? limitMs + REPORT_GRACE_MS : undefined;
}

/**
 * One item of the list.
 *
 * @param {Object} hidden - a sub-agent chat
 * @returns {Object}
 */
export function delegateItemOf(hidden) {
  const delegate = hidden.delegate && typeof hidden.delegate === 'object' ? hidden.delegate : {};
  const reportId = textOrNull(delegate.reportId);
  return {
    runId: textOrNull(delegate.runId),
    parentRunId: textOrNull(delegate.parentRunId),
    chatId: hidden.id,
    title: textOrNull(hidden.title) || '',
    // A chat created before its first record (or by an older server) is running.
    state: textOrNull(delegate.state) || 'running',
    reason: textOrNull(delegate.reason),
    startedAt: textOrNull(delegate.startedAt) || textOrNull(hidden.createdAt),
    endedAt: textOrNull(delegate.endedAt),
    report: reportId
      ? {
          id: reportId,
          name: textOrNull(delegate.reportName) || textOrNull(hidden.title) || '',
          mimeType: REPORT_MIME_TYPE
        }
      : null,
    openQuestions: Number.isInteger(delegate.openQuestions) ? delegate.openQuestions : null,
    background: delegate.background === true
  };
}

/**
 * Whether a sub-agent recorded as running still runs. A blocking sub-agent
 * never outlives the answer that started it, so it does not once its own run
 * or its parent's has ended: a restart, or a final record that could not be
 * written, leaves `running` behind. A background sub-agent outlives its
 * parent's answer: it runs while this process (or, in a cluster, another one)
 * runs it, and never longer than its time limit allows.
 *
 * @param {Object} item - from {@link delegateItemOf}
 * @param {{hasEnded: (runId: string) => Promise<boolean>}} runLog
 * @param {Object} [options]
 * @param {(runId: string) => boolean} [options.isRunning] - runs in this process
 * @param {number} [options.maxRunMs] - how long a background sub-agent can run at most
 * @param {number} [options.now]
 * @returns {Promise<boolean>}
 */
export async function stillRuns(item, runLog, { isRunning, maxRunMs, now = Date.now() } = {}) {
  if (item.background) {
    if (isRunning?.(item.runId)) return true;
    const started = Date.parse(item.startedAt || '');
    if (Number.isFinite(maxRunMs) && Number.isFinite(started) && now - started > maxRunMs) {
      return false;
    }
  }
  if (!runLog?.hasEnded) return true;
  const runIds = item.background ? [item.runId] : [item.runId, item.parentRunId];
  for (const runId of runIds) {
    if (!runId) continue;
    try {
      if (await runLog.hasEnded(runId)) return false;
    } catch (error) {
      logger.warn('Whether a sub-agent still runs could not be read', {
        component: 'chatDelegates',
        error: error.message
      });
    }
  }
  return true;
}

/**
 * One page of the sub-agents of a chat, newest first. Only the page's hidden
 * chats are read: `delegateChatIds` is kept in start order. A hidden chat that
 * is gone, or that is not a sub-agent chat of this one, is left out, so a page
 * can hold fewer items than `limit`.
 *
 * A background sub-agent that runs offers `actions: ['cancel']` to the chat's
 * owner (`owner`); every other item offers none.
 *
 * @param {Object} chat - the parent chat, authorized by the caller
 * @param {{repository: Object, runLog?: Object, limit: number, cursor?: string,
 *   owner?: boolean, isRunning?: Function, maxRunMs?: number}} deps
 * @returns {Promise<{items: Object[], nextCursor: string|null}>}
 */
export async function delegatesOfChat(
  chat,
  { repository, runLog = null, limit, cursor = null, owner = false, isRunning, maxRunMs }
) {
  const all = Array.isArray(chat?.delegateChatIds) ? chat.delegateChatIds : [];
  const newestFirst = [...all].reverse();
  const offset = offsetFromCursor(cursor);
  const ids = newestFirst.slice(offset, offset + limit);
  const items = [];
  for (let i = 0; i < ids.length; i += READ_BATCH) {
    const batch = await Promise.all(
      ids.slice(i, i + READ_BATCH).map(id =>
        repository.getChat(id).catch(error => {
          logger.warn('A sub-agent chat could not be read', {
            component: 'chatDelegates',
            error: error.message
          });
          return null;
        })
      )
    );
    for (const hidden of batch) {
      if (!hidden || !isDelegateChat(hidden) || hidden.parentChatId !== chat.id) continue;
      if (hidden.ownerId !== chat.ownerId) continue;
      items.push(delegateItemOf(hidden));
    }
  }
  for (const item of items) {
    if (item.state === 'running' && !(await stillRuns(item, runLog, { isRunning, maxRunMs }))) {
      item.state = 'stopped';
    }
    item.actions = owner && item.background && item.state === 'running' ? ['cancel'] : [];
  }
  items.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
  return { items, nextCursor: nextOffsetCursor({ offset, limit, total: newestFirst.length }) };
}
