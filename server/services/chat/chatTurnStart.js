// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The start of a chat turn, without an HTTP request.
 *
 * A turn is described by a {@link TurnRequest}: plain data that names the
 * chat, the app, who sends the message, and everything the sender chose for
 * this turn. The chat route (`routes/chat/sessionRoutes.js`) builds one from
 * its request; nothing in this module reads a request or writes a response.
 *
 * {@link prepareTurn} does everything that can refuse the turn before
 * anything is told to its reader: it checks who is asking, reads the uploads,
 * assembles the history and what the turn stores. It answers with a
 * {@link PreparedTurn}, with a refusal, or with the answer of a workflow the
 * message was handed to. A refusal is a value: the status and the registry
 * code the caller answers with.
 *
 * {@link runPreparedTurn} runs a prepared turn: it opens the caller's stream
 * (the commit point), builds the model request, uses up the approval or the
 * connect the message answers, runs the turn through `ChatService.runTurn`,
 * and lets go of the chat however the turn ended. Where the turn is told is
 * the caller's {@link TurnSink}.
 *
 * The steps of both run in a fixed order ({@link PREPARE_STEPS},
 * {@link RUN_STEPS}). The order is behaviour: a request that is wrong in two
 * ways is refused for the first, and a step that changes something (a
 * clarification is settled, an upload is stored) has done so when a later
 * step refuses.
 *
 * @module services/chat/chatTurnStart
 */
import { cancelFollowUpsForTurn } from '../followups/followUps.js';
import configCache from '../../configCache.js';
import { tellReviewersOfRequest } from '../routing/reviewerAudience.js';
import { resolveChatProjects } from '../knowledge/chatProjects.js';
import {
  checkProjectTestChat,
  projectTestOrigin,
  resolveProjectTestScope
} from '../knowledge/projectTestScope.js';
import { isPriorAnswer } from '../loop/contextTracker.js';
import defaultLlmClient, { isLLMError } from '../loop/LLMClient.js';
import { dropRun } from '../loop/partialRunState.js';
import { logInteraction, trackSession } from '../../utils.js';
import { RunStreamEmitter, buildEnvelope } from '../loop/RunStream.js';
import runLog, { newRunId, isValidRunId } from '../loop/RunLog.js';
import { isAnonymousUser } from '../loop/runIdentity.js';
import { getIntegrationConnectionService } from '../integrations/auth/IntegrationConnectionService.js';
import { resolveChatScopes, resolveChatSearches } from '../integrations/scopes/index.js';
import { appendMcpAppContext, renderMcpAppContext } from '../mcp/mcpAppContext.js';
import {
  startAgentProcedure,
  startWorkflowFromForm,
  tryHandleMentionWorkflow
} from '../workflow/mentionWorkflow.js';
import { candidateModels, observeSensitivity } from '../routing/observeTurn.js';
import { failoverModeFor, failoverNeeds, mayTakeOver } from '../routing/failover.js';
import { CLEARANCE_REFUSAL, enforceManualPick } from '../routing/enforceTurn.js';
import {
  frozenContentOf,
  bindFileVersions,
  getRoutingReviewService,
  publicReviewOf,
  REVIEW_STATUSES
} from '../routing/RoutingReviewService.js';
import { routingModeFor } from '../routing/routingPolicy.js';
import { recordRoutingAssessment, recordRoutingReview } from '../../telemetry/metrics.js';
import { logAudit } from '../AuditLogService.js';
import {
  checkStoredRoute,
  judgeChatTurn,
  lastRoutedModelOf,
  routeChatTurn,
  routerAvailability
} from '../routing/routeTurn.js';
import { isRouterId, ROUTER_ID } from '../../../shared/routing/levels.js';
import { hydrateHistoryForPrompt, prepareTurnFiles } from '../chatFiles/ChatFileService.js';
import { SSE_V2_EVENTS } from '../../../shared/runEvents.js';
import { KNOWLEDGE_REFRESH_PHASE } from '../../../shared/run/knowledgeRefresh.js';
import { sourceText } from '../../../shared/promptContext.js';
import { clearChatDurable, hasChatClient, locateChatClient, markChatDurable } from '../../sse.js';
import { codeOfStatus, toErrorResponse } from '../../utils/errorResponse.js';
import logger from '../../utils/logger.js';
import { findByIdCaseInsensitive } from '../../utils/resourceLookup.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { authorizeChat } from './chatAccess.js';
import { prepareConnectResume } from './chatConnectResume.js';
import { guestIdOf, guestOwnerId, isNewGuest, resolveChatOwner } from './chatOwner.js';
import { resolveChatStorage } from './chatPersistence.js';
import {
  getChatRepository,
  isPersistableChatId,
  normalizeChatSettings,
  chatTurnSettings,
  normalizeChatVariables
} from './ChatRepository.js';
import { chatApprovalState, prepareChatApproval } from './chatToolApproval.js';
import { closeSteering, dropSteers, steerMessage } from '../loop/steering.js';
import {
  isUnresolvedUserAppId,
  noteUserAppRun,
  resolveAppForChat
} from '../userApps/resolveApp.js';
import { emitFailedRun } from './failedRun.js';
import { assembleTurn } from '../run/assemble/fromApp.js';
import { requestRunContext, wokenRunContext } from '../run/principalResolver.js';
import { chatOnRunService, turnRunSpec } from '../run/RunService.js';
import { isVoiceTurn, VOICE_INPUT_MODE } from './voiceMode.js';
import { getChatRunClaims, isClaimableChatId } from './chatRunClaim.js';
import { afterAttentionOf } from '../run/needsAttention.js';
import { runAgentOf } from '../agents/consent.js';
import { goalOf, goalSeam, runGoalCheck } from '../agents/goalCheck.js';
import { pauseRefusal } from '../agents/agentPause.js';
import { continuationDecider } from '../agents/goalContinuation.js';
import { endQuestion } from '../agents/endQuestion.js';
import { finishRunSeam } from '../agents/finishRunSeam.js';
import { todoSeam } from '../agents/todoList.js';
import { GOAL_CONTINUE_EVENT_TYPE, GOAL_RUNS_FEATURE } from '../../../shared/goalRuns.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import { precheckChatMessage, storableOverrides } from '../guardrails/chatPrecheck.js';
import { holdTurnPrecheck } from '../guardrails/turnPrechecks.js';
import { holdChatLevel } from '../routing/chatLevels.js';

const COMPONENT = 'chatTurnStart';

/**
 * Who a turn is for, as plain data: no permissions, no groups, no secret.
 *
 * @typedef {Object} PrincipalRef
 * @property {'user'|'guest'} type - `guest` for an anonymous caller.
 * @property {string|null} id - The user id; for a guest the owner id its chats
 *   are stored under (`guest-<hash>`), or null when it has no guest identity.
 */

/**
 * What a caller's connection said about itself. A caller without a connection
 * leaves it out.
 *
 * @typedef {Object} TurnClient
 * @property {string} [sessionId] - The browser session (`X-Session-Id`), for the logs.
 * @property {string} [userAgent] - For the session log.
 * @property {string} [ip] - For the audit entry of a call resumed after a connect.
 * @property {string} [url] - The address that was asked, from which that audit
 *   entry derives its source.
 */

/**
 * The event that woke a chat, as the turn carries it: server state read from
 * the stored event, never from a request.
 *
 * @typedef {Object} WakeRequest
 * @property {string} eventId
 * @property {string} type - the event's type (`followup`)
 * @property {string} origin - the event's origin (`followup`)
 * @property {number} generation
 * @property {boolean} taint - the woken run starts tainted: the event carries content a
 *   tainted run wrote, or a tainted run wrote into the chat (`run/chatTaint.js`)
 * @property {string|null} by - who caused the event
 * @property {string} text - what the event carries (the follow-up's prompt)
 * @property {Object} fields - the event's fields (`payload.fields`)
 * @property {string|null} dueAt
 * @property {string} createdAt
 * @property {WakeRequest[]} [more] - further events the same wake takes in (the
 *   reports of background sub-agents that arrived together), oldest first
 */

/**
 * One chat turn to start, as plain data. It lists every input of a turn: what
 * is not named here does not reach the turn.
 *
 * `modelId` and the settings from `style` to `integrationScopes` are what this
 * turn names; what it leaves out (`undefined`) is what the chat was last
 * answered with (`chatTurnSettings`).
 *
 * @typedef {Object} TurnRequest
 * @property {string} chatId
 * @property {string} appId
 * @property {PrincipalRef} principalRef - Who sends the message.
 * @property {string|null} messageId - The sender's id for the new message.
 * @property {Object} [message] - The new message: `content`, and what it
 *   carries with it: uploads (`fileData`, `imageData`, `audioData`, each one
 *   object or a list, and `fileIds` for files uploaded before), `variables`,
 *   `hostContext`, a `clarificationResponse`, an `approvalResponse`, a
 *   `connectResume`. Left out (`undefined`), the turn is refused.
 * @property {{runId: string, callId: string, fileScopes?: Object[]}} [runAgain] - "Run
 *   again" of a call whose outcome is unknown (`POST /api/runs/{runId}/_run-again`):
 *   the turn sends no message and continues the transcript of run `runId` with
 *   call `callId` under a new id. It runs in memory and stores no user message.
 * @property {WakeRequest} [wake] - The event that woke the chat (a follow-up that
 *   came due, `followups/followUpTurn.js`): the turn sends no message and stores
 *   none; the event enters the transcript as data (`ChatHost`), and the answer
 *   carries the wake.
 *
 *   The uploads stay on the message, in the format the chat client sends them:
 *   there is no `files` field next to it. The file store reads them from the
 *   message as it stores the message (`prepareTurnFiles`), and the order of
 *   documents, images and audio there is what the prompt and the stored
 *   message carry. A request with a `files` field is a programming error, and
 *   {@link prepareTurn} throws it rather than drop the files.
 * @property {number} [clientHistory] - How many earlier messages the caller
 *   sent along with the new one. The server owns the history, so any refuses
 *   the turn (`CLIENT_HISTORY_NOT_ALLOWED`).
 * @property {string} [modelId]
 * @property {string} [style]
 * @property {string} [outputFormat]
 * @property {boolean} [sendChatHistory]
 * @property {boolean} [thinkingEnabled]
 * @property {string} [thinkingLevel]
 * @property {boolean} [thinkingThoughts]
 * @property {string[]} [enabledTools]
 * @property {boolean} [websearchEnabled]
 * @property {boolean} [subAgentsEnabled] - `false`: no sub-agents in this chat
 * @property {string} [imageAspectRatio]
 * @property {string} [imageQuality]
 * @property {Object<string, string>} [integrationScopes] - The scope picked per integration.
 * @property {Object<string, Object>} [integrationSearches] - The search attached per
 *   integration, which its tools search inside (`integrations/ifinder/chatSearch.js`);
 *   an empty map removes the chat's.
 * @property {string} [language] - The language the sender works in; the
 *   platform's default language when left out.
 * @property {string|null} [clientTimezone] - The sender's IANA time zone, handed to the
 *   tools and to the scheduling note of the prompt. The chat POST carries none.
 * @property {boolean} [toolApprovalCapable] - The sender's client draws tool approval cards.
 * @property {{token: string, reason?: string}} [guardrailConfirmation] - The person's
 *   "Send anyway" to a content guardrail's warning or overridable refusal: the
 *   confirmation the server gave with it, and their reason.
 * @property {Object[]} [storedGuardrailOverrides] - A turn rebuilt from its job: the
 *   guardrails the person overruled when the question was posted, as stored with it.
 * @property {'person'} origin - What started the turn. A message somebody sent is `person`,
 *   and that is the only origin so far: the turn carries it and decides nothing by it yet.
 * @property {*} [bypassAppPrompts]
 * @property {string[]} [requestedSkills]
 * @property {string[]} [documentIds]
 * @property {string} [replaceFromMessageId] - The message an edit or a regenerate forks from.
 * @property {boolean} [ephemeral] - Start a temporary chat.
 * @property {Object} [mcpAppContext] - What open MCP App views reported since the last turn.
 * @property {boolean} [voiceMode]
 * @property {{doneWhen?: string}} [goal] - Work until done (feature `goalRuns`, agent
 *   chats only): the message is the goal, and a check after each turn decides whether
 *   the agent goes on (`services/agents/goalCheck.js`).
 * @property {string|null} [projectId] - The chat's container project.
 * @property {string[]} [projects] - The projects attached for this turn.
 * @property {string} [testProjectId] - The admin project a project test puts in scope.
 * @property {TurnClient} [client]
 * @property {{id: string}} [storedQuestion] - The message is stored already, under this id:
 *   the turn of a job is rebuilt from it (`chatTurnJob.js`). The history is the chat up to
 *   it, nothing is settled, handed to a workflow or stored again, and the uploads are the
 *   files it names (`message.fileIds`).
 */

/**
 * The principal reference of a resolved user.
 *
 * @param {Object} [user] - A resolved user, as a request carries it (`req.user`).
 * @returns {PrincipalRef}
 */
export function principalRefOf(user) {
  if (isAnonymousUser(user)) {
    const guestId = guestIdOf(user);
    return { type: 'guest', id: guestId ? guestOwnerId(guestId) : null };
  }
  return { type: 'user', id: String(user.id) };
}

/**
 * The frames that answer a refusal or failure after a turn's own stream
 * committed, when no status line can carry it any more: `stream/error`, then
 * the turn's `run/ended { status: 'error' }`. The error is described exactly
 * as its problem+json body would be (`toErrorResponse`): the same code, and a
 * 5xx message only when it is safe to show.
 *
 * @param {string} chatId
 * @param {string} runId - The turn's run
 * @param {Error} error
 * @returns {Object[]} SSE v2 envelopes
 */
function lateRefusalFrames(chatId, runId, error) {
  const { body } = toErrorResponse(error);
  const frame = (type, data) => buildEnvelope({ streamId: chatId, runId, type, data });
  const described = { code: body.code, message: body.detail };
  return [
    frame(SSE_V2_EVENTS.STREAM_ERROR, {
      ...described,
      retryable: false,
      details: { ...body.details, status: body.status }
    }),
    frame(SSE_V2_EVENTS.RUN_ENDED, { status: 'error', finishReason: 'error', error: described })
  ];
}

/**
 * Chat-shaped view of a persisted transcript: role, content, and any hydrated
 * `fileData` payloads.
 *
 * Everything else on a stored message — ids, usage, the error of a failed turn,
 * attachment descriptors — is bookkeeping for the history UI and has no place
 * in a model prompt. Contentless turns are dropped with it: an aborted or
 * failed turn is stored with an empty answer, and several providers reject a
 * blank message outright.
 *
 * @param {Array<Object>} stored - Messages as `ChatRepository` returns them.
 * @returns {Array<{role: string, content: string, fileData?: Array<Object>, activeSkills?: Array<Object>}>} An answer
 *   keeps the skills it activated (`activity.activeSkills`), so they stay active.
 */
export function historyForPrompt(stored) {
  return stored
    .filter(
      entry =>
        entry?.role &&
        ((typeof entry.content === 'string' && entry.content.trim()) || Boolean(entry.fileData))
    )
    .map(entry => {
      // The skills an answer activated stay active in the chat; the request
      // builder reads them from here and re-checks access every turn.
      // A stored answer carries them in `activity`; a history rebuilt from the file
      // store (`hydrateHistoryForPrompt`) already has them as `activeSkills`.
      const skills =
        entry.role === 'assistant' ? (entry.activity?.activeSkills ?? entry.activeSkills) : null;
      const content = typeof entry.content === 'string' ? entry.content : '';
      return {
        role: entry.role,
        // A message the person sent while an answer was written reads in later
        // turns as it read when it was sent: behind the marker, after the
        // question of its turn and before the answer it changed.
        content:
          entry.role === 'user' && entry.steer === true
            ? steerMessage({ origin: 'person', message: content }).content
            : content,
        ...(entry.fileData ? { fileData: entry.fileData } : {}),
        ...(Array.isArray(skills) && skills.length > 0 ? { activeSkills: skills } : {})
      };
    });
}

