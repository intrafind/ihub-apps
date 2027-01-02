// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * OpenAI Tool Calling Converter
 *
 * Handles bidirectional conversion between OpenAI's tool calling format
 * and the generic tool calling format.
 */

import {
  createGenericTool,
  createGenericToolCall,
  createGenericStreamingResponse,
  errorFrameStatus,
  createGenericUsage,
  normalizeFinishReason,
  cloneAndWalkSchema
} from './GenericToolCalling.js';
import { isPlausibleToolName, validateProviderToolName } from './toolNameValidator.js';
import { buildThoughtSignatureExtraContent, extractThoughtSignature } from './thoughtSignatures.js';
import logger from '../../utils/logger.js';
import { parseJsonAsync } from '../../utils/asyncJson.js';
import { noteArgumentFragment, pendingCallsProgress } from './toolCallProgress.js';

/**
 * Map a Chat Completions `usage` object onto the generic shape. Shared by the
 * OpenAI-compatible converters (OpenAI, Mistral, vLLM). `prompt_tokens`
 * already includes cached tokens and `completion_tokens` already includes
 * reasoning tokens, so the detail counters are carried as-is.
 * @param {Object} usage - provider `usage`
 * @returns {Object} generic usage (see `createGenericUsage`)
 */
export function convertOpenAIUsageToGeneric(usage) {
  return createGenericUsage({
    promptTokens: usage.prompt_tokens,
    completionTokens: usage.completion_tokens,
    totalTokens: usage.total_tokens,
    cacheReadTokens: usage.prompt_tokens_details?.cached_tokens,
    reasoningTokens: usage.completion_tokens_details?.reasoning_tokens
  });
}

/**
 * Sanitize a JSON Schema for OpenAI's tool `parameters`. OpenAI has no known
 * schema restrictions today, so this currently only deep-clones the schema —
 * kept as an explicit hook for future OpenAI-specific rules.
 * @param {Object} schema - JSON Schema
 * @returns {Object} Sanitized schema
 */
export function sanitizeSchema(schema) {
  return cloneAndWalkSchema(schema, () => {});
}

/**
 * Convert generic tools to OpenAI format
 * Filters out provider-specific special tools from other providers (googleSearch, webSearch, etc.)
 * Note: webSearch is specific to openai-responses (Azure) and not supported by regular OpenAI
 * @param {import('./GenericToolCalling.js').GenericTool[]} genericTools - Generic tools
 * @returns {Object[]} OpenAI formatted tools
 */
export function convertGenericToolsToOpenAI(genericTools = []) {
  const filteredTools = genericTools.filter(tool => {
    // If tool specifies this provider, always include it
    // Note: 'openai-responses' tools are NOT included here - they are specific to the OpenAI Responses API (Azure)
    if (tool.provider === 'openai') {
      return true;
    }
    // If tool specifies a different provider, exclude it
    if (tool.provider) {
      logger.info('Filtering out provider-specific tool', {
        component: 'OpenAIConverter',
        toolId: tool.id || tool.name,
        provider: tool.provider
      });
      return false;
    }
    // If tool is marked as special but has no matching provider, exclude it
    if (tool.isSpecialTool) {
      logger.info('Filtering out special tool', {
        component: 'OpenAIConverter',
        toolId: tool.id || tool.name
      });
      return false;
    }
    // Universal tool - include it
    return true;
  });

  return filteredTools.map(tool => ({
    type: 'function',
    function: {
      name: tool.id || tool.name,
      description: tool.description,
      parameters: sanitizeSchema(tool.parameters)
    }
  }));
}

/**
 * Convert OpenAI tools to generic format
 * @param {Object[]} openaiTools - OpenAI formatted tools
 * @returns {import('./GenericToolCalling.js').GenericTool[]} Generic tools
 */
export function convertOpenAIToolsToGeneric(openaiTools = []) {
  return openaiTools.map((tool, index) => {
    // Chat Completions tools are nested: { type: 'function', function: { name, ... } }
    const fn = tool.function || {};
    return createGenericTool(
      fn.name || `tool_${index}`, // Use name as ID
      fn.name || `tool_${index}`,
      fn.description || '',
      fn.parameters || { type: 'object', properties: {} },
      { originalFormat: 'openai', type: tool.type }
    );
  });
}

