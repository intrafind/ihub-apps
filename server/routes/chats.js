// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Chat routes — the durable-chat surface (#2304 §9).
 *
 *   GET    /api/chats            ?limit&cursor   the caller's chats, newest activity first
 *   GET    /api/chats/:chatId                    chat metadata + stored transcript (+ pending, maySteer)
 *   GET    /api/chats/:chatId/artifacts             what this chat's turns produced
 *   GET    /api/chats/:chatId/artifacts/:artifactId  the bytes of one of them (`?format=pdf`: an Office file as PDF)
 *   POST   /api/chats/:chatId/artifacts/zip          several (or all) of them as one ZIP
 *   GET    /api/chats/:chatId/usage                 the tokens this chat has used
 *   PATCH  /api/chats/:chatId    { title }       rename a chat
 *   PATCH  /api/chats/:chatId    { temporary: false }  keep a temporary chat
 *   DELETE /api/chats/:chatId                    erase a chat, its transcript and its runs
 *   POST   /api/chats/:chatId/messages           send a message and start its turn
 *
 * The turns themselves are written by `services/chat/chatMaterializer.js`.
 * This router lists, reads, renames and erases what that path stored, and
 * starts a turn (`POST /api/chats/:chatId/messages`, through
 * `services/chat/chatTurnJob.js`): that claims the chat, and the turn stores
 * its question and answer through the materializer, as the app chat POST does.
 *
 * Every chat is stored, but not every chat is kept: a **temporary** chat
 * (incognito, an anonymous visitor's, any chat on an installation without
 * chat history) is never listed. So the routes split:
 *
 *  - **The listing and the rename need a history** — `authenticatedOnly`, and
 *    503 `CHAT_PERSISTENCE_UNAVAILABLE` while the installation keeps none.
 *  - **One chat's transcript, artifacts and delete need only storage**, and
 *    take `authRequired`: an anonymous visitor reads, and deletes, the
 *    temporary chats of its guest identity (`chatOwner.js`) — reloading the
 *    page must not lose the conversation just because nobody signed in.
 *
 * And one deliberate difference from the sibling `routes/runs.js`:
 *
 *  - **404 for both unknown and not-yours.** Chat ids are client-minted and
 *    enumerable; a 403 on someone else's chat would turn every endpoint here
 *    into an existence oracle. `chatAccess.authorizeChat` collapses the two.
 *
 * No `@swagger` blocks: `routes/swagger.js` scans an explicit file list that
 * does not include this router (nor `runs.js`), so they would be inert.
 *
 * @module routes/chats
 */
import { authenticatedOnly, authRequired } from '../middleware/authRequired.js';
import { buildServerPath } from '../utils/basePath.js';
import { markSourceSeen } from '../services/notifications/notify.js';
import { assertValidId } from '../utils/pathSecurity.js';
import { buildContentDisposition } from '../utils/safeContentDisposition.js';
import configCache from '../configCache.js';
import { canUserAccessResource } from '../utils/authorization.js';
import { appAllowsUserProjects } from '../../shared/appProjects.js';
import {
  isStoreGrantedApp,
  isUnresolvedUserAppId,
  resolveAppForChat
} from '../services/userApps/resolveApp.js';
import runLog from '../services/loop/RunLog.js';
import { isAnonymousUser, resolvePrincipal } from '../services/loop/runIdentity.js';
import { authorizeChat } from '../services/chat/chatAccess.js';
import { resolveChatOwner } from '../services/chat/chatOwner.js';
import { getChatRepository, MAX_TITLE_LENGTH } from '../services/chat/ChatRepository.js';
import { chatModelOf, scheduleChatTitle } from '../services/chat/chatTitles.js';
import { getArtifactRepository } from '../services/artifacts/ArtifactRepository.js';
import { sendAsPdf } from '../services/pdfConversion/pdfConversion.js';
import { artifactPolicy, servedMediaType } from '../services/artifacts/artifactPolicy.js';
import { saveViewFile } from '../services/mcp/mcpAppFiles.js';
import { saveDiagramRevision } from '../services/artifacts/diagramRevisions.js';
import { resolveMcpApp } from './mcpAppRoutes.js';
import { recordUpload } from '../telemetry/metrics.js';
import { userLogFields } from '../telemetry/identity.js';
import { z } from 'zod';
import { zSafeId } from '../validators/common.js';
import { setUserFileContentType } from '../utils/activeContentHeaders.js';
import { sendWebSlidesAsPptx } from '../services/documents/webSlides/webSlidesExport.js';
import { sendArtifactsZip } from '../services/artifacts/artifactZip.js';
import { providerMarkingOfArtifact } from '../services/provenance/artifactProvenance.js';
import { requireEuAiActEnabled } from '../services/euAiAct/conformity.js';
import { ServiceError } from '../utils/ServiceError.js';
import { limitFrom } from '../utils/pagination.js';
import { backgroundMaxRunMs, delegatesOfChat } from '../services/delegation/chatDelegates.js';
import { usageOfChat } from '../services/chat/chatTokenUsage.js';
import { isBackgroundRunning, stopBackground } from '../services/delegation/background.js';
import { chatFilePolicy } from '../services/chatFiles/chatFilePolicy.js';
import { withUserFileLimit } from '../services/quota/quotaService.js';
import {
  isMultipartRequest,
  ingestRequestFile,
  parseChatFileMultipart
} from '../services/chatFiles/fileUploadRequest.js';
import {
  canKeepChatHistory,
  isChatHistoryConfigured,
  isChatStorageAvailable,
  resolveChatStorage
} from '../services/chat/chatPersistence.js';
import { abortChatRequest } from '../sse.js';
import { userAbortCause } from '../services/chat/abortCause.js';
import { cancelChatWorkflow } from '../tools/workflowRunner.js';
import { getWorkflowStateRepository } from '../services/workflow/WorkflowStateRepository.js';
import { deleteChatWithCascade } from '../services/chat/chatDeletion.js';
import {
  readEvidenceContent,
  readEvidenceRecord,
  sendEvidence
} from '../services/chat/evidenceRecord.js';
import {
  deliverResumedWorkflows,
  settleInterruptedChat,
  settleInterruptedChats
} from '../services/chat/chatRecovery.js';
import { SCHEDULED_TASK_ORIGIN } from '../services/scheduler/tasks/taskPolicy.js';
import { isProjectTestChat } from '../services/knowledge/projectTestScope.js';
import { getLocalizedError } from '../serverHelpers.js';
import { markRunChatSeen } from '../services/scheduler/tasks/taskService.js';
import { agentLabelsFor } from '../services/agents/agentResolution.js';
import { publicChatView } from '../services/chat/chatToolApproval.js';
import { chatDeletesAt, retentionForUser } from '../services/chat/chatRetention.js';
import { sendCreated, segment } from '../utils/created.js';
import { clientMessages } from '../services/loop/clientProjection.js';
import { chatPendingView } from '../services/chat/chatSteering.js';
import { cancelChatEvent, eventsOfChat } from '../services/chat/chatEvents.js';
import { chatAuthRequired } from '../middleware/authRequired.js';
import { aiAcknowledgementRequired } from '../middleware/aiAcknowledgementRequired.js';
import validate from '../validators/validate.js';
import { chatMessageSchema } from '../validators/index.js';
import ChatService from '../services/chat/ChatService.js';
import { principalRefOf, refusalError } from '../services/chat/chatTurnStart.js';
import { startChatTurn, stopChatJob } from '../services/chat/chatTurnJob.js';
import { CHAT_BUSY, chatActiveRun } from '../services/chat/chatRunClaim.js';
import { assertNoPendingApproval, sendSteer } from '../services/loop/steerMessage.js';
import { authorizeRun } from '../services/loop/runAccess.js';
import { humanEventRequestSchema } from '../services/loop/contracts/interaction.js';
import { createRunSteerLimiter } from '../middleware/rateLimiting.js';
import { openChatPostStream } from '../sse.js';
import { settleChatClarifications, wantsEventStream } from './chat/sessionRoutes.js';
import config from '../config.js';
import logger from '../utils/logger.js';

const COMPONENT = 'ChatRoutes';

/**
 * `POST /api/chats/{chatId}/artifacts`: a file an MCP App view saved. `source`
 * names the view (the app, the tool and the call that rendered it); `content`
 * is the item of its `ui/download-file` request, an MCP embedded resource.
 */
const viewFileBodySchema = z.object({
  source: z.object({
    type: z.literal('mcp-app'),
    appId: zSafeId.min(1).max(128),
    toolId: zSafeId.min(1).max(200),
    callId: z.string().min(1).max(200)
  }),
  content: z.object({
    type: z.string().min(1).max(40),
    resource: z
      .object({
        uri: z.string().max(2048),
        mimeType: z.string().max(200).optional(),
        text: z.string().optional(),
        blob: z.string().optional()
      })
      .optional()
  })
});

/**
 * `POST /api/chats/{chatId}/artifacts/{artifactId}/_revise`: a draw.io diagram
 * edited in the draw.io editor, as the editor saved it.
 */