/**
 * Who brought a skill into the turn, by the route `resolveSkillsForTurn`
 * found it by: picked in the composer or `/name` in the message is the user's
 * (`requested`, `message`), `skillSettings.autoActivate` is the app's, and one
 * an earlier turn activated is kept (`chat`). The model's own activation is
 * announced by the `activate_skill` tool, not here.
 */
const SKILL_ACTIVATOR_OF_ORIGIN = Object.freeze({
  requested: 'user',
  message: 'user',
  app: 'app',
  chat: 'chat'
});

/**
 * The skills a turn announces on its run (`skill.activation`): every skill in
 * force, each saying who brought it in: the user, the app, or an earlier
 * message of the chat. A skill is shown once, in the activity block, with its
 * reason, so a carried-over skill is announced too.
 *
 * @param {Array<{name: string, displayName: string, description?: string, origin: string}>} [skills]
 *   `activeSkills` of the prepared request
 * @returns {Array<{skillName: string, skillId: string, activatedBy: 'user'|'app'|'chat', description: string}>}
 */
export function announcedSkills(skills) {
  return (Array.isArray(skills) ? skills : []).map(skill => ({
    skillName: skill.displayName,
    skillId: skill.name,
    activatedBy: SKILL_ACTIVATOR_OF_ORIGIN[skill.origin] || 'user',
    description: skill.description || ''
  }));
}

/**
 * Upload descriptors carried by a chat message, for the materializer to
 * normalize. The base64 payloads stay in the request: what a stored message
 * keeps is the fact that a file was attached, not the file.
 *
 * Each of the three fields is a single object for one upload and an array for
 * several — the shape the chat client has always sent and `RequestBuilder`
 * already handles — so they are flattened here. Without that an array is
 * `typeof 'object'` and survives as one opaque descriptor, turning three named
 * PDFs into a single nameless `{ type: 'file' }`.
 *
 * @param {Object} message - The new user message from the request.
 * @returns {Array<Object>}
 */
export function messageAttachments(message) {
  return [message?.fileData, message?.imageData, message?.audioData]
    .flatMap(value => (Array.isArray(value) ? value : value ? [value] : []))
    .filter(entry => entry && typeof entry === 'object');
}

/**
 * A refusal of a turn: what the caller answers with instead of running it.
 *
 * @typedef {Object} TurnRefusal
 * @property {number} status - HTTP status
 * @property {string} code - A code of `shared/apiErrors.js`
 * @property {string} message
 * @property {Object} [details]
 */

/**
 * A turn that may run: checked, with its uploads read and its history and
 * storage assembled. It is not plain data (it holds the chat repository and
 * the one-time answers of an approval and of a connect) and it runs once.
 *
 * The model request is not built yet. It is built when the turn runs, after
 * the reader's stream is open, because the wait for outdated project documents
 * is already shown there.
 *
 * @typedef {Object} PreparedTurn
 * @property {string} chatId
 * @property {string} appId
 * @property {string|null} messageId
 * @property {Object} [user] - The principal the turn runs as.
 * @property {string} language - The language the sender works in.
 * @property {Object} requestOptions - What the model request is built from
 *   (`ChatService.prepareChatRequest`).
 * @property {Object} persistence - What the turn stores and how (`ChatService.runTurn`).
 * @property {{grants: string[], resume: Object|null}} toolApproval - The chat's tool approval state.
 * @property {(() => Promise<Object>)|null} commitApproval - Answers the approval this
 *   message carries, exactly once; null when it carries none.
 * @property {(() => Promise<Object>)|null} commitConnectResume - Takes the call this
 *   message resumes after a connect, exactly once; null when it resumes none.
 * @property {{runId: string, interactionId: string}|null} pausedTurn - The paused run this
 *   message answers (a clarification or a tool approval): the turn continues it.
 * @property {Object|null} priorContext - The context stored with the last answer of the
 *   history the prompt holds.
 * @property {boolean} resendsHistory - The prompt holds the stored history as it is.
 * @property {boolean} includesHistory - The app and the sender include earlier turns
 *   (`sendChatHistory`); without them the run gets nothing of the chat's checkpoints either.
 * @property {Object} promptMessage - The new message as the prompt gets it, uploads read.
 * @property {Object} [mcpAppContext] - What open MCP App views reported since the last turn.
 * @property {boolean} canApproveTools - The sender's client draws tool approval cards.
 * @property {string|null} clientTimezone
 * @property {string} origin - What started the turn.
 * @property {string} [sessionId] - The sender's browser session, for the logs.
 */

/**
 * @typedef {Object} TurnPreparation
 * @property {PreparedTurn} [turn] - The turn to run ({@link runPreparedTurn}).
 * @property {TurnRefusal} [refusal] - The turn is refused.
 * @property {Object} [answer] - The message was handed to a workflow (`@workflow`):
 *   the body to answer with. No turn runs.
 */

/**
 * A refusal as a value: its own code, else the one of its status.
 *
 * @param {number} status - HTTP status
 * @param {string} message
 * @param {{ code?: string, details?: Object }} [options]
 * @returns {{refusal: TurnRefusal}}
 */
function refused(status, message, { code, details } = {}) {
  return {
    refusal: {
      status,
      code: code ?? codeOfStatus(status),
      message,
      ...(details === undefined ? {} : { details })
    }
  };
}

/**
 * Who may write to the chat, and the setup the turn is answered with.
 *
 * @param {Object} draft - The turn as far as it is prepared.
 * @returns {Promise<{refusal: TurnRefusal}|null>}
 */
async function authorizeTurn(draft) {
  const { request, user } = draft;
  // Access to the app is checked by the caller; that never covers the chat id. Once chats
  // are stored, anyone who guesses one could otherwise append a turn to
  // — and, through the stream, read back — another user's chat.
  const access = await authorizeChat(request.chatId, user, { intent: 'write' });
  if (!access.ok) {
    if (isNewGuest(user)) {
      // The chat exists but this request came without the guest cookie
      // that owns it, so its browser does not keep cookies for this site.
      return refused(
        404,
        'This chat cannot be continued: the browser did not keep the guest cookie it was started with',
        { code: 'GUEST_COOKIE_MISSING' }
      );
    }
    return refused(404, 'Chat session not found', { code: 'NOT_FOUND' });
  }
  draft.access = access;
  // What the request left out is what the chat was last answered with,
  // never the app's defaults: an approval or clarification answer, or an
  // API caller, sends only part of the setup (`chatTurnSettings`).
  draft.settings = chatTurnSettings(request, access.chat);
  const defaultLang = configCache.getPlatform()?.defaultLanguage || 'en';
  draft.language = request.language || defaultLang;
  return null;
}

/**
 * The projects in scope: a project test, or the chat's container project and
 * the projects attached from the picker (#1036), checked against the caller's
 * access here, carried on the request to the prompt builder, persisted with
 * the chat.
 *
 * @param {Object} draft
 * @returns {Promise<{refusal: TurnRefusal}|null>}
 */
async function scopeProjects(draft) {
  const { request, access } = draft;
  // A project test (#3309) puts one admin project in scope for this turn
  // and keeps the chat temporary; the picker's fields do not apply to it.
  let projectTest = null;
  if (request.testProjectId !== undefined) {
    projectTest = await resolveProjectTestScope({
      user: draft.user,
      testProjectId: request.testProjectId
    });
    // A test runs in a temporary chat that a test of this project started
    // (or one nothing has been said in yet), never in a kept chat and never
    // in another conversation: that would put answers from a project that
    // may be disabled into the admin's history, or read an unrelated chat.
    const refusedTest = projectTest.ok
      ? checkProjectTestChat(access.chat, projectTest.projectId)
      : projectTest;
    if (refusedTest) {
      return refused(
        refusedTest.status,
        await draft.getLocalizedError(refusedTest.messageKey, {}, draft.language),
        { code: refusedTest.code }
      );
    }
  }
  draft.projectTest = projectTest;
  // `resolveChatProjects` reads the caller from an object shaped like a request
  // and, when the caller's permissions are not resolved yet, resolves them on
  // it (`ensurePrincipal`). The rest of the turn runs as the principal it left.
  const principal = { user: draft.user };
  // The app this turn runs, decided once for the turn from the signed-in user
  // and never from the body (`resolveAppForChat`, which asks
  // `getAppForRequest` for an admin app): the published app, or one that is
  // not published yet when a content admin tries it. For everyone else such
  // an app is null here, as an unknown id is, and the request builder answers
  // APP_NOT_FOUND.
  // Ids match regardless of case, as the request builder matches them: a
  // missed app would skip its `userProjects` gate.
  // A personal app (feature `userApps`) comes from its store with what the
  // ceiling grants this caller; `personalApp` then says how tool calls are
  // approved in it. The decision is memoised on the host's `appMemoKey` (the
  // chat route passes its request, so the decision of its gate is reused),
  // else on the principal object.
  const appForChat = await resolveAppForChat(request.appId, draft.user, {
    req: draft.appMemoKey ?? principal
  });
  // A personal-shaped id that did not resolve is refused here. It must not
  // fall through to the lookup of the request builder, which would find a
  // config app that was given the id of a personal app.
  if (isUnresolvedUserAppId(request.appId, appForChat)) {
    return refused(404, 'App not found', { code: 'NOT_FOUND' });
  }
  draft.requestApp = appForChat?.app ?? null;
  draft.personalApp = appForChat?.userApp ?? null;
  // A paused agent starts nothing: no message, no waiting job, no follow-up, no
  // "Run again". Asked here, so it also holds where turns do not use the run service.
  const paused = pauseRefusal(appForChat?.agent?.record);
  if (paused) return refused(409, paused.message, { code: paused.code });
  // An agent chat (feature `agents`): the run carries the agent and its
  // version, and its refusals (`refusalOfAgentRun`) apply.
  draft.agent = appForChat?.agent
    ? {
        id: appForChat.agent.record.id,
        version: appForChat.agent.version,
        // The scope the run is prepared with; a consent must cover it (`taintGate`).
        scopeHash: runAgentOf(appForChat.agent).scopeHash,
        // A fixed agent follows the workflow its owner pinned (`handOffToWorkflow`).
        procedure: procedureOf(appForChat.agent.record)
      }
    : null;
  // Whoever did not write a personal app cannot allow a tool for the whole
  // chat: its instructions could repeat the tool with any arguments (design
  // 6.3). Every other chat keeps the grant.
  draft.chatGrants = draft.personalApp ? draft.personalApp.approval.chatGrants === true : true;
  const chatProjects = await resolveChatProjects({
    req: principal,
    chat: access.chat,
    app: draft.requestApp,
    projectId: projectTest ? undefined : request.projectId,
    projects: projectTest ? undefined : request.projects
  });
  draft.user = principal.user;
  if (!chatProjects.ok) {
    return refused(chatProjects.status, chatProjects.message, { code: chatProjects.code });
  }
  draft.chatProjects = chatProjects;
  return null;
}

/**
 * A clarification (`ask_user`) is answered by the next message: settle the
 * pending interaction (channel `chat`) before the turn runs; any other
 * message supersedes clarifications the user chose not to answer. Runs once
 * the message passed every check, so a refused message settles nothing.
 *
 * @param {Object} draft
 * @returns {Promise<null>}
 */
async function settlePendingClarifications(draft) {
  // A rebuilt turn: its message settled them when it was posted. "Run again"
  // sends no message: it settles nothing.
  if (draft.request.storedQuestion || draft.request.runAgain || draft.request.wake) {
    draft.answeredClarification = null;
    return null;
  }
  draft.answeredClarification = await draft.settleClarifications({
    chatId: draft.request.chatId,
    user: draft.user,
    lastMessage: draft.request.message
  });
  logger.debug('Processing chat', { component: COMPONENT, language: draft.language });
  return null;
}

/**
 * The server owns the history. Every chat is stored, so a turn carries
 * exactly one message — the new one — and the server reads the rest back out
 * of the store: a client can no longer rewrite what it already said. A chat
 * the user does not want to keep (incognito, an anonymous visitor, an
 * installation without chat history) is stored the same way, as a temporary
 * chat that is never listed and expires on its own.
 *
 * @param {Object} draft
 * @returns {Promise<{refusal: TurnRefusal}|null>}
 */
async function checkStorage(draft) {
  const { request } = draft;
  const repository = getChatRepository();
  const storage = resolveChatStorage({
    features: configCache.getFeatures(),
    platformConfig: configCache.getPlatform(),
    user: draft.user,
    // A scratch chat of a project test is never kept (#3309).
    ephemeral: draft.projectTest ? true : request.ephemeral
  });
  // An id the store cannot key cannot be a chat any more.
  if (!isPersistableChatId(request.chatId)) {
    return refused(400, 'Invalid chat id', { code: 'BAD_REQUEST' });
  }
  if (!storage.stored || !repository.isAvailable()) {
    // No browser-held fallback: a conversation nobody can continue is
    // not an answer. The provider failure itself was logged at boot.
    return refused(503, 'Chat storage is unavailable', { code: 'CHAT_STORAGE_UNAVAILABLE' });
  }
  if (request.clientHistory > 0) {
    // The code alone tells an integrator nothing about what to do
    // instead, and this is the one refusal they can hit by doing exactly
    // what the documentation told them to do before chats were stored.
    return refused(400, 'The chat history is kept by the server: send only the new message', {
      code: 'CLIENT_HISTORY_NOT_ALLOWED',
      details: {
        hint:
          'Chats are stored server-side: post only the new message as a single-element ' +
          'messages array (send ephemeral: true for a chat that is not kept in the history). ' +
          'To send the whole conversation yourself, use the stateless OpenAI-compatible ' +
          'chat completions endpoint instead.'
      }
    });
  }
  if (request.message === undefined) {
    const errorMessage = await draft.getLocalizedError('messagesRequired', {}, draft.language);
    return refused(400, errorMessage, { code: 'BAD_REQUEST' });
  }
  draft.repository = repository;
  draft.storage = storage;
  return null;
}

/**
 * Who the chat is stored under, and whether it is temporary.
 *
 * @param {Object} draft
 * @returns {Promise<{refusal: TurnRefusal}|null>}
 */
async function resolveOwner(draft) {
  const { access } = draft;
  // Resolved once here and carried on the turn: `resolvePrincipal` is
  // async and hits the filesystem, and the run finishes with no request
  // in scope. The mode travels with the id so that an admin changing
  // `runLog.identityMode` later cannot orphan this chat. An anonymous
  // caller owns its chats through its guest identity.
  const owner = await resolveChatOwner(draft.user, {
    mode: access.chat?.identityMode || runLog.identityMode()
  });
  if (!owner) {
    return refused(403, 'This chat has no owner to be stored under', {
      code: 'CHAT_OWNER_REQUIRED'
    });
  }
  draft.owner = owner;
  // Fixed when the chat is created: a later turn's `ephemeral` neither
  // hides a kept chat nor keeps a temporary one (that is
  // `PATCH /api/chats/:id { temporary: false }`).
  draft.temporary = access.chat ? access.chat.temporary === true : draft.storage.temporary;
  return null;
}

/**
 * The paused call this message answers, checked and not yet used up.
 *
 * A tool approval (#2945) is answered by the next message, like a
 * clarification: `approvalResponse` is checked here and answered (exactly
 * once) only when the turn runs (`commitApproval`), so a request that fails
 * first does not use it up; any other message supersedes a pending approval.
 *
 * A connect resumes the call that stopped on a missing connection (#3752):
 * `connectResume { id }` is checked here and the record is taken (exactly
 * once) only when the turn runs, like an approval. Any other message
 * supersedes the record.
 *
 * @param {Object} draft
 * @returns {Promise<{refusal: TurnRefusal}|null>}
 */
