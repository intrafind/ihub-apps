// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';

/**
 * The tokens a chat has used (`GET /api/chats/{chatId}/usage`), read while
 * `enabled` and again when `revision` changes (an answer ended).
 *
 * @param {Object} params
 * @param {string|null|undefined} params.chatId
 * @param {boolean} params.enabled - the panel that shows it is open
 * @param {unknown} [params.revision]
 * @returns {{usage: Object|null, loading: boolean}} `usage` null while loading, and for a chat the
 *   server does not store
 */
export default function useChatTokenUsage({ chatId, enabled, revision }) {
  // The figures with the chat they belong to: another chat's are never shown.
  const [held, setHeld] = useState({ chatId: null, usage: null });

  useEffect(() => {
    if (!enabled || !chatId) return undefined;
    let current = true;
    void (async () => {
      let usage = null;
      try {
        // Loaded when a panel is opened: the chat does not pull in the API client for it.
        const { fetchChatUsage } = await import('../../../api');
        usage = await fetchChatUsage(chatId);
      } catch {
        // Not stored, or not reachable: the caller shows what the messages say.
      }
      if (current) setHeld({ chatId, usage });
    })();
    return () => {
      current = false;
    };
  }, [chatId, enabled, revision]);

  const known = held.chatId === chatId;
  return {
    usage: known ? held.usage : null,
    loading: Boolean(enabled && chatId && !known)
  };
}
