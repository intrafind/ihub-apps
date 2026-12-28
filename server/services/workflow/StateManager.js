// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { deepMerge } from '../../utils/deepMerge.js';
import { v4 as uuidv4 } from 'uuid';
import logger from '../../utils/logger.js';
import { isValidId } from '../../utils/pathSecurity.js';
import { getWorkflowStateRepository, workflowStateOwnerId } from './WorkflowStateRepository.js';

/**
 * Maximum allowed size for workflow state in bytes (50MB)
 * Prevents memory issues from extremely large state objects
 * @constant {number}
 */
const MAX_STATE_SIZE = 50 * 1024 * 1024;

/**
 * Valid workflow execution status values
 * @constant {Object}
 */
export const WorkflowStatus = {
  PENDING: 'pending',
  RUNNING: 'running',
  PAUSED: 'paused',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled'
};

/**
 * StateManager handles workflow execution state and checkpoint management.
 * It provides in-memory state storage with optional file-based persistence
 * for durability and recovery scenarios.
 *
 * @example
 * const stateManager = new StateManager();
 * const state = await stateManager.create({
 *   executionId: 'exec-123',
 *   workflowId: 'workflow-456',
 *   data: { input: 'test' }
 * });
 */
/**
 * Singleton StateManager instance shared by everything that reads or runs an execution.
 * This prevents state isolation when multiple engines (e.g., workflowRunner
 * and workflowRoutes) each create their own StateManager with separate
 * in-memory activeStates Maps.
 * @type {StateManager|null}
 * @private
 */
let _singletonInstance = null;

/**
 * Returns the shared StateManager singleton instance.
 * Creates one on first call. Everything should use this
 * to ensure consistent in-memory state across different code paths.
 * @param {Object} [options] - Options passed to constructor on first creation
 * @returns {StateManager}
 */
export function getStateManager(options) {
  if (!_singletonInstance) {
    _singletonInstance = new StateManager(options);
  }
  return _singletonInstance;
}

/**
 * Resets the singleton instance (for testing purposes only).
 */
export function resetStateManager() {
  _singletonInstance = null;
}

/** True when `candidate` was updated strictly after `reference`. */
function isNewerState(candidate, reference) {
  const a = Date.parse(candidate?.updatedAt);
  const b = Date.parse(reference?.updatedAt);
  if (Number.isNaN(a)) return false;
  return Number.isNaN(b) || a > b;
}

export class StateManager {
  /**
   * Creates a new StateManager instance
   * @param {Object} options - Configuration options
   * @param {import('./WorkflowStateRepository.js').WorkflowStateRepository} [options.repository]
   *   Store to persist checkpoints through. The shared, provider-backed one
   *   when omitted; injected directly by tests that supply their own.
   */
  constructor(options = {}) {
    /**
     * In-memory storage for active workflow execution states
     * @type {Map<string, Object>}
     * @private
     */
    this.activeStates = new Map();

    /**
     * Caller-supplied store, which wins over the shared one.
     * @type {import('./WorkflowStateRepository.js').WorkflowStateRepository|null}
     * @private
     */
    this._injectedRepository = options.repository || null;

    /**
     * Whether an execution is running on this worker, set by the engine via
     * {@link StateManager#setLocalRunCheck}. Null means "unknown": every
     * cached state is checked against its checkpoint.
     * @type {((executionId: string) => boolean)|null}
     * @private
     */
    this._isRunningHere = null;
  }

  /**
   * Tell the manager which executions this worker is running.
   *
   * The worker running an execution holds its authoritative state in memory.
   * Every other cluster worker only has the copy it read from the last
   * checkpoint — and used to keep serving that copy forever, so a paused
   * execution read on another worker stayed `running` there and could not be
   * resumed. For executions not running here, {@link StateManager#get}
   * re-reads the checkpoint and takes it when it is newer.
   *
   * @param {(executionId: string) => boolean} isRunningHere
   */
  setLocalRunCheck(isRunningHere) {
    this._isRunningHere = typeof isRunningHere === 'function' ? isRunningHere : null;
  }

