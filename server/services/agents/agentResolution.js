// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The agent half of `resolveAppForChat` (`services/userApps/resolveApp.js`):
 * what a chat request may run under an agent id (`agt_…`).
 *
 * The owner chats with their agent, and so does someone the owner shared it
 * with while the share holds (`agentSharing.js`), each only while the feature
 * is on and their groups grant `agents`. Everything else is the 404 of an
 * unknown app: an agent id cannot be probed. The app comes from
 * `assembleAgentApp`, built for the person who chats: from the stored agent,
 * that person's memory of it and their own chats of it. Someone the agent is
 * shared with runs it as themselves, within what the owner may use.
 *
 * Memoised on `req` for the rest of the request.
 *
 * @module services/agents/agentResolution
 */
import configCache from '../../configCache.js';
import { canUserAccessResource } from '../../utils/authorization.js';
import logger from '../../utils/logger.js';
import { isAgentId } from '../../../shared/agentDefinition.js';
import { mayUseAgents } from './agentAccess.js';
import { getAgentRepository, isProvidedAgent } from './AgentRepository.js';
import { applyUserSettings, getAgentUserSettingsStore } from './agentUserSettings.js';
import { getAgentMemoryStore, IDENTITY_MEMORY_PLACE, memoryPlaceFor } from './agentMemory.js';
import { getAgentChatIndex } from './agentChats.js';
import { assembleAgentApp } from '../run/assemble/fromAgent.js';
import { agentPermissions, lookupAgentOwner } from './agentSharing.js';
import { effectiveGroups } from '../prompts/userPromptAccess.js';
import { hasOwnIdentity, identityIdOf, isGrantedChatAccess } from './agentIdentity.js';
import { resolveChatOwner } from '../chat/chatOwner.js';
import runLog from '../loop/RunLog.js';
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

/**
 * The chat owner id of a person, as their chats of an agent are indexed
 * under it; null when it cannot be told.
 *
 * @param {Object} user
 * @returns {Promise<string|null>}
 */
export async function chatOwnerIdOf(user) {
  try {
    const owner = await resolveChatOwner(user, { mode: runLog.identityMode() });
    return owner?.id ? String(owner.id) : null;
  } catch {
    return null;
  }
}

/**
 * Every chat owner id a person's chats of an agent can be indexed under: a
 * chat keeps the id of the identity mode it was created in, and the mode can
 * change (`default` keeps the user id, `pseudonymized` a fingerprint of it).
 *
 * @param {Object} user
 * @returns {Promise<string[]>}
 */
export async function chatOwnerIdsOf(user) {
  const ids = new Set();
  for (const mode of ['default', 'pseudonymized']) {
    try {
      const owner = await resolveChatOwner(user, { mode });
      if (owner?.id) ids.add(String(owner.id));
    } catch {
      // A mode that cannot resolve this person adds nothing.
    }
  }
  return [...ids];
}

/**
 * The index entries of an agent's chats that belong to one person: an agent
 * someone shared keeps everyone's chats apart.
 *
 * @param {Object[]} entries
 * @param {string|string[]|null} ownerIds - {@link chatOwnerIdsOf}, or one id.
 * @returns {Object[]}
 */
export function entriesOf(entries, ownerIds) {
  const ids = new Set((Array.isArray(ownerIds) ? ownerIds : [ownerIds]).filter(Boolean));
  if (ids.size === 0) return [];
  return (entries || []).filter(entry => ids.has(String(entry?.ownerId ?? '')));
}

/**
 * What the caller may do with the agent, and as whom it runs for them.
 *
 * @param {Object} agent
 * @param {Object} user - `req.user` with resolved permissions.
 * @param {Object} [options]
 * @param {Function} [options.lookupOwner] - `lookupAgentOwner`, for tests.
 * @returns {{permissions: ReturnType<typeof agentPermissions>, owner: Object|null}}
 */
export function agentAccessFor(agent, user, { lookupOwner = lookupAgentOwner } = {}) {
  if (isAgentOwner(agent, user)) {
    return { permissions: agentPermissions(agent, user), owner: user };
  }
  if (isProvidedAgent(agent)) {
    // A provided agent runs as the person who uses it, with their rights.
    const permissions = agentPermissions(agent, user, { groups: effectiveGroups(user) });
    if (!permissions.canView && isGrantedChatAccess(agent, user)) {
      // Named in the chat access of its own identity: sees the agent and reads
      // the identity's chats, but does not use it.
      return { permissions: { ...permissions, canView: true, access: 'chatAccess' }, owner: null };
    }
    return { permissions, owner: permissions.canUse ? user : null };
  }
  const info = lookupOwner(agent);
  const permissions = agentPermissions(agent, user, {
    groups: effectiveGroups(user),
    owner: info
  });
  return { permissions, owner: info.principal || null };
}

/**
 * How the agents of a list of chats are shown: name, icon and colour of each
 * one the caller may see. An agent that is gone, or that they can no longer
 * see, is left out. Each agent is read once.
 *
 * @param {Object[]} chats - Stored chats; a chat of an agent has its id as `appId`.
 * @param {Object} user - `req.user` with resolved permissions.
 * @param {Object} [options] - `repository` and `lookupOwner`, for tests.
 * @param {boolean} [options.all=false] - The viewer is an administrator, who sees every
 *   agent's name.
 * @returns {Promise<Map<string, {name: string, icon?: string, color?: string}>>} By agent id.
 */
