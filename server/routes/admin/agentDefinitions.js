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
 * | `GET /api/admin/agents` | `{ items, nextCursor }`, newest change first |
 * | `POST /api/admin/agents` | 201 with the agent and its `Location` |
 * | `GET /api/admin/agents/access-groups` | `{ items, nextCursor }`: the groups an agent can be given to |
 * | `GET /api/admin/agents/{agentId}` | the agent, with what goes when it is deleted (`counts`) |
 * | `PATCH /api/admin/agents/{agentId}` | the agent after the change |
 * | `DELETE /api/admin/agents/{agentId}` | 204 |
 * | `GET /api/admin/agents/{agentId}/versions` | `{ items, nextCursor }`, newest first |
 *
 * Refused for everyone here: `identity`, `chatAccess` and `triggers` (they
 * come with the agent's own identity, and need `adminAccess`), and the mode
 * `fixed` (it follows a personal workflow, which the people who use the agent
 * cannot run).
 *
 * @module routes/admin/agentDefinitions
 */
import { z } from 'zod';
import configCache from '../../configCache.js';
import { requireFeature } from '../../featureRegistry.js';
import { publishAgentsAuth } from '../../middleware/publishAgentsAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { sendCreated, segment } from '../../utils/created.js';
import { logAudit } from '../../services/AuditLogService.js';
import { enhanceUserWithPermissions, loadGroupsConfiguration } from '../../utils/authorization.js';
import { AGENTS_FEATURE, mayPublishAgents } from '../../services/agents/agentAccess.js';
import {
  PROVIDED_OWNER,
  PROVIDED_OWNER_ID,
  getAgentRepository,
  isProvidedAgent
} from '../../services/agents/AgentRepository.js';
import { currentAgentSettings } from '../../services/agents/agentSettings.js';
import { agentView } from '../../services/agents/agentView.js';
import { getAgentChatIndex } from '../../services/agents/agentChats.js';
import { deleteAgentWithData } from '../../services/agents/agentDeletion.js';
import { USER_SETTABLE_FIELDS } from '../../services/agents/agentUserSettings.js';
import { AGENT_CONTENT_KEYS, agentContentSchema } from '../../validators/agentDefinitionSchema.js';
import { isAgentId } from '../../../shared/agentDefinition.js';

const NOT_FOUND = 'Agent not found';

/** Fields that come with the agent's own identity; never set through these routes yet. */
export const FIELDS_NOT_YET_ALLOWED = Object.freeze(['identity', 'chatAccess', 'triggers']);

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
 * Refuse the fields that need the agent's own identity, whoever asks, and any
 * key no provided agent has.
 */
function assertNoIdentityFields(body) {
  const named = FIELDS_NOT_YET_ALLOWED.filter(field => body?.[field] !== undefined);
  const unknown = Object.keys(body || {}).filter(
    key => !KNOWN_KEYS.has(key) && !FIELDS_NOT_YET_ALLOWED.includes(key)
  );
  if (unknown.length > 0) {
    throw new ServiceError('VALIDATION_FAILED', 'Unknown field', {
      details: unknown.map(path => ({ path, code: 'UNKNOWN_FIELD', message: 'Unknown field' }))
    });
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

/** The body of one provided agent for its publisher. */
function providedView(agent) {
  return {
    ...agentView(agent),
    provided: true,
    runsAs: 'user',
    access: {
      groups: (agent.shares || [])
        .filter(share => share.type === 'group')
        .map(share => ({ id: share.id, name: share.name || share.id }))
    },
    userSettableFields: [...(agent.userSettableFields || [])],
    createdBy: agent.createdBy || null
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

function audit(req, action, agent) {
  logAudit({
    req,
    action,
    resource: 'agent',
    resourceId: agent.id,
    summary: `${action} provided agent ${agent.id} (version ${agent.version})`
  });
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
 * @param {import('express').Express} app
 */
export default function registerAdminAgentDefinitionRoutes(app) {
  const gate = [requireFeature(AGENTS_FEATURE)];
  const base = '/api/admin/agents';

  /**
   * @swagger
   * /api/admin/agents:
   *   get:
   *     summary: Provided agents
   *     description: >-
   *       Answers `{ items, nextCursor }`, newest change first. Each item has `access.groups` and `userSettableFields`. Needs the feature `agents` and the group permission `publishAgents`.
   *     tags:
   *       - Admin - Agents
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
    assertNoIdentityFields(req.body);
    const body = createSchema.parse(req.body || {});
    const content = agentContentSchema.parse(contentKeysOf(body));
    assertProvidable(content);
    const shares = accessShares(body.access?.groups || []);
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
    assertNoIdentityFields(req.body);
    const current = await loadProvided(req, repo);
    const body = patchSchema.parse(req.body || {});
    const changes = contentKeysOf(body);
    const shares = body.access ? accessShares(body.access.groups) : null;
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
    res.json(providedView(agent));
  });

  app.delete(buildServerPath(`${base}/:agentId`), ...gate, publishAgentsAuth, async (req, res) => {
    const { repo } = requirePublisher(req);
    const agent = await loadProvided(req, repo);
    // The chats people had with it stay theirs: no chat is deleted here.
    await deleteAgentWithData(agent, { repository: repo, chatOwnerId: null, deleteChat: null });
    audit(req, 'delete', agent);
    res.status(204).end();
  });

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
}
