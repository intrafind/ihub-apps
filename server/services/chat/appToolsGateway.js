// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * App Tools Gateway (removed feature)
 *
 * Offering iHub apps to a model as `app__<appId>` tools was removed, for chat
 * apps and for Agent Factory profiles alike. The legacy PromptNodeExecutor
 * still imports these functions, so they stay with inert bodies: no app is
 * offered as a tool and a call to one is refused. The executor then records
 * every app a profile lists as not registered (`resolve-failed`). This module
 * goes away together with that executor.
 *
 * External MCP and A2A clients still call apps as `app__<appId>`; that path is
 * `services/mcp/appInvoker.js` → `ChatService.invokeAppInternal()` and does not
 * pass through here.
 */

/** Prefix of the tool id an app had when offered as a tool (`app__<appId>`). */
export const APP_TOOL_ID_PREFIX = 'app__';

const REMOVED_MESSAGE = 'Apps can no longer be called as tools';

function isAppToolId(id) {
  return typeof id === 'string' && id.startsWith(APP_TOOL_ID_PREFIX);
}

/**
 * Tool descriptors for apps listed as tools. Always none: the feature was
 * removed.
 *
 * @returns {Promise<Array>} an empty list
 */
export async function getAppAsTools() {
  return [];
}

/**
 * Drop any `app__*` tool from a tool list, so none reaches the model.
 *
 * @param {Array} tools
 * @returns {Array} the list without app tools; the same array when it has none
 */
export function stripAppToolsForAgent(tools) {
  if (!Array.isArray(tools) || !tools.some(t => isAppToolId(t?.id))) return tools;
  return tools.filter(t => !isAppToolId(t?.id));
}

/**
 * Refuse a call to an app tool (e.g. a hallucinated `app__*` tool call).
 *
 * @param {Object} opts
 * @param {string} opts.toolId
 * @returns {Promise<{error: true, message: string}>}
 */
export async function invokeAppTool({ toolId } = {}) {
  if (!isAppToolId(toolId)) {
    throw new Error(`Invalid app tool id: ${toolId}`);
  }
  return { error: true, message: REMOVED_MESSAGE };
}
