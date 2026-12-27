// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the agent routes answer about one agent.
 *
 * @module services/agents/agentView
 */
import { hasNoOwner } from './agentPause.js';

/**
 * The body of an agent: its content, its version, when it changed, and whom
 * it runs as. Built key by key; nothing of the stored record is spread.
 *
 * @param {Object} agent - The stored agent (`AgentRepository`).
 * @returns {Object}
 */
export function agentView(agent) {
  const content = agent?.content || {};
  return {
    id: agent.id,
    name: content.name ?? '',
    description: content.description ?? '',
    goal: content.goal ?? '',
    instructions: content.instructions ?? '',
    ...(content.icon ? { icon: content.icon } : {}),
    ...(content.color ? { color: content.color } : {}),
    model: content.model ?? null,
    tools: structuredClone(content.tools || {}),
    skills: content.skills === true,
    mode: content.mode || 'free',
    // The workflow a fixed agent follows, at the revision its owner pinned.
    procedure:
      content.mode === 'fixed' && content.procedure
        ? { workflowId: content.procedure.workflowId, revision: content.procedure.revision }
        : null,
    // Whether a planned agent's plan waits for its owner, and whether that
    // approval also covers the changes the agent makes to the plan later.
    planApproval:
      content.mode === 'planned' && content.planApproval
        ? {
            required: content.planApproval.required === true,
            coversLaterChanges: content.planApproval.coversLaterChanges !== false
          }
        : null,
    delegation: content.delegation || 'normal',
    // Whether everyone who uses the agent reads its one memory, or each person their own.
    memoryScope: content.memoryScope === 'shared' ? 'shared' : 'personal',
    ownNotes: content.ownNotes === true,
    version: agent.version,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
    // An agent runs as the person who chats with it: for its owner, as the owner.
    runsAs: 'owner',
    // Nobody, once the owner's account was deleted.
    owner: hasNoOwner(agent)
      ? { id: null, name: '' }
      : { id: agent.ownerId, name: agent.ownerName || agent.ownerId }
  };
}

/**
 * What goes with an agent when it is deleted, for the delete dialog: its
 * chats, its scheduled runs and its memory (`agentDeletion.js`).
 *
 * @param {Object} agent - The stored agent.
 * @param {Object} [options]
 * @param {string|null} [options.chatOwnerId] - Count only the owner's chats.
 * @returns {Promise<{chats: number, scheduledRuns: number, memory: number}>}
 */
export async function agentCounts(agent, { chatOwnerId } = {}) {
  const { countAgentData } = await import('./agentDeletion.js');
  return countAgentData(agent, chatOwnerId === undefined ? {} : { chatOwnerId });
}
