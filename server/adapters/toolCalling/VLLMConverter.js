// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * vLLM Tool Calling Converter
 *
 * Handles bidirectional conversion between vLLM's tool calling format
 * and the generic tool calling format. vLLM uses OpenAI-compatible API
 * but has more restrictive JSON schema support.
 */

import {
  createGenericToolCall,
  createGenericStreamingResponse,
  errorFrameStatus,
  normalizeFinishReason,
  cloneAndWalkSchema
} from './GenericToolCalling.js';
import {
  convertOpenAIUsageToGeneric,
  convertOpenAIToolsToGeneric,
  convertGenericToolCallsToOpenAI
} from './OpenAIConverter.js';
import logger from '../../utils/logger.js';
import { parseJsonAsync } from '../../utils/asyncJson.js';
import { noteArgumentFragment, pendingCallsProgress } from './toolCallProgress.js';

/**
 * Sanitize a JSON Schema for vLLM's tool `parameters`. vLLM has more
 * restrictive JSON schema support than OpenAI, so a few annotation keywords
 * are stripped.
 * @param {Object} schema - JSON Schema
 * @returns {Object} Sanitized schema
 */
export function sanitizeSchema(schema) {
  return cloneAndWalkSchema(schema, obj => {
    delete obj.format; // vLLM doesn't support format validation like "uri"
    delete obj.exclusiveMaximum;
    delete obj.exclusiveMinimum;
    delete obj.title; // Some vLLM versions don't support title
    // Keep minLength/maxLength as they're more widely supported
  });
}

/**
 * Regex features vLLM's grammar engine (xgrammar) cannot compile: lookaround,
 * word boundaries, Unicode classes and backreferences. Found by trial on
 * vLLM 0.34; a schema with one makes the whole request fail with `400 Invalid
 * structural tag specification`.
 */
