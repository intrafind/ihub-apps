// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Generic Tool Calling System
 *
 * This module provides a generic interface for tool/function calling across different
 * LLM providers (OpenAI, Anthropic, Google, Mistral). It handles bidirectional
 * conversion between provider-specific formats and a normalized generic format.
 */

/**
 * Generic tool definition format
 * This is our normalized internal format that can represent tools for any provider
 *
 * @typedef {Object} GenericTool
 * @property {string} id - Unique identifier for the tool
 * @property {string} name - Function name (must be valid identifier)
 * @property {string} description - Human-readable description
 * @property {Object} parameters - JSON Schema for parameters
 * @property {Object} [metadata] - Provider-specific metadata
 */

/**
 * Generic tool call format
 * This represents a tool call in a normalized way across providers
 *
 * @typedef {Object} GenericToolCall
 * @property {string} id - Unique identifier for this tool call
 * @property {string} name - Name of the function being called
 * @property {Object} arguments - Arguments for the function call
 * @property {number} [index] - Index for streaming/chunked responses
 * @property {Object} [metadata] - Provider-specific metadata
 */

/**
 * Generic tool result format
 * This represents the result of a tool execution
 *
 * @typedef {Object} GenericToolResult
 * @property {string} tool_call_id - ID of the tool call this responds to
 * @property {string} name - Name of the tool that was called
 * @property {*} content - The result content (any type)
 * @property {boolean} [is_error] - Whether this is an error result
 * @property {Object} [metadata] - Provider-specific metadata
 */

/**
 * Generic streaming response format
 * This normalizes streaming responses across providers
 *
 * @typedef {Object} GenericStreamingResponse
 * @property {string[]} content - Array of text content chunks
 * @property {string[]} thinking - Array of thinking content chunks (for models with reasoning support)
 * @property {GenericToolCall[]} tool_calls - Array of tool calls
 * @property {boolean} complete - Whether the response is complete
 * @property {boolean} error - Whether there was an error
 * @property {string|null} errorMessage - Error message if error occurred
 * @property {string|null} finishReason - Normalized finish reason ('stop', 'length', 'tool_calls', 'content_filter', 'pause_turn')
 * @property {Object} [metadata] - Provider-specific metadata for handling streaming state
 */

/**
 * Normalize a tool name to be compatible with all providers
 * @param {string} name - Original tool name
 * @returns {string} Normalized name
 */
export function normalizeToolName(name) {
  const normalized = (name || '').replace(/[^A-Za-z0-9_.-]/g, '_');

  // Ensure name starts with letter or underscore (Google requirement)
  if (normalized && !/^[A-Za-z_]/.test(normalized)) {
    return `tool_${normalized}`;
  }

  // Ensure name is not empty
  return normalized || 'unnamed_tool';
}

/**
 * Create a generic tool definition
 * @param {string} id - Tool identifier
 * @param {string} name - Tool name
 * @param {string} description - Tool description
 * @param {Object} parameters - JSON Schema for parameters
 * @param {Object} [metadata] - Provider-specific metadata
 * @returns {GenericTool} Generic tool definition
 */
export function createGenericTool(id, name, description, parameters = {}, metadata = {}) {
  return {
    id,
    name: normalizeToolName(name),
    description: description || '',
    parameters: parameters || { type: 'object', properties: {} },
    metadata
  };
}

/**
 * Create a generic tool call
 * @param {string} id - Tool call identifier
 * @param {string} name - Function name
 * @param {Object} arguments_ - Function arguments
 * @param {number} [index] - Index for streaming
 * @param {Object} [metadata] - Provider-specific metadata
 * @returns {GenericToolCall} Generic tool call
 */
export function createGenericToolCall(id, name, arguments_, index = 0, metadata = {}) {
  // Handle __raw_arguments pattern for streaming
  let functionArguments;
  if (arguments_ && arguments_.__raw_arguments) {
    functionArguments = arguments_.__raw_arguments;
  } else {
    functionArguments =
      typeof arguments_ === 'string' ? arguments_ : JSON.stringify(arguments_ || {});
  }

  return {
    id,
    name: normalizeToolName(name),
    arguments: arguments_ || {},
    index,
    metadata,
    // Add OpenAI-compatible format for tool-loop compatibility
    function: {
      name: normalizeToolName(name),
      arguments: functionArguments
    }
  };
}

