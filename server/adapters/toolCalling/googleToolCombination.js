// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Google Search and function tools in one Gemini request.
 *
 * Gemini 3 and later accept `google_search` next to function declarations when
 * `toolConfig.includeServerSideToolInvocations` is set. In return the response
 * holds the searches Google ran (`toolCall` / `toolResponse` parts), and every
 * part of the turn has to come back unchanged, with its `id` and its thought
 * signature, in the next request. Older Gemini models and Gemma reject the
 * combination.
 *
 * @see https://ai.google.dev/gemini-api/docs/generate-content/tool-combination
 */

import { isPlausibleToolName } from './toolNameValidator.js';

const OLDER_GEMINI = /gemini-(?:[12](?:[.-]|$)|pro(?:-vision)?$)/;

/**
 * Whether a Google model takes function tools next to its own web search.
 * `nativeWebSearch.withTools` in the model configuration decides when set;
 * otherwise every Gemini model from version 3 on does.
 *
 * @param {Object} [model] - Model configuration
 * @returns {boolean}
 */
export function googleSearchTakesTools(model) {
  const configured = model?.nativeWebSearch?.withTools;
  if (typeof configured === 'boolean') return configured;
  const name = String(model?.modelId || model?.id || '').toLowerCase();
  return name.includes('gemini') && !OLDER_GEMINI.test(name);
}

/** Whether a part records a tool Google ran itself. */
export function isServerToolPart(part) {
  return Boolean(part?.toolCall || part?.toolResponse);
}

/**
 * Add the parts of one streamed chunk to the turn collected so far. Text that
 * arrived in pieces is joined; generated pictures are left out (they are never
 * sent back), as is a function call with a name no tool can have, which the
 * converter drops too.
 *
 * @param {Object[]} turn - collected parts, changed in place
 * @param {Object[]} parts - `candidates[0].content.parts` of the chunk
 */
export function collectTurnParts(turn, parts) {
  for (const part of parts) {
    if (!part || part.inlineData) continue;
    if (part.functionCall && !isPlausibleToolName(part.functionCall.name)) continue;
    const last = turn.at(-1);
    const joinsLast =
      typeof part.text === 'string' &&
      typeof last?.text === 'string' &&
      !last.thoughtSignature &&
      Boolean(last.thought) === Boolean(part.thought);
    if (joinsLast) {
      last.text += part.text;
      if (part.thoughtSignature) last.thoughtSignature = part.thoughtSignature;
    } else {
      turn.push({ ...part });
    }
  }
}

/**
 * The parts to send back for an assistant message, exactly as Gemini sent
 * them, or null when the message has none or no longer matches them (a call
 * was removed from it), so it is built from its text and calls instead.
 *
 * @param {Object} message
 * @returns {Object[]|null}
 */
export function replayedTurnParts(message) {
  const { provider, blocks } = message?.providerContent ?? {};
  if (provider !== 'google' || !Array.isArray(blocks) || blocks.length === 0) return null;
  const calls = blocks.filter(part => part?.functionCall).length;
  return calls === (message.tool_calls?.length ?? 0) ? blocks : null;
}
