// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Agents — `/api/admin/agents`: provided agents, which a publisher
 * makes for the people in chosen groups (feature `agents`, group permission
 * `publishAgents`; `adminAccess` implies it).
 *
 * A provided agent belongs to the installation, not to its publisher
 * (`AgentRepository.PROVIDED_OWNER_ID`). Each person in its access groups
 * finds it on `/agents` and runs it as themselves: with their own rights,
 * connections, chats, memory and usage. The publisher may leave the model
 * and the skills switch open to them (`userSettableFields`).
 *
 * | Route | Answers |
 * | --- | --- |
 * | `GET /api/admin/agents` | `{ items, nextCursor }`, newest change first; with `scope` or `view=overview` every agent, see `routes/admin/agentOverview.js` |
 * | `POST /api/admin/agents` | 201 with the agent and its `Location` |
 * | `GET /api/admin/agents/access-groups` | `{ items, nextCursor }`: the groups an agent can be given to |
 * | `GET /api/admin/agents/{agentId}` | the agent, with what goes when it is deleted (`counts`) |
 * | `PATCH /api/admin/agents/{agentId}` | the agent after the change |
 * | `DELETE /api/admin/agents/{agentId}` | 204 |
 * | `POST /api/admin/agents/{agentId}/_pause` | 204; `{ reason, stopRunningRuns }`: the agent starts nothing |
 * | `POST /api/admin/agents/{agentId}/_resume` | 204 |
 * | `POST /api/admin/agents/{agentId}/_provide` | 204: an agent without an owner becomes a provided one |
 * | `GET /api/admin/agents/{agentId}/versions` | `{ items, nextCursor }`, newest first |
 *
 * Only an admin (`adminAccess`) sets `identity` (the agent's scheduled runs
 * act as the agent itself, `agents/agentIdentity.js`) and `chatAccess` (who
 * reads the chats of that identity and answers its questions); a publisher
 * without admin access gets `AGENT_IDENTITY_ADMIN_ONLY`. Refused for everyone:
 * `triggers` (not built yet) and the mode `fixed` (it follows a personal
 * workflow, which the people who use the agent cannot run).
 *
 * | `GET /api/admin/agents/identity-groups` | `{ items, nextCursor }`: the groups an identity can act with (admin only) |
 *
 * With the feature `agentLearning`, a provided agent learns from its runs as a
 * personal agent does (`agents/learningJob.js`), and its publishers decide the
 * lessons: `GET …/{agentId}/lessons`, `POST …/lessons/_collect`, `POST
 * …/lessons/{lessonId}/_approve` and `_reject`. A save with learning on keeps
 * a snapshot of the publisher, whom the nightly pass runs as when the agent has
 * no identity of its own.
 *
 * What an agent changed (`…/{agentId}/changes`) is in `routes/admin/agentChanges.js`.
 *
 * @module routes/admin/agentDefinitions
 */
import { z } from 'zod';
import configCache from '../../configCache.js';
import { lessonCheckLimiter } from '../../middleware/rateLimiting.js';
import { requireFeature } from '../../featureRegistry.js';
import { publishAgentsAuth } from '../../middleware/publishAgentsAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { sendCreated, segment } from '../../utils/created.js';
import { logAudit } from '../../services/AuditLogService.js';
import {
  enhanceUserWithPermissions,
  isAdmin,
  loadGroupsConfiguration
} from '../../utils/authorization.js';
import { AGENTS_FEATURE, mayPublishAgents } from '../../services/agents/agentAccess.js';
import {
  PROVIDED_OWNER,
  PROVIDED_OWNER_ID,
  getAgentRepository,
  isProvidedAgent
} from '../../services/agents/AgentRepository.js';
import { currentAgentSettings } from '../../services/agents/agentSettings.js';
import { agentView } from '../../services/agents/agentView.js';
import {
  MAX_PAUSE_REASON_CHARS,
  adminPauseView,
  hasNoOwner
} from '../../services/agents/agentPause.js';
import { assertCanGetNewOwner, makeProvided } from '../../services/agents/agentOwnership.js';
import { agentKindOf } from '../../services/agents/runAgent.js';
import { stopRunsOfAgent } from './runs.js';
import { sendAgentOverview, wantsOverview } from './agentOverview.js';
import { getAgentChatIndex } from '../../services/agents/agentChats.js';
import { deleteAgentChat, deleteAgentWithData } from '../../services/agents/agentDeletion.js';
import { USER_SETTABLE_FIELDS } from '../../services/agents/agentUserSettings.js';
import {
  IDENTITY_LIMIT_WINDOWS,
  assignableIdentityGroups,
  defaultIdentityUsageLimits,
  hasOwnIdentity,
  identityGroupProblem,
  identityIdOf,
  identityUsageLimits
} from '../../services/agents/agentIdentity.js';
import { consentView } from '../../services/agents/consent.js';
import {
  getAgentMemoryStore,
  MAX_NOTES_CHARS,
  isMemoryShared,
  MAX_MEMORY_CHARS
} from '../../services/agents/agentMemory.js';
import {
  agentPartView,
  decideNotesProposal,
  replaceAgentNotes
} from '../../services/agents/agentNotes.js';
import { getChatRepository } from '../../services/chat/ChatRepository.js';
import { resolveChatOwner } from '../../services/chat/chatOwner.js';
import runLog from '../../services/loop/RunLog.js';
import { AGENT_CONTENT_KEYS, agentContentSchema } from '../../validators/agentDefinitionSchema.js';
import { stripHiddenCharacters } from '../../validators/userAppSchema.js';
import { isAgentId } from '../../../shared/agentDefinition.js';
import { findUserByIdentifier, loadUsers } from '../../utils/userManager.js';
import { AGENT_LEARNING_FEATURE, learningOf } from '../../../shared/agentLearning.js';
import { getAgentLessonStore, isLessonId } from '../../services/agents/agentLessons.js';
import { decideLesson, runLearningPass } from '../../services/agents/learningJob.js';
import { checkLesson } from '../../services/agents/lessonCheck.js';
import { governanceReasons } from '../../services/agents/lessonGovernance.js';
import {
  LESSON_ORDER,
  lessonApprovalSchema,
  lessonView
} from '../../services/agents/lessonView.js';
import { userAppOwnerSnapshot } from '../../services/userApps/userAppAccess.js';
import { localUsersFile } from '../../utils/contentsPath.js';