  /**
   * Where checkpoints are actually persisted.
   *
   * Memory stays the primary copy — every mutator writes only `activeStates`
   * — and this is consulted on `checkpoint`, on a cache miss in `get`, on
   * `restore` and on `cleanup`. Resolved per access rather than in the
   * constructor: this manager is a module singleton that can be built before
   * the storage provider has finished coming up, and a repository captured at
   * that moment would keep writing to the legacy layout forever.
   *
   * @returns {import('./WorkflowStateRepository.js').WorkflowStateRepository}
   */
  get repository() {
    return this._injectedRepository || getWorkflowStateRepository();
  }

  /**
   * Creates initial execution state for a new workflow run
   * @param {Object} initialState - Initial state configuration
   * @param {string} initialState.executionId - Unique execution identifier
   * @param {string} initialState.workflowId - Workflow definition identifier
   * @param {Object} [initialState.data={}] - Initial workflow data/context
   * @param {string[]} [initialState.currentNodes=[]] - Initially active node IDs
   * @returns {Promise<Object>} The created execution state
   *
   * @example
   * const state = await stateManager.create({
   *   executionId: 'exec-123',
   *   workflowId: 'my-workflow',
   *   data: { userInput: 'Hello' },
   *   currentNodes: ['start-node']
   * });
   */
  async create(initialState) {
    const { executionId, workflowId, data = {}, currentNodes = [] } = initialState;

    if (!executionId) {
      throw new Error('executionId is required to create workflow state');
    }

    if (!workflowId) {
      throw new Error('workflowId is required to create workflow state');
    }

    const state = {
      executionId,
      workflowId,
      status: WorkflowStatus.PENDING,
      currentNodes,
      completedNodes: [],
      failedNodes: [],
      data,
      history: [],
      checkpoints: [],
      errors: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      startedAt: null,
      completedAt: null
    };

    // Validate state size before storing
    this._validateStateSize(state);

    this.activeStates.set(executionId, state);

    logger.info('Created workflow execution state', {
      component: 'StateManager',
      executionId,
      workflowId
    });

    return { ...state };
  }

  /**
   * Updates an existing execution state with new values
   * @param {string} executionId - The execution identifier
   * @param {Object} updates - Partial state updates to apply
   * @returns {Promise<Object>} The updated execution state
   * @throws {Error} If execution state is not found
   *
   * @example
   * const updatedState = await stateManager.update('exec-123', {
   *   status: 'running',
   *   data: { ...existingData, result: 'processed' }
   * });
   */
  async update(executionId, updates) {
    const state = this.activeStates.get(executionId);

    if (!state) {
      throw new Error(`Execution state not found: ${executionId}`);
    }

    // Merge updates into existing state
    const updatedState = {
      ...state,
      ...updates,
      updatedAt: new Date().toISOString()
    };

    // Deep merge for nested objects like data to preserve nested state
    // (e.g., researchState.iteration preserved when only currentFocus is updated)
    if (updates.data) {
      updatedState.data = deepMerge(state.data, updates.data);
    }

    this.activeStates.set(executionId, updatedState);

    logger.debug('Updated workflow execution state', {
      component: 'StateManager',
      executionId,
      status: updatedState.status
    });

    return { ...updatedState };
  }