const diagramRevisionBodySchema = z.object({ text: z.string().min(1) }).strict();

/**
 * `POST /api/chats/{chatId}/messages` as a turn request (`TurnRequest` of
 * `services/chat/chatTurnStart.js`): the one new message and the setup of the
 * turn. What the body leaves out stays `undefined`: the chat's stored setup
 * fills it in.
 *
 * @param {import('express').Request} req
 * @returns {import('../services/chat/chatTurnStart.js').TurnRequest}
 */
export function messageTurnRequestOf(req) {
  const { chatId } = req.params;
  const body = req.body;
  const message = body.message;
  const messageId = typeof message?.messageId === 'string' ? message.messageId : null;
  return {
    chatId,
    appId: body.appId,
    principalRef: principalRefOf(req.user),
    messageId,
    message,
    clientHistory: 0,
    modelId: body.modelId,
    style: body.style,
    outputFormat: body.outputFormat,
    sendChatHistory: body.sendChatHistory,
    thinkingEnabled: body.thinkingEnabled,
    thinkingLevel: body.thinkingLevel,
    thinkingThoughts: body.thinkingThoughts,
    enabledTools: body.enabledTools,
    websearchEnabled: body.websearchEnabled,
    subAgentsEnabled: body.subAgentsEnabled,
    imageAspectRatio: body.imageAspectRatio,
    imageQuality: body.imageQuality,
    integrationScopes: body.integrationScopes,
    integrationSearches: body.integrationSearches,
    language: body.language || req.headers['accept-language']?.split(',')[0],
    clientTimezone: body.clientTimezone || null,
    toolApprovalCapable: body.toolApprovalCapable,
    guardrailConfirmation: body.guardrailConfirmation,
    failoverFrom: body.failoverFrom,
    failoverAlways: body.failoverAlways,
    clearanceOverride: body.clearanceOverride,
    origin: 'person',
    bypassAppPrompts: body.bypassAppPrompts,
    requestedSkills: body.requestedSkills,
    documentIds: body.documentIds,
    replaceFromMessageId: body.replaceFromMessageId,
    ephemeral: body.ephemeral,
    mcpAppContext: body.mcpAppContext,
    voiceMode: body.voiceMode,
    ...(body.goal ? { goal: body.goal } : {}),
    projectId: body.projectId,
    projects: body.projects,
    testProjectId: body.testProjectId,
    client: {
      sessionId: req.headers['x-session-id'],
      userAgent: req.headers['user-agent'],
      ip: req.ip,
      url: req.originalUrl || req.baseUrl || req.url || ''
    }
  };
}

/** What a message handed to a running answer may carry: its text and ids. */
const STEER_MESSAGE_KEYS = new Set(['role', 'content', 'messageId']);

/**
 * What else the body of such a post may carry: the route's own fields and the
 * sender's locale. Anything else (documents, skills, an MCP app's context,
 * projects, a model or another turn setting) belongs to a turn of its own,
 * which a running answer cannot take: dropping it would accept the message
 * without what came with it.
 */
const STEER_BODY_KEYS = new Set(['appId', 'message', 'onBusy', 'clientTimezone', 'language']);

/** Whether a field of a body or a message is unset. */
const isUnset = value => value === undefined || value === null;

/** Whether a message is text only, with nothing else, so a running answer can read it. */
function isTextOnly(body) {
  const message = body.message;
  if (typeof message?.content !== 'string' || !message.content.trim()) return false;
  return (
    Object.entries(body).every(([key, value]) => STEER_BODY_KEYS.has(key) || isUnset(value)) &&
    Object.entries(message).every(([key, value]) => STEER_MESSAGE_KEYS.has(key) || isUnset(value))
  );
}

/**
 * Hand the message of a post to a busy chat to its running answer (`onBusy`
 * `steer` or `queue`): the steer of `POST /api/runs/{runId}/human-events`, to
 * the run the chat's claim names. Nothing starts and nothing is claimed.
 *
 * @param {import('express').Request} req
 * @param {ServiceError} busy - The `CHAT_BUSY` of the turn start
 * @param {'steer'|'queue'} onBusy
 * @param {Object} options
 * @param {() => Promise<void>} options.count - Count the message against the limit on
 *   messages into running answers; rejects with `RATE_LIMITED` over it
 * @returns {Promise<{runId: string, id: string, effect: string}>}
 * @throws {ServiceError} `busy` itself when the answer cannot take the message;
 *   `RUN_NOT_ACTIVE` while it waits for an approval; a validation error for a message
 *   longer than a steer may be; `RATE_LIMITED` over the limit
 */
async function sendToRunningAnswer(req, busy, onBusy, { count }) {
  const runId = busy.details?.runId;
  if (typeof runId !== 'string' || !isTextOnly(req.body)) throw busy;
  const { content, messageId } = req.body.message;
  const mode = onBusy === 'queue' ? 'afterwards' : 'steer';
  const parsed = humanEventRequestSchema.safeParse({
    kind: 'steer',
    message: content,
    mode,
    ...(typeof messageId === 'string' ? { messageId } : {})
  });
  if (!parsed.success) throw parsed.error;
  // The chat's owner is its run's owner; a run without a record yet (a stored
  // run that waits for its place) has no answer to read the message.
  const auth = await authorizeRun(runId, req.user, { intent: 'steer' });
  if (!auth.ok) throw busy;
  // Refused before it is counted: a message no answer may take while it waits
  // for an approval uses up nothing.
  await assertNoPendingApproval(runId);
  // Counted as a message into a running answer (429 over the limit), also one
  // the answer ends before taking (`CHAT_BUSY` below).
  await count();
  const sent = await sendSteer(runId, {
    auth,
    user: req.user,
    message: parsed.data.message,
    messageId: parsed.data.messageId,
    mode,
    // A message no answer took is refused (`CHAT_BUSY`), so it is not recorded.
    recordUnrouted: false
  });
  // No answer runs any more that could read it: the chat is still busy.
  if (!sent.id) throw busy;
  return { runId, id: sent.id, effect: sent.effect };
}

/**
 * The app gate of the message route reads the app from the body: the chat
 * route checks it from its path (`chatAuthRequired`).
 */
function appFromBody(req, _res, next) {
  const appId = typeof req.body?.appId === 'string' ? req.body.appId : '';
  req.params = { ...req.params, appId };
  next();
}

/**
 * How much of a submitted title survives to normalization. The global body
 * limit is megabytes and the repository normalizes by collapsing whitespace
 * with a regex over the whole string, so an unbounded title is cheap CPU for
 * the caller and expensive for the server. A window several times the stored
 * cap leaves the collapse room to still fill 200 characters.
 */
const TITLE_INPUT_WINDOW = MAX_TITLE_LENGTH * 4;

/**
 * A 404 for a missing (or, for a chat, someone else's) resource.
 *
 * @param {string} resource - Name for the message ("Chat", "File", ...).
 * @returns {ServiceError}
 */
function notFound(resource) {
  return new ServiceError('NOT_FOUND', `${resource} not found`);
}

/**
 * The refusal when durable chats are unavailable. 503 rather than 404: the
 * routes exist, they just cannot serve anything until storage and the feature
 * flag agree, and a retry may well succeed. The client hides the history UI
 * when it sees `CHAT_PERSISTENCE_UNAVAILABLE`.
 *
 * @returns {ServiceError}
 */
function persistenceUnavailable() {
  return new ServiceError('CHAT_PERSISTENCE_UNAVAILABLE', 'Chat persistence is unavailable');
}

/**
 * The caller's own retention, for the deletion date their chats show; null
 * when it cannot be worked out, so a chat then shows none.
 */
function callerRetention(user) {
  try {
    return retentionForUser(user);
  } catch (error) {
    logger.warn("Could not work out the caller's retention", {
      component: 'ChatRoutes',
      error: error?.name
    });
    return null;
  }
}

/**
 * The repository to serve this request from; throws the 503 when there is
 * none. Both halves are checked: the policy answers "should we", the
 * repository answers "can we" — a provider that came up without a document or
 * lock facet is configured-but-unusable.
 *
 * @param {Object} [options]
 * @param {boolean} [options.history=false] - The route serves the history (the
 *   listing, a rename, keeping a chat), not just one stored chat: it also
 *   needs the installation to keep one.
 * @returns {import('../services/chat/ChatRepository.js').ChatRepository}
 * @throws {ServiceError} `CHAT_PERSISTENCE_UNAVAILABLE` (503).
 */
function requireRepository({ history = false } = {}) {
  const repository = getChatRepository();
  const configured = history
    ? isChatHistoryConfigured(configCache.getFeatures(), configCache.getPlatform() || {})
    : isChatStorageAvailable();
  if (!configured || !repository.isAvailable()) throw persistenceUnavailable();
  return repository;
}

