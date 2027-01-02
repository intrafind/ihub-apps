// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Google Gemini Tool Calling Converter
 *
 * Handles bidirectional conversion between Google Gemini's tool calling format
 * and the generic tool calling format.
 */

import {
  createGenericTool,
  createGenericToolCall,
  createGenericStreamingResponse,
  createGenericUsage,
  normalizeFinishReason,
  cloneAndWalkSchema,
  normalizeToolName,
  getNamedToolChoice
} from './GenericToolCalling.js';
import { isPlausibleToolName, describeInvalidToolName } from './toolNameValidator.js';
import { extractThoughtSignature } from './thoughtSignatures.js';
import { collectTurnParts, isServerToolPart } from './googleToolCombination.js';
import logger from '../../utils/logger.js';
import { parseJsonAsync } from '../../utils/asyncJson.js';
import { resolveGroundingMetadataLinks } from '../../utils/groundingRedirects.js';
import { getLocalizedString } from '../../utils/localize.js';

const HALLUCINATION_NOTICE_PREFIX = '[provider:google dropped malformed function call]';

function truncateForLog(value, max = 200) {
  if (typeof value !== 'string') return value;
  return value.length > max ? `${value.slice(0, max)}…(${value.length})` : value;
}

/**
 * Sanitize a JSON Schema for Google's restricted OpenAPI-subset tool schema
 * support: normalize non-standard `type` values, flatten multilingual
 * `description` objects to a plain string, and strip keywords Gemini's API
 * rejects with HTTP 400 ("Unknown name ...").
 * @param {Object} schema - JSON Schema
 * @returns {Object} Sanitized schema
 */
export function sanitizeSchema(schema) {
  return cloneAndWalkSchema(schema, obj => {
    // Normalize non-standard type values to valid JSON Schema types
    if (
      obj.type &&
      !['string', 'number', 'integer', 'boolean', 'array', 'object'].includes(obj.type)
    ) {
      obj.type = 'string';
    }
    // Ensure description is a plain string (not a multilingual object)
    if (obj.description && typeof obj.description === 'object') {
      obj.description = getLocalizedString(obj.description, 'en');
    }
    delete obj.exclusiveMaximum;
    delete obj.exclusiveMinimum;
    delete obj.title;
    delete obj.format; // Google has limited format support
    delete obj.minLength; // Use 'minimum' instead for strings
    delete obj.maxLength; // Use 'maximum' instead for strings
    // JSON Schema meta keywords that Google's restricted OpenAPI subset
    // rejects with HTTP 400 ("Unknown name ..."). MCP tools routinely emit
    // these ($schema + additionalProperties: false from their JSON Schema
    // draft), so strip them or every MCP tool call to Gemini fails.
    delete obj.$schema;
    delete obj.$id;
    delete obj.additionalProperties;
    delete obj.patternProperties;
  });
}

/**
 * Convert generic tools to Google format
 * Filters out provider-specific special tools from other providers (webSearch, etc.) —
 * Google's own native Search grounding is injected directly by the adapter (see
 * google.js), not routed through this generic tool-calling pipeline.
 * @param {import('./GenericToolCalling.js').GenericTool[]} genericTools - Generic tools
 * @returns {Object[]} Google formatted tools
 */
export function convertGenericToolsToGoogle(genericTools = []) {
  const functionTools = genericTools.filter(tool => {
    // If tool specifies this provider, always include it
    if (tool.provider === 'google') {
      return true;
    }
    // If tool specifies a different provider, exclude it
    if (tool.provider) {
      logger.info('Filtering out provider-specific tool', {
        component: 'GoogleConverter',
        toolId: tool.id || tool.name,
        provider: tool.provider
      });
      return false;
    }
    // If tool is marked as special but has no matching provider, exclude it
    if (tool.isSpecialTool) {
      logger.info('Filtering out special tool', {
        component: 'GoogleConverter',
        toolId: tool.id || tool.name
      });
      return false;
    }
    // Universal tool - include it
    return true;
  });

  if (functionTools.length === 0) return [];

  return [
    {
      functionDeclarations: functionTools.map(tool => ({
        name: normalizeToolName(tool.id),
        description: tool.description,
        parameters: sanitizeSchema(tool.parameters)
      }))
    }
  ];
}

