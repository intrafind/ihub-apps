// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Run routes — the unified runtime's HTTP surface (concept §5.4–§5.6).
 *
 *   GET    /api/runs                                  the signed-in user's own running and waiting runs
 *   GET    /api/runs/:runId                           run metadata (owner, governance, or anonymous-run id possession)
 *   GET    /api/runs/:runId/events?cursor=&lt;c&gt;       ledger events (`view=sse` → SSE v2 envelopes for re-sync)
 *   DELETE /api/runs/:runId                           erase a run with cascade (owner, or admin: audited)
 *   GET    /api/runs/:runId/plan                      the steps of a version 2 workflow run
 *   GET    /api/runs/:runId/case-file                 the run as a file for support (owner)
 *   GET    /api/runs/:runId/interactions              pending interactions of a run
 *   POST   /api/runs/:runId/interactions/:id/answer   THE one answer endpoint (owner or approver group)
 *   POST   /api/runs/:runId/human-events              steer / feedback / stop (owner)
 *   DELETE /api/runs/:runId/human-events/:id          remove a queued message before it is read (owner)
 *   POST   /api/runs/:runId/_run-again                 run a call whose outcome is unknown again (owner)
 *   POST   /api/runs/:runId/_leave-as-is               leave such a call as it is (owner)
 *   GET    /api/interactions/pending                  the interactions queue (approver-group filtered)
 *
 * Every access check names its intent (`services/loop/runAccess.js`); a new
 * route under `/api/runs` needs its row in `server/tests/routeInventory.table.js`.
 *
 * An admin lists, and stops, every run through `/api/admin/runs`
 * (`routes/admin/runs.js`), where each stop is audited. `GET /api/runs` is
 * the caller's own list (the Notifications page, feature `notifications`): it takes no
 * user, owner or "mine" parameter, and lists the caller's runs whatever is
 * sent (`services/run/myActivity.js`).
 *
 * Workflow executions and agent runs are ledger runs too (runId === executionId),
 * so a step that waits for a person is answered here; the answer continues the
 * execution (services/workflow/v2/questions.js).
 *
 * @module routes/runs
 */
import { limitFrom, offsetCursor, offsetFromCursor, pageOfList } from '../utils/pagination.js';
import { requireFeature } from '../featureRegistry.js';
import { listMyActivity } from '../services/run/myActivity.js';
import { listUpcomingRuns } from '../services/run/upcomingRuns.js';
import { authRequired } from '../middleware/authRequired.js';
import { buildServerPath } from '../utils/basePath.js';
import { assertValidId, isValidId } from '../utils/pathSecurity.js';
import { ServiceError } from '../utils/ServiceError.js';
import runLog from '../services/loop/RunLog.js';
import interactionService from '../services/loop/InteractionService.js';
import {
  interactionAnswerRequestSchema,
  humanEventRequestSchema
} from '../services/loop/contracts/interaction.js';
import { resolvePrincipal, resolveActorId, isAnonymousUser } from '../services/loop/runIdentity.js';
import { isAdmin } from '../utils/authorization.js';
// Local names: the access check is the run's own ownership rule, and the API is rate-limited as a whole.
import {
  authorizeRun as loadRunAccess,
  authorizeInteraction as loadInteractionAccess,
  governanceAccessToInteraction,
  isInteractionOfNoPerson
} from '../services/loop/runAccess.js';
import { isChatToolApproval } from '../services/chat/chatToolApproval.js';
import { isViewToolApproval } from '../services/mcp/mcpViewToolApproval.js';
import { redactInteractionForViewer } from '../utils/toolApproval.js';
import { cancelSteer } from '../services/loop/steering.js';
import { journalNotKept, sendSteer } from '../services/loop/steerMessage.js';
import { jobRunState, readRunJob, runStateOf } from '../services/run/runState.js';
import { authorizeChat } from '../services/chat/chatAccess.js';
import { auditAdminRead } from '../services/run/adminReadAudit.js';
import { createRunSteerLimiter } from '../middleware/rateLimiting.js';
import { logAudit } from '../services/AuditLogService.js';
import { RUN_LOG_EVENTS } from '../../shared/runEvents.js';
import { projectLedgerEvent } from '../services/loop/RunStream.js';
import { clientEnvelope } from '../services/loop/clientProjection.js';
import { userAbortCause } from '../services/chat/abortCause.js';
import { stopRun } from '../services/run/stopRun.js';
import logger from '../utils/logger.js';
import { caseFileContentOf, caseFileOfRun } from '../services/caseFile/caseFile.js';
import { recordCaseFile } from '../telemetry/metrics.js';
import { getChatEvidenceRepository } from '../services/chat/ChatEvidenceRepository.js';
import {
  readEvidenceContent,
  readEvidenceRecord,
  sendEvidence
} from '../services/chat/evidenceRecord.js';
import { getRunSummaryRepository } from '../services/runtime/RunSummaryRepository.js';
import { attentionCardsOf, continuesRunOf } from '../services/run/needsAttention.js';
import { leaveAsIs, runAgain } from '../services/run/runAgain.js';
import { principalRefOf } from '../services/chat/chatTurnStart.js';
import { startChatTurn } from '../services/chat/chatTurnJob.js';
import ChatService from '../services/chat/ChatService.js';
import { getWorkflowEngineV2, isV2State } from '../services/workflow/v2/engine.js';
import { getDefinitionStore } from '../services/workflow/v2/DefinitionStore.js';
import { getExecutionRegistry } from '../services/workflow/ExecutionRegistry.js';
import configCache from '../configCache.js';
import { createStepActivityReader } from '../services/workflow/v2/stepActivity.js';
import { planOf } from '../services/workflow/v2/plan.js';
import { runStepValuesOf } from '../services/workflow/v2/runStepValues.js';
import {
  isPlanApprovalStepId,
  PLAN_CHECK_STEP_ID,
  PLAN_START_STEP_ID
} from '../services/agents/planMode.js';
import { getLocalizedError } from '../serverHelpers.js';
import config from '../config.js';

/**
 * What a run that ended as "needs attention" asks of the viewer
 * (`services/run/needsAttention.js`): one card per need, or null for a run
 * that needs nothing. The arguments of the call go to the run's owner as
 * recorded and redacted to anyone else; only the owner is offered actions.
 *
 * @param {string} runId
 * @param {Object} user - req.user
 * @returns {Promise<Object[]|null>}
 */
async function attentionCards(runId, user) {
  let summary = null;
  try {
    summary = await getRunSummaryRepository().get(runId);
  } catch (error) {
    logger.warn('The summary of a run could not be read', {
      component: 'RunRoutes',
      runId,
      error: error.message
    });
  }
  if (!summary?.attention) return null;
  const [events, owner] = await Promise.all([
    runLog.readEvents(runId).catch(() => []),
    loadRunAccess(runId, user, { intent: 'rerun' }).then(
      access => access.ok === true,
      () => false
    )
  ]);
  const cards = attentionCardsOf({
    attention: summary.attention,
    events,
    owner,
    continuesRun: continuesRunOf(summary)
  });
  return cards.length > 0 ? cards : null;
}

/**
 * "Run again" for a run of the new workflow engine: the step whose outcome is
 * unknown runs once more in the same run (`WorkflowEngineV2.runAgain`). Null
 * for any other run.
 *
 * @param {string} runId
 * @param {string} callId
 * @param {Object} deps
 * @returns {Promise<{runId: string, chatId: string|null}|null>}
 */
