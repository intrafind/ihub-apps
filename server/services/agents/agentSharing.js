// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Who may use an agent someone shared with them, and what the owner may do.
 *
 * - The **owner** changes, shares and deletes the agent, as long as they may
 *   use agents; sharing also needs the group permission `agentSharing`
 *   ("Share agents").
 * - A share reaches a **user** or a **group** (inheritance resolved). It only
 *   lets the person use the agent: chat with it as themselves, with their own
 *   rights, connections, chats and memory. Nobody but the owner changes it.
 *   Sharing with everyone is not offered: an agent for all users is a
 *   provided agent, which an admin publishes.
 * - **A share counts only while the owner may still use and share agents**
 *   and the account is active. Otherwise the member still sees the agent and
 *   cannot chat with it (`suspended`).
 * - A member must also be allowed to use agents at all.
 * - Anonymous callers, OAuth clients, agents and third-party apps never hold
 *   or reach an agent; a personal API key reaches only its user's own agents.
 * - A **provided agent** (published under Admin → Agents) reaches the people
 *   in its access groups, stored as group shares. It belongs to nobody, so no
 *   owner lookup suspends it: each person runs it as themselves. Nobody
 *   changes it here; the admin routes do (`routes/admin/agentDefinitions.js`).
 *
 * Pure, except {@link lookupAgentOwner}, which reads `users.json` and the
 * group configuration through `resolveOwnerPrincipal`.
 *
 * @module services/agents/agentSharing
 */
import { canHoldAgents, isAgentsEnabled } from './agentAccess.js';
import { sharePermissionFor } from '../prompts/userPromptAccess.js';
import { resolveOwnerPrincipal } from '../scheduler/tasks/ownerPrincipal.js';
import { isProvidedAgent } from './AgentRepository.js';
import { isOwnerSnapshotStale } from '../userApps/userAppAccess.js';
import { userAppSettings } from '../userApps/userAppSettings.js';
import configCache from '../../configCache.js';

/** The audiences a share may reach. */
export const AGENT_SHARE_TARGETS = Object.freeze({ user: true, group: true, everyone: false });

/** The most share targets on one agent. */
export const MAX_AGENT_SHARES = 100;

/** What a caller without access gets. */
export const NO_AGENT_ACCESS = Object.freeze({
  canView: false,
  canUse: false,
  canEdit: false,
  canShare: false,
  canDelete: false,
  isOwner: false,
  access: null,
  suspended: null
});

/** The owner lookup when nothing is known: no share grants anything. */
export const UNKNOWN_AGENT_OWNER = Object.freeze({
  active: false,
  mayUse: false,
  mayShare: false,
  principal: null,
  reason: 'OWNER_UNKNOWN'
});

const holdsAgents = user => canHoldAgents(user) && user.permissions?.agents === true;

/**
 * Whether a principal may share the agents they own: they may use agents and
 * hold `agentSharing`. A personal API key may not share.
 *
 * @param {Object|undefined} user - `req.user` with resolved permissions.
 * @param {Object} [featureConfig] - Saved feature flags, for tests.
 * @returns {boolean}
 */
export function mayShareAgents(user, featureConfig) {
  return (
    isAgentsEnabled(featureConfig) &&
    holdsAgents(user) &&
    user.permissions?.agentSharing === true &&
    user.authMode !== 'oauth_personal_key'
  );
}

/**
 * What iHub knows about the owner of an agent now: the principal rebuilt
 * from the snapshot stored when the owner last shared or opened it, and
 * resolved against the current group configuration. Any failure reads as
 * inactive.
 *
 * @param {Object} agent - The stored agent.
 * @param {Object} [options]
 * @param {Function} [options.resolve] - `resolveOwnerPrincipal`, for tests.
 * @param {Object} [options.settings] - `userAppSettings`, for tests.
 * @param {number} [options.now] - Clock in milliseconds, for tests.
 * @returns {{active: boolean, mayUse: boolean, mayShare: boolean, principal: Object|null,
 *   reason: string|null}}
 */
