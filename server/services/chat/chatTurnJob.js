// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A chat turn as a job (#3777, #2712): both chat routes start a turn here.
 *
 * 1. **Claim.** The turn takes the chat's run claim before anything else
 *    (`chatRunClaim.js`): one run per chat. A chat that has a run answers
 *    `CHAT_BUSY` (409); the old route (`POST /api/apps/{appId}/chat/{chatId}`)
 *    keeps its contract instead: it stops the running turn, waits until its
 *    claim ended, and claims like a post. With `platform.runs.chatJobs` off
 *    (and so with the kill switch) the old route takes no claim at all: the
 *    v5.7.2 path, where the newer turn supersedes in the process.
 * 2. **Prepare.** `prepareTurn` checks the turn and refuses it as before; a
 *    refusal ends the claim. A message that stops the running turn (the old
 *    route, or `onBusy: 'supersede'`) is prepared before the stop instead, so
 *    a message that is refused leaves the running answer alone.
 * 3. **Run.** With `platform.runs.chatJobs` off, and always for a temporary,
 *    guest or anonymous chat, a program's call, a turn that answers a paused
 *    one or carries what cannot be stored (pictures, sound, the item a host
 *    shows, what open MCP App views reported) and an app with a legacy
 *    `workflow_*` tool, the turn runs as an **in-memory job** of this process:
 *    `runPreparedTurn` here, `resumable: false`, no stored record. Otherwise it
 *    is a **stored job**: the run is admitted (`RunExecutor.submit`), its
 *    question is stored with a turn snapshot ({@link turnSnapshotOf}) under the
 *    chat lock, and the executor claims the job; its host rebuilds the turn
 *    from the stored question and the snapshot through `prepareTurn` and runs
 *    it (`runPreparedTurn`). The turn then outlives its request.
 *
 * The process that submitted a job claims it at once and tells the turn on the
 * caller's own request (its stream, or the old route's answer at the end). A
 * job that another process claims (the submitter's pool was full) is told on
 * the chat's stream, like any turn without a stream of its own.
 *
 * Nothing secret is stored: the snapshot and the job hold ids and settings,
 * never a token, a key or message text. Integration tokens are resolved again
 * from the principal when the job runs.
 *
 * @module services/chat/chatTurnJob
 */
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { isValidId } from '../../utils/pathSecurity.js';
import runLog, { newRunId, isValidRunId } from '../loop/RunLog.js';
import { isAnonymousUser } from '../loop/runIdentity.js';
import { isDeepStrictEqual } from 'node:util';
import { abortChatRequest, hasActiveChatRequest, hasChatClient } from '../../sse.js';
import { getStreamRun, RunStreamEmitter } from '../loop/RunStream.js';
import { SSE_V2_EVENTS } from '../../../shared/runEvents.js';
import { abortCause, abortReason } from './abortCause.js';
import { authorizeChat } from './chatAccess.js';
import { resolveChatOwner } from './chatOwner.js';
import { resolveChatStorage } from './chatPersistence.js';
import { answerOfRun, getChatRepository, normalizeChatVariables } from './ChatRepository.js';
import { settleAssistantTurn, settleUserTurn } from './chatMaterializer.js';
import { emitFailedRun } from './failedRun.js';
import { INTERRUPTED_MESSAGE, RUN_INTERRUPTED } from './chatRecovery.js';
import { CHAT_BUSY, getChatRunClaims, isClaimableChatId } from './chatRunClaim.js';
import {
  endOnce,
  prepareTurn,
  principalRefOf,
  refusalError,
  runPreparedTurn
} from './chatTurnStart.js';
import { resolveAppForChat } from '../userApps/resolveApp.js';
import { chatJobs } from '../run/RunService.js';
import { ROUTER_ID } from '../../../shared/routing/levels.js';
import { principalTypeOf } from '../run/principalTypes.js';
import { findUserRecord } from '../scheduler/tasks/ownerPrincipal.js';
import { runAgentIdOf } from '../agents/runAgentRef.js';
import { APP_TURN_SOURCE } from '../run/jobs/recipes.js';
import { LEASE_LOST, currentHold } from '../run/jobs/fencing.js';

const COMPONENT = 'chatTurnJob';

/** The source of a chat turn's recipe (`services/run/jobs/recipes.js`). */
export { APP_TURN_SOURCE };

/** The kind of a chat turn's job. */
export const CHAT_TURN_KIND = 'chat';

/** The version of the turn snapshot on a stored question. */
export const TURN_SNAPSHOT_VERSION = 1;

/** How long the old route waits for the turn it stops before it answers `CHAT_BUSY`. */
export const SUPERSEDE_WAIT_MS = 15_000;

/**
 * How often the old route stops the turn again while it waits: a turn still
 * being prepared has nothing to stop yet, and is stopped once it registers.
 */
const SUPERSEDE_RESTOP_MS = 200;

/** How often the old route looks whether the turn it stopped has ended. */
const SUPERSEDE_POLL_MS = 50;

/** The marker of a question that carried the app's own prompt template (`promptTemplate`). */
export const APP_PROMPT_TEMPLATE = 'app';

/** How long the host of a job waits for its question to be stored by the submitter. */
const QUESTION_WAIT_MS = 5_000;

const LEGACY_WORKFLOW_TOOL_PREFIX = 'workflow_';

/** Most entries of a list the snapshot keeps. */
const MAX_SNAPSHOT_LIST = 50;

/**
 * What the process that took the request lends the job it submitted: who
 * asked (the request's own principal, with what its token carried), where the
 * turn is told, and how the caller learns the outcome. Never stored.
 *
 * @type {Map<string, Object>}
 */
const localTurns = new Map();

/** The chat service and the helpers a job's turn runs with when no request lent its own. */
const defaults = {
  chatService: null,
  getLocalizedError: null,
  timeoutMs: undefined,
  settleClarifications: null
};

/**
 * Set what a job's turn runs with when the process that runs it took no
 * request for it (the chat routes call this when they are registered).
 *
 * @param {Object} options
 * @param {Object} [options.chatService]
 * @param {Function} [options.getLocalizedError]
 * @param {number} [options.timeoutMs]
 * @param {Function} [options.settleClarifications]
 */
export function configureChatTurnJobs(options = {}) {
  for (const key of Object.keys(defaults)) {
    if (options[key] !== undefined) defaults[key] = options[key];
  }
}

// ---------------------------------------------------------------------------
// The turn snapshot
// ---------------------------------------------------------------------------

function idsOf(list) {
  if (!Array.isArray(list)) return [];
  return [
    ...new Set(list.filter(item => typeof item === 'string' && isValidId(item)).slice(0, 100))
  ].slice(0, MAX_SNAPSHOT_LIST);
}

function nameOf(value, max = 200) {
  return typeof value === 'string' && value && value.length <= max ? value : undefined;
}

function compact(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

/**
 * The routing decision as a snapshot keeps it: ids and closed words only.
 *
 * @param {Object|null|undefined} routing
 * @returns {Object|undefined}
 */
function routingSnapshotOf(routing) {
  if (!routing || typeof routing !== 'object') return undefined;
  const modelId = nameOf(routing.modelId);
  const level = nameOf(routing.level, 64);
  if (!modelId || !level) return undefined;
  return compact({
    router: ROUTER_ID,
    modelId,
    level,
    because: nameOf(routing.because, 40) ?? null,
    kinds: Array.isArray(routing.kinds)
      ? routing.kinds.filter(kind => nameOf(kind, 64)).slice(0, MAX_SNAPSHOT_LIST)
      : [],
    sticky: routing.sticky === true,
    // The route and the judge's result: a rebuilt turn shows them without asking again.
    route:
      routing.route && ROUTE_SOURCES.has(routing.route.source)
        ? { id: nameOf(routing.route.id, 64) ?? null, source: routing.route.source }
        : undefined,
    judge: JUDGE_STATUSES.has(routing.judge) ? routing.judge : undefined,
    // Enforce mode answered with a cleared model instead of the one picked.
    rerouted: nameOf(routing.rerouted?.from) ? { from: nameOf(routing.rerouted.from) } : undefined
  });
}

const CLEARANCE_KINDS = new Set(['expert', 'dismiss', 'confirm', 'review']);

/** The way out of a model that is not cleared, as a rebuild checks it again. */
function clearanceSnapshotOf(override) {
  if (!override || !CLEARANCE_KINDS.has(override.kind)) return undefined;
  const reason = typeof override.reason === 'string' ? override.reason.slice(0, 500) : undefined;
  // The chat's level the way out was given for: a rebuild at a higher level
  // asks the person again.
  return compact({ kind: override.kind, reason, level: nameOf(override.level, 64) });
}

const ROUTE_SOURCES = new Set(['pattern', 'judge', 'default']);
const JUDGE_STATUSES = new Set(['ok', 'other', 'timeout', 'error', 'skipped']);

/**
 * The turn snapshot stored on the question of a job: the non-secret inputs a
 * rebuild needs that the stored chat does not hold already. The model, the
 * style, the output format, the language, the client's time zone, whether the
 * client draws approval cards, the integrations the turn names, the files it
 * carries, the skills and documents it asks for. Never a token, a key or text.
 *
 * What the chat stores with the question (its settings, variables, projects)
 * is read from the chat when the turn is rebuilt.
 *
 * Whether the message carried the app's prompt template is kept as a marker
 * (`promptTemplate: 'app'`); the template itself is the app's configuration
 * and is read from the app again when the turn is rebuilt. Whether it carried
 * variables of its own is kept as `variables: true`; their values are the
 * chat's, stored with the question.
 *
 * @param {Object} turn - A prepared turn (`prepareTurn`)
 * @param {Object} [options]
 * @param {boolean} [options.appPromptTemplate] - The message carried the app's prompt template
 * @param {boolean} [options.messageVariables] - The message carried variables
 * @returns {Object}
 */
export function turnSnapshotOf(turn, { appPromptTemplate = false, messageVariables = false } = {}) {
  const options = turn.requestOptions || {};
  const fileIds = idsOf(
    (turn.persistence?.attachments || []).map(entry => entry?.id || entry?.fileId)
  );
  return compact({
    v: TURN_SNAPSHOT_VERSION,
    // A routed turn is posted as "Automatisch" with its decision, which a
    // rebuild checks again and never makes a second time.
    modelId: turn.routing ? ROUTER_ID : nameOf(options.modelId),
    routing: routingSnapshotOf(turn.routing),
    // An accepted failover offer: a rebuild checks it again.
    failoverFrom: turn.failover?.mode === 'ask' ? nameOf(turn.failover.requested) : undefined,
    // Enforce mode: the way out the person chose; a rebuild checks it again.
    clearanceOverride: clearanceSnapshotOf(turn.clearanceOverride),
    style: nameOf(options.style),
    outputFormat: nameOf(options.outputFormat, 40),
    language: nameOf(turn.language, 40),
    clientTimezone: nameOf(turn.clientTimezone, 64) ?? null,
    toolApprovalCapable: turn.canApproveTools === true,
    integrationIds: Object.keys(options.integrationScopes || {})
      .filter(id => isValidId(id))
      .slice(0, MAX_SNAPSHOT_LIST),
    fileIds,
    requestedSkills: Array.isArray(options.requestedSkills)
      ? options.requestedSkills
          .filter(name => typeof name === 'string' && name.length <= 64)
          .slice(0, 10)
      : undefined,
    documentIds: Array.isArray(options.documentIds) ? idsOf(options.documentIds) : undefined,
    voiceMode: options.voiceMode === true ? true : undefined,
    // Work until done: the goal is the question, its condition is stored on it (`metadata.goal`).
    goal: turn.goal ? true : undefined,
    bypassAppPrompts: options.bypassAppPrompts === true ? true : undefined,
    promptTemplate: appPromptTemplate ? APP_PROMPT_TEMPLATE : undefined,
    variables: messageVariables ? true : undefined
  });
}

/**
 * The turn request a job's turn is rebuilt from: its stored question and the
 * snapshot on it. What the snapshot leaves out is what the chat was answered
 * with when the question was stored (`chatTurnSettings`).
 *
 * @param {Object} params
 * @param {Object} params.recipe - The job's recipe
 * @param {Object} params.question - The stored user message
 * @param {Object} params.chat - The stored chat
 * @param {Object} params.user - The principal the turn runs as
 * @param {Object} [params.client] - What the request said about its connection
 * @param {Object|null} [params.app] - The app the turn runs: a question that carried the
 *   app's prompt template carries it again (`app.prompt`)
 * @returns {import('./chatTurnStart.js').TurnRequest}
 */
export function turnRequestOfStored({ recipe, question, chat, user, client, app = null }) {
  const snapshot = question.turn || {};
  const integrationIds = Array.isArray(snapshot.integrationIds) ? snapshot.integrationIds : [];
  const storedScopes = chat?.settings?.integrationScopes || {};
  const integrationScopes = Object.fromEntries(
    integrationIds
      .filter(id => typeof storedScopes[id] === 'string')
      .map(id => [id, storedScopes[id]])
  );
  // The search the chat's integrations search inside, as stored with the chat.
  const storedSearches = chat?.settings?.integrationSearches;
  const integrationSearches =
    storedSearches && typeof storedSearches === 'object'
      ? Object.fromEntries(
          integrationIds.filter(id => storedSearches[id]).map(id => [id, storedSearches[id]])
        )
      : null;
  return {
    chatId: recipe.chatId,
    appId: recipe.appId,
    principalRef: principalRefOf(user),
    messageId: question.clientMessageId ?? null,
    message: {
      role: 'user',
      content: typeof question.content === 'string' ? question.content : '',
      ...(question.clientMessageId ? { messageId: question.clientMessageId } : {}),
      fileIds: Array.isArray(snapshot.fileIds) ? snapshot.fileIds : [],
      ...(snapshot.promptTemplate === APP_PROMPT_TEMPLATE && app?.prompt
        ? { promptTemplate: app.prompt }
        : {}),
      // The variables it carried are the chat's now, stored with it.
      ...(snapshot.variables === true && chat?.variables ? { variables: chat.variables } : {})
    },
    storedQuestion: { id: question.id },
    // The guardrails the person overruled when the question was posted.
    ...(Array.isArray(question.guardrailOverrides) && question.guardrailOverrides.length > 0
      ? { storedGuardrailOverrides: question.guardrailOverrides }
      : {}),
    modelId: snapshot.modelId,
    ...(snapshot.routing && typeof snapshot.routing === 'object'
      ? { storedRouting: snapshot.routing }
      : {}),
    ...(typeof snapshot.failoverFrom === 'string' ? { failoverFrom: snapshot.failoverFrom } : {}),
    ...(clearanceSnapshotOf(snapshot.clearanceOverride)
      ? { clearanceOverride: clearanceSnapshotOf(snapshot.clearanceOverride) }
      : {}),
    style: snapshot.style,
    outputFormat: snapshot.outputFormat,
    language: snapshot.language,
    clientTimezone: snapshot.clientTimezone ?? null,
    toolApprovalCapable: snapshot.toolApprovalCapable === true,
    ...(integrationIds.length > 0 ? { integrationScopes } : {}),
    ...(integrationSearches ? { integrationSearches } : {}),
    origin: 'person',
    ...(snapshot.requestedSkills ? { requestedSkills: snapshot.requestedSkills } : {}),
    ...(snapshot.documentIds ? { documentIds: snapshot.documentIds } : {}),
    ...(snapshot.voiceMode ? { voiceMode: true } : {}),
    ...(snapshot.goal === true
      ? {
          goal:
            typeof question.metadata?.goal?.doneWhen === 'string'
              ? { doneWhen: question.metadata.goal.doneWhen }
              : {}
        }
      : {}),
    ...(snapshot.bypassAppPrompts ? { bypassAppPrompts: true } : {}),
    ...(client ? { client } : {})
  };
}

// ---------------------------------------------------------------------------
// In memory or stored
// ---------------------------------------------------------------------------

function isGuest(user) {
  return isAnonymousUser(user) || principalRefOf(user).type === 'guest';
}

function hasAny(value) {
  if (Array.isArray(value)) return value.length > 0;
  return Boolean(value);
}

function offersLegacyWorkflow(app) {
  const tools = Array.isArray(app?.tools) ? app.tools : [];
  return tools.some(tool => {
    const id = typeof tool === 'string' ? tool : tool?.id;
    return typeof id === 'string' && id.startsWith(LEGACY_WORKFLOW_TOOL_PREFIX);
  });
}

/**
 * Why a turn runs as an in-memory job, or null when it runs as a stored job.
 *
 * @param {Object} params
 * @param {import('./chatTurnStart.js').TurnRequest} params.request
 * @param {Object} params.user
 * @param {Object|null} params.chat - The stored chat, null for a new one
 * @param {Object|null} params.app - The app the turn runs
 * @param {Object} [params.platform]
 * @param {boolean} [params.temporary] - A new chat would be temporary (`resolveChatStorage`)
 * @returns {string|null}
 */
export function inMemoryReason({ request, user, chat, app, platform, temporary }) {
  if (!chatJobs(platform)) return 'switch';
  if (isGuest(user)) return 'guest';
  if (principalTypeOf(user) !== 'user') return 'client';
  if (chat ? chat.temporary === true : temporary === true) return 'temporary';
  if (request.testProjectId !== undefined) return 'temporary';
  const message = request.message || {};
  if (message.approvalResponse || message.clarificationResponse || message.connectResume) {
    return 'answers';
  }
  // "Run again" continues the transcript of a run that stopped; it has no question to store.
  if (request.runAgain) return 'answers';
  if (hasAny(message.imageData) || hasAny(message.audioData) || message.hostContext) {
    return 'unstorable';
  }
  if (request.mcpAppContext && Object.keys(request.mcpAppContext).length > 0) return 'unstorable';
  // A prompt template is stored only as the marker that it was the app's own.
  if (message.promptTemplate && app && !isAppPromptTemplate(message.promptTemplate, app)) {
    return 'unstorable';
  }
  if (offersLegacyWorkflow(app)) return 'legacyWorkflow';
  return null;
}

/** Whether a message's prompt template is the app's own (`app.prompt`, as the client sends it). */
export function isAppPromptTemplate(promptTemplate, app) {
  return Boolean(promptTemplate) && isDeepStrictEqual(promptTemplate, app?.prompt ?? null);
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

function busyError(holder) {
  return new ServiceError(
    CHAT_BUSY,
    'An answer is still being written in this chat; wait until it has finished, or stop it',
    { status: 409, ...(holder?.runId ? { details: { runId: holder.runId } } : {}) }
  );
}

/** Whether the holder of a claim is the caller (the claims are filed under the chat's owner). */
function sameOwner(holder, ownerId) {
  return !holder?.ownerId || String(holder.ownerId) === String(ownerId);
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Stop the run a chat has (the old route's supersede). The cause names the run
 * that replaces it, as a supersede always did. The stored job of the holder is
 * cancelled once (`cancelJob`); its turn, wherever it is, is stopped through
 * the chat's request, which a turn still being prepared does not have yet, so
 * the caller stops it again until it ended.
 */
async function stopHolder(chatId, holder, runId, { cancelJob, via }) {
  const cause = abortCause('superseded', { via, related: { runId } });
  abortChatRequest(chatId, cause, { before: Date.now() });
  if (cancelJob && holder?.runId && !holder.inMemory) {
    await cancelChatJob(chatId, holder.runId, 'SUPERSEDED').catch(() => false);
  }
}

/**
 * Whether a claim was taken after this post was sent: another post that
 * superseded at the same moment, and got the chat first.
 */
function claimedSince(holder, sentAt) {
  const at = typeof holder?.at === 'string' ? Date.parse(holder.at) : Number.NaN;
  return Number.isFinite(at) && at > sentAt;
}

/**
 * Cancel the stored job of a chat's run. A queued job ends without its host,
 * so its question gets the answer that says it was stopped and the claim ends
 * here; a running one does both itself.
 *
 * @returns {Promise<boolean>} Whether a job was asked to stop
 */
async function cancelChatJob(chatId, runId, code) {
  const { getRunExecutor } = await import('../run/jobs/RunExecutor.js');
  const executor = getRunExecutor();
  if (!executor) return false;
  const result = await executor.cancel(runId, { by: 'owner', code });
  if (result?.settled) {
    await chatTurnJobEnded(
      { runId, recipe: { chatId } },
      { state: 'cancelled', code, message: 'The answer was stopped before it started.' }
    );
  }
  return true;
}

/**
 * Claim the chat, and with `supersede` stop the run it has and wait for its
 * end first (`SUPERSEDE_WAIT_MS`). The holder is stopped again while the wait
 * lasts; a claim another post took meanwhile, or took after this post was sent
 * (`sentAt`), is never stopped, and the post answers `CHAT_BUSY`.
 */
async function claimChat(claims, params, { supersede, waitMs, via, sentAt }) {
  const claimed = await claims.claim(params);
  // A chat somebody else holds (a new chat id they claimed first) is never stopped.
  if (claimed.ok || !supersede || !sameOwner(claimed.holder, params.ownerId)) return claimed;
  // Two posts that supersede at the same moment: the later one does not stop
  // the run the earlier one has just started.
  if (claimedSince(claimed.holder, sentAt)) return claimed;
  const holder = claimed.holder;
  const until = Date.now() + waitMs;
  let stoppedAt = null;
  while (Date.now() < until) {
    if (stoppedAt === null || Date.now() - stoppedAt >= SUPERSEDE_RESTOP_MS) {
      await stopHolder(params.chatId, holder, params.runId, {
        cancelJob: stoppedAt === null,
        via
      });
      stoppedAt = Date.now();
    }
    await sleep(SUPERSEDE_POLL_MS);
    const { busy, claim } = await claims.state(params.chatId);
    if (busy && claim?.seq === holder?.seq) continue;
    // The holder ended: claim like a post. When another post took the chat
    // first, that is busy, as the old route says.
    return claims.claim(params);
  }
  return claimed;
}

/**
 * Stop the turn of this process that holds a chat without a claim (an app chat
 * POST with `platform.runs.chatJobs` off, the v5.7.2 path) and wait until it
 * let go of the chat (`supersede` on the messages route).
 *
 * @param {string} chatId
 * @param {string|null} runId - The run that replaces it
 * @param {Object} options
 * @param {number} options.until
 * @param {string} options.via
 * @param {ChatRunClaims} [options.claims] - Given before this post claimed: a claim
 *   that shows up meanwhile is another post's, whose turn is never stopped
 * @returns {Promise<boolean>} Whether the chat is free before `until`
 */
async function stopUnclaimedTurn(chatId, runId, { until, via, claims = null }) {
  let stoppedAt = null;
  while (hasActiveChatRequest(chatId)) {
    if (Date.now() >= until) return false;
    if (claims && stoppedAt !== null && (await claims.state(chatId)).busy) return false;
    if (stoppedAt === null || Date.now() - stoppedAt >= SUPERSEDE_RESTOP_MS) {
      abortChatRequest(chatId, abortCause('superseded', { via, related: { runId } }), {
        before: Date.now()
      });
      stoppedAt = Date.now();
    }
    await sleep(SUPERSEDE_POLL_MS);
  }
  return true;
}

/**
 * The messages route's supersede of a turn that holds the chat without a claim
 * (an app chat POST with `platform.runs.chatJobs` off): stop it and wait for
 * its end before claiming. A chat with a live claim is left to `claimChat`.
 *
 * @returns {Promise<boolean>} Whether such a turn was stopped and has ended
 * @throws {ServiceError} `CHAT_BUSY` when it did not end in time
 */
async function supersededUnclaimed(
  claims,
  chatId,
  { supersede, onBusy, platform, runId, until, via }
) {
  if (supersede || onBusy !== 'supersede' || chatJobs(platform)) return false;
  if (!hasActiveChatRequest(chatId) || (await claims.state(chatId)).busy) return false;
  if (!(await stopUnclaimedTurn(chatId, runId, { until, via, claims }))) {
    throw busyError(unclaimedHolder(chatId));
  }
  return true;
}

/** The run of a turn that holds a chat in this process without a claim, for `CHAT_BUSY`. */
function unclaimedHolder(chatId) {
  const runId = getStreamRun(chatId)?.runId;
  return typeof runId === 'string' ? { runId } : null;
}

/** Whether the chat has a stored document; when that cannot be read, it is taken as stored. */
async function chatExists(chatId) {
  try {
    return Boolean(await getChatRepository().getChat(chatId));
  } catch {
    return true;
  }
}

/**
 * Prepare a turn that takes no run claim, and run it in memory (`runInMemory`).
 * Its run id is minted here, so the caller can name the run at once.
 */
async function startUnclaimed(request, ctx, prepareHost, preparedBefore = null) {
  const prepared = preparedBefore ?? (await prepareTurn(request, prepareHost));
  if (prepared.refusal || prepared.answer) return prepared;
  return runInMemory(prepared.turn, { ...ctx, runId: newRunId('chat'), endClaim: null });
}

/**
 * Start a chat turn: claim the chat, prepare the turn, run it as an in-memory
 * or a stored job.
 *
 * The app chat POST (`supersede`) with `platform.runs.chatJobs` off, and so
 * with the kill switch `chatOnRunService: false`, keeps the v5.7.2 path: it
 * takes no claim, and a second message supersedes the running one in the
 * process (`ChatHost._register`). So does a chat that cannot be claimed (no
 * storage, an id the claims cannot key); there the new route answers
 * `CHAT_BUSY` from the in-process check, or with `onBusy: 'supersede'` stops
 * the turn of this process and starts its own once it ended (nothing can be
 * claimed there, so two such posts at the same moment are not told apart).
 *
 * @param {import('./chatTurnStart.js').TurnRequest} request
 * @param {Object} ctx
 * @param {Object} ctx.user - The resolved principal of the request
 * @param {Object} [ctx.appMemoKey] - See `prepareTurn`
 * @param {Object} ctx.chatService
 * @param {Function} ctx.getLocalizedError
 * @param {Function} ctx.settleClarifications
 * @param {number} ctx.timeoutMs
 * @param {Object|null} [ctx.sink] - Where the turn is told (`runPreparedTurn`)
 * @param {boolean} [ctx.supersede=false] - Stop a running turn of the chat instead of
 *   answering `CHAT_BUSY` (the old route's contract)
 * @param {'steer'|'queue'|'supersede'} [ctx.onBusy] - What the messages route was asked to
 *   do with a chat that has a run. `supersede` stops the run and waits for its end, as the old
 *   route does, but always through the claim; `steer` and `queue` start nothing here: the
 *   route hands the message to the running answer when this answers `CHAT_BUSY`
 * @param {number} [ctx.waitMs] - How long a supersede waits
 * @param {boolean} [ctx.lend=true] - Lend the job this request's principal and stream when
 *   this process runs it; false rebuilds the turn only from what is stored, as a process that
 *   took no request for it does (the rebuild test)
 * @returns {Promise<{refusal: Object}|{answer: Object}|{runId: string, stored: boolean,
 *   local: boolean, done: Promise<Object>|null}>} `done`: the outcome of a turn this process
 *   runs (`TurnOutcome`); it rejects as `runPreparedTurn` throws
 */
export async function startChatTurn(request, ctx) {
  const {
    user,
    appMemoKey,
    getLocalizedError,
    settleClarifications,
    sink = null,
    supersede = false,
    onBusy,
    waitMs = SUPERSEDE_WAIT_MS
  } = ctx;
  const prepareHost = { user, getLocalizedError, settleClarifications, appMemoKey };
  const { chatId } = request;
  const platform = configCache.getPlatform();
  const runCtx = { ...ctx, sink };
  // The app chat POST without stored chat jobs: the v5.7.2 path, no claim.
  if (supersede && !chatJobs(platform)) return startUnclaimed(request, runCtx, prepareHost);
  // The messages route's supersede: the old route's stop, wait and claim, through the claim.
  const sentAt = Date.now();
  const superseding = supersede || onBusy === 'supersede';
  const via = supersede ? 'POST /api/apps/:appId/chat/:chatId' : 'POST /api/chats/:chatId/messages';
  const until = sentAt + waitMs;
  const access = await authorizeChat(chatId, user, { intent: 'write' });
  // Not the caller's chat, or not a chat that can be claimed: the preparation
  // refuses it (or, for an id the claims cannot key, runs as before).
  const owner = access.ok
    ? await resolveChatOwner(user, {
        mode: access.chat?.identityMode || runLog.identityMode()
      })
    : null;
  // Without storage nothing can be claimed; the preparation refuses the turn.
  if (!access.ok || !owner || !isClaimableChatId(chatId) || !getChatRepository().isAvailable()) {
    // A chat without a claim lives in one process: the in-process check.
    if (access.ok && !supersede && hasActiveChatRequest(chatId)) {
      if (onBusy !== 'supersede') throw busyError(unclaimedHolder(chatId));
      // Checked before the running answer is stopped: a message the
      // preparation refuses leaves that answer running.
      const preparedFirst = await prepareTurn(request, prepareHost);
      if (preparedFirst.refusal || preparedFirst.answer) return preparedFirst;
      if (!(await stopUnclaimedTurn(chatId, null, { until, via }))) {
        throw busyError(unclaimedHolder(chatId));
      }
      return startUnclaimed(request, runCtx, prepareHost, preparedFirst);
    }
    return startUnclaimed(request, runCtx, prepareHost);
  }
  const storage = resolveChatStorage({
    features: configCache.getFeatures(),
    platformConfig: platform,
    user,
    ephemeral: request.testProjectId !== undefined ? true : request.ephemeral
  });
  const reasonOf = app =>
    inMemoryReason({
      request,
      user,
      chat: access.chat || null,
      app,
      platform,
      temporary: storage.temporary === true
    });
  // The app is looked up only when nothing else decides already (its legacy tools,
  // its prompt template).
  let reason = reasonOf(null);
  if (reason === null) {
    const app = await resolveAppForChat(request.appId, user, { req: appMemoKey ?? { user } })
      .then(found => found?.app ?? null)
      .catch(() => null);
    reason = reasonOf(app);
  }
  const runId = newRunId('chat');
  const claims = getChatRunClaims();
  // A message that replaces the running answer is prepared before anything
  // is stopped, as on the v5.7.2 path: a message the preparation refuses (or
  // hands to a workflow) leaves the answer the reader is reading running.
  let prepared = null;
  if (superseding) {
    prepared = await prepareTurn(request, prepareHost);
    if (prepared.refusal || prepared.answer) return prepared;
  }
  // A turn of the app chat POST holds the chat without a claim (chat jobs off).
  // A supersede stops it and waits for its end before it claims, and then
  // claims as a plain post: a claim it finds then is another post's that
  // superseded at the same moment, which it never stops (`CHAT_BUSY`).
  const claimSupersede =
    superseding &&
    !(await supersededUnclaimed(claims, chatId, {
      supersede,
      onBusy,
      platform,
      runId,
      until,
      via
    }));
  const claimed = await claimChat(
    claims,
    { chatId, runId, ownerId: owner.id, origin: 'person', inMemory: reason !== null },
    { supersede: claimSupersede, waitMs: Math.max(until - Date.now(), 0), via, sentAt }
  );
  if (!claimed.ok) {
    // Held by somebody else: as unknown as any chat that is not the caller's, so a
    // chat id cannot be probed through this answer.
    if (!sameOwner(claimed.holder, owner.id)) {
      throw new ServiceError('NOT_FOUND', 'Chat session not found', { status: 404 });
    }
    throw busyError(claimed.holder);
  }
  const claim = claimed.claim;
  // A post to a chat that has no document yet, which ends without storing one
  // (refused, handed to a workflow), takes its claim away again: nothing else
  // would ever delete it.
  const endClaim = endOnce(async () => {
    if (!access.chat && !(await chatExists(chatId))) {
      await claims.release(claim);
      return;
    }
    await claims.end(chatId, claim.runId, { reason: 'settled' });
  });
  try {
    // Deleted while this post claimed it: the claim goes, and so does the post.
    if (access.chat && !(await getChatRepository().getChat(chatId))) {
      await claims.release(claim);
      throw new ServiceError('NOT_FOUND', 'Chat session not found', { status: 404 });
    }
    // The new route, with chat jobs off: an app chat POST in this process holds
    // the chat without a claim. A supersede stops it as the old route would,
    // and waits for it.
    if (!supersede && !chatJobs(platform) && hasActiveChatRequest(chatId)) {
      const free =
        onBusy === 'supersede' && (await stopUnclaimedTurn(chatId, runId, { until, via }));
      if (!free) {
        const holder = unclaimedHolder(chatId);
        await claims.release(claim);
        throw busyError(holder);
      }
    }
    if (!prepared) {
      prepared = await prepareTurn(request, prepareHost);
      if (prepared.refusal || prepared.answer) {
        await endClaim();
        return prepared;
      }
    }
    // What the preparation found decides as well: a temporary chat is never a stored job.
    if (reason === null && prepared.turn.persistence?.temporary === true) reason = 'temporary';
    // A turn that continues a paused run runs as that run: the claim names it.
    const runAs = reportedRunId(prepared.turn, runId);
    if (runAs !== runId) await retargetClaim(claims, claim, runAs);
    const executor = reason === null ? await runExecutor() : null;
    if (!executor) {
      if (reason === null) {
        logger.warn('No run executor in this process; the chat turn runs in memory', {
          component: COMPONENT,
          chatId
        });
      }
      return runInMemory(prepared.turn, { ...runCtx, runId, endClaim });
    }
    return await runStored(prepared.turn, {
      ...runCtx,
      runId,
      endClaim,
      executor,
      owner,
      appPromptTemplate: Boolean(request.message?.promptTemplate),
      messageVariables: normalizeChatVariables(request.message?.variables) !== null
    });
  } catch (error) {
    // Whatever failed before the turn was handed on lets go of the chat
    // (`runStored` throws only before its job can run, and ends its job then).
    await endClaim();
    throw error;
  }
}

async function retargetClaim(claims, claim, runId) {
  try {
    await claims.retarget(claim, runId);
  } catch (error) {
    logger.warn('The run claim of a chat could not name the continued run', {
      component: COMPONENT,
      chatId: claim.chatId,
      error: error.code || error.message
    });
  }
}

async function runExecutor() {
  const { getRunExecutor } = await import('../run/jobs/RunExecutor.js');
  return getRunExecutor();
}

/** The run id a turn is reported under: a continued paused run keeps its id. */
function reportedRunId(turn, runId) {
  const paused = turn.pausedTurn;
  return paused && isValidRunId(paused.runId) ? paused.runId : runId;
}

/**
 * An in-memory job: the turn runs in this process, as before; nothing is stored
 * for it beyond the claim.
 */
function runInMemory(
  turn,
  { sink, runId, endClaim, chatService, getLocalizedError, timeoutMs, settleClarifications }
) {
  const done = runPreparedTurn(turn, {
    sink,
    chatService,
    getLocalizedError,
    timeoutMs,
    ...(runId ? { jobRunId: runId } : {}),
    ...(endClaim ? { endClaim } : {}),
    // The messages sent into the answer that it did not read become the next
    // turn, started with this same host once the answer ended.
    leftover: { settleClarifications }
  });
  return {
    runId: reportedRunId(turn, runId),
    stored: false,
    local: true,
    done
  };
}

/** The principal reference a person's job is claimed as (a follow-up's too). */
export function personPrincipalRef(user, now = Date.now()) {
  let recorded = false;
  try {
    recorded = findUserRecord(String(user.id), configCache.getPlatform() || {}).found === true;
  } catch {
    recorded = false;
  }
  return {
    type: 'user',
    id: String(user.id),
    authMode: user.authMode || null,
    provider: user.provider || null,
    groups: Array.isArray(user.groups) ? user.groups.map(String) : [],
    recorded,
    capturedAt: new Date(now).toISOString()
  };
}

/** The model a turn's job runs on: the routed one for "Automatisch". */
function jobModelOf(snapshot) {
  const modelId = snapshot.routing?.modelId || snapshot.modelId;
  return modelId && isValidId(modelId) ? modelId : null;
}

/** The recipe of a chat turn's job: ids only. */
function recipeOf(turn, snapshot) {
  return {
    source: APP_TURN_SOURCE,
    appId: turn.appId,
    chatId: turn.chatId,
    ...(turn.messageId && isValidId(String(turn.messageId))
      ? { messageId: String(turn.messageId) }
      : {}),
    // The model the job runs on: a routed turn's model, never the router (the
    // claim checks the person may still use it, the caps count it).
    ...(jobModelOf(snapshot) ? { modelId: jobModelOf(snapshot) } : {}),
    ...(snapshot.integrationIds?.length ? { integrationIds: snapshot.integrationIds } : {})
  };
}

/** Store the question of a job with its snapshot (`settleUserTurn`, under the chat lock). */
async function storeQuestion(turn, runId, snapshot) {
  const persist = turn.persistence;
  return settleUserTurn({
    repository: persist.repository,
    chatId: turn.chatId,
    ownerId: persist.ownerId,
    identityMode: persist.identityMode,
    appId: turn.appId,
    modelId: snapshot.modelId,
    settings: persist.settings,
    variables: persist.variables,
    runId,
    content: persist.content,
    clientMessageId: persist.clientMessageId ?? turn.messageId ?? null,
    attachments: persist.attachments,
    replaceFromMessageId: persist.replaceFromMessageId,
    message: { ...(persist.message || {}), turn: snapshot },
    chat: persist.chat,
    projects: persist.projects,
    projectId: persist.projectId,
    origin: persist.origin,
    temporary: persist.temporary === true
  });
}

/**
 * Tell the chat's stream that its turn waits for a place (`run/queued`);
 * `run/started` follows on the same stream when a process starts it.
 *
 * The frame takes no run frame number (`rseq`): the process that starts the
 * job may be another one, which numbers the run's frames from 1, and a client
 * drops a frame whose number it has already seen for the run.
 */
function tellQueued(turn, runId) {
  try {
    new RunStreamEmitter({ streamId: turn.chatId, runId }).emit(
      SSE_V2_EVENTS.RUN_QUEUED,
      {
        kind: 'chat',
        refs: {
          chatId: turn.chatId,
          ...(turn.messageId ? { messageId: String(turn.messageId) } : {})
        }
      },
      { unnumbered: true }
    );
  } catch (error) {
    logger.warn('The chat was not told that its turn waits', {
      component: COMPONENT,
      chatId: turn.chatId,
      runId,
      error: error.message
    });
  }
}

/**
 * A stored job: admitted, its question stored with the snapshot, claimed by
 * this process at once when it can.
 */
async function runStored(turn, ctx) {
  const { runId, endClaim, executor, sink } = ctx;
  const snapshot = turnSnapshotOf(turn, {
    appPromptTemplate: ctx.appPromptTemplate === true,
    messageVariables: ctx.messageVariables === true
  });
  try {
    await executor.submit(
      {
        runId,
        kind: CHAT_TURN_KIND,
        origin: 'person',
        recipe: recipeOf(turn, snapshot),
        principalRef: personPrincipalRef(turn.user),
        principal: turn.user,
        chatId: turn.chatId,
        agentId: runAgentIdOf({ appId: turn.appId }),
        pool: 'interactive',
        model: jobModelOf(snapshot),
        // Resumed after a restart only from what the run ledger recorded.
        resumable: runLog.isEnabled() === true
      },
      { poke: false }
    );
  } catch (error) {
    // Refused (RUN_QUEUE_FULL) or not admitted: nothing is stored.
    await endClaim();
    throw error;
  }
  let settled;
  try {
    settled = await storeQuestion(turn, runId, snapshot);
  } catch (error) {
    settled = { message: null, refusal: null, error };
  }
  if (!settled.message) {
    await executor.cancel(runId, { by: 'system', code: 'QUESTION_NOT_STORED' }).catch(() => null);
    await endClaim();
    if (settled.refusal) {
      throw new ServiceError(settled.refusal.code, settled.refusal.message, { status: 409 });
    }
    throw new ServiceError('CHAT_STORAGE_UNAVAILABLE', 'Chat storage is unavailable', {
      status: 503
    });
  }
  let resolveDone;
  let rejectDone;
  const done = new Promise((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  if (ctx.lend !== false) {
    localTurns.set(runId, {
      user: turn.user,
      sink,
      appMemoKey: ctx.appMemoKey,
      chatService: ctx.chatService,
      getLocalizedError: ctx.getLocalizedError,
      timeoutMs: ctx.timeoutMs,
      settleClarifications: ctx.settleClarifications,
      client: turn.sessionId ? { sessionId: turn.sessionId } : undefined,
      resolve: resolveDone,
      reject: rejectDone
    });
  }
  let claimedHere = false;
  try {
    const claimed = await executor.poke(runId);
    claimedHere = claimed?.ok === true;
  } catch (error) {
    // The job is stored and queued: the queue runs it when a place is free.
    logger.warn('A chat turn could not be claimed by the process that took it', {
      component: COMPONENT,
      chatId: turn.chatId,
      runId,
      error: error.code || error.message
    });
  } finally {
    if (!claimedHere) localTurns.delete(runId);
  }
  // Not claimed here (the pool is full): the chat is told that its turn waits,
  // and the queue gives it the next free place, in this process or another
  // one, without waiting for the submitter's grace.
  if (!claimedHere) {
    tellQueued(turn, runId);
    executor.releaseToQueue?.(runId);
  }
  if (ctx.lend === false) return { runId, stored: true, local: false, done: null };
  if (!claimedHere) {
    logger.info('A chat turn was queued; it runs when a place is free', {
      component: COMPONENT,
      chatId: turn.chatId,
      runId
    });
  }
  return { runId, stored: true, local: claimedHere, done: claimedHere ? done : null };
}

// ---------------------------------------------------------------------------
// The host of a chat turn's job
// ---------------------------------------------------------------------------

/** The stored question of a run, waiting a moment for a submitter still storing it. */
async function findQuestion(repository, chatId, runId) {
  const until = Date.now() + QUESTION_WAIT_MS;
  for (;;) {
    const { messages } = await repository.getMessages(chatId);
    const question = messages.find(message => message.role === 'user' && message.runId === runId);
    if (question || Date.now() >= until) return question || null;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

/** Store a failed answer for a question nothing answered, and let go of the chat. */
async function answerFailed(chatId, runId, { code, message }) {
  try {
    await settleAssistantTurn({
      repository: getChatRepository(),
      chatId,
      runId,
      summary: { status: 'error', content: '', errorInfo: { code, message } },
      clientConnected: hasChatClient(chatId),
      onlyIfUnanswered: true
    });
  } catch (error) {
    logger.warn('The failed answer of a chat job could not be stored', {
      component: COMPONENT,
      chatId,
      runId,
      error: error.message
    });
  }
}

/** The code a job that was stopped before its turn ran ends with. */
function stoppedCodeOf(reason) {
  return reason?.code === 'SUPERSEDED' ? 'SUPERSEDED' : 'ABORTED';
}

/**
 * A job stopped before its turn ran: nothing runs, the question gets the
 * stopped answer, and the caller learns it.
 */
async function stoppedBeforeRun(chatId, runId, signal, local) {
  const cause = causeOfAbort(signal.reason, runId);
  try {
    await settleAssistantTurn({
      repository: getChatRepository(),
      chatId,
      runId,
      summary: { status: 'aborted', content: '', abortCause: cause },
      clientConnected: hasChatClient(chatId),
      onlyIfUnanswered: true
    });
  } catch (error) {
    logger.warn('The stopped answer of a chat job could not be stored', {
      component: COMPONENT,
      chatId,
      runId,
      error: error.message
    });
  }
  const code = stoppedCodeOf(signal.reason);
  local?.resolve({
    status: 'failed',
    told: false,
    error: { code, message: 'The answer was stopped before it started.' }
  });
  return { state: 'cancelled', code };
}

/** The abort cause of an executor's abort (`RunAbort`). */
export function causeOfAbort(reason, runId) {
  const related = { runId };
  if (reason?.code === 'STOP_REQUESTED') {
    return abortCause('run_stop', { via: 'run executor', related });
  }
  // Taken over by another server process while this one stood still
  // (`run/jobs/fencing.js`): that process continues the answer.
  if (reason?.code === LEASE_LOST) {
    return abortCause('lease_lost', { via: 'run executor', related });
  }
  if (reason?.code === 'SHUTDOWN') {
    return abortCause('unknown', {
      via: 'run executor',
      related,
      message: 'The server stopped while the answer was being written'
    });
  }
  return abortCause('unknown', { via: 'run executor', related });
}

/** The job outcome of a turn outcome. */
export function jobOutcomeOf(outcome) {
  if (!outcome) return { state: 'failed', code: 'RUN_FAILED' };
  if (outcome.status === 'ran') {
    const status = outcome.result?.status;
    if (status === 'aborted') return { state: 'cancelled', code: 'ABORTED' };
    if (status === 'error') {
      const code = outcome.result?.error?.code || outcome.result?.errorInfo?.code;
      return { state: 'failed', code: typeof code === 'string' ? code : 'RUN_FAILED' };
    }
    return { state: 'done', code: status === 'paused' ? 'PAUSED' : 'DONE' };
  }
  if (outcome.status === 'superseded') return { state: 'cancelled', code: 'SUPERSEDED' };
  if (outcome.status === 'abandoned') return { state: 'cancelled', code: 'ABANDONED' };
  const code = outcome.refusal?.code || outcome.error?.code;
  return {
    state: 'failed',
    code: typeof code === 'string' ? code : 'RUN_FAILED',
    // What the run needs to go on (a call whose outcome is unknown): ids only.
    ...(Array.isArray(outcome.needs) && outcome.needs.length > 0 ? { needs: outcome.needs } : {})
  };
}

/**
 * Run a chat turn's job: rebuild the turn from its stored question and run it.
 *
 * A job picked up after a restart (`resume`) continues from its journal
 * (`services/run/jobs/resume.js`, through `ChatHost`): the transcript up to
 * the last model call, the calls of that call's answer reused, run again or,
 * for a call that may have changed something and has no result, not repeated
 * (the run ends and says so). An answer that was stored already only needs
 * the job's end.
 *
 * Stopped for a shutdown, a job that can be resumed is put back for the next
 * process (`{ release: true }`): the turn stores no answer, its journal stays
 * open and is on disk, and the chat stays claimed for it.
 *
 * @param {Object} params - What the executor hands a host (`recipes.js`)
 * @param {{attempt: number, reason: string}} [params.resume] - Picked up after a restart
 * @returns {Promise<Object>} The job outcome
 */
export async function executeChatTurnJob({ head, principal, signal, resume = null }) {
  const { recipe, runId } = head;
  const chatId = recipe.chatId;
  const local = localTurns.get(runId) || null;
  localTurns.delete(runId);
  const claims = getChatRunClaims();
  let released = false;
  // Put back for the next process when the executor stops it for a shutdown.
  const releaseOnAbort = () => head.resumable === true && signal.reason?.code === 'SHUTDOWN';
  // A job put back keeps the chat's claim: the job is not over. Nor is a job
  // another server process took over: the claim is the run's, and the new
  // holder ends it (`run/jobs/fencing.js`).
  const hold = currentHold();
  const endClaim = endOnce(() =>
    released || releaseOnAbort() || hold?.lost
      ? null
      : claims.end(chatId, runId, { reason: 'settled' })
  );
  const releaseJob = async () => {
    released = true;
    // What the turn recorded is on disk before the job says it can go on.
    await runLog.flushRun(runId).catch(error =>
      logger.warn('The journal of a chat turn put back was not written', {
        component: COMPONENT,
        chatId,
        runId,
        error: error.message
      })
    );
    return { release: true };
  };
  const user = local?.user ?? principal;
  const getLocalizedError =
    local?.getLocalizedError ?? defaults.getLocalizedError ?? (async key => key);
  // The executor's stop (a Stop, a shutdown, a supersede, the chat's deletion)
  // reaches the turn through this signal, whenever it comes: before the turn
  // runs nothing is run, and a turn that has not registered yet stops as it
  // registers (`ChatHost._register`).
  const stopped = new AbortController();
  const onAbort = () => {
    if (!stopped.signal.aborted) {
      stopped.abort(abortReason(causeOfAbort(signal.reason, runId)));
    }
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });
  let outcome = null;
  try {
    const repository = getChatRepository();
    const chat = await repository.getChat(chatId);
    // Picked up after a restart, and its answer was stored before the process
    // stopped: only the job's end was missing.
    if (resume && chat && answerOfRun((await repository.getMessages(chatId)).messages, runId)) {
      return { state: 'done', code: 'DONE' };
    }
    const question = chat ? await findQuestion(repository, chatId, runId) : null;
    if (!question) {
      outcome = { status: 'failed', told: false, error: { code: 'QUESTION_MISSING' } };
      local?.resolve(outcome);
      return { state: 'failed', code: 'QUESTION_MISSING' };
    }
    const app =
      question.turn?.promptTemplate === APP_PROMPT_TEMPLATE
        ? await resolveAppForChat(recipe.appId, user, { req: local?.appMemoKey ?? { user } })
            .then(found => found?.app ?? null)
            .catch(() => null)
        : null;
    const request = turnRequestOfStored({
      recipe,
      question,
      chat,
      user,
      client: local?.client,
      app
    });
    if (stopped.signal.aborted) {
      if (releaseOnAbort()) return releaseJob();
      return await stoppedBeforeRun(chatId, runId, signal, local);
    }
    const prepared = await prepareTurn(request, {
      user,
      getLocalizedError,
      // Settled when the question was posted; a rebuild settles nothing.
      settleClarifications: async () => null,
      appMemoKey: local?.appMemoKey
    });
    if (prepared.refusal || prepared.answer) {
      const refusal = prepared.refusal || { code: 'RUN_FAILED', message: 'The turn did not run' };
      emitFailedRun(chatId, { runId, messageId: request.messageId, ...refusal });
      await answerFailed(chatId, runId, refusal);
      outcome = { status: 'refused', told: false, refusal };
      if (local) local.reject(refusalError(refusal));
      return { state: 'failed', code: refusal.code || 'RUN_FAILED' };
    }
    if (stopped.signal.aborted) {
      if (releaseOnAbort()) return releaseJob();
      return await stoppedBeforeRun(chatId, runId, signal, local);
    }
    outcome = await runPreparedTurn(prepared.turn, {
      sink: local?.sink ?? null,
      chatService: local?.chatService ?? defaults.chatService ?? (await defaultChatService()),
      getLocalizedError,
      timeoutMs: local?.timeoutMs ?? defaults.timeoutMs,
      jobRunId: runId,
      endClaim,
      abortSignal: stopped.signal,
      releaseOnAbort,
      ...(resume ? { restartResume: { attempt: resume.attempt, reason: resume.reason } } : {}),
      leftover: {
        settleClarifications:
          local?.settleClarifications ?? defaults.settleClarifications ?? (async () => null)
      }
    });
    if (outcome.status === 'ran' && outcome.result?.released) {
      local?.resolve(outcome);
      return await releaseJob();
    }
    if (outcome.status !== 'ran') {
      // The turn ended before its run stored an answer: the question gets one.
      await answerFailed(chatId, runId, {
        code: outcome.error?.code || outcome.refusal?.code || 'RUN_FAILED',
        message: outcome.error?.message || outcome.refusal?.message || 'The answer failed.'
      });
    }
    local?.resolve(outcome);
    return jobOutcomeOf(outcome);
  } catch (error) {
    if (released) throw error;
    logger.error('A chat turn job failed', { component: COMPONENT, chatId, runId, error });
    await answerFailed(chatId, runId, { code: 'RUN_FAILED', message: 'The answer failed.' });
    if (local) local.reject(error);
    return { state: 'failed', code: 'RUN_CRASHED' };
  } finally {
    signal.removeEventListener?.('abort', onAbort);
    await endClaim();
  }
}

/**
 * What a job's turn runs with when no request lent its own
 * ({@link configureChatTurnJobs}): for the turn an event wakes.
 *
 * @returns {Promise<{chatService: Object, getLocalizedError: Function,
 *   timeoutMs: number|undefined, settleClarifications: Function}>}
 */
export async function chatTurnDefaults() {
  return {
    chatService: defaults.chatService ?? (await defaultChatService()),
    getLocalizedError: defaults.getLocalizedError ?? (async key => key),
    timeoutMs: defaults.timeoutMs,
    settleClarifications: defaults.settleClarifications ?? (async () => null)
  };
}

async function defaultChatService() {
  const { default: ChatService } = await import('./ChatService.js');
  defaults.chatService = new ChatService();
  return defaults.chatService;
}

/**
 * The job of a chat turn ended without its host (refused at its claim, or
 * settled after its process ended): the question gets a failed answer, and the
 * claim ends.
 *
 * @param {Object} head
 * @param {{state: string, code: string, message?: string}} end
 */
export async function chatTurnJobEnded(head, { code, message }) {
  const chatId = head?.recipe?.chatId;
  if (!chatId) return;
  localTurns.get(head.runId)?.resolve({ status: 'failed', told: false, error: { code } });
  localTurns.delete(head.runId);
  // Settled after its process ended: the answer says so as an interrupted chat turn does.
  const failure =
    code === 'INTERRUPTED'
      ? { code: RUN_INTERRUPTED, message: INTERRUPTED_MESSAGE }
      : { code, message: message || 'The answer failed.' };
  await answerFailed(chatId, head.runId, failure);
  await getChatRunClaims()
    .end(chatId, head.runId, { reason: 'job-final' })
    .catch(() => null);
}

/**
 * Stop the stored job a chat has (its chat is deleted): a queued job is ended,
 * a running one is stopped at its next step.
 *
 * @param {string} chatId
 * @param {Object} [options]
 * @param {string} [options.code='CANCELLED']
 * @returns {Promise<boolean>} Whether a job was asked to stop
 */
export async function stopChatJob(chatId, { code = 'CANCELLED' } = {}) {
  if (!isClaimableChatId(chatId)) return false;
  try {
    const { busy, claim } = await getChatRunClaims().state(chatId);
    if (!busy || !claim?.data || claim.data.inMemory) return false;
    return await cancelChatJob(chatId, claim.data.runId, code);
  } catch (error) {
    logger.warn('The job of a chat could not be stopped', {
      component: COMPONENT,
      chatId,
      error: error.code || error.message
    });
    return false;
  }
}

/** Tests: what this process lends the jobs it submitted. */
export function localTurnCount() {
  return localTurns.size;
}