export async function agentLabelsFor(chats, user, { repository, lookupOwner, all = false } = {}) {
  const labels = new Map();
  const ids = [...new Set((chats || []).map(chat => chat?.appId).filter(isAgentId))];
  if (ids.length === 0 || (!all && !mayUseAgents(user))) return labels;
  const repo = repository || getAgentRepository();
  if (!repo.isAvailable()) return labels;
  await Promise.all(
    ids.map(async id => {
      try {
        const agent = await repo.get(id);
        if (!agent) return;
        if (!all && !agentAccessFor(agent, user, { lookupOwner }).permissions.canView) return;
        const { name, icon, color } = agent.content || {};
        labels.set(id, { name, ...(icon ? { icon } : {}), ...(color ? { color } : {}) });
      } catch (error) {
        logger.warn('An agent could not be read', { component: COMPONENT, error: error.message });
      }
    })
  );
  return labels;
}

async function resolve(
  agentId,
  user,
  { repository, memoryStore, index, lookupOwner, settingsStore }
) {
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
  if (!agent) return null;
  const { permissions, owner } = agentAccessFor(agent, user, { lookupOwner });
  if (!permissions.canUse || !owner) return null;
  const member = !permissions.isOwner;
  const provided = isProvidedAgent(agent);
  if (provided) agent = await withUserSettings(agent, user, settingsStore);

  const chatOwnerIds = await chatOwnerIdsOf(user);
  const [memory, entries, chatOwnerId, catalog] = await Promise.all([
    (memoryStore || getAgentMemoryStore())
      .get(agentId, memoryPlaceFor(agent, { isOwner: !member, userId: user.id }))
      .catch(() => null),
    // Only the caller's entries are read, so other people's chats never use up the cap.
    (index || getAgentChatIndex()).list(agentId, { ownerIds: chatOwnerIds }).catch(() => []),
    chatOwnerIdOf(user),
    userAppCatalog({
      owner: member && !provided ? owner : user,
      runner: user,
      content: { capabilities: { projects: agent.content?.tools?.projects || [] } }
    })
  ]);
  if (member && chatOwnerId) {
    // So that deleting this person finds their chat entries on the agent.
    await repo.markParticipant(agentId, String(user.id), chatOwnerId).catch(error =>
      logger.warn('A shared agent could not note its participant', {
        component: COMPONENT,
        error: error.message
      })
    );
  }
  const { app, capabilities, approval } = assembleAgentApp(agent, {
    // A provided agent's owner is the person who runs it.
    owner: member && !provided ? owner : user,
    ...(member ? { runner: user } : {}),
    catalog,
    memory,
    entries: entriesOf(entries, chatOwnerIds),
    models: configCache.getModels()?.data || [],
    userAppSettings: currentUserAppSettings()
  });
  return {
    app,
    userApp: null,
    agent: {
      record: agent,
      version: agent.version,
      capabilities,
      approval,
      access: permissions.access
    }
  };
}

/**
 * What a scheduled run of an agent with its own identity runs: the agent
 * assembled for that identity, with the identity's memory and chats. Not a
 * share decision: only the run of an admin's task gets here
 * (`scheduler/tasks/taskExecution.js`).
 *
 * @param {Object} agent - The stored agent, with its own identity.
 * @param {Object} identity - The identity's resolved principal (`agentIdentity.resolveAgentIdentity`).
 * @param {Object} [stores]
 * @returns {Promise<Object|null>} the shape of {@link resolveAgentForChat}
 */
export async function resolveAgentAsIdentity(agent, identity, { memoryStore, index } = {}) {
  if (!hasOwnIdentity(agent) || identity?.id !== identityIdOf(agent.id)) return null;
  const chatOwnerId = await chatOwnerIdOf(identity);
  const [memory, entries, catalog] = await Promise.all([
    (memoryStore || getAgentMemoryStore()).get(agent.id, IDENTITY_MEMORY_PLACE).catch(() => null),
    (index || getAgentChatIndex())
      .list(agent.id, { ownerIds: chatOwnerId ? [chatOwnerId] : [] })
      .catch(() => []),
    userAppCatalog({
      owner: identity,
      runner: identity,
      content: { capabilities: { projects: agent.content?.tools?.projects || [] } }
    })
  ]);
  const { app, capabilities, approval } = assembleAgentApp(agent, {
    owner: identity,
    runner: identity,
    catalog,
    memory,
    entries: entriesOf(entries, chatOwnerId),
    models: configCache.getModels()?.data || [],
    userAppSettings: currentUserAppSettings()
  });
  return {
    app,
    userApp: null,
    agent: { record: agent, version: agent.version, capabilities, approval, access: 'identity' }
  };
}

/**
 * A provided agent with the person's own values for the fields its publisher
 * left open: a model only while the person may still use it.
 */
async function withUserSettings(agent, user, settingsStore) {
  const open = agent.userSettableFields || [];
  if (open.length === 0) return agent;
  const settings = await (settingsStore || getAgentUserSettingsStore())
    .get(agent.id, String(user.id))
    .catch(() => null);
  if (!settings) return agent;
  const usable = { ...settings };
  if (usable.model && !canUserAccessResource(user, 'models', usable.model)) delete usable.model;
  return { ...agent, content: applyUserSettings(agent.content, open, usable) };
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
