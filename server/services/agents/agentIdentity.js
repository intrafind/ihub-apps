// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An agent's own identity: a provided agent whose scheduled runs act as the
 * agent itself and not as a person.
 *
 * Only an admin (`adminAccess`) gives a provided agent its own identity, and
 * only an admin attaches a scheduled task to it. Stored on the agent:
 *
 * | Field | Meaning |
 * | --- | --- |
 * | `identity.mode` | `own`; no `identity` means the agent runs as the person who uses it |
 * | `identity.groups` | The groups the identity acts with; never one that grants admin rights |
 * | `identity.usageLimits` | Tokens per `day`, `week`, `month` across all models; `-1` unlimited |
 * | `chatAccess.users`, `chatAccess.groups` | Who may read the identity's chats and answer its questions |
 *
 * The identity's principal id is `agent:<agentId>`. It is resolved like a user
 * of its groups (`principalResolver`, source `service`) and never holds
 * `adminAccess`, `contentAdmin` or `publishAgents`, whatever its groups say.
 * Its usage is counted under its own id, against its own limits (the
 * installation default `platform.agents.identityUsageLimits`, which the admin
 * may change per agent). Nothing is charged to the admin who made it.
 *
 * @module services/agents/agentIdentity
 */
import configCache from '../../configCache.js';
import { resolvePrincipal } from '../run/principalResolver.js';
import { effectiveGroups } from '../prompts/userPromptAccess.js';
import { loadGroupsConfiguration } from '../../utils/authorization.js';
import { isProvidedAgent } from './AgentRepository.js';

/** Prefix of an agent identity's principal id. */
export const AGENT_IDENTITY_PREFIX = 'agent:';

/** The token windows an identity's limits name. */
export const IDENTITY_LIMIT_WINDOWS = Object.freeze(['day', 'week', 'month']);

/** Built-in limits of an identity, in tokens across all models (`-1` is unlimited). */
export const DEFAULT_IDENTITY_USAGE_LIMITS = Object.freeze({
  day: 2_000_000,
  week: -1,
  month: 20_000_000
});

/** Groups an identity can never act with. */
const UNASSIGNABLE_GROUPS = Object.freeze(['anonymous']);

/**
 * The principal id of an agent's identity.
 *
 * @param {string} agentId
 * @returns {string}
 */
export function identityIdOf(agentId) {
  return `${AGENT_IDENTITY_PREFIX}${agentId}`;
}

/**
 * Whether the agent runs its scheduled runs as itself.
 *
 * @param {Object|null|undefined} agent - The stored agent.
 * @returns {boolean}
 */
export function hasOwnIdentity(agent) {
  return isProvidedAgent(agent) && agent.identity?.mode === 'own';
}

/** A window value as a limit: a whole number of at least -1, or undefined. */
function limitOf(value) {
  return Number.isInteger(value) && value >= -1 ? value : undefined;
}

/**
 * The installation default of an identity's limits (`platform.agents.identityUsageLimits`).
 *
 * @param {Object} [platform]
 * @returns {{day: number, week: number, month: number}}
 */
export function defaultIdentityUsageLimits(platform = configCache.getPlatform?.() || {}) {
  const block = platform?.agents?.identityUsageLimits;
  const out = {};
  for (const window of IDENTITY_LIMIT_WINDOWS) {
    out[window] = limitOf(block?.[window]) ?? DEFAULT_IDENTITY_USAGE_LIMITS[window];
  }
  return out;
}

/**
 * The limits an identity runs under: the agent's own values over the default.
 *
 * @param {Object} agent - The stored agent.
 * @param {Object} [platform]
 * @returns {{day: number, week: number, month: number}}
 */
export function identityUsageLimits(agent, platform) {
  const base = defaultIdentityUsageLimits(platform);
  const own = agent?.identity?.usageLimits || {};
  const out = {};
  for (const window of IDENTITY_LIMIT_WINDOWS) out[window] = limitOf(own[window]) ?? base[window];
  return out;
}

/** The resolved group configuration, or an empty one. */
function groupsConfig() {
  try {
    return loadGroupsConfiguration()?.groups || {};
  } catch {
    return {};
  }
}

/**
 * Why a group cannot be given to an identity, or null when it can: it does
 * not exist, it is `anonymous`, or it grants admin rights (`adminAccess` or
 * `contentAdmin`, its own or inherited: the configuration is resolved).
 *
 * @param {string} groupId
 * @param {Object} [groups] - The resolved group configuration.
 * @returns {'unknown'|'admin'|null}
 */
export function identityGroupProblem(groupId, groups = groupsConfig()) {
  if (!Object.hasOwn(groups, groupId) || UNASSIGNABLE_GROUPS.includes(groupId)) return 'unknown';
  const permissions = groups[groupId]?.permissions || {};
  if (permissions.adminAccess === true || permissions.contentAdmin === true) return 'admin';
  return null;
}

/**
 * The groups an identity may be given, sorted by name.
 *
 * @returns {Array<{id: string, name: string}>}
 */
export function assignableIdentityGroups() {
  const groups = groupsConfig();
  return Object.entries(groups)
    .filter(([id]) => identityGroupProblem(id, groups) === null)
    .map(([id, group]) => ({ id, name: String(group?.name || id) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Resolve the principal of an agent's identity, against today's groups.
 * Groups that grant admin rights are dropped here too, so a hand-edited file
 * gives the identity no admin right; the resolver also takes admin rights
 * from every service principal.
 *
 * @param {Object} agent - The stored agent, with its own identity.
 * @param {Object} [options]
 * @param {'person'|'schedule'} [options.origin='schedule']
 * @param {Object} [options.platform]
 * @returns {Promise<{ok: true, principal: Object, principalType: string} |
 *   {ok: false, code: string, message: string}>}
 */
export async function resolveAgentIdentity(agent, { origin = 'schedule', platform } = {}) {
  if (!hasOwnIdentity(agent)) {
    return {
      ok: false,
      code: 'AGENT_IDENTITY_MISSING',
      message: 'The agent has no identity of its own'
    };
  }
  const config = groupsConfig();
  const groups = (agent.identity.groups || []).filter(
    id => identityGroupProblem(id, config) === null
  );
  const resolved = await resolvePrincipal(
    {
      kind: 'service',
      account: {
        id: identityIdOf(agent.id),
        name: agent.content?.name || agent.id,
        groups,
        usageLimits: { allModels: identityUsageLimits(agent, platform) }
      }
    },
    { origin, ...(platform ? { platform } : {}) }
  );
  if (!resolved.ok) return resolved;
  const principal = {
    ...resolved.principal,
    permissions: { ...resolved.principal.permissions, publishAgents: false },
    agentIdentity: { agentId: agent.id }
  };
  return { ok: true, principal, principalType: resolved.principalType };
}

/**
 * Whether `user` is named in the agent's chat access, directly or through a
 * group, as it reads now. Only an agent with its own identity has one.
 *
 * @param {Object|null} agent - The stored agent.
 * @param {Object|null|undefined} user - `req.user` with resolved groups.
 * @returns {boolean}
 */
export function isGrantedChatAccess(agent, user) {
  if (!hasOwnIdentity(agent) || !user?.id) return false;
  const access = agent.chatAccess || {};
  if ((access.users || []).some(id => String(id) === String(user.id))) return true;
  const named = new Set((access.groups || []).map(String));
  if (named.size === 0) return false;
  return effectiveGroups(user).some(group => named.has(String(group)));
}
