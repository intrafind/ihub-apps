// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Agents API — `/api/agents`: the agents people create for themselves
 * (feature `agents`).
 *
 * An agent is a name, a standing goal, instructions and what it works with.
 * It belongs to the person who created it, runs as that person with their
 * rights, and nobody else sees it. Every change is a version; a restore is a
 * new version with the content of an old one.
 *
 * | Route | Answers |
 * | --- | --- |
 * | `GET /api/agents` | `{ items, nextCursor }`: the caller's agents, each with its `activity` |
 * | `POST /api/agents` | 201 with the agent and its `Location` |
 * | `GET /api/agents/{agentId}` | the agent, with the counts the delete dialog shows |
 * | `PATCH /api/agents/{agentId}` | the agent after the change (a new version) |
 * | `DELETE /api/agents/{agentId}` | 204 |
 * | `GET /api/agents/{agentId}/versions` | `{ items, nextCursor }`, newest first |
 * | `POST /api/agents/{agentId}/versions/{version}/_restore` | the agent after the restore |
 * | `GET /api/agents/{agentId}/chats` | `{ items, nextCursor }`: the agent's chats, last activity first |
 * | `POST /api/agents/{agentId}/chats` | 201 with the new chat and `Location: /api/chats/{chatId}` |
 * | `GET /api/agents/{agentId}/feed` | `{ items, nextCursor }`: what the agent's runs ended with |
 * | `GET /api/agents/{agentId}/memory` | the agent's memory |
 * | `PUT /api/agents/{agentId}/memory` | the memory after the change |
 *
 * A message to an agent chat goes through `POST /api/chats/{chatId}/messages`
 * with the agent's id as `appId`, like any chat.
 *
 * Refusals: the feature off is `FEATURE_DISABLED` (403); a caller who may
 * not use agents `AGENTS_NOT_ALLOWED` (403); an agent the caller does not own
 * `AGENT_NOT_FOUND` (404, so its existence is not told); the cap of
 * `platform.agents.maxAgentsPerUser` `AGENT_LIMIT_REACHED` (429); a change
 * against an old version `VERSION_CONFLICT` (409).
 *
 * @module routes/agents
 */
import { isFeatureEnabled, requireFeature } from '../featureRegistry.js';
import configCache from '../configCache.js';
import { buildServerPath } from '../utils/basePath.js';
import { ServiceError } from '../utils/ServiceError.js';
import { canUserAccessResource, enhanceUserWithPermissions } from '../utils/authorization.js';
import { sendCreated, segment } from '../utils/created.js';
import { logAudit } from '../services/AuditLogService.js';
import { AGENTS_FEATURE, mayUseAgents } from '../services/agents/agentAccess.js';
import { PLANNED_MODE_FEATURE } from '../services/agents/planToolIds.js';
import { getAgentRepository } from '../services/agents/AgentRepository.js';
import { currentAgentSettings } from '../services/agents/agentSettings.js';
import { agentCounts, agentView } from '../services/agents/agentView.js';
import {
  AGENT_CONTENT_KEYS,
  agentContentSchema,
  agentPatchSchema,
  agentRestoreSchema
} from '../validators/agentDefinitionSchema.js';
import { isAgentId } from '../../shared/agentDefinition.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import runLog from '../services/loop/RunLog.js';
import { resolveChatOwner } from '../services/chat/chatOwner.js';
import { getChatRepository, MAX_TITLE_LENGTH } from '../services/chat/ChatRepository.js';
import { deleteChatWithCascade } from '../services/chat/chatDeletion.js';
import { getWorkflowStateRepository } from '../services/workflow/WorkflowStateRepository.js';
import { getAgentChatIndex } from '../services/agents/agentChats.js';
import { getAgentMemoryStore, MAX_MEMORY_CHARS } from '../services/agents/agentMemory.js';
import { deleteAgentWithData } from '../services/agents/agentDeletion.js';
import { stripHiddenCharacters } from '../validators/userAppSchema.js';

const NOT_FOUND = 'Agent not found';