/**
 * Convert generic tool calls to OpenAI format
 * @param {import('./GenericToolCalling.js').GenericToolCall[]} genericToolCalls - Generic tool calls
 * @returns {Object[]} OpenAI formatted tool calls
 */
export function convertGenericToolCallsToOpenAI(genericToolCalls = []) {
  // Convert to modern tool_calls array format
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

    const openAIToolCall = {
      index: toolCall.index || 0,
      id: toolCall.id,
      type: 'function',
      function: {
        name: toolCall.name,
        arguments: args
      }
    };

    // Gemini thinking models require their thought signature back on the same
    // function call in the next turn, and the OpenAI schema has nowhere to put
    // it. Google's own compatibility layer nests it under
    // `extra_content.google.thought_signature`, so we emit the same shape —
    // callers that echo the tool call verbatim keep multi-turn tool calling
    // working. Only Gemini responses ever set this metadata, so the field never
    // appears for other providers.
    const thoughtSignature = extractThoughtSignature(toolCall);
    if (thoughtSignature) {
      openAIToolCall.extra_content = buildThoughtSignatureExtraContent(thoughtSignature);
    }

    return openAIToolCall;
  });
}

/**
 * Convert OpenAI tool calls to generic format
 * @param {Object[]} openaiToolCalls - OpenAI formatted tool calls
 * @returns {import('./GenericToolCalling.js').GenericToolCall[]} Generic tool calls
 */
export function convertOpenAIToolCallsToGeneric(openaiToolCalls = []) {
  return openaiToolCalls
    .map((toolCall, index) => {
      let args = {};
      let argString = '';

      // Handle streaming tool call arguments
      if (toolCall.function?.arguments) {
        argString = toolCall.function.arguments;

        // For streaming responses, arguments may be partial JSON
        // Don't trim here as it removes important whitespace from streaming chunks
        const argsStr = argString;

        // Check if this is an initial tool call with proper ID/name vs streaming delta
        const hasIdAndName = toolCall.id && toolCall.function?.name;

        // Only trim for empty checks, but preserve original spacing in __raw_arguments
        const trimmedForCheck = argsStr.trim();

        if (!trimmedForCheck || trimmedForCheck === '{}') {
          // Empty arguments - initialize with empty string for proper accumulation
          args = { __raw_arguments: '' };
        } else if (trimmedForCheck.startsWith('{') && trimmedForCheck.endsWith('}')) {
          // Looks like complete JSON - try to parse, but keep as raw for streaming compatibility
          try {
            const parsed = JSON.parse(trimmedForCheck);
            // If this is a complete tool call with ID/name, we can use parsed args
            // If it's a streaming delta, keep as raw for accumulation (preserving original spacing)
            args =
              hasIdAndName && Object.keys(parsed).length > 0
                ? parsed
                : { __raw_arguments: argsStr };
          } catch (error) {
            // If parsing fails, keep as raw string for later accumulation (preserving original spacing)
            logger.warn(
              'Failed to parse OpenAI tool call arguments (likely streaming partial JSON)',
              {
                component: 'OpenAIConverter',
                error
              }
            );
            args = { __raw_arguments: argsStr };
          }
        } else {
          // Partial JSON during streaming - keep as raw string for accumulation (preserving original spacing)
          args = { __raw_arguments: argsStr };
        }
      }

      // Handle streaming tool calls where name/id might be missing initially
      const toolId = toolCall.id || null;
      const toolName = toolCall.function?.name || '';
      const toolIndex = toolCall.index !== undefined ? toolCall.index : index;

      // For streaming chunks with empty names, create minimal objects to avoid overwriting
      // the tool name during merging in the tool-call accumulator
      if (!toolName && args.__raw_arguments !== undefined) {
        // This is a streaming chunk with arguments but no name
        // Create a minimal object that won't overwrite the existing tool name
        return {
          id: toolId || '',
          name: '', // Keep empty to avoid overwriting existing name
          arguments: args,
          index: toolIndex,
          metadata: {
            originalFormat: 'openai',
            type: toolCall.type || 'function',
            streaming_chunk: true,
            rawArguments: argString
          },
          function: {
            name: '', // Keep empty so the accumulator won't overwrite existing name
            arguments: argString
          }
        };
      }

      // Accept back the Gemini thought signature we emit in
      // `extra_content.google.thought_signature`, so an OpenAI-shaped tool call
      // that originated from a Gemini model keeps it in the generic format.
      const thoughtSignature = extractThoughtSignature(toolCall);

      return createGenericToolCall(toolId, toolName, args, toolIndex, {
        originalFormat: 'openai',
        type: toolCall.type || 'function',
        // Keep raw arguments for streaming merging
        rawArguments: argString,
        ...(thoughtSignature ? { thoughtSignature } : {})
      });
    })
    .filter(toolCall => {
      // Drop calls whose name is fully populated but malformed (chain-of-thought
      // leaked into the name field). Streaming chunks with empty names pass
      // through; the final accumulated call is re-validated below.
      if (toolCall.name && !isPlausibleToolName(toolCall.name)) {
        logger.warn('Dropping OpenAI tool call with malformed name', {
          component: 'OpenAIConverter',
          name:
            typeof toolCall.name === 'string' && toolCall.name.length > 80
              ? `${toolCall.name.slice(0, 80)}…(${toolCall.name.length})`
              : toolCall.name
        });
        return false;
      }
      // Filter out tool calls that are completely empty (likely malformed streaming chunks)
      // Keep tool calls that have at least a name, ID, or meaningful content
      // Also keep streaming chunks that have arguments
      return (
        toolCall.name ||
        toolCall.id ||
        (toolCall.metadata?.rawArguments && toolCall.metadata.rawArguments.length > 0) ||
        toolCall.arguments?.__raw_arguments !== undefined
      );
    });
}