/**
 * Create a generic tool result
 * @param {string} tool_call_id - ID of the tool call
 * @param {string} name - Tool name
 * @param {*} content - Result content
 * @param {boolean} [is_error] - Whether this is an error
 * @param {Object} [metadata] - Provider-specific metadata
 * @returns {GenericToolResult} Generic tool result
 */
export function createGenericToolResult(
  tool_call_id,
  name,
  content,
  is_error = false,
  metadata = {}
) {
  return {
    tool_call_id,
    name: normalizeToolName(name),
    content,
    is_error,
    metadata
  };
}

/**
 * Serialize tool-call arguments for an OpenAI-format request. The wire field is
 * a JSON string: a call the model made without arguments goes out as `'{}'`,
 * never `''`. OpenAI tolerates `''`; strict OpenAI-compatible servers (Ollama)
 * parse it and reject the whole request.
 *
 * @param {string|Object|null|undefined} args - Arguments as recorded in history
 * @returns {string} JSON arguments
 */
export function serializeToolArguments(args) {
  if (typeof args === 'string') return args.trim() ? args : '{}';
  if (args && typeof args === 'object') return JSON.stringify(args);
  return '{}';
}

/**
 * Give every OpenAI-format tool call replayed in message history JSON
 * arguments (see {@link serializeToolArguments}). Returns the original array
 * when nothing needs fixing so the common path allocates nothing.
 *
 * @param {Object[]} toolCalls - OpenAI-format tool calls (`{ id, type, function }`)
 * @returns {Object[]} Tool calls whose `function.arguments` is a JSON string
 */
export function withSerializedToolArguments(toolCalls) {
  if (!Array.isArray(toolCalls)) return toolCalls;
  const needsFix = call =>
    call?.function &&
    typeof call.function === 'object' &&
    serializeToolArguments(call.function.arguments) !== call.function.arguments;
  if (!toolCalls.some(needsFix)) return toolCalls;
  return toolCalls.map(call =>
    needsFix(call)
      ? {
          ...call,
          function: {
            ...call.function,
            arguments: serializeToolArguments(call.function.arguments)
          }
        }
      : call
  );
}

/**
 * Build the generic `metadata.usage` object a converter hands downstream.
 *
 * Conventions every converter follows, so the numbers compare across providers:
 * - `promptTokens` is the **whole** input, cached tokens included (Anthropic
 *   and Bedrock report the uncached part only; their converters add the cache
 *   counts back before calling this).
 * - `completionTokens` is the whole output, reasoning tokens included.
 * - `cacheReadTokens` / `cacheWriteTokens` / `reasoningTokens` /
 *   `webSearchRequests` are optional and only set when the provider reported
 *   them, so "not reported" stays distinguishable from "zero".
 *
 * @param {Object} counts
 * @param {number} [counts.promptTokens]
 * @param {number} [counts.completionTokens]
 * @param {number} [counts.totalTokens] - defaults to prompt + completion
 * @param {number} [counts.cacheReadTokens]
 * @param {number} [counts.cacheWriteTokens]
 * @param {number} [counts.reasoningTokens]
 * @param {number} [counts.webSearchRequests]
 * @returns {{promptTokens:number, completionTokens:number, totalTokens:number,
 *   cacheReadTokens?:number, cacheWriteTokens?:number, reasoningTokens?:number,
 *   webSearchRequests?:number}}
 */
export function createGenericUsage({
  promptTokens,
  completionTokens,
  totalTokens,
  ...optional
} = {}) {
  const count = value =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
  const prompt = count(promptTokens) ?? 0;
  const completion = count(completionTokens) ?? 0;
  const total = count(totalTokens);
  const usage = {
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: total !== undefined && total >= prompt + completion ? total : prompt + completion
  };
  for (const key of [
    'cacheReadTokens',
    'cacheWriteTokens',
    'reasoningTokens',
    'webSearchRequests'
  ]) {
    const value = count(optional[key]);
    if (value !== undefined) usage[key] = value;
  }
  return usage;
}

/**
 * Create a generic streaming response
 * @param {string[]} content - Content chunks
 * @param {string[]} thinking - Thinking chunks
 * @param {GenericToolCall[]} tool_calls - Tool calls
 * @param {boolean} complete - Whether complete
 * @param {boolean} error - Whether error occurred
 * @param {string|null} errorMessage - Error message
 * @param {string|null} finishReason - Finish reason
 * @returns {GenericStreamingResponse} Generic streaming response
 */