async function prepareResumes(draft) {
  const { request, access, repository, user } = draft;
  const chat = access.chat || null;
  const approvals = await prepareChatApproval({
    chatId: request.chatId,
    user,
    chat,
    lastMessage: request.message,
    repository,
    chatGrants: draft.chatGrants
  });
  if (approvals.refusal) {
    return refused(approvals.refusal.status, approvals.refusal.message, {
      code: approvals.refusal.code
    });
  }
  // What the audit entry of a resumed call reads from a request: who acted and
  // from where. The audit log also marks the object it wrote an entry for
  // (`_auditLogged`), which nobody reads here: the request-level audit skips
  // every path with a `chat` segment (`auditLogger.js`), so the chat POST never
  // had a coarse entry that this one could stand in for.
  draft.auditSubject = { user, ip: request.client?.ip, originalUrl: request.client?.url };
  const connectResume = await prepareConnectResume({
    chatId: request.chatId,
    user,
    appId: request.appId,
    chat,
    ownerId: draft.owner.id,
    lastMessage: request.message,
    repository,
    req: draft.auditSubject,
    isConnected: async (userId, integration) => {
      const resolved = await getIntegrationConnectionService()
        .resolve({ type: 'user', id: userId }, integration)
        .catch(() => null);
      return resolved?.ok === true;
    }
  });
  if (connectResume.refusal) {
    return refused(connectResume.refusal.status, connectResume.refusal.message, {
      code: connectResume.refusal.code
    });
  }
  draft.approvals = approvals;
  draft.connectResume = connectResume;
  draft.toolApproval = { grants: approvals.grants, resume: null, chatGrants: draft.chatGrants };
  return null;
}

/**
 * The stored history without the answers a resumed call replaces: the answer
 * that carries the connect card is the last message of the chat (a resume
 * that failed again left a chain of them), and the continuation is built from
 * the question before them.
 *
 * @param {Object[]} history - The stored messages
 * @param {Object} record - The record of the call that is resumed
 * @returns {Object[]}
 */
function historyBeforeResume(history, record) {
  const answerRuns = new Set([...(record.continues || []), record.runId]);
  let kept = history;
  while (
    kept.length > 0 &&
    kept[kept.length - 1].role === 'assistant' &&
    answerRuns.has(kept[kept.length - 1].runId)
  ) {
    kept = kept.slice(0, -1);
  }
  return kept;
}

/**
 * The stored history the turn continues from: all of it, cut before the
 * answers a resumed call replaces, or cut at the message an edit or a
 * regenerate forks from.
 *
 * @param {Object} draft
 * @returns {Promise<{refusal: TurnRefusal}|null>}
 */
async function forkHistory(draft) {
  const { request, repository } = draft;
  const { replaceFromMessageId } = request;
  const stored = await repository.getMessages(request.chatId);
  let history = stored.messages;
  draft.forkStoredId = null;
  draft.replacedMessage = null;
  if (request.storedQuestion) {
    // A rebuilt turn: the history is the chat before its stored question (an
    // edit or a regenerate was applied when the question was stored).
    const at = history.findIndex(entry => entry.id === request.storedQuestion.id);
    if (at === -1) {
      return refused(404, 'The message of this turn is not in the chat', { code: 'NOT_FOUND' });
    }
    draft.history = history.slice(0, at);
    return null;
  }
  const record = draft.connectResume.record;
  if (record) {
    const last = history[history.length - 1];
    if (replaceFromMessageId || last?.role !== 'assistant' || last.runId !== record.runId) {
      return refused(409, 'Nothing is waiting to be continued in this chat', {
        code: 'CONNECT_RESUME_NOT_PENDING'
      });
    }
    history = historyBeforeResume(history, record);
  }
  if (replaceFromMessageId) {
    // Either id the client can know this message by: the stored id it
    // was given on hydrate, or — for a turn made in the session that
    // is still open, which never learns the stored id — the exchange
    // id it sent and the store filed as `clientMessageId`. Without the
    // second, regenerating the answer you just got would carry no fork
    // id at all and the retry would be appended to the untouched
    // history, duplicating the exchange.
    const forkAt = history.findIndex(
      entry => entry.id === replaceFromMessageId || entry.clientMessageId === replaceFromMessageId
    );
    // Appending onto the untouched history instead would silently
    // duplicate everything the edit meant to replace, so refuse.
    if (forkAt === -1) {
      return refused(400, 'The message to continue from is not in this chat', {
        code: 'UNKNOWN_MESSAGE'
      });
    }
    // Carry the *stored* id onward. The store matches on `id` alone,
    // so forwarding the client's value forked the prompt here and not
    // the transcript: a regenerate in a session that never hydrated
    // sends its exchange id, which this lookup resolves and the store
    // then rejects with UNKNOWN_MESSAGE. `materializeUserTurn` logs
    // and returns null, the chat document has already been updated,
    // and the answer lands at the end — so the stored history keeps
    // the exchange the user replaced and, for an edit, never records
    // the edited question at all. Permanent, and replayed to the model
    // every turn after.
    draft.replacedMessage = history[forkAt];
    draft.forkStoredId = history[forkAt].id;
    history = history.slice(0, forkAt);
  }
  draft.history = history;
  return null;
}

/**
 * The app variables the prompt reads, and the integration scopes the turn
 * runs with.
 *
 * @param {Object} draft
 * @returns {Promise<{refusal: TurnRefusal}|null>}
 */
async function resolveVariablesAndScopes(draft) {
  const { request, repository, settings } = draft;
  const newMessage = request.message;
  // An app that opted out of chat history stays a one-shot prompt:
  // storing the transcript must not start feeding it back to the
  // model. The viewer's own "Include chat history in requests" toggle
  // says the same thing for one turn (see `buildConversation`).
  const chatApp = draft.requestApp;
  // The app variables are chat state: a turn that sets them (the
  // start form's, or any turn of an app that asks for them beside the
  // chat) stores them, and a turn that does not gets the stored ones —
  // for the system prompt, never as a re-rendered `prompt` template.
  const turnVariables = normalizeChatVariables(newMessage.variables);
  const chatVariables =
    turnVariables ||
    (chatApp?.variables?.length
      ? normalizeChatVariables((await repository.getChat(request.chatId))?.variables)
      : null);
  // The prompt reads the variables as they are stored, so this turn and
  // the ones after it render them alike (`false` is "false" in both).
  draft.promptMessage = chatVariables ? { ...newMessage, variables: chatVariables } : newMessage;
  draft.chatApp = chatApp;
  draft.turnVariables = turnVariables;

  // Where the chat's integrations search and whom they ask (#3050): the
  // scopes this turn names, or else the ones the chat was answered with,
  // checked against what each integration offers this user. A pinned
  // scope replaces the request's; one the user may not use refuses the
  // turn rather than quietly searching somewhere else.
  const scopeResolution = chatApp
    ? await resolveChatScopes({
        requested: settings.integrationScopes,
        user: draft.user,
        app: chatApp,
        model: findByIdCaseInsensitive(
          configCache.getModels()?.data || [],
          settings.modelId || chatApp.preferredModel
        ),
        language: draft.language
      })
    : { ok: true, scopes: {} };
  if (!scopeResolution.ok) {
    return refused(403, scopeResolution.message, {
      code: scopeResolution.code,
      details: { integrationId: scopeResolution.integrationId }
    });
  }
  // The search attached to the chat (an iFinder search's query, filters and
  // profile): its integration's tools search only inside it, so its profile
  // is the chat's scope for that integration.
  const searchResolution = chatApp
    ? await resolveChatSearches({
        requested: settings.integrationSearches,
        user: draft.user,
        app: chatApp,
        model: findByIdCaseInsensitive(
          configCache.getModels()?.data || [],
          settings.modelId || chatApp.preferredModel
        )
      })
    : { ok: true, searches: {}, scopes: {} };
  if (!searchResolution.ok) {
    return refused(
      searchResolution.code === 'INVALID_INTEGRATION_SCOPE' ? 400 : 403,
      searchResolution.message,
      {
        code: searchResolution.code,
        details: { integrationId: searchResolution.integrationId }
      }
    );
  }
  draft.integrationScopes = { ...scopeResolution.scopes, ...searchResolution.scopes };
  draft.integrationSearches = searchResolution.searches;
  return null;
}

/**
 * Read the uploads of the new message into the chat's file store.
 *
 * @param {Object} draft
 * @returns {Promise<null>}
 */
async function readUploads(draft) {
  const { request, repository } = draft;
  const { message, attachments } = await prepareTurnFiles({
    chatId: request.chatId,
    ownerId: draft.owner.id,
    message: draft.promptMessage,
    inheritedAttachments: draft.replacedMessage?.attachments,
    appConfig: draft.chatApp,
    store: repository.fileStore?.()
  });
  draft.promptMessage = message;
  // `prepareTurnFiles` already describes the images and audio of the turn next to its
  // documents; adding them again here stored every image and audio file twice.
  draft.attachments = attachments.length > 0 ? attachments : messageAttachments(request.message);
  return null;
}

/**
 * The ids of the host items a message carries: an e-mail, a meeting or a page.
 *
 * @param {Object} [message]
 * @returns {Set<string>}
 */
function hostItemIds(message) {
  return new Set(
    [message?.fileData]
      .flat()
      .filter(file => file && ['email', 'meeting', 'page'].includes(file.origin))
      .map(file => file.fileId || file.id)
      .filter(Boolean)
  );
}

/**
 * A history without the files named by `ids`; an entry left with neither a
 * file nor text is dropped.
 *
 * @param {Object[]} history - A hydrated history
 * @param {Set<string>} ids
 * @returns {Object[]}
 */
function withoutFiles(history, ids) {
  if (ids.size === 0) return history;
  return history
    .map(entry =>
      entry.fileData
        ? { ...entry, fileData: entry.fileData.filter(file => !ids.has(file.fileId || file.id)) }
        : entry
    )
    .map(entry =>
      entry.fileData && entry.fileData.length === 0
        ? (({ fileData: _dropped, ...rest }) => rest)(entry)
        : entry
    )
    .filter(entry => entry.fileData || (entry.content || '').trim());
}

/**
 * The stored history without the messages read at a step that the turn's
 * continuation puts back from its stored transcript: the transcript of a paused
 * run (an approval) and the transcript of a resume after a connect hold the
 * messages their steps read (`_steerId`). Kept in the history as well, the
 * model would read each twice, the first copy before the tool calls it came
 * after. Only those the transcript holds are left out: a transcript bounded to
 * the call's own step no longer has the messages read before it, and these stay
 * in the history, read once.
 *
 * @param {Array<Object>} history
 * @param {Object} draft
 * @returns {Array<Object>}
 */
function withoutReplayedSteers(history, draft) {
  const transcripts = [
    draft.approvals?.pausedTurn ? chatApprovalState(draft.access?.chat).pending?.transcript : null,
    draft.connectResume?.record?.transcript
  ];
  const replayedIds = new Set(
    transcripts
      .flatMap(transcript => (Array.isArray(transcript) ? transcript : []))
      .map(message => message?._steerId)
      .filter(id => typeof id === 'string')
  );
  if (replayedIds.size === 0) return history;
  return history.filter(entry => !(entry?.steer === true && replayedIds.has(entry.steerId)));
}

/**
 * The conversation the prompt is built from: the stored history, when the app
 * and the sender include it, and the new message.
 *
 * @param {Object} draft
 * @returns {Promise<null>}
 */
async function buildConversation(draft) {
  const { request, repository, history, promptMessage } = draft;
  // With the caller sending a single message either way, `sendChatHistory`
  // is the only channel the viewer's toggle has left.
  const includeHistory =
    draft.chatApp?.sendChatHistory !== false && draft.settings.sendChatHistory !== false;
  const hydratedHistory = includeHistory
    ? await hydrateHistoryForPrompt(request.chatId, withoutReplayedSteers(history, draft), {
        store: repository.fileStore?.()
      })
    : [];
  // An e-mail, meeting or page is sent with every turn and stored once per
  // chat: when this turn carries it again, earlier turns do not repeat it.
  const currentItemIds = hostItemIds(promptMessage);
  const repeatsHostItem =
    currentItemIds.size > 0 &&
    hydratedHistory.some(entry =>
      entry.fileData?.some?.(file => currentItemIds.has(file.fileId || file.id))
    );
  // What the last answer's prompt held, stored with it: the context
  // figure of this turn starts from it rather than counting the history
  // again — only when this turn resends that prompt as it was. The
  // history is already cut at an edit or a regenerate; an item this turn
  // carries again is taken out of the earlier turn, which changes it.
  // The answer is the one the tracker finds (`isPriorAnswer`).
  draft.includesHistory = includeHistory;
  draft.resendsHistory = includeHistory && !repeatsHostItem;
  draft.priorContext = draft.resendsHistory
    ? history.findLast(entry => isPriorAnswer(entry))?.context || null
    : null;
  const dedupedHistory = withoutFiles(hydratedHistory, currentItemIds);
  const record = draft.connectResume.record;
  if (request.runAgain || request.wake) {
    // No new message: the turn continues the transcript of the run that
    // stopped, from its journal (`ChatHost._planRunAgain`), which replaces
    // this conversation before the model is asked. A woken turn continues the
    // chat with the event that woke it, as data (`ChatHost._tellWake`).
    draft.conversation =
      includeHistory && dedupedHistory.length > 0
        ? historyForPrompt(dedupedHistory)
        : [{ role: 'user', content: '' }];
  } else if (record) {
    // No new message: the history ends with the question that failed.
    draft.conversation =
      includeHistory && dedupedHistory.length > 0
        ? historyForPrompt(dedupedHistory)
        : [{ role: 'user', content: record.question || '' }];
  } else if (includeHistory) {
    draft.conversation = [...historyForPrompt(dedupedHistory), promptMessage];
    // The previous answer stopped at a call whose outcome is unknown, and the
    // person wrote a message instead of choosing: the model is told, before
    // this message, that the call may have taken effect (`ChatHost`).
    draft.afterAttention = afterAttentionOf(draft.history);
  } else {
    draft.conversation = [promptMessage];
  }
  return null;
}

/**
 * The text of the files that came with the new message, for the guardrails.
 *
 * @param {Object} [message] - The prompt message after `readUploads`
 * @returns {string}
 */
/** How much of a file's text binds a confirmation to the file (`confirmedFor`). */
const FILE_PROBE_CHARS = 200;

/**
 * The start of each file's text as the model request renders it, so that a
 * confirmation given for a message of files alone holds only for a request
 * that carries those files (`contentGuardrails.confirmedFor`).
 *
 * @param {Object|Object[]|undefined} fileData
 * @returns {string[]}
 */
function fileProbesOf(fileData) {
  return [fileData]
    .flat()
    .map(file => (file && typeof file.content === 'string' ? sourceText(file.content) : ''))
    .map(text => text.slice(0, FILE_PROBE_CHARS))
    .filter(Boolean);
}

/**
 * What the person confirmed for the question of a paused run that this turn
 * continues (a tool decision, a clarification's answer): the overrides stored
 * with that question, which is the last user message before this one. The
 * continued run sends that question to the model again.
 *
 * @param {Object} draft
 * @returns {{confirmed: string[], text: string, files: string[]}|null}
 */