/**
 * Convert OpenAI streaming response to generic format
 * @param {string} data - Raw OpenAI response data
 * @param {string} streamId - Stream identifier for stateful processing
 * @returns {import('./GenericToolCalling.js').GenericStreamingResponse} Generic streaming response
 */
const streamingState = new Map();

export async function convertOpenAIResponseToGeneric(data, streamId = 'default') {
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
    return result;
  }

  let earlyProgress = [];
  try {
    const parsed = await parseJsonAsync(data);

    // Extract usage data from streaming chunks (requires stream_options.include_usage)
    if (parsed.usage) {
      result.metadata.usage = convertOpenAIUsageToGeneric(parsed.usage);
    }

    // Handle error responses
    if (parsed.error) {
      result.error = true;
      result.errorMessage = parsed.error.message || 'Unknown error';
      Object.assign(result, errorFrameStatus(parsed.error));
      result.complete = true;
      logger.info('Detected error response', {
        component: 'OpenAIConverter',
        errorMessage: result.errorMessage
      });
      return result;
    }

    // Handle full response object (non-streaming)
    if (parsed.choices && parsed.choices[0]?.message) {
      const message = parsed.choices[0].message;
      if (message.content) {
        result.content.push(message.content);
      }
      // Reasoning text from OpenAI-compatible endpoints (vLLM/DeepSeek/OpenRouter):
      // `reasoning_content` (DeepSeek/legacy vLLM) or `reasoning` (current vLLM).
      const reasoning = message.reasoning_content ?? message.reasoning;
      if (reasoning) {
        result.thinking.push(reasoning);
      }
      if (parsed.choices[0].message.tool_calls) {
        result.tool_calls.push(
          ...convertOpenAIToolCallsToGeneric(parsed.choices[0].message.tool_calls)
        );
      }
      result.complete = true;
      if (parsed.choices[0].finish_reason) {
        result.finishReason = normalizeFinishReason(parsed.choices[0].finish_reason, 'openai');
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
        // never changes `tool_calls`; a chunk that also finishes the stream
        // (below) carries the finished calls instead.
        earlyProgress = pendingCallsProgress(touched);

        // Log accumulation progress for debugging
        logger.debug('Accumulated tool calls', {
          component: 'OpenAIConverter',
          pendingToolCalls: Array.from(state.pendingToolCalls.values())
        });
      }
    }

    // Handle finish reason
    if (parsed.choices && parsed.choices[0]?.finish_reason) {
      result.complete = true;
      state.finishReason = normalizeFinishReason(parsed.choices[0].finish_reason, 'openai');
      result.finishReason = state.finishReason;

      logger.debug('Finish reason received', {
        component: 'OpenAIConverter',
        finishReason: state.finishReason,
        pendingToolCallCount: state.pendingToolCalls.size
      });

      // For OpenAI, finalize tool calls on tool_calls finish reason or if we have pending calls
      if (state.pendingToolCalls.size > 0) {
        logger.debug('Finalizing pending tool calls', {
          component: 'OpenAIConverter',
          pendingToolCallCount: state.pendingToolCalls.size
        });
        for (const [index, pending] of state.pendingToolCalls.entries()) {
          if (pending.id && pending.name) {
            let parsedArgs = {};
            try {
              if (pending.arguments.trim()) {
                parsedArgs = JSON.parse(pending.arguments);
              }
            } catch (error) {
              logger.warn('Failed to parse accumulated OpenAI tool arguments', {
                component: 'OpenAIConverter',
                error
              });
              parsedArgs = { __raw_arguments: pending.arguments };
            }

            logger.debug('Adding tool call', {
              component: 'OpenAIConverter',
              toolName: pending.name,
              parsedArgs
            });
            if (
              validateProviderToolName({
                name: pending.name,
                provider: 'OpenAI',
                log: logger,
                result
              })
            ) {
              result.tool_calls.push(
                createGenericToolCall(pending.id, pending.name, parsedArgs, index, {
                  originalFormat: 'openai',
                  type: 'function'
                })
              );
            }
          }
        }
      }

      streamingState.delete(streamId);
    }
    if (earlyProgress.length > 0 && !result.complete) result.toolCallProgress = earlyProgress;
  } catch (error) {
    logger.error('Error parsing OpenAI response chunk', {
      component: 'OpenAIConverter',
      error
    });
    result.error = true;
    result.errorMessage = `Error parsing OpenAI response: ${error.message}`;
  }

  return result;
}

