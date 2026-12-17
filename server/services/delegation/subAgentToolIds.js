// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The ids of the tools a chat's run uses to look after its sub-agents
 * (#3196), in a module of their own like `delegateToolIds.js`: the tool
 * loader and the tool runner read them without loading the run service.
 *
 * @module services/delegation/subAgentToolIds
 */

/** Lists the sub-agents of the chat. */
export const LIST_SUB_AGENTS_TOOL_ID = 'list_sub_agents';

/** Where one sub-agent of the chat stands. */
export const CHECK_SUB_AGENT_TOOL_ID = 'check_sub_agent';

/** Stops a sub-agent of the chat that works in the background. */
export const CANCEL_SUB_AGENT_TOOL_ID = 'cancel_sub_agent';

/** Every sub-agent tool. */
export const SUB_AGENT_TOOL_IDS = Object.freeze([
  LIST_SUB_AGENTS_TOOL_ID,
  CHECK_SUB_AGENT_TOOL_ID,
  CANCEL_SUB_AGENT_TOOL_ID
]);
