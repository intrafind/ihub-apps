// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The tokens a chat and its answers used, from what the server sent: an
 * answer's own `usage`, the `tokens` of its sub-agents (`child` of a
 * `delegate` row) and, for the whole chat, `GET /api/chats/{chatId}/usage`.
 */
import { subAgentItemsOf } from '../subAgentState.js';

const count = value => (Number(value) > 0 ? Math.round(Number(value)) : 0);

/** `{ inputTokens, outputTokens }`, or null when nothing was counted. */
export function tokenPair(value) {
  const pair = { inputTokens: count(value?.inputTokens), outputTokens: count(value?.outputTokens) };
  return pair.inputTokens || pair.outputTokens ? pair : null;
}

export function addTokens(a, b) {
  return {
    inputTokens: count(a?.inputTokens) + count(b?.inputTokens),
    outputTokens: count(a?.outputTokens) + count(b?.outputTokens)
  };
}

/** What an answer used itself, its tool rounds included, or null. */
export function answerTokens(message) {
  return tokenPair({
    inputTokens: message?.usage?.promptTokens,
    outputTokens: message?.usage?.completionTokens
  });
}

/**
 * The sub-agents an answer started, each with its tokens: from its row, or
 * from the chat's usage for one that ended after the answer.
 *
 * @param {Object} message
 * @param {Object|null} [chatUsage]
 * @returns {Array<{runId: string, title: string, tokens: Object|null}>}
 */
export function answerSubAgents(message, chatUsage = null) {
  return subAgentItemsOf(message?.toolActivity)
    .filter(item => item.child.state !== 'refused')
    .map(({ id, name, child }) => ({
      runId: child.runId || id,
      title: child.title || name || '',
      tokens:
        tokenPair(child.tokens) ||
        tokenPair(chatUsage?.subAgents?.items?.find(item => item.runId === child.runId))
    }));
}

/**
 * The chat's usage as far as its messages tell, for a chat the server does
 * not store: without iHub's own calls and answers that were replaced.
 */
export function usageOfMessages(messages) {
  let answers = addTokens();
  let delegated = addTokens();
  let total = 0;
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.role !== 'assistant') continue;
    answers = addTokens(answers, answerTokens(message));
    for (const { tokens } of answerSubAgents(message)) {
      total += 1;
      delegated = addTokens(delegated, tokens);
    }
  }
  return {
    ...addTokens(answers, delegated),
    answers,
    helpers: addTokens(),
    subAgents: { ...delegated, count: total, items: [] }
  };
}
