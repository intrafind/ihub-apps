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
 * The sub-agents of a chat, newest first. A hidden chat that is gone, or that
 * is not a sub-agent chat of this one, is left out.
 *
 * @param {Object} chat - the parent chat, authorized by the caller
 * @param {{repository: Object}} deps
 * @returns {Promise<Object[]>}
 */
export async function delegatesOfChat(chat, { repository }) {
  const ids = Array.isArray(chat?.delegateChatIds) ? chat.delegateChatIds : [];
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
  return items.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
}
