// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The agent half of `resolveAppForChat` (`services/userApps/resolveApp.js`):
 * what a chat request may run under an agent id (`agt_…`).
 *
 * Only the owner chats with their agent, and only while the feature is on and
 * their groups grant `agents`. Everything else is the 404 of an unknown app:
 * an agent id cannot be probed. The app comes from `assembleAgentApp`, built
 * for the owner from the stored agent, its memory and its chat index.
 *
 * Memoised on `req` for the rest of the request.
 *
 * @module services/agents/agentResolution
 */
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { isAgentId } from '../../../shared/agentDefinition.js';
import { mayUseAgents } from './agentAccess.js';
import { getAgentRepository } from './AgentRepository.js';
import { getAgentMemoryStore } from './agentMemory.js';
import { getAgentChatIndex } from './agentChats.js';
import { assembleAgentApp } from '../run/assemble/fromAgent.js';
import { userAppCatalog } from '../userApps/userAppResolution.js';
import { currentUserAppSettings } from '../userApps/userAppSettings.js';

const COMPONENT = 'AgentResolution';

const requestMemo = new WeakMap();

function memoOf(req) {
  if (!req || typeof req !== 'object') return null;
  if (!requestMemo.has(req)) requestMemo.set(req, new Map());
  return requestMemo.get(req);
}

/**
 * Whether the caller owns the agent.
 *
 * @param {Object|null} agent
 * @param {Object|null|undefined} user
 * @returns {boolean}
 */
export function isAgentOwner(agent, user) {
  if (!agent?.ownerId || user?.id === null || user?.id === undefined) return false;
  return String(agent.ownerId) === String(user.id);
}

async function resolve(agentId, user, { repository, memoryStore, index }) {
  if (!isAgentId(agentId) || !mayUseAgents(user)) return null;
  const repo = repository || getAgentRepository();
  if (!repo.isAvailable()) return null;
  let agent;
  try {
    agent = await repo.get(agentId);
  } catch (error) {
    logger.warn('An agent could not be read', { component: COMPONENT, error: error.message });
    return null;
  }
  if (!agent || !isAgentOwner(agent, user)) return null;

  const [memory, entries, catalog] = await Promise.all([
    (memoryStore || getAgentMemoryStore()).get(agentId).catch(() => null),
    (index || getAgentChatIndex()).list(agentId).catch(() => []),
    userAppCatalog({
      owner: user,
      runner: user,
      content: { capabilities: { projects: agent.content?.tools?.projects || [] } }
    })
  ]);
  const { app, capabilities, approval } = assembleAgentApp(agent, {
    owner: user,
    catalog,
    memory,
    entries,
    models: configCache.getModels()?.data || [],
    userAppSettings: currentUserAppSettings()
  });
  return {
    app,
    userApp: null,
    agent: { record: agent, version: agent.version, capabilities, approval }
  };
}

/**
 * What a chat request may run under an agent id, or null.
 *
 * @param {string} agentId
 * @param {Object} user - `req.user` with resolved permissions.
 * @param {Object} [options]
 * @param {Object} [options.req] - The request; the decision is memoised on it.
 * @param {Object} [options.repository]
 * @param {Object} [options.memoryStore]
 * @param {Object} [options.index]
 * @returns {Promise<{app: Object, userApp: null, agent: {record: Object, version: number,
 *   capabilities: Object[], approval: {mode: string, chatGrants: boolean}}} | null>}
 */
export function resolveAgentForChat(agentId, user, { req, ...stores } = {}) {
  const memo = memoOf(req);
  const key = `agent:${agentId}`;
  if (memo?.has(key)) return memo.get(key);
  const pending = resolve(agentId, user, stores);
  memo?.set(key, pending);
  return pending;
}
