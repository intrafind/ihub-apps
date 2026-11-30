// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A chat turn as a job (#3777, #2712): both chat routes start a turn here.
 *
 * 1. **Claim.** The turn takes the chat's run claim before anything else
 *    (`chatRunClaim.js`): one run per chat. A chat that has a run answers
 *    `CHAT_BUSY` (409); the old route (`POST /api/apps/{appId}/chat/{chatId}`)
 *    keeps its contract instead: it stops the running turn, waits until its
 *    claim ended, and claims like a post.
 * 2. **Prepare.** `prepareTurn` checks the turn and refuses it as before; a
 *    refusal ends the claim.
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
import { abortChatRequest, hasChatClient } from '../../sse.js';
import { abortCause } from './abortCause.js';
import { authorizeChat } from './chatAccess.js';
import { resolveChatOwner } from './chatOwner.js';
import { resolveChatStorage } from './chatPersistence.js';
import { getChatRepository } from './ChatRepository.js';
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
import { principalTypeOf } from '../run/principalTypes.js';
import { findUserRecord } from '../scheduler/tasks/ownerPrincipal.js';
import { APP_TURN_SOURCE } from '../run/jobs/recipes.js';

const COMPONENT = 'chatTurnJob';

/** The source of a chat turn's recipe (`services/run/jobs/recipes.js`). */
export { APP_TURN_SOURCE };

/** The kind of a chat turn's job. */
export const CHAT_TURN_KIND = 'chat';

/** The version of the turn snapshot on a stored question. */
export const TURN_SNAPSHOT_VERSION = 1;

/** How long the old route waits for the turn it stops before it answers `CHAT_BUSY`. */
export const SUPERSEDE_WAIT_MS = 15_000;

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
 * The turn snapshot stored on the question of a job: the non-secret inputs a
 * rebuild needs that the stored chat does not hold already. The model, the
 * style, the output format, the language, the client's time zone, whether the
 * client draws approval cards, the integrations the turn names, the files it
 * carries, the skills and documents it asks for. Never a token, a key or text.
 *
 * What the chat stores with the question (its settings, variables, projects)
 * is read from the chat when the turn is rebuilt.
 *
 * @param {Object} turn - A prepared turn (`prepareTurn`)
 * @returns {Object}
 */
