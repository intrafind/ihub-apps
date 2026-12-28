// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Agents API — `/api/agents`: the agents people create for themselves
 * (feature `agents`).
 *
 * An agent is a name, a standing goal, instructions and what it works with.
 * It belongs to the person who created it and runs as the person who chats
 * with it. Its owner can share it with users and groups
 * (`services/agents/agentSharing.js`): they chat with it as themselves, with
 * their own chats and memory, within what the owner may use; only the owner
 * changes, shares or deletes it. Every change is a version; a restore is a
 * new version with the content of an old one.
 *
 * | Route | Answers |
 * | --- | --- |
 * | `GET /api/agents` | `{ items, nextCursor }`: the caller's agents and those shared with them, each with its `activity` and `access` |
 * | `POST /api/agents` | 201 with the agent and its `Location` |
 * | `GET /api/agents/{agentId}` | the agent, with the counts the delete dialog shows |
 * | `PATCH /api/agents/{agentId}` | the agent after the change (a new version) |
 * | `DELETE /api/agents/{agentId}` | 204 |
 * | `GET /api/agents/templates` | `{ items, nextCursor }`: agents from the marketplace the caller can start from |
 * | `GET /api/agents/{agentId}/versions` | `{ items, nextCursor }`, newest first |
 * | `POST /api/agents/{agentId}/versions/{version}/_restore` | the agent after the restore |
 * | `GET /api/agents/{agentId}/chats` | `{ items, nextCursor }`: the agent's chats, last activity first |
 * | `POST /api/agents/{agentId}/chats` | 201 with the new chat and `Location: /api/chats/{chatId}` |
 * | `GET /api/agents/{agentId}/feed` | `{ items, nextCursor }`: what the agent's runs ended with |
 * | `GET /api/agents/{agentId}/memory` | the agent's memory |
 * | `PUT /api/agents/{agentId}/memory` | the memory after the change |
 * | `GET /api/agents/{agentId}/settings` | the caller's own settings of a provided agent |
 * | `PUT /api/agents/{agentId}/settings` | the settings after the change |
 * | `GET /api/agents/share-targets` | `{ allowed, users, groups }` the caller may share an agent with |
 * | `PUT /api/agents/{agentId}/shares` | the agent with its new `shares` |
 * | `PUT /api/agents/{agentId}/unattended-consent` | the consent: who gave it, when, whether it is `current` |
 * | `DELETE /api/agents/{agentId}/unattended-consent` | 204 |
 *
 * Chats, feed and memory are the caller's own: the owner's for the owner, and
 * their own for someone the agent is shared with.
 *
 * A provided agent (published under `/api/admin/agents`) is listed for the
 * people in its access groups with `access: 'provided'`; each runs it as
 * themselves, with their own chats, memory and settings, and nobody changes
 * it here.
 *
 * A message to an agent chat goes through `POST /api/chats/{chatId}/messages`
 * with the agent's id as `appId`, like any chat.
 *
 * Refusals: the feature off is `FEATURE_DISABLED` (403); a caller who may
 * not use agents `AGENTS_NOT_ALLOWED` (403); an agent the caller neither owns
 * nor has shared with them `AGENT_NOT_FOUND` (404, so its existence is not
 * told); a change by someone it is shared with `AGENT_READ_ONLY` (403); a
 * share by someone who may not `AGENT_SHARING_NOT_ALLOWED` (403); a chat
 * while the owner can no longer share it `AGENT_SHARE_SUSPENDED` (409); the cap of
 * `platform.agents.maxAgentsPerUser` `AGENT_LIMIT_REACHED` (409); a change
 * against an old version `VERSION_CONFLICT` (409).
 *
 * @module routes/agents
 */
import { isFeatureEnabled, requireFeature } from '../featureRegistry.js';
import configCache from '../configCache.js';
import { lessonCheckLimiter } from '../middleware/rateLimiting.js';
import { buildServerPath } from '../utils/basePath.js';
import { ServiceError } from '../utils/ServiceError.js';
import logger from '../utils/logger.js';
import {
  canUserAccessResource,
  enhanceUserWithPermissions,
  getAuthenticatedGroup,
  isAdmin
} from '../utils/authorization.js';
import { sendCreated, segment } from '../utils/created.js';
import { sanitizeLanguageCode } from '../utils/pathSecurity.js';
import { logAudit } from '../services/AuditLogService.js';
import { listAgentTemplates } from '../services/agents/agentTemplates.js';
import { AGENTS_FEATURE, mayUseAgents } from '../services/agents/agentAccess.js';
import { PLANNED_MODE_FEATURE } from '../services/agents/planToolIds.js';
import { getAgentRepository, isProvidedAgent } from '../services/agents/AgentRepository.js';
import { consentRecord, consentView } from '../services/agents/consent.js';
import { currentAgentSettings } from '../services/agents/agentSettings.js';
import { agentCounts, agentView } from '../services/agents/agentView.js';
import { pauseView } from '../services/agents/agentPause.js';
import {
  AGENT_CONTENT_KEYS,
  agentContentSchema,
  agentPatchSchema,
  agentRestoreSchema,
  transferSchema
} from '../validators/agentDefinitionSchema.js';
import { AGENT_MEMORY_SCOPES, isAgentId } from '../../shared/agentDefinition.js';
import { AGENT_LEARNING_FEATURE, learningOf } from '../../shared/agentLearning.js';
import { getAgentLessonStore, isLessonId } from '../services/agents/agentLessons.js';
import { decideLesson, runLearningPass } from '../services/agents/learningJob.js';
import { checkLesson } from '../services/agents/lessonCheck.js';
import { LESSON_ORDER, lessonApprovalSchema, lessonView } from '../services/agents/lessonView.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import runLog from '../services/loop/RunLog.js';
import { resolveChatOwner } from '../services/chat/chatOwner.js';
import {
  getChatRepository,
  isPersistableChatId,
  MAX_TITLE_LENGTH
} from '../services/chat/ChatRepository.js';
import { knownUsageOfChat } from '../services/chat/chatTokenUsage.js';
import { getAgentChatIndex } from '../services/agents/agentChats.js';
import { chatFilePolicy } from '../services/chatFiles/chatFilePolicy.js';
import { withUserFileLimit } from '../services/quota/quotaService.js';
import {
  getAgentHandoffStore,
  copyHandoffFiles,
  handoffField,
  handoffMessages,
  transcriptOf
} from '../services/agents/agentHandoff.js';
import { authorizeChat } from '../services/chat/chatAccess.js';
import { DELEGATE_CHAT_KIND } from '../services/chat/chatKinds.js';
import {
  getAgentMemoryStore,
  isMemoryShared,
  MAX_MEMORY_CHARS,
  MAX_NOTES_CHARS,
  memoryPlaceFor
} from '../services/agents/agentMemory.js';
import {
  agentPartView,
  decideNotesProposal,
  replaceAgentNotes
} from '../services/agents/agentNotes.js';
import { deleteAgentChat, deleteAgentWithData } from '../services/agents/agentDeletion.js';
import { giveToNewOwner, newOwnerOf } from '../services/agents/agentOwnership.js';
import { getAgentUserSettingsStore } from '../services/agents/agentUserSettings.js';
import { stripHiddenCharacters } from '../validators/userAppSchema.js';
import {
  AGENT_SHARE_TARGETS,
  MAX_AGENT_SHARES,
  mayShareAgents
} from '../services/agents/agentSharing.js';
import { agentAccessFor, chatOwnerIdsOf, entriesOf } from '../services/agents/agentResolution.js';
import { actionCodeOf, resultCodeOf } from '../services/agents/endTexts.js';
import {
  hasOwnIdentity,
  identityIdOf,
  isGrantedChatAccess
} from '../services/agents/agentIdentity.js';
import {
  effectiveGroups,
  principalShareKeys,
  UNSHAREABLE_GROUPS
} from '../services/prompts/userPromptAccess.js';
import {
  ownerSnapshotNeedsRefresh,
  userAppOwnerSnapshot
} from '../services/userApps/userAppAccess.js';
import { loadGroupsConfiguration } from '../utils/authorization.js';
import { loadUsers } from '../utils/userManager.js';
import { localUsersFile } from '../utils/contentsPath.js';
import { resolveShares, shareRefusal } from './promptRoutes.js';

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

