// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which agent a usage figure belongs to, for administrators.
 *
 * A usage record names its agent by id, or by a fingerprint of it, depending on
 * the tracking mode when it was written (`usage/usageRecorder.js`). A report
 * compares it with the ids and fingerprints of the provided and shared agents.
 * Everything else (private agents, deleted ones) is one figure without a name:
 * what a private agent uses would show what its owner does.
 *
 * @module services/agents/agentUsageNames
 */
import { createHash } from 'node:crypto';
import { fingerprintRunId } from '../UserFingerprint.js';
import { getAgentRepository } from './AgentRepository.js';

/** The key of the figure of all agents that are not named. */
export const UNNAMED_AGENTS = 'private';

const keysOf = async id => [id, await fingerprintRunId('agent', id)];

/**
 * @param {Object} [options]
 * @param {Object} [options.repository]
 * @returns {Promise<{describe: Function, fold: Function, version: string}>}
 *   `describe(key)` is `{id, name, kind}` (`id` and `name` null for the unnamed);
 *   `fold(byAgent, create, merge)` sums the entries of a rollup's map per agent, under
 *   the agent's id or {@link UNNAMED_AGENTS}; `version` changes with the agents that are
 *   named, for the key of a cached answer.
 */
export async function agentUsageNames({ repository = getAgentRepository() } = {}) {
  const agents = new Map();
  const idOf = new Map();
  const entries = repository.isAvailable() ? await repository.directory.list() : [];
  for (const { id, name, kind } of entries) {
    if (kind === 'private') continue;
    agents.set(id, { id, name, kind });
    for (const key of await keysOf(id)) idOf.set(key, id);
  }
  const version = createHash('sha256')
    .update(
      JSON.stringify(
        [...agents.values()]
          .map(agent => Object.values(agent))
          .sort(([a], [b]) => a.localeCompare(b))
      )
    )
    .digest('hex');
  return {
    version,
    describe: key => agents.get(key) || { id: null, name: null, kind: 'private' },
    fold(byAgent, create, merge) {
      const folded = {};
      for (const [stored, entry] of Object.entries(byAgent || {})) {
        const key = idOf.get(stored) || UNNAMED_AGENTS;
        merge((folded[key] ??= create()), entry);
      }
      return folded;
    }
  };
}

/**
 * The ids the usage records of an agent carry.
 *
 * @param {string} agentId
 * @param {Object} [options]
 * @param {Object} [options.repository]
 * @returns {Promise<Set<string>|null>} null for an agent that is private or not known
 */
export async function usageKeysOfAgent(agentId, options) {
  const { describe } = await agentUsageNames(options);
  return describe(agentId).id ? new Set(await keysOf(agentId)) : null;
}