function continuedPrecheckOf(draft) {
  const continues = draft.approvals?.pausedTurn || draft.request.message?.clarificationResponse;
  if (!continues) return null;
  const history = Array.isArray(draft.history) ? draft.history : [];
  const question = history.findLast(entry => entry?.role === 'user');
  const overrides = storableOverrides(question?.guardrailOverrides);
  if (overrides.length === 0) return null;
  return {
    confirmed: overrides.map(override => override.guardrailId),
    text: typeof question.content === 'string' ? question.content : '',
    files: fileProbesOf(question.fileData)
  };
}

function attachmentTextOf(message) {
  return [message?.fileData]
    .flat()
    .map(file => (file && typeof file.content === 'string' ? file.content : ''))
    .filter(Boolean)
    .join('\n\n');
}

/**
 * The content guardrails, asked before anything is stored or sent
 * (`guardrails/chatPrecheck.js`): a guardrail that warns refuses the message
 * with 428, one that blocks with 403, each with what the person may do. A
 * message the person confirmed ("Send anyway") goes on, and its overrides are
 * stored with it.
 *
 * A turn without a new message (a resume, "Run again", a woken turn) has
 * nothing to check here. A turn rebuilt from its job was checked when it was
 * posted: the overrides stored with its question stand.
 *
 * @param {Object} draft
 * @returns {Promise<{refusal: TurnRefusal}|null>}
 */
async function checkGuardrails(draft) {
  const { request } = draft;
  if (request.runAgain || request.wake || draft.connectResume?.record) return null;
  const content = typeof request.message?.content === 'string' ? request.message.content : '';
  if (request.storedQuestion) {
    const overrides = storableOverrides(request.storedGuardrailOverrides);
    if (overrides.length > 0) {
      draft.guardrailOverrides = overrides;
      draft.guardrailPrecheck = {
        confirmed: overrides.map(override => override.guardrailId),
        text: content,
        files: fileProbesOf(draft.promptMessage?.fileData)
      };
    }
    return null;
  }
  const models = configCache.getModels()?.data || [];
  const outcome = await precheckChatMessage({
    user: draft.user,
    ownerId: draft.owner?.id ?? null,
    chatId: request.chatId,
    appId: request.appId,
    modelId:
      draft.settings.modelId ||
      draft.chatApp?.preferredModel ||
      models.find(model => model.default)?.id ||
      null,
    content,
    attachments: attachmentTextOf(draft.promptMessage),
    language: draft.language,
    confirmation: request.guardrailConfirmation,
    // Ties a check service's log line to this message. A turn being prepared
    // has no stop of its own yet: the services' own timeouts bound the wait.
    requestId: request.messageId ?? null
  });
  if (outcome.refusal) {
    const { status, message, code, details } = outcome.refusal;
    return refused(status, message, { code, details });
  }
  const continued = continuedPrecheckOf(draft);
  draft.guardrailPrecheck = outcome.precheck
    ? {
        ...outcome.precheck,
        files: fileProbesOf(draft.promptMessage?.fileData),
        // Each confirmation keeps its own binding (`contentGuardrails.confirmedFor`).
        ...(continued ? { also: [continued] } : {})
      }
    : continued;
  draft.guardrailOverrides = outcome.overrides;
  return null;
}

/**
 * An accepted failover offer (#4516): the person chose the model offered
 * when theirs was busy or down. Checked again now, against the config as it
 * is: the model offered must still be one the person may use in this app, and
 * still be allowed to take over from the model that failed (never less
 * trusted, never outside the house for an internal model, cleared for the
 * chat's level). Otherwise the turn is refused; it is never sent to another
 * model in its place.
 *
 * @param {Object} draft
 * @returns {Promise<{refusal: TurnRefusal}|null>}
 */
async function checkFailoverOffer(draft) {
  const { request, settings } = draft;
  const from = typeof request.failoverFrom === 'string' ? request.failoverFrom : null;
  const offeredId = settings.modelId;
  if (!from || !offeredId || from === offeredId || draft.routing || isRouterId(offeredId)) {
    return null;
  }
  const policy = configCache.getModelRouting?.() || null;
  const models = configCache.getModels()?.data || [];
  const byId = id => models.find(model => model.id.toLowerCase() === String(id).toLowerCase());
  const original = byId(from);
  // Spelled as the person's pick may be: the configured id is kept from here on.
  const offered = candidateModels(models, draft.chatApp, draft.user).find(
    model => model.id.toLowerCase() === String(offeredId).toLowerCase()
  );
  const chatLevel = (await draft.repository?.getChat?.(request.chatId))?.sensitivity?.level ?? null;
  const allowed =
    original &&
    offered &&
    mayTakeOver({
      levels: policy?.levels || [],
      original,
      candidate: offered,
      chatLevel,
      // What the conversation needs of the model (pictures, its length); the
      // tools are checked when the request is built.
      needs: failoverNeeds({ messages: draft.conversation })
    });
  if (!allowed) {
    const message = await draft.getLocalizedError('failoverOfferUnavailable', {}, draft.language);
    return refused(409, message, { code: 'FAILOVER_OFFER_UNAVAILABLE' });
  }
  draft.settings = { ...settings, modelId: offered.id };
  // "Every time in this chat": later failovers of this chat switch on their own.
  if (request.failoverAlways === true) draft.failoverAutoPatch = true;
  draft.failover = {
    model: offered.id,
    requested: original.id,
    // Why the first model failed is not sent back with the offer; About this
    // answer says the person chose the model (`mode: 'ask'`).
    reason: 'unavailable',
    mode: 'ask'
  };
  return null;
}

/**
 * Whether failovers of this chat switch on their own: the person ticked
 * "every time in this chat" when they accepted an offer (`chat.failover.auto`,
 * or on this very turn). Only where the app's failover mode is `ask`: `off`
 * stays off, and "Automatisch" switches on its own anyway. Never refuses.
 *
 * @param {Object} draft
 * @returns {Promise<null>}
 */
async function readFailoverChoice(draft) {
  if (draft.routing) return null;
  const policy = configCache.getModelRouting?.() || null;
  if (failoverModeFor(policy, draft.chatApp?.id || draft.request.appId) !== 'ask') return null;
  if (draft.failoverAutoPatch) {
    draft.failoverAuto = true;
    // A chat that exists (a failed answer sent again) keeps the choice now:
    // a turn that resends a stored question writes no chat patch. A new chat
    // gets it with the question.
    if (draft.request.chatId && draft.repository?.updateChat) {
      try {
        const existing = await draft.repository.getChat(draft.request.chatId);
        if (existing) {
          await draft.repository.updateChat(draft.request.chatId, { failover: { auto: true } });
        }
      } catch (error) {
        logger.warn('Could not keep the failover choice of a chat', {
          component: COMPONENT,
          error: error?.message
        });
      }
    }
    return null;
  }
  if (!draft.request.chatId || !draft.repository?.getChat) return null;
  try {
    const chat = await draft.repository.getChat(draft.request.chatId);
    if (chat?.failover?.auto === true) draft.failoverAuto = true;
  } catch {
    // Unreadable: the app's mode applies.
  }
  return null;
}

/**
 * The person's approval request for this chat (`RoutingReviewService`): the
 * record, whether the person may file one, and the approval it grants now.
 *
 * @param {Object} draft
 * @param {Object} policy
 * @returns {Promise<{available: boolean, record: Object|null, approval: Object|null}>}
 */
async function reviewOfTurn(draft, policy) {
  const userId = draft.user?.id;
  const chatId = draft.request.chatId;
  const available =
    policy?.review?.enabled !== false &&
    Boolean(userId) &&
    !isAnonymousUser(draft.user) &&
    Boolean(chatId);
  if (!available) return { available: false, record: null, approval: null };
  try {
    const service = getRoutingReviewService();
    const record = await service.getForChat(userId, chatId, {
      retentionDays: policy.review?.retentionDays
    });
    return { available: true, record, approval: service.approvalOf(record) };
  } catch (error) {
    // Without the store the person cannot ask, and no approval applies.
    logger.warn('Could not read the approval request of a chat', {
      component: COMPONENT,
      errorType: error?.code || error?.name
    });
    return { available: false, record: null, approval: null };
  }
}

/**
 * The person asks an admin to approve the blocked model for this chat: the
 * conversation this turn would have sent (the history it includes, the new
 * message and the text of its files) is shared frozen with the request.
 * The message is not stored and nothing is sent to a model; a new chat is
 * kept, empty, so the person can return to it and send again once an admin
 * approved.
 *
 * @param {Object} draft
 * @param {Object} input
 * @returns {Promise<{refusal: TurnRefusal}>}
 */
async function requestReview(draft, { appId, review, refusal, override }) {
  const details = refusal.details;
  const reason = typeof override.reason === 'string' ? override.reason.trim() : '';
  const possible =
    refusal.code === CLEARANCE_REFUSAL &&
    details?.canRequestReview === true &&
    review.available &&
    review.record?.status !== REVIEW_STATUSES.OPEN &&
    Boolean(reason);
  if (!possible) {
    const message = await draft.getLocalizedError('routingReviewUnavailable', {}, draft.language);
    return refused(409, message, { code: 'REVIEW_UNAVAILABLE' });
  }
  const record = await getRoutingReviewService().create({
    user: draft.user,
    chatId: draft.request.chatId,
    appId,
    modelId: details.modelId,
    level: details.level,
    because: details.because,
    kinds: details.kinds,
    reason,
    content: await bindFileVersions(frozenContentOf(draft.conversation), fileId => {
      const repository = getChatRepository();
      return repository
        .fileStore()
        .getDescriptor(repository.fileScope(draft.request.chatId), fileId);
    })
  });
  // The chat is kept, still empty, so that the person finds it again in the
  // history once an admin decided; the message itself is not stored.
  await draft.repository
    ?.ensureChat?.({
      chatId: draft.request.chatId,
      ownerId: draft.owner?.id,
      identityMode: draft.owner?.mode,
      appId,
      modelId: details.modelId,
      settings: draft.settings,
      origin: { createdVia: 'ui' },
      temporary: draft.temporary === true
    })
    .catch(error => {
      logger.warn('Could not keep the chat of an approval request', {
        component: COMPONENT,
        errorType: error?.code || error?.name
      });
    });
  recordRoutingReview({ outcome: 'requested' });
  logAudit({
    action: 'request',
    resource: 'modelRouting',
    resourceId: record.id,
    summary: 'A person asked an admin to approve a model for a chat',
    source: 'web',
    ...(draft.user ? { actor: draft.user } : {}),
    details: {
      modelId: details.modelId,
      level: details.level,
      ...(appId ? { appId } : {}),
      chatId: draft.request.chatId
    }
  });
  void tellReviewersOfRequest(record);
  const message = await draft.getLocalizedError('routingReviewRequested', {}, draft.language);
  return refused(409, message, {
    code: 'ROUTING_REVIEW_REQUESTED',
    details: { review: publicReviewOf(record) }
  });
}

/**
 * Enforce mode of automatic model routing (`services/routing/enforceTurn.js`):
 * a model picked by hand must be cleared for how sensitive the chat is. When
 * it is not, the policy's `manualSelection` decides: the message is refused
 * with its ways out (nothing is stored or sent), a cleared model answers, or
 * the person confirms. A way out the person chose (`clearanceOverride`) is
 * checked here again, stored with the message and audited.
 *
 * A routed turn, a woken turn and a resume after a connect are not checked
 * again. An accepted failover offer is: the offer was checked against the
 * chat's stored level, the new message may raise it, and the model taking
 * over must be cleared for that too. A turn rebuilt from its job is checked,
 * with the way out it was posted with, and is not audited a second time.
 *
 * @param {Object} draft
 * @returns {Promise<{refusal: TurnRefusal}|null>}
 */
async function enforceModelClearance(draft) {
  const { request, settings } = draft;
  if (draft.routing || request.wake || draft.connectResume?.record) return null;
  const policy = configCache.getModelRouting?.() || null;
  const appId = draft.chatApp?.id || request.appId;
  if (routingModeFor(policy, appId) !== 'enforce') return null;
  const requested = settings.modelId || draft.chatApp?.preferredModel || null;
  if (isRouterId(requested)) return null;
  const models = configCache.getModels()?.data || [];
  const override = request.clearanceOverride || null;
  const review = await reviewOfTurn(draft, policy);
  const chatSensitivity = (await draft.repository?.getChat?.(request.chatId))?.sensitivity;
  const started = process.hrtime.bigint();
  const result = enforceManualPick({
    policy,
    user: draft.user,
    app: draft.chatApp,
    appId,
    models,
    modelId: requested,
    messages: draft.conversation,
    storedLevel: chatSensitivity?.level ?? null,
    dismissedRules: chatSensitivity?.dismissedRules || [],
    override,
    approval: review.approval
  });
  recordRoutingAssessment({
    mode: 'enforce',
    outcome: result.outcome,
    levelRank: result.levelRank,
    detectorError: result.detectorError,
    seconds: Number(process.hrtime.bigint() - started) / 1e9
  });
  const levels = policy.levels.map(level => level.id);
  if (draft.failover && !(result.pass && !result.pass.override)) {
    // The model the person accepted is not cleared for this message: the
    // offer is gone, as when the model became unavailable.
    const message = await draft.getLocalizedError('failoverOfferUnavailable', {}, draft.language);
    return refused(409, message, { code: 'FAILOVER_OFFER_UNAVAILABLE' });
  }
  if (result.refusal && override?.kind === 'review') {
    return requestReview(draft, { appId, review, refusal: result.refusal, override });
  }
  if (result.refusal) {
    const notCleared = result.refusal.code === CLEARANCE_REFUSAL;
    const message = await draft.getLocalizedError(
      notCleared ? 'routingModelNotCleared' : 'routingNoEligibleModel',
      {},
      draft.language
    );
    const details = result.refusal.details
      ? {
          ...result.refusal.details,
          // An approval request needs a signed-in person and a stored chat;
          // while one is open, the person sees it instead of a second one.
          canRequestReview:
            result.refusal.details.canRequestReview === true &&
            review.available &&
            review.record?.status !== REVIEW_STATUSES.OPEN,
          ...(review.record ? { review: publicReviewOf(review.record) } : {})
        }
      : null;
    return refused(409, message, {
      code: result.refusal.code,
      ...(details ? { details } : {})
    });
  }
  if (result.reroute) {
    // A cleared model answers; the chat keeps the model the person picked.
    draft.routing = result.reroute;
    draft.settings = { ...settings, modelId: result.reroute.modelId };
    draft.chatModelId = result.reroute.rerouted.from;
    draft.sensitivityPatch = { level: result.reroute.level, levels };
    return null;
  }
  if (!result.pass) return null;
  // The model calls of this turn go only to models cleared for this level.
  draft.clearanceLevel = result.pass.heldLevel;
  // A model that takes over after a failure is cleared for the chat's real
  // level: an approval or a way out covers the model it names, never a backup.
  draft.failoverLevel = result.pass.chatLevel || result.pass.heldLevel;
  const chosen = result.pass.override;
  draft.sensitivityPatch = {
    level: result.pass.chatLevel,
    levels,
    // Soft rules set aside stay aside for the rest of the chat.
    ...(chosen?.rules?.length ? { dismissedRules: chosen.rules } : {})
  };
  if (!chosen) return null;
  draft.clearanceOverride = {
    kind: chosen.kind,
    level: chosen.level,
    modelId: result.pass.modelId,
    ...(chosen.rules?.length ? { rules: chosen.rules } : {}),
    ...(chosen.reason ? { reason: chosen.reason } : {}),
    ...(chosen.reviewId ? { reviewId: chosen.reviewId } : {}),
    at: new Date().toISOString()
  };
  // An approval was audited when the admin decided; its use is on the message.
  if (!request.storedQuestion && chosen.kind !== 'approved') {
    logAudit({
      action: 'override',
      resource: 'modelRouting',
      resourceId: result.pass.modelId,
      // The person's decision; whether the turn then ran is in the chat and
      // the request log.
      summary: `A person sent a message to a model not cleared for the chat (${chosen.kind})`,
      source: 'web',
      ...(draft.user ? { actor: draft.user } : {}),
      details: {
        kind: chosen.kind,
        level: chosen.level,
        hasReason: Boolean(chosen.reason),
        ...(appId ? { appId } : {}),
        ...(request.chatId ? { chatId: request.chatId } : {})
      }
    });
  }
  return null;
}

