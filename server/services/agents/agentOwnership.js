// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What becomes of an agent whose owner leaves, and how it gets a new one.
 *
 * - **The owner's account is deleted.** An agent nobody else can use goes with
 *   its owner. An agent shared with others stays, without anything personal of
 *   the owner ({@link leaveWithoutOwner}): paused, for {@link OWNERLESS_DAYS} days.
 * - **An administrator gives it to a new owner** ({@link giveToNewOwner}) or
 *   **makes it a provided agent** ({@link makeProvided}). The owner of an agent
 *   can also hand it over themselves.
 * - **Nobody takes it:** a daily job deletes it ({@link sweepOwnerlessAgents}).
 *
 * Nobody inherits rights. The new owner's agent runs with the new owner's
 * rights and connections; the consent to act without asking, the projects and
 * the personal skills of the old owner are gone until the new owner sets them.
 *
 * @module services/agents/agentOwnership
 */
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { localUsersFile } from '../../utils/contentsPath.js';
import { findUserByIdentifier, isUserActive, loadUsers } from '../../utils/userManager.js';
import { isStorageReady } from '../../storage/bootstrap.js';
import { recordAgentOwnerChange, recordRetentionDeleted } from '../../telemetry/metrics.js';
import { withSpan } from '../../telemetry/spans.js';
import { logAudit } from '../AuditLogService.js';
import { resolveChatOwner } from '../chat/chatOwner.js';
import runLog from '../loop/RunLog.js';
import { notifyAgentHandedOver, notifyAgentWithoutOwner } from '../notifications/producers.js';
import { knownGroupsOf } from '../retention/retentionPolicy.js';
import { isUserSkillId } from '../skills/UserSkillRepository.js';
import { userAppOwnerSnapshot } from '../userApps/userAppAccess.js';
import { NO_OWNER_ID, getAgentRepository, isProvidedAgent } from './AgentRepository.js';
import { deleteAgentWithData, removePersonFromAgent } from './agentDeletion.js';
import { administrators, getAgentHealth } from './agentHealth.js';
import { getAgentLessonStore } from './agentLessons.js';
import { getAgentMemoryStore, isMemoryShared } from './agentMemory.js';
import { directoryEntry } from './agentDirectory.js';
import { isAgentsEnabled } from './agentAccess.js';
import { deletionTimeOf } from './agentPause.js';
import { currentAgentSettings } from './agentSettings.js';
import { lookupAgentOwner } from './agentSharing.js';
import { ownerStateOf, userLookup } from './ownerState.js';

const COMPONENT = 'AgentOwnership';
const DAY_MS = 24 * 60 * 60 * 1000;
const SYSTEM = Object.freeze({
  id: 'system',
  username: 'system',
  groups: [],
  authenticated: false
});

/**
 * The content of an agent without what only its old owner could reach: their
 * projects, their personal skills and their personal workflow. It learns from
 * nobody's runs until its owner turns that on. Name, goal and instructions stay.
 *
 * @param {Object} content
 * @returns {Object}
 */
export function contentWithoutOwner(content) {
  const next = structuredClone(content || {});
  if (next.tools) {
    delete next.tools.projects;
    if (Array.isArray(next.tools.skills)) {
      next.tools.skills = next.tools.skills.filter(skill => !isUserSkillId(skill?.id));
      if (next.tools.skills.length === 0) delete next.tools.skills;
    }
  }
  if (next.mode === 'fixed') next.mode = 'free';
  delete next.procedure;
  delete next.learning;
  return next;
}

/** What the runs of the old owner taught it, and what went wrong in them. */
async function forgetRunsOfOwner(agentId) {
  await getAgentLessonStore().removeAgent(agentId);
  await getAgentHealth().forget(agentId);
}

/**
 * The account of the owner is deleted: the agent stays for the people it is
 * shared with, paused, and keeps nothing of the owner but its name, goal and
 * instructions. The record is written last, so a run that failed is repeated.
 *
 * @param {Object} agent - The stored agent.
 * @param {Object} options
 * @param {string[]} options.ownerIds - The owner's chat owner ids, in every identity mode.
 * @returns {Promise<Object|null>} The agent as it stays.
 */
