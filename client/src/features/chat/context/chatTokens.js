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
function answerTokens(message) {
  return tokenPair({
    inputTokens: message?.usage?.promptTokens,
    outputTokens: message?.usage?.completionTokens
  });
}

/**
 * The tokens of each sub-agent an answer started, from its row: null for one
 * that has none yet.
 *
 * @param {Object} message
 * @returns {Array<Object|null>}
 */
function subAgentTokens(message) {
  return subAgentItemsOf(message?.toolActivity)
    .filter(item => item.child.state !== 'refused')
    .map(({ child }) => tokenPair(child.tokens));
}

/** Rows of an answer's activity that are no tool call. */
const ROWS_WITHOUT_CALL = new Set(['skill', 'compaction']);

/**
 * The chat's usage as far as its messages tell, for a chat the server does
 * not store: without iHub's own calls and answers that were replaced.
 */
export function usageOfMessages(messages) {
  let answers = addTokens();
  let delegated = addTokens();
  let total = 0;
  let toolCalls = 0;
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.role !== 'assistant') continue;
    answers = addTokens(answers, answerTokens(message));
    toolCalls += (message.toolActivity?.items || []).filter(
      item => !ROWS_WITHOUT_CALL.has(item.kind)
    ).length;
    for (const tokens of subAgentTokens(message)) {
      total += 1;
      delegated = addTokens(delegated, tokens);
    }
  }
  return {
    ...addTokens(answers, delegated),
    toolCalls,
    answers,
    helpers: addTokens(),
    subAgents: { ...delegated, count: total }
  };
}
