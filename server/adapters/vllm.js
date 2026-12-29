// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * vLLM API adapter
 *
 * vLLM exposes an OpenAI-compatible API. Modern vLLM (v0.12.0+) accepts the
 * standard `response_format: { type: "json_schema", json_schema: { ... } }`
 * shape and enforces the schema server-side via its structured-outputs
 * backend (xgrammar / guidance / outlines, selected automatically). Older
 * versions accepted the now-removed `guided_json` extra parameter; we don't
 * target those.
 */
import { convertToolsFromGeneric } from './toolCalling/index.js';
import { BaseAdapter } from './BaseAdapter.js';
import { formatOpenAICompatibleMessages } from './openaiCompatibleMessages.js';
import logger from '../utils/logger.js';

/**
 * Reasoning tokens per `thinking.level`, sent as vLLM's `thinking_token_budget`.
 * vLLM ends the reasoning when the budget is spent and the model goes on to the
 * answer, so this is what makes the level do something on models whose chat
 * template ignores `reasoning_effort` (Qwen3).
 *
 * One table for every model. Qwen3.6 almost always thinks until the budget is
 * spent, so each level is in effect a latency setting. Measured on Qwen3.6 and
 * Gemma 4 on vLLM: structured steps (classification, extraction) gained
 * nothing beyond about 256 tokens, answers with source citations needed about
 * 2,000, and the longest reasoning seen was about 4,700 tokens (99th
 * percentile), which `high` stays above. `xhigh` is for the rare task that
 * needs more; it only reaches its budget when `max_tokens` is at least twice
 * that (see {@link THINKING_MAX_SHARE}).
 */
export const THINKING_LEVEL_BUDGETS = Object.freeze({
  minimal: 512,
  low: 1024,
  medium: 2048,
  high: 8192,
  xhigh: 16384
});

/** Level whose budget applies when none is set; matches `resolveReasoningEffort`'s default. */
export const DEFAULT_THINKING_LEVEL = 'medium';

/** Share of `max_tokens` the reasoning may use at most; the rest is the answer's. */
export const THINKING_MAX_SHARE = 0.5;

/**
 * Whether the model config asks for `thinking_token_budget`.
 *
 * Opt-in: vLLM rejects the field with HTTP 400 unless the server has a
 * reasoning config (a `--reasoning-parser` with start/end strings, such as
 * Qwen3's, or `--reasoning-config`), and iHub cannot see how the server was
 * started. `thinking.tokenBudget: true` turns it on; a `budgetTokens` number
 * does too.
 *
 * @param {Object} model - Model config
 * @returns {boolean}
 */
export function usesThinkingTokenBudget(model) {
  return model.thinking?.tokenBudget === true || Number.isInteger(model.thinking?.budgetTokens);
}

/**
 * The reasoning budget for one request.
 *
 * `thinking.budgetTokens` wins over the level; with neither, the
 * {@link DEFAULT_THINKING_LEVEL}'s budget applies, the same level
 * `reasoning_effort` falls back to. Whatever the source, the budget never
 * exceeds {@link THINKING_MAX_SHARE} of `max_tokens`, so an answer always has
 * at least the other half.
 *
 * @param {Object} model - Model config (`thinking.budgetTokens`)
 * @param {string|undefined} level - Resolved reasoning level (request or model)
 * @param {number} maxTokens - `max_tokens` of the request
 * @returns {number} Reasoning tokens
 */
export function resolveThinkingTokenBudget(model, level, maxTokens) {
  const ceiling = Math.max(1, Math.floor(maxTokens * THINKING_MAX_SHARE));
  const configured = model.thinking?.budgetTokens;
  const wanted = Number.isInteger(configured)
    ? configured
    : (THINKING_LEVEL_BUDGETS[String(level || '').toLowerCase()] ??
      THINKING_LEVEL_BUDGETS[DEFAULT_THINKING_LEVEL]);
  return Math.min(wanted, ceiling);
}

/**
 * Whether a request asks the chat template to keep the (empty) thinking block
 * of earlier answers, `preserve_thinking: true`.
 *
 * With thinking off, Qwen3.6's template starts the answer with an empty
 * `<think></think>` and leaves it out when the same answer is part of the
 * history. The next turn's prompt then differs from what vLLM has cached from
 * the start of the last answer on, and that part is read again. Opt-in
 * (`thinking.preserveThinking`): another model's template may not know the
 * argument, or may mean something else by it. With thinking on nothing is
 * sent: iHub does not send the reasoning of earlier answers back, so an empty
 * block would not match either.
 *
 * @param {Object} model - Model config
 * @param {Object} kwargs - `chat_template_kwargs` of the request so far
 * @returns {boolean}
 */
