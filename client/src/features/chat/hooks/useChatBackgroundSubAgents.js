// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchChatBackgroundSubAgents, stopChatSubAgent } from '../../../api';

/** How often an open chat asks again while sub-agents work in it in the background. */
export const BACKGROUND_SUB_AGENT_POLL_MS = 30_000;

/**
 * The sub-agents that work in the background in a chat, as the server lists
 * them, and their stop. Read when the chat opens, when an answer ends (it may
 * have started one, or one's report woke the chat), and on a poll while any
 * works (one that ended leaves the list).
 *
 * @param {Object} params
 * @param {string|null} params.chatId
 * @param {boolean} params.enabled - the feature `subAgents` is on and the chat is stored
 * @param {boolean} [params.processing] - an answer is being written
 * @param {number} [params.started] - how many the answer on screen sent to the background
 * @returns {{items: Object[], stop: (item: Object) => Promise<boolean>, refresh: Function}}
 */
export default function useChatBackgroundSubAgents({
  chatId,
  enabled,
  processing = false,
  started = 0
}) {
  // The list with the chat it belongs to: another chat's list is never shown.
  const [held, setHeld] = useState({ chatId: null, list: [] });
  const items = held.chatId === chatId ? held.list : [];
  const chatRef = useRef(chatId);
  chatRef.current = chatId;
  // Reads can overlap: only the answer to the newest one is shown.
  const readRef = useRef(0);

  const refresh = useCallback(async () => {
    const requested = chatRef.current;
    if (!enabled || !requested) return;
    const read = ++readRef.current;
    try {
      const list = await fetchChatBackgroundSubAgents(requested);
      if (chatRef.current === requested && readRef.current === read) {
        setHeld({ chatId: requested, list });
      }
    } catch {
      // What is listed stays; the next read corrects it.
    }
  }, [enabled]);

  useEffect(() => {
    if (!processing) void refresh();
  }, [chatId, processing, refresh]);

  // An answer that is still written started some: they are listed at once, so
  // they can be stopped before the answer ends.
  useEffect(() => {
    if (processing && started > 0) void refresh();
  }, [processing, started, refresh]);

  const working = items.length > 0;
  useEffect(() => {
    if (!enabled || !working) return undefined;
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        void refresh();
      }
    }, BACKGROUND_SUB_AGENT_POLL_MS);
    return () => clearInterval(timer);
  }, [enabled, working, refresh]);

  const stop = useCallback(
    async item => {
      const requested = chatRef.current;
      if (!requested || !item?.runId) return false;
      try {
        await stopChatSubAgent(requested, item.runId);
        if (chatRef.current === requested) {
          setHeld(current =>
            current.chatId === requested
              ? { ...current, list: current.list.filter(entry => entry.runId !== item.runId) }
              : current
          );
        }
        return true;
      } catch {
        // It ended meanwhile (404): read what holds now.
        await refresh();
        return false;
      }
    },
    [refresh]
  );

  return { items: enabled ? items : [], stop, refresh };
}
