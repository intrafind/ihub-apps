// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';

/** When the chat is read after a background sub-agent ended, in milliseconds. */
export const REPORT_CHECK_DELAYS_MS = [0, 3000, 8000];

/**
 * Follow the answer that the report of a background sub-agent starts, in the
 * chat on screen. Nobody sent a message, so nothing on screen asks for that
 * answer: when fewer sub-agents work in the background than before, the chat
 * is read, and an answer that is being written is followed like one found
 * running when the chat opens. An answer that is already stored comes with the
 * read. Either way it is announced: nothing the person did brought it. While
 * the person's own answer is written or a card waits for them, the chat is
 * left as it is, and it is read once that is over. The report may
 * start its answer a moment later, so the chat is read a few times.
 *
 * @param {Object} options
 * @param {string|null|undefined} options.chatId - The chat on screen
 * @param {number} options.working - Sub-agents that work in its background now
 * @param {boolean} options.processing - An answer is being written on screen
 * @param {Object[]} options.messages - The messages on screen
 * @param {() => Promise<Object|null>} options.rereadStoredChat - Reads the chat and shows it
 * @param {(runId: string, options?: Object) => Promise<void>|void} options.reattachToRun
 */
export default function useFollowBackgroundReport({
  chatId,
  working,
  processing,
  messages,
  rereadStoredChat,
  reattachToRun
}) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const seenRef = useRef({ chatId, working });
  // A sub-agent ended and the answer its report starts was not found yet.
  const pendingRef = useRef(false);
  const liveRef = useRef(null);
  liveRef.current = { processing, messages, rereadStoredChat, reattachToRun, announce, t };
  // A card waits for the person (an approval, a question): the stored chat does
  // not hold it, so reading the chat now would take it off the screen.
  const waiting = (messages || []).some(message => message.awaitingInput);
  const busy = Boolean(processing) || waiting;

  useEffect(() => {
    const before = seenRef.current;
    seenRef.current = { chatId, working };
    if (before.chatId !== chatId) pendingRef.current = false;
    else if (working < before.working) pendingRef.current = true;
    // The report waits for the person's own answer to end, and starts its
    // answer after it: the chat is read once nothing is written any more.
    if (!chatId || !pendingRef.current || busy) return undefined;
    pendingRef.current = false;

    let cancelled = false;
    // Found, or every read is done: nothing is left to look for.
    let settled = false;
    const timers = [];
    const check = async () => {
      const live = liveRef.current;
      if (cancelled) return;
      const shown = new Set((live.messages || []).map(message => message.wake?.eventId));
      const stored = await live.rereadStoredChat();
      if (cancelled || !stored?.chat) return;
      const answers = (stored.messages || []).filter(message => message.role === 'assistant');
      const runId = stored.chat.status === 'running' ? stored.chat.activeRunId : null;
      if (!runId || answers.some(message => message.runId === runId)) {
        // Its answer is stored already and came with the read.
        if (answers.some(message => message.wake?.eventId && !shown.has(message.wake.eventId))) {
          cancelled = true;
          settled = true;
          timers.forEach(clearTimeout);
          live.announce(live.t('chat.wake.announceAnswer', 'The chat continued by itself.'));
        }
        return;
      }
      cancelled = true;
      settled = true;
      timers.forEach(clearTimeout);
      // The replay of a followed answer does not say what started it, so it is
      // said here. Its line shows with the stored answer.
      live.announce(live.t('chat.wake.announce', 'The chat continues by itself.'));
      // Once it ended, the stored answer replaces what was drawn live.
      await live.reattachToRun(runId, { onSettled: () => live.rereadStoredChat() });
    };
    REPORT_CHECK_DELAYS_MS.forEach((delay, index) => {
      const timer = setTimeout(() => {
        check()
          .catch(err => console.warn('Could not follow the report:', err.message))
          .finally(() => {
            if (index === REPORT_CHECK_DELAYS_MS.length - 1) settled = true;
          });
      }, delay);
      timers.push(timer);
    });
    return () => {
      // An answer of the person's own began before it was found: look again after it.
      if (!settled) pendingRef.current = true;
      cancelled = true;
      timers.forEach(clearTimeout);
    };
  }, [chatId, working, busy]);
}
