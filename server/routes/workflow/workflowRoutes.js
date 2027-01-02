// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Workflow API Routes
 *
 * Provides RESTful endpoints for managing and executing agentic workflows.
 * Includes support for workflow CRUD operations, execution control, and
 * real-time progress streaming via Server-Sent Events (SSE).
 *
 * @module routes/workflow/workflowRoutes
 */

import { WORKFLOW_FORMAT_REMOVED } from '../../services/workflow/legacyRuns.js';
import {
  translateInternalEvent,
  buildEnvelope,
  currentSeq,
  stampSeq
} from '../../services/loop/RunStream.js';
import { SSE_V2_EVENTS } from '../../../shared/runEvents.js';
import {
  appAccessRequired,
  authenticatedOnly,
  authRequired
} from '../../middleware/authRequired.js';
import { aiAcknowledgementRequired } from '../../middleware/aiAcknowledgementRequired.js';
import { adminAuth } from '../../middleware/adminAuth.js';
import { contentAdminAuth } from '../../middleware/contentAdminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { assertRunnableFormat, startWorkflow } from '../../services/workflow/startWorkflow.js';
import { getWorkflowEngineV2, isV2State } from '../../services/workflow/v2/engine.js';
import { failureOf } from '../../services/workflow/v2/failure.js';
import { leftOutOf } from '../../services/workflow/v2/plan.js';
import { isRepeatableRun, startInputsOf } from '../../services/workflow/v2/runInputs.js';
import { getDefinitionStore } from '../../services/workflow/v2/DefinitionStore.js';
import { pendingQuestionOf } from '../../services/workflow/v2/questions.js';
import { convertLegacyWorkflow } from '../../services/workflow/v2/convertLegacy.js';
import interactionService from '../../services/loop/InteractionService.js';
import { getExecutionRegistry } from '../../services/workflow/ExecutionRegistry.js';
import { isSchedulerOwner } from '../../services/workflow/triggers/schedulerLock.js';
import {
  AGENT_FACTORY_REMOVED,
  isAgentFactoryExecution
} from '../../services/workflow/agentFactoryRuns.js';
import { hasRemote } from '../../clusterBus.js';
import { RUN_PRESENCE_KIND } from '../../services/loop/RunLog.js';
import { actionTracker } from '../../actionTracker.js';
import { createSseChannel, startInactiveClientSweep } from '../../utils/sseChannel.js';
import {
  workflowConfigSchema,
  workflowFormatProblem
} from '../../validators/workflowConfigSchema.js';
import {
  findUnanswerableHumanSteps,
  legacyNodeTypesAdded
} from '../../services/workflow/workflowSaveChecks.js';
import configStore from '../../services/config/ConfigStore.js';
import { assertValidId, isValidId } from '../../utils/pathSecurity.js';
import { buildContentDisposition } from '../../utils/safeContentDisposition.js';
import { getArtifactRepository } from '../../services/artifacts/ArtifactRepository.js';
import { servedMediaType } from '../../services/artifacts/artifactPolicy.js';
import { runArtifactScope } from '../../services/workflow/v2/resultArtifacts.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { filterByPermissions } from '../../services/workflow/workflowAccess.js';
import { workflowRequirements } from '../../services/workflow/workflowRequirements.js';
import { isAdmin } from '../../utils/authorization.js';
import { auditAdminRead } from '../../services/run/adminReadAudit.js';
import { governanceAccessFor } from '../../services/governance/governanceAccess.js';
import { logAudit } from '../../services/AuditLogService.js';
import {
  assertMayManageContent,
  manageableContent,
  mayManageContent
} from '../../utils/contentAdminScope.js';
import { grantNewContentToCreator } from '../../services/contentAdminGrant.js';
import { createExecutionChat } from '../../services/workflow/executionChat.js';
import {
  UNSAVED_WORKFLOW_ID,
  stepModelsOf,
  startTestRun,
  workflowTestSchema
} from '../../services/workflow/workflowTestRun.js';
import { getChatRepository } from '../../services/chat/ChatRepository.js';
import { resolveChatStorage } from '../../services/chat/chatPersistence.js';
import runLog from '../../services/loop/RunLog.js';
import {
  isAnonymousUser,
  resolveActorId,
  resolvePrincipal
} from '../../services/loop/runIdentity.js';
import logger from '../../utils/logger.js';
import { userLogFields } from '../../telemetry/identity.js';
import { recordWorkflowSave } from '../../telemetry/metrics.js';
import configCache from '../../configCache.js';
import { findByIdCaseInsensitive } from '../../utils/resourceLookup.js';
import { requireFeature } from '../../featureRegistry.js';
import { isUserWorkflowId } from '../../services/userWorkflows/UserWorkflowRepository.js';
import {
  assertPersonalRestartAllowed,
  parseWorkflowDraftRequest,
  startPersonalRun
} from '../userWorkflowRoutes.js';
import { draftCapabilitiesFor } from '../../services/userWorkflows/draftCapabilities.js';
import { draftWorkflow } from '../../services/userWorkflows/workflowDrafter.js';
import { appReviseLimiter } from '../../middleware/rateLimiting.js';
import { removeMarketplaceInstallation } from '../../utils/installationCleanup.js';
import {
  forgetWorkflowTriggers,
  prepareAdminTriggers,
  recordSavedTriggers
} from '../../services/workflow/triggers/adminTriggers.js';
import { withTriggerViews } from '../../services/workflow/triggers/workflowTriggers.js';
import {
  limitFrom,
  nextOffsetCursor,
  offsetFromCursor,
  pageOfList
} from '../../utils/pagination.js';
import { isPlanWorkflowId } from '../../services/agents/planMode.js';
import { sendCreated, segment } from '../../utils/created.js';
import {
  buildLegacyInventory,
  isLegacyWorkflow,
  isRunnableWorkflow,
  withLegacyLabel,
  withLegacyRunLabel
} from '../../services/workflow/legacyInventory.js';
import { readShippedWorkflowIds } from '../../services/workflow/shippedWorkflows.js';
import {
  declaresLanguageInput,
  runLanguageOf,
  withRunLanguage
} from '../../services/workflow/v2/runLanguage.js';

const checkWorkflowsFeature = requireFeature('workflows');

/** Where workflow definitions live, relative to `contents/`. */
const WORKFLOWS_DIR = 'workflows';

/**
 * The file a workflow is created as, relative to `contents/`.
 *
 * @param {string} workflowId - Workflow id, already validated for path use
 * @returns {string} Path relative to `contents/`
 */
function workflowPathFor(workflowId) {
  return `${WORKFLOWS_DIR}/${workflowId}.json`;
}

/**
 * The directory holding a workflow's published snapshots, relative to
 * `contents/`.
 *
 * The snapshots sit inside the workflows directory but are not workflows: a
 * dotted directory holds no `*.json` file of its own, so nothing that lists
 * the directory ever loads a snapshot as a definition.
 *
 * @param {string} workflowId - Workflow id, already validated for path use
 * @returns {string} Path relative to `contents/`
 */
function historyDirFor(workflowId) {
  return `${WORKFLOWS_DIR}/.history/${workflowId}`;
}

/**
 * SSE clients map for workflow execution streaming
 * Maps executionId -> { response, lastActivity }
 * @type {Map<string, {response: object, lastActivity: Date}>}
 */
const workflowClients = new Map();
startInactiveClientSweep(workflowClients, { component: 'WorkflowRoutes' });

/** The internal end event of each final run status, for a stream that subscribed late. */
const STREAM_END_EVENTS = Object.freeze({
  completed: 'workflow.complete',
  failed: 'workflow.failed',
  cancelled: 'workflow.cancelled'
});

/** Whether a run belongs to no person: a triggered workflow, or an agent's own identity. */
function isOfNoPerson(execution) {
  return execution.userId === 'system' || String(execution.userId ?? '').startsWith('agent:');
}

/**
 * An execution as the admin list shows it: the run of a person without what they entered and
 * without the question it waits with. Governance members read those with the run itself,
 * which is audited.
 */
function withoutContent(execution) {
  if (isOfNoPerson(execution)) return execution;
  const { inputPreview: _input, pendingCheckpoint: _question, ...summary } = execution;
  return summary;
}

/**
 * Authorizes the requesting user against a specific execution instance.
 * `filterByPermissions` only checks whether the caller may access the
 * *workflow definition* — this additionally verifies the caller owns the
 * specific *execution* (or may do this to it as an admin, or read it as a member of the
 * governance group), so per-execution endpoints don't
 * leak or accept control input from anyone who merely learns an executionId.
 *
 * Returns the execution record when access is allowed. When denied it throws a
 * `ServiceError` (404 if the execution doesn't exist, 403 otherwise).
 * What an admin does to somebody else's run goes on through {@link recordAdminAction}.
 *
 * @param {import('express').Request} req
 * @param {string} executionId
 * @param {Object} options
 * @param {'read'|'stop'|'delete'|'archive'|'rerun'} options.intent - what the route is about
 *   to do, as `services/loop/runAccess.js` names it. `read`: the route hands out what the run
 *   holds. Reading another person's run takes an open access of a member of Governance (an
 *   admin reads only runs of no
 *   person), and leaves an audit entry. `rerun`: a run goes on with its owner's rights, so an
 *   admin starts only a run of no person again
 * @returns {Promise<object>}
 * @throws {ServiceError}
 */
async function loadOwnedExecution(req, executionId, { intent }) {
  const registry = getExecutionRegistry();
  const execution = await registry.get(executionId);

  if (!execution) {
    throw new ServiceError('NOT_FOUND', 'Execution not found');
  }

  if (isExecutionOwner(req.user, execution)) return execution;
  const mayAct = mayActOnExecution(req.user, execution, intent);
  const access =
    intent === 'read' && !mayAct
      ? await governanceAccessFor(req.user, {
          ownerId: execution.userId,
          at: execution.startedAt
        })
      : null;
  if (!mayAct && !access) {
    throw new ServiceError('FORBIDDEN', 'Insufficient permissions: access execution required');
  }
  if (intent === 'read') {
    await auditAdminRead({
      user: req.user,
      resource: 'run',
      resourceId: executionId,
      accessId: access?.id,
      alsoAllowed: async () => execution.triggeredBy?.userId === callerIdOf(req.user)
    });
  }

  return execution;
}

/** The id the caller's executions are recorded under. */
function callerIdOf(user) {
  return user?.id || user?.sub || user?.username || 'anonymous';
}

/** Whether the execution is the caller's own. */
function isExecutionOwner(user, execution) {
  return execution.userId === callerIdOf(user);
}