/**
 * Convert Google tools to generic format
 * @param {Object[]} googleTools - Google formatted tools (tool objects)
 * @returns {import('./GenericToolCalling.js').GenericTool[]} Generic tools
 */
export function convertGoogleToolsToGeneric(googleTools = []) {
  const genericTools = [];

  for (const toolObj of googleTools) {
    if (toolObj.functionDeclarations && Array.isArray(toolObj.functionDeclarations)) {
      for (const func of toolObj.functionDeclarations) {
        genericTools.push(
          createGenericTool(
            func.name, // Use name as ID
            func.name,
            func.description || '',
            func.parameters || { type: 'object', properties: {} },
            { originalFormat: 'google' }
          )
        );
      }
    }
  }

  return genericTools;
}

/** Gemini function calling modes for the tool choice values that are not `auto` (its default). */
const GOOGLE_FUNCTION_CALLING_MODES = new Map([
  ['required', 'ANY'],
  ['any', 'ANY'],
  ['none', 'NONE']
]);

/**
 * Resolve a generic tool-choice value to Gemini's `toolConfig`.
 *
 * `required` (or `any`) becomes function calling mode `ANY` (the model must
 * call one of the declared functions), `none` `NONE`, and a named function
 * `ANY` limited to that name. `auto` is Gemini's default, so nothing is sent.
 * `ANY` needs function declarations in the request and cannot be combined with
 * the native `google_search` tool.
 *
 * @param {string|Object} [toolChoice] - Generic or OpenAI-style tool choice
 * @returns {{functionCallingConfig: {mode: string, allowedFunctionNames?: string[]}}|undefined}
 *   Gemini tool config, undefined when none is needed
 */
export function convertGoogleToolChoice(toolChoice) {
  const named = getNamedToolChoice(toolChoice);
  if (named) return { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: [named] } };
  const mode = GOOGLE_FUNCTION_CALLING_MODES.get(
    typeof toolChoice === 'string' ? toolChoice : toolChoice?.type
  );
  return mode ? { functionCallingConfig: { mode } } : undefined;
}

/**
 * Convert generic tool calls to Google format (for message parts)
 * @param {import('./GenericToolCalling.js').GenericToolCall[]} genericToolCalls - Generic tool calls
 * @returns {Object[]} Google formatted function call parts
 */
export function convertGenericToolCallsToGoogle(genericToolCalls = []) {
  return genericToolCalls.map(toolCall => {
    const part = {
      functionCall: {
        name: normalizeToolName(toolCall.name),
        args: toolCall.arguments || {}
      }
    };
    // Gemini validates that a function call comes back with the thought
    // signature it was issued with (see ./thoughtSignatures.js).
    const thoughtSignature = extractThoughtSignature(toolCall);
    if (thoughtSignature) part.thoughtSignature = thoughtSignature;
    return part;
  });
}

/**
 * Convert Google function calls to generic format
 * @param {Object[]} googleFunctionCalls - Google function call parts
 * @returns {import('./GenericToolCalling.js').GenericToolCall[]} Generic tool calls
 */
export function convertGoogleFunctionCallsToGeneric(googleFunctionCalls = []) {
  return googleFunctionCalls
    .map((part, index) => {
      if (!part.functionCall) return null;
      if (!isPlausibleToolName(part.functionCall.name)) {
        logger.warn('Dropping Google function call with malformed name', {
          component: 'GoogleConverter',
          reason: describeInvalidToolName(part.functionCall.name),
          name: truncateForLog(part.functionCall.name)
        });
        return null;
      }
      return createGenericToolCall(
        `call_${index}_${Date.now()}`, // Generate ID since Google doesn't provide one
        part.functionCall.name,
        part.functionCall.args || {},
        index,
        { originalFormat: 'google' }
      );
    })
    .filter(Boolean);
}

/**
 * Convert generic tool result to Google format
 * @param {import('./GenericToolCalling.js').GenericToolResult} genericResult - Generic tool result
 * @returns {Object} Google formatted function response part
 */
