// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The `delegate` tool (#3196): a run hands one part of its task to a
 * sub-agent and waits for its report (`childRun.js`).
 *
 * Its definition is shipped and read in place (`server/defaults/tools/delegate.json`,
 * never copied into `contents/tools/`), like the chat context tools. It is
 * offered to the model of an app's run when all of these hold:
 *
 * - the feature `subAgents` is on;
 * - the app's `delegation` level offers sub-agents under the user's limits
 *   (`delegationLevel.js`);
 * - the run belongs to a chat (a request that names one).
 *
 * A sub-agent itself is never offered it (`assemble/fromBrief.js`), and the
 * call refuses a run that is one (`DELEGATION_DEPTH_EXCEEDED`).
 *
 * @module services/delegation/delegateTools
 */

import { readShippedToolDefinitions } from '../tools/shippedToolDefinitions.js';
import { localizeTools, platformDefaultLanguage } from '../../utils/toolLocalization.js';
import { DELEGATE_ACTIVITY_KIND, DELEGATE_TOOL_ID, isDelegateTool } from './delegateToolIds.js';

export { DELEGATE_ACTIVITY_KIND, DELEGATE_TOOL_ID, isDelegateTool };

const DEFINITIONS = readShippedToolDefinitions([DELEGATE_TOOL_ID]);

/**
 * The `delegate` tool for a run, localized, or none.
 *
 * @param {Object} params
 * @param {boolean} params.offered - whether the app's delegation allowance offers sub-agents
 * @param {string|null} [params.chatId] - the chat of the run
 * @param {string|null} [params.language]
 * @param {boolean} [params.background] - background sub-agents are offered: the
 *   `background` parameter stays (`reportWake.areBackgroundSubAgentsConfigured`)
 * @returns {Object[]}
 */
export function delegateToolsFor({ offered, chatId, language = null, background = false }) {
  if (!offered || typeof chatId !== 'string' || !chatId) return [];
  const definition = DEFINITIONS.get(DELEGATE_TOOL_ID);
  return localizeTools(
    [background ? definition : withoutBackground(definition)],
    language || platformDefaultLanguage()
  );
}

/** The definition without its `background` parameter: where the installation does not offer it. */
function withoutBackground(definition) {
  const { background: _background, ...properties } = definition.parameters?.properties || {};
  return { ...definition, parameters: { ...definition.parameters, properties } };
}

/**
 * Run a `delegate` call (`runTool` dispatches the id here).
 *
 * @param {Object} params - the model's arguments plus iHub's context
 * @param {Object} options - the tool runner's options: `run`, `signal`, `idempotencyKey`
 * @returns {Promise<string|Object>}
 */
export async function runDelegateTool(params = {}, options = {}) {
  const { delegate } = await import('./childRun.js');
  return delegate(params, options);
}
