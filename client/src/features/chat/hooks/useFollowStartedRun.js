// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef } from 'react';
import { fetchChat } from '../../../api';
import { invalidateChatsCache } from '../../../shared/hooks/chatListStore';
import { RUN_STARTED_EVENT } from '../runStartedEvent';

/**
 * Follow a run started from the transcript ("Run again" on the card of a run
 * that needs attention) in the chat on screen, like a run found running when
 * the chat opens: replayed, then streamed, and the stored transcript is read
 * once it ended. Every surface that shows the card with its actions mounts it
 * (the chat page, the canvas, the Outlook task pane); without it the new run
 * starts on the server and nothing on screen follows it.
 *
 * @param {Object} options
 * @param {string|null|undefined} options.chatId - The chat on screen
 * @param {(runId: string, options: {onSettled: () => Promise<void>}) => Promise<void>|void} options.reattachToRun
 * @param {(messages: Object[]) => void} options.loadServerMessages
 */
export default function useFollowStartedRun({ chatId, reattachToRun, loadServerMessages }) {
  const shownChatIdRef = useRef(chatId);
  shownChatIdRef.current = chatId;

  useEffect(() => {
    if (!chatId || typeof window === 'undefined') return undefined;
    const onRunStarted = event => {
      const { chatId: startedIn, runId } = event?.detail || {};
      if (!runId || startedIn !== chatId) return;
      Promise.resolve(
        reattachToRun(runId, {
          onSettled: async () => {
            if (shownChatIdRef.current !== startedIn) return;
            try {
              const settled = await fetchChat(startedIn);
              if (shownChatIdRef.current !== startedIn) return;
              loadServerMessages(Array.isArray(settled?.messages) ? settled.messages : []);
              invalidateChatsCache();
            } catch (err) {
              // The live projection stays on screen; it is very probably right.
              console.warn('Could not re-read the settled chat:', err.message);
            }
          }
        })
      ).catch(err => {
        // The stored transcript is read when the chat is opened again.
        console.warn('Could not follow the run started in this chat:', err.message);
      });
    };
    window.addEventListener(RUN_STARTED_EVENT, onRunStarted);
    return () => window.removeEventListener(RUN_STARTED_EVENT, onRunStarted);
  }, [chatId, reattachToRun, loadServerMessages]);
}