/** What an admin who does not own an execution may do with it: see {@link loadOwnedExecution}. */
function mayActOnExecution(user, execution, intent) {
  return isAdmin(user) && (!['read', 'rerun'].includes(intent) || isOfNoPerson(execution));
}

/** The audit entry of what an admin did to a run that is not their own, by event. */
const ADMIN_ACTIONS = Object.freeze({
  stop: { action: 'update', summary: 'Admin stopped a run that is not their own' },
  rerun: { action: 'update', summary: 'Admin started a run that is not their own again' },
  archive: { action: 'update', summary: 'Admin archived a run that is not their own' },
  unarchive: {
    action: 'update',
    summary: 'Admin took a run that is not their own out of the archive'
  },
  delete: { action: 'delete', summary: 'Admin deleted a run that is not their own' }
});

/**
 * Do something to an execution, and write it to the audit log when the caller does not own it.
 * The entry is written whatever became of it.
 *
 * @template T
 * @param {import('express').Request} req
 * @param {string} executionId
 * @param {Object} execution - its record, from {@link loadOwnedExecution}
 * @param {'stop'|'rerun'|'archive'|'unarchive'|'delete'} event
 * @param {() => Promise<T>} work
 * @param {Object} [options]
 * @param {boolean} [options.hadEnded=false] - for a stop: the run was over already
 * @returns {Promise<T>}
 */
async function recordAdminAction(
  req,
  executionId,
  execution,
  event,
  work,
  { hadEnded = false } = {}
) {
  if (isExecutionOwner(req.user, execution)) return work();
  // Read first: a delete takes the run's record with it.
  const mode = runLog.getRunMeta(executionId)?.identityMode || runLog.identityMode();
  // The run's owner as the ledger records it (a pseudonym in that mode).
  const principalId = isOfNoPerson(execution)
    ? execution.userId
    : await resolveActorId({ id: execution.userId }, { mode }).catch(() => null);
  let result = 'failure';
  try {
    const value = await work();
    result = 'success';
    return value;
  } finally {
    logAudit({
      req,
      action: ADMIN_ACTIONS[event].action,
      resource: 'run',
      resourceId: executionId,
      summary: hadEnded
        ? 'Admin sent a stop to a run; nothing was running'
        : ADMIN_ACTIONS[event].summary,
      result,
      details: {
        event,
        runKind: 'workflow',
        workflowId: execution.workflowId || null,
        principalId
      }
    });
  }
}

/**
 * Maximum entries kept in the input preview shown on the executions list.
 */
const INPUT_PREVIEW_MAX_ENTRIES = 6;
/**
 * Per-value truncation length (characters) for string fields in the input preview.
 */
const INPUT_PREVIEW_MAX_VALUE_LENGTH = 120;

/**
 * Builds a sanitized input preview from a workflow execution's initial data.
 * Strips internal underscore-prefixed keys, drops empty values, truncates long
 * strings, and caps entry count. Object/array values are summarized.
 *
 * @param {Object} initialData - Raw initialData passed to /execute
 * @returns {Object|null} Preview object (possibly with a `__more` count), or null if empty
 */
function buildInputPreview(initialData) {
  if (!initialData || typeof initialData !== 'object') return null;

  const preview = {};
  const allKeys = Object.keys(initialData).filter(k => !k.startsWith('_'));
  let kept = 0;

  for (const key of allKeys) {
    if (kept >= INPUT_PREVIEW_MAX_ENTRIES) break;
    const value = initialData[key];
    if (value === null || value === undefined || value === '') continue;

    if (typeof value === 'string') {
      preview[key] =
        value.length > INPUT_PREVIEW_MAX_VALUE_LENGTH
          ? value.slice(0, INPUT_PREVIEW_MAX_VALUE_LENGTH - 1) + '…'
          : value;
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      preview[key] = value;
    } else if (Array.isArray(value)) {
      preview[key] = `[${value.length} items]`;
    } else if (typeof value === 'object') {
      const keys = Object.keys(value);
      preview[key] =
        keys.length === 0
          ? '{}'
          : `{${keys.slice(0, 4).join(', ')}${keys.length > 4 ? ', …' : ''}}`;
    } else {
      preview[key] = String(value);
    }
    kept += 1;
  }

  if (kept === 0) return null;

  const remaining =
    allKeys.filter(
      k => initialData[k] !== null && initialData[k] !== undefined && initialData[k] !== ''
    ).length - kept;
  if (remaining > 0) preview.__more = remaining;

  return preview;
}

/**
 * Loads all workflow definitions.
 * Workflows are stored as individual JSON files in contents/workflows/
 *
 * @param {boolean} includeDisabled - Whether to include disabled workflows
 * @returns {Promise<Object[]>} Array of workflow definitions
 */
async function loadWorkflows(includeDisabled = false) {
  const documents = await configStore.listDocuments(WORKFLOWS_DIR);
  const workflows = [];

  for (const { data } of documents) {
    // A file holding something that is not an object is not a workflow; the
    // directory scan this replaced skipped those files too.
    if (!data || typeof data !== 'object') continue;
    if (!includeDisabled && data.enabled === false) continue;
    // One built for the removed engine is listed for admins only, like a
    // disabled one, and named once in the log at the start of the server.
    if (!includeDisabled && isLegacyWorkflow(data)) continue;
    // A file in a format this server cannot run (an unknown step kind, a
    // mixed file) is left out like a disabled one: it is listed for admins,
    // who can fix it, and never started.
    if (!includeDisabled && workflowFormatProblem(data)) {
      logger.warn('Workflow left out: its format is not supported', {
        component: 'WorkflowRoutes',
        workflowId: typeof data.id === 'string' ? data.id : null,
        problem: workflowFormatProblem(data)
      });
      continue;
    }
    workflows.push(data);
  }

  return workflows;
}

/**
 * Whether a start may go on to the permission check: the workflow is switched
 * on, and it is one this server runs or one the removed engine ran.
 *
 * @param {Object} workflow
 * @returns {boolean}
 */
function isEnabledForStart(workflow) {
  return isRunnableWorkflow(workflow) || (workflow.enabled !== false && isLegacyWorkflow(workflow));
}

/**
 * Finds the file a workflow ID is stored in.
 * Handles cases where the filename doesn't match the workflow ID.
 *
 * @param {string} workflowId - The workflow ID to search for
 * @returns {Promise<string|null>} Path relative to `contents/` if a file holds
 *   the workflow, null otherwise
 */
async function findWorkflowDocument(workflowId) {
  const documents = await configStore.listDocuments(WORKFLOWS_DIR);

  // The expected file name wins, then the id inside a file: a workflow may be
  // stored under any name, and writing to `<id>.json` regardless would fork
  // such a workflow into two files.
  return (
    documents.find(item => item.key === workflowId) ||
    documents.find(item => item.data?.id === workflowId) ||
    null
  );
}

/** The path of a stored workflow's file, or null. */
async function findWorkflowFile(workflowId) {
  return (await findWorkflowDocument(workflowId))?.path ?? null;
}

/**
 * Refuses a save that adds an old node type to a legacy workflow, or creates a
 * legacy workflow (#3774): new workflows are built from the new steps.
 *
 * @param {Object|null} stored - The stored workflow, null for a new one.
 * @param {Object} incoming - The workflow to save.
 * @throws {ServiceError} WORKFLOW_LEGACY_NODE_ADD
 */
function assertNoLegacyNodeAdded(stored, incoming) {
  const added = legacyNodeTypesAdded(stored, incoming);
  if (added.length === 0) return;
  throw new ServiceError(
    'WORKFLOW_LEGACY_NODE_ADD',
    stored
      ? `Old step types can no longer be added to a workflow: ${added.join(', ')}. ` +
          'Change or remove the existing steps, or build a new workflow from the new steps.'
      : 'A new workflow is built from the new steps (schemaVersion 2); old step types can no longer be added.',
    { details: { nodeTypes: added } }
  );
}

/**
 * The error a save answers with for a workflow that does not validate.
 *
 * @param {{unsupportedFormat?: boolean, errors: Object[]}} validation
 * @returns {ServiceError}
 */
function invalidWorkflowError(validation) {
  if (validation.unsupportedFormat) {
    return new ServiceError('WORKFLOW_FORMAT_UNSUPPORTED', validation.errors[0].message, {
      details: { issues: validation.errors }
    });
  }
  return new ServiceError('VALIDATION_FAILED', 'Invalid workflow definition', {
    details: { issues: validation.errors }
  });
}

/**
 * Validates a workflow definition against the schema.
 *
 * @param {Object} workflow - Workflow definition to validate
 * @returns {{success: boolean, errors?: Object[]}} Validation result
 */
function validateWorkflow(workflow) {
  // A format this server cannot run is its own error (WORKFLOW_FORMAT_UNSUPPORTED).
  const formatProblem = workflowFormatProblem(workflow);
  if (formatProblem) {
    return {
      success: false,
      unsupportedFormat: true,
      errors: [{ path: '', message: formatProblem }]
    };
  }
  try {
    const result = workflowConfigSchema.safeParse(workflow);
    if (result.success) {
      // Settings the schema accepts but no run can get past (AX-B4).
      const unworkable = findUnanswerableHumanSteps(result.data);
      if (unworkable.length > 0) {
        return { success: false, errors: unworkable };
      }
      return { success: true, data: result.data };
    }
    return {
      success: false,
      errors: result.error.issues.map(err => ({
        path: err.path.join('.'),
        message: err.message
      }))
    };
  } catch (error) {
    return {
      success: false,
      errors: [{ path: '', message: error.message }]
    };
  }
}

/**
 * Recover executions that only exist as a checkpoint directory, then mark
 * whatever is still `running` as failed — the previous process died holding
 * it.
 *
 * Guarded by the scheduler lock, exactly like `resumeInterruptedRuns` and
 * `sweepOrphanedExecutions`. Execution records are shared across workers now,
 * so an ungated rescan is no longer merely wasteful: every worker would mark
 * as failed the very runs the lock owner is resuming from checkpoint, and the
 * result would be written to the record they all read.
 *
 * Called from `server.js`, not from route registration: the scheduler-lock
 * heartbeat is only started by `triggerManager.setEngine`, so at registration
 * time no process owns the lock and this would always skip. It runs in the
 * same owner-gated boot phase as the resume manager and the orphan sweeper,
 * and before both — a run that is resumable is set back to `running` by the
 * engine moments later, which is the ordering this rescan has always had.
 *
 * @param {Object} [opts]
 * @param {boolean} [opts.requireSchedulerOwner=true] - Only run if this
 *   instance owns the scheduler lock.
 * @param {(executionId: string) => boolean} [opts.heldByAnotherWorker] - Whether a
 *   sibling worker still runs the execution; those are left alone.
 * @returns {Promise<{recovered: boolean, marked: number}>}
 */