async function workflowRunAgain(runId, callId, deps, user = null) {
  const engine = deps.workflowEngineV2 || getWorkflowEngineV2();
  const state = await engine.getState(runId).catch(() => null);
  if (!isV2State(state)) return null;
  try {
    await engine.runAgain(runId, { callId, user });
  } catch (error) {
    if (error?.code === 'RUN_AGAIN_NOT_AVAILABLE') {
      throw new ServiceError('RUN_AGAIN_NOT_AVAILABLE', error.message);
    }
    if (error?.code === 'WORKFLOW_DEFINITION_MISSING') {
      throw new ServiceError(
        'WORKFLOW_DEFINITION_MISSING',
        'The definition of this run is missing'
      );
    }
    throw error;
  }
  return {
    runId,
    chatId: typeof state.data?._chatId === 'string' ? state.data._chatId : null
  };
}

/** The call id of a "Run again" request body, or a 400. */
function callIdOf(body) {
  const callId = body?.callId;
  if (typeof callId !== 'string' || !isValidId(callId)) {
    throw new ServiceError('VALIDATION_FAILED', 'callId must be the id of the call to run again', {
      details: [{ field: 'callId', message: 'must be an id' }]
    });
  }
  return callId;
}

/**
 * The refusal of a caller who knows a run and may not do `intent` with it.
 * A steer has its own code: the client shows why the message was not sent. Its
 * text names neither a chat nor an owner: the same code answers for an agent
 * run and a workflow run, which have no chat and take no message from anybody.
 *
 * @param {string} intent - a run intent, or a human event kind
 * @returns {ServiceError}
 */
function runForbidden(intent) {
  if (intent === 'steer') {
    return new ServiceError(
      'RUN_STEER_FORBIDDEN',
      'Only the person this answer is written for can send a message while it is being written'
    );
  }
  const action =
    {
      read: 'access run',
      delete: 'delete run',
      stop: 'stop run',
      feedback: 'rate run',
      rerun: 'choose for run'
    }[intent] || 'access run';
  return new ServiceError('FORBIDDEN', `Insufficient permissions: ${action} required`);
}

/**
 * The run access of the request for `intent`, or the refusal as an error.
 *
 * @param {string} runId
 * @param {Object} user - req.user
 * @param {string} intent - one of `RUN_INTENTS`
 * @returns {Promise<{ok: true, meta: Object, viaAdmin?: boolean}>}
 * @throws {ServiceError} `NOT_FOUND`, `FORBIDDEN` or `RUN_STEER_FORBIDDEN`
 */
async function requireRunAccess(runId, user, intent) {
  const auth = await loadRunAccess(runId, user, { intent });
  if (auth.ok) return auth;
  throw auth.status === 404 ? new ServiceError('NOT_FOUND', 'Run not found') : runForbidden(intent);
}

/**
 * Write what an admin did to somebody else's run to the audit log.
 *
 * @param {import('express').Request} req
 * @param {'update'|'delete'} action
 * @param {string} runId
 * @param {Object} meta - the run's record
 * @param {string} summary
 * @param {Object} [details]
 * @param {'success'|'failure'} [result='success']
 */
function auditAdminRunAction(req, action, runId, meta, summary, details = {}, result = 'success') {
  logAudit({
    req,
    action,
    resource: 'run',
    resourceId: runId,
    summary,
    result,
    details: {
      runKind: meta?.kind || null,
      // The run's owner as the ledger records it (a pseudonym in that mode).
      principalId: meta?.principalId || null,
      anonymous: meta?.anonymous === true,
      ...details
    }
  });
}

/**
 * The record of a chat turn that is a stored job and has not started yet: it
 * waits for a place, so the ledger has no run of it. Read by the chat's owner
 * and governance, as its run will be (`RUN_INTENT_RULES.read`); a project member
 * who may read the chat may not read its run, now or once it started. Null
 * for anything else.
 *
 * @param {string} runId
 * @param {Object} user - req.user
 * @param {Object} [deps] - Test seams
 * @param {Function} [deps.readJob] - `readRunJob`
 * @param {Function} [deps.authorize] - `authorizeChat`
 * @returns {Promise<Object|null>}
 */
export async function queuedChatRun(
  runId,
  user,
  { readJob = readRunJob, authorize = authorizeChat } = {}
) {
  const job = await readJob(runId);
  const chatId = job?.head?.recipe?.chatId;
  if (!job?.head || typeof chatId !== 'string') return null;
  const access = await authorize(chatId, user, { intent: 'read' });
  if (!access.ok || !access.chat || access.viaProject) return null;
  return {
    runId,
    kind: 'chat',
    anonymous: false,
    startedAt: null,
    refs: {
      chatId,
      ...(job.head.recipe.messageId ? { messageId: job.head.recipe.messageId } : {})
    },
    identityMode: access.chat.identityMode || null,
    ...jobRunState(job),
    seq: 0
  };
}

/**
 * @param {import('express').Application} app
 * @param {Object} [deps]
 * @param {{limit?: number, windowMs?: number}} [deps.steerRateLimit] - The limit on
 *   messages into a running answer (tests)
 */
/**
 * The one revision of a locked definition, which keeps no revision documents:
 * the definition the run started with.
 */
function firstRevisionOf(record) {
  return {
    revision: 1,
    definitionHash: record.definitionHash,
    definition: record.definition,
    cause: null,
    changes: null,
    createdAt: record.createdAt
  };
}

/** A step the server adds to every plan: never named as a change of the plan. */
function isServerPlanStep(id) {
  return id === PLAN_START_STEP_ID || id === PLAN_CHECK_STEP_ID || isPlanApprovalStepId(id);
}

/**
 * The titles of the steps a revision added, changed and removed, in the
 * reader's language, for the chat to say what changed in words: added and
 * changed as the revision has them, removed as the revision before had them.
 * The steps the server adds to a plan are left out.
 *
 * @param {Object} entry - A revision (`DefinitionStore#revisions`).
 * @param {Object|null} previous - The revision before it.
 * @param {string} language
 * @returns {{added: string[], changed: string[], removed: string[]} | null}
 */
function changedTitlesOf(entry, previous, language) {
  if (!entry?.changes) return null;
  const titlesOf = revision => {
    const { steps } = planOf({ definition: revision?.definition }, null, { language });
    return new Map(steps.map(step => [step.id, step.title]));
  };
  const now = titlesOf(entry);
  const before = previous ? titlesOf(previous) : new Map();
  const named = (ids, titles) =>
    (Array.isArray(ids) ? ids : [])
      .filter(id => !isServerPlanStep(id) && titles.has(id))
      .map(id => titles.get(id));
  return {
    added: named(entry.changes.added, now),
    changed: named(entry.changes.changed, now),
    removed: named(entry.changes.removed, before)
  };
}

/** The approvals queue answers from a scan of the interactions at most this old. */
const APPROVER_QUEUE_MAX_AGE_MS = 15_000;