function keepsEmptyThinking(model, kwargs) {
  if (model.thinking?.preserveThinking !== true || kwargs.preserve_thinking !== undefined) {
    return false;
  }
  const values = Object.values(kwargs);
  return (
    kwargs.enable_thinking === false ||
    kwargs.thinking === false ||
    (values.length === 1 && values[0] === false)
  );
}

// How long a prompt lets later, shorter ones pass, in ms per token: about 2.5 s
// for 10,000 tokens and 30 s for 120,000. It is roughly the time one card needs
// to read the prompt, so a long one waits a while but never forever.
const WAIT_MS_PER_TOKEN = 0.25;
const CHARS_PER_TOKEN = 4;

/**
 * The scheduling priority of a request, for `shortPromptsFirst`.
 *
 * vLLM takes requests in the order they arrive and admits one only when its
 * whole prompt fits into the free cache. One 120,000-token file then holds up
 * every short question behind it. Started with `--scheduling-policy priority`,
 * vLLM orders by this number instead, smallest first. The number is the arrival
 * time plus a wait that grows with the prompt, so that short prompts overtake
 * long ones, and a long one keeps its place against whatever arrives later than
 * its wait.
 *
 * @param {Array<Object>} messages - Formatted messages of the request
 * @param {number} [now] - Arrival time in ms
 * @returns {number} Integer priority
 */
export function shortFirstPriority(messages, now = Date.now()) {
  let chars = 0;
  for (const { content } of messages) {
    if (typeof content === 'string') chars += content.length;
    else if (Array.isArray(content)) {
      for (const part of content) if (typeof part?.text === 'string') chars += part.text.length;
    }
  }
  return Math.round(now + (chars / CHARS_PER_TOKEN) * WAIT_MS_PER_TOKEN);
}

class VLLMAdapterClass extends BaseAdapter {
  /**
   * Format messages for vLLM API (same as OpenAI, including audio support —
   * gated behind `hasAudioData`, itself gated by a model's `supportsAudio`
   * flag, so this is a no-op unless a vLLM model config explicitly opts in)
   */
  formatMessages(messages, model) {
    return formatOpenAICompatibleMessages(messages, model, this);
  }