/**
 * Route mode of automatic model routing (`services/routing/routeTurn.js`): a
 * turn that asks for the router ("Automatisch"), or runs in an app that
 * prefers it, gets the model cleared for how sensitive the chat is. Before the
 * guardrails, which then check against that model; the model is fixed from
 * here on (`RequestBuilder` refuses any other).
 *
 * A turn rebuilt from its job keeps the decision it was posted with, if its
 * model is still eligible; it is never routed a second time.
 *
 * @param {Object} draft
 * @returns {Promise<{refusal: TurnRefusal}|null>}
 */
async function routeModel(draft) {
  const { request, settings } = draft;
  const requested = settings.modelId || draft.chatApp?.preferredModel || null;
  if (!isRouterId(requested)) return null;
  const policy = configCache.getModelRouting();
  const models = configCache.getModels()?.data || [];
  const appId = draft.chatApp?.id || request.appId;
  // A rebuilt turn that enforce mode moved off a model picked by hand never
  // asked for Automatic: its stored model is checked below, not the router.
  const reroutedManualPick = Boolean(request.storedRouting?.rerouted);
  if (!reroutedManualPick && !routerAvailability(policy, models, appId).available) {
    const message = await draft.getLocalizedError('routingUnavailable', {}, draft.language);
    return refused(409, message, { code: 'ROUTING_UNAVAILABLE' });
  }
  const chatSensitivity = request.storedRouting
    ? null
    : (await draft.repository.getChat(request.chatId))?.sensitivity;
  const result = request.storedRouting
    ? checkStoredRoute({
        policy,
        user: draft.user,
        app: draft.chatApp,
        models,
        routing: request.storedRouting,
        messages: draft.conversation
      })
    : routeChatTurn({
        policy,
        user: draft.user,
        app: draft.chatApp,
        appId,
        models,
        messages: draft.conversation,
        storedLevel: chatSensitivity?.level ?? null,
        dismissedRules: chatSensitivity?.dismissedRules || [],
        lastModelId: lastRoutedModelOf(draft.history),
        // The judge, when it is on and no route pattern decides (once per turn: a
        // rebuilt turn keeps its stored decision above).
        judge: await judgeChatTurn({
          policy,
          models,
          messages: draft.conversation,
          history: draft.history,
          user: draft.user,
          appId,
          chatId: request.chatId
        })
      });
  if (result.refusal) {
    const message = await draft.getLocalizedError('routingNoEligibleModel', {}, draft.language);
    return refused(409, message, { code: 'ROUTING_NO_ELIGIBLE_MODEL' });
  }
  draft.routing = result.decision;
  // The turn runs on the routed model; the chat keeps "Automatisch", or the
  // model picked by hand when enforce mode answered with another one.
  draft.settings = { ...settings, modelId: result.decision.modelId };
  draft.chatModelId = result.decision.rerouted?.from || ROUTER_ID;
  // The level only goes up: the repository merges it with the stored one.
  draft.sensitivityPatch = {
    level: result.decision.level,
    levels: policy.levels.map(level => level.id)
  };
  return null;
}

/**
 * The observe mode of automatic model routing (`services/routing/observeTurn.js`):
 * counts how sensitive the turn is and what routing would do with its model,
 * after the turn has moved on. Changes nothing and never refuses.
 *
 * A turn without a new message has nothing new to assess, and a turn rebuilt
 * from its job was counted when it was posted.
 *
 * @param {Object} draft
 * @returns {null}
 */
function observeModelRouting(draft) {
  const { request } = draft;
  if (
    draft.routing ||
    request.runAgain ||
    request.wake ||
    request.storedQuestion ||
    draft.connectResume?.record
  ) {
    return null;
  }
  const models = configCache.getModels()?.data || [];
  observeSensitivity({
    user: draft.user,
    // The configured id: the request may spell it in another case.
    appId: draft.chatApp?.id || request.appId,
    app: draft.chatApp,
    // What the turn asks for; the check resolves it the way the request builder does.
    modelId:
      draft.settings.modelId ||
      draft.chatApp?.preferredModel ||
      models.find(model => model.default)?.id ||
      null,
    messages: draft.conversation,
    models
  });
  return null;
}

/**
 * What the stored user message carries besides its text: whether it was
 * spoken in voice mode (only when voice mode is on, like the request
 * builder), the goal's condition of a message sent to work until done, and
 * the guardrails the person overruled to send it.
 *
 * @param {Object} draft
 * @returns {Object|undefined}
 */
function userMessageExtrasOf(draft) {
  const { request } = draft;
  const voice = isVoiceTurn({
    voiceMode: request.voiceMode,
    platform: configCache.getPlatform(),
    features: configCache.getFeatures()
  });
  const metadata = {};
  if (voice) metadata.inputMode = VOICE_INPUT_MODE;
  // A message sent to work until done: the goal's condition.
  if (draft.goal) metadata.goal = { doneWhen: draft.goal.doneWhen };
  const overrides = draft.guardrailOverrides?.length ? draft.guardrailOverrides : null;
  const clearance = draft.clearanceOverride || null;
  const hasMetadata = Object.keys(metadata).length > 0;
  if (!hasMetadata && !overrides && !clearance) return undefined;
  return {
    ...(hasMetadata ? { metadata } : {}),
    ...(overrides ? { guardrailOverrides: overrides } : {}),
    // A model picked by hand that is not cleared for the chat, sent anyway.
    ...(clearance ? { clearanceOverride: clearance } : {})
  };
}

/**
 * What the turn stores, and how (`persistence` of `ChatService.runTurn`).
 *
 * @param {Object} draft
 * @returns {null}
 */
function describePersistence(draft) {
  const { request, settings, chatProjects, projectTest } = draft;
  const newMessage = request.message;
  draft.persistence = {
    repository: draft.repository,
    ownerId: draft.owner.id,
    identityMode: draft.owner.mode,
    temporary: draft.temporary,
    // The stored history is never client-asserted; the message being
    // sent necessarily is — it only exists in this request.
    content: typeof newMessage.content === 'string' ? newMessage.content : '',
    // A resume after a connect, "Run again" and a woken turn store no user message.
    silent: Boolean(draft.connectResume.record || request.runAgain || request.wake),
    // A woken turn's answer says what woke it (the chat draws the wake line from it).
    ...(request.wake ? { assistant: { wake: wakeMarkerOf(request.wake) } } : {}),
    // A rebuilt turn: its question is stored already (`chatTurnJob.js`).
    ...(request.storedQuestion ? { questionStored: true } : {}),
    clientMessageId: request.messageId,
    attachments: draft.attachments,
    variables: draft.turnVariables,
    replaceFromMessageId: draft.forkStoredId,
    // A message spoken in voice mode is marked, so the history can show
    // it. Only when voice mode is on, like the request builder.
    message: userMessageExtrasOf(draft),
    // The container project and the attached projects this turn
    // names (`chatProjects`): written with the question under the
    // chat lock, against the chat as it stands then — a container
    // claimed by a racing first turn refuses this one with 409 — and
    // a new container records the chat in its project once that is
    // stored (`materializeUserTurn`), on the @workflow path too.
    ...(chatProjects.projectPatch ? { projects: chatProjects.projectPatch } : {}),
    projectId: chatProjects.containerId,
    // A routed turn: the chat keeps "Automatisch" as its model, and its level
    // goes up to this turn's (`ChatRepository`, merged under the chat lock).
    ...(draft.chatModelId ? { chatModelId: draft.chatModelId } : {}),
    // A test chat is marked as one, on every turn: the chat a turn creates
    // starts with it, and one a file upload created before the first
    // message gets it now. It is what keeps the chat out of the history.
    ...(projectTest ? { origin: projectTestOrigin(projectTest.projectId) } : {}),
    ...(projectTest || draft.sensitivityPatch || draft.failoverAutoPatch
      ? {
          chat: {
            ...(projectTest ? { origin: projectTestOrigin(projectTest.projectId) } : {}),
            ...(draft.sensitivityPatch ? { sensitivity: draft.sensitivityPatch } : {}),
            // "Every time in this chat", ticked on an accepted failover offer.
            ...(draft.failoverAutoPatch ? { failover: { auto: true } } : {})
          }
        }
      : {}),
    // How this turn is being answered, so reopening the chat comes
    // back with the same setup rather than the app's defaults. These
    // are the request's values over the stored ones
    // (`chatTurnSettings`); the repository merges them over what
    // earlier turns recorded, and `undefined` means neither has one.
    settings: normalizeChatSettings({
      style: settings.style,
      outputFormat: settings.outputFormat,
      sendChatHistory: settings.sendChatHistory,
      thinkingEnabled: settings.thinkingEnabled,
      thinkingLevel: settings.thinkingLevel,
      thinkingThoughts: settings.thinkingThoughts,
      enabledTools: settings.enabledTools,
      websearchEnabled: settings.websearchEnabled,
      subAgentsEnabled: settings.subAgentsEnabled,
      imageAspectRatio: settings.imageAspectRatio,
      imageQuality: settings.imageQuality,
      integrationScopes: draft.integrationScopes,
      // Only when the turn or the chat named searches: an empty map is how
      // a removed search is stored.
      ...(settings.integrationSearches !== undefined
        ? { integrationSearches: draft.integrationSearches }
        : {})
    })
  };
  return null;
}

/**
 * The procedure a fixed agent follows: its pinned workflow and revision, or
 * null for an agent that decides its own steps.
 *
 * @param {Object} record - The stored agent.
 * @returns {{workflowId: string, revision: number}|null}
 */
function procedureOf(record) {
  const content = record?.content || {};
  const procedure = content.procedure;
  if (content.mode !== 'fixed' || !procedure?.workflowId) return null;
  return { workflowId: procedure.workflowId, revision: procedure.revision };
}

/**
 * Hand a message that mentions a workflow (`@workflow`) or carries its
 * filled-in form (`workflowStart`) to that workflow, or
 * a message to a fixed agent to the agent's procedure.
 *
 * @param {Object} draft
 * @returns {Promise<{refusal: TurnRefusal}|{answer: Object}|null>}
 */
export async function handOffToWorkflow(draft) {
  const { request } = draft;
  const procedure = draft.agent?.procedure || null;
  // A fixed agent's run is its workflow, never the model's own loop: a
  // rebuilt turn, a wake, "Run again" or a resume after a connect is refused.
  if (
    procedure &&
    (request.storedQuestion || request.wake || request.runAgain || draft.connectResume?.record)
  ) {
    return refused(
      409,
      'An agent with a fixed procedure starts its workflow only from a new message.',
      {
        code: 'AGENT_PROCEDURE_NOT_AVAILABLE'
      }
    );
  }
  // A rebuilt turn was not handed to a workflow when it was posted.
  if (request.storedQuestion) return null;
  trackSession(request.chatId, {
    appId: request.appId,
    userSessionId: request.client?.sessionId,
    userAgent: request.client?.userAgent
  });
  if (procedure) {
    const started = await startAgentProcedure({
      procedure,
      app: draft.requestApp,
      messages: [request.message],
      conversation: draft.conversation,
      chatId: request.chatId,
      appId: request.appId,
      messageId: request.messageId,
      modelId: draft.settings.modelId,
      user: draft.user,
      clientLanguage: draft.language,
      persistence: draft.persistence
    });
    if (started.statusCode >= 400) {
      return refused(started.statusCode, started.response.error ?? started.response.message, {
        code: started.response.code
      });
    }
    return { answer: started.response };
  }
  // A project test hands nothing on: an @mention stays plain text, for
  // the workflow would run with its own projects (#3309).
  let mention = { handled: false };
  if (!draft.projectTest) {
    const turn = {
      messages: [request.message],
      conversation: draft.conversation,
      chatId: request.chatId,
      appId: request.appId,
      messageId: request.messageId,
      modelId: draft.settings.modelId,
      user: draft.user,
      clientLanguage: draft.language,
      persistence: draft.persistence
    };
    // A filled-in form first: the text beside it may hold an `@` of its own.
    mention = await startWorkflowFromForm({ ...turn, replacedMessage: draft.replacedMessage });
    if (!mention.handled) mention = await tryHandleMentionWorkflow(turn);
  }
  if (!mention.handled) return null;
  // A refusal carries its status; its body is `{ error, code }` or `{ message }`.
  if (mention.statusCode >= 400) {
    return refused(mention.statusCode, mention.response.error ?? mention.response.message, {
      code: mention.response.code
    });
  }
  return { answer: mention.response };
}

/**
 * Work until done: the goal of the message, when it asks for one. Only in a
 * chat of an agent, with the feature `goalRuns` on, and for a message with
 * text: anything else is refused, never run as a plain turn.
 *
 * @param {Object} draft
 * @returns {Object|null}
 */
function resolveGoal(draft) {
  const { request } = draft;
  draft.goal = null;
  if (!request.goal) return null;
  const unavailable = message => refused(400, message, { code: 'GOAL_NOT_AVAILABLE' });
  if (!draft.agent) return unavailable('Only a chat of an agent can work until done.');
  if (draft.agent.procedure) {
    return unavailable('An agent with a fixed procedure follows its workflow, step by step.');
  }
  if (!isFeatureEnabled(GOAL_RUNS_FEATURE, configCache.getFeatures?.() || {})) {
    return unavailable('Working until done is switched off.');
  }
  // A goal that goes on in a new run has no message: its text is the one the
  // server stored with the event that woke the chat.
  const continued =
    request.wake?.type === GOAL_CONTINUE_EVENT_TYPE && typeof request.wake.fields?.goal === 'string'
      ? request.wake.fields.goal
      : '';
  const goal = goalOf({
    text:
      typeof request.message?.content === 'string' && request.message.content
        ? request.message.content
        : continued,
    doneWhen: request.goal.doneWhen
  });
  if (!goal) return unavailable('A goal needs a message that says it.');
  draft.goal = goal;
  return null;
}

/**
 * The goal of the paused run a message answers (a clarification, a tool
 * approval): the answer carries no goal, but the run it continues still works
 * until done. The goal is the question that started that run, with the
 * condition stored on it (`metadata.goal`). Only for an agent chat with the
 * feature on; anything else continues as it was.
 *
 * @param {Object} draft
 * @returns {Promise<null>}
 */
export async function resumeGoal(draft) {
  if (draft.goal || !draft.agent) return null;
  const paused = draft.answeredClarification || draft.approvals?.pausedTurn || null;
  if (!paused || !isValidRunId(paused.runId)) return null;
  if (!isFeatureEnabled(GOAL_RUNS_FEATURE, configCache.getFeatures?.() || {})) return null;
  const stored = await draft.repository?.getMessages?.(draft.request.chatId).catch(() => null);
  const messages = Array.isArray(stored?.messages) ? stored.messages : [];
  let at = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.runId === paused.runId) {
      at = index;
      break;
    }
  }
  for (let index = at - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'assistant' && message.runId && message.runId !== paused.runId) break;
    if (message?.role !== 'user') continue;
    if (!message.metadata?.goal) continue;
    draft.goal = goalOf({
      text: typeof message.content === 'string' ? message.content : '',
      doneWhen: message.metadata.goal.doneWhen
    });
    break;
  }
  return null;
}

/**
 * The steps of the preparation, in the order they run. A step answers with a
 * refusal or an answer, which ends the preparation, or with null.
 */
