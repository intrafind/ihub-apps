// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a piece of work used: the tokens of its model calls and how many tools
 * it called. The steps of a workflow run are counted with it
 * (`workflow/v2/engine.js`); a chat has its own count
 * (`chat/chatTokenUsage.js`), which {@link countToolCall} feeds too.
 *
 * The work runs inside {@link withWorkUsage}. Everything it starts in this
 * process counts for it, sub-agents included. Work inside other work counts
 * for both.
 *
 * Numbers only: no tool name, argument or text.
 *
 * @module services/usage/workUsage
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { noteToolCall } from '../chat/chatTokenUsage.js';
import { currentUsageAttribution } from './usageAttribution.js';

const scope = new AsyncLocalStorage();

/** Calls the activity list of an answer does not show either (`shared/run/toolActivity.js`). */
const NOT_COUNTED = new Set(['activate_skill', 'ask_user']);

const count = value => (Number(value) > 0 ? Math.round(Number(value)) : 0);

/**
 * The sum of usages; a missing one or a missing part counts as 0.
 *
 * @param {...(Object|null|undefined)} usages
 * @returns {{inputTokens: number, outputTokens: number, toolCalls: number}}
 */
export function sumWorkUsage(...usages) {
  const total = { inputTokens: 0, outputTokens: 0, toolCalls: 0 };
  for (const usage of usages) {
    for (const key of Object.keys(total)) total[key] += count(usage?.[key]);
  }
  return total;
}

/** Whether nothing was used. */
export function isUnused(usage) {
  return !usage || (!usage.inputTokens && !usage.outputTokens && !usage.toolCalls);
}

/**
 * Run `fn` and add what it uses to `usage`, while it runs.
 *
 * @template T
 * @param {{inputTokens: number, outputTokens: number, toolCalls: number}} usage - changed in place
 * @param {() => T} fn
 * @returns {T}
 */
export function withWorkUsage(usage, fn) {
  return scope.run([...(scope.getStore() || []), usage], fn);
}

/**
 * Count a finished model call for the work it was made in.
 *
 * @param {Object|null} usage - normalized usage (`loop/llmUsage.js`)
 */
export function countModelCall(usage) {
  for (const work of scope.getStore() || []) {
    work.inputTokens += count(usage?.promptTokens);
    work.outputTokens += count(usage?.completionTokens);
  }
}

/**
 * Count a tool call that is about to run, for the work and the chat it is
 * made in.
 *
 * @param {Object} call
 * @param {string} call.toolId
 * @param {string|null} [call.runId]
 * @param {string|null} [call.chatId] - the chat of the run; the one the work is for wins
 */
export function countToolCall({ toolId, runId = null, chatId = null }) {
  if (NOT_COUNTED.has(toolId)) return;
  for (const work of scope.getStore() || []) work.toolCalls += 1;
  noteToolCall({ runId, chatId: currentUsageAttribution().chatId || chatId });
}