export function lookupAgentOwner(
  agent,
  { resolve = resolveOwnerPrincipal, settings, now = Date.now() } = {}
) {
  if (!agent?.ownerPrincipal) return { ...UNKNOWN_AGENT_OWNER };
  // An owner who signs in through an identity provider is known only from the
  // snapshot; past the age personal apps allow (`limits.ownerSnapshotMaxAgeDays`)
  // it can no longer be trusted, and the shares pause until the owner opens
  // the agent again.
  const limits = settings || userAppSettings(configCache.getPlatform?.() || {});
  if (isOwnerSnapshotStale(agent, limits, now)) {
    return {
      active: false,
      mayUse: false,
      mayShare: false,
      principal: null,
      reason: 'OWNER_SNAPSHOT_STALE'
    };
  }
  let resolved;
  try {
    resolved = resolve({ owner: agent.ownerPrincipal });
  } catch {
    resolved = { ok: false, code: 'OWNER_LOOKUP_FAILED' };
  }
  if (!resolved?.ok || !resolved.user) {
    return {
      active: false,
      mayUse: false,
      mayShare: false,
      principal: null,
      reason: resolved?.code || 'OWNER_LOOKUP_FAILED'
    };
  }
  const principal = resolved.user;
  return {
    active: true,
    mayUse: holdsAgents(principal),
    mayShare: principal.permissions?.agentSharing === true,
    principal,
    reason: null
  };
}

/**
 * What the caller may do with one agent.
 *
 * @param {Object|null} agent - The stored agent.
 * @param {Object|undefined} user - `req.user` with resolved permissions.
 * @param {Object} [context]
 * @param {string[]} [context.groups] - The caller's effective groups.
 * @param {ReturnType<typeof lookupAgentOwner>} [context.owner] - The owner lookup; without it
 *   no share grants anything.
 * @returns {{canView: boolean, canUse: boolean, canEdit: boolean, canShare: boolean,
 *   canDelete: boolean, isOwner: boolean, access: 'owner'|'use'|'provided'|null,
 *   suspended: null|'ownerInactive'|'ownerMayNotShare'}}
 *
 * @example
 * const permissions = agentPermissions(agent, req.user, { groups, owner: lookupAgentOwner(agent) });
 * if (!permissions.canView) throw new ServiceError('AGENT_NOT_FOUND', 'Agent not found');
 */
export function agentPermissions(agent, user, { groups = [], owner = UNKNOWN_AGENT_OWNER } = {}) {
  if (!agent || !holdsAgents(user)) return NO_AGENT_ACCESS;
  if (isProvidedAgent(agent)) return providedPermissions(agent, user, groups);
  const isOwner = String(agent.ownerId ?? '') === String(user.id);
  if (isOwner) {
    return {
      canView: true,
      canUse: true,
      canEdit: true,
      canShare: mayShareAgents(user),
      canDelete: true,
      isOwner: true,
      access: 'owner',
      suspended: null
    };
  }
  if (user.authMode === 'oauth_personal_key') return NO_AGENT_ACCESS;
  // Only user and group shares are ever stored; anything else reaches nobody.
  const shares = (agent.shares || []).filter(share => AGENT_SHARE_TARGETS[share?.type] === true);
  if (!sharePermissionFor({ shares }, user, groups)) return NO_AGENT_ACCESS;
  const info = owner || UNKNOWN_AGENT_OWNER;
  let suspended = null;
  if (info.active !== true) suspended = 'ownerInactive';
  else if (info.mayUse !== true || info.mayShare !== true) suspended = 'ownerMayNotShare';
  return {
    canView: true,
    canUse: suspended === null,
    canEdit: false,
    canShare: false,
    canDelete: false,
    isOwner: false,
    access: 'use',
    suspended
  };
}

/** What the caller may do with a provided agent: use it while one of its access groups is theirs. */
function providedPermissions(agent, user, groups) {
  const shares = (agent.shares || []).filter(share => share?.type === 'group');
  if (!sharePermissionFor({ shares }, user, groups)) return NO_AGENT_ACCESS;
  return {
    canView: true,
    canUse: true,
    canEdit: false,
    canShare: false,
    canDelete: false,
    isOwner: false,
    access: 'provided',
    suspended: null
  };
}
