// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `tools.choice: 'decide'`: before the first step of a turn, the model decides
 * whether to search the web.
 *
 * A small model that may search often does not, and answers from memory with
 * facts that are out of date. Forced to call a tool (`'required'`) it does
 * search, but then it also searches for "thank you", or writes a file nobody
 * asked for. So the question is a small model call of its own: the last
 * messages, the search tools and one tool that says "no search needed".
 *
 * - It searches: the call becomes the first step of the turn, in place of a
 *   call with the whole prompt.
 * - It does not, or the decision fails: the turn starts as it always did.
 *
 * @module services/loop/lookupDecision
 */
import { matchTool } from './toolArgs.js';
import { isToolChoiceRejection, markForcedToolUseUnavailable } from './toolChoice.js';

/** The way out of the forced call. */
export const ANSWER_DIRECTLY_TOOL = Object.freeze({
  id: 'answer_directly',
  name: 'answer_directly',
  description:
    'Answer without a web search: for thanks and small talk, for work on a text, file, code or calculation the user gives, for ideas and drafts, for questions about documents, projects or internal systems, and for general knowledge that does not change. Not for facts that can change or that depend on the year: prices, rates, laws, deadlines, versions, people in office, companies, products, news.',
  parameters: { type: 'object', properties: {} }
});

/** How many of the last messages the model sees, and how much of each. */
const MAX_MESSAGES = 5;
const MAX_CHARS = 1500;
/** Of the newest message: its start and its end, where a question usually stands. */
const MAX_NEWEST_CHARS = 6000;
const MAX_OUTPUT_TOKENS = 400;
/** A busy model server must not hold the answer up for longer than this. */
const TIMEOUT_MS = 30000;

function textOf(message) {
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  return message.content.map(part => part?.text || '').join('\n');
}

function shorten(text, max) {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  return `${text.slice(0, half)}\n[…]\n${text.slice(-half)}`;
}

/**
 * The short conversation the decision is made on.
 * @param {Object[]} messages - generic transcript
 * @param {Date} [now]
 * @returns {Object[]|null} null when it does not end with a message of the user
 */
export function decisionMessages(messages, now = new Date()) {
  const spoken = messages.filter(
    message =>
      (message.role === 'user' || message.role === 'assistant') &&
      !message._nudge &&
      textOf(message).trim()
  );
  if (spoken.at(-1)?.role !== 'user') return null;
  const recent = spoken.slice(-MAX_MESSAGES);
  return [
    {
      role: 'system',
      content: `You are a helpful assistant. Today is ${now.toISOString().slice(0, 10)}. Call one tool for the last message of the user.`
    },
    ...recent.map((message, i) => ({
      role: message.role,
      content: shorten(textOf(message), i === recent.length - 1 ? MAX_NEWEST_CHARS : MAX_CHARS)
    }))
  ];
}

/**
 * A model call that has ended already, in the shape the loop reads.
 * @param {Object} result
 * @returns {{result: () => Object} & AsyncIterable<Object>}
 */
export function decidedStream(result) {
  return { async *[Symbol.asyncIterator]() {}, result: () => result };
}

/**
 * Ask the model whether to search the web for its next answer.
 *
 * @param {Object} params
 * @param {Object} params.llmClient
 * @param {Object} params.model
 * @param {Object[]} params.messages - the transcript of the turn
 * @param {Object[]} params.searchTools - the web search tools on offer
 * @param {Object} params.options - adapter options of the turn
 * @param {string} [params.language]
 * @param {AbortSignal} [params.signal]
 * @param {number} [params.timeoutMs] - time limit of a model call of the turn
 * @param {Object} [params.telemetry]
 * @param {Object} params.logger
 * @returns {Promise<{decision: 'search'|'direct'|'failed'|null, response: Object|null}>}
 *   `response.toolCalls` holds only searches
 * @throws the abort error when the turn was stopped
 */
export async function decideLookup({
  llmClient,
  model,
  messages,
  searchTools,
  options,
  language,
  signal,
  timeoutMs,
  telemetry,
  logger
}) {
  const conversation = decisionMessages(messages);
  // Nothing to ask about, for example only a picture: no call, and no failure.
  if (!conversation) return { decision: null, response: null };
  let response;
  try {
    response = await llmClient.complete({
      model,
      messages: conversation,
      options: {
        ...options,
        tools: [...searchTools, ANSWER_DIRECTLY_TOOL],
        toolChoice: 'required',
        nativeWebSearch: null,
        // The form of the answer is not that of this decision.
        responseSchema: null,
        responseFormat: null,
        maxTokens: MAX_OUTPUT_TOKENS,
        thinkingEnabled: false
      },
      language,
      signal,
      timeoutMs: Math.min(Number(timeoutMs) || TIMEOUT_MS, TIMEOUT_MS),
      retries: 0,
      telemetry: { ...telemetry, purpose: 'search-decision' }
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    if (isToolChoiceRejection(err)) markForcedToolUseUnavailable(model.id, { reason: err.message });
    logger.warn('The model could not decide whether to search; it goes on without', {
      component: 'LookupDecision',
      modelId: model.id,
      code: err?.code,
      status: err?.status
    });
    return { decision: 'failed', response: null };
  }
  const calls = (response?.toolCalls || []).filter(call => call.function?.name?.trim());
  // Cut off at the output limit: the query may be half a query.
  const searches =
    response.finishReason === 'length'
      ? []
      : calls.filter(call => matchTool(call.function.name, searchTools));
  const direct = calls.some(call => call.function.name === ANSWER_DIRECTLY_TOOL.id);
  return {
    decision: searches.length > 0 ? 'search' : direct ? 'direct' : 'failed',
    response: { ...response, toolCalls: searches }
  };
}