export function convertGenericToolResultToGoogle(genericResult) {
  let responseObj = genericResult.content;

  // Ensure response is an object for Google
  if (typeof responseObj !== 'object' || responseObj === null) {
    responseObj = { result: responseObj };
  }

  return {
    functionResponse: {
      name: normalizeToolName(genericResult.name),
      response: responseObj
    }
  };
}

/**
 * Convert Google function response to generic format
 * @param {Object} googleResponse - Google function response part
 * @returns {import('./GenericToolCalling.js').GenericToolResult} Generic tool result
 */
export function convertGoogleFunctionResponseToGeneric(googleResponse) {
  return {
    tool_call_id: googleResponse.functionResponse.name, // Google doesn't have call IDs, use name
    name: googleResponse.functionResponse.name,
    content: googleResponse.functionResponse.response,
    is_error: false, // Google doesn't explicitly mark errors in function responses
    metadata: { originalFormat: 'google' }
  };
}

/**
 * Resolve Google's grounding supports — "this passage of the answer is backed
 * by chunks 0 and 2" — into the passages and the URLs themselves
 * (`webSupports: [{ text, urls }]`), which the chat uses to place citation
 * markers (`shared/sources/citations.insertSupportMarkers`).
 *
 * Resolved here, against the chunk list of the same payload, because the
 * indices mean nothing once the loop has merged several payloads' chunk lists
 * into one.
 *
 * @param {Object} metadata - a payload's `groundingMetadata`
 * @returns {Object} the metadata, with `webSupports` when it has supports
 */
export function withWebSupports(metadata) {
  const chunks = Array.isArray(metadata?.groundingChunks) ? metadata.groundingChunks : [];
  const supports = Array.isArray(metadata?.groundingSupports) ? metadata.groundingSupports : [];
  if (!chunks.length || !supports.length) return metadata;
  const webSupports = [];
  for (const support of supports) {
    const passage = support?.segment?.text;
    if (typeof passage !== 'string' || !passage.trim()) continue;
    const urls = (Array.isArray(support.groundingChunkIndices) ? support.groundingChunkIndices : [])
      .map(index => chunks[index]?.web?.uri)
      .filter(uri => typeof uri === 'string' && uri);
    if (urls.length) webSupports.push({ text: passage, urls });
  }
  return webSupports.length ? { ...metadata, webSupports } : metadata;
}

/**
 * Convert Google streaming response to generic format
 * @param {string} data - Raw Google response data
 * @param {string} streamId - Stream identifier for stateful processing
 * @returns {Promise<import('./GenericToolCalling.js').GenericStreamingResponse>} Generic streaming response
 */
const streamingState = new Map();

