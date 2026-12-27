// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The ids of the tools of agent chats, in a module of their own: the tool
 * loader reads them without loading the chat store.
 *
 * @module services/agents/agentToolIds
 */

/** Says how the run ends: end state, result, open items. */
export const FINISH_RUN_TOOL_ID = 'finish_run';

/** Searches the agent's earlier chats with the user. */
export const SEARCH_CHATS_TOOL_ID = 'search_chats';

/** Reads one earlier chat of the agent with the user. */
export const READ_CHAT_TOOL_ID = 'read_chat';

/** Replaces the agent's to-do list for the run (`services/agents/todoList.js`). */
export const TODO_WRITE_TOOL_ID = 'todo_write';

/** Replaces the notes the agent keeps itself (`services/agents/agentNotes.js`). */
export const NOTES_WRITE_TOOL_ID = 'notes_write';

/** The tools that look into the agent's earlier chats; an agent can switch them off. */
export const EARLIER_CHAT_TOOL_IDS = Object.freeze([SEARCH_CHATS_TOOL_ID, READ_CHAT_TOOL_ID]);

/** The provider of the sources these tools report (`services/sources/producers/agentChat.js`). */
export const AGENT_CHAT_PROVIDER = 'agent-chat';

/** Every tool of agent chats. */
export const AGENT_TOOL_IDS = Object.freeze([
  FINISH_RUN_TOOL_ID,
  SEARCH_CHATS_TOOL_ID,
  READ_CHAT_TOOL_ID,
  TODO_WRITE_TOOL_ID,
  NOTES_WRITE_TOOL_ID
]);

/** Why a run ends blocked or needing attention. */
export const AGENT_ATTENTION_REASONS = Object.freeze([
  'needs_input',
  'needs_decision',
  'missing_access',
  'tool_failed',
  'limit_reached',
  'other'
]);