/** The caller's rights, the repository and the settings; refuses what may not reach agents. */
function requireAgents(req) {
  const platform = configCache.getPlatform?.() || {};
  if (req.user && !req.user.permissions) {
    req.user = enhanceUserWithPermissions(req.user, platform.auth || {}, platform);
  }
  if (!mayUseAgents(req.user)) {
    throw new ServiceError('AGENTS_NOT_ALLOWED', 'You may not use agents');
  }
  const repo = getAgentRepository();
  if (!repo.isAvailable()) {
    throw new ServiceError('AGENTS_UNAVAILABLE', 'Agents are unavailable');
  }
  return { repo, settings: currentAgentSettings() };
}

/** The agent the caller owns under `req.params.agentId`, or a 404. */
async function loadOwned(req, repo) {
  const { agentId } = req.params;
  if (!isAgentId(agentId)) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
  const agent = await repo.get(agentId);
  if (!agent || String(agent.ownerId) !== String(req.user.id)) {
    throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
  }
  return agent;
}

/**
 * Refuse content that names a model the caller may not use: an agent never
 * asks for more than its owner may do. What its tools reach is checked again
 * on every run.
 */
function assertUsable(content, user) {
  if (!content.model) return;
  const { data: models = [] } = configCache.getModels?.() || {};
  const known = models.some(model => model?.id === content.model && model.enabled !== false);
  if (!known || !canUserAccessResource(user, 'models', content.model)) {
    throw new ServiceError('VALIDATION_FAILED', 'You cannot use this model', {
      details: [{ path: 'model', code: 'NOT_ALLOWED', message: 'You cannot use this model' }]
    });
  }
}

/** Whether two procedures name the same workflow and revision. */
function sameProcedure(a, b) {
  return Boolean(a && b) && a.workflowId === b.workflowId && a.revision === b.revision;
}

/**
 * Refuse a fixed procedure the caller may not run: the personal workflow
 * must be theirs or shared with them to use, its pinned revision must be
 * kept, and its steps must be ones they may use. Each run checks it again.
 * A procedure set or changed now may pin an earlier revision only for
 * someone who may edit the workflow; the pin the agent already has stays.
 *
 * @param {Object} content - the agent's content as it will be saved
 * @param {Object} user
 * @param {Object|null} [previous] - the procedure the agent has now
 */
async function assertProcedureUsable(content, user, previous = null) {
  if (content.mode !== 'fixed' || !content.procedure) return;
  const refuse = message => {
    throw new ServiceError('VALIDATION_FAILED', message, {
      details: [{ path: 'procedure', code: 'NOT_ALLOWED', message }]
    });
  };
  const { personalWorkflowForChat } = await import('./userWorkflowRoutes.js');
  let found = null;
  try {
    found = await personalWorkflowForChat(user, content.procedure.workflowId, {
      revision: content.procedure.revision,
      pinning: !sameProcedure(content.procedure, previous)
    });
  } catch (error) {
    if (!(error instanceof ServiceError)) throw error;
    refuse(error.message || 'You cannot run this workflow');
  }
  if (!found) refuse('No workflow of this id that you may run');
}

/**
 * Refuse planned mode while the feature `agentPlannedMode` is off. An agent
 * that is in planned mode already keeps it, so a change of its name does not
 * fail; its chats then run in free mode.
 *
 * @param {Object} content - the agent's content as it will be saved
 * @param {string|null} [previousMode] - the mode the agent has now
 */
function assertModeAvailable(content, previousMode = null) {
  if (content.mode !== 'planned' || previousMode === 'planned') return;
  if (isFeatureEnabled(PLANNED_MODE_FEATURE, configCache.getFeatures?.() || {})) return;
  const message = 'Planned mode is not turned on for this installation';
  throw new ServiceError('VALIDATION_FAILED', message, {
    details: [{ path: 'mode', code: 'NOT_ALLOWED', message }]
  });
}

/** The content keys of a body, without anything else. */
function contentKeysOf(body) {
  return Object.fromEntries(
    AGENT_CONTENT_KEYS.filter(key => body[key] !== undefined).map(key => [key, body[key]])
  );
}

