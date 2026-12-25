// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which agent a run belongs to, from the ids the run carries. No store is
 * read here, so the run ledger and the job recipes can use it.
 *
 * @module services/agents/runAgentRef
 */
import { isAgentId } from '../../../shared/agentDefinition.js';

/**
 * The agent of a run, from the ids it carries: named as such, or as the app of
 * a chat with an agent (`appId` is the agent's id there).
 *
 * @param {{agentId?: string|null, appId?: string|null}} [refs]
 * @returns {string|null}
 */
export function runAgentIdOf({ agentId, appId } = {}) {
  if (isAgentId(agentId)) return agentId;
  return isAgentId(appId) ? appId : null;
}

/**
 * The refs of a run with its agent on them. A run started by another run
 * (a sub-agent) belongs to the agent of that run.
 *
 * @param {Object} [refs]
 * @param {Object|null} [parentRefs] - The refs of the run that started it.
 * @returns {Object} `refs` itself for a run of no agent.
 */
export function withRunAgent(refs = {}, parentRefs = null) {
  const agentId = runAgentIdOf(refs) || runAgentIdOf(parentRefs || {});
  return agentId && refs?.agentId !== agentId ? { ...refs, agentId } : refs;
}
