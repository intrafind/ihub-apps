// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * OpenAI Responses API Tool Calling Converter
 *
 * Handles bidirectional conversion between OpenAI Responses API's tool calling format
 * and the generic tool calling format. The Responses API uses internally-tagged format
 * (no nested function object) and is strict by default; a tool whose schema
 * strict mode cannot carry is sent with `strict: false`.
 */

import {
  createGenericTool,
  createGenericToolCall,
  createGenericStreamingResponse,
  createGenericUsage,
  normalizeFinishReason,
  cloneAndWalkSchema
} from './GenericToolCalling.js';
import logger from '../../utils/logger.js';
import { parseJsonAsync } from '../../utils/asyncJson.js';
import { citationMarkers, linkTargets, urlKey } from '../../../shared/sources/index.js';
import { progressEntry, utf8Bytes } from './toolCallProgress.js';

/**
 * Sanitize a JSON Schema for the OpenAI Responses API's tool `parameters`.
 * The Responses API has no known schema restrictions beyond strict mode
 * (handled separately by `isStrictCompatible`), so this currently only
 * deep-clones the schema — kept as an explicit hook for future rules.
 * @param {Object} schema - JSON Schema
 * @returns {Object} Sanitized schema
 */
export function sanitizeSchema(schema) {
  return cloneAndWalkSchema(schema, () => {});
}

/**
 * Whether a tool's parameter schema can be sent in strict mode without
 * changing what the model may send.
 *
 * Strict mode needs every object to list its properties, to allow no others
 * and to require all of them. A schema that does not meet that as written
 * is sent with `strict: false`: forcing it would either reject the tool
 * (a free-form object has no `properties` to require, issue #3973) or make
 * the model fill parameters that are meant to be optional.
 *
 * @param {Object} schema - Sanitized JSON schema
 * @returns {boolean}
 */
const STRICT_UNSUPPORTED_KEYWORDS = [
  'allOf',
  'oneOf',
  'not',
  'if',
  'then',
  'else',
  '$ref',
  '$defs',
  'definitions',
  'dependentRequired',
  'dependentSchemas',
  'unevaluatedProperties',
  'unevaluatedItems'
];

export function isStrictCompatible(schema) {
  if (!schema || typeof schema !== 'object') return false;
  let compatible = true;

  function check(obj) {
    if (!compatible || !obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      obj.forEach(check);
      return;
    }
    // Keywords strict mode does not support, and references whose target
    // this check does not follow: sent without strict mode.
    if (STRICT_UNSUPPORTED_KEYWORDS.some(key => obj[key] !== undefined)) {
      compatible = false;
      return;
    }
    if (obj.type === 'object' || (Array.isArray(obj.type) && obj.type.includes('object'))) {
      const properties = obj.properties;
      if (!properties || typeof properties !== 'object' || !Object.keys(properties).length) {
        compatible = false; // free-form object, or one strict mode would empty
        return;
      }
      if (obj.additionalProperties !== undefined && obj.additionalProperties !== false) {
        compatible = false; // a map
        return;
      }
      if (obj.patternProperties) {
        compatible = false;
        return;
      }
      const required = new Set(Array.isArray(obj.required) ? obj.required : []);
      if (Object.keys(properties).some(key => !required.has(key))) {
        compatible = false; // optional parameters
        return;
      }
      Object.values(properties).forEach(check);
    }
    if (obj.items) check(obj.items);
    if (Array.isArray(obj.anyOf)) obj.anyOf.forEach(check);
  }

  check(schema);
  return compatible;
}

/**
 * Add strict mode requirements to a schema that {@link isStrictCompatible}
 * accepted: `additionalProperties: false` on every object.
 * @param {Object} schema - JSON schema object
 * @returns {Object} Schema with strict mode requirements
 */
function addStrictModeToSchema(schema) {
  return cloneAndWalkSchema(schema, obj => {
    if (obj.type === 'object' || (Array.isArray(obj.type) && obj.type.includes('object'))) {
      obj.additionalProperties = false;
    }
  });
}