const NOT_FOUND = 'Agent not found';

/** Fields no provided agent can have yet. */
export const FIELDS_NOT_YET_ALLOWED = Object.freeze(['triggers']);

/** Fields only an admin sets. */
export const ADMIN_ONLY_FIELDS = Object.freeze(['identity', 'chatAccess']);

/** The most groups an identity acts with, and the most users and groups with chat access. */
const MAX_IDENTITY_GROUPS = 50;
const MAX_CHAT_ACCESS = 200;

/** Groups a provided agent can never reach. */
const UNREACHABLE_GROUPS = Object.freeze(['anonymous']);

/** The most access groups on one provided agent. */
const MAX_ACCESS_GROUPS = 100;

/** The publishing settings a body may carry beside the content. */
const publishingShape = {
  access: z
    .object({
      groups: z.array(z.string().trim().min(1).max(200)).max(MAX_ACCESS_GROUPS)
    })
    .strict()
    .optional(),
  userSettableFields: z
    .array(z.enum(USER_SETTABLE_FIELDS))
    .max(USER_SETTABLE_FIELDS.length)
    .optional(),
  // `null` takes the own identity away (and the chat access with it).
  identity: z
    .object({
      mode: z.literal('own'),
      groups: z.array(z.string().trim().min(1).max(200)).min(1).max(MAX_IDENTITY_GROUPS),
      usageLimits: z
        .object(
          Object.fromEntries(
            IDENTITY_LIMIT_WINDOWS.map(window => [window, z.number().int().min(-1).optional()])
          )
        )
        .strict()
        .optional()
    })
    .strict()
    .nullable()
    .optional(),
  chatAccess: z
    .object({
      users: z.array(z.string().trim().min(1).max(200)).max(MAX_CHAT_ACCESS).default([]),
      groups: z.array(z.string().trim().min(1).max(200)).max(MAX_CHAT_ACCESS).default([])
    })
    .strict()
    .optional()
};

/** The caller's rights and the repository; refuses who may not publish agents. */
function requirePublisher(req) {
  const platform = configCache.getPlatform?.() || {};
  if (req.user && !req.user.permissions) {
    req.user = enhanceUserWithPermissions(req.user, platform.auth || {}, platform);
  }
  if (!mayPublishAgents(req.user)) {
    throw new ServiceError('AGENTS_NOT_ALLOWED', 'You may not publish agents');
  }
  const repo = getAgentRepository();
  if (!repo.isAvailable()) throw new ServiceError('AGENTS_UNAVAILABLE', 'Agents are unavailable');
  return { repo, settings: currentAgentSettings() };
}

/** The provided agent under `req.params.agentId`; a 404 for anything else. */
async function loadProvided(req, repo) {
  const { agentId } = req.params;
  if (!isAgentId(agentId)) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
  const agent = await repo.get(agentId);
  if (!isProvidedAgent(agent)) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
  return agent;
}

/** The agent a caller may pause: any agent for an admin, a provided one for a publisher. */
async function loadPausable(req, repo) {
  if (!isAdmin(req.user)) return loadProvided(req, repo);
  const { agentId } = req.params;
  const agent = isAgentId(agentId) ? await repo.get(agentId) : null;
  if (!agent) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
  return agent;
}

/** The body of a pause. */
const pauseSchema = z
  .object({
    reason: z.string().trim().min(1).max(MAX_PAUSE_REASON_CHARS),
    stopRunningRuns: z.boolean().default(false)
  })
  .strict();

/** A pause or its end in the audit log, for an agent of any kind; no name, as it may be private. */
function auditPauseChange(req, event, agent, details) {
  logAudit({
    req,
    action: 'update',
    resource: 'agent',
    resourceId: agent.id,
    summary: `${event} agent ${agent.id}`,
    details: { event, kind: agentKindOf(agent), ...details }
  });
}

function refuse(path, message) {
  throw new ServiceError('VALIDATION_FAILED', message, {
    details: [{ path, code: 'NOT_ALLOWED', message }]
  });
}

/** Every key a body may carry. */
const KNOWN_KEYS = new Set([
  ...AGENT_CONTENT_KEYS,
  ...Object.keys(publishingShape),
  'expectedVersion'
]);

/**
 * Refuse the fields no provided agent has yet, whoever asks, any key no
 * provided agent has, and the admin-only fields from a publisher who is no admin.
 */
function assertNoIdentityFields(body, user) {
  const named = FIELDS_NOT_YET_ALLOWED.filter(field => body?.[field] !== undefined);
  const unknown = Object.keys(body || {}).filter(
    key => !KNOWN_KEYS.has(key) && !FIELDS_NOT_YET_ALLOWED.includes(key)
  );
  if (unknown.length > 0) {
    throw new ServiceError('VALIDATION_FAILED', 'Unknown field', {
      details: unknown.map(path => ({ path, code: 'UNKNOWN_FIELD', message: 'Unknown field' }))
    });
  }
  const adminOnly = ADMIN_ONLY_FIELDS.filter(field => body?.[field] !== undefined);
  if (adminOnly.length > 0 && !isAdmin(user)) {
    throw new ServiceError(
      'AGENT_IDENTITY_ADMIN_ONLY',
      'Only an administrator gives an agent its own identity or names who reads its chats'
    );
  }
  if (named.length === 0) return;
  throw new ServiceError('VALIDATION_FAILED', 'This field cannot be set on a provided agent yet', {
    details: named.map(path => ({
      path,
      code: 'NOT_ALLOWED',
      message: 'This field cannot be set on a provided agent yet'
    }))
  });
}

/** Refuse what a provided agent cannot do: follow a personal workflow, name an unknown model. */
function assertProvidable(content) {
  if (content.mode === 'fixed') {
    refuse('mode', 'A provided agent cannot follow a personal workflow');
  }
  if (content.model) {
    const { data: models = [] } = configCache.getModels?.() || {};
    if (!models.some(model => model?.id === content.model && model.enabled !== false)) {
      refuse('model', 'No enabled model of this id');
    }
  }
}