export function createGenericStreamingResponse(
  content = [],
  thinking = [],
  tool_calls = [],
  complete = false,
  error = false,
  errorMessage = null,
  finishReason = null,
  metadata = {}
) {
  return {
    content,
    thinking,
    tool_calls,
    complete,
    error,
    errorMessage,
    finishReason,
    metadata
  };
}

/**
 * The HTTP status an error frame of an OpenAI-compatible stream stands for: the
 * server had answered 200 before it failed. vLLM names it in `code`, OpenAI
 * names the kind of error in `type`.
 *
 * @param {{code?: number|string, type?: string}} error - The frame's `error`
 * @returns {{errorStatus?: number}} To merge into the response; empty when the frame says nothing
 */
export function errorFrameStatus({ code, type }) {
  const status = Number(code);
  if (Number.isInteger(status) && status >= 400 && status <= 599) return { errorStatus: status };
  return type === 'server_error' ? { errorStatus: 500 } : {};
}

/**
 * Raw provider finish reasons that mean the model FAILED to produce a usable
 * answer (as opposed to a normal `stop`/`length`/`content_filter`/`tool_calls`).
 *
 * These have no clean cross-provider mapping, so `normalizeFinishReason` passes
 * them through unchanged. A stream can therefore complete carrying one of these
 * with empty content — most notably Gemini's `MALFORMED_FUNCTION_CALL`, which
 * fires intermittently (often on a resend) when the model tries to emit a
 * function call it cannot form. Handlers use this set to surface a clear error
 * instead of a silent empty answer.
 *
 * Kept uppercase to match the raw provider strings. `SAFETY`/`RECITATION` are
 * intentionally excluded — they normalize to `content_filter` and are handled
 * separately.
 */
export const FAILURE_FINISH_REASONS = new Set([
  'MALFORMED_FUNCTION_CALL',
  'UNEXPECTED_TOOL_CALL',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'IMAGE_SAFETY',
  'OTHER'
]);

/**
 * Whether a (possibly normalized) finish reason indicates the model failed to
 * produce a usable answer. Accepts any case.
 * @param {string|null|undefined} finishReason
 * @returns {boolean}
 */
export function isFailureFinishReason(finishReason) {
  if (!finishReason || typeof finishReason !== 'string') return false;
  return FAILURE_FINISH_REASONS.has(finishReason.toUpperCase());
}

/**
 * Normalize finish reasons across providers
 * @param {string} providerFinishReason - Provider-specific finish reason
 * @param {string} provider - Provider name
 * @returns {string} Normalized finish reason
 */
//FIXME: This function is used to normalize finish reasons from different providers. the specific handling should be done in the provider-specific adapters.
export function normalizeFinishReason(providerFinishReason, provider) {
  if (!providerFinishReason) return null;

  const reason = providerFinishReason.toLowerCase();

  // Common mappings
  if (reason === 'stop' || reason === 'end_turn') return 'stop';
  if (reason === 'length' || reason === 'max_tokens') return 'length';
  if (reason === 'tool_calls' || reason === 'tool_use') return 'tool_calls';
  if (reason === 'content_filter' || reason === 'safety' || reason === 'recitation')
    return 'content_filter';
  // A server-tool turn the provider paused (Anthropic web search); LLMClient
  // continues it on a new request, so this never ends a turn on its own.
  if (reason === 'pause_turn') return 'pause_turn';

  // Provider-specific mappings
  switch (provider) {
    case 'google':
      if (reason === 'stop') return 'stop';
      if (reason === 'max_tokens') return 'length';
      if (reason === 'safety' || reason === 'recitation') return 'content_filter';
      break;
    case 'anthropic':
      if (reason === 'end_turn') return 'stop';
      if (reason === 'tool_use') return 'tool_calls';
      if (reason === 'max_tokens') return 'length';
      break;
  }

  // Return original if no mapping found
  return providerFinishReason;
}

/**
 * Whether a value is a localized text, `{ en: '…', de: '…' }`.
 * @param {unknown} value
 * @returns {boolean}
 */
function isLocalizedText(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length > 0 &&
    entries.every(
      ([key, text]) => /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(key) && typeof text === 'string'
    )
  );
}