  /**
   * Retrieves the current execution state
   * @param {string} executionId - The execution identifier
   * @returns {Promise<Object|null>} The execution state or null if not found
   *
   * @example
   * const state = await stateManager.get('exec-123');
   * if (state) {
   *   console.log('Current status:', state.status);
   * }
   */
  async get(executionId) {
    // Validate executionId before using it in filesystem paths. `isValidId`
    // already rejects traversal; the explicit `..` check keeps the barrier
    // visible to static analysis at the sink (js/path-injection).
    if (!isValidId(executionId) || executionId.includes('..')) {
      logger.warn('Invalid executionId for state lookup', {
        component: 'StateManager',
        executionId
      });
      return null;
    }

    const state = this.activeStates.get(executionId);

    if (!state) {
      // Fall back to the last checkpoint. Note that this read-through also
      // *inserts* into activeStates, which is what makes a later mutation of
      // the returned execution possible at all — and what the orphan sweeper's
      // "live in memory" guard has always seen. Both behaviours are load
      // bearing; this moved from a raw file read to the repository, nothing
      // more.
      const restoredState = await this.repository.read(executionId);
      if (!restoredState) return null;
      this.activeStates.set(executionId, restoredState);
      return { ...restoredState };
    }

    if (this._isRunningHere && !this._isRunningHere(executionId)) {
      return this._refreshFromCheckpoint(executionId);
    }

    return { ...state };
  }

  /**
   * Replace the cached state of an execution this worker is not running with
   * its checkpoint, when the checkpoint is newer — another worker ran, paused,
   * resumed or finished it since this copy was read. A state changed here
   * since its last checkpoint is newer than the checkpoint and stays.
   *
   * @param {string} executionId
   * @returns {Promise<Object|null>}
   * @private
   */
  async _refreshFromCheckpoint(executionId) {
    let stored = null;
    try {
      stored = await this.repository.read(executionId);
    } catch (error) {
      logger.warn('Could not re-read workflow checkpoint; using cached state', {
        component: 'StateManager',
        executionId,
        error: error?.message
      });
    }
    // Read again after the await: a local mutation may have landed meanwhile.
    const current = this.activeStates.get(executionId);
    if (!current) return stored ? { ...stored } : null;
    if (stored && isNewerState(stored, current)) {
      this.activeStates.set(executionId, stored);
      return { ...stored };
    }
    return { ...current };
  }

  /**
   * Creates a checkpoint by persisting current state to file
   * @param {string} executionId - The execution identifier
   * @param {string} [reason='auto'] - Reason for creating the checkpoint
   * @returns {Promise<Object>} Checkpoint metadata including ID and timestamp
   * @throws {Error} If execution state is not found
   *
   * @example
   * const checkpoint = await stateManager.checkpoint('exec-123', 'before_llm_call');
   * console.log('Checkpoint saved:', checkpoint.checkpointId);
   */
  async checkpoint(executionId, reason = 'auto') {
    // Validate executionId before using it in filesystem paths
    if (!isValidId(executionId) || executionId.includes('..')) {
      logger.warn('Invalid executionId for checkpoint', { component: 'StateManager', executionId });
      throw new Error('Invalid executionId for checkpoint');
    }

    const state = this.activeStates.get(executionId);

    if (!state) {
      throw new Error(`Execution state not found for checkpoint: ${executionId}`);
    }

    const checkpointId = `ckpt-${uuidv4()}`;
    const timestamp = new Date().toISOString();

    const checkpointMeta = {
      checkpointId,
      reason,
      timestamp,
      status: state.status,
      currentNodes: [...state.currentNodes]
    };

    // Update state with checkpoint info
    state.checkpoints.push(checkpointMeta);
    state.updatedAt = timestamp;

    // Validate state size before writing to disk
    this._validateStateSize(state);

    // The owner is written alongside the state so "this user's executions" is
    // an indexed lookup rather than a scan of every run on the installation.
    await this.repository.write(executionId, state, {
      ownerId: workflowStateOwnerId(state)
    });

    logger.info('Checkpoint saved', {
      component: 'StateManager',
      executionId,
      checkpointId,
      reason
    });

    return checkpointMeta;
  }