const PREPARE_STEPS = Object.freeze([
  authorizeTurn,
  scopeProjects,
  resolveGoal,
  checkStorage,
  resolveOwner,
  prepareResumes,
  resumeGoal,
  forkHistory,
  resolveVariablesAndScopes,
  readUploads,
  buildConversation,
  // Before the guardrails: they check what is sent against the routed model.
  routeModel,
  checkFailoverOffer,
  readFailoverChoice,
  // A model picked by hand, in enforce mode: cleared for the chat, or a way out.
  enforceModelClearance,
  checkGuardrails,
  // After the guardrails: a message they refuse is never sent, so it is not
  // counted. Never refuses.
  observeModelRouting,
  // After the guardrails: a message they refuse answers no question and
  // cancels none (the person may still edit it or send it anyway).
  settlePendingClarifications,
  describePersistence,
  handOffToWorkflow
]);

/**
 * The prepared turn of a draft that passed every step.
 *
 * @param {Object} draft
 * @returns {PreparedTurn}
 */
function preparedTurnOf(draft) {
  const { request, settings, chatProjects, projectTest } = draft;
  return {
    chatId: request.chatId,
    appId: request.appId,
    messageId: request.messageId,
    user: draft.user,
    language: draft.language,
    requestOptions: {
      appId: request.appId,
      modelId: settings.modelId,
      messages: draft.conversation,
      style: settings.style,
      outputFormat: settings.outputFormat,
      language: draft.language,
      bypassAppPrompts: request.bypassAppPrompts,
      thinkingEnabled: settings.thinkingEnabled,
      thinkingLevel: settings.thinkingLevel,
      thinkingThoughts: settings.thinkingThoughts,
      enabledTools: settings.enabledTools,
      websearchEnabled: settings.websearchEnabled,
      subAgentsEnabled: settings.subAgentsEnabled,
      imageAspectRatio: settings.imageAspectRatio,
      imageQuality: settings.imageQuality,
      requestedSkills: request.requestedSkills,
      documentIds: request.documentIds,
      voiceMode: request.voiceMode,
      user: draft.user,
      chatId: request.chatId,
      projectId: chatProjects.containerId,
      attachedProjectIds: chatProjects.attachedIds,
      ...(projectTest ? { testProjectId: projectTest.projectId } : {}),
      integrationScopes: draft.integrationScopes,
      integrationSearches: draft.integrationSearches,
      // The routing decision ("Automatisch"): the request builder runs the
      // turn on its model or not at all.
      routing: draft.routing || null,
      // An accepted failover offer: the same, for the model offered.
      ...(draft.failover ? { acceptedFailover: draft.failover } : {}),
      // Failovers of this chat switch on their own (the person's choice).
      ...(draft.failoverAuto ? { failoverAuto: true } : {}),
      // Enforce mode: the level a model taking over must be cleared for.
      ...(draft.failoverLevel ? { failoverLevel: draft.failoverLevel } : {}),
      // The only place `resolvedApp` is set: the chat turn is the one way to
      // run an app that is not published (see `scopeProjects`).
      resolvedApp: draft.requestApp
    },
    routing: draft.routing || null,
    // An accepted failover offer: the answer says which model it replaced.
    ...(draft.failover ? { failover: draft.failover } : {}),
    // Failovers of this chat switch on their own (the person's choice).
    ...(draft.failoverAuto ? { failoverAuto: true } : {}),
    // Enforce mode: the level this turn's model calls are held to, and the way
    // out the person chose (a rebuilt turn is checked with it again).
    ...(draft.clearanceLevel ? { clearanceLevel: draft.clearanceLevel } : {}),
    ...(draft.clearanceOverride ? { clearanceOverride: draft.clearanceOverride } : {}),
    personalApp: draft.personalApp,
    agent: draft.agent ?? null,
    // Work until done: the goal the turn's checks read.
    goal: draft.goal ?? null,
    // A temporary chat never goes on by itself (`agents/goalContinuation.js`).
    temporary: draft.temporary === true,
    auditSubject: draft.auditSubject,
    persistence: draft.persistence,
    toolApproval: draft.toolApproval,
    commitApproval: draft.approvals.commit || null,
    commitConnectResume: draft.connectResume.commit || null,
    // "Run again" of a call whose outcome is unknown: `{ runId, callId, fileScopes? }`.
    runAgain: request.runAgain || null,
    // The event that woke the chat: it enters the transcript as data.
    wake: request.wake || null,
    // A message written instead of that choice: `{ runId, needs }` of the answer before.
    afterAttention: draft.afterAttention || null,
    // A turn that answers a paused one (a clarification, a tool approval)
    // continues that run, so one answer is one run.
    pausedTurn: draft.answeredClarification || draft.approvals.pausedTurn || null,
    priorContext: draft.priorContext,
    resendsHistory: draft.resendsHistory,
    includesHistory: draft.includesHistory !== false,
    // What the person confirmed of the guardrails (`checkGuardrails`), for the model calls.
    guardrailPrecheck: draft.guardrailPrecheck || null,
    promptMessage: draft.promptMessage,
    mcpAppContext: request.mcpAppContext,
    // Only a client that draws the approval card can answer one.
    canApproveTools: request.toolApprovalCapable === true,
    clientTimezone: request.clientTimezone || null,
    origin: request.origin,
    sessionId: request.client?.sessionId
  };
}

/**
 * Prepare a chat turn: everything that can refuse it before anything is told
 * to its reader.
 *
 * The principal is passed resolved, next to the plain reference in the
 * request. Resolving it again from the reference would change who the turn
 * runs as: the groups of a signed-in user come from the token of the request,
 * and an anonymous caller is its guest cookie, which is bound to the very
 * object the request carries (`chatOwner.js`).
 *
 * @param {TurnRequest} request
 * @param {Object} host
 * @param {Object} [host.user] - The resolved principal `request.principalRef` names.
 * @param {Object} [host.appMemoKey] - An opaque object the decision on a personal app is
 *   memoised on; the turn never reads it. The chat route passes its request, so the turn
 *   reuses the decision of the route's gate (`userAppAccessRequired`). A caller without a
 *   request leaves it out.
 * @param {(key: string, params: Object, language: string) => Promise<string>} host.getLocalizedError
 * @param {(params: {chatId: string, user: Object, lastMessage: Object}) =>
 *   Promise<{runId: string, interactionId: string}|null>} host.settleClarifications - Answers
 *   or supersedes the chat's pending questions for the new message, and names the run the
 *   message answered a question of. The chat route hands in `settleChatClarifications` of
 *   `routes/chat/sessionRoutes.js`, which reads no request. It stays in the route module
 *   because it decides through run access (`authorizeInteraction`, intent `answer`) and the
 *   route inventory lists every route module that does (`RUN_ACCESS_ROUTE_FILES`). The first
 *   caller without an HTTP request, a next turn made of an answer's leftover, gets it from the
 *   host of the turn that left the messages (`runPreparedTurn`, `host.leftover`).
 * @returns {Promise<TurnPreparation>}
 */
export async function prepareTurn(
  request,
  { user, getLocalizedError, settleClarifications, appMemoKey }
) {
  if (typeof getLocalizedError !== 'function' || typeof settleClarifications !== 'function') {
    throw new TypeError('prepareTurn needs getLocalizedError and settleClarifications');
  }
  if (Object.hasOwn(request, 'files')) {
    throw new TypeError('A turn request carries its uploads on its message, not in `files`');
  }
  const named = principalRefOf(user);
  const ref = request.principalRef;
  if (ref?.type !== named.type || ref?.id !== named.id) {
    throw new TypeError('The principal of a turn request is not the user it is prepared for');
  }
  const draft = { request, user, getLocalizedError, settleClarifications, appMemoKey };
  for (const step of PREPARE_STEPS) {
    const ended = await step(draft);
    if (ended) return ended;
  }
  return { turn: preparedTurnOf(draft) };
}

/**
 * A stream of the caller's own that a turn is told on, as `openChatPostStream`
 * of `sse.js` answers it.
 *
 * @typedef {Object} TurnStream
 * @property {() => boolean} isOpen - The reader is still there.
 * @property {(envelope: Object) => boolean} write - Write a frame past the turn's emitter.
 * @property {(runId: string) => boolean} hasEnded - The run said its last word on this stream.
 * @property {() => void} end
 */

/**
 * Where a turn is told, beyond the chat's own stream. Without a sink, or with
 * one that opens no stream, the frames of the turn go to the stream the chat
 * holds (`GET /api/apps/{appId}/chat/{chatId}`), if any.
 *
 * @typedef {Object} TurnSink
 * @property {(turn: {chatId: string, runId: string, durable: boolean}) => TurnStream} [open] -
 *   Opens the caller's own stream. This is the commit point: from here on a
 *   refusal or a failure is told as frames on that stream, which the turn ends.
 * @property {(outcome: TurnOutcome) => void} [answer] - Called with the outcome of a
 *   turn that was not told on a stream of the sink, before the turn lets go of
 *   the chat (its durable mark, an approval or a connect to put back). A
 *   caller that answers a request does so here.
 */

/**
 * How a turn ended.
 *
 * @typedef {Object} TurnOutcome
 * @property {'ran'|'failed'|'refused'|'abandoned'|'superseded'} status - `ran`: the turn
 *   ran to its end, whatever that end was; its run told it. `failed`: the model request
 *   could not be built, or the turn threw after its stream was open. `refused`:
 *   the approval, the connect or the chat's container refused the turn when it
 *   was about to run. `abandoned`: the reader of a temporary chat left before
 *   the turn started. `superseded`: a next turn made of an answer's leftover found
 *   a newer turn holding the chat and yielded to it; nothing of it was stored.
 * @property {boolean} told - The outcome was told on the sink's own stream;
 *   nothing is left to answer.
 * @property {{message: string, code?: string}} [error] - `failed`: the localized
 *   message and the code of a model request that could not be built.
 * @property {TurnRefusal} [refusal] - `refused`
 * @property {Object} [result] - `ran`: what `ChatService.runTurn` answered.
 */

/**
 * The error a refusal is thrown as: the same `ServiceError` a route answers.
 *
 * @param {TurnRefusal} refusal
 * @returns {ServiceError}
 */
export function refusalError(refusal) {
  return new ServiceError(refusal.code, refusal.message, {
    status: refusal.status,
    details: refusal.details
  });
}

/**
 * Tell a refusal or a failure on the turn's own stream, when no status line
 * can carry it any more.
 *
 * @param {Object} run - The state of the running turn
 * @param {Error} error
 */
function tellLate(run, error) {
  // A run that already ended on this stream has said its last word.
  if (run.stream.hasEnded(run.streamRunId)) return;
  for (const frame of lateRefusalFrames(run.turn.chatId, run.streamRunId, error)) {
    run.stream.write(frame);
  }
}

/**
 * The outcome of a turn that was refused when it was about to run.
 *
 * @param {Object} run
 * @param {{status: number, message: string, code?: string}} refusal
 * @returns {TurnOutcome}
 */
function refusedOutcome(run, refusal) {
  return {
    status: 'refused',
    told: Boolean(run.stream),
    ...refused(refusal.status, refusal.message, { code: refusal.code })
  };
}

/**
 * The commit point: from here the turn owns the chat, its run has a name, and
 * the caller's own stream is open.
 *
 * @param {Object} run
 * @returns {Promise<null>}
 */
async function commitTurn(run) {
  const { turn, sink } = run;
  const { chatId, persistence, pausedTurn } = turn;
  // The answer reaches the reader over the chat's stream only. In
  // cluster mode that stream may be held by another worker, opened a
  // moment ago — before this worker heard of it — so make sure it is
  // known here before the turn's first frame is routed (#3674). With no
  // stream anywhere the turn still runs and is stored; its frames have
  // nowhere to go.
  //
  // A turn told on a stream of its caller needs none of that: its frames
  // are written to that stream, which this worker holds.
  if (!sink?.open) await locateChatClient(chatId);

  // From here the turn owns the chat. A kept chat's turn has to survive
  // the browser closing — its answer is written to the store either way —
  // so the three paths that abort a run on disconnect must leave it alone
  // until the turn releases the mark (`releaseTurn`). A temporary chat's turn
  // is not: like the ephemeral turn it replaces, it stops when nobody is left
  // to read it, so an anonymous or incognito visitor who closes the tab is
  // not billed for the rest.
  if (!persistence.temporary) {
    markChatDurable(chatId);
    run.durable = true;
  }

  // The person wrote: a follow-up of the chat that asked to be cancelled then
  // (`cancelOn: user_message`) is cancelled before the turn runs. An answer to
  // a paused run is not a new message.
  if (!persistence.temporary && !pausedTurn && !turn.wake) {
    await cancelFollowUpsForTurn({ chatId, by: turn.user?.id ?? null });
  }

  // Note that `hasChatClient` (inside `locateChatClient`) refreshed
  // lastActivity on the existing map entry in place rather than
  // replacing it: the SSE GET handler pins that object reference via
  // `myEntry` to identify a stale `req.on('close')` after a reconnect,
  // and replacing the entry would defeat that check, letting a dead
  // socket's close handler bail out and leak the Map entry +
  // activeRequests controller for up to 5 minutes until
  // cleanupInactiveClients evicts it.
  //
  // The turn's run is named before its model request is built (#3622): while
  // the prompt is built, the refresh of outdated project documents it
  // waits for is shown on that run, and the turn then runs as it (or
  // fails as it, so the status line ends with the turn).
  //
  // A turn that answers a paused one (a clarification, a tool approval) is
  // named after the paused run: it continues that run, so one answer is one
  // run (`ChatService.runTurn` falls back to a new id when the run cannot be
  // continued).
  run.continuesRun = Boolean(pausedTurn && isValidRunId(pausedTurn.runId));
  // A next turn made of an answer's leftover runs as the run the chat was
  // claimed for when that answer let go of it (`chatSteering.js`).
  // A turn that runs as a job runs as the job's run (`host.jobRunId`).
  run.runId = run.continuesRun
    ? pausedTurn.runId
    : run.host.runId || run.host.jobRunId || newRunId('chat');
  // The commit point of a stream of the caller: its headers go out now, so the
  // wait for outdated documents already streams. From here on a refusal is a
  // `stream/error` frame (see the catch of `runPreparedTurn`).
  if (sink?.open) {
    run.stream = sink.open({ chatId, runId: run.runId, durable: !persistence.temporary });
    run.streamRunId = run.runId;
    // Whether the reader is still there when a durable turn ends (the
    // stored answer is marked unread otherwise): this stream, or a GET
    // the client re-attached with after losing it.
    persistence.clientConnected = () => run.stream.isOpen() || hasChatClient(chatId);
  }
  return null;
}

/**
 * The run context of a person's chat turn, or null when none can be built (a
 * principal without resolved permissions: the run service then refuses the
 * run, and the turn ends as a failed turn).
 *
 * @param {Object} turn
 * @returns {Readonly<Object>|null}
 */
function turnRunContext(turn) {
  if (turn.wake) {
    const woken = wokenRunContext(turn.user, {
      origin: turn.wake.origin,
      generation: turn.wake.generation,
      taint: turn.wake.taint === true,
      agent: turn.agent
    });
    return woken.ok ? woken.context : null;
  }
  const resolved = requestRunContext(turn.user, { agent: turn.agent });
  return resolved.ok ? resolved.context : null;
}

/** Sub-agents a wake marker names at most, and the length of a name. */
const MAX_WAKE_SUB_AGENTS = 10;
const MAX_WAKE_TITLE_CHARS = 120;

/**
 * The sub-agent whose report a wake took in, from the fields the server set
 * on the report (`delegation/report.js`): its run, the title the server gave
 * it, how it ended and its stored report. Never the report's text.
 *
 * @param {WakeRequest} wake
 * @returns {{runId: string, title?: string, state?: string, reportId?: string}|null}
 */