/**
 * Convert generic tools to OpenAI Responses API format
 * Filters out provider-specific special tools from other providers (googleSearch, etc.) —
 * OpenAI's own native web search tool is injected directly by the adapter (see
 * openai-responses.js), not routed through this generic tool-calling pipeline.
 * @param {import('./GenericToolCalling.js').GenericTool[]} genericTools - Generic tools
 * @returns {Object[]} OpenAI Responses API formatted tools
 */
export function convertGenericToolsToOpenaiResponses(genericTools = []) {
  const functionTools = genericTools.filter(tool => {
    // If tool specifies this provider (or compatible), always include it
    if (tool.provider === 'openai-responses' || tool.provider === 'openai') {
      return true;
    }
    // If tool specifies a different provider, exclude it
    if (tool.provider) {
      logger.info('Filtering out provider-specific tool', {
        component: 'OpenAIResponsesConverter',
        toolId: tool.id || tool.name,
        provider: tool.provider
      });
      return false;
    }
    // If tool is marked as special but has no matching provider, exclude it
    if (tool.isSpecialTool) {
      logger.info('Filtering out special tool', {
        component: 'OpenAIResponsesConverter',
        toolId: tool.id || tool.name
      });
      return false;
    }
    // Universal tool - include it
    return true;
  });

  return functionTools.map(tool => {
    const sanitizedParams = sanitizeSchema(tool.parameters);
    // The Responses API is strict by default, so `strict: false` is sent
    // explicitly for a schema strict mode cannot carry.
    const strict = isStrictCompatible(sanitizedParams);

    return {
      type: 'function',
      name: tool.id || tool.name,
      description: tool.description,
      parameters: strict ? addStrictModeToSchema(sanitizedParams) : sanitizedParams,
      strict
    };
  });
}

/**
 * Convert OpenAI Responses API tools to generic format
 * @param {Object[]} responsesTools - OpenAI Responses API formatted tools
 * @returns {import('./GenericToolCalling.js').GenericTool[]} Generic tools
 */
export function convertOpenaiResponsesToolsToGeneric(responsesTools = []) {
  return responsesTools.map((tool, index) => {
    // Responses API uses internally-tagged format (flat structure)
    return createGenericTool(
      tool.name || `tool_${index}`,
      tool.name || `tool_${index}`,
      tool.description || '',
      tool.parameters || { type: 'object', properties: {} },
      { originalFormat: 'openai-responses', type: tool.type }
    );
  });
}

/**
 * Convert generic tool calls to OpenAI Responses API format
 * @param {import('./GenericToolCalling.js').GenericToolCall[]} genericToolCalls - Generic tool calls
 * @returns {Object[]} OpenAI Responses API formatted tool calls
 */
export function convertGenericToolCallsToOpenaiResponses(genericToolCalls = []) {
  return genericToolCalls.map(toolCall => {
    // Handle streaming chunks with __raw_arguments
    let args;
    if (toolCall.arguments && toolCall.arguments.__raw_arguments !== undefined) {
      // This is a streaming chunk - use the raw arguments directly
      args = toolCall.arguments.__raw_arguments;
    } else if (typeof toolCall.arguments === 'string') {
      args = toolCall.arguments;
    } else {
      args = JSON.stringify(toolCall.arguments);
    }

    return {
      index: toolCall.index || 0,
      id: toolCall.id,
      type: 'function',
      function: {
        name: toolCall.name,
        arguments: args
      }
    };
  });
}

/**
 * Helper function to add web search metadata
 * @param {Array} webSearchMetadata - Array to store web search metadata
 * @param {Object} item - Web search call item
 */
function addWebSearchMetadata(webSearchMetadata, item) {
  webSearchMetadata.push({
    id: item.id,
    status: item.status,
    action: item.action
  });
}

/**
 * Helper function to process annotations from content items
 * @param {Object} contentItem - Content item with potential annotations
 * @param {Array} annotations - Array to store annotations
 */
function processAnnotations(contentItem, annotations) {
  if (contentItem.annotations && Array.isArray(contentItem.annotations)) {
    annotations.push(...contentItem.annotations);
  }
}

