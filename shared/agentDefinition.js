// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the server and the client share about agents (feature `agents`): the
 * shape of an agent's id, its modes and delegation levels, and the limits of
 * its texts.
 *
 * Pure; imports nothing.
 *
 * @module shared/agentDefinition
 */

/** The prefix of every agent id the server mints. */
export const AGENT_ID_PREFIX = 'agt_';

/** The prefix and 16 random bytes in lower-case hex: 36 characters. */
const AGENT_ID_PATTERN = /^agt_[a-f0-9]{32}$/;

/**
 * Whether an id has the shape of an agent id: `agt_` and 32 lower-case hex
 * characters, as the server mints it.
 *
 * @param {unknown} id
 * @returns {boolean}
 *
 * @example
 * isAgentId('agt_3f9c2a0b1d4e5f60718293a4b5c6d7e8'); // → true
 * isAgentId('agt_helper'); // → false
 */
export function isAgentId(id) {
  return typeof id === 'string' && AGENT_ID_PATTERN.test(id);
}

/**
 * Who decides the steps of an agent's run: `free`, the agent itself; `fixed`,
 * a personal workflow the owner pinned at one version (its `procedure`);
 * `planned`, the agent writes a plan first and the plan runs step by step
 * (feature `agentPlannedMode`).
 */
export const AGENT_MODES = Object.freeze(['free', 'fixed', 'planned']);

/**
 * The plan approval of an agent in planned mode: `required`, nothing of a plan
 * runs before its owner approves it; `coversLaterChanges`, the approval also
 * covers the changes the agent makes to the plan while it runs. Without it a
 * running plan cannot change.
 */
export const DEFAULT_PLAN_APPROVAL = Object.freeze({ required: false, coversLaterChanges: true });

/**
 * Whose memory a chat with the agent starts from: `personal`, each person who
 * uses the agent keeps a memory of their own; `shared`, everyone reads the
 * agent's one memory, which only its owner (for a provided agent, its
 * publishers) changes.
 */
export const AGENT_MEMORY_SCOPES = Object.freeze(['personal', 'shared']);

/** How much of its work an agent may hand to sub-agents (`delegate`). */
export const AGENT_DELEGATION_LEVELS = Object.freeze(['off', 'normal', 'extensive']);

/** The longest texts of an agent definition, in characters, and the longest lists. */
export const AGENT_LIMITS = Object.freeze({
  name: 100,
  description: 500,
  goal: 4000,
  instructions: 20000,
  /** Skills an agent may name (`tools.skills`). */
  skills: 20
});
