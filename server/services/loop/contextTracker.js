// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How full the model's context window is, as the server knows it.
 *
 * The client only sees the messages it sent and the answers it got back. A
 * turn that searches the web or reads pages fills the window with tool
 * results the client never holds, so the server — which owns the transcript —
 * reports the figure.
 *
 * The count is anchored on what the provider reports for the last model call
 * (`promptTokens`, exact). What was added to the transcript since — the
 * model's reply, tool results — is estimated. Before the first model call the
 * turn starts from the context stored with the previous answer and counts only
 * the system prompt and what came after that answer; without one (a first
 * turn, another model, a prompt the next turn does not resend as it was), the
 * whole transcript is estimated. Text whose count was stored with it (attachments,
 * project documents) is never tokenized again.
 *
 * Two figures come out of it. The live one (`estimate` / `recordStep` / `last`)
 * is the window of the call in progress, tool results included. `replay` is
 * what the *next* turn sends: later turns rebuild their prompt from the stored
 * messages (role + content), so a turn's tool calls and results are gone by
 * then. It is the first call's prompt (system prompt, history, this question)
 * plus the answer.
 *
 * @module services/loop/contextTracker
 */
import { computeContextUsage } from '../../../shared/contextUsage.js';
import {
  estimateTokens,
  estimateTokensFor,
  estimateTokensMemo,
  estimateTokensSampled,
  estimateTokensWithKnown,
  knownTokenParts,
  FULL_COUNT_MAX_CHARS
} from '../../../shared/tokenEstimator.js';

/**
 * Text a message puts into the prompt: its content plus the tool calls it
 * carries. The one definition the context figure and the compaction check
 * count by, so both find each other's count remembered on the message.
 * @param {Object} message
 * @returns {string}
 */
export function messageText(message) {
  if (!message || typeof message !== 'object') return '';
  const hasCalls = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
  // The common case returns the content itself: the remembered count is then
  // found by identity, without comparing a long string.
  if (typeof message.content === 'string' && !hasCalls) return message.content;
  const parts = [];
  if (typeof message.content === 'string') parts.push(message.content);
  else if (Array.isArray(message.content)) {
    for (const part of message.content) {
      if (typeof part === 'string') parts.push(part);
      else if (typeof part?.text === 'string') parts.push(part.text);
    }
  }
  if (hasCalls) {
    for (const call of message.tool_calls) {
      if (call?.function?.name) parts.push(call.function.name);
      if (typeof call?.function?.arguments === 'string') parts.push(call.function.arguments);
    }
  }
  return parts.join(' ');
}

/**
 * Estimated tokens of one message, remembered on it. Pieces whose count was
 * stored with them (an attachment, a project document; see
 * `setKnownTokenParts`) add that count and are not tokenized. A system
 * message is the same text turn after turn on a new object, so what is left of
 * it is also remembered by content.
 * @param {Object} message
 * @returns {number}
 */
export function estimateMessageTokens(message) {
  const text = messageText(message);
  const parts = knownTokenParts(message);
  const count = message?.role === 'system' ? estimateTokensMemo : estimateTokens;
  if (!parts) return estimateTokensFor(message, text, count);
  return estimateTokensFor(message, text, t => estimateTokensWithKnown(t, parts, count));
}

/**
 * Estimated tokens of a list of transcript messages (tool calls and results included).
 * @param {Array<Object>} messages
 * @returns {number}
 */
export function estimateTranscriptTokens(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return 0;
  return messages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
}

/**
 * A whole transcript counted with no earlier figure to start from. Up to
 * `FULL_COUNT_MAX_CHARS` of text that has no stored count, every message is
 * counted (and remembered); above it the text is counted from samples, about
 * 5 ms however long the chat (within a few percent), so the first token of a
 * long chat is not held up by the count.
 * @param {Array<Object>} messages
 * @returns {number}
 */
function countFreshTranscript(messages) {
  let chars = 0;
  for (const m of messages) {
    if (!knownTokenParts(m)) chars += messageText(m).length;
    if (chars > FULL_COUNT_MAX_CHARS) break;
  }
  if (chars <= FULL_COUNT_MAX_CHARS) return estimateTranscriptTokens(messages);
  let known = 0;
  const texts = [];
  for (const m of messages) {
    const parts = knownTokenParts(m);
    if (parts) known += estimateMessageTokens(m);
    else texts.push(messageText(m));
  }
  return known + estimateTokensSampled(texts.join(' '));
}

