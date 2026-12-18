// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The new workflow engine (#3788), built beside the frozen legacy engine
 * (`../WorkflowEngine.js`). A workflow with `schemaVersion: 2` runs here; any
 * other workflow runs on the legacy engine. `../startWorkflow.js` decides,
 * from the stored definition at start and from the `engine` field of the
 * execution state afterwards.
 *
 * At start the engine stores the definition the execution runs on
 * (`DefinitionStore.js`) and from then on reads only that copy: at every
 * step, after a pause and after a restart. An admin who edits the workflow
 * changes new runs, never one that started. The execution state keeps one
 * entry per step (`state.steps[id]`: status, output, error).
 *
 * The loop runs the top-level steps in the order of the definition. A step
 * kind without an executor (`steps/executors.js`) fails the run with
 * `STEP_NOT_AVAILABLE`; the derived order and the other kinds come in the
 * later pull requests of slice F. An executor may ask to wait (a question to
 * a person): the execution pauses, and `resume` continues it with the answer.
 *
 * Every execution is one run on the ledger from its first event (run id ===
 * execution id), started through `RunService.startControllerRun`.
 *
 * It shares the storage layer with the legacy engine and calls the state
 * manager as a library; it changes nothing in the frozen files.
 *
 * @module services/workflow/v2/engine
 */
import { v4 as uuidv4 } from 'uuid';
import { RUN_LOG_EVENTS } from '../../../../shared/runEvents.js';
import { actionTracker } from '../../../actionTracker.js';
import logger from '../../../utils/logger.js';
import { isValidId } from '../../../utils/pathSecurity.js';
import { workflowFormatProblem } from '../../../validators/workflowConfigSchema.js';
import runLog from '../../loop/RunLog.js';
import { resetStream } from '../../loop/RunStream.js';
import { getExecutionRegistry } from '../ExecutionRegistry.js';
import { actorSnapshot } from '../executionActor.js';
import { getStateManager, WorkflowStatus } from '../StateManager.js';
import { getDefinitionStore } from './DefinitionStore.js';
import { STEP_STATUS, stepTitleOf } from './plan.js';
import { resolveReference } from './references.js';
import { executorFor as defaultExecutorFor } from './steps/executors.js';

const COMPONENT = 'WorkflowEngineV2';

/** The value of `state.engine` for an execution of this engine. */
export const ENGINE_V2 = 'v2';

/** The `schemaVersion` of a workflow this engine runs. */
export const SCHEMA_VERSION_V2 = 2;

/** How long to wait before each new try of a loop whose stored state could not be read. */
const READ_RETRY_DELAYS_MS = [1000, 5000, 30000];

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

/** Statuses from which `resumeFromTerminated` starts an execution again. */
const RESTARTABLE = new Set([WorkflowStatus.FAILED, WorkflowStatus.CANCELLED]);

/** Cancel reasons that are a person's explicit stop: such a run is not started again. */
const USER_STOPS = new Set(['user_cancelled', 'user_requested']);

/**
 * The controlling run comes from the run service, loaded on demand: it pulls
 * in the chat stack, which a process that never starts a run need not load.
 */
async function defaultController() {
  const { runService } = await import('../../run/RunService.js');
  return runService;
}

/** The evidence of an ended run, loaded on demand like the controlling run. */
async function defaultEvidence(params) {
  const { recordRunEvidence } = await import('../../chat/evidenceRecord.js');
  return recordRunEvidence(params);
}

/** The start data without the server's own entries (`_workflow`, `_chatId`, …). */
function startDataOf(state) {
  const data = {};
  for (const [key, value] of Object.entries(state?.data || {})) {
    if (!key.startsWith('_')) data[key] = value;
  }
  return data;
}

/** The state entry of each step of a definition before the run starts. */
function initialStepsOf(definition) {
  const steps = {};
  for (const step of definition.steps || []) steps[step.id] = { status: STEP_STATUS.PENDING };
  return steps;
}

/**
 * What references of a top-level step can read: the workflow inputs (the
 * Start step's output) and the outputs of the finished steps.
 */