/**
 * How far around an annotation's range the link it annotates is looked for:
 * the range is counted on OpenAI's side and can be off by a few characters.
 */
const CITATION_SPAN_SLACK = 16;

/**
 * Whether `text` already links the URL a `url_citation` annotates, at the
 * annotated range (anywhere, when the annotation has none). OpenAI writes its
 * inline citations as Markdown links (`([site](url))`) by default; the
 * annotation then only locates them.
 */
function citationIsLinked(text, annotation) {
  const key = urlKey(annotation?.url);
  if (!key) return true;
  const { start_index: start, end_index: end } = annotation;
  const span =
    Number.isInteger(start) && Number.isInteger(end)
      ? text.slice(Math.max(0, start - CITATION_SPAN_SLACK), end + CITATION_SPAN_SLACK)
      : text;
  return linkTargets(span).some(url => urlKey(url) === key);
}

/**
 * Put a citation marker (`[n](url)`, see `shared/sources/citations.js`) after
 * every annotated range that does not link its source yet, so the chat shows
 * an inline badge there too, not only a source card.
 *
 * @param {string} text - one output_text part
 * @param {Object[]} annotations - its annotations
 * @param {Map<string, number>} numbers - marker numbers, across the answer
 * @returns {string}
 */
export function withCitationMarkers(text, annotations, numbers) {
  const unlinked = (Array.isArray(annotations) ? annotations : []).filter(
    annotation =>
      annotation?.type === 'url_citation' &&
      typeof annotation.url === 'string' &&
      !citationIsLinked(text, annotation)
  );
  if (!unlinked.length) return text;
  const placed = unlinked
    .filter(a => Number.isInteger(a.end_index) && a.end_index >= 0 && a.end_index <= text.length)
    .sort((a, b) => a.end_index - b.end_index);
  let out = '';
  let cursor = 0;
  for (const annotation of placed) {
    out += text.slice(cursor, annotation.end_index) + citationMarkers([annotation.url], numbers);
    cursor = annotation.end_index;
  }
  const unplaced = unlinked.filter(annotation => !placed.includes(annotation));
  return (
    out +
    text.slice(cursor) +
    citationMarkers(
      unplaced.map(a => a.url),
      numbers
    )
  );
}

// Per stream: the text of each output_text part so far (annotation ranges
// count in it) and the citation marker numbers.
const streamingState = new Map();

function streamStateFor(streamId) {
  if (!streamingState.has(streamId)) {
    streamingState.set(streamId, {
      texts: new Map(),
      citationNumbers: new Map(),
      // Function calls being streamed, by output index (early progress).
      calls: new Map()
    });
  }
  return streamingState.get(streamId);
}

/**
 * Early progress of the function call an event belongs to (`toolCallProgress`,
 * see `toolCallProgress.js`), derived from the same events that already
 * produce the partial `tool_calls` deltas. The id is the item's `call_id` as
 * `output_item.added` announced it: argument deltas only carry the `item_id`,
 * which is not the id the finished call has.
 *
 * @param {Object} event - the parsed stream event
 * @param {string} streamId
 * @returns {Array<{index: number, id?: string, name?: string, argBytes: number}>}
 */
function functionCallProgress(event, streamId) {
  const state = streamStateFor(streamId);
  const index = event.output_index || 0;
  let call = state.calls.get(index);
  if (event.type === 'response.output_item.added' || event.type === 'response.output_item.done') {
    const item = event.item;
    if (!call) {
      call = { argBytes: 0 };
      state.calls.set(index, call);
    }
    call.id = item.call_id || item.id || call.id;
    call.name = item.name || call.name;
    call.argBytes = Math.max(call.argBytes, utf8Bytes(item.arguments));
  } else if (call && event.type === 'response.function_call_arguments.delta') {
    call.argBytes += utf8Bytes(event.delta);
  } else if (call && event.type === 'response.function_call_arguments.done') {
    call.argBytes = Math.max(call.argBytes, utf8Bytes(event.arguments));
  } else {
    return [];
  }
  const entry = progressEntry(call, {
    index,
    id: call.id,
    name: call.name,
    argBytes: call.argBytes
  });
  return entry ? [entry] : [];
}

