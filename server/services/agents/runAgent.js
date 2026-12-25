// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The agent a run belongs to: which one it is, whether the run acts as the
 * agent itself, and what an admin sees of it (its name and its reach, never
 * its instructions, memory or chats).
 *
 * The job of a run (`run/jobs/JobStore.js`) and its summary (`refs.agentId`)
 * store the id only. The name is read when a list is read, so a renamed agent
 * shows its new name and a deleted one leaves no name behind.
 *
 * Which agent a run belongs to is read from its ids in `runAgentRef.js`.
 *
 * @module services/agents/runAgent
 */
import { isAgentId } from '../../../shared/agentDefinition.js';
import logger from '../../utils/logger.js';
import { getAgentRepository, isProvidedAgent } from './AgentRepository.js';
import { hasOwnIdentity, identityIdOf } from './agentIdentity.js';

const COMPONENT = 'RunAgent';

/** What an agent is to an admin; `deleted` for one that is gone. */
export const RUN_AGENT_KINDS = Object.freeze(['provided', 'shared', 'private', 'deleted']);

/**
 * How a scheduled run of an agent acts: `agent` for an agent with its own
 * identity, null for one that runs as the owner of the task. Never throws:
 * without an answer the run is admitted without the mark.
 *
 * @param {{agentId?: string|null}|null} run - The run document.
 * @param {Object} [deps]
 * @param {Object} [deps.repository]
 * @returns {Promise<'agent'|null>}
 */
export async function scheduledActsAs(run, { repository } = {}) {
  if (!isAgentId(run?.agentId)) return null;
  try {
    const agent = await (repository || getAgentRepository()).get(run.agentId);
    return hasOwnIdentity(agent) ? 'agent' : null;
  } catch (error) {
    logger.warn('The agent of a scheduled run could not be read', {
      component: COMPONENT,
      error: error.message
    });
    return null;
  }
}

/** Whether a principal is the identity of this agent. */
export function isIdentityOfAgent(principalId, agentId) {
  return Boolean(agentId && principalId) && String(principalId) === identityIdOf(agentId);
}

/** `provided`, `shared` or `private`, from the stored agent. */
export function agentKindOf(agent) {
  if (isProvidedAgent(agent)) return 'provided';
  return (agent?.shares || []).length > 0 ? 'shared' : 'private';
}

/**
 * Name and kind of each agent of a list of runs, each read once. An agent that
 * is gone is `{ name: null, kind: 'deleted' }`; one that could not be read is
 * left out.
 *
 * @param {Array<string|null>} agentIds
 * @param {Object} [deps]
 * @param {Object} [deps.repository]
 * @returns {Promise<Map<string, {name: string|null, kind: string}>>}
 */
export async function describeRunAgents(agentIds, { repository } = {}) {
  const described = new Map();
  const ids = [...new Set(agentIds.filter(isAgentId))];
  if (ids.length === 0) return described;
  const repo = repository || getAgentRepository();
  if (!repo.isAvailable()) return described;
  await Promise.all(
    ids.map(async id => {
      try {
        const agent = await repo.get(id);
        described.set(
          id,
          agent
            ? { name: agent.content?.name || null, kind: agentKindOf(agent) }
            : { name: null, kind: 'deleted' }
        );
      } catch (error) {
        logger.warn('The agent of a run could not be read', {
          component: COMPONENT,
          error: error.message
        });
      }
    })
  );
  return described;
}
