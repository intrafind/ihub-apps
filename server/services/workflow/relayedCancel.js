// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * After a cancellation was relayed to the worker running a workflow
 * execution (`WorkflowEngine#cancelAnywhere` returns `cancelRelayed: true` at
 * once): whether that worker still runs it, and waiting until it stopped.
 *
 * Deleting a user needs this. It removes the state and the run of an
 * execution, and a worker that is still inside a node would write them back
 * after its abort. The engine is frozen (`workflow-legacy-frozen.test.js`), so
 * this reads what it exposes, its presence map of running executions and its
 * state manager, instead of adding to it.
 *
 * The functions sit on one object, so a test can replace them.
 *
 * @module services/workflow/relayedCancel
 */
import { hasRemote } from '../../clusterBus.js';
import { EXECUTION_PRESENCE_KIND } from './WorkflowEngine.js';
import { WorkflowStatus } from './StateManager.js';

const FINAL_STATUSES = new Set([
  WorkflowStatus.COMPLETED,
  WorkflowStatus.FAILED,
  WorkflowStatus.CANCELLED
]);

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The cluster bus an engine was built with (tests inject a fake one). */
function busOf(engine) {
  return engine._bus || { hasRemote };
}

export const relayedCancel = {
  /**
   * Whether another worker runs the execution (holds its abort controller).
   *
   * @param {import('./WorkflowEngine.js').WorkflowEngine} engine
   * @param {string} executionId
   * @returns {boolean}
   */
  isRunningElsewhere(engine, executionId) {
    return (
      !engine.abortControllers.has(executionId) &&
      busOf(engine).hasRemote(EXECUTION_PRESENCE_KIND, executionId)
    );
  },

  /**
   * Wait until an execution whose cancellation was relayed has stopped on the
   * worker that ran it: nobody holds it any more and its stored state is
   * final (or gone). Then `settleMs` more, for the writes that follow the
   * abort on that worker (the cancelled state, its checkpoint) to land.
   *
   * An execution nobody runs any more while its state is neither running nor
   * final (it paused there before the relayed cancellation arrived, which that
   * worker then ignored) is cancelled here.
   *
   * @param {import('./WorkflowEngine.js').WorkflowEngine} engine
   * @param {string} executionId
   * @param {Object} [options]
   * @param {string} [options.reason='user_cancelled'] - Reason, should it be cancelled here
   * @param {number} [options.timeoutMs=30000] - How long to wait at most
   * @param {number} [options.pollMs=200] - How often to look
   * @param {number} [options.settleMs=1000] - Pause after it stopped
   * @returns {Promise<boolean>} True once it stopped, false when the time ran out first
   */
  async waitUntilStoppedElsewhere(
    engine,
    executionId,
    { reason = 'user_cancelled', timeoutMs = 30_000, pollMs = 200, settleMs = 1_000 } = {}
  ) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (!relayedCancel.isRunningElsewhere(engine, executionId)) {
        const state = await engine.stateManager.get(executionId);
        if (!state || FINAL_STATUSES.has(state.status)) {
          if (settleMs > 0) await pause(settleMs);
          return true;
        }
        if (state.status !== WorkflowStatus.RUNNING) {
          await engine.cancel(executionId, reason);
          return true;
        }
      }
      if (Date.now() >= deadline) return false;
      await pause(pollMs);
    }
  }
};

export default relayedCancel;