/**
 * The answer a turn's context starts from: the last assistant message with
 * text. The route picks the stored context by it, the tracker the place in
 * the transcript where that context ends, so both find the same answer.
 * @param {Object} message
 * @returns {boolean}
 */
export function isPriorAnswer(message) {
  return (
    message?.role === 'assistant' &&
    typeof message.content === 'string' &&
    message.content.trim() !== ''
  );
}

/**
 * The stored context of the previous answer, if this turn can start from it:
 * it says what the model's prompt held when that answer was written (system
 * prompt, history, question, the answer), with the system prompt's share
 * (`systemTokens`). That share is only stored for a prompt the next turn
 * resends as it was (see `replay`). Not when it was counted for another model.
 */
function usablePrior(prior, model, contextWindow) {
  if (!prior || typeof prior !== 'object') return null;
  const inputTokens = Number(prior.inputTokens);
  const systemTokens = Number(prior.systemTokens);
  if (!(inputTokens > 0) || !Number.isFinite(systemTokens) || systemTokens < 0) return null;
  if (Number(prior.contextWindow) !== contextWindow) return null;
  if (!model?.id || prior.modelId !== model.id) return null;
  return { inputTokens, systemTokens };
}

const isSystem = m => m?.role === 'system';

/** The parts of the context window a breakdown names (#4486), in display order. */
export const CONTEXT_PARTS = Object.freeze([
  'instructions',
  'tools',
  'conversation',
  'toolResults'
]);

/** Tool definitions counted once per offered list (the loop keeps one array per run). */
const toolDefinitionCounts = new WeakMap();

/**
 * Estimated tokens of the tool definitions offered to the model: name,
 * description and parameters of each, as the provider receives them.
 * @param {Array<Object>} tools
 * @returns {number}
 */
export function estimateToolDefinitionTokens(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return 0;
  const known = toolDefinitionCounts.get(tools);
  if (known && known.length === tools.length) return known.tokens;
  let tokens = 0;
  for (const tool of tools) {
    if (!tool || typeof tool !== 'object') continue;
    const definition = {
      name: tool.id ?? tool.name,
      description: typeof tool.description === 'string' ? tool.description : tool.description?.en,
      parameters: tool.parameters
    };
    tokens += estimateTokensMemo(JSON.stringify(definition));
  }
  toolDefinitionCounts.set(tools, { length: tools.length, tokens });
  return tokens;
}

/** Whether a transcript message belongs to a tool call: the call or its result. */
const isToolTraffic = m =>
  m?.role === 'tool' ||
  (m?.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0);

/**
 * Whole-number parts that add up to `total` exactly, in proportion to `raw`.
 * Rounding is settled on the largest part. Null when nothing can be split.
 * @param {Object<string, number>} raw
 * @param {number} total
 * @returns {Object<string, number>|null}
 */
export function scaleBreakdown(raw, total) {
  const sum = CONTEXT_PARTS.reduce((acc, key) => acc + Math.max(0, Number(raw?.[key]) || 0), 0);
  const target = Math.max(0, Math.round(Number(total) || 0));
  if (!(sum > 0) || !(target > 0)) return null;
  const parts = {};
  let assigned = 0;
  for (const key of CONTEXT_PARTS) {
    parts[key] = Math.floor((Math.max(0, Number(raw[key]) || 0) * target) / sum);
    assigned += parts[key];
  }
  const largest = CONTEXT_PARTS.reduce((a, b) => (parts[b] > parts[a] ? b : a));
  parts[largest] += target - assigned;
  return parts;
}

/**
 * What fills the context window (#4486): instructions (system prompt), tool
 * definitions, the conversation (history and question, attachments included)
 * and this turn's tool calls and results. Each part is estimated, then scaled
 * so the parts add up to `inputTokens`, the figure the indicator shows.
 * @param {Object} params
 * @param {Array<Object>} params.messages - the transcript
 * @param {Array<Object>} [params.tools] - the tools offered to the model
 * @param {number} params.inputTokens - the figure the parts must add up to
 * @returns {Object<string, number>|null}
 */
export function contextBreakdown({ messages, tools, inputTokens }) {
  if (!Array.isArray(messages)) return null;
  const raw = {
    instructions: 0,
    tools: estimateToolDefinitionTokens(tools),
    conversation: 0,
    toolResults: 0
  };
  // Bounded like `countFreshTranscript`: past FULL_COUNT_MAX_CHARS of text with
  // no stored count, a message weighs about a token per four characters. The
  // parts are only shares of the counted figure, so that is close enough.
  let chars = 0;
  for (const message of messages) {
    let tokens;
    if (isSystem(message) || knownTokenParts(message)) {
      tokens = estimateMessageTokens(message);
    } else {
      const length = messageText(message).length;
      chars += length;
      tokens =
        chars > FULL_COUNT_MAX_CHARS ? Math.ceil(length / 4) : estimateMessageTokens(message);
    }
    if (isSystem(message)) raw.instructions += tokens;
    else if (isToolTraffic(message)) raw.toolResults += tokens;
    else raw.conversation += tokens;
  }
  return scaleBreakdown(raw, inputTokens);
}

