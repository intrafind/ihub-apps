// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the chat does when the stream of an answer breaks before the answer
 * ended: the rules, without React or requests. `useAppChat` runs them
 * (`startRecovery`).
 *
 * The server owns the answer: a kept chat's turn goes on without a reader and
 * continues after a restart (docs/background-runs.md). So the page keeps what
 * it drew, asks for the chat until the server answers again, and then does what
 * the chat says ({@link decideRecovery}).
 *
 * @module features/chat/connectionRecovery
 */

/** How long the page tries on its own before it asks the person to. */
export const RECOVERY_LIMIT_MS = 120000;

/** How long one read of the chat may take before it counts as failed. */
export const RECOVERY_READ_TIMEOUT_MS = 10000;

/**
 * A stream that breaks again this soon after it was re-attached continues the
 * same recovery: its back-off and its limit go on, or a connection that opens
 * and drops at once would be opened again without a pause.
 */
export const RECOVERY_STABLE_MS = 10000;

/**
 * How often the chat is read after an answer was re-attached to and nothing of it
 * has arrived yet.
 */
export const RECOVERY_WATCH_MS = 15000;

/** Waits before each attempt; the last one repeats. */
const DELAYS_MS = [0, 1000, 2000, 4000, 8000, 10000];

/**
 * How often a chat without the message is read before the message counts as not
 * stored: a server that is still checking a request stores it a moment later.
 */
export const MISSING_READS = 3;
/** The same while the chat runs an answer that may be the message's. */
export const UNSURE_READS = 4;

/**
 * The wait before an attempt, with up to a fifth added at random: the pages that
 * lost the same server do not all come back in the same moment.
 *
 * @param {number} attempt - From 0
 * @param {() => number} [random]
 * @returns {number} Milliseconds
 */
export function recoveryDelay(attempt, random = Math.random) {
  const base = DELAYS_MS[Math.min(attempt, DELAYS_MS.length - 1)];
  return Math.round(base * (1 + random() * 0.2));
}

/**
 * Whether a failed request may work a moment later: no answer at all, a server
 * or proxy error, or "try again later". Any other 4xx is the server's answer.
 *
 * @param {{status?: number}|null|undefined} error
 * @returns {boolean}
 */
export function isPassingFailure(error) {
  const status = error?.status;
  return !status || status >= 500 || status === 408 || status === 429;
}

/**
 * Whether a request to send a message got no answer of iHub: the connection
 * broke, or a proxy answered 503 for a server that is not there.
 *
 * @param {Error} error - As `enhanceApiError` makes it
 * @returns {boolean}
 */
export function isUnansweredSend(error) {
  if (!error || error.isTimeout || error.isCancelled) return false;
  if (error.status === 503 && !error.code) return true;
  return Boolean(error.originalError) && !error.originalError.response;
}

/**
 * What to do, by the chat as the server has it.
 *
 * - `follow`: the run is still being written: re-attach to it.
 * - `replay`: it is not, and no answer is stored (it paused for the person, or
 *   ended without one): draw it from its journal, open no stream.
 * - `stored`: the store has what there is: show it.
 * - `missing`: the message is not in the chat.
 * - `unsure`: it is not, but the chat runs an answer that may be its own.
 *
 * @param {Object} body - `GET /api/chats/{chatId}`
 * @param {Object} turn
 * @param {string|null} [turn.runId] - The turn's run, once known
 * @param {string|null} [turn.exchangeId] - The id the message was sent with
 *   (`clientMessageId` in the store); none for a turn that adds no message
 * @param {string|null} [turn.connectId] - A continuation after a connect: the record
 *   it continues. The chat holds it until the server takes the continuation, once.
 * @returns {{action: 'follow'|'replay'|'stored'|'missing'|'unsure', runId: string|null}}
 */
export function decideRecovery(body, { runId = null, exchangeId = null, connectId = null } = {}) {
  const activeRunId = body?.chat?.status === 'running' ? body.chat.activeRunId || null : null;
  if (!Array.isArray(body?.messages)) {
    const known = runId || activeRunId;
    if (!known) return { action: 'missing', runId: null };
    return { action: 'follow', runId: known };
  }
  const { messages } = body;
  if (connectId && !runId && (!body.chat || body.chat.pendingConnect?.id === connectId)) {
    return { action: activeRunId ? 'unsure' : 'missing', runId: null };
  }
  // Without the message's id, the run's last question: a run that went on after an
  // approval keeps its id, and the text from before the approval is not its answer.
  const asked = messages.findLastIndex(
    m =>
      m?.role === 'user' &&
      (exchangeId ? m.clientMessageId === exchangeId : runId && m.runId === runId)
  );
  if (exchangeId && asked < 0 && !runId) {
    return { action: activeRunId ? 'unsure' : 'missing', runId: null };
  }
  const run = runId || messages[asked]?.runId || activeRunId;
  const answered = messages
    .slice(asked + 1)
    .some(m => m?.role === 'assistant' && (!run || m.runId === run));
  if (answered || !run) return { action: 'stored', runId: run };
  if (activeRunId === run) return { action: 'follow', runId: run };
  // Another turn runs by now, which is followed after the transcript is read.
  return { action: activeRunId ? 'stored' : 'replay', runId: run };
}