/** The body of `POST /api/agents/{agentId}/chats`. */
const createChatSchema = z.object({ title: z.string().max(MAX_TITLE_LENGTH).optional() }).strict();

/** The body of `PUT /api/agents/{agentId}/memory`. */
const memorySchema = z
  .object({
    body: z
      .string()
      .transform(stripHiddenCharacters)
      .pipe(z.string().max(MAX_MEMORY_CHARS, `At most ${MAX_MEMORY_CHARS} characters`)),
    expectedVersion: z.number().int().min(0).optional()
  })
  .strict();

/** `limit` and `cursor` of a list: an opaque cursor over a list read whole. */
function pageOf(items, query) {
  const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 50, 1), 200);
  let start = 0;
  if (typeof query.cursor === 'string' && query.cursor !== '') {
    const decoded = Number.parseInt(Buffer.from(query.cursor, 'base64url').toString(), 10);
    if (!Number.isInteger(decoded) || decoded < 0) {
      throw new ServiceError('VALIDATION_FAILED', 'Invalid cursor');
    }
    start = decoded;
  }
  const end = start + limit;
  return {
    items: items.slice(start, end),
    nextCursor: end < items.length ? Buffer.from(String(end)).toString('base64url') : null
  };
}

/** One entry of the chat index as the routes answer it. */
function chatEntryView(entry) {
  return {
    chatId: entry.chatId,
    title: entry.title || '',
    kind: entry.kind,
    agentVersion: entry.agentVersion ?? null,
    endState: entry.endState ?? null,
    ...(entry.result ? { result: entry.result } : {}),
    openItems: entry.openItems || [],
    ...(entry.reason ? { reason: entry.reason } : {}),
    ...(entry.action ? { action: entry.action } : {}),
    // The goal goes on in a new run by itself: nothing for the person yet.
    ...(entry.continues ? { continues: true } : {}),
    createdAt: entry.createdAt,
    activityAt: entry.activityAt,
    ...(entry.endedAt ? { endedAt: entry.endedAt } : {})
  };
}

/** The end states that wait for the person. */
const NEEDS_YOU_STATES = new Set(['blocked', 'needs_attention']);

/** Whether a chat waits for the person: not while its goal goes on by itself. */
function needsYou(entry) {
  return NEEDS_YOU_STATES.has(entry.endState) && entry.continues !== true;
}

/**
 * What the list says about the work of one agent, from its chat index: when
 * it last did something, how many items its chats left open, and how many
 * chats wait for the person.
 */
function activityOf(entries) {
  return {
    lastActivityAt: entries[0]?.activityAt ?? null,
    openItems: entries.reduce((sum, entry) => sum + (entry.openItems?.length || 0), 0),
    needsYou: entries.filter(needsYou).length
  };
}

/** The memory as the routes answer it. */
function memoryView(memory) {
  return {
    body: memory.body || '',
    version: memory.version || 0,
    updatedAt: memory.updatedAt ?? null,
    updatedBy: memory.updatedBy ?? null
  };
}

/** The chat store, or 503 when chats cannot be stored. */
function requireChats() {
  const repository = getChatRepository();
  if (!repository?.isAvailable?.()) {
    throw new ServiceError('AGENTS_UNAVAILABLE', 'Chats cannot be stored');
  }
  return repository;
}

/** Delete one chat with its runs, as `DELETE /api/chats/{chatId}` does. */
async function deleteAgentChat(repository, chatId) {
  const { stopChatJob } = await import('../services/chat/chatTurnJob.js');
  await stopChatJob(chatId, { code: 'CHAT_DELETED' });
  await deleteChatWithCascade(repository, chatId, {
    deleteRun: runId => runLog.deleteRun(runId),
    removeWorkflowState: runId => getWorkflowStateRepository().remove(runId),
    component: 'AgentRoutes'
  });
}

function audit(req, action, agent) {
  logAudit({
    req,
    action,
    resource: 'agent',
    resourceId: agent.id,
    summary: `${action} agent ${agent.id} (version ${agent.version})`
  });
}