/**
 * Tracker for one chat turn.
 *
 * Before the first model call there is no provider count yet. With the
 * previous answer's stored context (`prior`) the turn starts from it: the
 * prompt that answer was written for plus the answer is what this turn resends,
 * so only the system prompt (which may have changed) and the messages after
 * that answer are counted. Without it the whole transcript is counted.
 *
 * @param {Object} model - the resolved model (`contextWindow`, `maxOutputTokens`)
 * @param {Object} [options]
 * @param {Object|null} [options.prior] - the `context` stored with the last
 *   answer of the history this turn sends (null: no history, a history the
 *   file budget or a repeated host item changed, or a turn that continues a
 *   stored transcript)
 * @param {boolean} [options.resent] - the next turn resends this turn's
 *   prompt as it was: the whole history, nothing of it left out, no context
 *   only this turn carries, not a continued transcript. Only then does
 *   `replay` store the system share a next turn can start from.
 * @returns {{
 *   recordStep: (usage: Object|null|undefined, messageCount: number) => Object|null,
 *   estimate: (messages: Array<Object>) => Object|null,
 *   last: () => Object|null,
 *   useModel: (model: Object) => void,
 *   replay: (answerText: string) => Object|null
 * }}
 */
export function createContextTracker(model, { prior = null, resent = false } = {}) {
  let contextWindow = Number(model?.contextWindow) || 0;
  let maxOutputTokens = Number(model?.maxOutputTokens) || 0;
  let previous = usablePrior(prior, model, contextWindow);
  // Where the history the previous answer counted ends in the transcript (the
  // index of that answer), fixed by the first estimate: later steps append.
  let boundary = -1;
  // The last exact count: the prompt the provider counted, and how many
  // transcript messages that prompt held.
  let anchor = null;
  let latest = null;
  // The prompt the turn started from: what a later turn resends of it, and
  // the system prompt's share of it; `fromPrior` when that figure was carried
  // over from the previous answer rather than counted.
  let start = null;
  // The tool definitions' share, as last reported: a next turn offers them again.
  let toolTokens = 0;

  const state = (inputTokens, source) => {
    if (!contextWindow) return null;
    const usage = computeContextUsage({ contextWindow, inputTokens, maxOutputTokens });
    latest = {
      contextWindow: usage.contextWindow,
      inputTokens: usage.inputTokens,
      maxOutputTokens: usage.maxOutputTokens,
      source
    };
    return latest;
  };

  /** The transcript before any provider count: see the tracker's description. */
  const unanchored = messages => {
    const system = messages.filter(isSystem);
    const systemTokens = estimateTranscriptTokens(system);
    if (!start && previous) boundary = messages.findLastIndex(isPriorAnswer);
    const fromPrior = Boolean(previous) && boundary >= 0;
    const body = fromPrior
      ? previous.inputTokens -
        previous.systemTokens +
        estimateTranscriptTokens(messages.slice(boundary + 1).filter(m => !isSystem(m)))
      : countFreshTranscript(messages.filter(m => !isSystem(m)));
    return { tokens: Math.max(0, systemTokens + body), systemTokens, fromPrior };
  };

  return {
    /**
     * A model call finished. Its reply joins the context, so the window holds
     * the prompt the provider counted plus what it answered.
     * @param {Object|null|undefined} usage - the call's normalized usage
     * @param {number} messageCount - transcript messages in that call's prompt
     */
    recordStep(usage, messageCount) {
      const prompt = Number(usage?.promptTokens) || 0;
      if (usage?.source === 'estimate' || prompt <= 0) return latest;
      anchor = { tokens: prompt, messageCount };
      // The first call the provider counted is the turn's start, even when the
      // pre-call estimate stood in for it until now.
      if (!start || start.source !== 'provider') {
        start = { tokens: prompt, source: 'provider', systemTokens: start?.systemTokens };
      }
      // Reasoning tokens are part of `completionTokens` but never of the
      // transcript: the reply that joins the context is the visible output.
      const reasoning = Number(usage.reasoningTokens) || 0;
      const reply = Math.max(0, (Number(usage.completionTokens) || 0) - reasoning);
      return state(prompt + reply, 'provider');
    },
    /**
     * The window as the next model call would find it.
     * @param {Array<Object>} messages - the transcript so far
     */
    estimate(messages) {
      if (!Array.isArray(messages)) return latest;
      if (!anchor) {
        const { tokens, systemTokens, fromPrior } = unanchored(messages);
        if (!start) start = { tokens, source: 'estimate', systemTokens, fromPrior };
        return state(tokens, 'estimate');
      }
      const added = estimateTranscriptTokens(messages.slice(anchor.messageCount));
      return state(anchor.tokens + added, 'provider');
    },
    last: () => latest,
    /**
     * Another model took over the turn (a failover): the window is that
     * model's from here on. The previous answer's count was another model's,
     * so it is no longer a starting point: before a provider count, the
     * figures so far are dropped rather than carried over to the new window.
     * A model without a known window has no figure.
     * @param {Object} next - the model that answers now
     */
    useModel(next) {
      contextWindow = Number(next?.contextWindow) || 0;
      maxOutputTokens = Number(next?.maxOutputTokens) || 0;
      if (!anchor) {
        previous = null;
        start = null;
        latest = null;
        return;
      }
      latest = latest && contextWindow ? state(latest.inputTokens, latest.source) : null;
    },
    /**
     * The live figure with what fills it (#4486), for the transcript and the
     * tools the next call sends. Remembers the tools' share for `replay`.
     * @param {Object|null} figure - what `estimate` / `recordStep` returned
     * @param {Array<Object>} messages
     * @param {Array<Object>} [tools]
     * @returns {Object|null}
     */
    withBreakdown(figure, messages, tools) {
      if (!figure) return figure;
      toolTokens = estimateToolDefinitionTokens(tools);
      const breakdown = contextBreakdown({ messages, tools, inputTokens: figure.inputTokens });
      return breakdown ? { ...figure, breakdown } : figure;
    },
    /**
     * The transcript was compacted in place (#3819): the messages the last
     * provider count held are now `freedTokens` smaller, while their number
     * stayed the same. Without this the next estimate would add what came
     * after to the old, larger count until the next model call. Only what
     * was freed inside that count counts: a message added after it is
     * estimated as it is now, already shortened.
     * @param {number} freedTokens
     * @param {Array<[number, number]>} [freedByMessage] - [message index, tokens freed];
     *   negative where a message grew (the one that carries the digest)
     */
    compacted(freedTokens, freedByMessage) {
      if (!anchor) return;
      const net = Array.isArray(freedByMessage)
        ? freedByMessage
            .filter(([index]) => index < anchor.messageCount)
            .reduce((sum, [, tokens]) => sum + (Number(tokens) || 0), 0)
        : Math.max(0, Number(freedTokens) || 0);
      const change = Math.floor(net);
      if (change !== 0) anchor = { ...anchor, tokens: Math.max(0, anchor.tokens - change) };
    },
    /**
     * The window as the next turn will find it: the prompt this turn started
     * from plus its answer, and the system prompt's share of it (what the next
     * turn replaces with its own). Tool calls and results of this turn are not
     * in it. The share, which lets the next turn start from this figure, is
     * left out when the next turn does not resend this prompt as it was
     * (`resent`) and when the figure is an estimate carried over from the
     * previous answer: its error would be carried into every later turn.
     * @param {string} answerText - the answer stored with the turn
     * @returns {Object|null}
     */
    replay(answerText) {
      if (!contextWindow || !start) return null;
      const answer = typeof answerText === 'string' ? estimateTokens(answerText) : 0;
      const anchors =
        resent &&
        Number.isFinite(start.systemTokens) &&
        (start.source === 'provider' || !start.fromPrior);
      const inputTokens = start.tokens + answer;
      // What the next turn resends: its instructions, the tools again and the
      // conversation with this answer; this turn's tool results are gone.
      const instructions = Number.isFinite(start.systemTokens) ? start.systemTokens : 0;
      const breakdown = scaleBreakdown(
        {
          instructions,
          tools: toolTokens,
          conversation: Math.max(0, inputTokens - instructions - toolTokens),
          toolResults: 0
        },
        inputTokens
      );
      return {
        contextWindow,
        inputTokens,
        maxOutputTokens,
        source: start.source,
        ...(breakdown ? { breakdown } : {}),
        ...(typeof model?.id === 'string' && model.id ? { modelId: model.id } : {}),
        ...(anchors ? { systemTokens: start.systemTokens } : {})
      };
    }
  };
}