export async function convertGoogleResponseToGeneric(data, streamId = 'default') {
  const result = createGenericStreamingResponse();

  if (!streamingState.has(streamId)) {
    streamingState.set(streamId, { toolCallIndex: 0, turnParts: [] });
  }
  const state = streamingState.get(streamId);

  if (!data) return result;

  try {
    // Use async JSON parsing to avoid blocking the event loop
    const parsed = await parseJsonAsync(data);

    // Extract usage metadata from Google Gemini responses
    // `promptTokenCount` already includes `cachedContentTokenCount` (implicit
    // and explicit caching alike). `candidatesTokenCount` excludes thinking,
    // which Gemini bills as output — added back so `completionTokens` means
    // the whole output, as it does for every other provider.
    if (parsed.usageMetadata) {
      const u = parsed.usageMetadata;
      result.metadata.usage = createGenericUsage({
        promptTokens: u.promptTokenCount,
        completionTokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0),
        totalTokens: u.totalTokenCount,
        cacheReadTokens: u.cachedContentTokenCount,
        reasoningTokens: u.thoughtsTokenCount
      });
    }

    const turnParts = parsed.candidates?.[0]?.content?.parts;
    if (Array.isArray(turnParts)) collectTurnParts(state.turnParts, turnParts);
    // A turn in which Google ran a search is sent back exactly as received.
    if (parsed.candidates?.[0]?.finishReason && state.turnParts.some(isServerToolPart)) {
      result.providerContent = { provider: 'google', blocks: state.turnParts };
    }

    // Handle full response object (non-streaming) - detect by presence of finishReason at the top level
    if (
      parsed.candidates &&
      parsed.candidates[0]?.finishReason &&
      parsed.candidates[0]?.content?.parts?.[0]
    ) {
      // This is a complete non-streaming response
      for (const part of parsed.candidates[0].content.parts) {
        if (part.text) {
          // Check if this is thinking content
          if (part.thought === true) {
            // This is thinking content, add to thinking array
            if (!result.thinking) result.thinking = [];
            result.thinking.push(part.text);
          } else {
            // Regular content
            result.content.push(part.text);
          }
        }
        if (part.inlineData && part.inlineData.mimeType?.startsWith('image/')) {
          // Handle generated images
          // Skip interim "thought images" - only show the final image
          // According to Gemini docs, thought images are used for reasoning but not shown
          if (part.thought === true) {
            // This is an interim thought image, skip it
            continue;
          }
          if (!result.images) result.images = [];
          result.images.push({
            mimeType: part.inlineData.mimeType,
            data: part.inlineData.data,
            thoughtSignature: part.thoughtSignature || null
          });
        }
        if (part.functionCall && part.functionCall.name) {
          if (!isPlausibleToolName(part.functionCall.name)) {
            const reason = describeInvalidToolName(part.functionCall.name);
            logger.warn('Google emitted malformed function call name; dropping', {
              component: 'GoogleConverter',
              reason,
              name: truncateForLog(part.functionCall.name)
            });
            result.content.push(
              `${HALLUCINATION_NOTICE_PREFIX} ${reason}: ${truncateForLog(part.functionCall.name, 80)}`
            );
          } else {
            // Include thoughtSignature in metadata for multi-turn conversations with thinking enabled
            const metadata = { originalFormat: 'google' };
            if (part.thoughtSignature) {
              metadata.thoughtSignature = part.thoughtSignature;
            }
            if (part.functionCall.id) metadata.googleCallId = part.functionCall.id;
            const toolCallIndex = state.toolCallIndex++;
            result.tool_calls.push(
              createGenericToolCall(
                `call_${toolCallIndex}_${Date.now()}`,
                part.functionCall.name,
                part.functionCall.args || {},
                toolCallIndex,
                metadata
              )
            );
            if (!result.finishReason) result.finishReason = 'tool_calls';
          }
        }
        // Collect thought signatures for multi-turn conversations (for backward compatibility)
        if (part.thoughtSignature) {
          if (!result.thoughtSignatures) result.thoughtSignatures = [];
          result.thoughtSignatures.push(part.thoughtSignature);
        }
      }
      result.complete = true;
      streamingState.delete(streamId);
      const fr = parsed.candidates[0].finishReason;
      // Only set finishReason from Google if we don't already have tool_calls
      // Check both the finishReason flag AND the actual tool_calls array
      // This is needed because Gemini 3.0 returns "STOP" even when making function calls
      if (result.finishReason !== 'tool_calls' && result.tool_calls.length === 0) {
        result.finishReason = normalizeFinishReason(fr, 'google');
      }
    }
    // Handle streaming response chunks - process content parts
    else if (parsed.candidates && parsed.candidates[0]?.content?.parts) {
      for (const part of parsed.candidates[0].content.parts) {
        if (part.text) {
          // Check if this is thinking content
          if (part.thought === true) {
            // This is thinking content, add to thinking array
            if (!result.thinking) result.thinking = [];
            result.thinking.push(part.text);
          } else {
            // Regular content
            result.content.push(part.text);
          }
        }
        if (part.inlineData && part.inlineData.mimeType?.startsWith('image/')) {
          // Handle generated images in streaming response
          // Skip interim "thought images" - only show the final image
          // According to Gemini docs, thought images are used for reasoning but not shown
          if (part.thought === true) {
            // This is an interim thought image, skip it
            continue;
          }
          if (!result.images) result.images = [];
          result.images.push({
            mimeType: part.inlineData.mimeType,
            data: part.inlineData.data,
            thoughtSignature: part.thoughtSignature || null
          });
        }
        if (part.functionCall && part.functionCall.name) {
          if (!isPlausibleToolName(part.functionCall.name)) {
            const reason = describeInvalidToolName(part.functionCall.name);
            logger.warn('Google streaming emitted malformed function call name; dropping', {
              component: 'GoogleConverter',
              reason,
              name: truncateForLog(part.functionCall.name)
            });
            result.content.push(
              `${HALLUCINATION_NOTICE_PREFIX} ${reason}: ${truncateForLog(part.functionCall.name, 80)}`
            );
          } else {
            // Include thoughtSignature in metadata for multi-turn conversations with thinking enabled
            const metadata = { originalFormat: 'google' };
            if (part.thoughtSignature) {
              metadata.thoughtSignature = part.thoughtSignature;
            }
            if (part.functionCall.id) metadata.googleCallId = part.functionCall.id;
            const toolCallIndex = state.toolCallIndex++;
            result.tool_calls.push(
              createGenericToolCall(
                `call_${toolCallIndex}_${Date.now()}`,
                part.functionCall.name,
                part.functionCall.args || {},
                toolCallIndex,
                metadata
              )
            );
            if (!result.finishReason) result.finishReason = 'tool_calls';
          }
        }
        // Handle partial function calls during streaming - ignore incomplete ones
        else if (part.functionCall && !part.functionCall.name) {
          // Log partial function call for debugging but don't create incomplete tool calls
          logger.info('Google streaming: ignoring partial function call without name', {
            component: 'GoogleConverter',
            functionCall: part.functionCall
          });
        }
        // Collect thought signatures for multi-turn conversations (for backward compatibility)
        if (part.thoughtSignature) {
          if (!result.thoughtSignatures) result.thoughtSignatures = [];
          result.thoughtSignatures.push(part.thoughtSignature);
        }
      }
    }

    // Extract grounding metadata if present (for Google Search grounding).
    // Gemini puts this at `candidates[0].groundingMetadata` in real responses;
    // the top-level `parsed.groundingMetadata` lookup we used before only
    // matched a hypothetical shape and silently dropped every real grounding
    // payload — which is why agent runs with webSearch (auto-swapped to
    // googleSearch on Google models) never produced citations. Check the
    // candidates[0] location first and fall back to top-level for forward
    // compatibility.
    const candidateGrounding = parsed.candidates?.[0]?.groundingMetadata;
    const rawGrounding = candidateGrounding || parsed.groundingMetadata;
    if (rawGrounding) {
      // Gemini links each source through a redirect, naming only its domain.
      result.groundingMetadata = await resolveGroundingMetadataLinks(withWebSupports(rawGrounding));
    }

    if (parsed.candidates && parsed.candidates[0]?.finishReason) {
      const fr = parsed.candidates[0].finishReason;
      // Only set finishReason from Google if we don't already have tool_calls
      // Check both the finishReason flag AND the actual tool_calls array
      // This is needed because Gemini 3.0 returns "STOP" even when making function calls
      if (result.finishReason !== 'tool_calls' && result.tool_calls.length === 0) {
        result.finishReason = normalizeFinishReason(fr, 'google');
        result.complete = true;
      } else {
        // If we have tool_calls, mark as complete but preserve the tool_calls finish reason
        result.complete = true;
      }
      streamingState.delete(streamId);
    }
  } catch (jsonError) {
    logger.error('Failed to parse Google response as JSON', {
      component: 'GoogleConverter',
      error: jsonError
    });
    result.error = true;
    result.errorMessage = `Error parsing Google response: ${jsonError.message}`;

    // Try regex fallback for malformed JSON
    const textMatches = data.match(/"text":\s*"([^"]*)"/g);
    if (textMatches) {
      for (const match of textMatches) {
        const textContent = match.replace(/"text":\s*"/, '').replace(/"$/, '');
        result.content.push(textContent);
      }
    }

    if (data.includes('"finishReason": "STOP"') || data.includes('"finishReason":"STOP"')) {
      result.finishReason = 'stop';
      result.complete = true;
      result.error = false; // Clear error if we could extract some content
      streamingState.delete(streamId);
    }
  }

  return result;
}

