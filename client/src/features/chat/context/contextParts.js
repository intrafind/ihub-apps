// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What fills the chat's context window (#4486), as the panel behind the
 * context indicator lists it. The server sends the split of the figure it
 * counted (`context/usage` → `breakdown`); what the person typed or attached
 * since that answer is conversation. Without a split from the server only
 * the app's instructions and the conversation can be told apart.
 */

/** The parts in the order the panel lists them. */
export const CONTEXT_PART_KEYS = Object.freeze([
  'instructions',
  'tools',
  'conversation',
  'toolResults'
]);

/**
 * @param {Object} params
 * @param {Object|null} params.serverBreakdown - `breakdown` of the last server figure
 * @param {number} params.systemTokens - the app's instructions, estimated here
 * @param {number} params.addedTokens - history after the server's figure plus the pending input
 * @param {number} [params.totalTokens] - the whole figure the indicator shows; without a
 *   split from the server, all of it but the instructions is conversation
 * @returns {{parts: Object<string, number>, detailed: boolean}}
 */
export function contextPartsOf({
  serverBreakdown,
  systemTokens = 0,
  addedTokens = 0,
  totalTokens
}) {
  const added = Math.max(0, Number(addedTokens) || 0);
  const valid =
    serverBreakdown &&
    typeof serverBreakdown === 'object' &&
    CONTEXT_PART_KEYS.every(key => Number(serverBreakdown[key]) >= 0);
  if (valid) {
    return {
      detailed: true,
      parts: {
        instructions: Number(serverBreakdown.instructions),
        tools: Number(serverBreakdown.tools),
        conversation: Number(serverBreakdown.conversation) + added,
        toolResults: Number(serverBreakdown.toolResults)
      }
    };
  }
  const instructions = Math.max(0, Number(systemTokens) || 0);
  const total = Number(totalTokens);
  return {
    detailed: false,
    parts: {
      instructions,
      tools: 0,
      conversation: Number.isFinite(total) ? Math.max(0, total - instructions) : added,
      toolResults: 0
    }
  };
}