const UNCOMPILABLE_PATTERN = /\(\?<?[=!]|\\[bBpPk]|\\[1-9]/;

/** The node a local `$ref` (`#/...`) names, or undefined. */
function resolveLocalRef(root, ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return undefined;
  return ref
    .slice(2)
    .split('/')
    .map(part => part.replaceAll('~1', '/').replaceAll('~0', '~'))
    .reduce((node, key) => (node && typeof node === 'object' ? node[key] : undefined), root);
}

/**
 * Whether vLLM can hold a model to this schema (`strict: true`): no regex its
 * grammar engine cannot compile and no `$ref` it cannot resolve.
 * @param {Object} schema - Sanitized parameter schema
 * @returns {boolean}
 */
export function isGrammarSafe(schema) {
  const safe = node => {
    if (!node || typeof node !== 'object') return true;
    if (typeof node.pattern === 'string' && UNCOMPILABLE_PATTERN.test(node.pattern)) return false;
    const patternKeys = node.patternProperties && Object.keys(node.patternProperties);
    if (patternKeys?.some(key => UNCOMPILABLE_PATTERN.test(key))) return false;
    if (typeof node.$ref === 'string' && resolveLocalRef(schema, node.$ref) === undefined) {
      return false;
    }
    return Object.values(node).every(safe);
  };
  return safe(schema);
}

/**
 * Whether the grammar would make a model lose optional parameters. vLLM's
 * grammar takes properties only in the order of the schema and a model writes
 * them in its own: once it has written `fileIds`, an optional `sql` listed
 * before it can no longer come, and the call goes out without it. Qwen3.6 on
 * vLLM 0.30 lost the query of `chat_files_query` in 6 of 6 calls that way and
 * in none without `strict`. Only an object whose last property alone is
 * optional is safe.
 * @param {Object} schema - Sanitized parameter schema
 * @returns {boolean}
 */
export function losesParameters(schema) {
  if (!schema || typeof schema !== 'object') return false;
  const { properties, required } = schema;
  if (properties && typeof properties === 'object' && !Array.isArray(properties)) {
    const needed = new Set(Array.isArray(required) ? required : []);
    const beforeLast = Object.keys(properties).slice(0, -1);
    if (beforeLast.some(key => !needed.has(key))) return true;
  }
  // Only where a schema can stand: the map of the properties is none, and neither is a default.
  const named = ['properties', 'patternProperties', '$defs', 'definitions'].flatMap(key =>
    schema[key] && typeof schema[key] === 'object' ? Object.values(schema[key]) : []
  );
  const nested = ['items', 'prefixItems', 'additionalProperties', 'anyOf', 'oneOf', 'allOf'];
  return [...named, ...nested.flatMap(key => schema[key] ?? [])].some(losesParameters);
}

/**
 * Convert generic tools to vLLM format (OpenAI-compatible with restrictions)
 * Filters out provider-specific special tools (googleSearch, webSearch, etc.)
 * @param {import('./GenericToolCalling.js').GenericTool[]} genericTools - Generic tools
 * @returns {Object[]} vLLM formatted tools (OpenAI-compatible)
 */
export function convertGenericToolsToVLLM(genericTools = []) {
  const filteredTools = genericTools.filter(tool => {
    // If tool specifies this provider, always include it
    if (tool.provider === 'local') {
      return true;
    }
    // If tool specifies a different provider, exclude it
    if (tool.provider) {
      logger.info('Filtering out provider-specific tool', {
        component: 'VLLMConverter',
        toolId: tool.id || tool.name,
        provider: tool.provider
      });
      return false;
    }
    // If tool is marked as special but has no matching provider, exclude it
    if (tool.isSpecialTool) {
      logger.info('Filtering out special tool', {
        component: 'VLLMConverter',
        toolId: tool.id || tool.name
      });
      return false;
    }
    // Universal tool - include it
    return true;
  });

  return filteredTools.map(tool => {
    const parameters = sanitizeSchema(tool.parameters);
    // `strict`: vLLM holds the arguments to the schema with its grammar, which
    // keeps the JSON of nested lists whole but can lose optional parameters. A
    // broken list comes back to the model as an error it can correct; a lost
    // parameter is never noticed, so it decides. A tool's own `strict` wins.
    const strict =
      typeof tool.strict === 'boolean'
        ? tool.strict
        : isGrammarSafe(parameters) && !losesParameters(parameters);
    return {
      type: 'function',
      function: {
        name: tool.id,
        description: tool.description,
        parameters,
        ...(strict ? { strict: true } : {})
      }
    };
  });
}

// vLLM is OpenAI-compatible for both of these directions, so delegate rather
// than hand-roll a second copy that can (and did — see issue #1747) drift:
// the old `convertGenericToolCallsToVLLM` put the tool-call *id* in the
// `function.name` field instead of the actual function name, and the old
// `convertVLLMToolsToGeneric` read the never-set `tool.function.id`.
export const convertVLLMToolsToGeneric = convertOpenAIToolsToGeneric;
export const convertGenericToolCallsToVLLM = convertGenericToolCallsToOpenAI;

/**
 * Convert vLLM tool calls to generic format (same as OpenAI)
 * @param {Object[]} vllmToolCalls - vLLM formatted tool calls
 * @returns {import('./GenericToolCalling.js').GenericToolCall[]} Generic tool calls
 */
export function convertVLLMToolCallsToGeneric(vllmToolCalls = []) {
  return vllmToolCalls
    .map((toolCall, index) => {
      let args = {};
      let argString = '';

      // Handle streaming tool call arguments
      if (toolCall.function?.arguments) {
        argString = toolCall.function.arguments;

        // For streaming responses, arguments may be partial JSON
        const argsStr = argString;
        const hasIdAndName = toolCall.id && toolCall.function?.name;
        const trimmedForCheck = argsStr.trim();

        if (!trimmedForCheck || trimmedForCheck === '{}') {
          args = { __raw_arguments: '' };
        } else if (trimmedForCheck.startsWith('{') && trimmedForCheck.endsWith('}')) {
          try {
            const parsed = JSON.parse(trimmedForCheck);
            args =
              hasIdAndName && Object.keys(parsed).length > 0
                ? parsed
                : { __raw_arguments: argsStr };
          } catch (error) {
            logger.warn('Failed to parse vLLM tool call arguments', {
              component: 'VLLMConverter',
              error
            });
            args = { __raw_arguments: argsStr };
          }
        } else {
          args = { __raw_arguments: argsStr };
        }
      }

      const toolId = toolCall.id || null;
      const toolName = toolCall.function?.name || '';
      const toolIndex = toolCall.index !== undefined ? toolCall.index : index;

      if (!toolName && args.__raw_arguments !== undefined) {
        return {
          id: toolId || '',
          name: '',
          arguments: args,
          index: toolIndex,
          metadata: {
            originalFormat: 'vllm',
            type: toolCall.type || 'function',
            streaming_chunk: true,
            rawArguments: argString
          },
          function: {
            name: '',
            arguments: argString
          }
        };
      }

      return createGenericToolCall(toolId, toolName, args, toolIndex, {
        originalFormat: 'vllm',
        type: toolCall.type || 'function',
        rawArguments: argString
      });
    })
    .filter(toolCall => {
      return (
        toolCall.id ||
        toolCall.name ||
        (toolCall.metadata?.rawArguments && toolCall.metadata.rawArguments.length > 0) ||
        toolCall.arguments?.__raw_arguments !== undefined
      );
    });
}

/**
 * Convert vLLM streaming response to generic format (same as OpenAI with error handling)
 * @param {string} data - Raw vLLM response data
 * @param {string} streamId - Stream identifier for stateful processing
 * @returns {import('./GenericToolCalling.js').GenericStreamingResponse} Generic streaming response
 */
const streamingState = new Map();

export async function convertVLLMResponseToGeneric(data, streamId = 'default') {
  const result = createGenericStreamingResponse();

  if (!streamingState.has(streamId)) {
    streamingState.set(streamId, {
      finishReason: null,
      pendingToolCalls: new Map(),
      toolCallIndex: 0
    });
  }
  const state = streamingState.get(streamId);

  if (!data) return result;
  if (data === '[DONE]') {
    result.complete = true;

    // Finalize any pending tool calls when stream ends without explicit finish reason
    if (state.pendingToolCalls.size > 0) {
      for (const [index, pending] of state.pendingToolCalls.entries()) {
        if (pending.id && pending.name) {
          let parsedArgs = {};
          try {
            if (pending.arguments.trim()) {
              parsedArgs = JSON.parse(pending.arguments);
            }
          } catch (error) {
            logger.warn('Failed to parse accumulated vLLM tool arguments on [DONE]', {
              component: 'VLLMConverter',
              error
            });
            parsedArgs = { __raw_arguments: pending.arguments };
          }

          result.tool_calls.push(
            createGenericToolCall(pending.id, pending.name, parsedArgs, index, {
              originalFormat: 'vllm',
              type: 'function'
            })
          );

          // Set finish reason to tool_calls if we have tool calls
          result.finishReason = 'tool_calls';
        }
      }
    }

    streamingState.delete(streamId);
    return result;
  }

  let earlyProgress = [];
  try {
    const parsed = await parseJsonAsync(data);

    // Handle error responses (vLLM specific)
    if (parsed.error) {
      result.error = true;
      result.errorMessage = parsed.error.message || 'Unknown error';
      Object.assign(result, errorFrameStatus(parsed.error));
      result.complete = true;
      return result;
    }

    // Usage: on the non-streaming body, and on the trailing streaming frame
    // (`stream_options.include_usage`). `prompt_tokens_details.cached_tokens`
    // is the prefix-cache hit count when the server runs with
    // `--enable-prompt-tokens-details`.
    if (parsed.usage) {
      result.metadata.usage = convertOpenAIUsageToGeneric(parsed.usage);
    }

    // Handle full response object (non-streaming)
    if (parsed.choices && parsed.choices[0]?.message) {
      const message = parsed.choices[0].message;
      if (message.content) {
        result.content.push(message.content);
      }
      // vLLM reasoning text: `reasoning` (current) or `reasoning_content` (legacy)
      const reasoning = message.reasoning_content ?? message.reasoning;
      if (reasoning) {
        result.thinking.push(reasoning);
      }
      if (parsed.choices[0].message.tool_calls) {
        result.tool_calls.push(
          ...convertVLLMToolCallsToGeneric(parsed.choices[0].message.tool_calls)
        );
      }
      result.complete = true;
      if (parsed.choices[0].finish_reason) {
        result.finishReason = normalizeFinishReason(parsed.choices[0].finish_reason, 'vllm');
      }
    }
    // Handle streaming response chunks
    else if (parsed.choices && parsed.choices[0]?.delta) {
      const delta = parsed.choices[0].delta;
      if (delta.content) {
        result.content.push(delta.content);
      }
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (reasoning) {
        result.thinking.push(reasoning);
      }
      if (delta.tool_calls) {
        // Process each tool call delta - accumulate in state
        const touched = new Set();
        for (const toolCall of delta.tool_calls) {
          const index = toolCall.index || 0;

          const isNew = !state.pendingToolCalls.has(index);
          if (isNew) {
            state.pendingToolCalls.set(index, {
              id: '',
              name: '',
              arguments: '',
              index: index,
              argBytes: 0
            });
          }

          const pending = state.pendingToolCalls.get(index);

          // The first id a call carries is the one the chat announced; a server that
          // repeats the id with every fragment (or changes it) must not rename the call.
          if (toolCall.id && !pending.id) {
            pending.id = toolCall.id;
          }
          if (toolCall.function?.name) {
            pending.name = toolCall.function.name;
          }
          if (toolCall.function?.arguments) {
            pending.arguments += toolCall.function.arguments;
            noteArgumentFragment(pending, toolCall.function.arguments, isNew);
          }
          touched.add(pending);
        }
        // What the call looks like so far, for the chat's "preparing" row. It
        // never changes `tool_calls`; a parser that buffers upstream sends the
        // call whole and reports nothing here.
        earlyProgress = pendingCallsProgress(touched);
      }
    }

    // Handle finish reason
    if (parsed.choices && parsed.choices[0]?.finish_reason) {
      result.complete = true;
      state.finishReason = normalizeFinishReason(parsed.choices[0].finish_reason, 'vllm');
      result.finishReason = state.finishReason;

      // For vLLM, we need to finalize tool calls on any finish reason if we have pending calls
      // vLLM might use "stop" instead of "tool_calls" as finish reason
      if (state.pendingToolCalls.size > 0) {
        for (const [index, pending] of state.pendingToolCalls.entries()) {
          if (pending.id && pending.name) {
            let parsedArgs = {};
            try {
              if (pending.arguments.trim()) {
                parsedArgs = JSON.parse(pending.arguments);
              }
            } catch (error) {
              logger.warn('Failed to parse accumulated vLLM tool arguments', {
                component: 'VLLMConverter',
                error
              });
              parsedArgs = { __raw_arguments: pending.arguments };
            }

            result.tool_calls.push(
              createGenericToolCall(pending.id, pending.name, parsedArgs, index, {
                originalFormat: 'vllm',
                type: 'function'
              })
            );

            // Update finish reason to tool_calls if we have tool calls
            result.finishReason = 'tool_calls';
          }
        }
      }

      streamingState.delete(streamId);
    }
    if (earlyProgress.length > 0 && !result.complete) result.toolCallProgress = earlyProgress;
  } catch (error) {
    logger.error('Error parsing vLLM response chunk', {
      component: 'VLLMConverter',
      error
    });
    result.error = true;
    result.errorMessage = `Error parsing vLLM response: ${error.message}`;
  }

  return result;
}

/**
 * Discard accumulated streaming state for a stream that errored or was aborted,
 * so stale pending tool calls can't leak into a later, unrelated stream.
 * @param {string} streamId - Stream identifier to clear
 */
export function clearVLLMStreamingState(streamId = 'default') {
  streamingState.delete(streamId);
}

/**
 * Convert generic streaming response to vLLM format (same as OpenAI)
 * @param {import('./GenericToolCalling.js').GenericStreamingResponse} genericResponse - Generic response
 * @param {string} completionId - Completion ID for vLLM format
 * @param {string} modelId - Model ID
 * @param {boolean} isFirstChunk - Whether this is the first chunk
 * @returns {Object} vLLM formatted response chunk
 */
export function convertGenericResponseToVLLM(
  genericResponse,
  completionId,
  modelId,
  isFirstChunk = false
) {
  const chunk = {
    id: completionId,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: modelId,
    choices: [
      {
        index: 0,
        delta: {},
        finish_reason: null
      }
    ]
  };

  const hasToolCalls = genericResponse.tool_calls && genericResponse.tool_calls.length > 0;
  const hasContent = genericResponse.content && genericResponse.content.length > 0;

  if (isFirstChunk) {
    chunk.choices[0].delta.role = 'assistant';
  }

  if (hasContent) {
    const content = genericResponse.content.join('');
    if (content) {
      chunk.choices[0].delta.content = content;
    }
  }

  if (hasToolCalls) {
    const toolCalls = convertGenericToolCallsToVLLM(genericResponse.tool_calls);
    if (toolCalls && toolCalls.length > 0) {
      chunk.choices[0].delta.tool_calls = toolCalls;
    }
  }

  if (genericResponse.complete) {
    chunk.choices[0].finish_reason = genericResponse.finishReason || 'stop';
  }

  return chunk;
}

/**
 * Convert generic streaming response to vLLM non-streaming format
 * @param {import('./GenericToolCalling.js').GenericStreamingResponse} genericResponse - Generic response
 * @param {string} completionId - Completion ID
 * @param {string} modelId - Model ID
 * @returns {Object} vLLM formatted complete response
 */
export function convertGenericResponseToVLLMNonStreaming(genericResponse, completionId, modelId) {
  const response = {
    id: completionId,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: modelId,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: genericResponse.content.join('') || null
        },
        finish_reason: genericResponse.finishReason || 'stop'
      }
    ],
    usage: {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0
    }
  };

  if (genericResponse.tool_calls && genericResponse.tool_calls.length > 0) {
    const toolCalls = convertGenericToolCallsToVLLM(genericResponse.tool_calls);
    if (toolCalls && toolCalls.length > 0) {
      response.choices[0].message.tool_calls = toolCalls;
    }
  }

  return response;
}