export function turnSnapshotOf(turn) {
  const options = turn.requestOptions || {};
  const fileIds = idsOf(
    (turn.persistence?.attachments || []).map(entry => entry?.id || entry?.fileId)
  );
  return compact({
    v: TURN_SNAPSHOT_VERSION,
    modelId: nameOf(options.modelId),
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
    bypassAppPrompts: options.bypassAppPrompts === true ? true : undefined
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
 * @returns {import('./chatTurnStart.js').TurnRequest}
 */
export function turnRequestOfStored({ recipe, question, chat, user, client }) {
  const snapshot = question.turn || {};
  const integrationIds = Array.isArray(snapshot.integrationIds) ? snapshot.integrationIds : [];
  const storedScopes = chat?.settings?.integrationScopes || {};
  const integrationScopes = Object.fromEntries(
    integrationIds
      .filter(id => typeof storedScopes[id] === 'string')
      .map(id => [id, storedScopes[id]])
  );
  return {
    chatId: recipe.chatId,
    appId: recipe.appId,
    principalRef: principalRefOf(user),
    messageId: question.clientMessageId ?? null,
    message: {
      role: 'user',
      content: typeof question.content === 'string' ? question.content : '',
      ...(question.clientMessageId ? { messageId: question.clientMessageId } : {}),
      fileIds: Array.isArray(snapshot.fileIds) ? snapshot.fileIds : []
    },
    storedQuestion: { id: question.id },
    modelId: snapshot.modelId,
    style: snapshot.style,
    outputFormat: snapshot.outputFormat,
    language: snapshot.language,
    clientTimezone: snapshot.clientTimezone ?? null,
    toolApprovalCapable: snapshot.toolApprovalCapable === true,
    ...(integrationIds.length > 0 ? { integrationScopes } : {}),
    origin: 'person',
    ...(snapshot.requestedSkills ? { requestedSkills: snapshot.requestedSkills } : {}),
    ...(snapshot.documentIds ? { documentIds: snapshot.documentIds } : {}),
    ...(snapshot.voiceMode ? { voiceMode: true } : {}),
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
  if (hasAny(message.imageData) || hasAny(message.audioData) || message.hostContext) {
    return 'unstorable';
  }
  if (request.mcpAppContext && Object.keys(request.mcpAppContext).length > 0) return 'unstorable';
  if (offersLegacyWorkflow(app)) return 'legacyWorkflow';
  return null;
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

/**
 * Stop the run a chat has (the old route's supersede). The cause names the run
 * that replaces it, as a supersede always did.
 */
async function stopHolder(chatId, holder, runId) {
  const cause = abortCause('superseded', {
    via: 'POST /api/apps/:appId/chat/:chatId',
    related: { runId }
  });
  abortChatRequest(chatId, cause, { before: Date.now() });
  if (holder?.runId && !holder.inMemory) {
    const { getRunExecutor } = await import('../run/jobs/RunExecutor.js');
    await getRunExecutor()
      ?.cancel(holder.runId, { by: 'owner', code: 'SUPERSEDED' })
      .catch(() => null);
  }
}

/**
 * Claim the chat, and with `supersede` stop the run it has and wait for its
 * end first (`SUPERSEDE_WAIT_MS`).
 */
async function claimChat(claims, params, { supersede, waitMs }) {
  let claimed = await claims.claim(params);
  // A chat somebody else holds (a new chat id they claimed first) is never stopped.
  if (claimed.ok || !supersede || !sameOwner(claimed.holder, params.ownerId)) return claimed;
  await stopHolder(params.chatId, claimed.holder, params.runId);
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, 50));
    const { busy } = await claims.state(params.chatId);
    if (busy) continue;
    claimed = await claims.claim(params);
    // Another post took the seq first: busy, as the plan of the old route says.
    return claimed;
  }
  return claimed;
}

/**
 * Start a chat turn: claim the chat, prepare the turn, run it as an in-memory
 * or a stored job.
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
    waitMs = SUPERSEDE_WAIT_MS
  } = ctx;
  const prepareHost = { user, getLocalizedError, settleClarifications, appMemoKey };
  const { chatId } = request;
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
    const prepared = await prepareTurn(request, prepareHost);
    if (prepared.refusal || prepared.answer) return prepared;
    return runInMemory(prepared.turn, { ...ctx, sink, runId: null, endClaim: null });
  }
  const platform = configCache.getPlatform();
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
  // The app is looked up only when nothing else decides already (its legacy tools).
  let reason = reasonOf(null);
  if (reason === null) {
    const app = await resolveAppForChat(request.appId, user, { req: appMemoKey ?? { user } })
      .then(found => found?.app ?? null)
      .catch(() => null);
    reason = reasonOf(app);
  }
  const runId = newRunId('chat');
  const claims = getChatRunClaims();
  const claimed = await claimChat(
    claims,
    { chatId, runId, ownerId: owner.id, origin: 'person', inMemory: reason !== null },
    { supersede, waitMs }
  );
  if (!claimed.ok) {
    // Held by somebody else: as unknown as any chat that is not the caller's, so a
    // chat id cannot be probed through this answer.
    if (!sameOwner(claimed.holder, owner.id)) {
      throw new ServiceError('NOT_FOUND', 'Chat session not found', { status: 404 });
    }
    throw busyError(claimed.holder);
  }
  const endClaim = endOnce(() => claims.end(chatId, runId, { reason: 'settled' }));
  // Deleted while this post claimed it: the claim goes, and so does the post.
  if (access.chat && !(await getChatRepository().getChat(chatId))) {
    await claims.release(claimed.claim);
    throw new ServiceError('NOT_FOUND', 'Chat session not found', { status: 404 });
  }
  let prepared;
  try {
    prepared = await prepareTurn(request, prepareHost);
  } catch (error) {
    await endClaim();
    throw error;
  }
  if (prepared.refusal || prepared.answer) {
    await endClaim();
    return prepared;
  }
  // What the preparation found decides as well: a temporary chat is never a stored job.
  if (reason === null && prepared.turn.persistence?.temporary === true) reason = 'temporary';
  const executor = reason === null ? await runExecutor() : null;
  if (!executor) {
    if (reason === null) {
      logger.warn('No run executor in this process; the chat turn runs in memory', {
        component: COMPONENT,
        chatId
      });
    }
    return runInMemory(prepared.turn, { ...ctx, sink, runId, endClaim });
  }
  return runStored(prepared.turn, { ...ctx, sink, runId, endClaim, executor, owner });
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

/** The principal reference a person's job is claimed as. */
function personPrincipalRef(user, now = Date.now()) {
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

/** The recipe of a chat turn's job: ids only. */
function recipeOf(turn, snapshot) {
  return {
    source: APP_TURN_SOURCE,
    appId: turn.appId,
    chatId: turn.chatId,
    ...(turn.messageId && isValidId(String(turn.messageId))
      ? { messageId: String(turn.messageId) }
      : {}),
    ...(snapshot.modelId && isValidId(snapshot.modelId) ? { modelId: snapshot.modelId } : {}),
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
 * A stored job: admitted, its question stored with the snapshot, claimed by
 * this process at once when it can.
 */
async function runStored(turn, ctx) {
  const { runId, endClaim, executor, sink } = ctx;
  const snapshot = turnSnapshotOf(turn);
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
        pool: 'interactive',
        model: snapshot.modelId || null,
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
  } finally {
    if (!claimedHere) localTurns.delete(runId);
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

/** The abort cause of an executor's abort (`RunAbort`). */
function causeOfAbort(reason, runId) {
  const related = { runId };
  if (reason?.code === 'STOP_REQUESTED') {
    return abortCause('run_stop', { via: 'run executor', related });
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
  return { state: 'failed', code: typeof code === 'string' ? code : 'RUN_FAILED' };
}

/**
 * Run a chat turn's job: rebuild the turn from its stored question and run it.
 *
 * @param {Object} params - What the executor hands a host (`recipes.js`)
 * @returns {Promise<Object>} The job outcome
 */
export async function executeChatTurnJob({ head, principal, signal }) {
  const { recipe, runId } = head;
  const chatId = recipe.chatId;
  const local = localTurns.get(runId) || null;
  localTurns.delete(runId);
  const claims = getChatRunClaims();
  const endClaim = endOnce(() => claims.end(chatId, runId, { reason: 'settled' }));
  const user = local?.user ?? principal;
  const getLocalizedError =
    local?.getLocalizedError ?? defaults.getLocalizedError ?? (async key => key);
  const onAbort = () => abortChatRequest(chatId, causeOfAbort(signal.reason, runId));
  let outcome = null;
  try {
    const repository = getChatRepository();
    const chat = await repository.getChat(chatId);
    const question = chat ? await findQuestion(repository, chatId, runId) : null;
    if (!question) {
      outcome = { status: 'failed', told: false, error: { code: 'QUESTION_MISSING' } };
      local?.resolve(outcome);
      return { state: 'failed', code: 'QUESTION_MISSING' };
    }
    const request = turnRequestOfStored({ recipe, question, chat, user, client: local?.client });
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
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    outcome = await runPreparedTurn(prepared.turn, {
      sink: local?.sink ?? null,
      chatService: local?.chatService ?? defaults.chatService ?? (await defaultChatService()),
      getLocalizedError,
      timeoutMs: local?.timeoutMs ?? defaults.timeoutMs,
      jobRunId: runId,
      endClaim,
      leftover: {
        settleClarifications:
          local?.settleClarifications ?? defaults.settleClarifications ?? (async () => null)
      }
    });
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
    logger.error('A chat turn job failed', { component: COMPONENT, chatId, runId, error });
    await answerFailed(chatId, runId, { code: 'RUN_FAILED', message: 'The answer failed.' });
    if (local) local.reject(error);
    return { state: 'failed', code: 'RUN_CRASHED' };
  } finally {
    signal.removeEventListener?.('abort', onAbort);
    await endClaim();
  }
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
    const { getRunExecutor } = await import('../run/jobs/RunExecutor.js');
    const executor = getRunExecutor();
    if (!executor) return false;
    await executor.cancel(claim.data.runId, { by: 'owner', code });
    return true;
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