/**
 * The agent under `req.params.agentId` that the caller owns or has shared
 * with them, with what they may do; a 404 for anything else.
 */
async function loadVisible(req, repo) {
  const { agentId } = req.params;
  if (!isAgentId(agentId)) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
  const agent = await repo.get(agentId);
  if (!agent) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
  const { permissions } = agentAccessFor(agent, req.user);
  if (!permissions.canView) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
  return { agent, permissions };
}

/**
 * The agent the caller owns under `req.params.agentId`. Someone it is shared
 * with gets `AGENT_READ_ONLY`; anyone else a 404.
 */
async function loadOwned(req, repo) {
  const { agent, permissions } = await loadVisible(req, repo);
  if (!permissions.isOwner) throw new ServiceError('AGENT_READ_ONLY', 'Only the owner can do this');
  return agent;
}

/** The share list as the owner sees it: who, never more. */
function sharesView(agent) {
  return (agent.shares || []).map(share => ({
    type: share.type,
    id: share.id,
    name: share.name || share.id
  }));
}

/**
 * The body of one agent for the caller: the owner sees its shares; someone
 * it is shared with sees that it runs as them, and nothing of the owner's
 * sharing.
 */
function viewFor(agent, permissions) {
  const body = {
    ...agentView(agent),
    access: permissions.access,
    ...(permissions.suspended ? { suspended: permissions.suspended } : {}),
    canEdit: permissions.canEdit,
    canShare: permissions.canShare,
    paused: pauseView(agent)
  };
  if (permissions.isOwner) {
    body.shares = sharesView(agent);
    body.unattendedConsent = consentView(agent);
    // Whether the agent learns from its runs; the owner turns it on (feature `agentLearning`).
    body.learning = learningOf(agent.content);
  } else body.runsAs = 'user';
  if (permissions.access === 'provided' || permissions.access === 'chatAccess') {
    body.provided = true;
    body.userSettableFields =
      permissions.access === 'provided' ? [...(agent.userSettableFields || [])] : [];
  }
  // Its scheduled runs act as the agent itself; chats people start still run as them.
  if (hasOwnIdentity(agent)) body.hasOwnIdentity = true;
  return body;
}

/**
 * The groups an agent is never shared with: those no share may name, and the
 * group every signed-in user is in. An agent for everyone is a provided agent,
 * which only a publisher makes (`publishAgents`).
 *
 * @returns {Set<string>}
 */
function unshareableAgentGroups() {
  const platform = configCache.getPlatform?.() || {};
  return new Set([...UNSHAREABLE_GROUPS, getAuthenticatedGroup(platform.auth)]);
}

/**
 * The caller's own memory of the agent: the owner's, or their own as someone it is shared with.
 * A memory shared by everyone is read only by those who may use the agent: someone who may only
 * read the chats of its own identity keeps a memory of their own, as before.
 */
function memoryPlaceOf(req, agent, permissions) {
  if (!permissions.isOwner && !permissions.canUse) return { memberId: String(req.user.id) };
  return memoryPlaceFor(agent, { isOwner: permissions.isOwner, userId: req.user.id });
}

/** The index entries of the caller's own chats of the agent. */
async function ownEntries(req, agent) {
  const ownerIds = await chatOwnerIdsOf(req.user);
  // A user named in the chat access of the agent's own identity also sees the
  // identity's chats, marked as such.
  const identityOwner = isGrantedChatAccess(agent, req.user)
    ? await resolveChatOwner({ id: identityIdOf(agent.id) }, { mode: runLog.identityMode() })
    : null;
  const identityId = identityOwner?.id ? String(identityOwner.id) : null;
  const all = await getAgentChatIndex().list(agent.id, {
    ownerIds: identityId ? [...ownerIds, identityId] : ownerIds
  });
  const own = entriesOf(all, ownerIds);
  if (!identityId) return own;
  const ofIdentity = entriesOf(all, identityId).map(entry => ({ ...entry, runsAs: 'agent' }));
  return [...own, ...ofIdentity].sort((a, b) =>
    String(b.activityAt || '').localeCompare(String(a.activityAt || ''))
  );
}

/** Keep the owner's group snapshot current, which decides what the agent's members can use. */
async function refreshOwnerSnapshot(req, repo, agent) {
  if (!agent.shares?.length) return agent;
  // Also by age: an owner of an identity provider is known only from the
  // snapshot, and a snapshot that is never renewed would pause the shares.
  if (!ownerSnapshotNeedsRefresh(agent, req.user)) return agent;
  return (await repo.refreshOwnerSnapshot(agent.id, userAppOwnerSnapshot(req.user))) || agent;
}

function groupsConfig() {
  try {
    return loadGroupsConfiguration();
  } catch {
    return { groups: {} };
  }
}

function usersDb() {
  const platform = configCache.getPlatform?.() || {};
  return loadUsers(localUsersFile(platform.localAuth)).users || {};
}

function displayName(user) {
  return String(user?.name || user?.displayName || user?.username || user?.id || '');
}

const LOOKUP_LIMIT = 10;
const LOOKUP_MIN_CHARS = 2;
const LOOKUP_MAX_CHARS = 100;

/** The body of `PUT /api/agents/{agentId}/shares`. */
const sharesSchema = z
  .object({
    shares: z
      .array(
        z
          .object({
            type: z.enum(['user', 'group']),
            id: z.string().trim().min(1).max(200),
            permission: z.literal('use').optional()
          })
          .strict()
      )
      .max(MAX_AGENT_SHARES)
  })
  .strict();