function scopeOf(definition, state) {
  const steps = {};
  for (const [id, entry] of Object.entries(state.steps || {})) {
    if (entry?.status === STEP_STATUS.COMPLETED) steps[id] = { output: entry.output ?? null };
  }
  const start = (definition.steps || []).find(step => step.kind === 'start');
  const input = start ? steps[start.id]?.output : undefined;
  return { input: input ?? startDataOf(state), steps };
}

/**
 * The next step to run: the first top-level step of the definition that has
 * not run. The order derived from the references comes with PR 60.
 */
function nextStepOf(definition, state) {
  return (definition.steps || []).find(
    step =>
      step.parent === undefined &&
      (state.steps?.[step.id]?.status ?? STEP_STATUS.PENDING) === STEP_STATUS.PENDING
  );
}

/** The error of a step as it is stored and sent: a code and a message, nothing else. */
function stepErrorOf(error) {
  return {
    code: String(error?.code || 'STEP_FAILED'),
    message: String(error?.message || 'The step failed')
  };
}

export class WorkflowEngineV2 {
  /**
   * @param {Object} [options]
   * @param {import('../StateManager.js').StateManager} [options.stateManager] - Shared with the
   *   legacy engine, so executions of both engines live in one state storage.
   * @param {{emit: Function}} [options.events] - Where workflow events go (default `actionTracker`).
   * @param {Object} [options.ledger] - The run ledger (default `RunLog`).
   * @param {() => Object} [options.registry] - The execution registry (default the shared one).
   * @param {(fn: () => Promise<void>) => void} [options.defer] - Runs the loop after the caller
   *   got the started state (default `setImmediate`); `fn` returns the loop's promise.
   * @param {import('./DefinitionStore.js').DefinitionStore} [options.definitions] - Where the
   *   definition of each execution is kept (default the shared store).
   * @param {() => Promise<{startControllerRun: Function}>} [options.controller] - The run
   *   service that starts the controlling run (default `RunService`).
   * @param {(kind: string) => Function|null} [options.executorFor] - The executor of a step kind.
   * @param {Function} [options.evidence] - Records the evidence of an ended run
   *   (default `recordRunEvidence`).
   * @param {number[]} [options.readRetryDelaysMs] - Waits before each new try of a loop whose
   *   stored state could not be read.
   */
  constructor(options = {}) {
    this.stateManager = options.stateManager || getStateManager();
    this.events = options.events || actionTracker;
    this.ledger = options.ledger || runLog;
    this.registry = options.registry || getExecutionRegistry;
    this.defer = options.defer || (fn => setImmediate(fn));
    this.definitions = options.definitions || getDefinitionStore();
    this.controller = options.controller || defaultController;
    this.executorFor = options.executorFor || defaultExecutorFor;
    this.evidence = options.evidence || defaultEvidence;
    /** The loops running in this process, by execution id. @type {Map<string, Promise<void>>} */
    this.loops = new Map();
    this.readRetryDelaysMs = options.readRetryDelaysMs || READ_RETRY_DELAYS_MS;
    /** Tries of a loop whose stored state could not be read, by execution id. @type {Map<string, number>} */
    this.readRetries = new Map();
  }