/**
 * @param {import('express').Express} app
 */
export default function registerAgentRoutes(app) {
  const gate = [requireFeature(AGENTS_FEATURE)];
  // A path segment that is no agent id is no route of this file: it goes on to
  // the not-found handler, so the removed paths of the Agent Factory (such as
  // /api/agents/runs) stay 404 NOT_FOUND.
  const agentIdOnly = (req, res, next) => (isAgentId(req.params.agentId) ? next() : next('route'));
  const idGate = [agentIdOnly, ...gate];
  const base = '/api/agents';

  /**
   * @swagger
   * /api/agents:
   *   get:
   *     summary: The caller's agents
   *     description: >-
   *       Answers `{ items, nextCursor }`, newest change first. Each item has `activity` (`lastActivityAt`, `openItems`, `needsYou`); `limits.maxAgentsPerUser` is the cap (0: none). Needs the feature `agents` and the group permission `agents`.
   *     tags:
   *       - Agents
   *   post:
   *     summary: Create an agent
   *     description: |
   *       Body: the agent's content. `name` and `goal` are required; `description`,
   *       `instructions`, `icon`, `color`, `model`, `tools` (`webSearch`, `upload`,
   *       `integrations`, `projects`), `skills`, `mode` (`free`, `fixed`) and `delegation`
   *       (`off`, `normal`, `extensive`) have defaults. Mode `fixed` needs `procedure`
   *       (`{ workflowId, revision }`): a personal workflow the caller may run, at a kept
   *       revision; every run of the agent follows that revision. Answers 201 with the agent
   *       and its `Location`. `AGENT_LIMIT_REACHED` (429) at `platform.agents.maxAgentsPerUser`.
   *     tags:
   *       - Agents
   */
  app.get(buildServerPath(base), ...gate, async (req, res) => {
    const { repo, settings } = requireAgents(req);
    const agents = await repo.listOwned(req.user.id);
    agents.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const index = getAgentChatIndex();
    const items = await Promise.all(
      agents.map(async agent => ({
        ...agentView(agent),
        activity: activityOf(await index.list(agent.id))
      }))
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ items, nextCursor: null, limits: { maxAgentsPerUser: settings.maxAgentsPerUser } });
  });

  app.post(buildServerPath(base), ...gate, async (req, res) => {
    const { repo, settings } = requireAgents(req);
    const content = agentContentSchema.parse(req.body || {});
    assertUsable(content, req.user);
    assertModeAvailable(content);
    await assertProcedureUsable(content, req.user);
    if (settings.maxAgentsPerUser > 0) {
      const owned = await repo.countOwned(req.user.id);
      if (owned >= settings.maxAgentsPerUser) {
        throw new ServiceError('AGENT_LIMIT_REACHED', 'You have as many agents as you may have', {
          details: { limit: settings.maxAgentsPerUser }
        });
      }
    }
    const agent = await repo.create({
      owner: req.user,
      content,
      maxVersions: settings.maxVersions
    });
    if (!agent) throw new ServiceError('AGENTS_UNAVAILABLE', 'Agents are unavailable');
    audit(req, 'create', agent);
    sendCreated(res, `${base}/${segment(agent.id)}`, agentView(agent));
  });

  /**
   * @swagger
   * /api/agents/{agentId}:
   *   get:
   *     summary: One of the caller's agents
   *     description: The agent, and in `counts` what goes with it when it is deleted (`chats`, `scheduledRuns`, `memory`).
   *     tags:
   *       - Agents
   *   patch:
   *     summary: Change an agent
   *     description: |
   *       Body: the content keys to change, and `expectedVersion`, the version the change
   *       was made against. The merged content is checked whole. A change is a new version;
   *       a body that changes nothing keeps the version. `VERSION_CONFLICT` (409) when the
   *       agent moved on.
   *     tags:
   *       - Agents
   *   delete:
   *     summary: Delete an agent with its versions, its chats and its memory
   *     tags:
   *       - Agents
   */
  app.get(buildServerPath(`${base}/:agentId`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const agent = await loadOwned(req, repo);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ ...agentView(agent), counts: await agentCounts(agent) });
  });

  app.patch(buildServerPath(`${base}/:agentId`), ...idGate, async (req, res) => {
    const { repo, settings } = requireAgents(req);
    const current = await loadOwned(req, repo);
    const body = agentPatchSchema.parse(req.body || {});
    if (body.mode !== undefined || body.procedure !== undefined) {
      const next = agentContentSchema.parse({ ...current.content, ...contentKeysOf(body) });
      assertModeAvailable(next, current.content?.mode ?? null);
      await assertProcedureUsable(next, req.user, current.content?.procedure);
    }
    const agent = await repo.update(
      req.params.agentId,
      current => {
        if (String(current.ownerId) !== String(req.user.id)) {
          throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
        }
        const content = agentContentSchema.parse({ ...current.content, ...contentKeysOf(body) });
        // Again on the stored version: a request in between may have changed the mode.
        if (body.mode !== undefined) assertModeAvailable(content, current.content?.mode ?? null);
        assertUsable(content, req.user);
        return content;
      },
      {
        actor: req.user,
        expectedVersion: body.expectedVersion,
        maxVersions: settings.maxVersions
      }
    );
    if (!agent) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
    audit(req, 'update', agent);
    res.json(agentView(agent));
  });

  app.delete(buildServerPath(`${base}/:agentId`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const agent = await loadOwned(req, repo);
    const chats = getChatRepository();
    await deleteAgentWithData(agent, {
      repository: repo,
      deleteChat: chats?.isAvailable?.() ? chatId => deleteAgentChat(chats, chatId) : null
    });
    audit(req, 'delete', agent);
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/agents/{agentId}/versions:
   *   get:
   *     summary: The versions of an agent, newest first
   *     description: >-
   *       Answers `{ items, nextCursor }`; each item has `version`, `name`, `savedAt`, `savedBy` and, for a restore, `restoredFrom`.
   *     tags:
   *       - Agents
   */
  app.get(buildServerPath(`${base}/:agentId/versions`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const agent = await loadOwned(req, repo);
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
  });

  /**
   * @swagger
   * /api/agents/{agentId}/versions/{version}/_restore:
   *   post:
   *     summary: Restore an old version of an agent
   *     description: Saves the content of the version as a new version and answers the agent. The model it names must still be one the caller may use. Body `expectedVersion` (required), the version the restore was chosen against; `VERSION_CONFLICT` (409) when the agent moved on.
   *     tags:
   *       - Agents
   */
  app.post(
    buildServerPath(`${base}/:agentId/versions/:version/_restore`),
    ...idGate,
    async (req, res) => {
      const { repo, settings } = requireAgents(req);
      const agent = await loadOwned(req, repo);
      const number = Number(req.params.version);
      const version = Number.isInteger(number) ? await repo.getVersion(agent.id, number) : null;
      if (!version) throw new ServiceError('NOT_FOUND', 'Version not found');
      const { expectedVersion } = agentRestoreSchema.parse(req.body ?? {});
      const content = agentContentSchema.parse(version.content);
      assertUsable(content, req.user);
      assertModeAvailable(content, agent.content?.mode ?? null);
      await assertProcedureUsable(content, req.user, agent.content?.procedure);
      const restored = await repo.update(agent.id, () => content, {
        actor: req.user,
        expectedVersion,
        restoredFrom: number,
        maxVersions: settings.maxVersions
      });
      if (!restored) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
      audit(req, 'update', restored);
      res.json(agentView(restored));
    }
  );

  /**
   * @swagger
   * /api/agents/{agentId}/chats:
   *   get:
   *     summary: The chats of an agent, last activity first
   *     description: >-
   *       Answers `{ items, nextCursor }` with `limit` (1–200, default 50) and `cursor`. Each item has `chatId`, `title`, `kind` (`conversation`, `scheduled`, `handoff`), `agentVersion`, `endState`, `result`, `openItems`, `createdAt` and `activityAt`; `continues: true` when the goal goes on in a new run by itself, so the chat does not wait for the person yet.
   *     tags:
   *       - Agents
   *   post:
   *     summary: Start a chat with an agent
   *     description: |
   *       Body: optional `title`. Answers 201 with `{ chatId, agentId, agentVersion, kind }` and
   *       `Location: /api/chats/{chatId}`. Send messages to the chat with
   *       `POST /api/chats/{chatId}/messages` and the agent's id as `appId`.
   *     tags:
   *       - Agents
   */
  app.get(buildServerPath(`${base}/:agentId/chats`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const agent = await loadOwned(req, repo);
    const entries = await getAgentChatIndex().list(agent.id);
    res.setHeader('Cache-Control', 'private, no-store');
    const page = pageOf(entries, req.query);
    res.json({ items: page.items.map(chatEntryView), nextCursor: page.nextCursor });
  });

  app.post(buildServerPath(`${base}/:agentId/chats`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const agent = await loadOwned(req, repo);
    const body = createChatSchema.parse(req.body || {});
    const repository = requireChats();
    const owner = await resolveChatOwner(req.user, { mode: runLog.identityMode() });
    if (!owner) {
      throw new ServiceError('CHAT_OWNER_REQUIRED', 'This chat has no owner to be stored under');
    }
    const chatId = randomUUID();
    const chat = await repository.ensureChat({
      chatId,
      ownerId: owner.id,
      identityMode: owner.mode,
      appId: agent.id,
      modelId: agent.content?.model || undefined,
      title: body.title,
      origin: { createdVia: 'ui' },
      agent: { version: agent.version, kind: 'conversation' }
    });
    if (!chat) throw new ServiceError('AGENTS_UNAVAILABLE', 'Chats cannot be stored');
    await getAgentChatIndex().upsert(agent.id, chatId, {
      ownerId: chat.ownerId,
      kind: 'conversation',
      title: chat.title || '',
      agentVersion: agent.version,
      activityAt: chat.createdAt
    });
    sendCreated(res, `/api/chats/${segment(chatId)}`, {
      chatId,
      agentId: agent.id,
      agentVersion: agent.version,
      kind: 'conversation'
    });
  });

  /**
   * @swagger
   * /api/agents/{agentId}/feed:
   *   get:
   *     summary: What the runs of an agent ended with, newest first
   *     description: >-
   *       Answers `{ items, nextCursor }` with `limit` and `cursor`; only chats whose last run ended with an end state or a result. Read from the agent's index, never from the chats.
   *     tags:
   *       - Agents
   */
  app.get(buildServerPath(`${base}/:agentId/feed`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const agent = await loadOwned(req, repo);
    const entries = (await getAgentChatIndex().list(agent.id)).filter(
      entry => entry.endState || entry.result
    );
    res.setHeader('Cache-Control', 'private, no-store');
    const page = pageOf(entries, req.query);
    res.json({ items: page.items.map(chatEntryView), nextCursor: page.nextCursor });
  });

  /**
   * @swagger
   * /api/agents/{agentId}/memory:
   *   get:
   *     summary: The memory of an agent
   *     description: Answers `{ body, version, updatedAt, updatedBy }`; version 0 and an empty body when nothing was written. Every chat of the agent starts from it.
   *     tags:
   *       - Agents
   *   put:
   *     summary: Replace the memory of an agent
   *     description: |
   *       Body: `body` (at most 20,000 characters) and `expectedVersion`, the version the change
   *       was made against. `VERSION_CONFLICT` (409) when the memory moved on.
   *     tags:
   *       - Agents
   */
  app.get(buildServerPath(`${base}/:agentId/memory`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const agent = await loadOwned(req, repo);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(memoryView(await getAgentMemoryStore().get(agent.id)));
  });

  app.put(buildServerPath(`${base}/:agentId/memory`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const agent = await loadOwned(req, repo);
    const body = memorySchema.parse(req.body || {});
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
      // Two saves at once both pass the version check; the store's etag then
      // refuses the second one. Both are the same conflict to the client.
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
      summary: `update memory of agent ${agent.id} (version ${memory.version})`
    });
    res.json(memoryView(memory));
  });
}