/**
 * The caller's owner id, in the identity mode configured right now.
 *
 * Listing can only ever find chats written under the current mode. Reading
 * one is mode-agnostic — `authorizeChat` resolves the caller in the mode
 * recorded on the chat — but there is no index that spans modes, so chats
 * written before an admin changed `platform.runLog.identityMode` drop out of
 * the sidebar while remaining readable by id. That is the documented cost of
 * changing the mode on a live installation.
 *
 * @param {Object} user - `req.user`; guaranteed non-anonymous by
 *   `authenticatedOnly`.
 * @returns {Promise<string>} Owner id to scope the listing by.
 */
async function resolveOwnerId(user) {
  const principal = await resolvePrincipal(user, { mode: runLog.identityMode() });
  return principal.id;
}

/**
 * Download name of a chat's artifact archive: its title, made file-safe.
 *
 * Cut by code point and with lone surrogates replaced by `_`: half an emoji
 * is no character of its own (`buildContentDisposition` would put U+FFFD in
 * its place).
 *
 * @param {Object|null} chat
 * @returns {string}
 */
function zipNameFor(chat) {
  const title = typeof chat?.title === 'string' ? chat.title : '';
  const cleaned = title
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '_')
    .replaceAll(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
  const base = Array.from(cleaned)
    .slice(0, 80)
    .join('')
    .replaceAll(/^[.\s]+|[.\s]+$/g, '');
  return `${base || 'chat'} - artifacts.zip`;
}

/**
 * Authorize a chat for this caller and require that it exists.
 *
 * `authorizeChat` deliberately reports an absent chat as authorized — the
 * write path calls it before creating one. Every route here addresses an
 * existing chat, so absent is 404.
 *
 * @param {string} chatId - Chat id from the path.
 * @param {Object} user - `req.user`.
 * @param {import('../services/chat/ChatRepository.js').ChatRepository} repository - Repository.
 * @param {'read'|'write'} [intent='read'] - What the caller is about to do.
 *   The governance bypass covers reads only, so a rename or a delete of someone
 *   else's chat is refused for everyone.
 * @returns {Promise<{chat: Object, viaGovernance: boolean, viaProject: boolean, nonOwner: boolean}|null>}
 *   The chat and how it was authorized, or null once a 404 is due. `nonOwner`
 *   is set for every read that does not rest on ownership (governance, a
 *   project member's, or one granted by an agent's chat access), so the
 *   owner's side effects can be skipped.
 */
async function loadOwnedChat(chatId, user, repository, intent = 'read') {
  const auth = await authorizeChat(chatId, user, { repository, intent });
  if (!auth.ok || !auth.chat) return null;
  const viaGovernance = auth.viaGovernance === true;
  const viaProject = auth.viaProject === true;
  // A user named in the chat access of an agent's own identity reads its chats, as nobody's owner.
  const viaAgentAccess = auth.viaAgentAccess === true;
  return {
    chat: auth.chat,
    viaGovernance,
    viaProject,
    nonOwner: viaGovernance || viaProject || viaAgentAccess
  };
}

/**
 * The app whose settings apply to a chat (its upload policy, whether it takes
 * projects), or null when there is none for this caller.
 *
 * A published app applies to every caller, as before: these routes act on the
 * caller's own chat and have never checked the app's group permission. An app
 * that is not published applies only to a content admin whose groups grant it,
 * the one who can try it in the chat (`configCache.getAppForRequest`); for
 * anyone else it is no app, as an unknown id is.
 *
 * A personal app (feature `userApps`) is the exception to "no app is fine":
 * its id never falls back to the platform's defaults. The caller gets the app
 * as the chat runs it for them, or the request is refused. Otherwise an app
 * whose owner switched uploads off would take files, and a person who lost
 * access but still holds a chat could keep uploading into it.
 *
 * @param {string|null|undefined} appId - The chat's app
 * @param {import('express').Request} req - The request (`req.user`)
 * @returns {Promise<{app: Object|null, personal: boolean}>}
 * @throws {ServiceError} `NOT_FOUND` for a personal app the caller cannot use.
 */
async function appOfChat(appId, req) {
  if (!appId) return { app: null, personal: false };
  const found = await resolveAppForChat(appId, req.user, { req });
  if (isUnresolvedUserAppId(appId, found)) throw new ServiceError('NOT_FOUND', 'App not found');
  const app = found?.app || null;
  if (!app) return { app: null, personal: false };
  if (isStoreGrantedApp(found)) return { app, personal: true };
  if (app.enabled === false && !canUserAccessResource(req.user, 'apps', app.id)) {
    return { app: null, personal: false };
  }
  return { app, personal: false };
}

/**
 * Refuse adding `added` projects to a chat unless the caller may use every one
 * of them, user projects are switched on and the chat's app takes them.
 *
 * @param {import('express').Request} req - The request (`req.user`).
 * @param {Object} chat - The chat the projects are attached to.
 * @param {string[]} added - Project ids not attached yet.
 * @param {Object} deps - Lazily imported project modules and the feature flag.
 * @returns {Promise<void>}
 * @throws {ServiceError} `USER_PROJECTS_DISABLED`, `APP_PROJECTS_DISABLED` or `NOT_FOUND`.
 */
async function assertMayAttach(
  req,
  chat,
  added,
  { access, loadProjectFor, projects, userProjectsConfigured }
) {
  if (!userProjectsConfigured) {
    throw new ServiceError('USER_PROJECTS_DISABLED', 'User projects are switched off');
  }
  // The chat's app decides too: one that takes no personal projects gets
  // none attached here either, as with a message (`resolveChatProjects`).
  // A personal app takes them while the administrator lets personal apps use
  // projects (`features` from the ceiling), and one the caller cannot use is
  // refused inside `appOfChat`.
  const { app } = await appOfChat(chat.appId, req);
  if (app && !appAllowsUserProjects(app)) {
    throw new ServiceError('APP_PROJECTS_DISABLED', 'This app takes no projects');
  }
  access.ensurePrincipal(req);
  const context = access.callerContext(req.user);
  const loaded = await Promise.all(
    added.map(id => loadProjectFor(req.user, id, { repository: projects }))
  );
  if (
    loaded.some(
      ({ project }) => !project || !access.permissionsFor(project, req.user, context).canUse
    )
  ) {
    throw notFound('Project');
  }
}

/**
 * Set the projects attached to a chat (`attachedProjectIds`): the projects the
 * chat's questions can draw on besides its own container. Taking one away is
 * always possible; adding one needs the right to use it, like attaching it
 * with a message does (`resolveChatProjects`). Throws the refusal when the
 * request cannot go on.
 */
async function setChatAttachedProjects(req, repository, chat) {
  const [
    { attachedProjectsSchema, describeIssues },
    { getProjectRepository },
    { loadProjectFor },
    access,
    { isUserProjectsConfigured },
    { MAX_ATTACHED }
  ] = await Promise.all([
    import('../validators/projectSchema.js'),
    import('../services/projects/ProjectRepository.js'),
    import('../services/projects/projectLoader.js'),
    import('../middleware/projectAccess.js'),
    import('../services/projects/projectSettings.js'),
    import('../services/knowledge/chatProjects.js')
  ]);
  const parsed = attachedProjectsSchema.safeParse({
    attachedProjectIds: req.body.attachedProjectIds
  });
  if (!parsed.success) {
    throw new ServiceError('BAD_REQUEST', `Invalid request: ${describeIssues(parsed.error)}`);
  }
  const wanted = [...new Set(parsed.data.attachedProjectIds)];
  const stored = Array.isArray(chat.attachedProjectIds) ? chat.attachedProjectIds : [];
  const added = wanted.filter(id => !stored.includes(id) && id !== chat.projectId);
  if (added.length > 0) {
    await assertMayAttach(req, chat, added, {
      access,
      loadProjectFor,
      projects: getProjectRepository(),
      userProjectsConfigured: isUserProjectsConfigured(configCache.getFeatures())
    });
  }
  if (wanted.length > MAX_ATTACHED) {
    throw new ServiceError(
      'BAD_REQUEST',
      `A chat may have at most ${MAX_ATTACHED} projects attached`
    );
  }
  const { chat: updated } = await repository.setAttachedProjects(chat.id, wanted, MAX_ATTACHED);
  if (!updated) {
    throw notFound('Chat');
  }
  return updated;
}

/**
 * Register the `/api/chats` endpoints.
 *
 * Call it next to `registerRunRoutes(app)` in `server/server.js`; the paths
 * are built with `buildServerPath` so a subpath deployment works unchanged.
 *
 * @param {import('express').Application} app - Express application.
 * @param {Object} [deps] - Collaborators (tests)
 * @param {{limit?: number, windowMs?: number}} [deps.steerRateLimit] - The limit on messages
 *   handed to running answers
 * @returns {void}
 */