export async function leaveWithoutOwner(agent, { ownerIds, repository = getAgentRepository() }) {
  await removePersonFromAgent(agent.id, ownerIds);
  await getAgentMemoryStore().removeOfOwner(agent.id);
  await forgetRunsOfOwner(agent.id);
  const stored = await repository.leaveOwnerless(agent.id, { content: contentWithoutOwner });
  if (!stored) return null;
  // A pass of the learning job that was under way may have written once more.
  await forgetRunsOfOwner(agent.id);
  recordAgentOwnerChange('left');
  logAudit({
    action: 'update',
    resource: 'agent',
    resourceId: agent.id,
    actor: SYSTEM,
    source: 'admin',
    summary: `Agent ${agent.id} has no owner any more: its owner's account was deleted. It is paused`,
    details: { deletesAt: deletionTimeOf(stored) }
  });
  await notifyAgentWithoutOwner({
    agent: { id: stored.id, name: stored.content?.name },
    at: stored.ownerLeft.at,
    recipients: administrators()
  }).catch(error => warn('The administrators were not told of an agent without an owner', error));
  return stored;
}

const warn = (message, error) =>
  logger.warn(message, { component: COMPONENT, error: error?.code || error?.message });

const mayNotOwn = message => new ServiceError('AGENT_OWNER_NOT_ALLOWED', message);

/**
 * The person an agent is given to, by user id, user name or email, with the
 * snapshot of their account an agent keeps of its owner.
 *
 * @param {string} identifier
 * @param {Object} options
 * @param {boolean} options.shared - The agent is shared, so its owner has to be allowed to share.
 * @returns {{id: string, name: string, principal: Object, mayShare: boolean}}
 * @throws {ServiceError} `VALIDATION_FAILED` (unknown), `AGENT_OWNER_NOT_ALLOWED`
 */
export function newOwnerOf(identifier, { shared }) {
  const platform = configCache.getPlatform?.() || {};
  const config = loadUsers(localUsersFile(platform.localAuth)) || {};
  const users = config.users || {};
  const id = Object.hasOwn(users, identifier)
    ? identifier
    : findUserByIdentifier(config, identifier)?.id;
  const record = id && Object.hasOwn(users, id) ? users[id] : null;
  if (!record) {
    throw new ServiceError('VALIDATION_FAILED', 'No user with this id, user name or email', {
      details: [{ path: 'ownerId', code: 'NOT_FOUND', message: 'Unknown user' }]
    });
  }
  if (!isUserActive(record)) throw mayNotOwn('The account of this person is deactivated');
  const name = String(record.name || record.displayName || record.username || id);
  const local = record.passwordHash || (record.authMethods || []).includes('local');
  const principal = userAppOwnerSnapshot({
    id,
    name,
    username: record.username || id,
    email: record.email || null,
    groups: knownGroupsOf(record, platform),
    authMode: local ? 'local' : record.authMethods?.[0] || null
  });
  const access = lookupAgentOwner({
    ownerPrincipal: principal,
    ownerPrincipalAt: new Date().toISOString()
  });
  if (!access.mayUse) throw mayNotOwn('This person may not use agents');
  if (shared && !access.mayShare) {
    throw mayNotOwn('The agent is shared, and this person may not share agents');
  }
  return { id: String(id), name, principal, mayShare: access.mayShare };
}

const stateOfOwner = agent =>
  ownerStateOf(directoryEntry(agent, { provided: false }), userLookup());

/**
 * Whether an administrator may give the agent to somebody else: nobody is
 * responsible for it any more, and it is not private. A private agent of a
 * deactivated account holds what one person wrote for themselves.
 *
 * @param {Object} agent - The stored agent.
 * @param {string|null} [ownerState] - From `ownerStateOf`, where the caller knows it already.
 * @returns {boolean}
 */
