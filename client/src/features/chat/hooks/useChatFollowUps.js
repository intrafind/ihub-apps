// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { cancelChatFollowUp, fetchChatFollowUps } from '../../../api';

/** How often an open chat asks again while follow-ups wait in it. */
export const FOLLOW_UP_POLL_MS = 60_000;

/**
 * The follow-ups that wait in a chat, as the server lists them, and their
 * cancel. Read when the chat opens, when an answer ends (the model may have
 * scheduled or cancelled one), and on a slow poll while any wait (one that
 * fired leaves the list).
 *
 * @param {Object} params
 * @param {string|null} params.chatId
 * @param {boolean} params.enabled - the feature `followUps` is on and the chat is stored
 * @param {boolean} [params.processing] - an answer is being written
 * @returns {{items: Object[], cancel: (item: Object) => Promise<boolean>, refresh: Function}}
 */
export default function useChatFollowUps({ chatId, enabled, processing = false }) {
  // The list with the chat it belongs to: another chat's list is never shown.
  const [held, setHeld] = useState({ chatId: null, list: [] });
  const items = held.chatId === chatId ? held.list : [];
  const chatRef = useRef(chatId);
  chatRef.current = chatId;

  const refresh = useCallback(async () => {
    const requested = chatRef.current;
    if (!enabled || !requested) return;
    try {
      const list = await fetchChatFollowUps(requested);
      if (chatRef.current === requested) setHeld({ chatId: requested, list });
    } catch {
      // What is listed stays; the next read corrects it.
    }
  }, [enabled]);

  // A chat that opens, and an answer that ends.
  useEffect(() => {
    if (!processing) void refresh();
  }, [chatId, processing, refresh]);

  const waiting = items.length > 0;
  useEffect(() => {
    if (!enabled || !waiting) return undefined;
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        void refresh();
      }
    }, FOLLOW_UP_POLL_MS);
    return () => clearInterval(timer);
  }, [enabled, waiting, refresh]);

  const cancel = useCallback(
    async item => {
      const requested = chatRef.current;
      if (!requested || !item?.id) return false;
      try {
        await cancelChatFollowUp(requested, item.id);
        if (chatRef.current === requested) {
          setHeld(current =>
            current.chatId === requested
              ? { ...current, list: current.list.filter(entry => entry.id !== item.id) }
              : current
          );
        }
        return true;
      } catch {
        // It started meanwhile (409) or the chat is gone: read what holds now.
        await refresh();
        return false;
      }
    },
    [refresh]
  );

  return { items: enabled ? items : [], cancel, refresh };
}