/**
 * JSON Schema wants `description` and `title` as strings, and strict
 * providers (Mistral) reject the whole request otherwise. Tools are
 * localized before they reach a converter; a `{ en, de }` text that slipped
 * through is resolved to English here instead of failing the turn (#3975).
 * @param {Object} node - A schema node, changed in place
 */
function plainSchemaTexts(node) {
  for (const key of ['description', 'title']) {
    if (isLocalizedText(node[key])) {
      node[key] = node[key].en ?? Object.values(node[key])[0];
    }
  }
}

/** Keywords whose value maps names (not keywords) to schemas. */
const SCHEMA_MAP_KEYS = new Set([
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas'
]);

/** Schema keywords whose values are literal data, never schemas. */
const LITERAL_SCHEMA_KEYS = new Set(['enum', 'const', 'default', 'examples']);

/**
 * Deep-clone a JSON Schema and recursively visit every schema node, letting
 * `visitSchemaNode` mutate it in place. This is the provider-agnostic part of
 * schema sanitization; provider-specific field deletions/normalizations live
 * in each converter's own `sanitizeSchema()` (see AnthropicConverter.js,
 * GoogleConverter.js, etc.) and are passed in as `visitSchemaNode`.
 *
 * A node is a "schema" (where keywords like `title`/`format`/`minLength`
 * are JSON Schema annotations a provider might want to strip) only if it
 * declares a `type`. A `properties` container — whose keys ARE property
 * names — has no `type` of its own, so it is never passed to
 * `visitSchemaNode`. Otherwise a property literally named
 * `title`/`format`/`minLength` would get deleted from its parent's
 * `properties`, and any `required: ['title']` pointing at it would then fail
 * the provider's strict schema check.
 *
 * @param {Object} schema - JSON Schema
 * @param {(node: Object) => void} visitSchemaNode - mutates a schema node in place
 * @returns {Object} Sanitized schema
 */
export function cloneAndWalkSchema(schema, visitSchemaNode) {
  if (!schema || typeof schema !== 'object') {
    return { type: 'object', properties: {} };
  }

  const sanitized = JSON.parse(JSON.stringify(schema)); // Deep clone

  function isSchemaNode(obj) {
    return obj && typeof obj === 'object' && typeof obj.type === 'string';
  }

  function walk(obj, parentKey, parentIsMap = false) {
    if (!obj || typeof obj !== 'object') return obj;

    // Inside a `properties` container, each key is a user-defined property
    // name (e.g. `title`, `body`). Recurse into the children but do NOT
    // treat keys of this container as schema keywords.
    // `$defs`, `definitions`, `dependentSchemas` and `patternProperties` are
    // such maps too: their keys are names, their values schemas. An entry of
    // such a map is always a schema, even when its name is `$defs` or
    // `properties` (a parameter may be called that).
    const isPropertiesContainer =
      !parentIsMap && SCHEMA_MAP_KEYS.has(parentKey) && !isSchemaNode(obj);

    if (!isPropertiesContainer) {
      plainSchemaTexts(obj);
      visitSchemaNode(obj);
    }

    // Recursively walk nested objects. The values of `enum`, `const`,
    // `default` and `examples` are data the model may send, not schemas:
    // they are kept as written (a property *named* `default` is still walked).
    for (const key in obj) {
      if (!isPropertiesContainer && LITERAL_SCHEMA_KEYS.has(key)) continue;
      if (obj[key] && typeof obj[key] === 'object') {
        if (Array.isArray(obj[key])) {
          obj[key] = obj[key].map(item => walk(item, key));
        } else {
          obj[key] = walk(obj[key], key, isPropertiesContainer);
        }
      }
    }

    return obj;
  }

  return walk(sanitized);
}

/**
 * The function a tool choice asks for by name: OpenAI's
 * `{ type: 'function', function: { name } }`, the Responses API's
 * `{ type: 'function', name }` or Anthropic's `{ type: 'tool', name }`.
 *
 * @param {string|Object} [toolChoice] - Tool choice as handed to an adapter
 * @returns {string|undefined} The function name, undefined for `auto`/`required`/`none`
 */
export function getNamedToolChoice(toolChoice) {
  if (!toolChoice || typeof toolChoice !== 'object') return undefined;
  const name = toolChoice.function?.name ?? toolChoice.name;
  return typeof name === 'string' && name ? name : undefined;
}