/** The output_text part an event belongs to. */
function textPartKey(event) {
  return `${event.output_index ?? 0}:${event.content_index ?? 0}`;
}

/**
 * Discard a stream's citation state when it errored or was aborted.
 * @param {string} streamId - Stream identifier to clear
 */
export function clearOpenaiResponsesStreamingState(streamId = 'default') {
  streamingState.delete(streamId);
}

/**
 * Native web search activity in the `groundingMetadata` shape the other
 * providers use (see `features/chat/webSearch` on the client and
 * `shared/sources/citations.js`):
 *
 *  - `webSearchQueries` — what a `web_search_call` searched for
 *    (`action.query`, or `action.queries` on newer models);
 *  - `searchResults` — the pages it looked at (`action.sources`, present when
 *    the request asks for them), as `{ url, title? }`;
 *  - `citations` — the `url_citation` annotations on the answer text, as
 *    `{ url, title, start_index, end_index }`.
 *
 * Without this, a streamed OpenAI web search answer carried its citations
 * nowhere the chat reads: they were parsed only on the non-streaming path,
 * into `metadata.annotations`, which nothing used.
 *
 * @param {Object[]} webSearchCalls - `web_search_call` items
 * @param {Object[]} annotations - output_text annotations
 * @returns {Object|null} grounding metadata, or null when there is none
 */
export function toGroundingMetadata(webSearchCalls = [], annotations = []) {
  const queries = [];
  const searchResults = [];
  for (const call of webSearchCalls) {
    const action = call?.action;
    if (!action || typeof action !== 'object') continue;
    const asked = [action.query, ...(Array.isArray(action.queries) ? action.queries : [])];
    for (const query of asked) {
      if (typeof query === 'string' && query.trim() && !queries.includes(query.trim())) {
        queries.push(query.trim());
      }
    }
    for (const source of Array.isArray(action.sources) ? action.sources : []) {
      if (typeof source?.url === 'string' && source.url) {
        searchResults.push({
          url: source.url,
          ...(typeof source.title === 'string' && source.title ? { title: source.title } : {})
        });
      }
    }
  }
  const citations = [];
  for (const annotation of annotations) {
    if (annotation?.type !== 'url_citation' || typeof annotation.url !== 'string') continue;
    citations.push({
      url: annotation.url,
      ...(typeof annotation.title === 'string' && annotation.title
        ? { title: annotation.title }
        : {}),
      ...(Number.isInteger(annotation.start_index) ? { start_index: annotation.start_index } : {}),
      ...(Number.isInteger(annotation.end_index) ? { end_index: annotation.end_index } : {})
    });
  }
  if (!queries.length && !searchResults.length && !citations.length) return null;
  return {
    ...(queries.length ? { webSearchQueries: queries } : {}),
    ...(searchResults.length ? { searchResults } : {}),
    ...(citations.length ? { citations } : {})
  };
}

/**
 * Convert OpenAI Responses API tool calls to generic format
 * @param {Object[]} responsesToolCalls - OpenAI Responses API formatted tool calls
 * @returns {import('./GenericToolCalling.js').GenericToolCall[]} Generic tool calls
 */