  /**
   * Create a completion request for vLLM
   */
  async createCompletionRequest(model, messages, apiKey, options = {}) {
    const { stream, tools, toolChoice, responseFormat, responseSchema, maxTokens } =
      this.extractRequestOptions(options);
    const sampling = this.resolveSampling(model);

    const formattedMessages = this.formatMessages(messages, model);
    this.debugLogMessages(messages, formattedMessages, 'vLLM');

    const body = {
      model: model.modelId,
      messages: formattedMessages,
      stream,
      max_tokens: maxTokens
    };
    // Unset sampling keys are left out so vLLM applies the model's own
    // `generation_config.json` — what the model vendor recommends.
    if (sampling.temperature !== undefined) body.temperature = sampling.temperature;
    if (sampling.topP !== undefined) body.top_p = sampling.topP;
    if (sampling.topK !== undefined) body.top_k = sampling.topK;
    // Opt-in: vLLM answers 400 to a priority unless it was started with
    // `--scheduling-policy priority`.
    if (model.shortPromptsFirst === true) body.priority = shortFirstPriority(formattedMessages);
    // iHub's own text watermark (#3331): decided from the model config alone.
    const marking = this.applyTextWatermark(body, model, options, sampling);

    // Request usage data in streaming responses when model supports it
    if (stream && model.supportsUsageTracking !== false) {
      body.stream_options = { include_usage: true };
    }

    // Thinking/reasoning support. vLLM emits reasoning in a separate field when
    // the server is started with a `--reasoning-parser`. Per-request enable/
    // disable is model-specific via `chat_template_kwargs` (Qwen3:
    // `enable_thinking`, Granite: `thinking`), so models that use a different
    // key can declare `thinking.chatTemplateKwargs` explicitly. Some models
    // (e.g. gpt-oss) also honor `reasoning_effort`.
    if (model.thinking?.enabled) {
      const thinkingEnabled = options.thinkingEnabled ?? true;
      let chatTemplateKwargs;
      if (model.thinking.chatTemplateKwargs !== undefined) {
        chatTemplateKwargs = { ...model.thinking.chatTemplateKwargs };
        // When the override is a single boolean toggle (e.g. Qwen3
        // `{ enable_thinking: true }` or Granite `{ thinking: true }`), apply the
        // per-request thinking toggle so app/user settings can still turn
        // reasoning off — the configured value acts as the default. Multi-key or
        // non-boolean overrides are treated as explicit operator config and passed
        // through unchanged.
        const keys = Object.keys(chatTemplateKwargs);
        if (keys.length === 1 && typeof chatTemplateKwargs[keys[0]] === 'boolean') {
          chatTemplateKwargs[keys[0]] = thinkingEnabled;
        }
      } else {
        chatTemplateKwargs = { enable_thinking: thinkingEnabled };
      }
      if (keepsEmptyThinking(model, chatTemplateKwargs)) {
        chatTemplateKwargs.preserve_thinking = true;
      }
      if (Object.keys(chatTemplateKwargs).length > 0) {
        body.chat_template_kwargs = chatTemplateKwargs;
      }
      const level = options.thinkingLevel ?? model.thinking.level;
      if (thinkingEnabled && level) {
        body.reasoning_effort = this.resolveReasoningEffort(options, model);
      }
      // A hard cap on the reasoning, in tokens. Qwen's chat template ignores
      // `reasoning_effort`, so without it a model can think through its whole
      // `max_tokens` and end with `finish_reason: length` and no answer.
      if (thinkingEnabled && usesThinkingTokenBudget(model)) {
        body.thinking_token_budget = resolveThinkingTokenBudget(model, level, maxTokens);
      }
      // Hide the reasoning text: vLLM still generates the reasoning tokens (so
      // answer quality is unchanged) but leaves them out of the response. The
      // user/app setting wins over the model default; only sent when false so
      // servers that predate `include_reasoning` see an unchanged request.
      // Skipped for structured output: vLLM 0.30 returns empty content when
      // `include_reasoning: false` is combined with `response_format`.
      const includeThoughts = options.thinkingThoughts ?? model.thinking.thoughts ?? true;
      const structured = responseSchema || responseFormat === 'json';
      if (thinkingEnabled && includeThoughts === false && !structured) {
        body.include_reasoning = false;
      }
    }

    // Use vLLM-specific tool conversion with schema sanitization
    if (tools && tools.length > 0) {
      body.tools = convertToolsFromGeneric(tools, 'local');
      if (toolChoice) {
        body.tool_choice = toolChoice;
      }
      logger.debug('Converted tools with schema sanitization', {
        component: 'VLLMAdapter',
        toolCount: tools.length
      });
    } else if (toolChoice) {
      body.tool_choice = toolChoice;
    }

    // Structured output: when a JSON schema is provided, ask vLLM to enforce
    // it server-side via the standard OpenAI `json_schema` response_format.
    // Without this, the model free-styles JSON and on long outputs (e.g. many
    // verbatim quotes) routinely produces unterminated strings that blow past
    // maxTokens. vLLM's xgrammar/guidance/outlines backend constrains the
    // generation grammar, which both fixes the truncation and trims wasted
    // tokens. Mirrors the OpenAI adapter, including the `additionalProperties:
    // false` enforcement that some schema backends require.
    if (responseSchema) {
      const schemaClone = this.enforceSchemaNoExtras(responseSchema);

      body.response_format = {
        type: 'json_schema',
        json_schema: {
          schema: schemaClone,
          name: 'response',
          strict: true
        }
      };
      logger.info('Using response schema for structured output', {
        component: 'VLLMAdapter'
      });
    } else if (responseFormat === 'json') {
      body.response_format = { type: 'json_object' };
    }

    // Note: Request body logging disabled to prevent exposing sensitive data in logs
    // logger.info('vLLM request body:', body);

    return {
      url: model.url,
      method: 'POST',
      headers: this.createRequestHeaders(apiKey),
      body,
      ...(marking ? { marking } : {})
    };
  }
}

const VLLMAdapter = new VLLMAdapterClass();
export default VLLMAdapter;