function wakeSubAgentOf(wake) {
  const fields = wake?.fields && typeof wake.fields === 'object' ? wake.fields : {};
  if (typeof fields.child !== 'string' || !fields.child) return null;
  const text = value => (typeof value === 'string' && value ? value : null);
  const title = text(fields.title);
  return {
    runId: fields.child,
    ...(title ? { title: title.slice(0, MAX_WAKE_TITLE_CHARS) } : {}),
    ...(text(fields.state) ? { state: fields.state } : {}),
    ...(text(fields.report) ? { reportId: fields.report } : {})
  };
}

/**
 * What the answer of a woken turn records of the event that woke it: ids,
 * the origin and the times, never its text. A wake by reports also names the
 * sub-agents that reported (`subAgents`, ten at most).
 *
 * @param {WakeRequest} wake
 * @returns {{eventId: string, origin: string, type: string, scheduledAt: string,
 *   dueAt?: string, reports?: number, subAgents?: Object[]}}
 */
export function wakeMarkerOf(wake) {
  const more = Array.isArray(wake.more) ? wake.more.length : 0;
  const subAgents =
    wake.type === 'delegate.report'
      ? [wake, ...(Array.isArray(wake.more) ? wake.more : [])]
          .map(wakeSubAgentOf)
          .filter(Boolean)
          .slice(0, MAX_WAKE_SUB_AGENTS)
      : [];
  return {
    eventId: wake.eventId,
    origin: wake.origin,
    type: wake.type,
    scheduledAt: wake.createdAt,
    ...(wake.dueAt ? { dueAt: wake.dueAt } : {}),
    // How many sub-agent reports the wake took in.
    ...(wake.type === 'delegate.report' ? { reports: 1 + more } : {}),
    ...(subAgents.length > 0 ? { subAgents } : {}),
    // Which new run of a goal this is (`agents/goalContinuation.js`).
    ...(wake.type === GOAL_CONTINUE_EVENT_TYPE && Number.isInteger(wake.fields?.continuation)
      ? { continuation: wake.fields.continuation }
      : {})
  };
}

/**
 * The seam that ends a turn of an agent: a goal is checked first, any other
 * answer that does not say how the task ended is followed by one question, on
 * the turn's model and as the turn's principal.
 *
 * @param {Object} turn
 * @param {Object} prep
 * @returns {Object}
 */
function agentEndSeam(turn, prep) {
  if (turn.goal) return finishRunSeam();
  return finishRunSeam({
    question: endQuestion({
      model: prep.model,
      user: turn.user,
      llm: defaultLlmClient,
      language: turn.language,
      chatId: turn.chatId,
      appId: turn.appId
    })
  });
}

/**
 * The seam of the goal loop of a turn: its checks run on the turn's model, as
 * the turn's principal. A goal that reaches a limit of the run goes on in a
 * new run of the chat while `runs.autonomous.maxContinuations` allows it.
 *
 * @param {Object} turn
 * @param {Object} prep
 * @param {string} runId
 * @returns {Object}
 */
function goalLoopSeam(turn, prep, runId) {
  return goalSeam({
    continueGoal: continuationDecider(
      { ...turn, runId },
      {
        features: configCache.getFeatures?.() || {},
        platform: configCache.getPlatform?.() || {}
      }
    ),
    check: (messages, signal) =>
      runGoalCheck({
        goal: turn.goal,
        messages,
        model: prep.model,
        user: turn.user,
        llm: defaultLlmClient,
        signal,
        language: turn.language,
        chatId: turn.chatId,
        appId: turn.appId
      })
  });
}

/**
 * Build the model request of the turn (`assemble/fromApp.js`, `assembleTurn`,
 * around `ChatService.prepareChatRequest`) and, on the run service, the run
 * spec it runs with.
 *
 * @param {Object} run
 * @returns {Promise<TurnOutcome|null>}
 */
async function buildModelRequest(run) {
  const { turn } = run;
  const refreshStatus = new RunStreamEmitter({ streamId: turn.chatId, runId: run.runId });
  // Whether the turn runs on the run service is decided here, once, and
  // travels with the turn: the chat host never reads the switch again.
  run.onRunService = chatOnRunService();
  // On the run service the turn runs in a context of its own: the person's
  // request, frozen. The request is still built for the request's own
  // principal (`turn.user`): the context's is a frozen copy with the same id,
  // and what is bound to the request's object — a guest's identity, which
  // quota and usage are charged to (`chatOwner.guestIdOf`) — is not on it.
  const context = run.onRunService ? turnRunContext(turn) : null;
  // A woken turn runs only on the run service, in its own context.
  if (turn.wake && !context) {
    return refusedOutcome(run, {
      status: 409,
      code: 'FOLLOWUP_UNAVAILABLE',
      message: 'The chat cannot be woken while runs are switched off.'
    });
  }
  const prep = await assembleTurn({
    chatService: run.host.chatService,
    principal: turn.user,
    request: {
      ...turn.requestOptions,
      // Only a person's chat turn may hand work to sub-agents: an MCP, A2A
      // or scheduled run of the app gets a chat id too, but no chat to report to.
      // And only while the person has not switched sub-agents off for the chat.
      offersDelegation: turn.requestOptions?.subAgentsEnabled !== false,
      // Follow-ups wake the chat later: only a saved chat can be woken.
      // and only a run on the run service, whose taint the follow-up carries.
      offersFollowUps: run.onRunService === true && turn.persistence?.temporary !== true,
      // A run a follow-up woke may tell the person something (`notify_user`):
      // nobody watches its answer. A run a sub-agent's report woke may not:
      // what it would say comes from a report, which no person checked.
      offersNotify: turn.wake?.origin === 'followup',
      onKnowledgeRefresh: ({ total, done }) =>
        refreshStatus.emit(SSE_V2_EVENTS.TOOL_PROGRESS, {
          phase: KNOWLEDGE_REFRESH_PHASE,
          data: { total, done }
        })
    }
  });
  if (prep.success) {
    run.prep = prep.data;
    run.spec = context ? turnRunSpec({ context, prep: prep.data, caller: 'chat' }) : null;
    return null;
  }
  const message = await run.host.getLocalizedError(
    prep.error.code || 'internalError',
    {},
    turn.language
  );
  emitFailedRun(turn.chatId, {
    messageId: turn.messageId,
    code: prep.error.code,
    message,
    // Not the paused run's id: a second request answering the same
    // pause must not end the run the first one may be continuing.
    runId: run.continuesRun ? null : run.runId
  });
  // A stream of the caller carried those frames itself.
  return {
    status: 'failed',
    told: Boolean(run.stream),
    error: { message, code: prep.error.code }
  };
}

/**
 * Take the call this message resumes after a connect, exactly once. A turn
 * refused after this, before its loop started, puts it back (`releaseTurn`).
 *
 * @param {Object} run
 * @returns {Promise<TurnOutcome|null>}
 */
async function takeResumedCall(run) {
  const { turn } = run;
  if (!turn.commitConnectResume) return null;
  const committed = await turn.commitConnectResume();
  if (committed.refusal) {
    emitFailedRun(turn.chatId, {
      runId: run.runId,
      messageId: turn.messageId,
      code: committed.refusal.code,
      message: committed.refusal.message
    });
    // The failed run's frames (with the code) were the answer on a stream of the caller.
    return refusedOutcome(run, committed.refusal);
  }
  run.connectResume = committed.resume;
  run.restoreConnect = committed.restore;
  return null;
}

/**
 * Answer the approval this message carries, now that the turn can run. A turn
 * refused after this, before its loop started, puts the approval back
 * (`releaseTurn`).
 *
 * @param {Object} run
 * @returns {Promise<TurnOutcome|null>}
 */
async function answerApproval(run) {
  const { turn } = run;
  if (!turn.commitApproval) return null;
  const committed = await turn.commitApproval();
  if (committed.refusal) {
    emitFailedRun(turn.chatId, {
      // Not the paused run's id: a refused second answer must not end
      // the run the first one is continuing.
      runId: run.continuesRun ? null : run.runId,
      messageId: turn.messageId,
      code: committed.refusal.code,
      message: committed.refusal.message
    });
    // The failed run's frames (with the code) were the answer on a stream of the caller.
    return refusedOutcome(run, committed.refusal);
  }
  turn.toolApproval.grants = committed.grants;
  turn.toolApproval.resume = committed.resume;
  run.restoreApproval = committed.restore;
  return null;
}

/**
 * A temporary chat's reader that went away while the turn was prepared has
 * nobody left to answer: the disconnect could not abort a turn that had not
 * started yet.
 *
 * @param {Object} run
 * @returns {TurnOutcome|null}
 */
function stopForNobody(run) {
  if (run.stream && !run.stream.isOpen() && run.turn.persistence.temporary) {
    return { status: 'abandoned', told: true };
  }
  return null;
}

/**
 * What the logs of the turn record about it (`buildLogData` of
 * `ChatService.runTurn`). The model and the messages are known once the model
 * request is built.
 *
 * @param {Object} run
 * @returns {(streaming: boolean, extra?: Object) => Object}
 */
function logDataOf(run) {
  const { turn } = run;
  return (streaming, extra = {}) => ({
    messageId: turn.messageId,
    appId: turn.appId,
    modelId: run.model?.id,
    sessionId: turn.chatId,
    userSessionId: turn.sessionId,
    user: turn.user,
    messages: run.llmMessages,
    options: {
      style: turn.requestOptions.style,
      outputFormat: turn.requestOptions.outputFormat,
      language: turn.language,
      streaming
    },
    ...extra
  });
}

/**
 * Run the turn through the shared chat service. The turn streams over the
 * chat's channel and this resolves once it ended.
 *
 * @param {Object} run
 * @returns {Promise<TurnOutcome>}
 */
async function runModelTurn(run) {
  const { turn, prep, host } = run;
  const { promptMessage, mcpAppContext } = turn;
  run.model = prep.model;
  // What open MCP App views reported since the last turn; model-only.
  appendMcpAppContext(prep.llmMessages, mcpAppContext);
  run.llmMessages = prep.llmMessages;

  // Skills in force this turn are announced on the run: the usable
  // subset the request builder put in the system prompt, never a skill
  // the app or the user may not use. Each says who brought it in (the
  // user's `/name` or composer pick, the app, or an earlier message).
  const activatedSkills = announcedSkills(prep.activeSkills);

  // The prompt holds the history the last answer's context counted only
  // when the file budget left nothing of it out. A next turn resends this
  // prompt as it is only when, besides, nothing in it is this turn's
  // alone: the app's prompt template around the message, a host item
  // rendered from the request, what open views reported.
  const historyFilesOmitted = prep.historyFilesOmitted > 0;
  const turnOnlyContext = Boolean(
    (promptMessage?.promptTemplate && promptMessage?.variables) ||
    promptMessage?.hostContext ||
    renderMcpAppContext(mcpAppContext)
  );
  // The turn runs a personal app: note its use, and which revision of its
  // instructions this chat ran with (one audit entry per chat and revision).
  if (turn.personalApp) {
    await noteUserAppRun({
      req: turn.auditSubject,
      chatId: turn.chatId,
      userApp: turn.personalApp
    });
  }
  const buildLogData = logDataOf(run);
  await logInteraction('chat_request', buildLogData(true));

  // The model calls of this run read what the person confirmed.
  // A chat in the browser can be shown that an answer was withdrawn; a spoken
  // answer cannot be unsaid (#4435).
  const releasePrecheck = holdTurnPrecheck(run.runId, turn.guardrailPrecheck, {
    // Only a typed message of a person has a reader watching it arrive: a
    // follow-up or a child's report is read later, as it was stored.
    canWithdraw:
      turn.origin === 'person' &&
      !turn.wake &&
      !isVoiceTurn({
        voiceMode: turn.requestOptions?.voiceMode,
        platform: configCache.getPlatform(),
        features: configCache.getFeatures()
      })
  });
  // A routed turn, or a checked one in enforce mode: every model call made for
  // the chat while it runs goes only to a model cleared for that level (`LLMClient`).
  const releaseLevel = holdChatLevel(turn.chatId, turn.routing?.level ?? turn.clearanceLevel);
  let result;
  try {
    result = await host.chatService.runTurn({
      ...(run.spec ? { spec: run.spec } : {}),
      onRunService: run.onRunService,
      prep,
      chatId: turn.chatId,
      messageId: turn.messageId,
      runId: run.runId,
      ...(run.continuesRun
        ? { continueRun: { interactionId: turn.pausedTurn.interactionId } }
        : {}),
      activatedSkills,
      streaming: true,
      buildLogData,
      timeoutMs: host.timeoutMs,
      getLocalizedError: host.getLocalizedError,
      language: turn.language,
      user: turn.user,
      persistence: turn.persistence,
      toolApproval: turn.toolApproval,
      connectResume: run.connectResume,
      canApproveTools: turn.canApproveTools,
      ...(turn.clientTimezone ? { clientTimezone: turn.clientTimezone } : {}),
      priorContext: historyFilesOmitted ? null : turn.priorContext,
      promptResent: turn.resendsHistory && !historyFilesOmitted && !turnOnlyContext,
      historyIncluded: turn.includesHistory !== false,
      startsLeftover: Boolean(host.leftover),
      // A next turn made of a leftover runs as the run the chat was claimed for,
      // and yields to a newer turn instead of superseding it.
      claimed: Boolean(host.runId),
      // The job the turn runs as was stopped: the turn stops, also when that
      // came before it registered.
      ...(host.abortSignal ? { abortSignal: host.abortSignal } : {}),
      // The job is continued after a restart, from its journal.
      ...(host.restartResume ? { restartResume: host.restartResume } : {}),
      // "Run again": the transcript of the run that stopped, with its call again.
      ...(turn.runAgain ? { runAgain: turn.runAgain } : {}),
      // A woken turn: the event that woke it enters the transcript as data.
      ...(turn.wake ? { wake: turn.wake } : {}),
      // What the run's start says of it: ids, origin and times, never its text.
      ...(turn.wake ? { wakeMarker: wakeMarkerOf(turn.wake) } : {}),
      // A message instead of that choice: the model is told the outcome is unknown.
      ...(turn.afterAttention ? { afterAttention: turn.afterAttention } : {}),
      // The job is put back at a shutdown: an abort for it stores no answer.
      ...(host.releaseOnAbort ? { releaseOnAbort: host.releaseOnAbort } : {}),
      // Work until done: the goal loop, checked after each answer, under the
      // limits of a run that works on its own (`runs.autonomous`).
      ...(turn.goal ? { goalRun: true } : {}),
      // The agent's to-do list (`todo_write`), its end (`finish_run`) and, for a goal,
      // the goal loop.
      ...(turn.agent || turn.goal
        ? {
            extraSeams: [
              ...(turn.agent ? [todoSeam(), agentEndSeam(turn, prep)] : []),
              ...(turn.goal ? [goalLoopSeam(turn, prep, run.runId)] : [])
            ]
          }
        : {})
    });
  } finally {
    releasePrecheck();
    releaseLevel();
  }
  // Claimed for this turn, but a newer turn took the chat first: nothing of it
  // was stored or told.
  if (result?.superseded) return { status: 'superseded', told: false, result };
  // Refused at persistence: the chat's container changed under the
  // turn (`settleUserTurn`), and nothing of it was stored.
  if (result?.refusal) {
    const outcome = refusedOutcome(run, {
      status: 409,
      message: result.refusal.message,
      code: result.refusal.code
    });
    // The failed run's frames, when ChatService emitted them, were the answer on a
    // stream of the caller; a refusal before the run started has none and is told now.
    if (run.stream) tellLate(run, refusalError(outcome.refusal));
    // Without a stream of the caller (a 202 that went out before the turn ran),
    // the chat's stream is where the person learns of it, as of any refusal
    // that comes after the commit point.
    else if (!result.refusalTold) {
      emitFailedRun(turn.chatId, {
        // Not the paused run's id: the run another answer continues must not end.
        runId: run.continuesRun ? null : run.runId,
        messageId: turn.messageId,
        code: outcome.refusal.code,
        message: outcome.refusal.message
      });
    }
    // What the run needs to go on (a resume that stopped at a call whose
    // outcome is unknown names it): ids only, for the job's record.
    if (Array.isArray(result.refusal.needs)) outcome.needs = result.refusal.needs;
    return outcome;
  }
  return { status: 'ran', told: Boolean(run.stream), result };
}