export function convertOpenaiResponsesToolCallsToGeneric(responsesToolCalls = []) {
  return responsesToolCalls
    .map((toolCall, position) => {
      const index = Number.isInteger(toolCall.index) ? toolCall.index : position;
      const name = toolCall.function?.name || '';
      const rawArgs = toolCall.function?.arguments;
      const isComplete = toolCall.complete === true;

      // Streaming fragments (`function_call_arguments.delta`) carry no name and a
      // partial argument string. They must reach the consumer's merge rule
      // untouched: no name normalization (which would invent `unnamed_tool` and
      // clobber the real name), no re-serialization of the fragment.
      if (!name) {
        const fragment = typeof rawArgs === 'string' ? rawArgs : '';
        return {
          id: toolCall.id || null,
          name: '',
          arguments: { __raw_arguments: fragment },
          index,
          metadata: { originalFormat: 'openai-responses', streaming_chunk: true },
          function: { name: '', arguments: fragment },
          ...(isComplete ? { complete: true } : {})
        };
      }

      let args = {};
      if (typeof rawArgs === 'string') {
        if (rawArgs.trim() === '') {
          args = {};
        } else {
          try {
            args = JSON.parse(rawArgs);
          } catch {
            // If parsing fails, keep as raw string in __raw_arguments for streaming
            args = { __raw_arguments: rawArgs };
          }
        }
      } else if (rawArgs && typeof rawArgs === 'object') {
        args = rawArgs;
      }

      const generic = createGenericToolCall(toolCall.id || `call_${index}`, name, args, index, {
        originalFormat: 'openai-responses'
      });
      if (!generic) return null;
      if (typeof rawArgs === 'string' && rawArgs.trim() === '') {
        // An item announced with empty arguments is a placeholder, not `{}`.
        generic.function.arguments = '';
      }
      if (isComplete) generic.complete = true;
      return generic;
    })
    .filter(tc => tc !== null);
}

/**
 * Map a Responses API `usage` object onto the generic shape. `input_tokens`
 * already includes cached tokens and `output_tokens` already includes
 * reasoning tokens.
 * @param {Object} usage - provider `usage`
 * @returns {Object} generic usage (see `createGenericUsage`)
 */
function responsesUsageToGeneric(usage) {
  return createGenericUsage({
    promptTokens: usage.input_tokens,
    completionTokens: usage.output_tokens,
    totalTokens: usage.total_tokens,
    cacheReadTokens: usage.input_tokens_details?.cached_tokens,
    reasoningTokens: usage.output_tokens_details?.reasoning_tokens
  });
}

/**
 * Convert OpenAI Responses API streaming response to generic format
 * @param {string} data - Raw response data
 * @param {string} streamId - Stream identifier
 * @returns {import('./GenericToolCalling.js').GenericStreamingResponse} Generic streaming response
 */