  /**
   * Start an execution of a version 2 workflow.
   *
   * Stores the definition first, then the state, then starts the controlling
   * run, and returns the started state; the loop runs right after, so a
   * caller that listens for `workflow.complete` after this returns does not
   * miss it.
   *
   * @param {Object} workflow - The stored workflow definition (`schemaVersion: 2`).
   * @param {Object} [initialData] - Start data.
   * @param {Object} [options]
   * @param {Object} [options.user] - Who starts the execution.
   * @param {string} [options.executionId] - An id chosen by the server (a chat run id).
   * @param {{chatId?: string, appId?: string|null}} [options.chat] - The chat it belongs to.
   * @param {string} [options.triggeredBy] - `schedule` or `webhook` for a trigger.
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
    // version) is refused here when it is in a format this engine cannot run:
    // nodes or edges, or a step kind it does not know.
    const formatProblem = workflowFormatProblem(workflow);
    if (formatProblem) throw codedError('WORKFLOW_FORMAT_UNSUPPORTED', formatProblem);
    if (options.executionId !== undefined && !isValidId(options.executionId)) {
      throw codedError(
        'INVALID_EXECUTION_ID',
        'Invalid executionId: only letters, digits, dots, underscores and hyphens are allowed'
      );
    }
    const executionId = options.executionId || `wf-exec-${uuidv4()}`;
    const workflowId = workflow.id || 'unknown';
    const startedBy = options.user?.id || 'anonymous';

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

    // The definition first: an execution never exists without the one it runs on.
    const record = await this.definitions.create(executionId, workflow, {
      ownerId: startedBy === 'anonymous' ? null : startedBy
    });

    await this.stateManager.create({
      executionId,
      workflowId,
      data: {
        ...data,
        _workflow: {
          // The page heading: the name as the workflow had it at the start.
          name: workflow.name ?? null,
          startedBy,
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
      startedAt,
      definitionHash: record.definitionHash,
      definitionRevision: record.revision,
      steps: initialStepsOf(record.definition),
      results: null
    });
    await this.stateManager.checkpoint(executionId, 'workflow_start');

    await this._startControllerRun(executionId, workflowId, record, data, options);

    logger.info('Workflow execution started on the new engine', {
      component: COMPONENT,
      executionId,
      workflowId
    });
    this._emit('workflow.start', {
      executionId,
      workflowId,
      startNodes: [],
      definitionHash: record.definitionHash
    });

    void this._schedule(executionId);
    return state;
  }

  /**
   * A promise that settles when the loop of an execution in this process
   * stops (it ended, paused or failed). Resolved at once when none runs.
   *
   * @param {string} executionId
   * @returns {Promise<void>}
   */
  settled(executionId) {
    return this.loops.get(executionId) || Promise.resolve();
  }

  /**
   * Continue an execution that waits at a step, with the answer to the step.
   *
   * @param {string} executionId
   * @param {Object} params
   * @param {string} params.stepId - The step that waits.
   * @param {unknown} [params.answer] - Becomes the step's output (`{ answer }`).
   * @returns {Promise<Object>} The state after the step was answered.
   */
  async resume(executionId, { stepId, answer = null } = {}) {
    const state = await this.stateManager.get(executionId);
    if (!state || !isV2State(state)) {
      throw codedError('EXECUTION_NOT_FOUND', `Execution not found: ${executionId}`);
    }
    if (
      state.status !== WorkflowStatus.PAUSED ||
      state.steps?.[stepId]?.status !== STEP_STATUS.WAITING
    ) {
      throw codedError('INVALID_STATE_FOR_RESUME', `Step "${stepId}" does not wait for an answer`);
    }
    await this.stateManager.update(executionId, {
      status: WorkflowStatus.RUNNING,
      steps: {
        ...state.steps,
        [stepId]: {
          status: STEP_STATUS.COMPLETED,
          output: { answer },
          startedAt: state.steps[stepId].startedAt,
          completedAt: new Date().toISOString()
        }
      },
      completedNodes: [...new Set([...(state.completedNodes || []), stepId])],
      currentNodes: []
    });
    await this.stateManager.checkpoint(executionId, 'workflow_resumed');
    this.registry().updateStatus(executionId, WorkflowStatus.RUNNING, { currentNode: null });
    await this._reopenLedgerRun(executionId, { interactionId: stepId });
    this._emit('workflow.resumed', { executionId, workflowId: state.workflowId, stepId });
    void this._schedule(executionId);
    return this.stateManager.get(executionId);
  }

  /**
   * Bring an execution of this engine back after a restart of the server. A
   * step that was running starts again; a waiting execution keeps waiting.
   * The loop reads the definition the execution started with, never the
   * workflow file.
   *
   * @param {Object|null} _definition - Unused: the new engine reads its own copy.
   * @param {string} executionId
   * @returns {Promise<Object|null>} The state, or null when there is none.
   */
  async resumeFromCheckpoint(_definition, executionId) {
    const state = await this.stateManager.get(executionId);
    if (!state || !isV2State(state)) return null;
    if (TERMINAL.has(state.status) || state.status === WorkflowStatus.PAUSED) return state;
    if (this.loops.has(executionId)) return state;
    this.definitions.forget(executionId);
    const steps = {};
    for (const [id, entry] of Object.entries(state.steps || {})) {
      steps[id] = entry?.status === STEP_STATUS.RUNNING ? { status: STEP_STATUS.PENDING } : entry;
    }
    await this.stateManager.update(executionId, {
      status: WorkflowStatus.RUNNING,
      steps,
      currentNodes: []
    });
    await this.stateManager.checkpoint(executionId, 'workflow_recovered');
    await this._reopenLedgerRun(executionId, null);
    void this._schedule(executionId);
    return this.stateManager.get(executionId);
  }