/** The access groups as shares, each checked against the group configuration. */
function accessShares(groups) {
  let config;
  try {
    config = loadGroupsConfiguration()?.groups || {};
  } catch {
    config = {};
  }
  const shares = [];
  for (const id of [...new Set(groups)]) {
    if (!Object.hasOwn(config, id) || UNREACHABLE_GROUPS.includes(id)) {
      refuse('access.groups', `Unknown group: ${id}`);
    }
    shares.push({ type: 'group', id, name: config[id]?.name || id, permission: 'use' });
  }
  return shares;
}

/** The identity as stored: its groups checked, none twice. */
function identityOf(input) {
  const groups = loadGroups();
  const ids = [...new Set(input.groups)];
  for (const id of ids) {
    const problem = identityGroupProblem(id, groups);
    if (problem === 'admin') {
      refuse('identity.groups', `A group that grants admin rights cannot be given: ${id}`);
    }
    if (problem) refuse('identity.groups', `Unknown group: ${id}`);
  }
  return {
    mode: 'own',
    groups: ids,
    ...(input.usageLimits && Object.keys(input.usageLimits).length > 0
      ? { usageLimits: { ...input.usageLimits } }
      : {})
  };
}

/** Who reads the identity's chats, as stored: known groups and known users only, none twice. */
function chatAccessOf(input) {
  const groups = loadGroups();
  const groupIds = [...new Set(input.groups)];
  for (const id of groupIds) {
    if (!Object.hasOwn(groups, id) || UNREACHABLE_GROUPS.includes(id)) {
      refuse('chatAccess.groups', `Unknown group: ${id}`);
    }
  }
  const usersConfig = usersConfigOf();
  const unknown = [];
  const userIds = input.users.map((entry, index) => {
    const id = userIdOf(entry, usersConfig);
    if (!id) unknown.push({ entry, index });
    return id;
  });
  if (unknown.length > 0) {
    // A name that matches nobody would be stored as typed and never match a
    // person who signs in later (their id is not what was typed): refuse it.
    throw new ServiceError(
      'VALIDATION_FAILED',
      `Unknown users: ${unknown.map(({ entry }) => entry).join(', ')}`,
      {
        details: unknown.map(({ entry, index }) => ({
          path: `chatAccess.users.${index}`,
          code: 'NOT_FOUND',
          message: `No user with this id, user name or email has signed in yet: ${entry}`
        }))
      }
    );
  }
  return { users: [...new Set(userIds)], groups: groupIds };
}

/** The users file, as the user admin page reads it. */
function usersConfigOf() {
  const platform = configCache.getPlatform() || {};
  return loadUsers(localUsersFile(platform.localAuth)) || {};
}

/**
 * A person named in the chat access, as their user id: a known id stays, a
 * user name or email of a known user becomes its id. Null for anyone else.
 */
function userIdOf(entry, usersConfig = usersConfigOf()) {
  if (Object.hasOwn(usersConfig.users || {}, entry)) return entry;
  return findUserByIdentifier(usersConfig, entry)?.id || null;
}

/** The readers of the chat access as the form shows them: a user name or email, not an id. */
function readersOf(userIds) {
  const users = usersConfigOf().users || {};
  return userIds.map(id => {
    const user = Object.hasOwn(users, id) ? users[id] : null;
    return { id, label: user?.username || user?.email || id };
  });
}

function loadGroups() {
  try {
    return loadGroupsConfiguration()?.groups || {};
  } catch {
    return {};
  }
}

/** What an admin sets in `identity` and `chatAccess`, checked; undefined when the body sets neither. */
function identityChange(body, current) {
  if (body.identity === undefined && body.chatAccess === undefined) return undefined;
  if (body.identity === null) return { identity: null };
  const identity = body.identity ? identityOf(body.identity) : current?.identity;
  if (!identity) {
    refuse('chatAccess', 'Only an agent with its own identity has chat access');
  }
  return {
    identity,
    ...(body.chatAccess ? { chatAccess: chatAccessOf(body.chatAccess) } : {})
  };
}

/** The difference of a chat access change, for the audit log. */
function chatAccessDifference(before, after) {
  const diff = (a = [], b = []) => ({
    added: b.filter(id => !a.includes(id)),
    removed: a.filter(id => !b.includes(id))
  });
  return {
    users: diff(before?.users, after?.users),
    groups: diff(before?.groups, after?.groups)
  };
}

/** The chat owner id of an agent's identity, as its chats are stored under it. */
async function identityChatOwnerId(agentId) {
  const owner = await resolveChatOwner(
    { id: identityIdOf(agentId) },
    { mode: runLog.identityMode() }
  );
  return owner?.id || null;
}

/** The body of one provided agent for its publisher. */
function providedView(agent) {
  const own = hasOwnIdentity(agent);
  return {
    ...agentView(agent),
    provided: true,
    // Whether it learns from its runs (feature `agentLearning`); its publishers decide.
    learning: learningOf(agent.content),
    runsAs: own ? 'agent' : 'user',
    identity: own
      ? {
          mode: 'own',
          groups: [...(agent.identity.groups || [])],
          usageLimits: identityUsageLimits(agent),
          ownUsageLimits: { ...(agent.identity.usageLimits || {}) }
        }
      : null,
    chatAccess: own
      ? {
          users: [...(agent.chatAccess?.users || [])],
          readers: readersOf(agent.chatAccess?.users || []),
          groups: [...(agent.chatAccess?.groups || [])]
        }
      : null,
    access: {
      groups: (agent.shares || [])
        .filter(share => share.type === 'group')
        .map(share => ({ id: share.id, name: share.name || share.id }))
    },
    userSettableFields: [...(agent.userSettableFields || [])],
    unattendedConsent: consentView(agent),
    createdBy: agent.createdBy || null,
    paused: adminPauseView(agent)
  };
}

