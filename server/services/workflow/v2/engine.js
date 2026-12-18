// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The new workflow engine (#3788), built beside the frozen legacy engine
 * (`../WorkflowEngine.js`). A workflow with `schemaVersion: 2` runs here; any
 * other workflow runs on the legacy engine. `../startWorkflow.js` decides,
 * from the stored definition at start and from the `engine` field of the
 * execution state afterwards.
 *
 * This is the empty engine of the feasibility check (#3788 PR 0): it accepts
 * a version 2 definition, records an execution with `engine: 'v2'` in the
 * same state storage as the legacy engine, and ends it at once as
 * `completed`. The steps, the definition per execution and the loop come in
 * the later pull requests of slice F.
 *
 * It shares the storage layer with the legacy engine and calls the state
 * manager as a library; it changes nothing in the frozen files.
 *
 * @module services/workflow/v2/engine
 */
import { v4 as uuidv4 } from 'uuid';
import { actionTracker } from '../../../actionTracker.js';
import logger from '../../../utils/logger.js';
import { isValidId } from '../../../utils/pathSecurity.js';
import runLog from '../../loop/RunLog.js';
import { resetStream } from '../../loop/RunStream.js';
import { getExecutionRegistry } from '../ExecutionRegistry.js';
import { actorSnapshot } from '../executionActor.js';
import { getStateManager, WorkflowStatus } from '../StateManager.js';

const COMPONENT = 'WorkflowEngineV2';

/** The value of `state.engine` for an execution of this engine. */
export const ENGINE_V2 = 'v2';

/** The `schemaVersion` of a workflow this engine runs. */
export const SCHEMA_VERSION_V2 = 2;

/** Statuses after which an execution does not change any more. */
/** How long to wait before each new try to end an execution whose storage could not be read. */
const FINISH_RETRY_DELAYS_MS = [1000, 5000, 30000];

const TERMINAL = new Set([
  WorkflowStatus.COMPLETED,
  WorkflowStatus.FAILED,
  WorkflowStatus.CANCELLED
]);

/**
 * Whether a workflow definition is one for this engine.
 *
 * @param {Object} workflow - The stored workflow definition.
 * @returns {boolean}
 */
export function isV2Workflow(workflow) {
  return workflow?.schemaVersion === SCHEMA_VERSION_V2;
}

/**
 * Whether an execution state was started by this engine.
 *
 * @param {Object} state - The stored execution state.
 * @returns {boolean}
 */
export function isV2State(state) {
  return state?.engine === ENGINE_V2;
}

/** An error with a code, as the routes map them. */
function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * The trigger of the execution's run on the ledger, as the legacy engine
 * records it.
 */
function triggerOf(initialData, options) {
  if (options.triggeredBy === 'schedule' || options.triggeredBy === 'webhook') {
    return { type: options.triggeredBy };
  }
  if (initialData?._chatHistory !== undefined || options.chat?.chatId) {
    return { type: 'tool', source: 'chat' };
  }
  return { type: 'user' };
}

export class WorkflowEngineV2 {
  /**
   * @param {Object} [options]
   * @param {import('../StateManager.js').StateManager} [options.stateManager] - Shared with the
   *   legacy engine, so executions of both engines live in one state storage.
   * @param {{emit: Function}} [options.events] - Where workflow events go (default `actionTracker`).
   * @param {Object} [options.ledger] - The run ledger (default `RunLog`).
   * @param {() => Object} [options.registry] - The execution registry (default the shared one).
   * @param {(fn: Function) => void} [options.defer] - Runs the end of a start after the caller
   *   got the started state (default `setImmediate`).
   * @param {number[]} [options.finishRetryDelaysMs] - Waits before each new try to end an
   *   execution whose stored state could not be read.
   */
  constructor(options = {}) {
    this.stateManager = options.stateManager || getStateManager();
    this.events = options.events || actionTracker;
    this.ledger = options.ledger || runLog;
    this.registry = options.registry || getExecutionRegistry;
    this.defer = options.defer || (fn => setImmediate(fn));
    /** Executions this process ends; a cancel that arrives first wins. @type {Set<string>} */
    this.pending = new Set();
    this.finishRetryDelaysMs = options.finishRetryDelaysMs || FINISH_RETRY_DELAYS_MS;
  }

  /**
   * Start an execution of a version 2 workflow.
   *
   * Returns the started state; the execution ends right after, as the legacy
   * engine's loop does, so a caller that listens for `workflow.complete`
   * after this returns does not miss it.
   *
   * @param {Object} workflow - The stored workflow definition (`schemaVersion: 2`).
   * @param {Object} [initialData] - Start data.
   * @param {Object} [options]
   * @param {Object} [options.user] - Who starts the execution.
   * @param {string} [options.executionId] - An id chosen by the server (a chat run id).
   * @param {{chatId?: string, appId?: string|null}} [options.chat] - The chat it belongs to.
   * @returns {Promise<Object>} The started state.
   */
  async start(workflow, initialData = {}, options = {}) {
    if (!isV2Workflow(workflow)) {
      throw codedError(
        'WORKFLOW_ENGINE_MISMATCH',
        'The new workflow engine runs only workflows with schemaVersion 2'
      );
    }
    // A file that skipped the save (copied in by hand, or written by a later
    // version) is refused here: this engine runs no nodes, and no steps yet.
    if (
      workflow.nodes !== undefined ||
      workflow.edges !== undefined ||
      !Array.isArray(workflow.steps) ||
      workflow.steps.length > 0
    ) {
      throw codedError(
        'WORKFLOW_FORMAT_UNSUPPORTED',
        'This workflow cannot run: a version 2 workflow has steps and no nodes, and this server runs no steps yet'
      );
    }
    if (options.executionId !== undefined && !isValidId(options.executionId)) {
      throw codedError(
        'INVALID_EXECUTION_ID',
        'Invalid executionId: only letters, digits, dots, underscores and hyphens are allowed'
      );
    }
    const executionId = options.executionId || `wf-exec-${uuidv4()}`;
    const workflowId = workflow.id || 'unknown';

    // The new engine never reads a definition from the start data: the copy a
    // legacy caller puts there is dropped, and so are chat refs a caller
    // claims (the chat an execution belongs to is the server's to say).
    const {
      // Agent metadata names the owner account cleanup looks for: the server
      // sets it, never a caller.
      _agent: _claimedAgent,
      _workflowDefinition: _ignoredDefinition,
      _chatId: _claimedChat,
      _appId: _claimedApp,
      ...data
    } = initialData || {};
    if (typeof options.chat?.chatId === 'string' && options.chat.chatId) {
      data._chatId = options.chat.chatId;
      if (typeof options.chat.appId === 'string' && options.chat.appId) {
        data._appId = options.chat.appId;
      }
    }
    const startedAt = new Date().toISOString();

    await this.stateManager.create({
      executionId,
      workflowId,
      data: {
        ...data,
        _workflow: {
          // The page heading: the name as the workflow had it at the start.
          name: workflow.name ?? null,
          startedBy: options.user?.id || 'anonymous',
          startedAt,
          actor: actorSnapshot(options.user)
        }
      },
      currentNodes: []
    });
    const state = await this.stateManager.update(executionId, {
      engine: ENGINE_V2,
      schemaVersion: SCHEMA_VERSION_V2,
      status: WorkflowStatus.RUNNING,
      startedAt
    });
    await this.stateManager.checkpoint(executionId, 'workflow_start');

    await this._startLedgerRun(executionId, workflowId, data, options);

    logger.info('Workflow execution started on the new engine', {
      component: COMPONENT,
      executionId,
      workflowId
    });
    this._emit('workflow.start', { executionId, workflowId, startNodes: [] });

    this.pending.add(executionId);
    this.defer(() =>
      this._finish(executionId).catch(error => {
        logger.error('Workflow execution on the new engine could not end', {
          component: COMPONENT,
          executionId,
          error
        });
      })
    );
    return state;
  }

  /**
   * Bring an execution of this engine back after a restart. An execution of
   * the empty engine has nothing left to run: it ends as `completed`.
   *
   * @param {Object|null} _definition - Unused: the new engine does not take a definition here.
   * @param {string} executionId
   * @returns {Promise<Object|null>} The state, or null when there is none.
   */
  async resumeFromCheckpoint(_definition, executionId) {
    const state = await this.stateManager.get(executionId);
    if (!state || !isV2State(state)) return null;
    if (TERMINAL.has(state.status)) return state;
    // This process takes the run over on the ledger, so its sequence goes on
    // from what the last process wrote.
    try {
      await this.ledger.resumeRun?.(executionId, { kind: 'workflow' });
    } catch (error) {
      logger.debug('Ledger resumeRun failed', {
        component: COMPONENT,
        executionId,
        error: error.message
      });
    }
    this.pending.add(executionId);
    await this._finish(executionId);
    return this.stateManager.get(executionId);
  }

  /**
   * Start an ended execution again. The empty engine has no step to start
   * from, so it refuses as the legacy engine refuses a run without a resume point.
   *
   * @param {string} executionId
   * @returns {Promise<never>}
   */
  async resumeFromTerminated(executionId) {
    const state = await this.stateManager.get(executionId);
    if (!state) throw codedError('EXECUTION_NOT_FOUND', `Execution not found: ${executionId}`);
    throw codedError('NO_RESUME_POINT', 'This execution has no step to start again from');
  }

  /**
   * Cancel an execution. One that has ended stays as it is.
   *
   * @param {string} executionId
   * @param {string} [reason]
   * @returns {Promise<Object>} The state after the cancel.
   */
  async cancel(executionId, reason = 'user_cancelled') {
    const state = await this.stateManager.get(executionId);
    if (!state) throw codedError('EXECUTION_NOT_FOUND', `Execution not found: ${executionId}`);
    if (TERMINAL.has(state.status)) return state;
    // Checked with no await before the write: an execution that ended
    // meanwhile keeps its end.
    if (!this._openInMemory(executionId)) return this.stateManager.get(executionId);

    this.pending.delete(executionId);
    const completedAt = new Date().toISOString();
    await this.stateManager.update(executionId, {
      status: WorkflowStatus.CANCELLED,
      completedAt
    });
    await this.stateManager.checkpoint(executionId, 'workflow_cancelled');
    this.registry().updateStatus(executionId, WorkflowStatus.CANCELLED, { currentNode: null });
    this._emit('workflow.cancelled', { executionId, reason });
    return this.stateManager.get(executionId);
  }

  /**
   * Cancel an execution wherever it runs. Nothing of this engine runs long
   * enough to be held by another worker yet, so this cancels here.
   *
   * @param {string} executionId
   * @param {string} [reason]
   * @returns {Promise<Object>}
   */
  async cancelAnywhere(executionId, reason = 'user_cancelled') {
    return this.cancel(executionId, reason);
  }

  /**
   * @param {string} executionId
   * @returns {Promise<Object|null>}
   */
  async getState(executionId) {
    return this.stateManager.get(executionId);
  }

  /**
   * Delete the stored state of an execution that has ended.
   *
   * @param {string} executionId
   * @returns {Promise<void>}
   */
  async deleteExecution(executionId) {
    if (this.pending.has(executionId)) {
      throw codedError(
        'EXECUTION_ACTIVE',
        `Cannot delete execution ${executionId} while it is active. Cancel it first.`
      );
    }
    await this.stateManager.cleanup(executionId, false);
    await this._assertRemoved(executionId);
  }

  /**
   * The cleanup logs a storage error and goes on, so a delete reads the state
   * back: a document still stored is an error, never a deleted run. One that
   * was already gone counts as deleted.
   * @private
   */
  async _assertRemoved(executionId) {
    const repository = this.stateManager.repository;
    if (!repository?.read) return;
    if (await repository.read(executionId, { strict: true })) {
      throw codedError('STORAGE_ERROR', `The state of execution ${executionId} is still stored`);
    }
  }

  /**
   * End an execution as `completed`, unless it was cancelled meanwhile.
   * @private
   */
  async _finish(executionId, attempt = 0) {
    if (!this.pending.has(executionId)) return;
    const state = await this.stateManager.get(executionId);
    if (!state || TERMINAL.has(state.status)) {
      this.pending.delete(executionId);
      return;
    }
    // Never write an execution back that was removed meanwhile (a user
    // deletion) or ended elsewhere: the stored state decides, not the copy
    // in memory. A storage that cannot be read decides nothing: try again.
    let open;
    try {
      open = await this._stillStoredAndOpen(executionId);
    } catch (error) {
      this._retryFinish(executionId, attempt, error);
      return;
    }
    // Checked with no await before the write: a cancel that came meanwhile
    // keeps its end.
    if (!open || !this.pending.delete(executionId) || !this._openInMemory(executionId)) {
      this.pending.delete(executionId);
      return;
    }
    await this.stateManager.update(executionId, {
      status: WorkflowStatus.COMPLETED,
      completedAt: new Date().toISOString()
    });
    await this.stateManager.checkpoint(executionId, 'workflow_complete');
    this.registry().updateStatus(executionId, WorkflowStatus.COMPLETED, { currentNode: null });
    logger.info('Workflow execution completed on the new engine', {
      component: COMPONENT,
      executionId
    });
    this._emit('workflow.complete', {
      executionId,
      status: WorkflowStatus.COMPLETED,
      output: null
    });
  }

  /**
   * Whether the stored state of an execution still exists and has not ended.
   * @private
   */
  async _stillStoredAndOpen(executionId) {
    const repository = this.stateManager.repository;
    if (!repository?.read) return true;
    const stored = await repository.read(executionId, { strict: true });
    return Boolean(stored) && !TERMINAL.has(stored.status);
  }

  /**
   * Whether the state in memory of an execution has not ended. Read with no
   * await before a terminal write, so a completion and a cancel cannot both
   * write their end.
   * @private
   */
  _openInMemory(executionId) {
    const cached = this.stateManager.activeStates?.get?.(executionId);
    return !cached || !TERMINAL.has(cached.status);
  }

  /**
   * The storage could not be read when an execution was to end: end it a
   * little later, a few times, rather than leave it running for good.
   * @private
   */
  _retryFinish(executionId, attempt, error) {
    if (attempt >= this.finishRetryDelaysMs.length) {
      this.pending.delete(executionId);
      logger.error('Workflow execution on the new engine could not end: storage unreadable', {
        component: COMPONENT,
        executionId,
        error: error?.code || error?.message
      });
      return;
    }
    logger.warn('Storage unreadable when ending a workflow execution; trying again', {
      component: COMPONENT,
      executionId,
      attempt: attempt + 1
    });
    const timer = setTimeout(() => {
      this._finish(executionId, attempt + 1).catch(retryError => {
        logger.error('Workflow execution on the new engine could not end', {
          component: COMPONENT,
          executionId,
          error: retryError
        });
      });
    }, this.finishRetryDelaysMs[attempt]);
    timer.unref?.();
  }

  /**
   * The execution is a run on the ledger (run id === execution id), as on the
   * legacy engine. Never throws: the ledger must not break an execution.
   * @private
   */
  async _startLedgerRun(executionId, workflowId, data, options) {
    try {
      await this.ledger.startRun({
        runId: executionId,
        kind: 'workflow',
        user: options.user || null,
        trigger: triggerOf(data, options),
        refs: {
          executionId,
          workflowId: String(workflowId),
          ...(typeof data._chatId === 'string' ? { chatId: data._chatId } : {}),
          ...(typeof data._appId === 'string' ? { appId: data._appId } : {})
        },
        ...(data.language ? { language: String(data.language) } : {})
      });
    } catch (error) {
      logger.warn('Ledger startRun failed for execution', {
        component: COMPONENT,
        executionId,
        error: error.message
      });
    }
  }

  /**
   * Send a workflow event to the execution's listeners and mirror its end
   * onto the ledger run.
   * @private
   */
  _emit(eventType, data) {
    this.events.emit('fire-sse', { event: eventType, chatId: data.executionId, ...data });
    try {
      if (eventType === 'workflow.complete') {
        this.ledger.endRun(data.executionId, { status: 'completed', finishReason: null });
      } else if (eventType === 'workflow.cancelled') {
        this.ledger.endRun(data.executionId, { status: 'aborted', finishReason: 'cancelled' });
      }
    } catch (error) {
      logger.debug('Ledger mirror failed', {
        component: COMPONENT,
        executionId: data.executionId,
        eventType,
        error: error.message
      });
    }
    if (eventType === 'workflow.complete' || eventType === 'workflow.cancelled') {
      resetStream(data.executionId);
    }
  }
}

let instance = null;

/**
 * The process-wide new engine.
 *
 * @returns {WorkflowEngineV2}
 */
export function getWorkflowEngineV2() {
  if (!instance) instance = new WorkflowEngineV2();
  return instance;
}

/** Forget the process-wide new engine (tests only). */
export function resetWorkflowEngineV2() {
  instance = null;
}