  /**
   * Start an execution that failed or was cancelled again, from the step that
   * did not finish. Finished steps keep their output. A run a person stopped
   * is not started again.
   *
   * @param {string} executionId
   * @returns {Promise<Object>} The state after the restart.
   */
  async resumeFromTerminated(executionId) {
    const state = await this.stateManager.get(executionId);
    if (!state) throw codedError('EXECUTION_NOT_FOUND', `Execution not found: ${executionId}`);
    if (!RESTARTABLE.has(state.status)) {
      throw codedError(
        'INVALID_STATE_FOR_RESUME',
        `Cannot resume execution with status '${state.status}'. Only cancelled or failed executions can be resumed.`
      );
    }
    if (USER_STOPS.has(state.cancelReason)) {
      throw codedError(
        'USER_CANCELLED',
        'Cannot resume a workflow that was cancelled by the user.'
      );
    }
    // The definition must still be there: a run never continues on another one.
    await this.definitions.get(executionId);
    const steps = {};
    let restartable = false;
    for (const [id, entry] of Object.entries(state.steps || {})) {
      if (entry?.status === STEP_STATUS.COMPLETED || entry?.status === STEP_STATUS.SKIPPED) {
        steps[id] = entry;
      } else {
        steps[id] = { status: STEP_STATUS.PENDING };
        restartable = true;
      }
    }
    if (!restartable) {
      throw codedError('NO_RESUME_POINT', 'This execution has no step to start again from');
    }
    await this.stateManager.update(executionId, {
      status: WorkflowStatus.RUNNING,
      steps,
      completedAt: null,
      cancelReason: null,
      failedNodes: [],
      currentNodes: [],
      errors: []
    });
    await this.stateManager.checkpoint(executionId, 'workflow_restarted');
    // The run ended on the ledger, and a ledger run ends once: the restart
    // takes the run over in this process; its frames go to the execution's
    // listeners. Restarting through the run executor comes with PR 60.
    await this._reopenLedgerRun(executionId, null);
    this.registry().updateStatus(executionId, WorkflowStatus.RUNNING, { currentNode: null });
    this._emit('workflow.resumed', {
      executionId,
      workflowId: state.workflowId,
      completedNodes: state.completedNodes || [],
      currentNodes: []
    });
    void this._schedule(executionId);
    return this.stateManager.get(executionId);
  }