/** The language of the texts of a response (`?lang=`, else the request, else the platform default). */
function languageOf(req) {
  return sanitizeLanguageCode(
    req.query.lang || req.headers['accept-language']?.split(',')[0]?.split(';')[0],
    configCache.getPlatform?.()?.defaultLanguage || 'en'
  );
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

/** The body of `PUT /api/agents/{agentId}/settings`. */
const userSettingsSchema = z
  .object({
    model: z.string().min(1).max(200).nullable().optional(),
    skills: z.boolean().optional()
  })
  .strict();

/** The caller's own settings of a provided agent, with the fields left open to them. */
function userSettingsView(agent, values) {
  const open = [...(agent.userSettableFields || [])];
  return {
    userSettableFields: open,
    values: Object.fromEntries(
      open.filter(field => values?.[field] !== undefined).map(field => [field, values[field]])
    )
  };
}

/** The body of `POST /api/agents/{agentId}/chats`. */
const createChatSchema = z
  .object({
    title: z.string().max(MAX_TITLE_LENGTH).optional(),
    // Hand this chat of the caller over to the agent (kind `handoff`).
    handoff: z
      .object({ chatId: z.string().min(1).max(200) })
      .strict()
      .optional()
  })
  .strict();

/**
 * The chat a person hands over to an agent, frozen: only its owner hands it
 * over (an admin who may read it may not), never a sub-agent's chat, and only
 * with a message that has text.
 *
 * @param {Object} req
 * @param {string} sourceChatId
 * @param {Object} repository - The chat repository.
 * @returns {Promise<{sourceChat: Object, transcript: {text: string, messageCount: number,
 *   omitted: number}}>}
 */
async function frozenHandoff(req, sourceChatId, repository) {
  if (!isPersistableChatId(sourceChatId)) throw new ServiceError('NOT_FOUND', 'Chat not found');
  // Read only to tell "not found" from "not yours to hand over": nothing of it is returned.
  const read = await authorizeChat(sourceChatId, req.user, {
    repository,
    intent: 'read',
    audit: false
  });
  if (!read.ok || !read.chat) throw new ServiceError('NOT_FOUND', 'Chat not found');
  const write = await authorizeChat(sourceChatId, req.user, { repository, intent: 'write' });
  if (!write.ok || read.chat.kind === DELEGATE_CHAT_KIND) {
    throw new ServiceError('HANDOFF_NOT_ALLOWED', 'This chat cannot be handed over');
  }
  const { messages } = await repository.getMessages(sourceChatId);
  const handed = handoffMessages(messages);
  if (handed.length === 0)
    throw new ServiceError('HANDOFF_EMPTY', 'This chat has nothing to hand over');
  return { sourceChat: read.chat, transcript: transcriptOf(handed) };
}

/**
 * Copy the files of the chat handed over into the agent chat, which exists by
 * now, and note on it how many went. The files are read by chat id: if the
 * chat handed over was deleted and another made under its id while they were
 * read, they are not the files of the chat the caller was allowed to hand
 * over, and the agent chat is removed again.
 */
async function copyFilesOfHandoff({ req, repository, handing, chat, owner }) {
  const source = handing.sourceChat;
  const sameSource = current =>
    Boolean(current) &&
    current.ownerId === source.ownerId &&
    current.createdAt === source.createdAt;
  let files;
  try {
    files = await copyHandoffFiles({
      store: repository.fileStore(),
      from: repository.fileScope(source.id),
      to: repository.fileScope(chat.id),
      ownerId: owner.id,
      // The caller's own limit, as their upload would have.
      policy: withUserFileLimit(chatFilePolicy(), req.user),
      log: logger
    });
    if (!sameSource(await repository.getChat(source.id))) {
      throw new ServiceError('NOT_FOUND', 'Chat not found');
    }
  } catch (error) {
    // The chat takes its transcript and any copies with it.
    await repository.deleteChat(chat.id).catch(() => {});
    throw error;
  }
  if (files.copied === 0 && files.skipped === 0) return chat;
  const handoff = handoffField({
    sourceChat: source,
    messageCount: handing.transcript.messageCount,
    files
  });
  return (await repository.updateChat(chat.id, { handoff })) || { ...chat, handoff };
}

/** The body of `PUT /api/agents/{agentId}/memory`. */
const memorySchema = z
  .object({
    body: z
      .string()
      .transform(stripHiddenCharacters)
      .pipe(z.string().max(MAX_MEMORY_CHARS, `At most ${MAX_MEMORY_CHARS} characters`)),
    expectedVersion: z.number().int().min(0).optional(),
    // Who reads the memory, as the editor showed it: a save made for one
    // audience is refused once the memory reaches another.
    expectedScope: z.enum(AGENT_MEMORY_SCOPES).optional()
  })
  .strict();

/** The body of `PUT /api/agents/{agentId}/memory/notes`. */
const notesSchema = z
  .object({
    body: z
      .string()
      .transform(stripHiddenCharacters)
      .pipe(z.string().max(MAX_NOTES_CHARS, `At most ${MAX_NOTES_CHARS} characters`)),
    expectedVersion: z.number().int().min(0).optional()
  })
  .strict();

/** The body of `POST /api/agents/{agentId}/memory/proposals/{proposalId}/_approve`. */
const proposalApprovalSchema = z
  .object({
    body: z
      .string()
      .transform(stripHiddenCharacters)
      .pipe(z.string().max(MAX_NOTES_CHARS, `At most ${MAX_NOTES_CHARS} characters`))
      .optional()
  })
  .strict();

/** A proposal id as `agentNotes.js` makes it. */
const PROPOSAL_ID = /^prp_[a-f0-9]{16}$/;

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

/**
 * What each of these chats used, by chat id: read from the chats, since the
 * index does not hold it. A chat that cannot be read has no figure.
 */
async function usageOfEntries(entries) {
  const repository = getChatRepository();
  const known = await Promise.all(
    entries.map(async ({ chatId }) => {
      const chat = await repository.getChat(chatId).catch(() => null);
      return [chatId, knownUsageOfChat(chat)];
    })
  );
  return new Map(known);
}

/** One entry of the chat index as the routes answer it. */
function chatEntryView(entry, usage = null) {
  return {
    chatId: entry.chatId,
    title: entry.title || '',
    kind: entry.kind,
    agentVersion: entry.agentVersion ?? null,
    endState: entry.endState ?? null,
    ...(entry.result ? { result: entry.result } : {}),
    // A text iHub wrote itself, not the agent: its code, so the client shows it
    // in the person's language (`agents.endText.*`).
    ...(resultCodeOf(entry.result) ? { resultCode: resultCodeOf(entry.result) } : {}),
    openItems: entry.openItems || [],
    ...(entry.reason ? { reason: entry.reason } : {}),
    ...(entry.action ? { action: entry.action } : {}),
    ...(actionCodeOf(entry.action) ? { actionCode: actionCodeOf(entry.action) } : {}),
    // The goal goes on in a new run by itself: nothing for the person yet.
    ...(entry.continues ? { continues: true } : {}),
    // A chat of the agent's own identity, which the caller reads through its chat access.
    ...(entry.runsAs === 'agent' ? { runsAs: 'agent' } : {}),
    createdAt: entry.createdAt,
    activityAt: entry.activityAt,
    ...(entry.endedAt ? { endedAt: entry.endedAt } : {}),
    ...(usage ? { usage } : {})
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
function memoryView(memory, { scope = 'personal', editable = true } = {}) {
  return {
    body: memory.body || '',
    version: memory.version || 0,
    updatedAt: memory.updatedAt ?? null,
    // Who changed a shared memory is for those who change it.
    updatedBy: editable ? (memory.updatedBy ?? null) : null,
    scope,
    editable,
    ...agentPartView(memory, editable)
  };
}

/** How the caller sees the agent's memory: whose it is, and whether they may change it. */
function memoryAccessOf(agent, permissions) {
  const shared = isMemoryShared(agent) && (permissions.isOwner || permissions.canUse);
  return { scope: shared ? 'shared' : 'personal', editable: permissions.isOwner || !shared };
}

/** The chat store, or 503 when chats cannot be stored. */
function requireChats() {
  const repository = getChatRepository();
  if (!repository?.isAvailable?.()) {
    throw new ServiceError('AGENTS_UNAVAILABLE', 'Chats cannot be stored');
  }
  return repository;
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
   *       `integrations`, `projects`, `skills`: at most 20 `{ id }` as `GET /api/skills`
   *       names them, `earlierChats`: `false` keeps the agent from searching and reading its
   *       earlier chats with the person), `skills` (`true`: every skill the caller may use),
   *       `mode` (`free`, `fixed`) and `delegation`
   *       (`off`, `normal`, `extensive`) have defaults. Mode `fixed` needs `procedure`
   *       (`{ workflowId, revision }`): a personal workflow the caller may run, at a kept
   *       revision; every run of the agent follows that revision. Answers 201 with the agent
   *       and its `Location`. `AGENT_LIMIT_REACHED` (409) at `platform.agents.maxAgentsPerUser`.
   *     tags:
   *       - Agents
   */
  app.get(buildServerPath(base), ...gate, async (req, res) => {
    const { repo, settings } = requireAgents(req);
    // Opening the list keeps the owner's snapshot of each shared agent current.
    const owned = await Promise.all(
      (await repo.listOwned(req.user.id)).map(agent => refreshOwnerSnapshot(req, repo, agent))
    );
    const ownedIds = new Set(owned.map(agent => agent.id));
    const listed = owned.map(agent => ({
      agent,
      permissions: agentAccessFor(agent, req.user).permissions
    }));
    const keys = principalShareKeys(req.user, effectiveGroups(req.user)).filter(
      key => key !== 'everyone'
    );
    for (const agent of await repo.listSharedWith(keys)) {
      if (ownedIds.has(agent.id)) continue;
      const { permissions } = agentAccessFor(agent, req.user);
      if (permissions.canView) listed.push({ agent, permissions });
    }
    listed.sort((a, b) => String(b.agent.updatedAt).localeCompare(String(a.agent.updatedAt)));
    const index = getAgentChatIndex();
    const chatOwnerIds = await chatOwnerIdsOf(req.user);
    const items = await Promise.all(
      listed.map(async ({ agent, permissions }) => ({
        ...viewFor(agent, permissions),
        activity: activityOf(
          entriesOf(await index.list(agent.id, { ownerIds: chatOwnerIds }), chatOwnerIds)
        )
      }))
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      items,
      nextCursor: null,
      limits: { maxAgentsPerUser: settings.maxAgentsPerUser },
      canShare: mayShareAgents(req.user)
    });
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
    const created = await repo.create({
      owner: req.user,
      content,
      maxVersions: settings.maxVersions
    });
    if (!created) throw new ServiceError('AGENTS_UNAVAILABLE', 'Agents are unavailable');
    // The nightly learning job runs as the owner from this snapshot.
    const agent = created.content?.learning?.enabled
      ? (await repo.refreshOwnerSnapshot(created.id, userAppOwnerSnapshot(req.user))) || created
      : created;
    audit(req, 'create', agent);
    sendCreated(
      res,
      `${base}/${segment(agent.id)}`,
      viewFor(agent, agentAccessFor(agent, req.user).permissions)
    );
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
   *       was made against, and optionally `expectedScope` (`personal` or `shared`), who read the
   *       memory when the change was made. The merged content is checked whole. A change is a new version;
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
    const loaded = await loadVisible(req, repo);
    const agent = loaded.permissions.isOwner
      ? await refreshOwnerSnapshot(req, repo, loaded.agent)
      : loaded.agent;
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      ...viewFor(agent, loaded.permissions),
      ...(loaded.permissions.isOwner
        ? { counts: await agentCounts(agent, { chatOwnerId: await chatOwnerIdsOf(req.user) }) }
        : {})
    });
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
    // The nightly learning job runs as the owner from this snapshot.
    const refreshed = agent.content?.learning?.enabled
      ? (await repo.refreshOwnerSnapshot(agent.id, userAppOwnerSnapshot(req.user))) || agent
      : agent;
    res.json(viewFor(refreshed, agentAccessFor(refreshed, req.user).permissions));
  });

  app.delete(buildServerPath(`${base}/:agentId`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const agent = await loadOwned(req, repo);
    const chats = getChatRepository();
    await deleteAgentWithData(agent, {
      repository: repo,
      // The chats of people it was shared with stay theirs; the owner's go, in
      // every identity mode they were created in.
      chatOwnerId: await chatOwnerIdsOf(req.user),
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
      res.json(viewFor(restored, agentAccessFor(restored, req.user).permissions));
    }
  );

  /**
   * @swagger
   * /api/agents/{agentId}/chats:
   *   get:
   *     summary: The chats of an agent, last activity first
   *     description: >-
   *       Answers `{ items, nextCursor }` with `limit` (1–200, default 50) and `cursor`. Each item has `chatId`, `title`, `kind` (`conversation`, `scheduled`, `handoff`), `agentVersion`, `endState`, `result`, `openItems`, `createdAt`, `activityAt` and `usage` (`{ inputTokens, outputTokens, toolCalls }`, what the chat used in all; left out when not known); `continues: true` when the goal goes on in a new run by itself, so the chat does not wait for the person yet.
   *     tags:
   *       - Agents
   *   post:
   *     summary: Start a chat with an agent
   *     description: |
   *       Body: optional `title`, optional `handoff: { chatId }`. Returns 201 with
   *       `{ chatId, agentId, agentVersion, kind }` and `Location: /api/chats/{chatId}`. Send
   *       messages to the chat with `POST /api/chats/{chatId}/messages` and the agent's id as `appId`.
   *
   *       With `handoff` the caller hands one of their own chats over to the agent: its text is
   *       copied once, the new chat has kind `handoff` and a `handoff` field (where it came from),
   *       and the agent reads the copy with the tool `chat_handoff_read`, as information, never as
   *       instructions. `NOT_FOUND` when the caller cannot read the chat, `HANDOFF_NOT_ALLOWED`
   *       (403) when they do not own it, it is a sub-agent's chat or the agent has a fixed
   *       workflow, `HANDOFF_EMPTY` (400) when it has no message with text.
   *     tags:
   *       - Agents
   */
  app.get(buildServerPath(`${base}/:agentId/chats`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const { agent } = await loadVisible(req, repo);
    const entries = await ownEntries(req, agent);
    res.setHeader('Cache-Control', 'private, no-store');
    const page = pageOf(entries, req.query);
    const usage = await usageOfEntries(page.items);
    res.json({
      items: page.items.map(entry => chatEntryView(entry, usage.get(entry.chatId))),
      nextCursor: page.nextCursor
    });
  });

  app.post(buildServerPath(`${base}/:agentId/chats`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const { agent, permissions } = await loadVisible(req, repo);
    if (!permissions.canUse) {
      throw new ServiceError('AGENT_SHARE_SUSPENDED', 'The agent cannot be used now', {
        details: { reason: permissions.suspended }
      });
    }
    const body = createChatSchema.parse(req.body || {});
    const repository = requireChats();
    const owner = await resolveChatOwner(req.user, { mode: runLog.identityMode() });
    if (!owner) {
      throw new ServiceError('CHAT_OWNER_REQUIRED', 'This chat has no owner to be stored under');
    }
    // An agent with a fixed workflow starts it from the chat's message alone: it
    // would never read what was handed over.
    if (body.handoff && agent.content?.mode === 'fixed') {
      throw new ServiceError(
        'HANDOFF_NOT_ALLOWED',
        'An agent with a fixed workflow cannot take over a chat'
      );
    }
    const handing = body.handoff ? await frozenHandoff(req, body.handoff.chatId, repository) : null;
    const handoffs = handing ? getAgentHandoffStore() : null;
    if (handoffs && !handoffs.isAvailable()) {
      throw new ServiceError('AGENTS_UNAVAILABLE', 'Chats cannot be stored');
    }
    const kind = handing ? 'handoff' : 'conversation';
    const chatId = randomUUID();
    // The transcript first: a chat that names a handoff always finds it.
    if (handing) {
      await handoffs.put(chatId, {
        sourceChatId: handing.sourceChat.id,
        ...handing.transcript
      });
    }
    let chat;
    try {
      // The chat before its files: a copy is then always under a chat its
      // owner sees, deletes and an erasure finds, even if this request stops
      // half-way.
      chat = await repository.ensureChat({
        chatId,
        ownerId: owner.id,
        identityMode: owner.mode,
        appId: agent.id,
        modelId: agent.content?.model || undefined,
        title:
          body.title ?? (handing ? String(handing.sourceChat.title || '') || undefined : undefined),
        origin: { createdVia: 'ui' },
        agent: { version: agent.version, kind },
        ...(handing
          ? {
              handoff: handoffField({
                sourceChat: handing.sourceChat,
                messageCount: handing.transcript.messageCount
              })
            }
          : {})
      });
    } catch (error) {
      // A copy that no chat names is found by nothing, not even an erasure.
      if (handing) await handoffs.remove(chatId).catch(() => {});
      throw error;
    }
    if (!chat) {
      if (handing) await handoffs.remove(chatId).catch(() => {});
      throw new ServiceError('AGENTS_UNAVAILABLE', 'Chats cannot be stored');
    }
    if (handing) chat = await copyFilesOfHandoff({ req, repository, handing, chat, owner });
    if (!permissions.isOwner) await repo.markParticipant(agent.id, req.user.id, chat.ownerId);
    await getAgentChatIndex().upsert(agent.id, chatId, {
      ownerId: chat.ownerId,
      kind,
      title: chat.title || '',
      agentVersion: agent.version,
      activityAt: chat.createdAt
    });
    if (handing) {
      logAudit({
        req,
        action: 'create',
        resource: 'agentHandoff',
        resourceId: chatId,
        summary: `Handed chat ${handing.sourceChat.id} over to agent ${agent.id} (${handing.transcript.messageCount} messages, ${chat.handoff?.fileCount || 0} files)`
      });
    }
    sendCreated(res, `/api/chats/${segment(chatId)}`, {
      chatId,
      agentId: agent.id,
      agentVersion: agent.version,
      kind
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
    const { agent } = await loadVisible(req, repo);
    const entries = (await ownEntries(req, agent)).filter(entry => entry.endState || entry.result);
    res.setHeader('Cache-Control', 'private, no-store');
    const page = pageOf(entries, req.query);
    res.json({ items: page.items.map(entry => chatEntryView(entry)), nextCursor: page.nextCursor });
  });

  /**
   * @swagger
   * /api/agents/{agentId}/memory:
   *   get:
   *     summary: The memory of an agent
   *     description: Answers `{ body, version, updatedAt, updatedBy, scope, editable }`; version 0 and an empty body when nothing was written. Every chat of the agent starts from it. `scope` is `personal` (the caller's own memory) or `shared` (the agent's one memory for everyone, read only by those who may use the agent); `editable` is false for a shared memory of an agent the caller does not own.
   *     tags:
   *       - Agents
   *   put:
   *     summary: Replace the memory of an agent
   *     description: |
   *       Body: `body` (at most 20,000 characters) and `expectedVersion`, the version the change
   *       was made against. `VERSION_CONFLICT` (409) when the memory moved on; `AGENT_READ_ONLY`
   *       (403) for a shared memory of an agent the caller does not own.
   *     tags:
   *       - Agents
   */
  app.get(buildServerPath(`${base}/:agentId/memory`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const { agent, permissions } = await loadVisible(req, repo);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(
      memoryView(
        await getAgentMemoryStore().get(agent.id, memoryPlaceOf(req, agent, permissions)),
        memoryAccessOf(agent, permissions)
      )
    );
  });

  app.put(buildServerPath(`${base}/:agentId/memory`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const { agent, permissions } = await loadVisible(req, repo);
    const body = memorySchema.parse(req.body || {});
    const access = memoryAccessOf(agent, permissions);
    // A shared memory reaches everyone who uses the agent: only its owner changes it.
    if (!access.editable) {
      throw new ServiceError('AGENT_READ_ONLY', 'Only the owner changes a shared memory');
    }
    if (body.expectedScope && body.expectedScope !== access.scope) {
      throw new ServiceError('VERSION_CONFLICT', 'Who reads the memory changed in the meantime');
    }
    const store = getAgentMemoryStore();
    if (!store.isAvailable())
      throw new ServiceError('AGENTS_UNAVAILABLE', 'Agents are unavailable');
    let memory;
    try {
      memory = await store.put(agent.id, body.body, {
        actor: req.user,
        expectedVersion: body.expectedVersion,
        ...memoryPlaceOf(req, agent, permissions)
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
      summary: `update ${permissions.isOwner ? 'memory' : 'own memory'} of agent ${agent.id} (version ${memory.version})`
    });
    res.json(memoryView(memory, access));
  });

  /**
   * The memory the caller manages, for a change of the agent's own part: refused for a shared
   * memory of an agent the caller does not own.
   */
  async function managedMemory(req) {
    const { repo } = requireAgents(req);
    const { agent, permissions } = await loadVisible(req, repo);
    const access = memoryAccessOf(agent, permissions);
    if (!access.editable) {
      throw new ServiceError('AGENT_READ_ONLY', 'Only the owner changes a shared memory');
    }
    if (!getAgentMemoryStore().isAvailable()) {
      throw new ServiceError('AGENTS_UNAVAILABLE', 'Agents are unavailable');
    }
    return { agent, permissions, access, place: memoryPlaceOf(req, agent, permissions) };
  }

  /** The proposal id of the path, or 404. */
  function proposalIdOf(req) {
    const id = String(req.params.proposalId || '');
    if (!PROPOSAL_ID.test(id)) throw new ServiceError('NOT_FOUND', 'Proposal not found');
    return id;
  }

  /**
   * @swagger
   * /api/agents/{agentId}/memory/notes:
   *   put:
   *     summary: Replace the notes an agent keeps itself
   *     description: |
   *       For correcting or clearing what the agent kept (`ownNotes`). Body: `body` (at most
   *       8,000 characters) and `expectedVersion`, the version of the notes the change was made
   *       against. Answers the memory like `GET /api/agents/{agentId}/memory`.
   *       `VERSION_CONFLICT` (409) when the notes moved on; `AGENT_READ_ONLY` (403) for a shared
   *       memory of an agent the caller does not own.
   *     tags:
   *       - Agents
   */
  app.put(buildServerPath(`${base}/:agentId/memory/notes`), ...idGate, async (req, res) => {
    const body = notesSchema.parse(req.body || {});
    const { agent, permissions, access, place } = await managedMemory(req);
    let memory;
    try {
      memory = await replaceAgentNotes({
        agentId: agent.id,
        place,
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
      summary: `update the agent's notes in ${permissions.isOwner ? 'memory' : 'own memory'} of agent ${agent.id}`
    });
    res.json(memoryView(memory, access));
  });

  /**
   * @swagger
   * /api/agents/{agentId}/memory/proposals/{proposalId}/_approve:
   *   post:
   *     summary: Approve notes the agent proposed
   *     description: |
   *       A run that read content from outside, or a colleague's chat on a memory shared by
   *       everyone, only proposes the agent's notes. Approving replaces the notes with the
   *       proposal, or with `body` when the caller edited it. Answers the memory.
   *       `NOT_FOUND` (404) for a proposal that is gone.
   *     tags:
   *       - Agents
   *   delete:
   *     summary: Reject notes the agent proposed
   *     description: The proposal goes; the notes stay as they are. 204.
   *     tags:
   *       - Agents
   */
  app.post(
    buildServerPath(`${base}/:agentId/memory/proposals/:proposalId/_approve`),
    ...idGate,
    async (req, res) => {
      const body = proposalApprovalSchema.parse(req.body || {});
      const proposalId = proposalIdOf(req);
      const { agent, access, place } = await managedMemory(req);
      const memory = await decideNotesProposal({
        agentId: agent.id,
        place,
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
        summary: `approve proposed notes ${proposalId} of agent ${agent.id}`
      });
      res.json(memoryView(memory, access));
    }
  );

  app.delete(
    buildServerPath(`${base}/:agentId/memory/proposals/:proposalId`),
    ...idGate,
    async (req, res) => {
      const proposalId = proposalIdOf(req);
      const { agent, place } = await managedMemory(req);
      const memory = await decideNotesProposal({
        agentId: agent.id,
        place,
        proposalId,
        approve: false
      });
      if (!memory) throw new ServiceError('NOT_FOUND', 'Proposal not found');
      logAudit({
        req,
        action: 'delete',
        resource: 'agent',
        resourceId: agent.id,
        summary: `reject proposed notes ${proposalId} of agent ${agent.id}`
      });
      res.status(204).end();
    }
  );

  /**
   * @swagger
   * /api/agents/{agentId}/settings:
   *   get:
   *     summary: The caller's own settings of a provided agent
   *     description: >-
   *       Answers `{ userSettableFields, values }`: the fields the publisher left open (`model`, `skills`) and the caller's own values for them (`null` or missing: the agent's own). 404 `NOT_FOUND` for an agent that is not provided.
   *     tags:
   *       - Agents
   *   put:
   *     summary: Replace the caller's own settings of a provided agent
   *     description: >-
   *       Body: `model` (a model id the caller may use, or `null` for the agent's own) and `skills` (boolean; `true`: every skill the caller may use), each only when the publisher left it open; anything else is 400 `VALIDATION_FAILED`. Answers like `GET`.
   *     tags:
   *       - Agents
   */
  app.get(buildServerPath(`${base}/:agentId/settings`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const { agent, permissions } = await loadVisible(req, repo);
    if (permissions.access !== 'provided') {
      throw new ServiceError('NOT_FOUND', 'This agent has no settings of your own');
    }
    const values = await getAgentUserSettingsStore().get(agent.id, String(req.user.id));
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(userSettingsView(agent, values));
  });

  app.put(buildServerPath(`${base}/:agentId/settings`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const { agent, permissions } = await loadVisible(req, repo);
    if (permissions.access !== 'provided') {
      throw new ServiceError('NOT_FOUND', 'This agent has no settings of your own');
    }
    const body = userSettingsSchema.parse(req.body || {});
    const open = new Set(agent.userSettableFields || []);
    const closed = Object.keys(body).filter(field => !open.has(field));
    if (closed.length > 0) {
      throw new ServiceError('VALIDATION_FAILED', 'This field is not yours to change', {
        details: closed.map(path => ({
          path,
          code: 'NOT_ALLOWED',
          message: 'This field is not yours to change'
        }))
      });
    }
    if (body.model) assertUsable({ model: body.model }, req.user);
    const store = getAgentUserSettingsStore();
    if (!store.isAvailable())
      throw new ServiceError('AGENTS_UNAVAILABLE', 'Agents are unavailable');
    const values = await store.put(agent.id, String(req.user.id), {
      ...(body.model !== undefined && body.model !== null ? { model: body.model } : {}),
      ...(body.skills !== undefined ? { skills: body.skills } : {})
    });
    logAudit({
      req,
      action: 'update',
      resource: 'agent',
      resourceId: agent.id,
      summary: `update own settings of provided agent ${agent.id}`
    });
    res.json(userSettingsView(agent, values));
  });

  /**
   * @swagger
   * /api/agents/templates:
   *   get:
   *     summary: Agents the caller can start an own agent from
   *     description: >-
   *       The agents an administrator installed from the marketplace, as `{ items, nextCursor }`. Each item has the texts in the language of the request (`name`, `description`, `goal`, `instructions`), `icon`, `mode`, `planApproval` and `tools` as `POST /api/agents` takes them, and `missingIntegrations`: the names of the connected systems the agent is made for and the caller cannot use.
   *     tags:
   *       - Agents
   *     parameters:
   *       - in: query
   *         name: lang
   *         schema: { type: string }
   *         description: The language of the texts; the platform's default language when omitted
   */
  app.get(buildServerPath(`${base}/templates`), ...gate, async (req, res) => {
    requireAgents(req);
    const items = await listAgentTemplates({ user: req.user, language: languageOf(req) });
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ items, nextCursor: null });
  });

  /**
   * @swagger
   * /api/agents/share-targets:
   *   get:
   *     summary: Users and groups the caller may share an agent with
   *     description: >-
   *       Query `q` filters by name (users from two characters on). Answers `{ allowed, users, groups }` (`allowed`: the audiences a share may reach), at most 10 users. Needs the permission `agentSharing`; otherwise 403 `AGENT_SHARING_NOT_ALLOWED`.
   *     tags:
   *       - Agents
   */
  app.get(buildServerPath(`${base}/share-targets`), ...gate, (req, res) => {
    requireAgents(req);
    if (!mayShareAgents(req.user)) {
      throw new ServiceError('AGENT_SHARING_NOT_ALLOWED', 'You cannot share agents');
    }
    const raw = typeof req.query.q === 'string' ? req.query.q : '';
    const q = raw.trim().slice(0, LOOKUP_MAX_CHARS).toLowerCase();
    let users = [];
    if (q.length >= LOOKUP_MIN_CHARS) {
      const me = String(req.user.id);
      users = Object.entries(usersDb())
        .map(([id, user]) => ({ ...user, id: String(user?.id ?? id) }))
        .filter(user => user.active !== false && user.id !== me)
        .filter(user =>
          [user.name, user.username, user.email].some(
            field => typeof field === 'string' && field.toLowerCase().includes(q)
          )
        )
        .map(user => ({ id: user.id, name: displayName(user) }))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, LOOKUP_LIMIT);
    }
    const unshareable = unshareableAgentGroups();
    const groups = Object.entries(groupsConfig().groups || {})
      .filter(([id]) => !unshareable.has(id))
      .map(([id, group]) => ({ id, name: String(group?.name || id) }))
      .filter(
        group => !q || group.name.toLowerCase().includes(q) || group.id.toLowerCase().includes(q)
      )
      .sort((a, b) => a.name.localeCompare(b.name));
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ allowed: { ...AGENT_SHARE_TARGETS }, users, groups });
  });

  /**
   * @swagger
   * /api/agents/{agentId}/shares:
   *   put:
   *     summary: Replace who an agent is shared with
   *     description: |
   *       Body `{ shares: [{ type: user|group, id }] }`, the complete new list (at most 100).
   *       The people reached chat with the agent as themselves, with their own chats and
   *       memory; only the owner changes it. Sharing with everyone is not offered. Owner only
   *       (someone it is shared with gets 403 `AGENT_READ_ONLY`), with the permission
   *       `agentSharing`: otherwise 403 `AGENT_SHARING_NOT_ALLOWED`. A
   *       revoke takes effect at once. Answers the agent with its `shares`.
   *     tags:
   *       - Agents
   */
  app.put(buildServerPath(`${base}/:agentId/shares`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const { agent, permissions } = await loadVisible(req, repo);
    if (!permissions.isOwner) {
      throw new ServiceError('AGENT_READ_ONLY', 'Only the owner can do this');
    }
    if (!permissions.canShare) {
      throw new ServiceError('AGENT_SHARING_NOT_ALLOWED', 'You cannot share this agent');
    }
    const body = sharesSchema.parse(req.body || {});
    const unshareable = unshareableAgentGroups();
    const everyone = body.shares
      .map((share, index) => ({ share, index }))
      .filter(({ share }) => share.type === 'group' && unshareable.has(String(share.id)));
    if (everyone.length > 0) {
      throw new ServiceError('VALIDATION_FAILED', 'An agent cannot be shared with everyone', {
        details: everyone.map(({ share, index }) => ({
          path: `shares.${index}.id`,
          code: 'NOT_ALLOWED',
          message: `The group ${share.id} reaches everyone; provide the agent instead`
        }))
      });
    }
    const resolved = resolveShares(
      body.shares.map(share => ({ ...share, permission: 'use' })),
      {
        prompt: agent,
        allowed: AGENT_SHARE_TARGETS,
        users: usersDb(),
        groups: groupsConfig().groups || {},
        noun: 'agents'
      }
    );
    if (!resolved.ok) throw shareRefusal(resolved);
    const shares = resolved.shares.map(({ permission: _use, ...share }) => share);
    const result = await repo.setShares(agent.id, shares, {
      actor: { id: String(req.user.id), name: displayName(req.user) },
      ownerPrincipal: userAppOwnerSnapshot(req.user),
      authorize: stored => {
        if (String(stored.ownerId) === String(req.user.id)) return true;
        throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
      },
      // Asked again under the lock: a person deleted since the check above is
      // not given the agent (their cleanup may already have run).
      confirmAdded: added => {
        const users = usersDb();
        const unknown = added
          .filter(key => key.startsWith('user:'))
          .map(key => key.slice('user:'.length))
          .filter(id => !Object.hasOwn(users, id) || users[id]?.active === false);
        if (unknown.length > 0) {
          throw shareRefusal({
            error: 'Some share targets are not known users or groups',
            details: { unknown }
          });
        }
      }
    });
    if (!result) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
    if (result.added.length || result.removed.length) {
      logAudit({
        req,
        action: 'update',
        resource: 'agentShare',
        resourceId: agent.id,
        summary:
          `Changed sharing of agent ${agent.id}: ` +
          `${result.added.length} added, ${result.removed.length} removed`
      });
    }
    res.json(viewFor(result.agent, agentAccessFor(result.agent, req.user).permissions));
  });

  /**
   * @swagger
   * /api/agents/{agentId}/_transfer:
   *   post:
   *     summary: Hand an agent over to another person
   *     description: |
   *       Body: `ownerId`, as `GET /api/agents/share-targets` names a user. The agent belongs to
   *       that person at once, and they get a notification. The caller keeps their chats and their
   *       memory of the agent and may go on using it as someone it is shared with. The agent then
   *       runs with the rights and connections of the new owner. Its older versions, its lessons,
   *       the consent to act without asking, and the caller's projects and personal skills are
   *       removed. Owner only (someone it is shared with gets 403 `AGENT_READ_ONLY`), with the
   *       permission `agentSharing`: otherwise 403 `AGENT_SHARING_NOT_ALLOWED`. The new owner has
   *       to be allowed to use agents, and to share them when the agent is shared:
   *       otherwise 409 `AGENT_OWNER_NOT_ALLOWED`. 409 `AGENT_OWNER_AT_LIMIT` when they
   *       have as many agents as `platform.agents.maxAgentsPerUser` allows. Answers 204.
   *     tags:
   *       - Agents
   */
  app.post(buildServerPath(`${base}/:agentId/_transfer`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const agent = await loadOwned(req, repo);
    if (!mayShareAgents(req.user)) {
      throw new ServiceError('AGENT_SHARING_NOT_ALLOWED', 'You cannot hand this agent over');
    }
    const { ownerId } = transferSchema.parse(req.body || {});
    const owner = newOwnerOf(ownerId, { shared: agent.shares?.length > 0 });
    await giveToNewOwner(agent, owner, {
      by: 'owner',
      repository: repo,
      authorize: stored => {
        if (String(stored.ownerId) === String(req.user.id)) return;
        throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
      }
    });
    logAudit({
      req,
      action: 'update',
      resource: 'agent',
      resourceId: agent.id,
      summary: `Handed agent ${agent.id} over to a new owner`,
      details: { newOwnerId: owner.id }
    });
    res.status(204).end();
  });

  /**
   * The agent whose consent the caller may give or withdraw: the owner of a
   * personal agent, an admin for a provided one. Someone who sees the agent
   * otherwise gets 403 `AGENT_CONSENT_NOT_ALLOWED`; anyone else a 404.
   */
  async function loadForConsent(req, repo) {
    const { agentId } = req.params;
    if (!isAgentId(agentId)) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
    const agent = await repo.get(agentId);
    if (!agent) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
    const provided = isProvidedAgent(agent);
    if (provided && isAdmin(req.user)) return agent;
    const { permissions } = agentAccessFor(agent, req.user);
    if (!permissions.canView) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
    if (provided || !permissions.isOwner) {
      throw new ServiceError(
        'AGENT_CONSENT_NOT_ALLOWED',
        provided
          ? 'Only an administrator can let a provided agent run without approval'
          : 'Only the owner can let this agent run without approval'
      );
    }
    return agent;
  }

  /** Whether the caller may still give or withdraw the consent of the stored agent. */
  const consentAuthorizer = req => stored =>
    isProvidedAgent(stored) ? isAdmin(req.user) : String(stored.ownerId) === String(req.user.id);

  /**
   * @swagger
   * /api/agents/{agentId}/unattended-consent:
   *   put:
   *     summary: Let an agent run without approval when nobody is present
   *     description: |
   *       Without the consent, an unattended run of the agent (a scheduled run, a
   *       follow-up) that read content from outside waits for a person before a call that
   *       sends data out or deletes something. With it, such calls run. It covers the agent
   *       as it is now: when a tool, a connected system, skills, the fixed procedure or the
   *       identity changes, it no longer counts (`current: false`) and has to be given again.
   *       It never lowers an approval an administrator configured. Body (optional):
   *       `{ updatedAt }`, the `updatedAt` of the agent as the person reviewed it;
   *       `VERSION_CONFLICT` (409) when the agent changed since, so a confirmation covers
   *       only what was seen. A save that changes what the consent covers ends it. The
   *       owner of a personal agent, an admin for a provided one; others 403
   *       `AGENT_CONSENT_NOT_ALLOWED`. Answers `{ givenBy, givenAt, current }`.
   *     tags:
   *       - Agents
   *   delete:
   *     summary: Withdraw the consent; the next such call waits for a person again
   *     tags:
   *       - Agents
   */
  app.put(buildServerPath(`${base}/:agentId/unattended-consent`), ...idGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const agent = await loadForConsent(req, repo);
    const actor = { id: String(req.user.id), name: displayName(req.user) };
    const seen = typeof req.body?.updatedAt === 'string' ? req.body.updatedAt : null;
    const result = await repo.setConsent(agent.id, null, {
      authorize: consentAuthorizer(req),
      build: stored => {
        // The consent covers what the person reviewed, never a later change.
        if (seen !== null && String(stored.updatedAt) !== seen) {
          throw new ServiceError(
            'VERSION_CONFLICT',
            'The agent was changed since you looked at it. Review it and allow it again.'
          );
        }
        return consentRecord(stored, actor);
      }
    });
    if (!result) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
    logAudit({
      req,
      action: 'update',
      resource: 'agentConsent',
      resourceId: agent.id,
      summary: `Let agent ${agent.id} run without approval when nobody is present`
    });
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(consentView(result.agent));
  });

  app.delete(
    buildServerPath(`${base}/:agentId/unattended-consent`),
    ...idGate,
    async (req, res) => {
      const { repo } = requireAgents(req);
      const agent = await loadForConsent(req, repo);
      const result = await repo.setConsent(agent.id, null, {
        authorize: consentAuthorizer(req)
      });
      if (!result) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
      if (result.before) {
        logAudit({
          req,
          action: 'delete',
          resource: 'agentConsent',
          resourceId: agent.id,
          summary: `Withdrew the consent of agent ${agent.id} to run without approval`
        });
      }
      res.status(204).end();
    }
  );

  /**
   * @swagger
   * /api/agents/{agentId}/lessons:
   *   get:
   *     summary: The lessons the learning job found in the agent's runs
   *     description: >-
   *       Owner only; needs the feature `agentLearning`. Answers `{ items, nextCursor, learning, lastPassAt, lastOutcome }`: proposals first, then candidates still being counted, then approved and rejected lessons. Each item has `kind` (`instruction`, `memory`), `text`, `why`, `critical`, `status`, `seenInRuns` and `runsNeeded` (within `learning.windowDays`), `ownRuns` (links to the owner's own runs) and `othersRuns` (a count of runs of people the agent is shared with).
   *     tags:
   *       - Agents
   */
  const learningGate = [...idGate, requireFeature(AGENT_LEARNING_FEATURE)];

  app.get(buildServerPath(`${base}/:agentId/lessons`), ...learningGate, async (req, res) => {
    const { repo } = requireAgents(req);
    const agent = await loadOwned(req, repo);
    // The nightly job runs as the owner from this snapshot: keep it current.
    if (!agent.ownerPrincipal || ownerSnapshotNeedsRefresh(agent, req.user)) {
      await repo.refreshOwnerSnapshot(agent.id, userAppOwnerSnapshot(req.user));
    }
    const store = getAgentLessonStore();
    const [lessons, state] = await Promise.all([store.list(agent.id), store.getState(agent.id)]);
    const learning = learningOf(agent.content);
    const items = lessons
      .map(lesson => lessonView(lesson, learning))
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
  });

  /**
   * @swagger
   * /api/agents/{agentId}/lessons/_collect:
   *   post:
   *     summary: Look for lessons in the agent's runs now
   *     description: >-
   *       Owner only, with learning turned on (`learning.enabled`). Runs one pass of the learning job over the runs since the last pass, on the agent's model and the caller's quota, and answers `{ outcome, proposed, found, runs }`; `outcome` is `proposed`, `nothing_found` or `no_runs`. `LEARNING_BUSY` (409) while a pass runs; `LEARNING_NO_MODEL` (409) when no model the caller may use can run it.
   *     tags:
   *       - Agents
   */
  app.post(
    buildServerPath(`${base}/:agentId/lessons/_collect`),
    ...learningGate,
    async (req, res) => {
      const { repo } = requireAgents(req);
      const agent = await loadOwned(req, repo);
      if (!learningOf(agent.content).enabled) {
        throw new ServiceError('VALIDATION_FAILED', 'Turn learning on for this agent first');
      }
      await repo.refreshOwnerSnapshot(agent.id, userAppOwnerSnapshot(req.user));
      const result = await runLearningPass(agent, { user: req.user, trigger: 'owner' });
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(result);
    }
  );

  /**
   * @swagger
   * /api/agents/{agentId}/lessons/{lessonId}/_approve:
   *   post:
   *     summary: Approve a lesson
   *     description: >-
   *       Owner only. Body `text` (optional): the lesson as the owner edited it. An instruction is added to the agent's instructions as a new version; a memory entry to the owner's memory of the agent. Answers `{ lesson, agentVersion }`. `LESSON_NOT_FOUND` (404), `LESSON_DECIDED` (409), `LESSON_DOES_NOT_FIT` (400) when the instructions or the memory would get too long.
   *     tags:
   *       - Agents
   * /api/agents/{agentId}/lessons/{lessonId}/_reject:
   *   post:
   *     summary: Reject a lesson
   *     description: >-
   *       Owner only. The lesson is not proposed again unless it is seen in new runs as often as a new one must be. Answers `{ lesson }`.
   *     tags:
   *       - Agents
   */
  /**
   * @swagger
   * /api/agents/{agentId}/lessons/{lessonId}/_check:
   *   post:
   *     summary: Check a proposed lesson against the agent's earlier runs
   *     description: >-
   *       Owner only. Answers the requests of up to three of the owner's own runs the lesson came from again, once with the agent's instructions as they are and once with the lesson added, without tools, and lets a grader say which answer is better. Runs on the model of the learning job and the caller's quota. Answers `{ lesson }` with `lesson.check`: `status` (`done`, `not_possible` when no run can be answered again, `failed`), and when done `verdict` (`better`, `same`, `worse`), the counts and one `reason` per run. `LESSON_NOT_FOUND` (404), `LESSON_DECIDED` (409) when it is no proposal, `LEARNING_BUSY` (409) while it is checked, `LEARNING_NO_MODEL` (409).
   *     tags:
   *       - Agents
   */
  app.post(
    buildServerPath(`${base}/:agentId/lessons/:lessonId/_check`),
    ...learningGate,
    lessonCheckLimiter(configCache.getPlatform() || {}),
    async (req, res) => {
      const { repo } = requireAgents(req);
      const agent = await loadOwned(req, repo);
      if (!isLessonId(req.params.lessonId)) {
        throw new ServiceError('LESSON_NOT_FOUND', 'Lesson not found');
      }
      const lesson = await checkLesson(agent, req.params.lessonId, {
        user: req.user,
        trigger: 'owner'
      });
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({ lesson: lessonView(lesson, learningOf(agent.content)) });
    }
  );

  for (const decision of ['approve', 'reject']) {
    app.post(
      buildServerPath(`${base}/:agentId/lessons/:lessonId/_${decision}`),
      ...learningGate,
      async (req, res) => {
        const { repo, settings } = requireAgents(req);
        const agent = await loadOwned(req, repo);
        if (!isLessonId(req.params.lessonId)) {
          throw new ServiceError('LESSON_NOT_FOUND', 'Lesson not found');
        }
        const body = decision === 'approve' ? lessonApprovalSchema.parse(req.body || {}) : {};
        const result = await decideLesson(agent, req.params.lessonId, {
          decision,
          text: body.text,
          actor: { id: String(req.user.id), name: displayName(req.user) },
          repo,
          maxVersions: settings.maxVersions
        });
        logAudit({
          req,
          action: 'update',
          resource: 'agent',
          resourceId: agent.id,
          summary: `${decision === 'approve' ? 'Approved' : 'Rejected'} lesson ${result.lesson.id} of agent ${agent.id}`
        });
        res.setHeader('Cache-Control', 'private, no-store');
        res.json({
          lesson: lessonView(result.lesson, learningOf(result.agent.content)),
          ...(decision === 'approve' ? { agentVersion: result.agent.version } : {})
        });
      }
    );
  }
}
