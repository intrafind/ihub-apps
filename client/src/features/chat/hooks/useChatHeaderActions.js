// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback } from 'react';
import { deleteChat, renameChat } from '../../../api/endpoints/chats';
import {
  invalidateChatsCache,
  patchChatInCache,
  removeChatFromCache
} from '../../../shared/hooks/chatListStore';

/**
 * Rename and delete for the chat header (iAssistant patterns, `ChatPageHeader`),
 * the same way the sidebar's Recents does them: the shared chat list answers
 * at once (`patchChatInCache` / `removeChatFromCache`) and is reconciled with
 * the server afterwards (`invalidateChatsCache`).
 *
 * @param {string|null} chatId - The stored chat, or null for one not stored yet
 * @returns {{
 *   rename: (title: string) => Promise<string>,
 *   remove: () => Promise<void>
 * }} `rename` resolves to the title the server stored and rejects when it
 *   failed; `remove` rejects when the chat could not be deleted
 */
export function useChatHeaderActions(chatId) {
  const rename = useCallback(
    async title => {
      patchChatInCache(chatId, { title, titleSetByUser: true });
      try {
        // The server normalizes the title (whitespace, length): show what it stored.
        const result = await renameChat(chatId, title);
        const stored = typeof result?.title === 'string' ? result.title : title;
        patchChatInCache(chatId, { title: stored });
        return stored;
      } finally {
        invalidateChatsCache();
      }
    },
    [chatId]
  );

  const remove = useCallback(async () => {
    removeChatFromCache(chatId);
    try {
      await deleteChat(chatId);
    } finally {
      // On failure this puts the chat that is still there back.
      invalidateChatsCache();
    }
  }, [chatId]);

  return { rename, remove };
}

export default useChatHeaderActions;