/**
 * The steps of a run, in the order they run. A step answers with the outcome
 * that ends the turn, or with null.
 */
const RUN_STEPS = Object.freeze([
  commitTurn,
  buildModelRequest,
  takeResumedCall,
  answerApproval,
  stopForNobody,
  runModelTurn
]);

/**
 * Let go of the chat. The turn is over however it ended, so a disconnect from
 * here on has nothing to protect and should abort again.
 *
 * @param {Object} run
 * @returns {Promise<void>}
 */
async function releaseTurn(run) {
  const { turn } = run;
  try {
    if (run.durable) clearChatDurable(turn.chatId);
    // Answered, but the turn was refused (or failed) before its loop
    // could run the call: put the approval back, with its answer, so the
    // same decision can be sent again.
    if (run.restoreApproval && !turn.toolApproval?.started) await run.restoreApproval();
    // Never after the loop started: the call may have run.
    if (run.restoreConnect && !run.connectResume?.started) await run.restoreConnect();
  } finally {
    // Ended however the restores went: the reader is waiting for it.
    run.stream?.end();
    // A run refused late ended with frames written straight to the
    // stream, past the emit observer that frees its partial state.
    if (run.streamRunId) dropRun(run.streamRunId);
  }
}

/**
 * The turn request of a next turn made of an answer's leftover: the same chat,
 * app and sender as the turn that left it, and its text as the message. What
 * it leaves out is what the chat was last answered with (`chatTurnSettings`).
 *
 * @param {PreparedTurn} previous - The turn whose answer left the messages.
 * @param {Object} first - The first message of the leftover (its id names the turn's message).
 * @param {string} text - The text of the next turn.
 * @returns {TurnRequest}
 */
function leftoverTurnRequest(previous, first, text) {
  return {
    chatId: previous.chatId,
    appId: previous.appId,
    principalRef: principalRefOf(previous.user),
    messageId: first.id,
    message: { role: 'user', content: text, messageId: first.id },
    language: previous.language,
    clientTimezone: previous.clientTimezone,
    toolApprovalCapable: previous.canApproveTools,
    // The person wrote it while the answer was being written.
    origin: 'person',
    ...(previous.sessionId ? { client: { sessionId: previous.sessionId } } : {})
  };
}

/**
 * Whether the next turn stored its question: then its run started, and what
 * it was made of is already the chat's question (told `steer/applied` with
 * `nextRunId`), whatever became of the run afterwards.
 *
 * @param {string} chatId
 * @param {string} runId - The next turn's run.
 * @returns {Promise<boolean>} true as well when the chat cannot be read: a text
 *   given back that is stored already is sent twice, a text kept that is not is lost
 *   only from the composer
 */
async function questionStored(chatId, runId) {
  try {
    const { messages } = await getChatRepository().getMessages(chatId);
    return messages.some(message => message.role === 'user' && message.runId === runId);
  } catch {
    return true;
  }
}

/**
 * Whether a workflow an `@mention` started stored the message as its question
 * (under its own run, with the message's id as `clientMessageId`).
 *
 * @param {string} chatId
 * @param {string} messageId - The id of the next turn's question.
 * @returns {Promise<boolean>} true as well when the chat cannot be read, as for
 *   {@link questionStored}
 */
async function mentionQuestionStored(chatId, messageId) {
  try {
    const { messages } = await getChatRepository().getMessages(chatId);
    return messages.some(
      message => message.role === 'user' && message.clientMessageId === messageId
    );
  } catch {
    return true;
  }
}

/**
 * A next turn that could not start: its messages are dropped (the client gives
 * their text back) and the chat it was claimed for is let go of. A turn that
 * stored its question before it failed keeps it: its messages stay sent, and
 * its run let go of the chat itself.
 *
 * @param {PreparedTurn} previous
 * @param {{runId: string, fromRunId: string}} leftover
 * @param {Object[]} first - The messages that were to be the turn's question.
 * @param {string} [reason='not_started'] - one of `STEER_DROP_REASONS`
 */
async function abandonLeftoverTurn(previous, leftover, first, reason = 'not_started') {
  const stored = await questionStored(previous.chatId, leftover.runId);
  if (!stored) dropSteers(leftover.fromRunId, first, reason);
  dropSteers(leftover.runId, closeSteering(leftover.runId), reason);
  if (stored) return;
  // Let go of only while the next turn's run still holds it: a newer turn's claim stays.
  await getChatRepository()
    .releaseRun(previous.chatId, leftover.runId, { activeRunId: null, status: 'active' })
    .catch(error =>
      logger.warn('Chat claimed for a next turn not let go of', {
        component: COMPONENT,
        chatId: previous.chatId,
        runId: leftover.runId,
        error: error.message
      })
    );
}

/**
 * Start the leftover of an answer as the next turn, in the run the chat was
 * claimed for. The turn that left it already told which messages are the
 * question and queued the rest in the new run (`chatSteering.createLeftover`).
 * A turn that cannot start lets go of the chat and drops its messages, so the
 * client gives their text back. A turn that finds a newer one holding the chat
 * (a message the person sent while this one was prepared) yields to it and never
 * supersedes it (`ChatService.runTurn`, `claimed`); its messages are dropped as
 * `superseded`.
 *
 * The host is the one of the turn that left the messages: the same chat
 * service, localized errors, model timeout and clarification settling.
 *
 * @param {PreparedTurn} previous
 * @param {{runId: string, fromRunId: string, first: Object[], text: string}} leftover
 * @param {Object} host - see {@link runPreparedTurn}
 * @returns {Promise<TurnOutcome|null>} never rejects
 */
async function startLeftoverTurn(previous, leftover, host) {
  const { first, text } = leftover;
  // Every message of the question was removed while the answer ended: there
  // is no question; the chat is let go of.
  if (first.length === 0) {
    await abandonLeftoverTurn(previous, leftover, first);
    return null;
  }
  // A next turn takes the chat's run claim like a post: a message the person
  // posted since took it first, and this turn yields to it.
  const claim = await claimLeftoverTurn(previous, leftover);
  if (!claim.ok) {
    await abandonLeftoverTurn(previous, leftover, first, 'superseded');
    return { status: 'superseded', told: false };
  }
  try {
    const prepared = await prepareTurn(leftoverTurnRequest(previous, first[0], text), {
      user: previous.user,
      getLocalizedError: host.getLocalizedError,
      settleClarifications: host.leftover.settleClarifications
    });
    if (prepared.answer) {
      // An `@workflow` mention the workflow took: it stored the message as its
      // question and holds the chat now; nothing waits for a run that will not
      // start. A mention refused on the chat's stream answers the same way but
      // stored nothing: the chat is let go of and the text given back.
      if (await mentionQuestionStored(previous.chatId, first[0].id)) {
        dropSteers(leftover.runId, closeSteering(leftover.runId), 'not_started');
      } else {
        await abandonLeftoverTurn(previous, leftover, first);
      }
      return null;
    }
    if (prepared.refusal) {
      logger.info('Next turn of messages sent while answering refused', {
        component: COMPONENT,
        chatId: previous.chatId,
        runId: leftover.runId,
        code: prepared.refusal.code
      });
      await abandonLeftoverTurn(previous, leftover, first);
      return null;
    }
    const outcome = await runPreparedTurn(prepared.turn, {
      chatService: host.chatService,
      getLocalizedError: host.getLocalizedError,
      timeoutMs: host.timeoutMs,
      runId: leftover.runId,
      leftover: host.leftover,
      endClaim: claim.end
    });
    // A newer message took the chat while this turn was being prepared: it
    // wins, and the text of this one is given back.
    if (outcome.status === 'superseded') {
      await abandonLeftoverTurn(previous, leftover, first, 'superseded');
      return outcome;
    }
    // Refused or failed before its run stored the question: the run told the
    // stream; the chat is let go of and the text given back.
    if (outcome.status !== 'ran') await abandonLeftoverTurn(previous, leftover, first);
    return outcome;
  } catch (error) {
    logger.error('Next turn of messages sent while answering failed', {
      component: COMPONENT,
      chatId: previous.chatId,
      runId: leftover.runId,
      error
    });
    await abandonLeftoverTurn(previous, leftover, first);
    return null;
  } finally {
    // Ended once the turn is over (`runPreparedTurn` ends it first; this covers
    // a turn that never got that far).
    await claim.end();
  }
}

/**
 * Claim the chat for a next turn made of an answer's leftover (`chatRunClaim.js`).
 *
 * @param {PreparedTurn} previous
 * @param {{runId: string}} leftover
 * @returns {Promise<{ok: boolean, end: () => Promise<void>}>}
 */
async function claimLeftoverTurn(previous, leftover) {
  const nothing = async () => {};
  if (!isClaimableChatId(previous.chatId)) return { ok: true, end: nothing };
  const claims = getChatRunClaims();
  try {
    const claimed = await claims.claim({
      chatId: previous.chatId,
      runId: leftover.runId,
      ownerId: previous.persistence?.ownerId,
      origin: 'person',
      inMemory: true
    });
    if (!claimed.ok) return { ok: false, end: nothing };
    return { ok: true, end: endOnce(() => claims.end(previous.chatId, leftover.runId)) };
  } catch (error) {
    logger.warn('The chat could not be claimed for a next turn', {
      component: COMPONENT,
      chatId: previous.chatId,
      runId: leftover.runId,
      error: error.code || error.message
    });
    return { ok: false, end: nothing };
  }
}

/**
 * A function that runs `fn` once; later calls wait for the first. A failure is
 * logged, never thrown: the claim of a turn that could not be marked ended is
 * ended by the reader that finds its job final, or on the ground `exited`.
 *
 * @param {() => Promise<unknown>} fn
 * @returns {() => Promise<void>}
 */
export function endOnce(fn) {
  let done = null;
  return () => {
    if (!done) {
      done = Promise.resolve()
        .then(fn)
        .then(
          () => {},
          error =>
            logger.warn('The run claim of a chat could not be ended', {
              component: COMPONENT,
              error: error?.code || error?.message
            })
        );
    }
    return done;
  };
}

/** End the turn's claim on the chat (`host.endClaim`), when it has one. */
async function endTurnClaim(host) {
  if (typeof host?.endClaim === 'function') await host.endClaim();
}

/**
 * Run a prepared turn to its end, and let go of the chat.
 *
 * Without a stream of the caller, a refusal just before the turn runs (the
 * approval, the connect, the chat's container: `refused`) and a model request
 * that could not be built (`failed`, with `error`) are the returned outcome,
 * which is also handed to `sink.answer`; any other failure is thrown. The
 * caller answers all of them. On a stream of the caller they are told there as
 * frames, and the outcome says so (`told`).
 *
 * @param {PreparedTurn} turn - From {@link prepareTurn}; a prepared turn runs once.
 * @param {Object} host
 * @param {TurnSink|null} [host.sink] - Where the turn is told beyond the chat's own stream.
 * @param {Object} host.chatService - The `ChatService` that builds the model request and
 *   runs the turn.
 * @param {(key: string, params: Object, language: string) => Promise<string>} host.getLocalizedError
 * @param {number} host.timeoutMs - The request timeout of a model call.
 * @param {string|null} [host.runId] - The run the turn runs as, when the chat was claimed for
 *   it already (a next turn made of a leftover); a new one otherwise.
 * @param {string|null} [host.jobRunId] - The run of the job the turn runs as (an in-memory
 *   or a stored job, `chatTurnJob.js`); unlike `runId` it yields to nothing.
 * @param {AbortSignal|null} [host.abortSignal] - Stops the turn (the job it runs as was
 *   cancelled); a signal that is aborted already stops it as it registers.
 * @param {{attempt: number, reason: string, fileScopes?: Object[]}|null} [host.restartResume] - The
 *   job the turn runs as was picked up after a restart: the turn continues from the run's journal
 *   (`ChatHost`, `services/run/jobs/resume.js`) instead of from its question.
 * @param {(() => boolean)|null} [host.releaseOnAbort] - Asked when the turn was stopped: true when
 *   the job is put back for the next process (a shutdown), so the turn stores no answer and does
 *   not end its run.
 * @param {() => Promise<void>} [host.endClaim] - Ends the turn's run claim on the chat; called
 *   once the turn is over, before a next turn made of its leftover claims the chat.
 * @param {{settleClarifications: Function}|null} [host.leftover] - Given, the messages the
 *   person sent into the answer and the answer did not read become the next turn of a kept
 *   chat, started here with this same host once this turn let go of the chat
 *   ({@link startLeftoverTurn}); the outcome carries it as `nextTurn`, a promise that never
 *   rejects. `settleClarifications` is what {@link prepareTurn} takes for that turn. Left
 *   out, they are dropped and the client is told (`steer/dropped`).
 * @returns {Promise<TurnOutcome>}
 */
export async function runPreparedTurn(turn, host) {
  let outcome;
  try {
    outcome = await runTurnOnce(turn, host);
  } finally {
    // The turn is over: its claim on the chat ends before a next turn claims it.
    await endTurnClaim(host);
  }
  const leftover = outcome.status === 'ran' ? outcome.result?.leftover : null;
  if (leftover && host.leftover) {
    // Not awaited: the caller has answered its request, and the next turn is
    // told on the chat's stream like any turn without a stream of its own.
    outcome.nextTurn = startLeftoverTurn(turn, leftover, host);
  }
  return outcome;
}

/**
 * {@link runPreparedTurn} without the next turn.
 *
 * @param {PreparedTurn} turn
 * @param {Object} host - see {@link runPreparedTurn}
 * @returns {Promise<TurnOutcome>}
 */
async function runTurnOnce(
  turn,
  {
    sink = null,
    chatService,
    getLocalizedError,
    timeoutMs,
    runId = null,
    jobRunId = null,
    leftover = null,
    abortSignal = null,
    restartResume = null,
    releaseOnAbort = null
  }
) {
  const run = {
    turn,
    sink,
    host: {
      chatService,
      getLocalizedError,
      timeoutMs,
      runId,
      jobRunId,
      leftover,
      abortSignal,
      restartResume,
      releaseOnAbort
    },
    durable: false,
    stream: null,
    streamRunId: null,
    restoreApproval: null,
    restoreConnect: null,
    connectResume: null,
    spec: null,
    onRunService: false
  };
  try {
    let outcome = null;
    for (const step of RUN_STEPS) {
      outcome = await step(run);
      if (outcome) break;
    }
    if (!outcome.told) sink?.answer?.(outcome);
    return outcome;
  } catch (error) {
    // Without a stream of its own the caller answers: a refusal and a
    // failing model call are answered as they are.
    if (!run.stream) throw error;
    const expected = error instanceof ServiceError || isLLMError(error);
    // Only an unexpected failure is logged here.
    if (!expected) logger.error('Error in app chat', { component: COMPONENT, error });
    // Past the commit point the status line is gone: the refusal is a frame.
    tellLate(run, error);
    return { status: 'failed', told: true };
  } finally {
    await releaseTurn(run);
  }
}
