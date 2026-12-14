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

/** Hidden chats read at once. */
const READ_BATCH = 10;

/** A report is a Markdown artifact of the parent chat (`childRun.storeReport`). */
const REPORT_MIME_TYPE = 'text/markdown';

function textOrNull(value) {
  return typeof value === 'string' && value ? value : null;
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
    startedAt: textOrNull(delegate.startedAt) || textOrNull(hidden.createdAt),
    endedAt: textOrNull(delegate.endedAt),
    report: reportId
      ? {
          id: reportId,
          name: textOrNull(delegate.reportName) || textOrNull(hidden.title) || '',
          mimeType: REPORT_MIME_TYPE
        }
      : null,
    openQuestions: Number.isInteger(delegate.openQuestions) ? delegate.openQuestions : null
  };
}

/**
 * Whether a sub-agent recorded as running still runs. A blocking sub-agent
 * never outlives the answer that started it, so it does not once its own run
 * or its parent's has ended: a restart, or a final record that could not be
 * written, leaves `running` behind.
 *
 * @param {Object} item - from {@link delegateItemOf}
 * @param {{hasEnded: (runId: string) => Promise<boolean>}} runLog
 * @returns {Promise<boolean>}
 */
async function stillRuns(item, runLog) {
  if (!runLog?.hasEnded) return true;
  for (const runId of [item.runId, item.parentRunId]) {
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
 * @param {Object} chat - the parent chat, authorized by the caller
 * @param {{repository: Object, runLog?: Object, limit: number, cursor?: string}} deps
 * @returns {Promise<{items: Object[], nextCursor: string|null}>}
 */
export async function delegatesOfChat(chat, { repository, runLog = null, limit, cursor = null }) {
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
    if (item.state === 'running' && !(await stillRuns(item, runLog))) item.state = 'stopped';
  }
  items.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
  return { items, nextCursor: nextOffsetCursor({ offset, limit, total: newestFirst.length }) };
}