export async function markInterruptedExecutionsFailed({
  requireSchedulerOwner = true,
  heldByAnotherWorker = executionId => hasRemote(RUN_PRESENCE_KIND, executionId)
} = {}) {
  const registry = getExecutionRegistry();
  // The registry is shared state, and exactly one process should write it.
  const owned = !requireSchedulerOwner || isSchedulerOwner();
  if (!owned) {
    // Info, not debug: in a cluster this is the ordinary state of every worker
    // but one, so it is not a warning — but it is the one line that says why a
    // restart left executions marked `running`, and at debug it was invisible
    // under the default level.
    logger.info('Not the scheduler-lock owner — skipping the execution rescan', {
      component: 'WorkflowRoutes'
    });
    return { recovered: false, marked: 0 };
  }

  let marked = 0;
  try {
    await registry.loadFromDisk();
    // Marking a run failed is a claim about the whole installation, not about
    // this worker, so it stays owner-gated even when the rescan above did not.
    if (owned) {
      // Mark previously-running executions as failed (server process died)
      for (const exec of await registry.getActive()) {
        // A run a sibling worker still executes is not interrupted.
        if (exec.status === 'running' && !heldByAnotherWorker(exec.executionId)) {
          registry.updateStatus(exec.executionId, 'failed', { currentNode: null });
          marked += 1;
        }
      }
      await registry.flushWrites();
    }
  } catch (error) {
    logger.error('Failed to recover the execution registry on startup', {
      component: 'WorkflowRoutes',
      error: error.message
    });
  }
  return { recovered: true, marked };
}

/**
 * Registers all workflow-related API routes.
 *
 * @param {Express} app - Express application instance
 * @param {Object} deps - Dependencies and configuration
 * @param {string} deps.basePath - Base path for API routes
 * @param {Object} deps.workflowEngine - Optional custom workflow engine instance
 */
export { runLanguageOf, declaresLanguageInput };

