// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The client addresses of the agents pages (feature `agents`). */

/** The list of the viewer's agents. */
export const AGENTS_PATH = '/agents';

/** The form for a new agent. */
export const NEW_AGENT_PATH = '/agents/new';

/** The tabs of an agent's page, in their order; the first is the default. */
export const AGENT_TABS = Object.freeze(['activity', 'chats', 'scheduled', 'memory', 'lessons']);

const seg = agentId => encodeURIComponent(agentId);

/**
 * The page of one agent, optionally on a tab other than the first.
 *
 * @param {string} agentId
 * @param {string} [tab]
 * @returns {string}
 */
export const agentPath = (agentId, tab) =>
  tab && tab !== AGENT_TABS[0] ? `/agents/${seg(agentId)}?tab=${tab}` : `/agents/${seg(agentId)}`;

/** The form that changes one agent. */
export const agentEditPath = agentId => `/agents/${seg(agentId)}/edit`;

/** A new chat with one agent; `message`, when given, is sent at once. */
export const newAgentChatPath = (agentId, message, { goal = false } = {}) =>
  message
    ? `/agents/${seg(agentId)}/chats/new?${new URLSearchParams({
        prefill: message,
        send: 'true',
        // Work until done: the message goes as a goal.
        ...(goal ? { goal: '1' } : {})
      })}`
    : `/agents/${seg(agentId)}/chats/new`;

/** A stored chat of one agent. */
export const agentChatPath = (agentId, chatId) =>
  `/agents/${seg(agentId)}/chats/${encodeURIComponent(chatId)}`;

/** A stored chat of one agent with a first message that is sent at once (a handoff). */
export const agentChatWithMessagePath = (agentId, chatId, message) =>
  `${agentChatPath(agentId, chatId)}?${new URLSearchParams({ prefill: message, send: 'true' })}`;

/** The end states that wait for the person: shown under "Needs you". */
export const NEEDS_YOU_STATES = Object.freeze(['needs_attention', 'blocked']);

/** Admin → Agents: every agent, for administrators. */
export const ADMIN_AGENTS_PATH = '/admin/agents';

/** Admin → Agents: the provided agents. */
export const PROVIDED_AGENTS_PATH = '/admin/agents?tab=provided';

/** The administration page of any one agent. */
export const adminAgentPath = agentId => `/admin/agents/${seg(agentId)}`;

/** The form for a new provided agent. */
export const NEW_PROVIDED_AGENT_PATH = '/admin/agents/new';

/** The form that changes one provided agent. */
export const providedAgentEditPath = agentId => `/admin/agents/${seg(agentId)}/edit`;

/** What one agent changed in connected systems, for administrators. */
export const agentChangesPath = agentId => `/admin/agents/${seg(agentId)}/changes`;