/** What goes, and what stays, when a provided agent is deleted. */
async function providedCounts(agent) {
  const entries = await getAgentChatIndex()
    .list(agent.id)
    .catch(() => []);
  const tasks = await import('../../services/scheduler/tasks/taskService.js')
    .then(service => service.countTasksOfAgent(agent.id))
    .catch(() => 0);
  return {
    // People who chatted with it: their chats stay theirs, their memory and settings go.
    people: new Set(entries.map(entry => String(entry.ownerId ?? ''))).size,
    chats: entries.length,
    tasks
  };
}

function audit(req, action, agent, details) {
  logAudit({
    req,
    action,
    resource: 'agent',
    resourceId: agent.id,
    summary: `${action} provided agent ${agent.id} (version ${agent.version})`,
    ...(details ? { details } : {})
  });
}

/** Store an identity change and audit what it changed, chat access with its difference. */
async function applyIdentityChange(req, repo, agent, change) {
  if (!change) return agent;
  const result = await repo.setIdentity(agent.id, change, { actor: req.user });
  if (!result) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
  const after = result.agent;
  const before = result.before;
  if (JSON.stringify(before.identity) !== JSON.stringify(after.identity || null)) {
    audit(req, 'identity', after, {
      before: before.identity ? { groups: before.identity.groups } : null,
      after: after.identity ? { groups: after.identity.groups } : null
    });
  }
  if (JSON.stringify(before.chatAccess) !== JSON.stringify(after.chatAccess || null)) {
    audit(req, 'chat-access', after, chatAccessDifference(before.chatAccess, after.chatAccess));
  }
  return after;
}

/** The content keys of a body, without anything else. */
function contentKeysOf(body) {
  return Object.fromEntries(
    AGENT_CONTENT_KEYS.filter(key => body[key] !== undefined).map(key => [key, body[key]])
  );
}

/** The body of `POST /api/admin/agents`: the content and the publishing settings. */
const createSchema = z.object({ ...publishingShape }).passthrough();

/** The body of `PATCH /api/admin/agents/{agentId}`. */
const patchSchema = z
  .object({ ...publishingShape, expectedVersion: z.number().int().min(1).optional() })
  .passthrough();

/**
 * With learning on, keep a snapshot of the publisher who saved it: the nightly
 * pass of an agent without an identity of its own runs as them.
 */
async function rememberLearner(req, repo, agent) {
  if (!agent?.content?.learning?.enabled) return agent;
  return (await repo.refreshOwnerSnapshot(agent.id, userAppOwnerSnapshot(req.user))) || agent;
}

/** A display name of the person deciding a lesson. */
function actorOf(user) {
  return { id: String(user.id), name: String(user.name || user.username || user.id) };
}

/**
 * @param {import('express').Express} app
 */
/** The body of `PUT /api/admin/agents/{agentId}/memory`. */
const providedMemorySchema = z
  .object({
    body: z
      .string()
      .transform(stripHiddenCharacters)
      .pipe(z.string().max(MAX_MEMORY_CHARS, `At most ${MAX_MEMORY_CHARS} characters`)),
    expectedVersion: z.number().int().min(0).optional()
  })
  .strict();

/** The shared memory of a provided agent, as its publishers see it. */
function sharedMemoryView(agent, memory) {
  return {
    body: memory?.body || '',
    version: memory?.version || 0,
    updatedAt: memory?.updatedAt ?? null,
    updatedBy: memory?.updatedBy ?? null,
    scope: isMemoryShared(agent) ? 'shared' : 'personal',
    editable: true,
    ...agentPartView(memory, true)
  };
}

/** The body of `PUT /api/admin/agents/{agentId}/memory/notes`. */
const providedNotesSchema = z
  .object({
    body: z
      .string()
      .transform(stripHiddenCharacters)
      .pipe(z.string().max(MAX_NOTES_CHARS, `At most ${MAX_NOTES_CHARS} characters`)),
    expectedVersion: z.number().int().min(0).optional()
  })
  .strict();

/** The body of `POST /api/admin/agents/{agentId}/memory/proposals/{proposalId}/_approve`. */
const providedApprovalSchema = z
  .object({
    body: z
      .string()
      .transform(stripHiddenCharacters)
      .pipe(z.string().max(MAX_NOTES_CHARS, `At most ${MAX_NOTES_CHARS} characters`))
      .optional()
  })
  .strict();

/** A proposal id of the path, or 404. */
function proposalIdOf(req) {
  const id = String(req.params.proposalId || '');
  if (!/^prp_[a-f0-9]{16}$/.test(id)) throw new ServiceError('NOT_FOUND', 'Proposal not found');
  return id;
}