  /**
   * Cancel an execution. One that has ended stays as it is. A step that runs
   * finishes, and its output is not kept.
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

    const completedAt = new Date().toISOString();
    await this.stateManager.update(executionId, {
      status: WorkflowStatus.CANCELLED,
      cancelReason: String(reason),
      completedAt,
      currentNodes: []
    });
    await this.stateManager.checkpoint(executionId, 'workflow_cancelled');
    this.definitions.forget(executionId);
    this.registry().updateStatus(executionId, WorkflowStatus.CANCELLED, { currentNode: null });
    this._emit('workflow.cancelled', { executionId, reason });
    return this.stateManager.get(executionId);
  }

  /**
   * Cancel an execution wherever it runs. Nothing of this engine runs on
   * another worker yet (jobs come with PR 60), so this cancels here.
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
   * Delete the stored state of an execution that has ended, with the
   * definition it ran on.
   *
   * @param {string} executionId
   * @returns {Promise<void>}
   */
  async deleteExecution(executionId) {
    const state = await this.stateManager.get(executionId);
    if (this.loops.has(executionId) || (state && !TERMINAL.has(state.status))) {
      throw codedError(
        'EXECUTION_ACTIVE',
        `Cannot delete execution ${executionId} while it is active. Cancel it first.`
      );
    }
    await this.stateManager.cleanup(executionId, false);
    await this._assertRemoved(executionId);
    await this.definitions.remove(executionId);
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
   * Run the loop of an execution once, after the caller's turn. A second call
   * while it runs joins it.
   * @private
   */
  _schedule(executionId) {
    if (this.loops.has(executionId)) return this.loops.get(executionId);
    const loop = new Promise(resolve => {
      this.defer(() =>
        this._run(executionId)
          .catch(error => {
            logger.error('Workflow execution on the new engine stopped unexpectedly', {
              component: COMPONENT,
              executionId,
              error
            });
          })
          .finally(() => {
            this.loops.delete(executionId);
            resolve();
          })
      );
    });
    this.loops.set(executionId, loop);
    return loop;
  }

  /**
   * The loop: read the stored definition, run the next step, keep its
   * outcome, until no step is left, a step waits, a step fails, or the
   * execution was cancelled.
   * @private
   */
  async _run(executionId) {
    for (;;) {
      const state = await this.stateManager.get(executionId);
      if (!state || !isV2State(state) || state.status !== WorkflowStatus.RUNNING) return;
      // Never write an execution back that was removed meanwhile (a user
      // deletion) or ended elsewhere: the stored state decides, not the copy
      // in memory. Fencing by the holder of the run's job replaces this (PR 60).
      // A storage that cannot be read decides nothing: try again later.
      let open;
      try {
        open = await this._stillStoredAndOpen(executionId);
      } catch (error) {
        this._retryRun(executionId, error);
        return;
      }
      this.readRetries.delete(executionId);
      if (!open) return;

      let record;
      try {
        record = await this.definitions.get(executionId);
      } catch (error) {
        if (error.code !== 'WORKFLOW_DEFINITION_MISSING') throw error;
        await this._fail(executionId, state, null, error);
        return;
      }

      const step = nextStepOf(record.definition, state);
      if (!step) {
        await this._complete(executionId, record, state);
        return;
      }
      const outcome = await this._runStep(executionId, record, state, step);
      if (outcome !== STEP_STATUS.COMPLETED) return;
    }
  }

  /**
   * Run one step and keep its outcome.
   * @private
   * @returns {Promise<string>} The step's status after it ran, or `stopped`.
   */
  async _runStep(executionId, record, state, step) {
    const language = state.data?.language || 'en';
    const title = stepTitleOf(step, language);
    const startedAt = new Date().toISOString();
    await this._updateStep(
      executionId,
      step.id,
      { status: STEP_STATUS.RUNNING, startedAt },
      { currentNodes: [step.id] }
    );
    this.registry().updateStatus(executionId, WorkflowStatus.RUNNING, { currentNode: step.id });
    this._emit('workflow.node.start', {
      executionId,
      nodeId: step.id,
      nodeType: step.kind,
      title
    });

    const executor = this.executorFor(step.kind);
    if (!executor) {
      const error = codedError(
        'STEP_NOT_AVAILABLE',
        `The step "${title}" cannot run yet: its kind is not available in this version`
      );
      await this._fail(executionId, await this.stateManager.get(executionId), step, error);
      return STEP_STATUS.FAILED;
    }

    let result;
    try {
      result = await executor({
        step,
        startData: startDataOf(state),
        scope: scopeOf(record.definition, state),
        executionId,
        language
      });
    } catch (error) {
      const current = await this.stateManager.get(executionId);
      if (current?.status !== WorkflowStatus.RUNNING) return 'stopped';
      await this._fail(executionId, current, step, error);
      return STEP_STATUS.FAILED;
    }

    // A cancel that came while the step ran wins: its output is not kept.
    const current = await this.stateManager.get(executionId);
    if (current?.status !== WorkflowStatus.RUNNING) return 'stopped';

    if (result?.wait) {
      await this._wait(executionId, current, step, result.wait, startedAt);
      return STEP_STATUS.WAITING;
    }

    const output = result?.output ?? null;
    await this._updateStep(
      executionId,
      step.id,
      { status: STEP_STATUS.COMPLETED, output, startedAt, completedAt: new Date().toISOString() },
      {
        currentNodes: [],
        completedNodes: [...new Set([...(current.completedNodes || []), step.id])]
      }
    );
    this._emit('workflow.node.complete', {
      executionId,
      nodeId: step.id,
      nodeType: step.kind,
      title,
      result: output
    });
    return STEP_STATUS.COMPLETED;
  }

  /**
   * Change the state entry of one step and checkpoint.
   * @private
   */
  async _updateStep(executionId, stepId, entry, extra = {}) {
    const state = await this.stateManager.get(executionId);
    await this.stateManager.update(executionId, {
      ...extra,
      steps: { ...(state?.steps || {}), [stepId]: entry }
    });
    await this.stateManager.checkpoint(executionId, `step_${entry.status}`);
  }

  /**
   * A step waits for an answer: the execution pauses.
   * @private
   */
  async _wait(executionId, state, step, wait, startedAt) {
    await this.stateManager.update(executionId, {
      status: WorkflowStatus.PAUSED,
      steps: {
        ...state.steps,
        [step.id]: { status: STEP_STATUS.WAITING, startedAt, wait }
      },
      currentNodes: [step.id]
    });
    await this.stateManager.checkpoint(executionId, 'workflow_paused');
    this.registry().updateStatus(executionId, WorkflowStatus.PAUSED, { currentNode: step.id });
    this._ledgerAppend(executionId, RUN_LOG_EVENTS.RUN_PAUSED, {
      reason: 'interaction',
      pausedAt: new Date().toISOString()
    });
    this._emit('workflow.paused', {
      executionId,
      nodeId: step.id,
      checkpoint: { id: step.id, type: step.kind }
    });
  }

  /**
   * The execution fails: at a step, or before one (its definition is gone).
   * @private
   */
  async _fail(executionId, state, step, error) {
    // Checked with no await before the write: a cancel that came meanwhile
    // keeps its end.
    if (!this._openInMemory(executionId)) return;
    const stepError = stepErrorOf(error);
    const language = state?.data?.language || 'en';
    const updates = {
      status: WorkflowStatus.FAILED,
      completedAt: new Date().toISOString(),
      currentNodes: [],
      errors: [...(state?.errors || []), { ...stepError, stepId: step?.id ?? null }]
    };
    if (step) {
      updates.steps = {
        ...(state?.steps || {}),
        [step.id]: {
          ...(state?.steps?.[step.id] || {}),
          status: STEP_STATUS.FAILED,
          error: stepError,
          completedAt: updates.completedAt
        }
      };
      updates.failedNodes = [...new Set([...(state?.failedNodes || []), step.id])];
    }
    await this.stateManager.update(executionId, updates);
    await this.stateManager.checkpoint(executionId, 'workflow_failed');
    this.definitions.forget(executionId);
    this.registry().updateStatus(executionId, WorkflowStatus.FAILED, { currentNode: null });
    logger.warn('Workflow execution failed on the new engine', {
      component: COMPONENT,
      executionId,
      stepId: step?.id ?? null,
      code: stepError.code
    });
    if (step) {
      this._emit('workflow.node.error', { executionId, nodeId: step.id, error: stepError });
    }
    this._emit('workflow.failed', {
      executionId,
      error: {
        message: step
          ? `Step "${stepTitleOf(step, language)}" failed: ${stepError.message}`
          : stepError.message,
        nodeId: step?.id ?? null,
        code: stepError.code
      }
    });
  }

  /**
   * Every step ran: resolve the results, end the execution and record the
   * evidence, which names the definition the run executed.
   * @private
   */
  async _complete(executionId, record, state) {
    // Checked with no await before the write: a cancel that came meanwhile
    // keeps its end.
    if (!this._openInMemory(executionId)) return;
    const scope = scopeOf(record.definition, state);
    const results = {};
    for (const [name, reference] of Object.entries(record.definition.results || {})) {
      results[name] = resolveReference(reference, scope) ?? null;
    }
    await this.stateManager.update(executionId, {
      status: WorkflowStatus.COMPLETED,
      completedAt: new Date().toISOString(),
      currentNodes: [],
      results
    });
    await this.stateManager.checkpoint(executionId, 'workflow_complete');
    this.definitions.forget(executionId);
    this.registry().updateStatus(executionId, WorkflowStatus.COMPLETED, { currentNode: null });
    logger.info('Workflow execution completed on the new engine', {
      component: COMPONENT,
      executionId
    });
    this._emit('workflow.complete', {
      executionId,
      status: WorkflowStatus.COMPLETED,
      output: results
    });

    const startedBy = state.data?._workflow?.startedBy;
    if (startedBy && startedBy !== 'anonymous') {
      Promise.resolve()
        .then(() =>
          this.evidence({
            runId: executionId,
            user: { id: startedBy },
            summary: {
              status: 'completed',
              workflow: {
                id: record.source?.workflowId,
                definition: record.definitionHash,
                revision: record.revision
              }
            },
            runLog: this.ledger
          })
        )
        .catch(error => {
          logger.debug('The evidence record of an execution could not be written', {
            component: COMPONENT,
            executionId,
            error: error.message
          });
        });
    }
  }

  /**
   * The execution is one run on the ledger (run id === execution id), the
   * controlling run, from its first event. Never throws: the ledger must not
   * break an execution.
   * @private
   */
  async _startControllerRun(executionId, workflowId, record, data, options) {
    try {
      const controller = await this.controller();
      await controller.startControllerRun(executionId, options.user || null, {
        workflowId,
        definitionHash: record.definitionHash,
        trigger: triggerOf(data, options),
        chat: {
          ...(typeof data._chatId === 'string' ? { chatId: data._chatId } : {}),
          ...(typeof data._appId === 'string' ? { appId: data._appId } : {})
        },
        ...(data.language ? { language: String(data.language) } : {}),
        runLog: this.ledger
      });
    } catch (error) {
      logger.warn('The controlling run of an execution could not be started', {
        component: COMPONENT,
        executionId,
        error: error.message
      });
    }
  }

  /**
   * Take the execution's run on the ledger over in this process, and record
   * that it continues (`run/resumed`) unless `resumed` is null. Never throws.
   * @private
   */
  async _reopenLedgerRun(executionId, resumed) {
    try {
      await this.ledger.resumeRun?.(executionId, { kind: 'workflow' });
    } catch (error) {
      logger.debug('Ledger resumeRun failed', {
        component: COMPONENT,
        executionId,
        error: error.message
      });
    }
    if (resumed) this._ledgerAppend(executionId, RUN_LOG_EVENTS.RUN_RESUMED, resumed);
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
   * The stored state could not be read: run the loop again a little later, a
   * few times, rather than leave the execution running for good.
   * @private
   */
  _retryRun(executionId, error) {
    const attempt = this.readRetries.get(executionId) ?? 0;
    if (attempt >= this.readRetryDelaysMs.length) {
      this.readRetries.delete(executionId);
      logger.error('Workflow execution on the new engine stopped: storage unreadable', {
        component: COMPONENT,
        executionId,
        error: error?.code || error?.message
      });
      return;
    }
    this.readRetries.set(executionId, attempt + 1);
    logger.warn('Storage unreadable in a workflow execution; trying again', {
      component: COMPONENT,
      executionId,
      attempt: attempt + 1
    });
    const timer = setTimeout(() => this._schedule(executionId), this.readRetryDelaysMs[attempt]);
    timer.unref?.();
  }

  /** Append an event to the execution's run on the ledger. Never throws. @private */
  _ledgerAppend(executionId, type, data) {
    try {
      this.ledger.append?.(executionId, type, data);
    } catch (error) {
      logger.debug('Ledger append failed', {
        component: COMPONENT,
        executionId,
        type,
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
      } else if (eventType === 'workflow.failed') {
        this.ledger.endRun(data.executionId, {
          status: 'error',
          finishReason: 'error',
          error: {
            code: String(data.error?.code || 'WORKFLOW_FAILED'),
            message: data.error?.message
          }
        });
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
    if (
      eventType === 'workflow.complete' ||
      eventType === 'workflow.failed' ||
      eventType === 'workflow.cancelled'
    ) {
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
