// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
import { fetchChat } from '../../../api';
import { invalidateChatsCache } from '../../../shared/hooks/chatListStore';
import useFollowStartedRun from './useFollowStartedRun';

/**
 * Put a stored chat back on screen on a surface that is not `AppChat` — the
 * Outlook task pane and the canvas.
 *
 * Every chat is stored and none keeps a browser copy, so this fetch is the only
 * thing that shows its transcript — when the pane opens a chat from the
 * history, when "Restore previous chat" brings back the one the last email set
 * aside, and when the canvas is reloaded. The same job `AppChat` does for
 * `/apps/:appId/c/:chatId`, cut down to what these surfaces need:
 *
 * - A chat the surface minted and has not sent yet is not in the store, so it
 *   is not asked for — that would only buy a 404 and a spinner where the
 *   greeting belongs. The caller says which chat that is with `isFreshChat`.
 * - A turn that is still generating — the run outlives the pane that started
 *   it, or was started in the browser — is re-attached to: the ledger is
 *   replayed and the live stream followed, then the transcript is re-read once
 *   the turn settles, because the store is what the answer finally was. So is
 *   a run started later from the transcript ("Run again" on the card of a run
 *   that needs attention, `useFollowStartedRun`).
 * - The settings the chat was last answered with (model, tools, websearch, …)
 *   are handed back for `useAppSettings`, and the app variables it was given
 *   for the prompt, so a reopened chat keeps its setup — a later turn that
 *   sent the app's default variables instead would replace the stored ones.
 *
 * Also keeps the shared chat list fresh: opening a chat clears its unseen flag
 * server-side, and a finished turn moves a chat to the top of the list.
 *
 * @param {Object} options
 * @param {Object} options.chat - What `useAppChat` returned for this chat.
 * @param {string} options.chatId - The chat on screen.
 * @param {boolean} [options.isFreshChat=false] - Whether the surface minted this
 *   chat and has not sent anything in it yet.
 * @returns {{ chatSettings: Object|null, chatVariables: Object|null }} What the
 *   stored chat was set up with; null for a new chat or one that recorded none.
 */
export default function useStoredChatHydration({ chat, chatId, isFreshChat = false }) {
  const { messages, processing, finishHydration, loadServerMessages, reattachToRun } = chat;
  const [chatSettings, setChatSettings] = useState(null);
  const [chatVariables, setChatVariables] = useState(null);

  // "Run again" on the card of a run that needs attention starts a run in this
  // chat: it is followed here as in the chat page.
  useFollowStartedRun({ chatId, reattachToRun, loadServerMessages });

  // A different chat drops the previous chat's setup straight away; the app's
  // defaults apply until the new one's document arrives.
  useEffect(() => {
    setChatSettings(null);
    setChatVariables(null);
  }, [chatId]);

  // The chat the last hydration attempt was for, and whether its fetch is
  // still out. A re-render must neither fetch again nor end a pending
  // hydration behind its back.
  const attemptRef = useRef(null);
  const pendingRef = useRef(false);

  useEffect(() => {
    if (!chatId) return;
    if (attemptRef.current === chatId) {
      // Already fetched (or deliberately not). Nothing else clears the
      // loading flag after a chat switch lands back here, so say so.
      if (!pendingRef.current) finishHydration();
      return;
    }
    // The chat being left is still on screen for the render that switched
    // away from it; the switch clears it, and this effect runs again then.
    if (messages.length > 0) return;
    attemptRef.current = chatId;
    if (isFreshChat) {
      pendingRef.current = false;
      finishHydration();
      return;
    }
    pendingRef.current = true;

    const owns = () => attemptRef.current === chatId;
    void (async () => {
      try {
        const result = await fetchChat(chatId);
        if (!owns()) return;
        const storedMessages = Array.isArray(result?.messages) ? result.messages : [];
        // A run still going is replayed below: it draws the messages it read.
        const runningNow =
          result?.chat?.status === 'running' ? result.chat.activeRunId || null : null;
        loadServerMessages(storedMessages, { preserveLocal: true, activeRunId: runningNow });
        // `modelId` lives on the chat document rather than in `settings`.
        const stored = result?.chat?.settings;
        const storedModelId = result?.chat?.modelId;
        setChatSettings(
          stored || storedModelId
            ? { ...stored, ...(storedModelId ? { modelId: storedModelId } : {}) }
            : null
        );
        const storedVariables = result?.chat?.variables;
        setChatVariables(
          storedVariables && typeof storedVariables === 'object' ? storedVariables : null
        );
        invalidateChatsCache();

        // Re-attach only when the answer is not stored yet. The server stores
        // the answer before it releases the run, so a `running` chat can
        // already hold it — attaching then would replay it into a second bubble.
        const activeRunId =
          result?.chat?.status === 'running' ? result.chat.activeRunId || null : null;
        const answered =
          activeRunId !== null &&
          storedMessages.some(
            message => message.role === 'assistant' && message.runId === activeRunId
          );
        if (activeRunId && !answered) {
          reattachToRun(activeRunId, {
            onSettled: async () => {
              if (!owns()) return;
              try {
                const settled = await fetchChat(chatId);
                if (!owns()) return;
                loadServerMessages(Array.isArray(settled?.messages) ? settled.messages : []);
                invalidateChatsCache();
              } catch (err) {
                // The live projection stays on screen; it is very probably right.
                console.warn('Could not re-read the settled chat:', err.message);
              }
            }
          });
        }
      } catch (err) {
        if (!owns()) return;
        // A chat set aside before its first message never reached the store.
        if (err?.status !== 404) {
          console.warn('Failed to load the stored chat, starting empty:', err.message);
        }
        finishHydration();
      } finally {
        if (owns()) pendingRef.current = false;
      }
    })();
    // `reattachToRun` changes with the chat id, which is already a dependency;
    // listing it would only re-run the guard above.
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [chatId, isFreshChat, messages.length, loadServerMessages, finishHydration]);

  // A finished turn changes the list: a new chat appears in it, an existing one
  // moves to the top and may have gained a title. A failed turn is stored too.
  const wasProcessingRef = useRef(false);
  useEffect(() => {
    const wasProcessing = wasProcessingRef.current;
    wasProcessingRef.current = processing;
    if (wasProcessing && !processing) invalidateChatsCache();
  }, [processing]);

  return { chatSettings, chatVariables };
}