export default function registerChatRoutes(app, deps = {}) {
  // A message a busy chat hands on to its running answer counts as a steer
  // (`onBusy`), in the budget of `POST /api/runs/{runId}/human-events`, also
  // one the answer ended before taking. A message that starts a turn, one the
  // route refuses first (more than text, a stored run that waits for its
  // place, an answer that waits for an approval) does not count.
  const busyMessageLimiter = createRunSteerLimiter(deps.steerRateLimit, { counts: () => true });
  const countBusyMessage = (req, res) =>
    new Promise((resolve, reject) => {
      busyMessageLimiter(req, res, error => (error ? reject(error) : resolve()));
    });
  const turnDeps = {
    chatService: deps.chatService || new ChatService(),
    getLocalizedError: deps.getLocalizedError || getLocalizedError,
    timeoutMs: deps.DEFAULT_TIMEOUT ?? config.REQUEST_TIMEOUT
  };
  app.get(buildServerPath('/api/chats'), authenticatedOnly, async (req, res) => {
    const repository = requireRepository({ history: true });
    const ownerId = await resolveOwnerId(req.user);
    // The chat documents go out as stored, plus `activeRun`: the run a chat
    // has and where it stands, read from its run claim and its job
    // (`chatActiveRun`), so it is never a stored field. App name, colour and
    // icon are joined on the client from the apps list it already holds, so
    // this endpoint stays independent of app configuration. An agent is in no
    // such list, so its chats carry its name, icon and colour in `agent`.
    const { items, nextCursor } = await repository.listChats(ownerId, {
      limit: req.query.limit,
      cursor: typeof req.query.cursor === 'string' ? req.query.cursor : null
    });
    // A chat still marked running whose run died with its process is
    // closed out here, so the list does not show it running forever.
    // A paused turn's stored tool transcript stays on the server (#2945).
    const settled = await settleInterruptedChats(items, { repository, runLog });
    // The run a chat has and where it stands, from its run claim and its job.
    const active = await Promise.all(settled.map(chat => chatActiveRun(chat)));
    // When the age rule deletes each chat, decided here from the caller's
    // retention (their groups) so the list does not have to know the rules.
    const retention = callerRetention(req.user);
    const agents = await agentLabelsFor(settled, req.user);
    res.json({
      items: settled.map((chat, index) => ({
        ...publicChatView(chat),
        ...(agents.has(chat.appId)
          ? { agent: { ...chat.agent, id: chat.appId, ...agents.get(chat.appId) } }
          : {}),
        activeRun: active[index],
        deletesAt: chatDeletesAt(chat, retention)
      })),
      nextCursor
    });
  });

  app.get(buildServerPath('/api/chats/:chatId'), authRequired, async (req, res) => {
    const { chatId } = req.params;
    assertValidId(chatId, 'chat');
    const repository = requireRepository();
    const access = await loadOwnedChat(chatId, req.user, repository, 'read');
    if (!access) throw notFound('Chat');
    const { nonOwner } = access;
    // Before the transcript is read, so an interrupted turn's closing answer
    // is part of it — and the client does not re-attach to a dead run.
    const chat = await settleInterruptedChat(access.chat, { repository, runLog });
    let stored = await repository.getMessages(chatId);
    // A workflow its chat was left waiting on may have been continued since.
    if (await deliverResumedWorkflows(chat, stored.messages, { repository, runLog })) {
      stored = await repository.getMessages(chatId);
    }
    // Opening a chat is what "seen" means — for its owner. Only write when
    // the flag is actually set: the clear is a locked read-modify-write, and
    // a plain read should not contend with a turn that is producing into
    // this chat. A governance or project member reading someone else's chat
    // clears nothing: the owner has not seen the answer, and another's read
    // should not tell them they have.
    const seen = chat.hasUnseenActivity && !nonOwner ? await repository.clearUnseen(chatId) : null;
    // Its notifications too (an answer, a follow-up, a notice); not awaited.
    if (!nonOwner) void markSourceSeen(req.user?.id, { type: 'chat', id: chatId });
    // A scheduled run's chat, opened by its owner, is also the end of that
    // run's notification on the Tasks page.
    if (!nonOwner && chat.origin?.createdVia === SCHEDULED_TASK_ORIGIN) {
      markRunChatSeen(chat);
      // That run's notification in the notification center, not the task's others.
      if (typeof chat.origin.taskId === 'string') {
        void markSourceSeen(
          req.user?.id,
          { type: 'task', id: chat.origin.taskId },
          {},
          { chatId: String(chatId) }
        );
      }
    }
    // `messages` is the array, not the stored envelope — a hydrating client
    // should not have to reach through `messages.messages`. The document's
    // schema version rides alongside it so a future migration is visible.
    // What waits for the running answer, and whether this reader may send
    // more: for whoever may read the chat, with the actions for its owner only.
    // Without the feature `steering` neither field is sent.
    const steering = await chatPendingView(chat, { owner: !nonOwner });
    // The deletion date is the owner's: another reader's retention is not
    // what applies to this chat, so they get none.
    const view = publicChatView(seen || chat);
    res.json({
      chat: {
        ...view,
        deletesAt: nonOwner ? null : chatDeletesAt(view, callerRetention(req.user))
      },
      messages: clientMessages(stored.messages),
      version: stored.version,
      ...(steering || {})
    });
  });

  app.get(buildServerPath('/api/chats/:chatId/artifacts'), authRequired, async (req, res) => {
    const { chatId } = req.params;
    assertValidId(chatId, 'chat');
    const repository = requireRepository();
    const access = await loadOwnedChat(chatId, req.user, repository, 'read');
    if (!access) throw notFound('Chat');
    // Descriptors, never payloads: this is the index of what the
    // conversation produced, and the bytes are a separate request per entry.
    // The listing walks the artifact keys rather than the transcript, so it
    // also sees one whose descriptor never landed on a message.
    const items = await getArtifactRepository().list(repository.artifactScope(chatId));
    res.json({ items });
  });

  /**
   * @swagger
   * /api/chats/{chatId}/usage:
   *   get:
   *     summary: Get the tokens and tool calls a chat has used
   *     description: >-
   *       Input and output tokens of every model call made for the chat, and its tool calls: in all, for its answers
   *       with their tool rounds, for the calls iHub makes beside them (titles, summaries, checks)
   *       and for its sub-agents. Authorized like the chat itself.
   *     tags:
   *       - Chats
   *     parameters:
   *       - in: path
   *         name: chatId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: >-
   *           `{ inputTokens, outputTokens, toolCalls, answers, helpers, subAgents: { inputTokens,
   *           outputTokens, toolCalls, count } }`
   *       404:
   *         description: Chat not found
   */
  app.get(buildServerPath('/api/chats/:chatId/usage'), authRequired, async (req, res) => {
    const { chatId } = req.params;
    assertValidId(chatId, 'chat');
    const repository = requireRepository();
    const access = await loadOwnedChat(chatId, req.user, repository, 'read');
    if (!access) throw notFound('Chat');
    res.json(await usageOfChat(access.chat, { repository }));
  });

  // The sub-agents this chat started (`delegate`), newest first: their task,
  // state, report and open questions, read from their hidden chats. Authorized
  // like the chat itself. `{ items, nextCursor }` with `limit` and `cursor`. A
  // background sub-agent that runs offers `actions: ['cancel']` to the owner.
  app.get(buildServerPath('/api/chats/:chatId/delegates'), authRequired, async (req, res) => {
    const { chatId } = req.params;
    assertValidId(chatId, 'chat');
    const repository = requireRepository();
    const access = await loadOwnedChat(chatId, req.user, repository, 'read');
    if (!access) throw notFound('Chat');
    const limit = limitFrom(req.query.limit, { fallback: 50, max: 100 });
    res.json(
      await delegatesOfChat(access.chat, {
        repository,
        runLog,
        limit,
        cursor: req.query.cursor,
        owner: access.nonOwner !== true,
        isRunning: isBackgroundRunning,
        maxRunMs: backgroundMaxRunMs(req.user)
      })
    );
  });

  /**
   * @swagger
   * /api/chats/{chatId}/delegates/{runId}/_cancel:
   *   post:
   *     summary: Stop a sub-agent that works in the background
   *     description: >-
   *       Stops a sub-agent of the chat that continues in the background after the answer that
   *       started it. It brings no report back. Only the chat's owner may stop it.
   *     tags:
   *       - Chats
   *     parameters:
   *       - in: path
   *         name: chatId
   *         required: true
   *         schema:
   *           type: string
   *       - in: path
   *         name: runId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       204:
   *         description: Stopped
   *       404:
   *         description: Chat not found, or no sub-agent of the chat works in the background under this id
   */
  app.post(
    buildServerPath('/api/chats/:chatId/delegates/:runId/_cancel'),
    authRequired,
    async (req, res) => {
      const { chatId, runId } = req.params;
      assertValidId(chatId, 'chat');
      assertValidId(runId, 'run');
      const repository = requireRepository();
      const access = await loadOwnedChat(chatId, req.user, repository, 'write');
      if (!access || access.nonOwner) throw notFound('Chat');
      if (!(await stopBackground(chatId, runId))) throw notFound('Sub-agent');
      res.status(204).end();
    }
  );

  /**
   * @swagger
   * /api/chats/{chatId}/events:
   *   get:
   *     summary: List the events that wait for a chat
   *     description: >-
   *       The events of the chat, oldest first: the messages its owner sent into a running
   *       answer, the follow-ups the chat scheduled and the notices it sent. They are stored,
   *       so a restart of the server does not lose them. Authorized like the chat itself; a
   *       waiting follow-up offers `actions: ['cancel']` to the chat's owner only.
   *     tags:
   *       - Chats
   *     parameters:
   *       - in: path
   *         name: chatId
   *         required: true
   *         schema:
   *           type: string
   *       - in: query
   *         name: state
   *         schema:
   *           type: string
   *           enum: [pending, claimed, consumed, cancelled]
   *       - in: query
   *         name: limit
   *         schema:
   *           type: integer
   *       - in: query
   *         name: cursor
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: '`{ items, nextCursor }`'
   *       400:
   *         description: Unknown state
   *       404:
   *         description: Chat not found
   */
  app.get(buildServerPath('/api/chats/:chatId/events'), authRequired, async (req, res) => {
    const { chatId } = req.params;
    assertValidId(chatId, 'chat');
    const repository = requireRepository();
    const access = await loadOwnedChat(chatId, req.user, repository, 'read');
    if (!access) throw notFound('Chat');
    const state = typeof req.query.state === 'string' ? req.query.state : undefined;
    const limit = limitFrom(req.query.limit, { fallback: 50, max: 200 });
    res.json(
      await eventsOfChat(chatId, {
        state,
        limit,
        cursor: req.query.cursor,
        owner: access.nonOwner !== true
      })
    );
  });

  /**
   * @swagger
   * /api/chats/{chatId}/events/{eventId}:
   *   delete:
   *     summary: Cancel an event that waits for a chat
   *     description: >-
   *       Removes a message the owner sent into a running answer before the answer reads it.
   *       Of a removal and a read exactly one wins. Only the chat's owner may cancel.
   *     tags:
   *       - Chats
   *     parameters:
   *       - in: path
   *         name: chatId
   *         required: true
   *         schema:
   *           type: string
   *       - in: path
   *         name: eventId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       204:
   *         description: Cancelled; it will not be read
   *       404:
   *         description: Chat or event not found
   *       409:
   *         description: '`STEER_ALREADY_APPLIED`: the answer already read it or sent it as the next turn'
   */
  app.delete(
    buildServerPath('/api/chats/:chatId/events/:eventId'),
    authRequired,
    async (req, res) => {
      const { chatId, eventId } = req.params;
      assertValidId(chatId, 'chat');
      assertValidId(eventId, 'event');
      const repository = requireRepository();
      const access = await loadOwnedChat(chatId, req.user, repository, 'write');
      if (!access || access.nonOwner) throw notFound('Chat');
      await cancelChatEvent(chatId, eventId);
      res.status(204).end();
    }
  );

  // Several artifacts as one ZIP: `{ artifactIds?: string[] }`, every one of
  // the chat's when omitted. A POST because the selection can be long; it
  // changes nothing. Authorized exactly like the single-artifact read below.
  app.post(buildServerPath('/api/chats/:chatId/artifacts/zip'), authRequired, async (req, res) => {
    const { chatId } = req.params;
    assertValidId(chatId, 'chat');
    const repository = requireRepository();
    const access = await loadOwnedChat(chatId, req.user, repository, 'read');
    if (!access) throw notFound('Chat');
    const scope = repository.artifactScope(chatId);
    const artifacts = getArtifactRepository();
    // Once the archive has started streaming, a failure reaches the global
    // handler with the headers sent, which closes the connection.
    return await sendArtifactsZip(res, {
      repository: artifacts,
      scope,
      descriptors: await artifacts.list(scope),
      artifactIds: req.body?.artifactIds,
      archiveName: zipNameFor(access.chat)
    });
  });

  // A file an MCP App view in this chat saved (`ui/download-file`): stored as an
  // artifact of the answer that rendered the view. Only the chat's owner, only
  // for a view of a tool the app still offers. Answers `201` with the
  // descriptor and the artifact's URL.
  app.post(
    buildServerPath('/api/chats/:chatId/artifacts'),
    authRequired,
    validate({ body: viewFileBodySchema }),
    async (req, res) => {
      const { chatId } = req.params;
      assertValidId(chatId, 'chat');
      const repository = requireRepository();
      const access = await loadOwnedChat(chatId, req.user, repository, 'write');
      if (!access || access.nonOwner) throw notFound('Chat');
      const { appId, toolId, callId } = req.body.source;
      // The grant that counts is the chat's own app: another app offering the
      // same tool does not let a view write into this chat.
      if (access.chat.appId && access.chat.appId !== appId) throw notFound('MCP App view');
      const { tool, serverId, user } = await resolveMcpApp(req, appId, toolId);
      const toolName = tool._mcp.originalName;
      const descriptor = await saveViewFile({
        repository,
        chatId,
        view: { callId, toolId },
        tool: { serverId, toolName },
        content: req.body.content,
        policy: artifactPolicy(),
        count: (outcome, bytes) => recordUpload('mcp_app_view', outcome, bytes)
      });
      // The specification asks hosts to log what a view does; ids and the
      // type only, never the file's name or content.
      logger.info('MCP App view saved a file', {
        component: 'McpApps',
        appId,
        viaToolId: toolId,
        serverId,
        kind: descriptor.kind,
        mimeType: descriptor.mimeType,
        bytes: descriptor.bytes,
        ...userLogFields(user.id)
      });
      return sendCreated(
        res,
        `/api/chats/${segment(chatId)}/artifacts/${segment(descriptor.id)}`,
        descriptor
      );
    }
  );

  /**
   * @swagger
   * /api/chats/{chatId}/artifacts/{artifactId}/_revise:
   *   post:
   *     summary: Save an edited draw.io diagram as a new version of a chat file
   *     description: >-
   *       Edit in draw.io. `text` is the diagram as the draw.io editor saved it (`<mxfile>` XML).
   *       The original file stays; the edit is stored as a new file (`name v2.drawio`, then v3, …)
   *       on the same answer, right after the original's last version, with
   *       `origin: { type: 'edited', from }`. Only the chat's owner, only for a `.drawio` file,
   *       only while artifacts and the draw.io editor (`artifacts.diagramEditor`) are on.
   *     tags: [Chats]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [text]
   *             properties:
   *               text: { type: string }
   *     responses:
   *       201: { description: The new version's artifact descriptor; `Location` is its URL }
   *       400: { description: Empty or not a draw.io diagram (BAD_REQUEST, VALIDATION_FAILED) }
   *       403: { description: Artifacts or the draw.io editor are turned off (FORBIDDEN) }
   *       404: { description: No such chat or file (NOT_FOUND) }
   *       409: { description: The answer holds the most edited files it may (CONFLICT) }
   *       413: { description: Larger than `artifacts.maxBytes` (PAYLOAD_TOO_LARGE) }
   *       415: { description: The file is not a draw.io diagram (UNSUPPORTED_MEDIA_TYPE) }
   */
  app.post(
    buildServerPath('/api/chats/:chatId/artifacts/:artifactId/_revise'),
    authRequired,
    validate({ body: diagramRevisionBodySchema }),
    async (req, res) => {
      const { chatId, artifactId } = req.params;
      assertValidId(chatId, 'chat');
      assertValidId(artifactId, 'artifact');
      const repository = requireRepository();
      const access = await loadOwnedChat(chatId, req.user, repository, 'write');
      if (!access || access.nonOwner) throw notFound('Chat');
      const descriptor = await saveDiagramRevision({
        repository,
        chatId,
        artifactId,
        text: req.body.text,
        policy: artifactPolicy(),
        count: (outcome, bytes) => recordUpload('diagram_edit', outcome, bytes)
      });
      // Ids and the size only, never the file's name or content.
      logger.info('Edited diagram saved', {
        component: COMPONENT,
        chatId,
        fromArtifactId: artifactId,
        artifactId: descriptor.id,
        bytes: descriptor.bytes,
        ...userLogFields(req.user?.id)
      });
      return sendCreated(
        res,
        `/api/chats/${segment(chatId)}/artifacts/${segment(descriptor.id)}`,
        descriptor
      );
    }
  );

  /**
   * @swagger
   * /api/chats/{chatId}/artifacts/{artifactId}:
   *   get:
   *     summary: Download a file a chat produced
   *     description: >-
   *       The stored bytes. With `format=pptx` a web deck (`.slides`, made by
   *       `create_web_slides`) is returned as a PowerPoint file on its document template. With
   *       `format=pdf` a Word file or presentation is returned as PDF, where a PDF conversion
   *       service is connected.
   *     tags: [Chats]
   *     parameters:
   *       - { in: query, name: format, schema: { type: string, enum: [pptx, pdf] } }
   *     responses:
   *       200: { description: The file }
   *       400: { description: "`format=pptx` for a file that is not a web deck (BAD_REQUEST)" }
   *       404: { description: No such chat or file (NOT_FOUND) }
   *       415: { description: "`format=pdf` for a type that is not converted (UNSUPPORTED_MEDIA_TYPE)" }
   *       503: { description: The document service is busy (SERVICE_UNAVAILABLE) }
   */
  app.get(
    buildServerPath('/api/chats/:chatId/artifacts/:artifactId'),
    authRequired,
    async (req, res) => {
      const { chatId, artifactId } = req.params;
      assertValidId(chatId, 'chat');
      assertValidId(artifactId, 'artifact');
      const repository = requireRepository();
      // The artifact is authorized through the chat that owns it, exactly
      // like the transcript that names it: an artifact id is minted
      // server-side and is never a capability on its own.
      const access = await loadOwnedChat(chatId, req.user, repository, 'read');
      if (!access) throw notFound('Chat');
      const artifact = await getArtifactRepository().get(
        repository.artifactScope(chatId),
        artifactId
      );
      if (!artifact) throw notFound('Artifact');
      if (req.query.format === 'pptx') return await sendWebSlidesAsPptx(res, artifact);
      if (req.query.format === 'pdf') return await sendAsPdf(req, res, artifact);
      // Already the bytes: the store keeps payloads raw, so serving one is a
      // read and a write, with no decode in between.
      const body = artifact.data;
      // An artifact document is written once and never modified, and its id
      // is a fresh uuid, so the bytes behind this URL cannot change.
      // `private` because the response is owner-scoped and a shared cache
      // holding it would serve one user's content to another.
      // A source file goes out as `text/plain` (see `servedMediaType`).
      res.setHeader('Content-Type', servedMediaType(artifact.mimeType));
      res.setHeader('Content-Length', String(body.length));
      res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
      // Nothing here is a document to open in the browser's context; the
      // client renders it from a blob it fetched itself.
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.send(body);
    }
  );

  /**
   * @swagger
   * /api/chats/{chatId}/artifacts/{artifactId}/provenance:
   *   get:
   *     summary: What the provider embedded in a generated image
   *     description: >-
   *       The provider marking recorded for a stored image (EU AI Act Art. 50(2)): the result of
   *       reading its C2PA Content Credentials when it was generated. `valid` means the
   *       signature and the binding to the file hold, never that the signer is trusted
   *       (`trust` is always `not-evaluated`). Authorized through the chat, like the bytes.
   *     tags: [Chats]
   *     responses:
   *       200:
   *         description: >-
   *           `{ outputId, createdAt?, providerMarking: { c2pa: { present, status, valid, issuer,
   *           digitalSourceType, claimGenerator, signedAt, trust }, xmp: { digitalSourceType },
   *           declared } }`
   *       403: { description: The EU AI Act features are switched off (FEATURE_DISABLED) }
   *       404: { description: No such chat or artifact, not an image, or no record was kept (NOT_FOUND) }
   */
  app.get(
    buildServerPath('/api/chats/:chatId/artifacts/:artifactId/provenance'),
    authRequired,
    requireEuAiActEnabled('provenance'),
    async (req, res) => {
      const { chatId, artifactId } = req.params;
      assertValidId(chatId, 'chat');
      assertValidId(artifactId, 'artifact');
      const repository = requireRepository();
      // Authorized through the chat that owns the artifact, like its bytes.
      const access = await loadOwnedChat(chatId, req.user, repository, 'read');
      if (!access) throw notFound('Chat');
      const artifact = await getArtifactRepository().get(
        repository.artifactScope(chatId),
        artifactId
      );
      if (!artifact) throw notFound('Artifact');
      res.setHeader('Cache-Control', 'private, no-store');
      return res.json(await providerMarkingOfArtifact(artifact));
    }
  );

  /**
   * Authorize an evidence read: the chat's owner only. Governance reads through
   * `/api/admin/chats/...` (audited), a project member and a share recipient
   * never (#3687).
   *
   * @param {import('express').Request} req
   * @returns {Promise<string>} The chat id.
   */
  async function ownEvidenceChat(req) {
    const { chatId } = req.params;
    assertValidId(chatId, 'chat');
    const repository = requireRepository();
    // A guest's chat keeps no evidence; the anonymous principal reads none.
    if (isAnonymousUser(req.user)) throw notFound('Chat');
    // The owner only, as for a write: governance reads the evidence on the audited admin routes.
    const access = await loadOwnedChat(chatId, req.user, repository, 'write');
    if (!access) throw notFound('Chat');
    return chatId;
  }

  /**
   * @swagger
   * /api/chats/{chatId}/evidence/{messageId}:
   *   get:
   *     summary: The evidence record of an answer
   *     description: >-
   *       What went into and came out of every model call and tool call of the turn that
   *       produced the answer. Content is referenced as `sha256:<hex>` and read through
   *       `/api/chats/{chatId}/evidence/{messageId}/content/{sha256}`. The chat's owner only;
   *       the `ETag` is the etag of the stored record. See docs/chat-evidence.md.
   *     tags: [Chats]
   *     parameters:
   *       - { in: path, name: chatId, required: true, schema: { type: string } }
   *       - { in: path, name: messageId, required: true, schema: { type: string } }
   *     responses:
   *       200: { description: The evidence record }
   *       404:
   *         description: >-
   *           No such chat, or not the caller's (NOT_FOUND); no record was kept for the answer,
   *           or the record is switched off (EVIDENCE_NOT_RECORDED)
   *       503: { description: Chat storage is unavailable (CHAT_PERSISTENCE_UNAVAILABLE) }
   */
  app.get(
    buildServerPath('/api/chats/:chatId/evidence/:messageId'),
    authRequired,
    async (req, res) => {
      const chatId = await ownEvidenceChat(req);
      assertValidId(req.params.messageId, 'message');
      const doc = await readEvidenceRecord({
        kind: 'chat',
        id: chatId,
        messageId: req.params.messageId
      });
      sendEvidence(res, doc);
    }
  );

  /**
   * @swagger
   * /api/chats/{chatId}/evidence/{messageId}/content/{sha256}:
   *   get:
   *     summary: One piece of content an evidence record refers to
   *     description: >-
   *       The canonical JSON of a system prompt, message, tool definition, tool argument or
   *       tool result, as named `sha256:<hex>` in the answer's evidence record. Its SHA-256 is
   *       the name and the `ETag`. The chat's owner only.
   *     tags: [Chats]
   *     parameters:
   *       - { in: path, name: chatId, required: true, schema: { type: string } }
   *       - { in: path, name: messageId, required: true, schema: { type: string } }
   *       - { in: path, name: sha256, required: true, schema: { type: string, pattern: '^[a-f0-9]{64}$' } }
   *     responses:
   *       200: { description: The content, application/json }
   *       400: { description: Not a lower-case hex SHA-256 (BAD_REQUEST) }
   *       404:
   *         description: >-
   *           No such chat, or not the caller's (NOT_FOUND); no record for the answer, the record
   *           does not name the content, or the record is switched off (EVIDENCE_NOT_RECORDED)
   */
  app.get(
    buildServerPath('/api/chats/:chatId/evidence/:messageId/content/:sha256'),
    authRequired,
    async (req, res) => {
      const chatId = await ownEvidenceChat(req);
      assertValidId(req.params.messageId, 'message');
      const content = await readEvidenceContent({
        kind: 'chat',
        id: chatId,
        messageId: req.params.messageId,
        sha256: req.params.sha256
      });
      sendEvidence(res, content);
    }
  );

  app.post(buildServerPath('/api/chats/:chatId/files'), authRequired, async (req, res) => {
    const { chatId } = req.params;
    assertValidId(chatId, 'chat');
    const repository = requireRepository();
    const fileStore = repository.fileStore();
    if (!fileStore.isAvailable()) {
      throw persistenceUnavailable();
    }

    const auth = await authorizeChat(chatId, req.user, { repository, intent: 'write' });
    if (!auth.ok) throw notFound('Chat');

    const owner = await resolveChatOwner(req.user, {
      mode: auth.chat?.identityMode || runLog.identityMode()
    });
    if (!owner) {
      throw new ServiceError('CHAT_OWNER_REQUIRED', 'This chat has no owner to be stored under');
    }

    const basePolicy = chatFilePolicy();
    if (!basePolicy.enabled) {
      throw new ServiceError('UPLOADS_DISABLED', 'Chat file uploads are disabled');
    }

    if (isMultipartRequest(req)) {
      await parseChatFileMultipart(req, res, basePolicy.maxFileBytes);
    }

    // A chat that exists keeps its app: the app decides the storage policy, so a
    // request must not be able to pick a looser one for somebody's chat.
    const requestedAppId =
      auth.chat?.appId || (typeof req.body?.appId === 'string' && req.body.appId) || null;
    const { app: chatApp, personal } = await appOfChat(requestedAppId, req);
    // A personal app says itself whether it takes files ("Users can attach
    // files", as far as the installation and its owner allow it).
    if (personal && chatApp.upload?.enabled !== true) {
      throw new ServiceError('UPLOADS_DISABLED', 'Chat file uploads are disabled');
    }
    // The user's own file storage limit (group/user `usageLimits`).
    const policy = withUserFileLimit(chatFilePolicy(chatApp), req.user);
    if (!policy.enabled) {
      throw new ServiceError('UPLOADS_DISABLED', 'Chat file uploads are disabled');
    }

    // Ensure the chat document exists if the user pre-uploads a file in the
    // composer before sending the first message.
    if (!auth.chat) {
      const storage = resolveChatStorage({
        features: configCache.getFeatures(),
        platformConfig: configCache.getPlatform(),
        user: req.user,
        ephemeral: req.body?.ephemeral === true || req.body?.ephemeral === 'true'
      });
      await repository.ensureChat({
        chatId,
        ownerId: owner.id,
        identityMode: owner.mode,
        appId: requestedAppId,
        origin: { createdVia: 'ui' },
        temporary: storage.temporary
      });
    }

    const descriptor = await ingestRequestFile({
      req,
      scope: repository.fileScope(chatId),
      ownerId: owner.id,
      appConfig: chatApp,
      policy,
      store: fileStore,
      user: req.user,
      // A user's upload is what the chat's evidence counts against (#3687).
      countEvidence: true
    });
    return sendCreated(
      res,
      `/api/chats/${segment(chatId)}/files/${segment(descriptor.id)}`,
      descriptor
    );
  });

  app.get(buildServerPath('/api/chats/:chatId/files'), authRequired, async (req, res) => {
    const { chatId } = req.params;
    assertValidId(chatId, 'chat');
    const repository = requireRepository();
    const access = await loadOwnedChat(chatId, req.user, repository, 'read');
    if (!access) throw notFound('Chat');
    const items = await repository.fileStore().list(repository.fileScope(chatId));
    return res.json({ items });
  });

  app.get(buildServerPath('/api/chats/:chatId/files/:fileId'), authRequired, async (req, res) => {
    const { chatId, fileId } = req.params;
    assertValidId(chatId, 'chat');
    assertValidId(fileId, 'file');
    const repository = requireRepository();
    const access = await loadOwnedChat(chatId, req.user, repository, 'read');
    if (!access) throw notFound('Chat');

    const scope = repository.fileScope(chatId);
    const fileStore = repository.fileStore();
    if (req.query.format === 'text') {
      const textFile = await fileStore.getText(scope, fileId);
      if (!textFile) throw notFound('File');
      if (req.query.raw === '1' || req.query.raw === 'true') {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        // Served as text/plain with nosniff: never interpreted as HTML.
        // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
        return res.send(textFile.text);
      }
      return res.json(textFile);
    }

    const original = await fileStore.getOriginal(scope, fileId);
    if (!original) throw notFound('File');
    if (original.discarded) {
      throw new ServiceError(
        'ORIGINAL_DISCARDED',
        'The original file is no longer available; extracted text is still stored',
        {
          details: original.originalDeletedAt
            ? { originalDeletedAt: original.originalDeletedAt }
            : undefined
        }
      );
    }

    if (req.query.format === 'pdf') return await sendAsPdf(req, res, original);

    const body = original.data;
    const download = req.query.download === '1' || req.query.download === 'true';
    // The original is what the user uploaded, under the type they declared: an
    // HTML or SVG file must not run when this URL is opened on its own.
    setUserFileContentType(res, servedMediaType(original.mimeType));
    res.setHeader('Content-Length', String(body.length));
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader(
      'Content-Disposition',
      download ? buildContentDisposition(original.name) : 'inline'
    );
    return res.send(body);
  });

  app.delete(
    buildServerPath('/api/chats/:chatId/files/:fileId'),
    authRequired,
    async (req, res) => {
      const { chatId, fileId } = req.params;
      assertValidId(chatId, 'chat');
      assertValidId(fileId, 'file');
      const repository = requireRepository();
      const access = await loadOwnedChat(chatId, req.user, repository, 'write');
      if (!access) throw notFound('Chat');

      const scope = repository.fileScope(chatId);
      const fileStore = repository.fileStore();
      if (req.query.onlyOriginal === '1' || req.query.onlyOriginal === 'true') {
        const updated = await fileStore.discardOriginal(scope, fileId, {
          reason: 'user_deleted'
        });
        if (!updated) throw notFound('File');
        return res.json(updated);
      }

      const deleted = await fileStore.delete(scope, fileId);
      if (!deleted) throw notFound('File');
      return res.status(204).end();
    }
  );

  app.patch(buildServerPath('/api/chats/:chatId'), authenticatedOnly, async (req, res) => {
    const { chatId } = req.params;
    assertValidId(chatId, 'chat');
    const title = req.body?.title;
    if (req.body && Object.hasOwn(req.body, 'projectId')) {
      // A chat belongs to a project from its first turn on (`projectId` of
      // the chat request); it is never moved into or out of one afterwards.
      throw new ServiceError('BAD_REQUEST', 'A chat cannot be moved into or out of a project');
    }
    const hasAttached = req.body && Object.hasOwn(req.body, 'attachedProjectIds');
    const keep = req.body?.temporary === false;
    if (typeof title !== 'string' && !hasAttached && !keep) {
      throw new ServiceError('BAD_REQUEST', 'title is required and must be a string');
    }
    if (req.body && Object.hasOwn(req.body, 'temporary') && !keep) {
      // There is no way back into temporary: a kept chat that should not be
      // kept is deleted, and a conversation that should be is a new chat.
      throw new ServiceError('BAD_REQUEST', 'temporary can only be set to false');
    }
    if (keep && hasAttached) {
      // Keeping writes the chat before the attached projects are even
      // checked, so a change refused after it would leave the request failed
      // but the chat kept. Two requests make each step all-or-nothing.
      throw new ServiceError(
        'BAD_REQUEST',
        'Keep the chat and change its projects in separate requests'
      );
    }
    // Only keeping needs a history to keep the chat in. A temporary chat —
    // every chat while the history is off — can still be renamed and given
    // attached projects.
    const repository = requireRepository({ history: keep });
    const access = await loadOwnedChat(chatId, req.user, repository, 'write');
    if (!access) throw notFound('Chat');
    let chat = access.chat;
    // The scratch chat of a project test (#3309) is never kept: it may have
    // answered from a project that is disabled, and would continue in the
    // history without it.
    if (keep && isProjectTestChat(chat)) {
      throw new ServiceError(
        'PROJECT_TEST_CHAT_NOT_KEEPABLE',
        await getLocalizedError(
          'projectTestChatNotKeepable',
          {},
          req.headers['accept-language']?.split(',')[0]
        )
      );
    }
    if (keep && chat.temporary === true) {
      // `authenticatedOnly` already keeps guests out; the policy is asked
      // anyway so the one rule for "who has a history" stays in one place.
      if (!canKeepChatHistory(req.user)) throw notFound('Chat');
      chat = await repository.keepChat(chatId);
      if (!chat) throw notFound('Chat');
      // The chat was temporary, so no title was written for it; now that it
      // is in the history it gets the one, in the background.
      scheduleChatTitle({
        repository,
        chatId,
        user: req.user,
        chatModel: chatModelOf(chat),
        appId: chat.appId,
        language: req.headers['accept-language']?.split(',')[0],
        contentLevel: chat.sensitivity?.level ?? null
      });
      // A temporary chat ran with its project's knowledge but was left off
      // the project's page; kept, it belongs there like any chat.
      if (chat.projectId) {
        const { recordChatInProject } = await import('../services/knowledge/chatProjects.js');
        await recordChatInProject(chat.projectId, chatId, {
          ownerId: chat.ownerId,
          private: chat.projectPrivate === true
        }).catch(() => {
          /* the project may be gone; the chat is kept either way */
        });
      }
    }
    if (hasAttached) {
      chat = await setChatAttachedProjects(req, repository, chat);
    }
    if (typeof title === 'string') {
      // The repository caps and marks the title as user-set so no later turn
      // derives over it; an empty title clears that mark instead.
      chat = await repository.renameChat(chatId, title.slice(0, TITLE_INPUT_WINDOW));
      if (!chat) throw notFound('Chat');
    }
    res.json(publicChatView(chat));
  });

  app.delete(buildServerPath('/api/chats/:chatId'), authRequired, async (req, res) => {
    const { chatId } = req.params;
    assertValidId(chatId, 'chat');
    const repository = requireRepository();
    const access = await loadOwnedChat(chatId, req.user, repository, 'write');
    if (!access) throw notFound('Chat');
    // Stop the turn before erasing what records it. The sidebar deletes
    // without stopping first, so a generating chat left the model call
    // running and billing — and its next `runLog.append` re-created the very
    // stream the cascade below had just deleted, because appending to an
    // unknown stream creates it. What survived was an event stream carrying
    // the conversation with no run summary to find it by, reaped only by the
    // ledger's own age sweep. The same pair `POST /api/runs/:id/stop` uses,
    // and cluster-aware for the same reason: the turn may be producing on
    // another worker.
    if (access.chat?.status === 'running' || access.chat?.activeRunId) {
      abortChatRequest(
        chatId,
        await userAbortCause('chat_deleted', req.user, {
          mode:
            access.chat?.identityMode ||
            (access.chat?.activeRunId &&
              runLog.getRunMeta(access.chat.activeRunId)?.identityMode) ||
            runLog.identityMode(),
          ownerId: access.chat?.ownerId,
          via: 'DELETE /api/chats/:chatId',
          related: access.chat?.activeRunId ? { runId: access.chat.activeRunId } : undefined
        })
      );
      await cancelChatWorkflow(chatId);
    }
    // A chat turn's job that waits for its place ends with the chat.
    await stopChatJob(chatId, { code: 'CHAT_DELETED' });
    await deleteChatWithCascade(repository, chatId, {
      deleteRun: runId => runLog.deleteRun(runId),
      removeWorkflowState: runId => getWorkflowStateRepository().remove(runId),
      component: COMPONENT
    });
    // The chat is gone, so its project's marker has nothing to list; the
    // listing would prune it on its next read, the cascade does it now.
    if (access.chat?.projectId) {
      const { getProjectService } = await import('../services/projects/ProjectService.js');
      await getProjectService()
        .detachChat(access.chat.projectId, chatId)
        .catch(() => {
          /* the project may already be gone */
        });
    }
    // True even when a concurrent delete won the race: the postcondition the
    // caller asked for — this chat no longer exists — holds either way.
    res.status(204).end();
  });

  /**
   * @swagger
   * /chats/{chatId}/messages:
   *   post:
   *     summary: Send a message to a chat
   *     description: |
   *       Sends one new message to a chat and starts its turn (#3777, #2712). With
   *       `platform.runs.chatJobs` on, the turn of a kept chat is a stored run that outlives
   *       this request; otherwise (and always for a temporary, guest or anonymous chat) it is
   *       an in-memory run of the server process that took the request. The route exists in
   *       both positions of the switch.
   *
   *       A chat has one run at a time: a message while an answer is still being written, or
   *       while a stored run waits for its place, answers `409 CHAT_BUSY`, unless `onBusy`
   *       says what to do instead:
   *
   *       - `steer`: the message goes into the running answer and is read at its next step
   *         (as `POST /api/runs/{runId}/human-events` with `kind: 'steer'`). 202 with the
   *         run and the message's `id`; no run starts.
   *       - `queue`: the message is held and sent as the next message once the answer has
   *         ended (`mode: 'afterwards'`). 202 with the run and the message's `id`; it is in
   *         the chat's `pending[]` until then and can be removed with
   *         `DELETE /api/runs/{runId}/human-events/{id}`.
   *       - `supersede`: the running answer is stopped, and this message's turn starts once
   *         it has ended. Of two messages that supersede at the same moment one starts its
   *         turn; the other answers `CHAT_BUSY`.
   *
   *       Only a message of text goes into a running answer: one with files, pictures or
   *       other parts, or a body with more than `appId`, `message`, `onBusy`,
   *       `clientTimezone` and `language` (documents, skills, projects, a model or another
   *       turn setting), answers `CHAT_BUSY` for `steer` and `queue`. The app chat POST
   *       (`/apps/{appId}/chat/{chatId}`) keeps its contract: it stops the running answer
   *       and starts its turn.
   *
   *       With `Accept: text/event-stream` a stored run that this server process could not
   *       take at once (no place is free, or another process took it) is answered with the
   *       202 JSON body as well; its frames come over the chat's stream.
   *     tags:
   *       - Chat
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - in: path
   *         name: chatId
   *         required: true
   *         schema:
   *           type: string
   *         description: The chat id (a new chat starts with its first message)
   *       - in: header
   *         name: Accept
   *         required: false
   *         schema:
   *           type: string
   *           example: application/json
   *         description: >-
   *           `application/json` (or nothing) answers 202 at once; `text/event-stream` streams
   *           the turn on this response, with the turn's run as `turnRunId` on the first frame.
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             allOf:
   *               - $ref: '#/components/schemas/ChatRequest'
   *               - type: object
   *                 required: [appId, message]
   *                 properties:
   *                   appId:
   *                     type: string
   *                     description: The app the turn runs
   *                   message:
   *                     $ref: '#/components/schemas/ChatMessage'
   *                   clientTimezone:
   *                     type: string
   *                     description: The sender's IANA time zone (for scheduling tools)
   *                     example: Europe/Berlin
   *                   onBusy:
   *                     type: string
   *                     enum: [steer, queue, supersede]
   *                     description: >-
   *                       What to do when the chat has a run; without it a busy chat answers
   *                       409 `CHAT_BUSY`
   *           example:
   *             appId: chat
   *             message:
   *               role: user
   *               content: "What is the capital of France?"
   *     responses:
   *       202:
   *         description: >-
   *           The turn was accepted and runs; its frames are told on the chat's stream
   *           (`GET /api/apps/{appId}/chat/{chatId}`). `Location` is the run. A stored run that
   *           waits for its place is told as `run/queued` there first. With `onBusy` `steer` or
   *           `queue` on a busy chat: the running answer took the message; `runId` is that
   *           answer's run, `id` the message's, and `effect` says where it went
   *           (`steer_queued`, `steer_relayed`).
   *         headers:
   *           Location:
   *             schema:
   *               type: string
   *             description: /api/runs/{runId}
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 runId:
   *                   type: string
   *                 id:
   *                   type: string
   *                   description: The message the running answer took (`onBusy` `steer` or `queue`)
   *                 effect:
   *                   type: string
   *                   description: Where it went (`onBusy` `steer` or `queue`)
   *       200:
   *         description: >-
   *           `text/event-stream` (when asked for and the turn runs in this server process):
   *           the turn's frames (see docs/streaming-events.md). JSON: the message mentioned a
   *           workflow, which took it.
   *       400:
   *         description: Invalid body (`VALIDATION_FAILED`) or message (`BAD_REQUEST`)
   *       401:
   *         description: Authentication required
   *       403:
   *         description: The app, the model or an integration scope may not be used
   *       404:
   *         description: Not the caller's chat, or the app does not exist
   *       409:
   *         description: >-
   *           `CHAT_BUSY`: an answer is still being written in this chat (`details.runId`
   *           names its run), and `onBusy` was not given, or the answer could not take the
   *           message (it carries more than text, or no answer is running to read it), or a
   *           supersede did not get the chat. `RUN_NOT_ACTIVE`: `onBusy` `steer` or `queue`
   *           while the answer waits for an approval.
   *       428:
   *         description: The AI-use acknowledgement is missing (`AI_ACKNOWLEDGEMENT_REQUIRED`)
   *       429:
   *         description: >-
   *           `RUN_QUEUE_FULL`: the caller has as many runs waiting and running as allowed
   *           (only when `platform.runs.chatJobs` is on, for a stored run). `RATE_LIMITED`:
   *           more than 30 messages in a minute handed to running answers (`onBusy` `steer`
   *           or `queue` on a busy chat; counted with the steer events of
   *           `POST /api/runs/{runId}/human-events`), also one the answer ended before
   *           taking it. A message that starts a turn, or that is refused with
   *           `RUN_NOT_ACTIVE` or for carrying more than text, does not count.
   *       503:
   *         description: '`CHAT_STORAGE_UNAVAILABLE`: chats cannot be stored right now'
   */
  app.post(
    buildServerPath('/api/chats/:chatId/messages'),
    appFromBody,
    chatAuthRequired,
    aiAcknowledgementRequired,
    validate(chatMessageSchema),
    async (req, res) => {
      const { chatId } = req.params;
      const { onBusy } = req.body;
      const stream = wantsEventStream(req);
      const sink = stream
        ? { open: turn => openChatPostStream({ req, res, ...turn, announceRun: true }) }
        : null;
      let started;
      try {
        started = await startChatTurn(messageTurnRequestOf(req), {
          user: req.user,
          appMemoKey: req,
          ...turnDeps,
          settleClarifications: settleChatClarifications,
          sink,
          onBusy
        });
      } catch (error) {
        // A busy chat: the running answer takes the message, when that was asked.
        if (error?.code !== CHAT_BUSY || (onBusy !== 'steer' && onBusy !== 'queue')) throw error;
        const sent = await sendToRunningAnswer(req, error, onBusy, {
          count: () => countBusyMessage(req, res)
        });
        return res
          .status(202)
          .location(buildServerPath(`/api/runs/${encodeURIComponent(sent.runId)}`))
          .json({ runId: sent.runId, id: sent.id, effect: sent.effect });
      }
      if (started.refusal) throw refusalError(started.refusal);
      // An `@workflow` mention: the workflow took the message and runs on the chat's stream.
      if (started.answer) return res.json(started.answer);
      const accepted = () =>
        res
          .status(202)
          .location(buildServerPath(`/api/runs/${encodeURIComponent(started.runId)}`))
          .json({ runId: started.runId });
      if (!stream || !started.done) {
        // The turn goes on without this request; what becomes of it is told on
        // the chat's stream and in the run.
        started.done?.catch(error =>
          logger.warn('A chat turn accepted with 202 failed', {
            component: COMPONENT,
            chatId,
            runId: started.runId,
            error: error.code || error.message
          })
        );
        return accepted();
      }
      const outcome = await started.done;
      if (outcome.status === 'refused' && !outcome.told) throw refusalError(outcome.refusal);
      if (!res.headersSent) accepted();
    }
  );
}