export default function registerAdminAgentDefinitionRoutes(app) {
  const gate = [requireFeature(AGENTS_FEATURE)];
  const base = '/api/admin/agents';

  /**
   * @swagger
   * /api/admin/agents:
   *   get:
   *     summary: Provided agents
   *     description: >-
   *       Answers `{ items, nextCursor }`, newest change first. Each item has `access.groups` and `userSettableFields`. Needs the feature `agents` and the group permission `publishAgents`. With `scope` `shared`, `private` or `all`, or with `view=overview`, it answers the overview of agents instead (administrators only): `{ items, nextCursor, counts }`, agents without an owner first, then those that can change something. An overview item has `id`, `name`, `kind`, `owner` (`id`, `name`, `state`), `paused`, `model`, `reach`, `sharedWith`, `version`, `createdAt` and `updatedAt`; never a description, goal, instructions or memory.
   *     tags:
   *       - Admin - Agents
   *     parameters:
   *       - { in: query, name: scope, schema: { type: string, enum: [provided, shared, private, all], default: provided } }
   *       - { in: query, name: view, schema: { type: string, enum: [overview] }, description: 'The overview also for `scope=provided`' }
   *       - { in: query, name: q, schema: { type: string }, description: 'Overview: part of the name of the agent or its owner' }
   *       - { in: query, name: filter, schema: { type: string, enum: [canChange, outside, withoutAsking, paused, noOwner] }, description: 'Overview: only these agents' }
   *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100, default: 50 } }
   *       - { in: query, name: cursor, schema: { type: string } }
   *   post:
   *     summary: Provide an agent
   *     description: |
   *       Body: the agent's content, as for `POST /api/agents`, plus `access.groups` (who sees
   *       and uses it) and `userSettableFields` (`model`, `skills`). The mode `fixed`, and
   *       `identity`, `chatAccess` and `triggers`, are refused with 400. Answers 201 with the
   *       agent and its `Location`.
   *     tags:
   *       - Admin - Agents
   */
  app.get(buildServerPath(base), ...gate, publishAgentsAuth, async (req, res) => {
    const { repo } = requirePublisher(req);
    if (wantsOverview(req.query)) {
      await sendAgentOverview(req, res, repo);
      return;
    }
    const agents = await repo.listOwned(PROVIDED_OWNER_ID);
    const items = agents
      .filter(isProvidedAgent)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      .map(providedView);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ items, nextCursor: null });
  });

  app.post(buildServerPath(base), ...gate, publishAgentsAuth, async (req, res) => {
    const { repo, settings } = requirePublisher(req);
    assertNoIdentityFields(req.body, req.user);
    const body = createSchema.parse(req.body || {});
    const content = agentContentSchema.parse(contentKeysOf(body));
    assertProvidable(content);
    const shares = accessShares(body.access?.groups || []);
    const identity = identityChange(body, null);
    let agent = await repo.create({
      owner: PROVIDED_OWNER,
      actor: req.user,
      content,
      maxVersions: settings.maxVersions,
      provided: { userSettableFields: body.userSettableFields || [] }
    });
    if (!agent) throw new ServiceError('AGENTS_UNAVAILABLE', 'Agents are unavailable');
    if (shares.length > 0) {
      agent = (await repo.setShares(agent.id, shares, { actor: req.user }))?.agent || agent;
    }
    audit(req, 'create', agent);
    agent = await applyIdentityChange(req, repo, agent, identity);
    agent = await rememberLearner(req, repo, agent);
    sendCreated(res, `${base}/${segment(agent.id)}`, providedView(agent));
  });

  /**
   * @swagger
   * /api/admin/agents/access-groups:
   *   get:
   *     summary: The groups a provided agent can be given to
   *     description: >-
   *       Answers `{ items, nextCursor }`, each `{ id, name }`, sorted by name. `anonymous` is never offered. Needs `publishAgents`, so a publisher who is no admin can pick groups.
   *     tags:
   *       - Admin - Agents
   */
  app.get(buildServerPath(`${base}/access-groups`), ...gate, publishAgentsAuth, (req, res) => {
    requirePublisher(req);
    let config;
    try {
      config = loadGroupsConfiguration()?.groups || {};
    } catch {
      config = {};
    }
    const items = Object.entries(config)
      .filter(([id]) => !UNREACHABLE_GROUPS.includes(id))
      .map(([id, group]) => ({ id, name: String(group?.name || id) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ items, nextCursor: null });
  });

  /**
   * @swagger
   * /api/admin/agents/identity-groups:
   *   get:
   *     summary: The groups an agent's own identity can act with
   *     description: >-
   *       Answers `{ items, nextCursor, usageLimitDefaults }`: each item `{ id, name }`, sorted by name, never `anonymous` and never a group that grants admin rights; `usageLimitDefaults` the installation's token limits of an identity (`day`, `week`, `month`, `-1` unlimited). Admin only (`AGENT_IDENTITY_ADMIN_ONLY` otherwise).
   *     tags:
   *       - Admin - Agents
   */
  app.get(buildServerPath(`${base}/identity-groups`), ...gate, publishAgentsAuth, (req, res) => {
    requirePublisher(req);
    if (!isAdmin(req.user)) {
      throw new ServiceError(
        'AGENT_IDENTITY_ADMIN_ONLY',
        'Only an administrator gives an agent its own identity'
      );
    }
    res.setHeader('Cache-Control', 'private, no-store');
    // The installation's limits of an identity, which the form shows as the default.
    res.json({
      items: assignableIdentityGroups(),
      nextCursor: null,
      usageLimitDefaults: defaultIdentityUsageLimits()
    });
  });

  /**
   * @swagger
   * /api/admin/agents/{agentId}:
   *   get:
   *     summary: One provided agent
   *     description: The agent, and in `counts` what a delete touches (`people` who chatted with it, their `chats`, which stay theirs, and scheduled `tasks`, which are paused).
   *     tags:
   *       - Admin - Agents
   *   patch:
   *     summary: Change a provided agent
   *     description: |
   *       Body: the content keys to change, `access`, `userSettableFields`, and
   *       `expectedVersion`. A change of the content is a new version; `access` and
   *       `userSettableFields` are not. `VERSION_CONFLICT` (409) when the agent moved on.
   *     tags:
   *       - Admin - Agents
   *   delete:
   *     summary: Delete a provided agent
   *     description: Its versions, everyone's memory and settings of it go; the chats people had with it stay in their history. Scheduled tasks that ran as it are paused.
   *     tags:
   *       - Admin - Agents
   */
  app.get(buildServerPath(`${base}/:agentId`), ...gate, publishAgentsAuth, async (req, res) => {
    const { repo } = requirePublisher(req);
    const agent = await loadProvided(req, repo);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ ...providedView(agent), counts: await providedCounts(agent) });
  });

  app.patch(buildServerPath(`${base}/:agentId`), ...gate, publishAgentsAuth, async (req, res) => {
    const { repo, settings } = requirePublisher(req);
    assertNoIdentityFields(req.body, req.user);
    const current = await loadProvided(req, repo);
    const body = patchSchema.parse(req.body || {});
    const changes = contentKeysOf(body);
    const shares = body.access ? accessShares(body.access.groups) : null;
    const identity = identityChange(body, current);
    let agent = current;
    if (Object.keys(changes).length > 0) {
      agent = await repo.update(
        current.id,
        stored => {
          if (!isProvidedAgent(stored)) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
          const content = agentContentSchema.parse({ ...stored.content, ...changes });
          assertProvidable(content);
          return content;
        },
        {
          actor: req.user,
          expectedVersion: body.expectedVersion,
          maxVersions: settings.maxVersions
        }
      );
      if (!agent) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
    } else if (body.expectedVersion !== undefined && body.expectedVersion !== current.version) {
      throw new ServiceError('VERSION_CONFLICT', 'The agent was changed in the meantime');
    }
    if (body.userSettableFields) {
      agent =
        (await repo.setUserSettableFields(agent.id, body.userSettableFields, {
          actor: req.user
        })) || agent;
    }
    if (shares) {
      agent = (await repo.setShares(agent.id, shares, { actor: req.user }))?.agent || agent;
    }
    audit(req, 'update', agent);
    agent = await applyIdentityChange(req, repo, agent, identity);
    if (changes.learning !== undefined) agent = await rememberLearner(req, repo, agent);
    res.json(providedView(agent));
  });

  app.delete(buildServerPath(`${base}/:agentId`), ...gate, publishAgentsAuth, async (req, res) => {
    const { repo } = requirePublisher(req);
    const agent = await loadProvided(req, repo);
    // The chats people had with it stay theirs; the chats of its own identity
    // belong to nobody else and go with it. Asked of every agent, not only one
    // that has the identity now: an identity taken away earlier leaves its chats.
    const chats = getChatRepository();
    await deleteAgentWithData(agent, {
      repository: repo,
      chatOwnerId: await identityChatOwnerId(agent.id),
      deleteChat: chats?.isAvailable?.() ? chatId => deleteAgentChat(chats, chatId) : null
    });
    audit(req, 'delete', agent);
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/admin/agents/{agentId}/_pause:
   *   post:
   *     summary: Pause one agent
   *     description: |
   *       Body: `reason` (1 to 500 characters, shown to the people who use the agent) and
   *       `stopRunningRuns` (default false: runs that work already finish). A paused agent starts
   *       nothing: no message, scheduled run, webhook call, follow-up or sub-agent; each is refused
   *       with `AGENT_PAUSED` (409). An administrator pauses every agent, a publisher
   *       (`publishAgents`) the provided ones; only an administrator stops runs. A new or restored
   *       version stays paused. A pause of a paused agent replaces its reason. Answers 204.
   *     tags:
   *       - Admin - Agents
   * /api/admin/agents/{agentId}/_resume:
   *   post:
   *     summary: Resume a paused agent
   *     description: >-
   *       The agent starts runs again. What it missed while it was paused is not made up for. Answers 204, also for an agent that is not paused. An agent without an owner cannot be resumed: 409 `AGENT_HAS_NO_OWNER`.
   *     tags:
   *       - Admin - Agents
   */
  app.post(
    buildServerPath(`${base}/:agentId/_pause`),
    ...gate,
    publishAgentsAuth,
    async (req, res) => {
      const { repo } = requirePublisher(req);
      const agent = await loadPausable(req, repo);
      const { reason, stopRunningRuns } = pauseSchema.parse(req.body || {});
      if (stopRunningRuns && !isAdmin(req.user)) {
        throw new ServiceError('FORBIDDEN', 'Only an administrator stops the runs of an agent');
      }
      const result = await repo.setPause(agent.id, { reason }, { actor: actorOf(req.user) });
      if (!result) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
      // On record before the runs are stopped: the agent is paused whatever comes of them.
      auditPauseChange(req, 'pause', result.agent, { reason, stopRunningRuns });
      if (stopRunningRuns) {
        await stopRunsOfAgent(req, agent.id, { via: 'POST /api/admin/agents/:agentId/_pause' });
      }
      res.status(204).end();
    }
  );

  app.post(
    buildServerPath(`${base}/:agentId/_resume`),
    ...gate,
    publishAgentsAuth,
    async (req, res) => {
      const { repo } = requirePublisher(req);
      const agent = await loadPausable(req, repo);
      if (hasNoOwner(agent)) {
        throw new ServiceError(
          'AGENT_HAS_NO_OWNER',
          'The agent has no owner any more: give it to a new owner or make it a provided agent'
        );
      }
      const result = await repo.setPause(agent.id, null);
      if (!result) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
      if (result.before) auditPauseChange(req, 'resume', result.agent);
      res.status(204).end();
    }
  );

  /**
   * @swagger
   * /api/admin/agents/{agentId}/_provide:
   *   post:
   *     summary: Make an agent without an owner a provided agent
   *     description: |
   *       For a shared agent whose owner's account is deleted or deactivated; any other agent is
   *       refused with `AGENT_HAS_OWNER` (409). The agent reaches the groups it was shared with; the
   *       people it was shared with by name are not kept. Its goal and instructions are those of a
   *       provided agent from then on: whoever may publish agents reads and changes them. Its
   *       older versions, its lessons, the consent to act without asking, and the projects and
   *       personal skills of the old owner are removed. Answers 204.
   *     tags:
   *       - Admin - Agents
   */
  app.post(
    buildServerPath(`${base}/:agentId/_provide`),
    ...gate,
    publishAgentsAuth,
    async (req, res) => {
      const { repo } = requirePublisher(req);
      const { agentId } = req.params;
      const agent = isAgentId(agentId) ? await repo.get(agentId) : null;
      // A publisher learns nothing about the personal agents of others.
      if (!agent || (!isAdmin(req.user) && !hasNoOwner(agent))) {
        throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
      }
      assertCanGetNewOwner(agent);
      await makeProvided(agent, {
        actor: actorOf(req.user),
        authorize: assertCanGetNewOwner,
        repository: repo
      });
      logAudit({
        req,
        action: 'update',
        resource: 'agent',
        resourceId: agent.id,
        summary: `Made agent ${agent.id} a provided agent; it had no owner any more`
      });
      res.status(204).end();
    }
  );

  /**
   * @swagger
   * /api/admin/agents/{agentId}/memory:
   *   get:
   *     summary: The shared memory of a provided agent
   *     description: >-
   *       Answers `{ body, version, updatedAt, updatedBy, scope, editable }`. With `memoryScope`
   *       `shared`, every chat with the agent starts from this memory; otherwise each person keeps
   *       their own, and this one is not read.
   *     tags:
   *       - Admin - Agents
   *   put:
   *     summary: Replace the shared memory of a provided agent
   *     description: |
   *       Body: `body` (at most 20,000 characters) and `expectedVersion`, the version the change
   *       was made against. `VERSION_CONFLICT` (409) when the memory moved on.
   *     tags:
   *       - Admin - Agents
   */
  app.get(
    buildServerPath(`${base}/:agentId/memory`),
    ...gate,
    publishAgentsAuth,
    async (req, res) => {
      const { repo } = requirePublisher(req);
      const agent = await loadProvided(req, repo);
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(sharedMemoryView(agent, await getAgentMemoryStore().get(agent.id)));
    }
  );

  app.put(
    buildServerPath(`${base}/:agentId/memory`),
    ...gate,
    publishAgentsAuth,
    async (req, res) => {
      const { repo } = requirePublisher(req);
      const agent = await loadProvided(req, repo);
      const body = providedMemorySchema.parse(req.body || {});
      const store = getAgentMemoryStore();
      if (!store.isAvailable())
        throw new ServiceError('AGENTS_UNAVAILABLE', 'Agents are unavailable');
      let memory;
      try {
        memory = await store.put(agent.id, body.body, {
          actor: req.user,
          expectedVersion: body.expectedVersion
        });
      } catch (error) {
        if (error?.code === 'VERSION_CONFLICT' || error?.code === 'ETAG_MISMATCH') {
          throw new ServiceError('VERSION_CONFLICT', 'The memory was changed in the meantime');
        }
        throw error;
      }
      logAudit({
        req,
        action: 'update',
        resource: 'agent',
        resourceId: agent.id,
        summary: `update shared memory of provided agent ${agent.id} (version ${memory.version})`
      });
      res.json(sharedMemoryView(agent, memory));
    }
  );

  /**
   * @swagger
   * /api/admin/agents/{agentId}/memory/notes:
   *   put:
   *     summary: Replace the notes a provided agent keeps in its shared memory
   *     description: |
   *       Body: `body` (at most 8,000 characters) and `expectedVersion` of the notes. Answers
   *       the memory like `GET`. `VERSION_CONFLICT` (409) when the notes moved on.
   *     tags:
   *       - Admin - Agents
   * /api/admin/agents/{agentId}/memory/proposals/{proposalId}/_approve:
   *   post:
   *     summary: Approve notes a provided agent proposed for its shared memory
   *     description: |
   *       Replaces the notes with the proposal, or with `body` when edited. Answers the memory.
   *       `NOT_FOUND` (404) for a proposal that is gone.
   *     tags:
   *       - Admin - Agents
   * /api/admin/agents/{agentId}/memory/proposals/{proposalId}:
   *   delete:
   *     summary: Reject notes a provided agent proposed
   *     description: The proposal goes; the notes stay. 204.
   *     tags:
   *       - Admin - Agents
   */
  app.put(
    buildServerPath(`${base}/:agentId/memory/notes`),
    ...gate,
    publishAgentsAuth,
    async (req, res) => {
      const { repo } = requirePublisher(req);
      const agent = await loadProvided(req, repo);
      const body = providedNotesSchema.parse(req.body || {});
      if (!getAgentMemoryStore().isAvailable())
        throw new ServiceError('AGENTS_UNAVAILABLE', 'Agents are unavailable');
      let memory;
      try {
        memory = await replaceAgentNotes({
          agentId: agent.id,
          place: {},
          body: body.body,
          expectedVersion: body.expectedVersion
        });
      } catch (error) {
        if (error?.code === 'VERSION_CONFLICT' || error?.code === 'ETAG_MISMATCH') {
          throw new ServiceError('VERSION_CONFLICT', 'The notes were changed in the meantime');
        }
        throw error;
      }
      logAudit({
        req,
        action: 'update',
        resource: 'agent',
        resourceId: agent.id,
        summary: `update the agent's notes in shared memory of provided agent ${agent.id}`
      });
      res.json(sharedMemoryView(agent, memory));
    }
  );

  app.post(
    buildServerPath(`${base}/:agentId/memory/proposals/:proposalId/_approve`),
    ...gate,
    publishAgentsAuth,
    async (req, res) => {
      const { repo } = requirePublisher(req);
      const agent = await loadProvided(req, repo);
      const body = providedApprovalSchema.parse(req.body || {});
      const proposalId = proposalIdOf(req);
      const memory = await decideNotesProposal({
        agentId: agent.id,
        place: {},
        proposalId,
        approve: true,
        body: body.body
      });
      if (!memory) throw new ServiceError('NOT_FOUND', 'Proposal not found');
      logAudit({
        req,
        action: 'update',
        resource: 'agent',
        resourceId: agent.id,
        summary: `approve proposed notes ${proposalId} of provided agent ${agent.id}`
      });
      res.json(sharedMemoryView(agent, memory));
    }
  );

  app.delete(
    buildServerPath(`${base}/:agentId/memory/proposals/:proposalId`),
    ...gate,
    publishAgentsAuth,
    async (req, res) => {
      const { repo } = requirePublisher(req);
      const agent = await loadProvided(req, repo);
      const proposalId = proposalIdOf(req);
      const memory = await decideNotesProposal({
        agentId: agent.id,
        place: {},
        proposalId,
        approve: false
      });
      if (!memory) throw new ServiceError('NOT_FOUND', 'Proposal not found');
      logAudit({
        req,
        action: 'delete',
        resource: 'agent',
        resourceId: agent.id,
        summary: `reject proposed notes ${proposalId} of provided agent ${agent.id}`
      });
      res.status(204).end();
    }
  );

  /**
   * @swagger
   * /api/admin/agents/{agentId}/versions:
   *   get:
   *     summary: The versions of a provided agent, newest first
   *     description: >-
   *       Answers `{ items, nextCursor }`; each item has `version`, `name`, `savedAt` and `savedBy`.
   *     tags:
   *       - Admin - Agents
   */
  app.get(
    buildServerPath(`${base}/:agentId/versions`),
    ...gate,
    publishAgentsAuth,
    async (req, res) => {
      const { repo } = requirePublisher(req);
      const agent = await loadProvided(req, repo);
      const versions = await repo.listVersions(agent.id);
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({
        items: versions.map(version => ({
          version: version.version,
          name: version.content?.name ?? '',
          savedAt: version.savedAt,
          savedBy: version.savedBy,
          ...(version.restoredFrom ? { restoredFrom: version.restoredFrom } : {})
        })),
        nextCursor: null
      });
    }
  );
  /**
   * @swagger
   * /api/admin/agents/{agentId}/lessons:
   *   get:
   *     summary: The lessons the learning job found in a provided agent's runs
   *     description: >-
   *       Needs `publishAgents` and the feature `agentLearning`. Answers `{ items, nextCursor, learning, lastPassAt, lastOutcome }` as for a personal agent. A provided agent learns only instructions, and every run is a count (`othersRuns`): its runs belong to the people who use it or to its own identity. A check shows verdicts, not reasons; a member of Governance also sees the reason (`viaGovernance: true`) of a run of the agent's own identity, or of a person's run that an open access of theirs covers; each such read is audited (`chatLessonCheck`).
   *     tags:
   *       - Admin - Agents
   * /api/admin/agents/{agentId}/lessons/_collect:
   *   post:
   *     summary: Look for lessons in a provided agent's runs now
   *     description: >-
   *       With learning turned on. Runs one pass on the agent's model and the caller's quota and answers `{ outcome, proposed, found, runs }`. `LEARNING_BUSY` (409), `LEARNING_NO_MODEL` (409).
   *     tags:
   *       - Admin - Agents
   * /api/admin/agents/{agentId}/lessons/{lessonId}/_approve:
   *   post:
   *     summary: Approve a lesson of a provided agent
   *     description: >-
   *       Body `text` (optional): the lesson as the publisher edited it. The instruction is added to the agent's instructions as a new version. Answers `{ lesson, agentVersion }`.
   *     tags:
   *       - Admin - Agents
   * /api/admin/agents/{agentId}/lessons/{lessonId}/_check:
   *   post:
   *     summary: Check a proposed lesson of a provided agent against its earlier runs
   *     description: >-
   *       As for a personal agent, with the runs of the agent's own identity; without one there is no run to answer again (`not_possible`). Runs are not linked. Answers `{ lesson }`.
   *     tags:
   *       - Admin - Agents
   * /api/admin/agents/{agentId}/lessons/{lessonId}/_reject:
   *   post:
   *     summary: Reject a lesson of a provided agent
   *     description: >-
   *       Answers `{ lesson }`.
   *     tags:
   *       - Admin - Agents
   */
  const learningGate = [...gate, requireFeature(AGENT_LEARNING_FEATURE)];

  app.get(
    buildServerPath(`${base}/:agentId/lessons`),
    ...learningGate,
    publishAgentsAuth,
    async (req, res) => {
      const { repo } = requirePublisher(req);
      const agent = await loadProvided(req, repo);
      const store = getAgentLessonStore();
      const [lessons, state] = await Promise.all([store.list(agent.id), store.getState(agent.id)]);
      const learning = learningOf(agent.content);
      // A member of Governance reads a reason through an open access, audited.
      const governance = await governanceReasons(req.user, agent, lessons);
      const items = lessons
        .map(lesson => lessonView(lesson, learning, { links: false, governance }))
        .sort(
          (a, b) =>
            (LESSON_ORDER[a.status] ?? 9) - (LESSON_ORDER[b.status] ?? 9) ||
            String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || ''))
        );
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({
        items,
        nextCursor: null,
        learning,
        lastPassAt: state.lastPassAt || null,
        lastOutcome: state.lastOutcome || null
      });
    }
  );

  app.post(
    buildServerPath(`${base}/:agentId/lessons/_collect`),
    ...learningGate,
    publishAgentsAuth,
    async (req, res) => {
      const { repo } = requirePublisher(req);
      const agent = await loadProvided(req, repo);
      if (!learningOf(agent.content).enabled) {
        throw new ServiceError('VALIDATION_FAILED', 'Turn learning on for this agent first');
      }
      const result = await runLearningPass(agent, { user: req.user, trigger: 'owner' });
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(result);
    }
  );

  app.post(
    buildServerPath(`${base}/:agentId/lessons/:lessonId/_check`),
    ...learningGate,
    publishAgentsAuth,
    lessonCheckLimiter(configCache.getPlatform() || {}),
    async (req, res) => {
      const { repo } = requirePublisher(req);
      const agent = await loadProvided(req, repo);
      if (!isLessonId(req.params.lessonId)) {
        throw new ServiceError('LESSON_NOT_FOUND', 'Lesson not found');
      }
      const lesson = await checkLesson(agent, req.params.lessonId, {
        user: req.user,
        trigger: 'owner'
      });
      const governance = await governanceReasons(req.user, agent, [lesson]);
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({
        lesson: lessonView(lesson, learningOf(agent.content), { links: false, governance })
      });
    }
  );

  for (const decision of ['approve', 'reject']) {
    app.post(
      buildServerPath(`${base}/:agentId/lessons/:lessonId/_${decision}`),
      ...learningGate,
      publishAgentsAuth,
      async (req, res) => {
        const { repo, settings } = requirePublisher(req);
        const agent = await loadProvided(req, repo);
        if (!isLessonId(req.params.lessonId)) {
          throw new ServiceError('LESSON_NOT_FOUND', 'Lesson not found');
        }
        const body = decision === 'approve' ? lessonApprovalSchema.parse(req.body || {}) : {};
        const result = await decideLesson(agent, req.params.lessonId, {
          decision,
          text: body.text,
          actor: actorOf(req.user),
          repo,
          maxVersions: settings.maxVersions
        });
        logAudit({
          req,
          action: 'update',
          resource: 'agent',
          resourceId: agent.id,
          summary: `${decision === 'approve' ? 'Approved' : 'Rejected'} lesson ${result.lesson.id} of provided agent ${agent.id}`
        });
        const governance = await governanceReasons(req.user, result.agent, [result.lesson]);
        res.setHeader('Cache-Control', 'private, no-store');
        res.json({
          lesson: lessonView(result.lesson, learningOf(result.agent.content), {
            links: false,
            governance
          }),
          ...(decision === 'approve' ? { agentVersion: result.agent.version } : {})
        });
      }
    );
  }
}