export function canGetNewOwner(agent, ownerState) {
  if (!agent || isProvidedAgent(agent)) return false;
  if (agent.ownerLeft) return true;
  if ((agent.shares || []).length === 0) return false;
  return (ownerState ?? stateOfOwner(agent)) !== 'active';
}

/** Checked before anything changes, and again on the stored agent under its lock. */
export function assertCanGetNewOwner(agent) {
  if (canGetNewOwner(agent)) return true;
  throw new ServiceError(
    'AGENT_HAS_OWNER',
    'Only a shared agent whose owner is gone or deactivated can be given to somebody else'
  );
}

/** The old owner while they have an account: they keep their chats and their memory of the agent. */
const staysAsMember = agent => !agent.ownerLeft && stateOfOwner(agent) !== 'gone';

/** A given agent counts like one the person made: `platform.agents.maxAgentsPerUser`. */
async function assertRoomFor(owner, repository) {
  const limit = currentAgentSettings().maxAgentsPerUser;
  if (!(limit > 0) || (await repository.countOwned(owner.id)) < limit) return;
  throw new ServiceError(
    'AGENT_OWNER_AT_LIMIT',
    'This person has as many agents as they may have',
    { details: { limit } }
  );
}

/**
 * What the old owner leaves behind goes before the agent is somebody else's:
 * a change that fails half-way never shows the new owner what is not theirs. A
 * memory everyone shares belongs to the agent and stays; a personal one goes to
 * the place of the person it is of.
 */
async function takeOutOldOwner(agent, oldOwnerId, repository) {
  if (!isMemoryShared(agent)) {
    const memories = getAgentMemoryStore();
    if (oldOwnerId) await memories.move(agent.id, { to: oldOwnerId });
    else await memories.removeOfOwner(agent.id);
  }
  if (oldOwnerId) {
    // Their chats are found under this mark once the agent is not theirs any more.
    const chatOwner = await resolveChatOwner({ id: oldOwnerId }, { mode: runLog.identityMode() });
    await repository.markParticipant(agent.id, oldOwnerId, chatOwner?.id || oldOwnerId);
  }
  await forgetRunsOfOwner(agent.id);
}

/**
 * Give an agent to a new owner. It runs again at once, as the new owner, and
 * asks before it changes something until the new owner lets it act without asking.
 *
 * @param {Object} agent - The stored agent.
 * @param {ReturnType<typeof newOwnerOf>} owner
 * @param {Object} options
 * @param {(stored: Object) => boolean} options.authorize - Checked under the lock; throws to refuse.
 * @param {'admin'|'owner'} options.by
 * @returns {Promise<Object>} The agent
 */
export async function giveToNewOwner(
  agent,
  owner,
  { authorize, by, repository = getAgentRepository() }
) {
  const oldOwnerId = staysAsMember(agent) ? String(agent.ownerId) : null;
  if (oldOwnerId === owner.id) {
    throw new ServiceError('VALIDATION_FAILED', 'The agent belongs to this person already');
  }
  const stored = await repository.transfer(agent.id, {
    owner,
    ownerPrincipal: owner.principal,
    // Only an owner who may share gives anybody access.
    keep:
      oldOwnerId && owner.mayShare ? { id: oldOwnerId, name: agent.ownerName || oldOwnerId } : null,
    content: contentWithoutOwner,
    authorize,
    before: async current => {
      await assertRoomFor(owner, repository);
      await takeOutOldOwner(current, oldOwnerId, repository);
    }
  });
  if (!stored) throw new ServiceError('AGENT_NOT_FOUND', 'Agent not found');
  // What the new owner told it while it was shared with them is the owner's memory now.
  if (!isMemoryShared(stored)) await getAgentMemoryStore().move(agent.id, { from: owner.id });
  recordAgentOwnerChange(by === 'admin' ? 'transferred' : 'handed_over');
  await notifyAgentHandedOver({
    agent: { id: stored.id, name: stored.content?.name },
    ownerId: owner.id,
    version: stored.version
  }).catch(error => warn('The new owner of an agent was not told', error));
  return stored;
}