/**
 * Discard accumulated streaming state for a stream that errored or was aborted,
 * so stale pending tool calls can't leak into a later, unrelated stream.
 * @param {string} streamId - Stream identifier to clear
 */
export function clearOpenAIStreamingState(streamId = 'default') {
  streamingState.delete(streamId);
}

/**
 * Convert generic streaming response to OpenAI format
 * @param {import('./GenericToolCalling.js').GenericStreamingResponse} genericResponse - Generic response
 * @param {string} completionId - Completion ID for OpenAI format
 * @param {string} modelId - Model ID
 * @param {boolean} isFirstChunk - Whether this is the first chunk
 * @returns {Object} OpenAI formatted response chunk
 */
export function convertGenericResponseToOpenAI(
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

  // For streaming, separate role from function calls as OpenAI clients expect
  if (isFirstChunk) {
    // First chunk should only have role, unless there's also content
    chunk.choices[0].delta.role = 'assistant';

    // Only add content in first chunk if present, but not function calls
    if (hasContent && !hasToolCalls) {
      const content = genericResponse.content.join('');
      if (content) {
        chunk.choices[0].delta.content = content;
      }
    }
  } else {
    // Non-first chunks can have content
    if (hasContent) {
      const content = genericResponse.content.join('');
      if (content) {
        chunk.choices[0].delta.content = content;
      }
    }

    // Non-first chunks can have tool calls
    if (hasToolCalls) {
      const toolCalls = convertGenericToolCallsToOpenAI(genericResponse.tool_calls);
      if (toolCalls && toolCalls.length > 0) {
        chunk.choices[0].delta.tool_calls = toolCalls;
      }
    }
  }

  // Set finish reason if complete
  if (genericResponse.complete) {
    chunk.choices[0].finish_reason = genericResponse.finishReason || 'stop';
  }

  return chunk;
}

/**
 * Convert generic streaming response to OpenAI non-streaming format
 * @param {import('./GenericToolCalling.js').GenericStreamingResponse} genericResponse - Generic response
 * @param {string} completionId - Completion ID
 * @param {string} modelId - Model ID
 * @returns {Object} OpenAI formatted complete response
 */
export function convertGenericResponseToOpenAINonStreaming(genericResponse, completionId, modelId) {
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
    ], //TODO add usage handling / conversion
    usage: {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0
    }
  };

  // Add tool calls if present (modern OpenAI format)
  if (genericResponse.tool_calls && genericResponse.tool_calls.length > 0) {
    const toolCalls = convertGenericToolCallsToOpenAI(genericResponse.tool_calls);
    if (toolCalls && toolCalls.length > 0) {
      response.choices[0].message.tool_calls = toolCalls;
    }
  }

  return response;
}