export default function registerRunRoutes(app, deps = {}) {
  const steerLimiter = createRunSteerLimiter(deps.steerRateLimit);

  /**
   * @swagger
   * /api/runs:
   *   get:
   *     summary: The signed-in user's own running and waiting runs
   *     description: >-
   *       What runs for the caller and what waits for them (the Notifications page): chat answers,
   *       runs of their scheduled tasks and workflow runs that run or wait to start, runs that
   *       wait for the caller's approval or answer, and runs that ended as `needs_attention`
   *       and wait for the caller's choice. Only the caller's own runs: the server reads every
   *       source by the caller's id, and there is no parameter for another user (an admin lists
   *       every run through `GET /api/admin/runs`). Every other query parameter is ignored.
   *       Sorted 'Needs you' first, then 'Running', newest activity first in each.
   *
   *       A row carries `section` (`needs_you` or `running`), `kind` with `kindLabelKey` and
   *       the English `kindLabel`, `title`, `chatId`, `taskId`, `target` (where the row opens:
   *       `{ type: 'chat', appId, chatId, runId }`, `{ type: 'task', taskId }` or
   *       `{ type: 'workflow', executionId }`), `state`, `stalled`, `stopping`, `runsAs` (`{ type: 'user', self: true }`),
   *       `startedAt`, `lastActivityAt`, `reason` and `expectedAction` (each
   *       `{ labelKey, params, text }`; `reason` also has a `code`), `actions[]`
   *       (`{ id: 'open' | 'stop' | 'retry', labelKey, text }`; a `stop` also has `via`, where
   *       the stop is sent: `{ type: 'run', runId }` for `POST /api/runs/{runId}/human-events`,
   *       `{ type: 'task_run', taskId, taskRunId }` for
   *       `POST /api/schedules/{taskId}/runs/{taskRunId}/_cancel`) and `childCount`, the
   *       runs it started that have not ended. A row never carries message text or tool arguments.
   *       Behind the feature `notifications`.
   *     tags: [Runs]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 200, default: 100 } }
   *       - { in: query, name: cursor, schema: { type: string } }
   *     responses:
   *       200:
   *         description: >-
   *           `{ items, nextCursor, counts: { needsYou, running } }`; `counts` are for the whole
   *           list, not the page.
   *       400: { description: The cursor is not valid (INVALID_CURSOR) }
   *       403:
   *         description: >-
   *           An anonymous caller (FORBIDDEN), or the feature `notifications` is off (FEATURE_DISABLED)
   */
  app.get(
    buildServerPath('/api/runs'),
    authRequired,
    requireFeature('notifications'),
    async (req, res) => {
      if (isAnonymousUser(req.user)) {
        throw new ServiceError('FORBIDDEN', 'Insufficient permissions: list runs required');
      }
      // Only `limit` and `cursor` are read: nothing in the query names whose runs these are.
      const limit = limitFrom(req.query.limit, { fallback: 100, max: 200 });
      const { rows, counts } = await listMyActivity(req.user, deps.activity);
      const page = pageOfList(rows, { limit, cursor: req.query.cursor });
      res.json({ ...page, counts });
    }
  );

  /**
   * @swagger
   * /api/upcoming-runs:
   *   get:
   *     summary: List the caller's work that has not started yet
   *     description: >-
   *       The follow-ups of the caller's chats that wait for their time, and the next run of
   *       each of the caller's active scheduled tasks within 24 hours, the earliest due first.
   *       Each item is `{ kind: 'followup' | 'task', id, dueAt, title }` with `chatId` and
   *       `appId` for a follow-up and `taskId` for a task. Never a prompt. Behind the feature
   *       `notifications`; a source whose feature is off lists nothing.
   *     tags: [Runs]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200: { description: '`{ items }`' }
   *       403:
   *         description: >-
   *           An anonymous caller (FORBIDDEN), or the feature `notifications` is off (FEATURE_DISABLED)
   */
  app.get(
    buildServerPath('/api/upcoming-runs'),
    authRequired,
    requireFeature('notifications'),
    async (req, res) => {
      if (isAnonymousUser(req.user)) {
        throw new ServiceError('FORBIDDEN', 'Insufficient permissions: list runs required');
      }
      res.json(await listUpcomingRuns(req.user, deps.upcoming));
    }
  );

  app.get(buildServerPath('/api/runs/:runId'), authRequired, async (req, res) => {
    const { runId } = req.params;
    assertValidId(runId, 'run');
    const auth = await loadRunAccess(runId, req.user, { intent: 'read' });
    if (!auth.ok) {
      // A chat turn that waits for a place has a job and no ledger yet.
      const queued = auth.status === 404 ? await queuedChatRun(runId, req.user) : null;
      if (queued) return res.json({ ...queued, persisted: runLog.isEnabled() });
      throw auth.status === 404
        ? new ServiceError('NOT_FOUND', 'Run not found')
        : runForbidden('read');
    }
    const state = await runStateOf(runId, {
      meta: auth.meta,
      ended: runLog.getRunMeta(runId)?.ended
    });
    const attention = await attentionCards(runId, req.user);
    res.json({
      ...auth.meta,
      ...state,
      ...(attention ? { attention } : {}),
      seq: await runLog.lastSeq(runId),
      persisted: runLog.isEnabled()
    });
  });

  const turnDeps = {
    chatService: deps.chatService || new ChatService(),
    getLocalizedError: deps.getLocalizedError || getLocalizedError,
    timeoutMs: deps.timeoutMs ?? config.REQUEST_TIMEOUT
  };

  /**
   * @swagger
   * /api/runs/{runId}/_run-again:
   *   post:
   *     summary: Run a call whose outcome is unknown again
   *     description: >-
   *       A run that ended as `needs_attention` stopped at a call that may have changed
   *       something and whose outcome is unknown (the server stopped while it ran). The
   *       system never repeats such a call; its owner may. This starts a new run in the
   *       same chat that continues where the run stopped, with the call under a new call
   *       id: the call passes the approval like any other call, and the new run's evidence
   *       record links both calls (`reruns`). The choice is made once; the run's owner
   *       only (an admin who is not the owner gets 403). The new run's frames come over the
   *       chat's stream. For a run of a version 2 workflow, the step whose outcome is
   *       unknown runs once more in the same run, under a new call id, and the workflow
   *       goes on from there: `runId` is the run itself.
   *     tags: [Runs]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - { in: path, name: runId, required: true, schema: { type: string } }
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [callId]
   *             properties:
   *               callId:
   *                 type: string
   *                 description: The call the run stopped at (`attention[].callId` of the run)
   *     responses:
   *       202:
   *         description: The new run started. `Location` is the new run.
   *         headers:
   *           Location: { schema: { type: string }, description: '/api/runs/{newRunId}' }
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 runId: { type: string, description: The new run }
   *                 chatId: { type: string }
   *       400: { description: No call id (VALIDATION_FAILED) }
   *       403: { description: Not the run's owner (FORBIDDEN) }
   *       404: { description: No such run (NOT_FOUND) }
   *       409:
   *         description: >-
   *           `RUN_AGAIN_NOT_AVAILABLE`: the run waits for no choice about this call, the
   *           choice was made, or what the run did cannot be read back unchanged.
   *           `CHAT_BUSY`: an answer is being written in the chat.
   */
  app.post(buildServerPath('/api/runs/:runId/_run-again'), authRequired, async (req, res) => {
    const { runId } = req.params;
    assertValidId(runId, 'run');
    await requireRunAccess(runId, req.user, 'rerun');
    const callId = callIdOf(req.body);
    // A run of the new workflow engine runs its step again itself, in the same run.
    const workflowRun = await workflowRunAgain(runId, callId, deps, req.user);
    if (workflowRun) {
      res
        .status(202)
        .location(buildServerPath(`/api/runs/${encodeURIComponent(workflowRun.runId)}`))
        .json(workflowRun);
      return;
    }
    const started = await runAgain({
      runId,
      callId,
      user: req.user,
      startTurn: deps.startChatTurn || startChatTurn,
      turnContext: { ...turnDeps, appMemoKey: req, sink: null },
      request: {
        principalRef: principalRefOf(req.user),
        language: req.body?.language || req.headers['accept-language']?.split(',')[0],
        clientTimezone:
          typeof req.body?.clientTimezone === 'string' ? req.body.clientTimezone : null,
        client: {
          sessionId: req.headers['x-session-id'],
          userAgent: req.headers['user-agent'],
          ip: req.ip,
          url: req.originalUrl
        }
      }
    });
    // The new run goes on without this request; the chat's stream tells it.
    started.done?.catch(error =>
      logger.warn('A run started by Run again failed', {
        component: 'RunRoutes',
        runId: started.runId,
        error: error.code || error.message
      })
    );
    res
      .status(202)
      .location(buildServerPath(`/api/runs/${encodeURIComponent(started.runId)}`))
      .json({ runId: started.runId, chatId: started.chatId });
  });

  /**
   * @swagger
   * /api/runs/{runId}/_leave-as-is:
   *   post:
   *     summary: Leave a call whose outcome is unknown as it is
   *     description: >-
   *       The owner's other choice for a run that ended as `needs_attention`: nothing is
   *       repeated, and the run no longer needs attention. Made once; the run's owner only.
   *     tags: [Runs]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - { in: path, name: runId, required: true, schema: { type: string } }
   *     responses:
   *       204: { description: Recorded }
   *       403: { description: Not the run's owner (FORBIDDEN) }
   *       404: { description: No such run (NOT_FOUND) }
   *       409: { description: 'RUN_AGAIN_NOT_AVAILABLE: no choice is pending, or it was made' }
   */
  app.post(buildServerPath('/api/runs/:runId/_leave-as-is'), authRequired, async (req, res) => {
    const { runId } = req.params;
    assertValidId(runId, 'run');
    await requireRunAccess(runId, req.user, 'rerun');
    await leaveAsIs({ runId });
    res.status(204).end();
  });

  app.get(buildServerPath('/api/runs/:runId/events'), authRequired, async (req, res) => {
    const { runId } = req.params;
    assertValidId(runId, 'run');
    await requireRunAccess(runId, req.user, 'read');
    const after = offsetFromCursor(req.query.cursor);
    const limit = limitFrom(req.query.limit, { fallback: 1000, max: 5000 });
    // Without the late records of a holder that was taken over (`fencing.js`):
    // the run as it went on, in both views. The evidence lists them apart.
    const events = await runLog.readEvents(runId, { afterSeq: after, limit, dropLate: true });
    // A finished chat or inference run keeps its journal for 15 minutes only;
    // what it did is in its evidence record (`/evidence`) from then on.
    if (events.length === 0 && (await runLog.isJournalDeleted(runId))) throw journalNotKept();
    // The cursor stands for the last raw ledger sequence this page read. A
    // projected page can be empty (headers and budget events produce no
    // envelopes) while more of the ledger remains, so the walk
    // follows the cursor, never the items: it ends on a page that read nothing.
    const nextCursor = events.length ? offsetCursor(events[events.length - 1].seq) : null;
    // No `lastSeq`. It used to be answered per page, and on a provider whose
    // append log cannot stop early — the filesystem one cannot, since a
    // record's position need not follow its sequence number — that was a
    // second full parse of the stream on top of the one `readEvents` just
    // did. Replaying a 20k-event run in 1000-event pages paid for it twenty
    // times. The client only ever used it to stop one page early: the walk
    // terminates on a page that makes no progress (`ledgerPages.js`), so
    // dropping it costs one empty request at the end of a re-sync and halves
    // the reads for the whole of it.
    if (req.query.view === 'sse') {
      // Client re-sync: the same envelopes the live stream would have carried.
      return res.json({
        runId,
        items: events.flatMap(projectLedgerEvent).map(clientEnvelope),
        nextCursor
      });
    }
    res.json({ runId, items: events, nextCursor });
  });

  app.delete(buildServerPath('/api/runs/:runId'), authRequired, async (req, res) => {
    const { runId } = req.params;
    assertValidId(runId, 'run');
    // The owner, or an admin. An anonymous run is deleted by the guest who owns
    // its chat; holding its id is not enough.
    const auth = await requireRunAccess(runId, req.user, 'delete');
    let result;
    let deleted = false;
    try {
      result = await runLog.deleteRun(runId);
      deleted = true;
    } finally {
      // An admin's delete of somebody else's run is on record whatever became of it.
      if (auth.viaAdmin) {
        auditAdminRunAction(
          req,
          'delete',
          runId,
          auth.meta,
          'Admin deleted a run that is not their own',
          {},
          deleted ? 'success' : 'failure'
        );
      }
    }
    // A run without a chat keeps its evidence record beside the ledger (#3687).
    try {
      await getChatEvidenceRepository().deleteRun(runId);
    } catch (error) {
      logger.error('Run evidence not deleted', {
        component: 'RunRoutes',
        runId,
        error: error.message
      });
    }
    res.json(result);
  });

  /**
   * @swagger
   * /api/runs/{runId}/evidence:
   *   get:
   *     summary: The evidence record of a run without a chat
   *     description: >-
   *       For `/v1/chat/completions` and Responses API runs without a conversation: what went
   *       into and came out of every model call and tool call. Content is referenced as
   *       `sha256:<hex>` and read through `/api/runs/{runId}/evidence/content/{sha256}`. The
   *       run's caller only. See docs/chat-evidence.md.
   *     tags: [Runs]
   *     parameters:
   *       - { in: path, name: runId, required: true, schema: { type: string } }
   *     responses:
   *       200: { description: The evidence record }
   *       404:
   *         description: >-
   *           No record, not the caller's, or the record is switched off (EVIDENCE_NOT_RECORDED)
   */
  app.get(buildServerPath('/api/runs/:runId/evidence'), authRequired, async (req, res) => {
    const { runId } = req.params;
    assertValidId(runId, 'run');
    sendEvidence(
      res,
      await readEvidenceRecord({ kind: 'run', id: runId, ownerId: req.user?.id ?? null })
    );
  });

  /**
   * @swagger
   * /api/runs/{runId}/evidence/content/{sha256}:
   *   get:
   *     summary: One piece of content a run's evidence record refers to
   *     description: The canonical JSON of the item named `sha256:<hex>`. The run's caller only.
   *     tags: [Runs]
   *     parameters:
   *       - { in: path, name: runId, required: true, schema: { type: string } }
   *       - { in: path, name: sha256, required: true, schema: { type: string, pattern: '^[a-f0-9]{64}$' } }
   *     responses:
   *       200: { description: The content, application/json }
   *       400: { description: Not a lower-case hex SHA-256 (BAD_REQUEST) }
   *       404: { description: No such content, not the caller's, or switched off (EVIDENCE_NOT_RECORDED) }
   */
  app.get(
    buildServerPath('/api/runs/:runId/evidence/content/:sha256'),
    authRequired,
    async (req, res) => {
      const { runId, sha256 } = req.params;
      assertValidId(runId, 'run');
      sendEvidence(
        res,
        await readEvidenceContent({ kind: 'run', id: runId, sha256, ownerId: req.user?.id ?? null })
      );
    }
  );

  /**
   * @swagger
   * /api/runs/{runId}/case-file:
   *   get:
   *     summary: One of the caller's own runs as a case file
   *     description: >-
   *       A file to hand to support or development: what the run did, step by step. By default
   *       it holds no text, only sizes. With `content=masked` it holds the texts too, with
   *       personal data and secrets replaced by placeholders. The run's owner only; feature
   *       `caseFiles`. See docs/case-files.md.
   *     tags: [Runs]
   *     parameters:
   *       - { in: path, name: runId, required: true, schema: { type: string } }
   *       - { in: query, name: content, schema: { type: string, enum: [none, masked], default: none } }
   *     responses:
   *       200: { description: The case file }
   *       400: { description: Another value of `content` (VALIDATION_FAILED) }
   *       403: { description: Not the caller's run }
   *       404: { description: No such run, or no record was kept for it (EVIDENCE_NOT_RECORDED) }
   */
  app.get(
    buildServerPath('/api/runs/:runId/case-file'),
    authRequired,
    requireFeature('caseFiles'),
    async (req, res) => {
      const { runId } = req.params;
      assertValidId(runId, 'run');
      const content = caseFileContentOf(req.query.content);
      await requireRunAccess(runId, req.user, 'values');
      const read = deps.caseFileOfRun || caseFileOfRun;
      const file = await read({ runId, content, person: req.user });
      recordCaseFile(content, 'owner');
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(file);
    }
  );

  /**
   * @swagger
   * /api/runs/{runId}/plan:
   *   get:
   *     summary: The steps of a version 2 workflow run
   *     description: >-
   *       The steps of the definition the run executes, each with its title in the caller's
   *       language, its status, the For each it belongs to (`parent`) and the steps it waits
   *       for (`after`). The definition is the one the run started with: an admin who edits the
   *       workflow changes new runs only. `definitionHash` names that definition, as the run's
   *       evidence record does. For a workflow run of the new engine only; the access check is
   *       the run's read check.
   *     tags: [Runs]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - { in: path, name: runId, required: true, schema: { type: string } }
   *       - { in: query, name: lang, schema: { type: string, example: de }, description: Language of the titles (default en) }
   *     responses:
   *       200:
   *         description: >-
   *           `{ runId, status, valuesAvailable, revision, definitionHash, locked, steps: [{ id, kind, title,
   *           status, parent, after, chatVisible }] }`. A For each that listed its items
   *           also has `progress` (`{ total, done, failed, running, waiting, skipped }`, and
   *           `round` and `maxRounds` while a For each of one item repeats it round by round,
   *           when its body steps show their own status),
   *           `failedItems` (`[{ number, label, step, stepTitle, code, message }]`, at most
   *           100) and `failedItemsMore`, and `partial: true` when it finished without some of
   *           them. `leftOut` (`{ failed, overLimit, total }`, or null) counts them for the
   *           run. `usage` (`{ inputTokens, outputTokens, toolCalls }`) on
   *           the plan is what the run used so far, on a step what the step used, a For each
   *           with its body; left out where nothing was used. `valuesAvailable` says whether the caller may read
   *           what each step read and returned (`GET /api/runs/{runId}/plan/steps/{stepId}`).
   *           For that person, a step that did something also has `activity`
   *           (`{ items, more?, moreRuns?, waitingMs? }`): its searches, the documents and pages it
   *           opened, the tools and connected systems it called and its sub-agents, as rows of
   *           a chat answer's activity list (at most 50, the newest; `more` counts the older
   *           ones; `moreRuns` counts the earlier items of a For each that were not read), and how long it has waited for the model.
   *       403: { description: Not the caller's run (FORBIDDEN) }
   *       404: { description: No such run, or not a run of a version 2 workflow (NOT_FOUND) }
   *       409: { description: The definition of the run is missing (WORKFLOW_DEFINITION_MISSING) }
   */
  /**
   * The engine, state and definition record of a version 2 run the caller may
   * read; refuses everything else.
   */
  async function planSourceOf(runId, user, intent = 'read') {
    assertValidId(runId, 'run');
    await requireRunAccess(runId, user, intent);
    const engine = deps.workflowEngineV2 || getWorkflowEngineV2();
    const state = await engine.getState(runId);
    if (!isV2State(state)) {
      throw new ServiceError('NOT_FOUND', 'This run has no plan: it is not a version 2 workflow');
    }
    const definitions = deps.workflowDefinitions || getDefinitionStore();
    try {
      const record = await definitions.get(runId, { cache: false });
      return { engine, state, definitions, record };
    } catch (error) {
      if (error.code === 'WORKFLOW_DEFINITION_MISSING') {
        throw new ServiceError(
          'WORKFLOW_DEFINITION_MISSING',
          'The definition of this run is missing'
        );
      }
      throw error;
    }
  }

  const readStepActivities = createStepActivityReader();

  /** What each step did, or null when it cannot be read: the plan shows without it. */
  async function stepActivities(runId, steps) {
    try {
      return await readStepActivities({ runId, steps, runLog: deps.runLog || runLog });
    } catch (error) {
      logger.warn('What the steps of a run did could not be read', {
        component: 'RunRoutes',
        runId,
        error: error?.name || 'Error'
      });
      return null;
    }
  }

  /** The language of step titles from `?lang`, else English. */
  function planLanguageOf(req) {
    const lang = typeof req.query.lang === 'string' ? req.query.lang : '';
    return /^[a-z]{2}(-[A-Za-z]{2})?$/.test(lang) ? lang.slice(0, 2) : 'en';
  }

  app.get(buildServerPath('/api/runs/:runId/plan'), authRequired, async (req, res) => {
    const { runId } = req.params;
    const { engine, state, record } = await planSourceOf(runId, req.user);
    const language = planLanguageOf(req);
    // The steps as the newest holder of the run keeps them (`v2/stepState.js`).
    const steps = (await engine.stepsOf?.(runId)) ?? state.steps;
    const values = await loadRunAccess(runId, req.user, { intent: 'values' });
    const usage = (await engine.usageOf?.(runId)) ?? state.usage;
    const plan = planOf(record, { ...state, steps }, { language, usage });
    // What the steps searched and called is the owner's alone, like the values.
    const activities = values.ok === true ? await stepActivities(runId, plan.steps) : null;
    res.json({
      runId,
      status: state.status,
      valuesAvailable: values.ok === true,
      ...plan,
      steps: plan.steps.map(step => {
        const activity = activities?.get(step.id);
        return activity ? { ...step, activity } : step;
      })
    });
  });

  /**
   * @swagger
   * /api/runs/{runId}/plan/steps/{stepId}:
   *   get:
   *     summary: What a step of a version 2 workflow run read and returned
   *     description: >-
   *       The values the step read (`inputs`), each with its name and where it comes from, and
   *       the value it returned (`output`) or why it failed (`error`). Long values are cut and
   *       marked `shortened`. Only for the person the run belongs to: an admin gets 403 for
   *       somebody else's run. `loop` is set for a step inside a For each; `item` picks the item. A
   *       finished For each keeps the values of its items only in a test run (`itemsKept`).
   *     tags: [Runs]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - { in: path, name: runId, required: true, schema: { type: string } }
   *       - { in: path, name: stepId, required: true, schema: { type: string } }
   *       - { in: query, name: item, schema: { type: integer, minimum: 1 }, description: The item of the For each (default the first that failed, else the first) }
   *       - { in: query, name: lang, schema: { type: string, example: de }, description: Language of the titles (default en) }
   *     responses:
   *       200:
   *         description: >-
   *           `{ id, kind, title, status, startedAt, completedAt, model, inputs: [{ name, from:
   *           [{ kind, title? }], value, shortened }], output: { value, shortened } | null,
   *           error: { code, message } | null, loop: { title, itemsKept, item, total, label } |
   *           null }`. `from.kind` is `step`, `input`, `item`, `chat`, `conversation`, `person`
   *           or `fixed`.
   *       400: { description: The item is not a whole number of at least 1 (VALIDATION_FAILED) }
   *       403: { description: Not the caller's own run (FORBIDDEN) }
   *       404: { description: No such run or step, or not a run of a version 2 workflow (NOT_FOUND) }
   *       409: { description: The definition of the run is missing (WORKFLOW_DEFINITION_MISSING) }
   */
  app.get(
    buildServerPath('/api/runs/:runId/plan/steps/:stepId'),
    authRequired,
    async (req, res) => {
      const { runId, stepId } = req.params;
      const { engine, state, record } = await planSourceOf(runId, req.user, 'values');
      if (req.query.item !== undefined && !/^[1-9]\d{0,6}$/.test(String(req.query.item))) {
        throw new ServiceError('VALIDATION_FAILED', 'The item is a whole number of at least 1');
      }
      const steps = (await engine.stepsOf?.(runId)) ?? state.steps;
      const values = runStepValuesOf(record.definition, state, steps, stepId, {
        item: req.query.item === undefined ? null : Number(req.query.item),
        language: planLanguageOf(req)
      });
      if (!values) throw new ServiceError('NOT_FOUND', 'The run has no such step');
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(values);
    }
  );

  /**
   * @swagger
   * /api/runs/{runId}/plan/revisions:
   *   get:
   *     summary: The revisions of the plan of a version 2 workflow run
   *     description: >-
   *       Every revision of the run's plan, oldest first. A run that writes its own plan (a
   *       planned agent run) has one revision per change, each naming the call that caused it
   *       and what it changed. A run that follows a fixed definition (`locked`) has one
   *       revision, the definition it started with, with `cause` and `changes` null. The list
   *       is never longer than `platform.workflows.plan.maxRevisions` (at most 50), so it has
   *       one page. The access check is the run's read check.
   *     tags: [Runs]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - { in: path, name: runId, required: true, schema: { type: string } }
   *       - { in: query, name: lang, schema: { type: string, example: de }, description: Language of the titles (default en) }
   *     responses:
   *       200:
   *         description: >-
   *           `{ items: [{ revision, definitionHash, cause: { callId, toolId, reason? } | null,
   *           changes: { added, changed, removed, kept } | null, titles: { added, changed,
   *           removed } | null, stepCount, createdAt }], nextCursor: null, locked }`. `changes`
   *           names step ids; `titles` names the same steps by their titles in the caller's
   *           language, without the steps the server adds to every plan. `reason` is why the
   *           agent changed the plan, in its words.
   *       403: { description: Not the caller's run (FORBIDDEN) }
   *       404: { description: No such run, or not a run of a version 2 workflow (NOT_FOUND) }
   *       409: { description: The definition of the run is missing (WORKFLOW_DEFINITION_MISSING) }
   */
  app.get(buildServerPath('/api/runs/:runId/plan/revisions'), authRequired, async (req, res) => {
    const { runId } = req.params;
    const { definitions, record } = await planSourceOf(runId, req.user);
    const stored = await definitions.revisions(runId);
    const entries = stored.length > 0 ? stored : [firstRevisionOf(record)];
    const language = planLanguageOf(req);
    res.json({
      items: entries.map((entry, index) => ({
        revision: entry.revision,
        definitionHash: entry.definitionHash,
        cause: entry.cause ?? null,
        changes: entry.changes ?? null,
        titles: changedTitlesOf(entry, entries[index - 1] ?? null, language),
        stepCount: entry.definition?.steps?.length ?? 0,
        createdAt: entry.createdAt
      })),
      nextCursor: null,
      locked: record.source?.locked !== false
    });
  });

  /**
   * @swagger
   * /api/runs/{runId}/plan/revisions/{revision}:
   *   get:
   *     summary: One revision of the plan of a version 2 workflow run
   *     description: >-
   *       The steps of the plan as revision `revision` had them, each with its title in the
   *       caller's language, the For each it belongs to (`parent`) and the steps it waits for
   *       (`after`), with the call that caused the revision and what it changed. The statuses
   *       of the steps are those of the run now (`GET /api/runs/{runId}/plan`), not part of a
   *       revision. The access check is the run's read check.
   *     tags: [Runs]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - { in: path, name: runId, required: true, schema: { type: string } }
   *       - { in: path, name: revision, required: true, schema: { type: integer, minimum: 1 } }
   *       - { in: query, name: lang, schema: { type: string, example: de }, description: Language of the titles (default en) }
   *     responses:
   *       200:
   *         description: >-
   *           `{ runId, revision, definitionHash, cause, changes, createdAt, steps: [{ id, kind,
   *           title, parent, after, chatVisible }] }`
   *       400: { description: The revision is not a whole number of at least 1 (VALIDATION_FAILED) }
   *       403: { description: Not the caller's run (FORBIDDEN) }
   *       404: { description: No such run or revision, or not a run of a version 2 workflow (NOT_FOUND) }
   *       409: { description: The definition of the run is missing (WORKFLOW_DEFINITION_MISSING) }
   */
  app.get(
    buildServerPath('/api/runs/:runId/plan/revisions/:revision'),
    authRequired,
    async (req, res) => {
      const { runId } = req.params;
      const number = /^[1-9]\d{0,3}$/.test(req.params.revision)
        ? Number(req.params.revision)
        : null;
      if (number === null) {
        throw new ServiceError('VALIDATION_FAILED', 'The revision is a whole number of at least 1');
      }
      const { definitions, record } = await planSourceOf(runId, req.user);
      const entry =
        (await definitions.revision(runId, number)) ??
        (number === 1 && record.source?.locked !== false ? firstRevisionOf(record) : null);
      if (!entry) throw new ServiceError('NOT_FOUND', `The plan has no revision ${number}`);
      const { steps } = planOf({ ...record, definition: entry.definition }, null, {
        language: planLanguageOf(req)
      });
      res.json({
        runId,
        revision: entry.revision,
        definitionHash: entry.definitionHash,
        cause: entry.cause ?? null,
        changes: entry.changes ?? null,
        createdAt: entry.createdAt,
        steps: steps.map(({ status: _status, ...step }) => step)
      });
    }
  );

  app.get(buildServerPath('/api/runs/:runId/interactions'), authRequired, async (req, res) => {
    const { runId } = req.params;
    assertValidId(runId, 'run');
    const auth = await loadRunAccess(runId, req.user, { intent: 'read' });
    const interactions = await interactionService.listPending({ runId });
    // The run may be gone from memory (persistence off, restart) while its
    // interactions are still on record: the principal recorded on them decides.
    if (
      !auth.ok &&
      !(
        interactions.length &&
        (await loadInteractionAccess(interactions[0], req.user, { intent: 'read' }))
      )
    ) {
      throw auth.status === 404
        ? new ServiceError('NOT_FOUND', 'Run not found')
        : new ServiceError('FORBIDDEN', 'Insufficient permissions: access run required');
    }
    // Tool approval arguments in full only for their requester (#2945).
    const visible = [];
    for (const i of interactions) {
      const mode = i.source?.identityMode || runLog.identityMode();
      const mine =
        !!i.source?.principalId &&
        i.source.principalId === (await resolvePrincipal(req.user, { mode })).id;
      visible.push(mine ? i : redactInteractionForViewer(i));
    }
    res.json({ items: visible });
  });

  /**
   * @swagger
   * /runs/{runId}/interactions/{interactionId}/answer:
   *   post:
   *     summary: Answer an interaction (question, approval, review)
   *     description: |
   *       The one answer endpoint for every human touchpoint: a chat clarification
   *       (`ask_user`), a workflow `human` node checkpoint or an agent approval.
   *       For a checkpoint the run id is the execution id and the interaction id is
   *       the checkpoint id; the answer is validated against the node, the workflow
   *       routes on the chosen branch and the execution resumes before the answer is
   *       accepted. A rejected answer (invalid option, missing form field,
   *       unauthorized approver, execution not paused on this checkpoint) returns
   *       4xx with a `code` and leaves the interaction pending.
   *     tags:
   *       - Runs
   *       - Human Checkpoint
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: runId
   *         required: true
   *         schema:
   *           type: string
   *       - in: path
   *         name: interactionId
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               value:
   *                 description: Chosen option value, free text or decision keyword
   *               data:
   *                 type: object
   *                 description: Structured payload (form data) when the prompt has an inputSchema
   *               decision:
   *                 type: string
   *                 enum: [approve, edit, reject, respond]
   *               reason:
   *                 type: string
   *               skipped:
   *                 type: boolean
   *               channel:
   *                 type: string
   *                 enum: [chat, run_page, queue, api]
   *     responses:
   *       200:
   *         description: Answer accepted; the interaction is returned with its answer
   *       400:
   *         description: Invalid answer, or the execution rejected it
   *       403:
   *         description: >-
   *           Not an approver, or not the run's owner. An admin does not answer an interaction of
   *           another user's run unless it names an approver group; an admin does answer for a run
   *           that belongs to no person (an agent's own identity, a workflow a trigger started). An
   *           interaction of an anonymous run is answered from the browser session that owns its
   *           chat.
   *       404:
   *         description: Run or interaction not found
   *       409:
   *         description: Interaction already answered, or the execution is not paused on it
   *       410:
   *         description: Interaction expired
   */
  app.post(
    buildServerPath('/api/runs/:runId/interactions/:interactionId/answer'),
    authRequired,
    async (req, res) => {
      const { runId, interactionId } = req.params;
      assertValidId(runId, 'run');
      assertValidId(interactionId, 'interaction');
      const parsed = interactionAnswerRequestSchema.safeParse(req.body || {});
      if (!parsed.success) {
        throw parsed.error;
      }
      const interaction = await interactionService.get(interactionId);
      if (!interaction || interaction.runId !== runId) {
        throw new ServiceError('NOT_FOUND', 'Interaction not found');
      }
      // Approver groups are enforced by the service. Otherwise only the owner
      // of the run answers: the answer continues the run with the owner's
      // rights, so an admin does not give it (except for a run that belongs to
      // no person), and for an anonymous run the ids are not enough (the guest
      // who owns its chat answers). The interaction outlives the run's
      // in-memory record, so it is authorized from its own source first.
      const hasApproverPolicy =
        Array.isArray(interaction.policy?.approverGroups) &&
        interaction.policy.approverGroups.length > 0;
      if (
        !hasApproverPolicy &&
        !(await loadInteractionAccess(interaction, req.user, { intent: 'answer' }))
      ) {
        throw new ServiceError(
          'FORBIDDEN',
          'Insufficient permissions: answer interaction required'
        );
      }
      // A chat tool approval is answered with the next chat message, which
      // also runs the approved call (#2945). Answered here, the interaction
      // would be settled while nothing ran the call.
      if (isChatToolApproval(interaction) || isViewToolApproval(interaction)) {
        throw new ServiceError('ANSWER_IN_CHAT', 'Answer this approval in its chat');
      }
      const channel = typeof req.body?.channel === 'string' ? req.body.channel : 'api';
      const answered = await interactionService.answer(interactionId, parsed.data, {
        user: req.user,
        channel: ['chat', 'run_page', 'queue', 'api'].includes(channel) ? channel : 'api'
      });
      res.json(answered);
    }
  );

  /**
   * @swagger
   * /runs/{runId}/human-events:
   *   post:
   *     summary: Deliver a human event (steer, stop, feedback) into a run
   *     description: |
   *       Records a `human/event` on the run's ledger. `stop` also aborts the run:
   *       a chat run's active model call (and any workflow it launched), or the
   *       engine cancels the workflow / agent execution.
   *
   *       Who may send which kind: only the run's owner, every kind. An admin
   *       stops another user's run through `POST /api/admin/runs/{runId}/_cancel`,
   *       which is written to the audit log; here an admin who is not the owner
   *       gets 403. For a run of an anonymous visitor the owner is the browser
   *       session that owns its chat.
   *       A `steer` is refused while the run waits for an approval, and one caller
   *       sends at most 30 of them per minute.
   *
   *       A `steer` is a message into the running answer. With `mode: 'steer'` (the
   *       default) it is read at the next step; with `mode: 'afterwards'` it is sent
   *       as the next message once the answer ends. The answer names its `id` (for
   *       `DELETE /api/runs/{runId}/human-events/{id}`) when a running answer took
   *       it; without `id` and `effect` no answer is running any more, and the
   *       client sends the text as a new message. A steer the answer did not read
   *       before it ended is sent as the next turn by the server. Only a chat
   *       answer takes `mode: 'afterwards'` (400 otherwise); a workflow, agent or
   *       API run drops what it did not read when it ends (`steer/dropped`).
   *     tags:
   *       - Runs
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: runId
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [kind]
   *             properties:
   *               kind:
   *                 type: string
   *                 enum: [steer, stop, feedback]
   *               message:
   *                 type: string
   *               mode:
   *                 type: string
   *                 enum: [steer, afterwards]
   *                 description: '`steer` only: read at the next step (default), or sent after the answer'
   *               messageId:
   *                 type: string
   *               rating:
   *                 oneOf:
   *                   - type: number
   *                   - type: string
   *     responses:
   *       200:
   *         description: >-
   *           Event recorded. `effect` names what a stop aborted, or where a steer went
   *           (`steer_queued`, `steer_relayed`); a steer a running answer took also has its `id`.
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 runId: { type: string }
   *                 seq: { type: integer, nullable: true }
   *                 id: { type: string, description: 'A steer a running answer took' }
   *                 effect: { type: string }
   *       400:
   *         description: "Invalid body, or `mode: 'afterwards'` for a run that is not a chat answer"
   *       403:
   *         description: >-
   *           Not the run's owner. `RUN_STEER_FORBIDDEN` for a `steer`, `FORBIDDEN` for the
   *           other kinds.
   *       404:
   *         description: Run not found
   *       409:
   *         description: >-
   *           `RUN_NOT_ACTIVE`: a `steer` for a run that waits for an approval. The approval
   *           stays pending.
   *       429:
   *         description: '`RATE_LIMITED`: more than 30 `steer` events in a minute'
   */
  const humanEventsPath = buildServerPath('/api/runs/:runId/human-events');
  app.post(humanEventsPath, authRequired, steerLimiter, async (req, res) => {
    const { runId } = req.params;
    assertValidId(runId, 'run');
    const parsed = humanEventRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw parsed.error;
    }
    const { kind, message, messageId, rating, mode } = parsed.data;
    // Each kind is its own intent, and each is the owner's alone: an admin
    // stops through the audited admin route (`routes/admin/runs.js`).
    const auth = await requireRunAccess(runId, req.user, kind);
    // A message into the running answer (`services/loop/steerMessage.js`, the
    // path a busy chat's message takes too).
    if (kind === 'steer') {
      const sent = await sendSteer(runId, { auth, user: req.user, message, messageId, mode });
      // 200, as the route always answered: the event is recorded either way.
      return res.json({
        runId,
        seq: sent.seq,
        ...(sent.id ? { id: sent.id } : {}),
        ...(sent.effect ? { effect: sent.effect } : {})
      });
    }
    const by = await resolveActorId(req.user, {
      mode: auth.meta?.identityMode || runLog.identityMode()
    });
    const at = new Date().toISOString();
    // The run may live on another worker: continue its persisted sequence.
    const event = await runLog.appendRecovered(
      runId,
      RUN_LOG_EVENTS.HUMAN_EVENT,
      {
        kind,
        ...(message !== undefined ? { message } : {}),
        ...(messageId !== undefined ? { messageId } : {}),
        ...(rating !== undefined ? { rating } : {}),
        by,
        at
      },
      { kind: auth.meta?.kind || 'chat' }
    );
    // Not written because the run finished and its journal is gone.
    if (!event && (await runLog.isJournalDeleted(runId))) throw journalNotKept();
    let effect = null;
    if (kind === 'stop') {
      const cause = await userAbortCause('run_stop', req.user, {
        mode: auth.meta?.identityMode || runLog.identityMode(),
        via: 'POST /api/runs/:runId/human-events (stop)',
        related: { runId }
      });
      effect = await stopRun(runId, auth.meta, cause);
    }
    // 200, as the route always answered: the event is recorded either way.
    res.json({ runId, seq: event?.seq ?? null, ...(effect ? { effect } : {}) });
  });

  /**
   * @swagger
   * /runs/{runId}/human-events/{id}:
   *   delete:
   *     summary: Remove a queued message before the running answer reads it
   *     description: |
   *       Removes a message sent with `POST /api/runs/{runId}/human-events`
   *       (`kind: 'steer'`, either mode) while it waits. A removed message is never
   *       read and never sent as the next turn. A message the answer already read,
   *       or sent as the next turn, cannot be removed (409 `STEER_ALREADY_APPLIED`).
   *       Only the run's owner removes a message, as only the owner sends one; for a
   *       run of an anonymous visitor the owner is the browser session that owns
   *       its chat. In a cluster the worker that runs the answer is asked. A message
   *       that waits in the next turn's run (it was queued behind the message sent as
   *       that turn) is removed under the run it was sent to, as the chat's `pending[]`
   *       names it (`runId`).
   *     tags:
   *       - Runs
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: runId
   *         required: true
   *         schema:
   *           type: string
   *       - in: path
   *         name: id
   *         required: true
   *         description: The `id` the POST answered with
   *         schema:
   *           type: string
   *     responses:
   *       204:
   *         description: Removed; it will not be read
   *       400:
   *         description: Invalid id
   *       403:
   *         description: '`RUN_STEER_FORBIDDEN`: not the run''s owner (an admin neither)'
   *       404:
   *         description: Run not found, or no such message waits (removed, dropped, or never sent)
   *       409:
   *         description: '`STEER_ALREADY_APPLIED`: the answer already read it or sent it as the next turn'
   *       503:
   *         description: >-
   *           The server process that runs the answer did not answer, or the answer is
   *           ending and what becomes of the message is being decided; try again
   */
  app.delete(
    buildServerPath('/api/runs/:runId/human-events/:id'),
    authRequired,
    async (req, res) => {
      const { runId, id } = req.params;
      assertValidId(runId, 'run');
      assertValidId(id, 'message');
      // The owner's own message: the same right as sending it.
      const auth = await requireRunAccess(runId, req.user, 'steer');
      const by = await resolveActorId(req.user, {
        mode: auth.meta?.identityMode || runLog.identityMode()
      });
      const result = await cancelSteer(runId, id, { by, chatId: auth.meta?.refs?.chatId || null });
      if (result === 'applied') {
        throw new ServiceError(
          'STEER_ALREADY_APPLIED',
          'iHub has already read or sent this message, so it can no longer be removed'
        );
      }
      if (result === 'unavailable') {
        throw new ServiceError(
          'SERVICE_UNAVAILABLE',
          'The message could not be removed right now; try again'
        );
      }
      if (result !== 'removed') throw new ServiceError('NOT_FOUND', 'Message not found');
      // On the ledger beside the event that sent it, so the record says why it was never read.
      await runLog
        .appendRecovered(
          runId,
          RUN_LOG_EVENTS.HUMAN_EVENT,
          { kind: 'steer', steerId: id, removed: true, by, at: new Date().toISOString() },
          { kind: auth.meta?.kind || 'chat' }
        )
        .catch(error =>
          logger.warn('Removal of a queued message not recorded', {
            component: 'RunRoutes',
            runId,
            error: error.message
          })
        );
      res.status(204).end();
    }
  );

  /**
   * @swagger
   * /interactions/pending:
   *   get:
   *     summary: The interactions queue
   *     description: |
   *       The pending interactions the caller may see: users those of their own
   *       runs, approvers those of their groups, admins every request to an approver group
   *       and those of a run that belongs to no person, members of the governance group those
   *       of the people they have an open access to. Governance sees more than it may answer: an interaction of another user's
   *       run that names no approver group is answered by that user only.
   *       Filter with `kind` (question | approval | review | notify).
   *       With `role=approver`, only the interactions that name an approver
   *       group the caller is in: the caller's approvals queue. An admin gets
   *       the same list as anyone else then, not every interaction.
   *     tags:
   *       - Runs
   *       - Human Checkpoint
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: query
   *         name: kind
   *         schema:
   *           type: string
   *           enum: [question, approval, review, notify]
   *       - in: query
   *         name: role
   *         schema:
   *           type: string
   *           enum: [approver]
   *     responses:
   *       200:
   *         description: Pending interactions
   *       403:
   *         description: Anonymous users have no queue
   */
  app.get(buildServerPath('/api/interactions/pending'), authRequired, async (req, res) => {
    if (isAnonymousUser(req.user)) {
      throw new ServiceError('FORBIDDEN', 'Insufficient permissions: list interactions required');
    }
    // A member of Governance sees, next to their own, the queue of the people they have an
    // open access to. An admin sees what an admin may answer: requests to an approver group,
    // and what belongs to a run of no person.
    const admin = isAdmin(req.user);
    const all = await interactionService.listPending({
      kind: typeof req.query.kind === 'string' ? req.query.kind : undefined,
      // The bell of every signed-in person asks for this queue.
      ...(req.query.role === 'approver' && { maxAgeMs: APPROVER_QUEUE_MAX_AGE_MS })
    });
    const groups = Array.isArray(req.user.groups) ? req.user.groups : [];
    if (req.query.role !== undefined && req.query.role !== 'approver') {
      throw new ServiceError('BAD_REQUEST', 'role must be approver');
    }
    const namesMyGroup = i => {
      const approvers = i.policy?.approverGroups;
      return Array.isArray(approvers) && approvers.some(g => groups.includes(g));
    };
    // Owner ids were recorded in the identity mode of their run; resolve the
    // caller in each mode that occurs so runs written before an identityMode
    // change still match.
    const modeOf = i =>
      i.source?.identityMode || runLog.getRunMeta(i.runId)?.identityMode || runLog.identityMode();
    const myIdByMode = new Map();
    for (const mode of new Set(all.map(modeOf))) {
      myIdByMode.set(mode, (await resolvePrincipal(req.user, { mode })).id);
    }
    const ownedByCaller = i =>
      !!i.source?.principalId && i.source.principalId === myIdByMode.get(modeOf(i));
    /** The access an interaction is shown through, for those shown through one. */
    const accesses = new Map();
    const isVisible = async i => {
      if (req.query.role === 'approver') return namesMyGroup(i);
      const approvers = i.policy?.approverGroups;
      const isShown =
        Array.isArray(approvers) && approvers.length > 0
          ? admin || namesMyGroup(i)
          : ownedByCaller(i) || (admin && (await isInteractionOfNoPerson(i)));
      if (isShown) return true;
      const access = await governanceAccessToInteraction(i, req.user);
      if (access) accesses.set(i, access.id);
      return Boolean(access);
    };
    const shown = await Promise.all(all.map(isVisible));
    const visible = all.filter((_, index) => shown[index]);
    // A tool approval's arguments are the requester's: anyone else (an
    // admin, an approver group) sees secret-looking values redacted (#2945).
    const items = visible.map(i => (ownedByCaller(i) ? i : redactInteractionForViewer(i)));
    const read = { user: req.user, resource: 'interaction', resourceId: 'pending' };
    if (admin && visible.some(i => !accesses.has(i) && !ownedByCaller(i) && !namesMyGroup(i))) {
      await auditAdminRead(read);
    }
    for (const accessId of new Set(accesses.values())) {
      await auditAdminRead({ ...read, accessId });
    }
    if (req.query.role !== 'approver') {
      res.json({ items });
      return;
    }
    // An approver may not open the run: the queue names the workflow it asks for.
    const registry = getExecutionRegistry();
    const withWorkflow = await Promise.all(
      items.map(async i => {
        const executionId = i.source?.executionId;
        if (!executionId) return i;
        const execution = await registry.get(executionId).catch(() => null);
        const workflowId = execution?.workflowId;
        if (!workflowId) return i;
        const name = configCache.getWorkflowById(workflowId)?.name ?? execution.workflowName;
        return { ...i, workflow: { id: workflowId, ...(name ? { name } : {}) } };
      })
    );
    res.json({ items: withWorkflow });
  });
}