/**
 * Discard accumulated per-stream state (e.g. tool call index counter) for a stream
 * that errored or was aborted before reaching its natural completion event.
 * @param {string} streamId - Stream identifier to clear
 */
export function clearGoogleStreamingState(streamId = 'default') {
  streamingState.delete(streamId);
}

/**
 * Convert generic streaming response to Google format
 * Note: This is primarily for testing/debugging as we typically don't need to convert back to Google format
 * @param {import('./GenericToolCalling.js').GenericStreamingResponse} genericResponse - Generic response
 * @returns {Object} Google formatted response (simplified)
 */
export function convertGenericResponseToGoogle(genericResponse) {
  const parts = [];

  // Add text content
  if (genericResponse.content && genericResponse.content.length > 0) {
    const textContent = genericResponse.content.join('');
    if (textContent) {
      parts.push({
        text: textContent
      });
    }
  }

  // Add function calls. Reuse the tool-call converter so this path keeps the
  // thought signature too — every public Google conversion has to preserve it,
  // not just the ones on the hot path.
  if (genericResponse.tool_calls && genericResponse.tool_calls.length > 0) {
    parts.push(...convertGenericToolCallsToGoogle(genericResponse.tool_calls));
  }

  const response = {
    candidates: [
      {
        content: {
          parts,
          role: 'model'
        },
        finishReason:
          genericResponse.finishReason === 'tool_calls'
            ? 'FUNCTION_CALL'
            : genericResponse.finishReason === 'stop'
              ? 'STOP'
              : genericResponse.finishReason === 'length'
                ? 'MAX_TOKENS'
                : genericResponse.finishReason === 'content_filter'
                  ? 'SAFETY'
                  : 'STOP',
        index: 0,
        safetyRatings: []
      }
    ],
    promptFeedback: {
      safetyRatings: []
    }
  };

  return response;
}