  /**
   * Restores execution state from the latest checkpoint
   * @param {string} executionId - The execution identifier
   * @returns {Promise<Object>} The restored execution state
   * @throws {Error} If checkpoint file is not found
   *
   * @example
   * const state = await stateManager.restore('exec-123');
   * console.log('Restored from checkpoint:', state.status);
   */
  async restore(executionId) {
    if (!isValidId(executionId) || executionId.includes('..')) {
      logger.warn('Invalid executionId for state restore', {
        component: 'StateManager',
        executionId
      });
      return null;
    }

    try {
      const restoredState = await this.repository.read(executionId);
      if (!restoredState) {
        // Kept as a throw: `resumeFromCheckpoint` treats a
        // throw and a null identically, and callers that catch this message
        // predate the repository.
        throw new Error('no checkpoint found');
      }

      // Mark state as restored
      restoredState.restoredAt = new Date().toISOString();
      restoredState.restoredFrom = 'latest';

      // Store in active states
      this.activeStates.set(executionId, restoredState);

      logger.info('State restored from checkpoint', { component: 'StateManager', executionId });

      return { ...restoredState };
    } catch (error) {
      throw new Error(`Failed to restore checkpoint: ${error.message}`);
    }
  }

  /**
   * Cleans up execution state from memory and optionally from disk
   * @param {string} executionId - The execution identifier
   * @param {boolean} [keepCheckpoints=false] - Whether to preserve checkpoint files
   * @returns {Promise<void>}
   *
   * @example
   * // Clean up completed execution, removing all checkpoints
   * await stateManager.cleanup('exec-123', false);
   *
   * // Clean up but keep checkpoints for debugging
   * await stateManager.cleanup('exec-123', true);
   */
  async cleanup(executionId, keepCheckpoints = false) {
    if (!isValidId(executionId) || executionId.includes('..')) {
      logger.warn('Invalid executionId for state cleanup', {
        component: 'StateManager',
        executionId
      });
      return;
    }
    // Remove from active states
    this.activeStates.delete(executionId);

    if (!keepCheckpoints) {
      try {
        // Removes both the stored document and any legacy checkpoint
        // directory, so a delete cannot leave a copy behind for a later scan
        // to resurrect.
        await this.repository.remove(executionId);
        logger.info('Cleaned up execution state and checkpoints', {
          component: 'StateManager',
          executionId
        });
      } catch (error) {
        logger.warn('Failed to clean up checkpoint directory', {
          component: 'StateManager',
          executionId,
          error
        });
      }
    } else {
      logger.info('Cleaned up execution state (checkpoints preserved)', {
        component: 'StateManager',
        executionId
      });
    }
  }

  /**
   * Gets summary information for all active executions
   * @returns {Promise<Object[]>} Array of execution summaries
   */
  async getActiveSummaries() {
    const summaries = [];

    for (const [executionId, state] of this.activeStates) {
      summaries.push({
        executionId,
        workflowId: state.workflowId,
        status: state.status,
        currentNodes: state.currentNodes.length,
        completedNodes: state.completedNodes.length,
        failedNodes: state.failedNodes.length,
        createdAt: state.createdAt,
        updatedAt: state.updatedAt
      });
    }

    return summaries;
  }

  /**
   * Validates that state size is within limits.
   * Called on checkpoint (disk write) and initial creation — not on every
   * in-memory mutation — to avoid an O(N^2) serialization cost on long runs.
   * @param {Object} state - The state object to validate
   * @throws {Error} If state exceeds size limit
   * @private
   */
  _validateStateSize(state) {
    const stateJson = JSON.stringify(state);
    const sizeInBytes = Buffer.byteLength(stateJson, 'utf8');

    if (sizeInBytes > MAX_STATE_SIZE) {
      const sizeMB = (sizeInBytes / (1024 * 1024)).toFixed(2);
      const limitMB = (MAX_STATE_SIZE / (1024 * 1024)).toFixed(2);
      throw new Error(
        `Workflow state size (${sizeMB}MB) exceeds limit (${limitMB}MB). ` +
          'Consider checkpointing and cleaning up history.'
      );
    }
  }
}

export default StateManager;