export async function convertOpenaiResponsesResponseToGeneric(data, streamId = 'default') {
  if (!data || data === '[DONE]') {
    return createGenericStreamingResponse([], [], [], true, false, null, 'stop');
  }

  try {
    const parsed = await parseJsonAsync(data);

    const content = [];
    const thinking = [];
    const toolCalls = [];
    const webSearchMetadata = [];
    const annotations = [];
    let progress = [];
    let complete = false;
    let finishReason = null;
    let nonStreamingUsage = null;

    // Handle server-sent event format with type field
    if (parsed.type) {
      // Skip metadata events that don't contain content
      if (parsed.type === 'response.created' || parsed.type === 'response.in_progress') {
        return createGenericStreamingResponse([], [], [], false, false, null, null);
      }

      // Handle completion events
      if (parsed.type === 'response.completed' || parsed.type === 'response.done') {
        complete = true;
        streamingState.delete(streamId);

        // Check if the completion event contains output with function calls
        // The Responses API doesn't have finish_reason, so we need to check the output
        let hasToolCalls = false;
        if (parsed.response?.output && Array.isArray(parsed.response.output)) {
          hasToolCalls = parsed.response.output.some(item => item.type === 'function_call');
        }

        finishReason = hasToolCalls ? 'tool_calls' : 'stop';

        // Extract usage from completion event
        const completionMetadata = {};
        const usageData = parsed.response?.usage || parsed.usage;
        if (usageData) {
          completionMetadata.usage = responsesUsageToGeneric(usageData);
        }

        // Don't extract content from completion event - content comes from delta events
        // Just mark the stream as complete
        return createGenericStreamingResponse(
          [],
          [],
          [],
          complete,
          false,
          null,
          normalizeFinishReason(finishReason),
          completionMetadata
        );
      }

      // Handle content delta events (streaming chunks)
      if (
        parsed.type === 'response.output_chunk.delta' ||
        parsed.type === 'response.output_text.delta'
      ) {
        // The actual chunk data is in the 'delta' field
        if (parsed.delta !== undefined && parsed.delta !== null) {
          // Handle delta as a direct string (Azure OpenAI format)
          if (typeof parsed.delta === 'string') {
            content.push(parsed.delta);
          }
          // Handle text content from delta object
          else if (parsed.delta.text) {
            content.push(parsed.delta.text);
          }
          // Handle message type deltas with content array
          else if (parsed.delta.type === 'message' && parsed.delta.content) {
            for (const contentItem of parsed.delta.content) {
              if (contentItem.type === 'output_text' && contentItem.text) {
                content.push(contentItem.text);
              }
            }
          }
          // Handle function call deltas
          else if (parsed.delta.type === 'function_call' && parsed.delta.function) {
            toolCalls.push({
              id: parsed.delta.id,
              type: 'function',
              function: {
                name: parsed.delta.function.name,
                arguments: parsed.delta.function.arguments
              }
            });
          }
        }
        // Keep the part's text, which citation annotation ranges refer to.
        if (parsed.type === 'response.output_text.delta' && content.length) {
          const state = streamStateFor(streamId);
          const key = textPartKey(parsed);
          state.texts.set(key, (state.texts.get(key) || '') + content.join(''));
        }
      }

      // Handle reasoning delta events (thinking/reasoning output)
      if (parsed.type === 'response.output_chunk.delta' && parsed.delta?.type === 'reasoning') {
        if (parsed.delta.summary && Array.isArray(parsed.delta.summary)) {
          for (const summaryItem of parsed.delta.summary) {
            if (summaryItem.type === 'text' && summaryItem.text) {
              thinking.push(summaryItem.text);
            }
          }
        }
      }

      // Handle function call streaming events (new format)
      // Event: response.output_item.added - when a new function call starts
      if (parsed.type === 'response.output_item.added' && parsed.item?.type === 'function_call') {
        // Initialize a new function call with the metadata
        toolCalls.push({
          id: parsed.item.call_id || parsed.item.id,
          type: 'function',
          index: parsed.output_index || 0,
          function: {
            name: parsed.item.name || '',
            arguments: parsed.item.arguments || ''
          }
        });
      }

      // Event: response.function_call_arguments.delta - streaming function arguments
      if (parsed.type === 'response.function_call_arguments.delta') {
        // Accumulate function call arguments as they stream in
        toolCalls.push({
          id: parsed.item_id,
          type: 'function',
          index: parsed.output_index || 0,
          function: {
            name: '', // Name already set in output_item.added
            arguments: parsed.delta || ''
          }
        });
      }

      // Event: response.function_call_arguments.done - function arguments complete
      if (parsed.type === 'response.function_call_arguments.done') {
        // Final complete arguments are available
        toolCalls.push({
          id: parsed.item_id,
          type: 'function',
          index: parsed.output_index || 0,
          function: {
            name: '', // Name already set
            arguments: parsed.arguments || ''
          },
          complete: true // Mark as complete
        });
      }

      // Event: response.output_item.done - function call completely finished
      // This provides the final complete function call with both name and arguments
      if (parsed.type === 'response.output_item.done' && parsed.item?.type === 'function_call') {
        toolCalls.push({
          id: parsed.item.call_id || parsed.item.id,
          type: 'function',
          index: parsed.output_index || 0,
          function: {
            name: parsed.item.name || '',
            arguments: parsed.item.arguments || ''
          },
          complete: true // Mark as complete
        });
      }

      // Event: response.output_item.done - web search call finished
      // Handle web search completion events
      if (parsed.type === 'response.output_item.done' && parsed.item?.type === 'web_search_call') {
        // Store web search metadata for tracking
        addWebSearchMetadata(webSearchMetadata, parsed.item);
      }

      // Early progress of a function call being streamed: name and id from
      // `output_item.added`, then the size of the arguments as they grow.
      if (
        ((parsed.type === 'response.output_item.added' ||
          parsed.type === 'response.output_item.done') &&
          parsed.item?.type === 'function_call') ||
        parsed.type === 'response.function_call_arguments.delta' ||
        parsed.type === 'response.function_call_arguments.done'
      ) {
        progress = functionCallProgress(parsed, streamId);
      }

      // Event: response.output_text.annotation.added - a citation on the
      // answer text (`url_citation` for web search), streamed as it is made.
      // When the text does not link the source there, a marker follows the
      // text streamed so far, which the cited range just ended.
      if (parsed.type === 'response.output_text.annotation.added' && parsed.annotation) {
        annotations.push(parsed.annotation);
        const state = streamStateFor(streamId);
        const partText = state.texts.get(textPartKey(parsed)) || '';
        if (
          parsed.annotation.type === 'url_citation' &&
          !citationIsLinked(partText, parsed.annotation)
        ) {
          const marker = citationMarkers([parsed.annotation.url], state.citationNumbers);
          if (marker) content.push(marker);
        }
      }
    }
    // Handle full response object (non-streaming)
    else if (parsed.output && Array.isArray(parsed.output)) {
      const citationNumbers = new Map();
      for (const item of parsed.output) {
        // Handle regular message content
        if (item.type === 'message' && item.content) {
          for (const contentItem of item.content) {
            if (contentItem.type === 'output_text' && contentItem.text) {
              content.push(
                withCitationMarkers(contentItem.text, contentItem.annotations, citationNumbers)
              );

              // Handle annotations (citations) from web search results
              processAnnotations(contentItem, annotations);
            }
          }
        }
        // Handle reasoning/thinking content
        else if (item.type === 'reasoning' && item.summary) {
          for (const summaryItem of item.summary) {
            if (summaryItem.type === 'text' && summaryItem.text) {
              thinking.push(summaryItem.text);
            } else if (typeof summaryItem === 'string') {
              thinking.push(summaryItem);
            }
          }
        }
        // Handle function calls
        else if (item.type === 'function_call') {
          // Responses API items are flat: { call_id, name, arguments }.
          toolCalls.push({
            id: item.call_id || item.id,
            type: 'function',
            complete: true,
            function: {
              name: item.name ?? '',
              arguments: item.arguments ?? ''
            }
          });
        }
        // Handle web search calls
        else if (item.type === 'web_search_call') {
          // Store web search metadata for tracking
          addWebSearchMetadata(webSearchMetadata, item);
        }
      }
      complete = true;
      // Set finish reason based on whether tool calls are present
      finishReason = toolCalls.length > 0 ? 'tool_calls' : 'stop';
      if (parsed.usage) nonStreamingUsage = responsesUsageToGeneric(parsed.usage);
    }

    // A non-streaming response body reports its own status
    if (parsed.status === 'completed') {
      complete = true;
      // Set finish reason based on whether tool calls are present
      finishReason = toolCalls.length > 0 ? 'tool_calls' : 'stop';
    }

    // Convert tool calls to generic format
    const genericToolCalls =
      toolCalls.length > 0 ? convertOpenaiResponsesToolCallsToGeneric(toolCalls) : [];

    // Build metadata object with web search data if available
    const metadata = {};
    if (webSearchMetadata.length > 0) {
      metadata.webSearchMetadata = webSearchMetadata;
    }
    if (annotations.length > 0) {
      metadata.annotations = annotations;
    }
    if (nonStreamingUsage) {
      metadata.usage = nonStreamingUsage;
    }

    const response = createGenericStreamingResponse(
      content,
      thinking,
      genericToolCalls,
      complete,
      false,
      null,
      normalizeFinishReason(finishReason),
      metadata
    );
    const groundingMetadata = toGroundingMetadata(
      webSearchMetadata.map(item => ({ action: item.action })),
      annotations
    );
    if (groundingMetadata) response.groundingMetadata = groundingMetadata;
    if (progress.length > 0) response.toolCallProgress = progress;
    return response;
  } catch (error) {
    logger.error('Error parsing OpenAI Responses API response', {
      component: 'OpenAIResponsesConverter',
      error
    });
    return createGenericStreamingResponse(
      [],
      [],
      [],
      false,
      true,
      `Error parsing response: ${error.message}`,
      null
    );
  }
}