/**
 * Process message content for Google format, handling tool calls and results
 * @param {Object} message - Message with potential tool calls or results
 * @returns {Object} Processed message for Google API
 */
export function processMessageForGoogle(message) {
  if (message.role === 'tool') {
    // Convert tool result to Google format
    let responseObj;
    try {
      responseObj =
        typeof message.content === 'string' ? JSON.parse(message.content) : message.content;
    } catch {
      responseObj = { result: message.content };
    }

    return {
      role: 'user',
      parts: [
        {
          functionResponse: {
            name: normalizeToolName(message.name || message.tool_call_id || 'unknown'),
            response: responseObj
          }
        }
      ]
    };
  } else if (message.role === 'assistant' && message.tool_calls) {
    // Convert assistant message with tool calls
    const parts = [];

    if (message.content) {
      parts.push({ text: message.content });
    }

    for (const toolCall of message.tool_calls) {
      let args = {};
      try {
        args =
          typeof toolCall.function.arguments === 'string'
            ? JSON.parse(toolCall.function.arguments)
            : toolCall.function.arguments;
      } catch (error) {
        logger.warn('Failed to parse tool call arguments', {
          component: 'GoogleConverter',
          error
        });
        args = {};
      }

      const functionCallPart = {
        functionCall: {
          name: normalizeToolName(toolCall.function.name),
          args
        }
      };
      // Gemini validates that a function call comes back with the thought
      // signature it was issued with (see ./thoughtSignatures.js).
      const thoughtSignature = extractThoughtSignature(toolCall);
      if (thoughtSignature) functionCallPart.thoughtSignature = thoughtSignature;
      parts.push(functionCallPart);
    }

    return { role: 'model', parts };
  }

  // Convert role names for Google
  const googleRole = message.role === 'assistant' ? 'model' : 'user';

  if (typeof message.content === 'string') {
    return {
      role: googleRole,
      parts: [{ text: message.content }]
    };
  }

  // Return message as-is for other cases
  return { ...message, role: googleRole };
}
