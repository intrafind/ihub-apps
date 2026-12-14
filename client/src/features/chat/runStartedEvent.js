// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A run that something other than the composer started in a chat ("Run
 * again" on the card of a run that needs attention): the chat page follows it
 * like a run it finds running when it opens (`reattachToRun`).
 *
 * The event carries `{ chatId, runId }`.
 */
export const RUN_STARTED_EVENT = 'ihub:chat-run-started';

/**
 * Tell the page that a run started in a chat.
 *
 * @param {{chatId?: string, runId?: string}} started
 */
export function announceRunStarted({ chatId, runId } = {}) {
  if (typeof window === 'undefined' || !chatId || !runId) return;
  window.dispatchEvent(new CustomEvent(RUN_STARTED_EVENT, { detail: { chatId, runId } }));
}