/**
 * Make an agent without an owner a provided agent. It reaches the groups it was
 * shared with; the people it was shared with by name are not kept.
 *
 * @param {Object} agent - The stored agent.
 * @param {Object} options
 * @param {{id: string, name?: string}} options.actor - The publisher.
 * @param {(stored: Object) => boolean} options.authorize
 * @returns {Promise<Object>} The agent
 */
export async function makeProvided(agent, { actor, authorize, repository = getAgentRepository() }) {
  const oldOwnerId = staysAsMember(agent) ? String(agent.ownerId) : null;
  const stored = await repository.provide(agent.id, {
    actor,
    content: contentWithoutOwner,
    authorize,
    before: current => takeOutOldOwner(current, oldOwnerId, repository)
  });
  if (!stored) throw new ServiceError('AGENT_NOT_FOUND', 'Agent not found');
  recordAgentOwnerChange('provided');
  return stored;
}

/**
 * Delete the agents that found no new owner in time. The chats of the people
 * who used them stay in their history.
 *
 * @param {Object} [options]
 * @param {number} [options.now]
 * @returns {Promise<{ownerless: number, deleted: number, failed: number}>}
 */
export async function sweepOwnerlessAgents({
  now = Date.now(),
  repository = getAgentRepository()
} = {}) {
  const result = { ownerless: 0, deleted: 0, failed: 0 };
  for (const agent of await repository.listOwned(NO_OWNER_ID)) {
    result.ownerless += 1;
    if (!(Date.parse(deletionTimeOf(agent)) <= now)) continue;
    try {
      // Given to somebody since the list was read: it stays.
      const current = await repository.get(agent.id);
      if (!current?.ownerLeft) continue;
      await deleteAgentWithData(current, { repository });
      result.deleted += 1;
      logAudit({
        action: 'delete',
        resource: 'agent',
        resourceId: agent.id,
        actor: SYSTEM,
        source: 'admin',
        summary: `Deleted agent ${agent.id}: it had no owner since ${agent.ownerLeft.at}`
      });
    } catch (error) {
      result.failed += 1;
      warn('An agent without an owner was not deleted', error);
    }
  }
  recordRetentionDeleted('agent', 'age', result.deleted);
  return result;
}

let sweepTimer = null;
let startupTimer = null;
let sweeping = false;

/**
 * Start the daily job, with a first run shortly after startup. Only the worker
 * that owns the singletons of the installation runs it.
 *
 * @param {Object} [options]
 * @param {number} [options.intervalMs]
 */
export function startOwnerlessAgentSweep({ intervalMs = DAY_MS } = {}) {
  if (sweepTimer) return;
  const tick = async () => {
    if (sweeping || !isStorageReady() || !isAgentsEnabled()) return;
    sweeping = true;
    try {
      await withSpan('agent_ownerless.sweep', { root: true }, async span => {
        const { ownerless, deleted, failed } = await sweepOwnerlessAgents();
        span?.setAttribute?.('ihub.agent_ownerless.count', ownerless);
        span?.setAttribute?.('ihub.agent_ownerless.deleted', deleted);
        span?.setAttribute?.('ihub.agent_ownerless.failed', failed);
      });
    } catch (error) {
      logger.error('The agents without an owner could not be looked at', {
        component: COMPONENT,
        error: error?.code || error?.message
      });
    } finally {
      sweeping = false;
    }
  };
  sweepTimer = setInterval(tick, intervalMs);
  sweepTimer.unref?.();
  startupTimer = setTimeout(tick, 5000);
  startupTimer.unref?.();
}

/** Stop the daily job (shutdown and tests). */
export function stopOwnerlessAgentSweep() {
  if (sweepTimer) clearInterval(sweepTimer);
  if (startupTimer) clearTimeout(startupTimer);
  sweepTimer = null;
  startupTimer = null;
}