export default function registerWorkflowRoutes(app, deps = {}) {
  const workflowEngine = deps.workflowEngine || getWorkflowEngineV2();
  const engines = { v2: workflowEngine };

  // ============================================================================
  // Workflow Definition Endpoints
  // ============================================================================

  /**
   * @swagger
   * /api/workflows:
   *   get:
   *     summary: List available workflows
   *     description: |
   *       Retrieves all workflow definitions that the authenticated user has permission to access.
   *       Workflows are filtered based on the user's group memberships and the workflow's allowedGroups.
   *
   *       **Permission Filtering:**
   *       - Workflows without allowedGroups are accessible to all authenticated users
   *       - Workflows with allowedGroups are only shown to users in those groups
   *       - Admin users can see all workflows
   *     tags:
   *       - Workflows
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     responses:
   *       200:
   *         description: >-
   *           List of accessible workflows. `requirements` lists what each needs from the
   *           installation: `kind` (`webSearch`, `ifinder`) and `available`, whether the
   *           caller has it.
   *         content:
   *           application/json:
   *             schema:
   *               type: array
   *               items:
   *                 type: object
   *       401:
   *         description: Authentication required
   *       500:
   *         description: Internal server error
   */
  app.get(
    buildServerPath('/api/workflows'),
    checkWorkflowsFeature,
    authRequired,
    async (req, res) => {
      const workflows = await loadWorkflows();
      const filtered = filterByPermissions(workflows, req.user);

      // Never a webhook's secret: a trigger says `hasSecret` instead.
      res.json({
        items: filtered.map(workflow => ({
          ...withTriggerViews(workflow),
          requirements: workflowRequirements(workflow, req.user)
        }))
      });
    }
  );

  /**
   * @swagger
   * /api/workflows/my-executions:
   *   get:
   *     summary: List user's workflow executions
   *     description: |
   *       Retrieves all workflow executions started by the current user.
   *       Supports filtering by status and pagination.
   *     tags:
   *       - Workflows
   *       - Execution
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: query
   *         name: status
   *         schema:
   *           type: string
   *           enum: [pending, running, paused, completed, failed, cancelled]
   *         description: Filter by execution status
   *       - in: query
   *         name: limit
   *         schema:
   *           type: integer
   *           default: 20
   *         description: Maximum number of results (at most 200)
   *       - in: query
   *         name: cursor
   *         schema:
   *           type: string
   *         description: The `nextCursor` of the previous page
   *     responses:
   *       200:
   *         description: "`{ items, nextCursor }`: the user's executions, newest first"
   *       401:
   *         description: Authentication required
   *       500:
   *         description: Internal server error
   */
  app.get(
    buildServerPath('/api/workflows/my-executions'),
    checkWorkflowsFeature,
    authRequired,
    async (req, res) => {
      const userId = req.user?.id || req.user?.sub || req.user?.username || 'anonymous';
      const { status, limit, cursor, includeArchived } = req.query;

      const registry = getExecutionRegistry();
      const executions = await registry.getByUser(userId, {
        status,
        includeArchived: includeArchived === 'true' || includeArchived === '1'
      });

      res.json(
        pageOfList(executions, { limit: limitFrom(limit, { fallback: 20, max: 200 }), cursor })
      );
    }
  );

  /**
   * @swagger
   * /api/workflows/{id}:
   *   get:
   *     summary: Get workflow definition
   *     description: |
   *       Retrieves a single workflow definition by ID.
   *       User must have permission to access the workflow.
   *     tags:
   *       - Workflows
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         description: Unique identifier of the workflow
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: Workflow definition
   *       401:
   *         description: Authentication required
   *       403:
   *         description: Access denied
   *       404:
   *         description: Workflow not found
   *       500:
   *         description: Internal server error
   */
  app.get(
    buildServerPath('/api/workflows/:id'),
    checkWorkflowsFeature,
    authRequired,
    async (req, res) => {
      const { id } = req.params;

      // Validate ID for security
      assertValidId(id, 'workflow');

      // Whoever may manage the workflow reads it, disabled or not (as
      // GET /api/admin/apps/:id); everyone else needs it granted and enabled.
      const editor = mayManageContent(req.user, 'workflows', id);
      const workflows = await loadWorkflows(editor);
      const workflow = findByIdCaseInsensitive(workflows, id);

      if (!workflow) {
        throw new ServiceError('NOT_FOUND', 'Workflow not found');
      }

      // Check if user has permission to access this workflow
      const accessible = editor ? [workflow] : filterByPermissions([workflow], req.user);
      if (accessible.length === 0) {
        throw new ServiceError('FORBIDDEN', 'Insufficient permissions: workflow access required');
      }

      // Never a webhook's secret: a trigger says `hasSecret` instead.
      res.json(withTriggerViews(workflow));
    }
  );

  /**
   * @swagger
   * /api/workflows:
   *   post:
   *     summary: Create workflow (admin only)
   *     description: |
   *       Creates a new workflow definition.
   *       Requires admin privileges.
   *
   *       **Validation:**
   *       - Workflow must pass schema validation
   *       - Workflow ID must be unique
   *       - A new workflow uses the new steps (`schemaVersion: 2`); a legacy
   *         workflow is refused with `WORKFLOW_LEGACY_NODE_ADD`
   *     tags:
   *       - Workflows
   *       - Admin
   *     security:
   *       - contentAdminAuth: []
   *     parameters:
   *       - in: query
   *         name: builtBy
   *         description: |
   *           How the workflow was built, for the usage numbers only: `chat`, `list` or
   *           `converted`. Anything else counts as `other`.
   *         schema:
   *           type: string
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *     responses:
   *       201:
   *         description: Workflow created successfully
   *       400:
   *         description: Validation error
   *       401:
   *         description: Authentication required
   *       403:
   *         description: Admin or content admin access required
   *       409:
   *         description: Workflow with this ID already exists
   *       500:
   *         description: Internal server error
   */
  app.post(
    buildServerPath('/api/workflows'),
    checkWorkflowsFeature,
    contentAdminAuth,
    async (req, res) => {
      const workflowData = req.body;

      // Validate workflow schema
      const validation = validateWorkflow(workflowData);
      if (!validation.success) {
        throw invalidWorkflowError(validation);
      }

      // Validate ID for security
      assertValidId(workflowData.id, 'workflow');

      // Check if workflow already exists
      const existingFile = await findWorkflowFile(workflowData.id);
      if (existingFile) {
        throw new ServiceError('CONFLICT', 'Workflow with this ID already exists');
      }
      assertNoLegacyNodeAdded(null, validation.data);
      // Its triggers run as the admin who sets them.
      const created = prepareAdminTriggers(req, validation.data, undefined);

      // Write workflow file
      await configStore.writeJson(workflowPathFor(workflowData.id), created);
      await recordSavedTriggers(req, created, undefined, { personal: false });
      recordWorkflowSave({ scope: 'admin', save: 'created', builtBy: req.query.builtBy });

      logger.info('Workflow created', {
        component: 'WorkflowRoutes',
        workflowId: workflowData.id
      });

      // A content admin keeps the workflow they created within reach (#4339).
      await grantNewContentToCreator(req, 'workflows', workflowData.id);
      sendCreated(res, `/api/workflows/${segment(workflowData.id)}`, withTriggerViews(created));

      // Refresh workflow cache after successful creation
      configCache.refreshWorkflowsCache?.();
    }
  );

  /**
   * @swagger
   * /api/workflows/{id}:
   *   put:
   *     summary: Update workflow (admin only)
   *     description: |
   *       Updates an existing workflow definition.
   *       Requires admin privileges.
   *
   *       **Validation:**
   *       - Workflow must pass schema validation
   *       - Workflow ID cannot be changed
   *       - A legacy workflow may change and remove its nodes, but no node
   *         type may grow (`WORKFLOW_LEGACY_NODE_ADD`)
   *     tags:
   *       - Workflows
   *       - Admin
   *     security:
   *       - contentAdminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *       - in: query
   *         name: builtBy
   *         description: |
   *           How the workflow was built, for the usage numbers only: `chat`, `list` or
   *           `converted`. Anything else counts as `other`.
   *         schema:
   *           type: string
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *     responses:
   *       200:
   *         description: Workflow updated successfully
   *       400:
   *         description: Validation error
   *       401:
   *         description: Authentication required
   *       403:
   *         description: Admin or content admin access required
   *       404:
   *         description: Workflow not found
   *       500:
   *         description: Internal server error
   */
  app.put(
    buildServerPath('/api/workflows/:id'),
    checkWorkflowsFeature,
    contentAdminAuth,
    async (req, res) => {
      const { id } = req.params;
      const workflowData = req.body;

      // Validate ID for security
      assertValidId(id, 'workflow');
      assertMayManageContent(req.user, 'workflows', id);

      // Validate workflow schema
      const validation = validateWorkflow(workflowData);
      if (!validation.success) {
        throw invalidWorkflowError(validation);
      }

      // Ensure ID cannot be changed
      if (workflowData.id !== id) {
        throw new ServiceError('BAD_REQUEST', 'Workflow ID cannot be changed');
      }

      // Find existing workflow file
      const stored = await findWorkflowDocument(id);
      const workflowPath = stored?.path ?? null;

      if (!workflowPath) {
        throw new ServiceError('NOT_FOUND', 'Workflow not found');
      }
      assertNoLegacyNodeAdded(stored.data ?? null, validation.data);
      // A changed or new trigger runs as the admin who saves it; the stored
      // secret of a webhook stays.
      const updated = prepareAdminTriggers(req, validation.data, stored.data?.triggers);

      // Update workflow file
      await configStore.writeJson(workflowPath, updated);
      await recordSavedTriggers(req, updated, stored.data?.triggers, { personal: false });
      recordWorkflowSave({ scope: 'admin', save: 'changed', builtBy: req.query.builtBy });

      logger.info('Workflow updated', {
        component: 'WorkflowRoutes',
        workflowId: id
      });

      res.json(withTriggerViews(updated));

      // Refresh workflow cache after successful update
      configCache.refreshWorkflowsCache?.();
    }
  );

  /**
   * @swagger
   * /api/workflows/{id}:
   *   delete:
   *     summary: Delete workflow (admin only)
   *     description: |
   *       Permanently deletes a workflow definition.
   *       Requires admin privileges.
   *
   *       **Warning:** This operation cannot be undone.
   *     tags:
   *       - Workflows
   *       - Admin
   *     security:
   *       - contentAdminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: Workflow deleted successfully
   *       401:
   *         description: Authentication required
   *       403:
   *         description: Admin or content admin access required
   *       404:
   *         description: Workflow not found
   *       500:
   *         description: Internal server error
   */
  app.delete(
    buildServerPath('/api/workflows/:id'),
    checkWorkflowsFeature,
    contentAdminAuth,
    async (req, res) => {
      const { id } = req.params;

      // Validate ID for security
      assertValidId(id, 'workflow');
      assertMayManageContent(req.user, 'workflows', id);

      // Find workflow file
      const workflowPath = await findWorkflowFile(id);

      if (!workflowPath) {
        throw new ServiceError('NOT_FOUND', 'Workflow not found');
      }

      // Delete workflow file
      await configStore.remove(workflowPath);
      await forgetWorkflowTriggers(id);

      logger.info('Workflow deleted', {
        component: 'WorkflowRoutes',
        workflowId: id
      });

      res.status(204).end();

      // Refresh workflow cache after successful deletion
      configCache.refreshWorkflowsCache?.();
      await removeMarketplaceInstallation('workflow', id);
    }
  );

  // ============================================================================
  // Workflow Execution Endpoints
  // ============================================================================

  /**
   * @swagger
   * /api/workflows/_draft:
   *   post:
   *     summary: Revise a workflow of steps from a conversation with the caller
   *     description: |
   *       For content admins, from the admin workflow editor. Takes and returns what
   *       `POST /api/user-workflows/_draft` does: `{ messages, workflow, language? }` in,
   *       `{ name, description, inputs, steps, reply, leftOut }` out.
   *       `steps` is the whole list in order, or null when the answer keeps the steps. Nothing is stored. Counts against the
   *       caller's budget of drafting turns.
   *     tags: [Workflows]
   *     responses:
   *       200:
   *         description: The draft (`name`, `description`, `inputs`, `steps`, `reply`, `leftOut`)
   *       400:
   *         description: The conversation or the workflow is not valid
   *       403:
   *         description: Content admin access required
   *       502:
   *         description: The model's answer held neither steps nor a reply
   */
  app.post(
    buildServerPath('/api/workflows/_draft'),
    checkWorkflowsFeature,
    contentAdminAuth,
    aiAcknowledgementRequired,
    // Checked before the limiter, so an invalid request uses up no turn.
    (req, _res, next) => {
      req.workflowDraft = parseWorkflowDraftRequest(req.body);
      next();
    },
    appReviseLimiter(configCache.getPlatform() || {}),
    async (req, res) => {
      const { workflowId: _workflowId, ...request } = req.workflowDraft;
      // A closed request stops the paid model call with it.
      const controller = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      const draft = await draftWorkflow({
        ...request,
        user: req.user,
        capabilities: await draftCapabilitiesFor({ user: req.user, language: request.language }),
        signal: controller.signal,
        ...(deps.llmClient ? { llmClient: deps.llmClient } : {})
      });
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(draft);
    }
  );

  /**
   * @swagger
   * /api/workflows/_test:
   *   post:
   *     summary: Start a test run of a workflow as it stands in the editor
   *     description: |
   *       For content admins, from the admin workflow editor. Body
   *       `{ workflow, initialData?, language? }`: a version 2 workflow, saved or not, and
   *       the values of its Start step. Nothing is saved as a workflow and its triggers are
   *       ignored. The run is real and acts for the caller; before an Action step calls
   *       anything that is not a trusted read, the run asks the caller. A `workflow.id` of a
   *       stored workflow needs the right to change that workflow. A test run is not started
   *       again after its end (`_restart` answers 400).
   *     tags: [Workflows]
   *     responses:
   *       201:
   *         description: >-
   *           The run (`executionId`, `status`, `workflowId`, `startedAt`), with the `Location`
   *           of the execution. `workflowId` is `unsaved-draft` for a workflow that was never saved.
   *       400:
   *         description: The workflow or its input is not valid (VALIDATION_FAILED, WORKFLOW_FORMAT_UNSUPPORTED)
   *       403:
   *         description: Content admin access required, or not allowed to change this workflow
   */
  app.post(
    buildServerPath('/api/workflows/_test'),
    checkWorkflowsFeature,
    contentAdminAuth,
    aiAcknowledgementRequired,
    async (req, res) => {
      const body = workflowTestSchema.parse(req.body || {});
      const { triggers: _triggers, ...draft } = body.workflow;
      const id = typeof draft.id === 'string' && isValidId(draft.id) ? draft.id : null;
      const stored = id ? await findWorkflowDocument(id) : null;
      if (stored) assertMayManageContent(req.user, 'workflows', id);
      const validation = validateWorkflow({ ...draft, id: stored ? id : UNSAVED_WORKFLOW_ID });
      if (!validation.success) throw invalidWorkflowError(validation);
      const run = await startTestRun({
        workflow: validation.data,
        initialData: body.initialData,
        language: body.language,
        user: req.user,
        engines
      });
      logger.info('Workflow test run started', {
        component: 'WorkflowRoutes',
        executionId: run.executionId
      });
      sendCreated(res, `/api/workflows/executions/${segment(run.executionId)}`, run);
    }
  );

  /**
   * @swagger
   * /api/workflows/{id}/_convert:
   *   post:
   *     summary: Convert a legacy workflow into a draft of steps
   *     description: |
   *       Returns a draft version 2 workflow made from a legacy workflow
   *       (`nodes`, `edges`) and a report that says for each node what it
   *       became and what is left to do. Nothing is saved: an admin reviews
   *       the draft in the step editor and saves it as a new workflow.
   *     tags: [Workflows]
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The draft and the report (`workflow`, `report`)
   *       400:
   *         description: The workflow is not a legacy workflow
   *       403:
   *         description: Content admin access required
   *       404:
   *         description: Workflow not found
   */
  app.post(
    buildServerPath('/api/workflows/:id/_convert'),
    checkWorkflowsFeature,
    contentAdminAuth,
    async (req, res) => {
      const { id } = req.params;
      assertValidId(id, 'workflow');
      if (!mayManageContent(req.user, 'workflows', id)) {
        throw new ServiceError('FORBIDDEN', 'Insufficient permissions to manage this workflow');
      }
      const workflow = findByIdCaseInsensitive(await loadWorkflows(true), id);
      if (!workflow) throw new ServiceError('NOT_FOUND', 'Workflow not found');
      if (!Array.isArray(workflow.nodes)) {
        throw new ServiceError(
          'WORKFLOW_FORMAT_UNSUPPORTED',
          'Only a legacy workflow (nodes and edges) converts'
        );
      }
      const language = runLanguageOf(req.body?.language) || 'en';
      // A legacy tool id that an installed integration offers is named as its action.
      const { discoverIntegrationTools } =
        await import('../../services/integrations/integrationTools.js');
      const actions = new Map();
      for (const tool of await discoverIntegrationTools(language)) {
        if (tool?._integration?.instanceId && tool._integration.action) {
          actions.set(tool.id, `${tool._integration.instanceId}:${tool._integration.action}`);
        }
      }
      const { workflow: draft, report } = convertLegacyWorkflow(workflow, {
        language,
        actionOfTool: toolId => actions.get(toolId) ?? null
      });
      res.json({ workflow: draft, report });
    }
  );

  /**
   * Start a workflow of the catalogue for the caller, after the checks every
   * start makes: it exists, is on, may be used by them and can run.
   *
   * @param {import('express').Request} req
   * @param {string} id - The workflow id.
   * @param {Object} initialData
   * @param {Object} options - As the caller sent them; what only the server may say is dropped.
   * @returns {Promise<{state: Object, workflow: Object}>}
   */
  async function startCatalogueRun(req, id, initialData, options) {
    // Validate ID for security
    assertValidId(id, 'workflow');

    // Load and validate workflow access
    const workflow = findByIdCaseInsensitive(await loadWorkflows(true), id);

    // One built for the removed engine is let through to the permission
    // check, so a caller who used to run it learns why it no longer starts.
    if (!workflow || !isEnabledForStart(workflow)) {
      throw new ServiceError('NOT_FOUND', 'Workflow not found');
    }

    // Check if user has permission to execute this workflow. Executions
    // are keyed by the caller's id, which every anonymous visitor shares,
    // so the anonymous principal cannot start one here.
    const accessible = isAnonymousUser(req.user) ? [] : filterByPermissions([workflow], req.user);
    if (accessible.length === 0) {
      throw new ServiceError('FORBIDDEN', 'Insufficient permissions: workflow execution required');
    }

    assertRunnableFormat(workflow);

    // The engine speaks in the run's language (its questions, an
    // approval): the language the person started it in, unless the
    // workflow takes a `language` input of its own.
    const enrichedInitialData = withRunLanguage(workflow, initialData, options?.language);

    // Start workflow execution. `chat` is the server's option for the
    // chat's workflow bridge (`WorkflowEngineV2.start`): an API caller does
    // not get to say which chat its execution belongs to. Nor its id: the
    // server mints it, so a caller cannot take over the id of another run.
    // Nor whether the run writes its own plan (`planned`, `plan`): only a
    // planned agent's run does, and the server starts those. Nor whether it
    // is a test (`test`): only the editor's own route starts one. Nor what
    // started it (`triggeredBy`): only a trigger says that. Nor what the
    // run reads of a chat (`chatContext`): only the chat's own start does.
    const {
      triggeredBy: _triggeredBy,
      chatContext: _chatContext,
      chat: _chat,
      executionId: _executionId,
      language: _language,
      planned: _planned,
      plan: _plan,
      test: _test,
      ...requestOptions
    } = options && typeof options === 'object' ? options : {};
    const state = await startWorkflow(
      workflow,
      enrichedInitialData,
      { ...requestOptions, user: req.user },
      engines
    );

    // Register with ExecutionRegistry for tracking
    const userId = req.user?.id || req.user?.username || 'anonymous';
    const registry = getExecutionRegistry();
    registry.register(state.executionId, {
      userId,
      workflowId: workflow.id,
      workflowName: workflow.name,
      status: state.status,
      engine: state.engine,
      startedAt: state.createdAt,
      inputPreview: buildInputPreview(initialData),
      models: stepModelsOf(workflow)
    });

    logger.info('Workflow execution started', {
      component: 'WorkflowRoutes',
      workflowId: id,
      executionId: state.executionId
    });
    return { state, workflow };
  }

  /**
   * @swagger
   * /api/workflows/{id}/execute:
   *   post:
   *     summary: Start workflow execution
   *     description: |
   *       Starts a new execution of the specified workflow.
   *       Returns an execution ID that can be used to monitor progress.
   *
   *       **Initial Data:**
   *       The initialData object is passed to the workflow as starting context.
   *       It can contain any data needed by the workflow's nodes.
   *
   *       **Options:**
   *       - checkpointOnNode: Create checkpoint after each node execution
   *       - timeout: Override default node execution timeout
   *     tags:
   *       - Workflows
   *       - Execution
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       required: false
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               initialData:
   *                 type: object
   *                 description: Initial data/context for the workflow
   *               options:
   *                 type: object
   *                 properties:
   *                   checkpointOnNode:
   *                     type: boolean
   *                   timeout:
   *                     type: number
   *     responses:
   *       200:
   *         description: Execution started
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 executionId:
   *                   type: string
   *                 status:
   *                   type: string
   *       401:
   *         description: Authentication required
   *       403:
   *         description: Access denied
   *       404:
   *         description: Workflow not found
   *       500:
   *         description: Internal server error
   */
  app.post(
    buildServerPath('/api/workflows/:id/execute'),
    checkWorkflowsFeature,
    authRequired,
    aiAcknowledgementRequired,
    async (req, res) => {
      try {
        const { id } = req.params;
        const { initialData = {}, options = {} } = req.body || {};

        const { state, workflow } = await startCatalogueRun(req, id, initialData, options);

        res.json({
          executionId: state.executionId,
          status: state.status,
          workflowId: workflow.id,
          startedAt: state.createdAt
        });
      } catch (error) {
        // Handle specific workflow errors
        if (error.code === 'WORKFLOW_CYCLE_DETECTED' || error.code === 'WORKFLOW_NO_START_NODE') {
          throw new ServiceError('BAD_REQUEST', error.message, { cause: error });
        }
        throw error;
      }
    }
  );

  /**
   * @swagger
   * /api/workflows/executions/{executionId}:
   *   get:
   *     summary: Get execution state
   *     description: |
   *       Retrieves the current state of a workflow execution.
   *       Returns detailed information including status, current nodes,
   *       completed nodes, execution history, and any errors.
   *     tags:
   *       - Workflows
   *       - Execution
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: executionId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: >-
   *           Execution state. `planned` is true when an agent wrote the steps as its
   *           plan: `workflowId` then names no stored workflow. `leftOut`
   *           (`{ failed, overLimit, total }`, or null) counts the items the For each steps
   *           left out: a completed run with any is shown as partly done.
   *       401:
   *         description: Authentication required
   *       404:
   *         description: Execution not found
   *       500:
   *         description: Internal server error
   */
  app.get(
    buildServerPath('/api/workflows/executions/:executionId'),
    checkWorkflowsFeature,
    authRequired,
    async (req, res) => {
      const { executionId } = req.params;

      if (!isValidId(executionId)) throw new ServiceError('BAD_REQUEST', 'Invalid executionId');

      const execution = await loadOwnedExecution(req, executionId, { intent: 'read' });

      const state = await workflowEngine.getState(executionId);

      if (!state) {
        throw new ServiceError('NOT_FOUND', 'Execution not found');
      }

      // Determine if execution can be reconnected (streaming)
      const canReconnect = state.status === 'running' || state.status === 'paused';

      // Get workflow name if available: a version 2 run names it in the
      // definition it started with, a legacy run in its start data.
      const v2 = isV2State(state);

      // The pending human checkpoint: a legacy run keeps it in its data; a
      // version 2 run shows the open question of an Ask a person step.
      const pendingCheckpoint = v2
        ? state.status === 'paused' || state.status === 'running'
          ? await pendingQuestionOf(state, interactionService).catch(() => null)
          : null
        : state.data?.pendingCheckpoint || null;
      const v2Definition = v2
        ? await getDefinitionStore()
            .get(executionId)
            .catch(() => null)
        : null;
      const workflowName = v2
        ? v2Definition?.definition?.name || state.data?._workflow?.name || null
        : state.data?._workflowDefinition?.name || null;

      // Return state with reconnection info
      res.json({
        executionId: state.executionId,
        workflowId: state.workflowId,
        workflowName,
        // The engine that runs the execution: 'v2' for a version 2 workflow.
        engine: state.engine === 'v2' ? 'v2' : 'legacy',
        // An agent wrote its steps as a plan: no stored workflow stands behind it.
        planned: Boolean(v2Definition?.source?.plan) || isPlanWorkflowId(state.workflowId),
        status: state.status,
        currentNodes: state.currentNodes,
        completedNodes: state.completedNodes,
        failedNodes: state.failedNodes,
        // Where a failed run stopped and why: the step's title, a code and its category.
        failure: v2 ? failureOf(state, v2Definition?.definition) : null,
        // The items its For each steps left out: a finished run with any is partly done.
        leftOut: v2 ? leftOutOf(v2Definition?.definition, state.steps) : null,
        // Whether the caller may start the same workflow with the same inputs.
        mayRunAgain: v2 && isExecutionOwner(req.user, execution) && isRepeatableRun(state),
        createdAt: state.createdAt,
        startedAt: state.startedAt,
        completedAt: state.completedAt,
        cancelReason: state.cancelReason ?? null,
        // Whether the caller may start it again, once it can be: see `loadOwnedExecution`.
        mayRestart:
          isExecutionOwner(req.user, execution) || mayActOnExecution(req.user, execution, 'rerun'),
        history: state.history,
        errors: state.errors,
        checkpoints: state.checkpoints?.map(cp => ({
          id: cp.id,
          timestamp: cp.timestamp
        })),
        // Include full data for node results display
        data: state.data,
        // Reconnection info
        canReconnect,
        pendingCheckpoint,
        // A version 2 run: its steps, its results and the definition it runs on.
        ...(v2
          ? {
              definitionHash: state.definitionHash || null,
              steps: state.steps || {},
              results: state.results ?? null,
              // A step may have taken effect before its server stopped: the run
              // needs its owner (ids only; the card is `GET /api/runs/{runId}`).
              needsAttention: Boolean(state.attention?.needs?.length)
            }
          : {})
      });
    }
  );

  /**
   * @swagger
   * /api/workflows/executions/{executionId}/artifacts/{artifactId}:
   *   get:
   *     summary: Download a file a workflow execution produced
   *     description: |
   *       The bytes of a file the execution produced (a Write result step of a
   *       version 2 workflow), as its results name it by `artifactId`.
   *       Authorized through the execution, like its state.
   *     tags:
   *       - Workflows
   *       - Execution
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: executionId
   *         required: true
   *         schema:
   *           type: string
   *       - in: path
   *         name: artifactId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The file, `Content-Disposition` attachment with its name
   *       403:
   *         description: Not the execution's owner (FORBIDDEN)
   *       404:
   *         description: No such execution or file (NOT_FOUND)
   */
  app.get(
    buildServerPath('/api/workflows/executions/:executionId/artifacts/:artifactId'),
    checkWorkflowsFeature,
    authRequired,
    async (req, res) => {
      const { executionId, artifactId } = req.params;
      assertValidId(executionId, 'execution');
      assertValidId(artifactId, 'artifact');
      await loadOwnedExecution(req, executionId, { intent: 'read' });
      const artifact = await getArtifactRepository().get(runArtifactScope(executionId), artifactId);
      if (!artifact) throw new ServiceError('NOT_FOUND', 'File not found');
      const body = artifact.data;
      res.setHeader('Content-Type', servedMediaType(artifact.mimeType));
      res.setHeader('Content-Length', String(body.length));
      // Written once under a fresh id: the bytes behind this URL never change.
      res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
      res.setHeader('Content-Disposition', buildContentDisposition(artifact.name || 'result'));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.send(body);
    }
  );

  /**
   * @swagger
   * /api/workflows/executions/{executionId}/chat/{appId}:
   *   post:
   *     summary: Start a stored chat about an execution's results
   *     description: |
   *       Creates a chat in the app that opens with the execution's input as the
   *       question and its output as the answer ("Chat with Results"). The answer
   *       is read from the execution, never taken from the request, and names the
   *       execution it came from. The chat is temporary (not listed in the history)
   *       for an `ephemeral` app or an installation without chat history.
   *     tags:
   *       - Workflows
   *     parameters:
   *       - in: path
   *         name: executionId
   *         required: true
   *         schema:
   *           type: string
   *       - in: path
   *         name: appId
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               contextMessage:
   *                 type: string
   *                 description: The opening question when the execution had no text input
   *     responses:
   *       201:
   *         description: The chat was created — `{ chatId, appId }`
   *       400:
   *         description: The execution has no output
   *       404:
   *         description: Execution or app not found
   *       409:
   *         description: The execution has not finished (`EXECUTION_NOT_FINISHED`)
   *       503:
   *         description: Chat storage is unavailable (`CHAT_STORAGE_UNAVAILABLE`)
   */
  app.post(
    buildServerPath('/api/workflows/executions/:executionId/chat/:appId'),
    checkWorkflowsFeature,
    authRequired,
    authenticatedOnly,
    appAccessRequired,
    aiAcknowledgementRequired,
    async (req, res) => {
      const { executionId, appId } = req.params;
      if (!isValidId(executionId)) throw new ServiceError('BAD_REQUEST', 'Invalid executionId');
      assertValidId(appId, 'app');
      await loadOwnedExecution(req, executionId, { intent: 'read' });

      // Ids match regardless of case, as `appAccessRequired` matched it.
      const chatApp = findByIdCaseInsensitive(configCache.getApps().data || [], appId);
      if (!chatApp || chatApp.enabled === false)
        throw new ServiceError('NOT_FOUND', 'App not found');

      // Always a stored chat: a temporary one for an `ephemeral` app or an
      // installation without chat history, listed in the history otherwise.
      const storage = resolveChatStorage({
        features: configCache.getFeatures(),
        platformConfig: configCache.getPlatform(),
        user: req.user,
        ephemeral: chatApp.ephemeral === true
      });
      if (!storage.stored) {
        throw new ServiceError('CHAT_STORAGE_UNAVAILABLE', 'Chat storage is unavailable');
      }

      const state = await workflowEngine.getState(executionId);
      if (!state) throw new ServiceError('NOT_FOUND', 'Execution not found');
      const identityMode = runLog.identityMode();
      const principal = await resolvePrincipal(req.user, { mode: identityMode });
      const created = await createExecutionChat({
        repository: getChatRepository(),
        state,
        executionId,
        appId: chatApp.id,
        ownerId: principal.id,
        identityMode: principal.mode || identityMode,
        temporary: storage.temporary,
        language: req.headers['accept-language']?.split(',')[0]?.split('-')[0] || 'en',
        contextMessage: req.body?.contextMessage
      });
      if (created.error === 'NOT_FINISHED') {
        throw new ServiceError('EXECUTION_NOT_FINISHED', 'The execution has not finished');
      }
      if (created.error === 'NO_RESULTS') {
        throw new ServiceError('BAD_REQUEST', 'The execution has no results to chat about');
      }
      if (created.error) {
        throw new ServiceError('STORAGE_UNAVAILABLE', 'The chat could not be stored');
      }
      const { chatId } = created;

      logger.info('Chat started from workflow results', {
        component: 'WorkflowRoutes',
        executionId,
        chatId,
        appId: chatApp.id
      });
      sendCreated(res, `/api/chats/${segment(chatId)}`, { chatId, appId: chatApp.id });
    }
  );

  /**
   * @swagger
   * /api/workflows/executions/{executionId}/_run-again:
   *   post:
   *     summary: Start the workflow of an execution again with the same inputs
   *     description: |
   *       Starts a new execution of the workflow as it is now, with the start data of
   *       the execution named. Only the person who started that execution may do this,
   *       and every check of a start is made again. A run that was started from a chat,
   *       a test and an agent's plan cannot be started this way (409 `CONFLICT`).
   *     tags:
   *       - Workflows
   *       - Execution
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: executionId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       201:
   *         description: The new execution; `Location` names it
   *       403:
   *         description: Not the caller's run, or the workflow may no longer be used
   *       404:
   *         description: The execution or its workflow does not exist
   *       409:
   *         description: The run cannot be started this way
   */
  app.post(
    buildServerPath('/api/workflows/executions/:executionId/_run-again'),
    checkWorkflowsFeature,
    authRequired,
    aiAcknowledgementRequired,
    async (req, res) => {
      const { executionId } = req.params;
      if (!isValidId(executionId)) throw new ServiceError('BAD_REQUEST', 'Invalid executionId');
      const execution = await loadOwnedExecution(req, executionId, { intent: 'rerun' });
      if (!isExecutionOwner(req.user, execution) || isAnonymousUser(req.user)) {
        throw new ServiceError('FORBIDDEN', 'Only the person who started a run can repeat it');
      }
      const earlier = await workflowEngine.getState(executionId);
      if (!earlier) throw new ServiceError('NOT_FOUND', 'Execution not found');
      if (!isV2State(earlier) || !isRepeatableRun(earlier)) {
        throw new ServiceError('CONFLICT', 'This run cannot be started again with its inputs');
      }
      const initialData = await startInputsOf(earlier, getArtifactRepository());
      const { state, workflow } = isUserWorkflowId(earlier.workflowId)
        ? await startPersonalRun(req, earlier.workflowId, initialData)
        : await startCatalogueRun(req, earlier.workflowId, initialData, {});
      return sendCreated(res, `/api/workflows/executions/${segment(state.executionId)}`, {
        executionId: state.executionId,
        status: state.status,
        workflowId: workflow.id,
        startedAt: state.createdAt
      });
    }
  );

  /**
   * @swagger
   * /api/workflows/executions/{executionId}/_restart:
   *   post:
   *     summary: Restart a cancelled or failed execution
   *     description: |
   *       Resumes a workflow that was cancelled by timeout/server restart or
   *       failed mid-execution. The run goes on with the rights of its owner, so
   *       only the owner may do this; an admin may for a run that belongs to no
   *       person (written to the audit log). Previously-completed nodes are not re-run;
   *       only the interrupted nodes (those in `currentNodes`) are picked up.
   *       User-cancelled executions are refused, and so are runs of the
   *       removed Agent Factory (409 `CONFLICT`).
   *       A run of a personal workflow starts again only if the caller may
   *       still run it and its steps pass the capability check again
   *       (403 `USER_WORKFLOW_FORBIDDEN` or `USER_WORKFLOW_CAPABILITY_DENIED`).
   *     tags:
   *       - Workflows
   *       - Execution
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: executionId
   *         required: true
   *         schema:
   *           type: string
   */
  app.post(
    buildServerPath('/api/workflows/executions/:executionId/_restart'),
    checkWorkflowsFeature,
    authRequired,
    aiAcknowledgementRequired,
    async (req, res) => {
      try {
        const { executionId } = req.params;
        if (!isValidId(executionId)) throw new ServiceError('BAD_REQUEST', 'Invalid executionId');

        const execution = await loadOwnedExecution(req, executionId, { intent: 'rerun' });

        // A run of a personal workflow starts again only if the caller may
        // still run it and what its steps use is still allowed.
        if (isUserWorkflowId(execution.workflowId)) {
          const record = await getDefinitionStore().get(executionId);
          await assertPersonalRestartAllowed(req, execution.workflowId, record.definition);
        }

        // The Agent Factory was removed (#3773): none of its runs is started
        // again, also not one it cancelled at the upgrade or one that failed.
        const stored = await workflowEngine.getState(executionId);
        if (isAgentFactoryExecution(stored)) {
          throw new ServiceError(
            'CONFLICT',
            'This run belonged to the Agent Factory, which was removed; it cannot be restarted.',
            { details: { reason: AGENT_FACTORY_REMOVED } }
          );
        }

        // Nor is a run of the old engine: nothing continues it.
        if (stored && !isV2State(stored)) {
          throw new ServiceError(
            'CONFLICT',
            'This run used the old workflow engine, which was removed; it cannot be restarted.',
            { details: { reason: WORKFLOW_FORMAT_REMOVED } }
          );
        }
        const state = await recordAdminAction(req, executionId, execution, 'rerun', () =>
          workflowEngine.resumeFromTerminated(executionId, { user: req.user })
        );

        logger.info('Workflow execution restarted from terminated state', {
          component: 'WorkflowRoutes',
          executionId
        });

        res.json({
          executionId: state.executionId,
          status: state.status,
          currentNodes: state.currentNodes
        });
      } catch (error) {
        if (error.code === 'EXECUTION_NOT_FOUND') {
          throw new ServiceError('NOT_FOUND', 'Execution not found', { cause: error });
        }
        if (error.code === 'WORKFLOW_DEFINITION_MISSING') {
          throw new ServiceError('WORKFLOW_DEFINITION_MISSING', error.message, { cause: error });
        }
        if (
          error.code === 'INVALID_STATE_FOR_RESUME' ||
          error.code === 'WORKFLOW_NOT_AVAILABLE' ||
          error.code === 'NO_RESUME_POINT' ||
          error.code === 'USER_CANCELLED'
        ) {
          throw new ServiceError('BAD_REQUEST', error.message, { cause: error });
        }
        throw error;
      }
    }
  );

  /**
   * @swagger
   * /api/workflows/executions/{executionId}/_cancel:
   *   post:
   *     summary: Cancel execution
   *     description: |
   *       Cancels a running or paused workflow execution.
   *       The execution status will be set to 'cancelled'.
   *
   *       **Note:** Already completed or cancelled executions cannot be cancelled.
   *       The owner, or an admin; an admin's cancel of somebody else's run is
   *       written to the audit log.
   *     tags:
   *       - Workflows
   *       - Execution
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: executionId
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       required: false
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               reason:
   *                 type: string
   *                 description: Reason for cancellation
   *     responses:
   *       200:
   *         description: Execution cancelled
   *       401:
   *         description: Authentication required
   *       404:
   *         description: Execution not found
   *       500:
   *         description: Internal server error
   */
  app.post(
    buildServerPath('/api/workflows/executions/:executionId/_cancel'),
    checkWorkflowsFeature,
    authRequired,
    async (req, res) => {
      try {
        const { executionId } = req.params;
        const { reason = 'user_cancelled' } = req.body || {};

        if (!isValidId(executionId)) throw new ServiceError('BAD_REQUEST', 'Invalid executionId');

        const execution = await loadOwnedExecution(req, executionId, { intent: 'stop' });

        const before = await workflowEngine.getState(executionId);
        const hadEnded = Boolean(before && STREAM_END_EVENTS[before.status]);

        // The execution may run on another worker: the engine relays the cancel.
        const state = await recordAdminAction(
          req,
          executionId,
          execution,
          'stop',
          () => workflowEngine.cancelAnywhere(executionId, reason),
          { hadEnded }
        );

        logger.info('Workflow execution cancelled', {
          component: 'WorkflowRoutes',
          executionId,
          reason
        });

        res.json({ executionId: state.executionId, status: state.status });
      } catch (error) {
        if (error.code === 'EXECUTION_NOT_FOUND') {
          throw new ServiceError('NOT_FOUND', 'Execution not found', { cause: error });
        }
        throw error;
      }
    }
  );

  // ============================================================================
  // Delete & Archive Endpoints
  // ============================================================================

  /**
   * @swagger
   * /api/workflows/executions/{executionId}:
   *   delete:
   *     summary: Hard-delete an execution
   *     description: |
   *       Removes a workflow execution from the registry and deletes its
   *       checkpoint files on disk. Owner-only (or admin, written to the audit log). Refuses to delete
   *       a running execution — cancel it first.
   *     tags:
   *       - Workflows
   *       - Execution
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: executionId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: Execution deleted
   *       403:
   *         description: Not the owner and not an admin
   *       404:
   *         description: Execution not found
   *       409:
   *         description: Execution is still running
   */
  app.delete(
    buildServerPath('/api/workflows/executions/:executionId'),
    checkWorkflowsFeature,
    authRequired,
    async (req, res) => {
      const { executionId } = req.params;

      if (!isValidId(executionId)) throw new ServiceError('BAD_REQUEST', 'Invalid executionId');

      const execution = await loadOwnedExecution(req, executionId, { intent: 'delete' });

      const registry = getExecutionRegistry();

      if (execution.status === 'running') {
        throw new ServiceError('EXECUTION_ACTIVE', 'Cancel the workflow before deleting it.');
      }

      try {
        await recordAdminAction(req, executionId, execution, 'delete', () =>
          workflowEngine.deleteExecution(executionId)
        );
      } catch (error) {
        if (error.code === 'EXECUTION_ACTIVE') {
          throw new ServiceError('EXECUTION_ACTIVE', 'Cancel the workflow before deleting it.', {
            cause: error
          });
        }
        throw error;
      }

      // Awaited: the client reloads its execution list straight after this
      // responds, and that list now reads the shared record rather than
      // this worker's memory.
      await registry.remove(executionId);

      logger.info('Workflow execution deleted', {
        component: 'WorkflowRoutes',
        executionId,
        ...userLogFields(execution.userId, 'owner')
      });

      res.status(204).end();
    }
  );

  /**
   * @swagger
   * /api/workflows/executions/{executionId}:
   *   patch:
   *     summary: Update execution metadata (currently archive/unarchive)
   *     description: |
   *       Toggle the archived flag on an execution. Owner-only (or admin, written to the audit log).
   *     tags:
   *       - Workflows
   *       - Execution
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: executionId
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               archived:
   *                 type: boolean
   *     responses:
   *       200:
   *         description: "`{ executionId, archived, updatedAt }`"
   *       403:
   *         description: Not the owner and not an admin
   *       404:
   *         description: Execution not found
   */
  app.patch(
    buildServerPath('/api/workflows/executions/:executionId'),
    checkWorkflowsFeature,
    authRequired,
    async (req, res) => {
      const { executionId } = req.params;
      const { archived } = req.body || {};

      if (!isValidId(executionId)) throw new ServiceError('BAD_REQUEST', 'Invalid executionId');

      if (typeof archived !== 'boolean') {
        throw new ServiceError('BAD_REQUEST', 'archived must be a boolean');
      }

      const execution = await loadOwnedExecution(req, executionId, { intent: 'archive' });

      const registry = getExecutionRegistry();
      const updated = await recordAdminAction(
        req,
        executionId,
        execution,
        archived ? 'archive' : 'unarchive',
        () => registry.setArchived(executionId, archived)
      );

      logger.info('Workflow execution archive toggled', {
        component: 'WorkflowRoutes',
        executionId,
        archived,
        ...userLogFields(execution.userId, 'owner')
      });

      // Not the whole record: an admin may archive a run they may not read.
      res.json({ executionId, archived, updatedAt: updated?.updatedAt ?? null });
    }
  );

  // ============================================================================
  // Export Endpoint
  // ============================================================================

  /**
   * @swagger
   * /api/workflows/executions/{executionId}/export:
   *   get:
   *     summary: Export execution state as JSON
   *     description: |
   *       Downloads the complete workflow execution state as a JSON file.
   *       Useful for debugging and analysis of workflow execution.
   *     tags:
   *       - Workflows
   *       - Execution
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: executionId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: Execution state JSON file
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *       401:
   *         description: Authentication required
   *       404:
   *         description: Execution not found
   *       500:
   *         description: Internal server error
   */
  app.get(
    buildServerPath('/api/workflows/executions/:executionId/export'),
    checkWorkflowsFeature,
    authRequired,
    async (req, res) => {
      const { executionId } = req.params;

      if (!isValidId(executionId)) throw new ServiceError('BAD_REQUEST', 'Invalid executionId');

      await loadOwnedExecution(req, executionId, { intent: 'read' });

      const state = await workflowEngine.getState(executionId);

      if (!state) {
        throw new ServiceError('NOT_FOUND', 'Execution not found');
      }

      // Build export object with all relevant state data
      const exportData = {
        executionId: state.executionId,
        workflowId: state.workflowId,
        status: state.status,
        data: state.data,
        history: state.history,
        completedNodes: state.completedNodes,
        currentNodes: state.currentNodes,
        failedNodes: state.failedNodes,
        errors: state.errors,
        checkpoints: state.checkpoints,
        timestamps: {
          created: state.createdAt,
          started: state.startedAt,
          completed: state.completedAt
        },
        exportedAt: new Date().toISOString()
      };

      // Build a useful filename. Execution IDs are prefixed `wf-exec-`, so
      // strip the prefix before slicing — otherwise every run's filename
      // ends in the same literal `wf-exec-`.
      const shortId = executionId.replace(/^wf-exec-/, '').slice(0, 8) || executionId;
      const workflowSlug = (state.workflowId || 'workflow').replace(/[^a-zA-Z0-9._-]/g, '_');
      res.setHeader('Content-Type', 'application/json');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${workflowSlug}-${shortId}.json"`
      );

      res.json(exportData);

      logger.info('Workflow execution exported', {
        component: 'WorkflowRoutes',
        executionId
      });
    }
  );

  // ============================================================================
  // SSE Streaming Endpoint
  // ============================================================================

  /**
   * @swagger
   * /api/workflows/executions/{executionId}/stream:
   *   get:
   *     summary: SSE event stream for workflow progress
   *     description: |
   *       Establishes a Server-Sent Events connection to receive real-time
   *       updates about workflow execution progress.
   *
   *       **Events:**
   *       - workflow.start: Workflow execution started
   *       - workflow.node.start: Node execution started
   *       - workflow.node.complete: Node execution completed
   *       - workflow.node.error: Node execution failed
   *       - workflow.paused: Workflow paused (e.g., for human input)
   *       - workflow.complete: Workflow completed successfully
   *       - workflow.failed: Workflow execution failed
   *       - workflow.cancelled: Workflow was cancelled
   *       - workflow.checkpoint.saved: Checkpoint was saved
   *     tags:
   *       - Workflows
   *       - Execution
   *       - Streaming
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: executionId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: SSE stream established (SSE v2 envelopes, see docs/streaming-events.md)
   *         content:
   *           text/event-stream:
   *             schema:
   *               type: string
   *               description: |
   *                 `event: <type>` frames with a JSON envelope `{ v: 2, seq, runId, ts, type, data }`:
   *                 `run/started`, `progress/node`, `interaction/raised`, `run/paused`,
   *                 `run/resumed`, `tool/progress`, `meta`, `run/ended`.
   *       401:
   *         description: Authentication required
   *       500:
   *         description: Internal server error
   */
  app.get(
    buildServerPath('/api/workflows/executions/:executionId/stream'),
    checkWorkflowsFeature,
    authRequired,
    // Async only because the ownership check reads the shared execution
    // record; the SSE channel is still set up in the same tick afterwards.
    async (req, res) => {
      const { executionId } = req.params;

      await loadOwnedExecution(req, executionId, { intent: 'read' });

      // The execution may run on another cluster worker; watching relays its
      // events here.
      const stopWatching = actionTracker.watchRun(executionId);
      const channel = createSseChannel({
        req,
        res,
        id: executionId,
        map: workflowClients,
        component: 'WorkflowRoutes',
        onClose: () => {
          actionTracker.off('fire-sse', handleWorkflowEvent);
          stopWatching();
        }
      });

      const connected = buildEnvelope({
        streamId: executionId,
        runId: executionId,
        type: SSE_V2_EVENTS.STREAM_CONNECTED,
        data: { runId: executionId, lastSeq: currentSeq(executionId) }
      });
      // This route writes to the channel directly (no `sse.js` delivery), so it
      // stamps the stream sequence itself — on every frame it sends.
      channel.send(connected.type, stampSeq(executionId, connected));

      logger.info('SSE connection established for workflow execution', {
        component: 'WorkflowRoutes',
        executionId
      });

      // Define event types to listen for. The handler matches by prefix,
      // so `workflow.node` covers `workflow.node.start/complete/error/retry`,
      // and `workflow.subworkflow` covers start/complete events emitted by
      // the planner executor.
      const workflowEventTypes = [
        'workflow.start',
        'workflow.iteration',
        'workflow.node',
        'workflow.paused',
        'workflow.human',
        'workflow.complete',
        'workflow.failed',
        'workflow.cancelled',
        'workflow.checkpoint',
        'workflow.plan',
        'workflow.subworkflow'
      ];

      /**
       * Handler for workflow events from actionTracker
       * @param {Object} eventData - Event data
       */
      const handleWorkflowEvent = eventData => {
        // Only forward events for this execution
        if (eventData.chatId !== executionId && eventData.executionId !== executionId) {
          return;
        }

        // Extract event type from the event data
        const eventType = eventData.event;

        // Check if this is a workflow event we care about. Compare with a
        // trailing dot so that allowing `workflow.node` does not also accept
        // a hypothetical `workflow.nodes` event.
        if (
          !workflowEventTypes.some(type => eventType === type || eventType.startsWith(`${type}.`))
        ) {
          return;
        }

        // Log event details for debugging
        logger.debug('Sending SSE event to client', {
          component: 'WorkflowRoutes',
          executionId,
          eventType,
          nodeId: eventData.nodeId,
          iteration: eventData.iteration
        });

        // Project the internal event onto SSE v2 envelopes for this stream.
        let sent = false;
        for (const frame of translateInternalEvent(eventData)) {
          try {
            const envelope = buildEnvelope({
              streamId: executionId,
              runId: frame.runId || executionId,
              type: frame.type,
              data: frame.data
            });
            sent = channel.send(envelope.type, stampSeq(executionId, envelope)) || sent;
          } catch (err) {
            logger.warn('Dropped workflow event that does not fit the SSE v2 contract', {
              component: 'WorkflowRoutes',
              executionId,
              eventType,
              error: err.message
            });
          }
        }

        // Log successful send for important events
        if (sent && (eventType === 'workflow.node.complete' || eventType === 'workflow.complete')) {
          logger.info('SSE event sent', {
            component: 'WorkflowRoutes',
            executionId,
            eventType,
            nodeId: eventData.nodeId
          });
        }
      };

      // Register event handler
      actionTracker.on('fire-sse', handleWorkflowEvent);

      // A run that ended before this stream subscribed sent its end event to
      // nobody: a client that read the run as running a moment earlier would
      // wait for it forever. Read the state after subscribing and send the end
      // once more; a second end frame of a run that ends right now is harmless.
      const state = await workflowEngine.getState(executionId).catch(() => null);
      const endEvent = STREAM_END_EVENTS[state?.status];
      if (endEvent) {
        handleWorkflowEvent({
          event: endEvent,
          executionId,
          status: state.status,
          ...(state.status === 'failed' ? { error: state.errors?.at(-1) } : {})
        });
      }
    }
  );

  // ============================================================================
  // Admin Endpoints
  // ============================================================================

  /**
   * @swagger
   * /api/admin/workflows:
   *   get:
   *     summary: List all workflows (admin view)
   *     description: |
   *       Retrieves all workflow definitions including disabled ones.
   *       Admin or content admin access required.
   *     tags:
   *       - Workflows
   *       - Admin
   *     security:
   *       - contentAdminAuth: []
   *     responses:
   *       200:
   *         description: All workflows
   *       401:
   *         description: Authentication required
   *       403:
   *         description: Admin or content admin access required
   *       500:
   *         description: Internal server error
   */
  app.get(
    buildServerPath('/api/admin/workflows'),
    checkWorkflowsFeature,
    contentAdminAuth,
    async (req, res) => {
      const workflows = await loadWorkflows(true); // Include disabled
      // A content admin lists the workflows their groups grant (#4339).
      // `legacy`: the workflow runs on the old engine, which will be removed.
      res.json(
        withLegacyLabel(manageableContent(req.user, 'workflows', workflows)).map(withTriggerViews)
      );
    }
  );

  /**
   * @swagger
   * /api/admin/legacy-workflows:
   *   get:
   *     summary: List the workflows that still use the old node types (admin view)
   *     description: |
   *       Every file of the workflow directory that runs on the old engine
   *       (`format: legacy`) or cannot run at all (`format: broken`), with its
   *       origin (shipped, marketplace, custom), the old node types it uses and
   *       what starts it or points at it: schedules, webhooks, the chat tool
   *       and the apps that list it. Steps workflows are only counted.
   *       Admin access required.
   *     tags:
   *       - Workflows
   *       - Admin
   *     security:
   *       - adminAuth: []
   *     responses:
   *       200:
   *         description: "`{ items, nextCursor, totals }`: one item per legacy or broken file"
   *       401:
   *         description: Authentication required
   *       403:
   *         description: Admin access required
   */
  app.get(
    buildServerPath('/api/admin/legacy-workflows'),
    checkWorkflowsFeature,
    adminAuth,
    async (req, res) => {
      const entries = await configStore.listDocuments(WORKFLOWS_DIR);
      const installations = configCache.getInstallations?.()?.data?.installations || {};
      const marketplaceIds = Object.keys(installations)
        .filter(key => key.startsWith('workflow:'))
        .map(key => key.slice('workflow:'.length));
      const { items, totals } = buildLegacyInventory({
        entries,
        // Every app file, disabled and unpublished ones too: only their
        // `tools` and `workflows` lists are read, to name what points here.
        apps: (await configStore.listDocuments('apps')).map(doc => doc.data),
        defaultIds: await readShippedWorkflowIds(),
        marketplaceIds
      });
      res.json({ items, nextCursor: null, totals });
    }
  );

  /**
   * @swagger
   * /api/admin/workflows/{id}/_toggle:
   *   post:
   *     summary: Toggle workflow enabled/disabled status
   *     description: |
   *       Toggles the enabled status of a workflow.
   *       Admin or content admin access required.
   *     tags:
   *       - Workflows
   *       - Admin
   *     security:
   *       - contentAdminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: Workflow status toggled
   *       401:
   *         description: Authentication required
   *       403:
   *         description: Admin or content admin access required
   *       404:
   *         description: Workflow not found
   *       500:
   *         description: Internal server error
   */
  app.post(
    buildServerPath('/api/admin/workflows/:id/_toggle'),
    checkWorkflowsFeature,
    contentAdminAuth,
    async (req, res) => {
      const { id } = req.params;

      // Validate ID for security
      assertValidId(id, 'workflow');
      assertMayManageContent(req.user, 'workflows', id);

      // Find workflow file
      const workflowPath = await findWorkflowFile(id);

      if (!workflowPath) {
        throw new ServiceError('NOT_FOUND', 'Workflow not found');
      }

      // Read current workflow. It was readable a moment ago, so null here
      // means it has just been removed.
      const workflow = await configStore.readJson(workflowPath);
      if (!workflow) {
        throw new ServiceError('NOT_FOUND', 'Workflow not found');
      }

      // Toggle enabled status
      const newEnabledState = workflow.enabled === false;
      workflow.enabled = newEnabledState;

      // Save updated workflow
      await configStore.writeJson(workflowPath, workflow);

      logger.info('Workflow toggled', {
        component: 'WorkflowRoutes',
        workflowId: id,
        enabled: newEnabledState
      });

      // Never a webhook's secret or the owner's snapshot.
      res.json({
        workflow: withTriggerViews(workflow),
        enabled: newEnabledState
      });

      // Refresh workflow cache after successful toggle
      configCache.refreshWorkflowsCache?.();
    }
  );

  /**
   * @swagger
   * /api/admin/workflows/executions:
   *   get:
   *     summary: List workflow executions (admin view)
   *     description: |
   *       Retrieves workflow executions with optional filtering.
   *       When status=all or a specific status is provided, returns executions
   *       from the ExecutionRegistry (which includes completed/failed/cancelled).
   *       Without filters, returns only active (running/paused) executions.
   *       Admin access required.
   *     tags:
   *       - Workflows
   *       - Admin
   *       - Execution
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: query
   *         name: status
   *         schema:
   *           type: string
   *           enum: [all, running, paused, completed, failed, cancelled]
   *         description: Filter by execution status. Use 'all' to return all executions.
   *       - in: query
   *         name: search
   *         schema:
   *           type: string
   *         description: Search by user ID or workflow name
   *       - in: query
   *         name: limit
   *         schema:
   *           type: integer
   *           default: 100
   *         description: Maximum number of results (at most 500)
   *       - in: query
   *         name: cursor
   *         schema:
   *           type: string
   *         description: The `nextCursor` of the previous page
   *     responses:
   *       200:
   *         description: |
   *           `{ items, nextCursor, total, stats }`: execution summaries. The run of a person
   *           comes without `inputPreview` and `pendingCheckpoint`.
   *       401:
   *         description: Authentication required
   *       403:
   *         description: Admin access required
   *       500:
   *         description: Internal server error
   */
  app.get(
    buildServerPath('/api/admin/workflows/executions'),
    checkWorkflowsFeature,
    adminAuth,
    async (req, res) => {
      const { status, search, limit, cursor } = req.query;
      const registry = getExecutionRegistry();

      if (status === 'all' || status) {
        const parsedOffset = offsetFromCursor(cursor);
        const parsedLimit = limitFrom(limit, { fallback: 100, max: 500 });

        // One listing call: the registry filters, searches, orders and
        // pages the shared execution records, and reports the statistics
        // over all of them rather than over the page.
        const { executions, total, stats } = await registry.list({
          status,
          search,
          limit: parsedLimit,
          offset: parsedOffset
        });

        res.json({
          items: withLegacyRunLabel(executions.map(withoutContent), await loadWorkflows(true)),
          nextCursor: nextOffsetCursor({ offset: parsedOffset, limit: parsedLimit, total }),
          total,
          stats
        });
      } else {
        // Default behavior: return only the executions this process holds in memory
        const activeExecutions = await workflowEngine.listActiveExecutions();
        const stats = await registry.getStats();

        res.json({
          items: withLegacyRunLabel(activeExecutions, await loadWorkflows(true)),
          nextCursor: null,
          total: activeExecutions.length,
          stats
        });
      }
    }
  );

  // ============================================================================
  // Version Control Endpoints
  // ============================================================================

  /**
   * @swagger
   * /api/workflows/{id}/publish:
   *   post:
   *     summary: Publish a workflow version (admin only)
   *     description: |
   *       Creates a published snapshot of the current workflow state.
   *       The snapshot is saved to the version history directory and the
   *       workflow status is set to 'published'.
   *     tags:
   *       - Workflows
   *       - Versions
   *       - Admin
   *     security:
   *       - contentAdminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: Workflow published successfully
   *       400:
   *         description: Invalid workflow ID
   *       404:
   *         description: Workflow not found
   *       500:
   *         description: Internal server error
   */
  app.post(
    buildServerPath('/api/workflows/:id/publish'),
    contentAdminAuth,
    checkWorkflowsFeature,
    async (req, res) => {
      const { id } = req.params;
      assertValidId(id, 'workflow');
      assertMayManageContent(req.user, 'workflows', id);

      // Load current workflow
      const workflowPath = await findWorkflowFile(id);
      if (!workflowPath) {
        throw new ServiceError('NOT_FOUND', 'Workflow not found');
      }

      const workflow = await configStore.readJson(workflowPath);
      if (!workflow) {
        throw new ServiceError('NOT_FOUND', 'Workflow not found');
      }

      // Create snapshot
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const version = workflow.version || '1.0.0';
      const snapshot = {
        ...workflow,
        status: 'published',
        _publishedAt: new Date().toISOString(),
        _publishedBy: req.user?.name || req.user?.id || 'unknown'
      };

      // Save to history. version comes from workflow.version which is
      // schema-validated as semver, so it's a safe filename component;
      // timestamp is generated above and id was checked by
      // assertValidId. The store creates the directory on first write.
      await configStore.writeJson(`${historyDirFor(id)}/${version}-${timestamp}.json`, snapshot);

      // Update workflow status
      workflow.status = 'published';
      await configStore.writeJson(workflowPath, workflow);

      logger.info({
        component: 'workflowRoutes',
        message: `Published workflow '${id}' version ${version}`,
        workflowId: id,
        version
      });

      res.json({ version, publishedAt: snapshot._publishedAt });
    }
  );

  return {
    workflowEngine,
    workflowClients
  };
}

// Export helper functions for testing
export {
  filterByPermissions,
  loadWorkflows,
  findWorkflowFile,
  findWorkflowDocument,
  validateWorkflow
};
