// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The follow-up tools (#3197): `schedule_followup` and `cancel_followup`.
 *
 * Their definitions are shipped and read in place
 * (`server/defaults/tools/<id>.json`, never copied into `contents/tools/`),
 * like the `delegate` tool. They are offered to the model of a person's chat
 * turn when all of these hold (`services/tools/appTools.js`):
 *
 * - the feature `followUps` is on and scheduled tasks are available;
 * - the user may do unattended work (`followUpSettings.canUseFollowUps`);
 * - the turn belongs to a saved chat (not a temporary one).
 *
 * A scheduled run, a workflow node, an MCP or A2A run and a sub-agent are
 * never offered them. Each call checks all of it again (`followUps.js`).
 *
 * @module services/followups/followUpTools
 */
import { readShippedToolDefinitions } from '../tools/shippedToolDefinitions.js';
import { localizeTools, platformDefaultLanguage } from '../../utils/toolLocalization.js';
import {
  CANCEL_FOLLOWUP_TOOL_ID,
  FOLLOWUP_TOOL_IDS,
  SCHEDULE_FOLLOWUP_TOOL_ID
} from './followUpToolIds.js';
import { canUseFollowUps } from './followUpSettings.js';

const DEFINITIONS = readShippedToolDefinitions(FOLLOWUP_TOOL_IDS);

/**
 * The follow-up tools for a person's chat turn, localized, or none.
 *
 * @param {Object} params
 * @param {boolean} params.available - whether the installation offers follow-ups
 * @param {Object|null} params.user
 * @param {string|null} [params.chatId]
 * @param {boolean} [params.temporary] - the chat is temporary
 * @param {string|null} [params.language]
 * @returns {Object[]}
 */
export function followUpToolsFor({ available, user, chatId, temporary = false, language = null }) {
  if (!available || temporary === true || typeof chatId !== 'string' || !chatId) return [];
  if (!canUseFollowUps(user)) return [];
  return localizeTools(
    FOLLOWUP_TOOL_IDS.map(id => DEFINITIONS.get(id)),
    language || platformDefaultLanguage()
  );
}

/**
 * Run a follow-up tool call (`runTool` dispatches the ids here).
 *
 * @param {string} toolId
 * @param {Object} params - the model's arguments plus iHub's context (`user`, `chatId`, …)
 * @param {Object} [options] - the tool runner's options: `run`
 * @returns {Promise<Object>}
 */
export async function runFollowUpTool(toolId, params = {}, options = {}) {
  const { scheduleFollowUp, cancelFollowUp } = await import('./followUps.js');
  const run = options.run ?? null;
  if (toolId === SCHEDULE_FOLLOWUP_TOOL_ID) {
    return scheduleFollowUp({
      user: params.user,
      chatId: params.chatId,
      run,
      at: params.at,
      prompt: params.prompt,
      cancelOn: params.cancelOn,
      timezone: params.clientTimezone,
      language: params.language
    });
  }
  if (toolId === CANCEL_FOLLOWUP_TOOL_ID) {
    return cancelFollowUp({ user: params.user, chatId: params.chatId, run, id: params.id });
  }
  throw new Error(`Unknown follow-up tool: ${toolId}`);
}
