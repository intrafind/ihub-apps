// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The dispatch seam between the two workflow engines (#3788 PR 0, #3784).
 *
 * - **At start**, {@link startWorkflow} picks the engine from the stored
 *   workflow definition: `schemaVersion: 2` runs on the new engine
 *   (`v2/engine.js`), anything else on the frozen legacy engine
 *   (`WorkflowEngine.js`). Every start site calls it; nothing else calls an
 *   engine's `start` (a guard test holds that).
 * - **Afterwards** (answer, restart, cancel, boot recovery, stop, user
 *   deletion), {@link engineForState} and {@link engineForExecution} pick the
 *   engine from the `engine` field of the execution state: `'v2'` is the new
 *   engine, a state without the field is legacy.
 *
 * The choice never comes from a request body or from model output: only an
 * author who saved a workflow as version 2 puts an execution on the new
 * engine, and only an author who saved one without a version on the legacy one.
 * A definition that comes from a request (the test of a draft) therefore goes
 * through {@link startUnsavedWorkflow}, which knows the new engine only.
 *
 * @module services/workflow/startWorkflow
 */
import { ServiceError } from '../../utils/ServiceError.js';
import { getWorkflowEngine } from './WorkflowEngine.js';
import { getWorkflowEngineV2, isV2State, isV2Workflow } from './v2/engine.js';

/**
 * @typedef {Object} Engines
 * @property {Object} [legacy] - The legacy engine (default: the shared one).
 * @property {Object} [v2] - The new engine (default: the shared one).
 */

/** The two engines, with the defaults filled in. */
function enginesOf(engines = {}) {
  return {
    legacy: engines.legacy || getWorkflowEngine(),
    v2: engines.v2 || getWorkflowEngineV2()
  };
}

/**
 * The name of the engine that runs a workflow definition.
 *
 * @param {Object} workflow - The stored workflow definition.
 * @returns {'v2'|'legacy'}
 */
export function engineKindOf(workflow) {
  return isV2Workflow(workflow) ? 'v2' : 'legacy';
}

/**
 * The engine that runs a workflow definition.
 *
 * @param {Object} workflow - The stored workflow definition.
 * @param {Engines} [engines]
 * @returns {Object}
 */
export function engineForWorkflow(workflow, engines) {
  const { legacy, v2 } = enginesOf(engines);
  return isV2Workflow(workflow) ? v2 : legacy;
}

/**
 * The engine that started an execution, from its stored state.
 *
 * @param {Object|null} state - The execution state; null or a state without `engine` is legacy.
 * @param {Engines} [engines]
 * @returns {Object}
 */
export function engineForState(state, engines) {
  const { legacy, v2 } = enginesOf(engines);
  return isV2State(state) ? v2 : legacy;
}

/**
 * The engine that started an execution, read from its stored state. Both
 * engines keep their state in the same storage, so either reads it.
 *
 * @param {string} executionId
 * @param {Engines} [engines]
 * @returns {Promise<Object>} The legacy engine also when there is no state:
 *   it answers `EXECUTION_NOT_FOUND` as before.
 */
export async function engineForExecution(executionId, engines) {
  const resolved = enginesOf(engines);
  const state = await resolved.legacy.getState(executionId);
  return engineForState(state, resolved);
}

/**
 * Start a workflow execution on the engine its definition is written for.
 * The one function every start site calls.
 *
 * @param {Object} workflow - The stored workflow definition.
 * @param {Object} [initialData] - Start data, as the engine's `start` takes it.
 * @param {Object} [options] - Start options, as the engine's `start` takes them.
 * @param {Engines} [engines]
 * @returns {Promise<Object>} The started execution state.
 */
export function startWorkflow(workflow, initialData = {}, options = {}, engines = {}) {
  return engineForWorkflow(workflow, engines).start(workflow, initialData, options);
}

/**
 * Start a workflow whose definition comes from a request instead of the store:
 * the test of a draft. It runs on the new engine or not at all, so a request
 * never reaches the legacy engine.
 *
 * @param {Object} workflow - A valid version 2 workflow.
 * @param {Object} [initialData]
 * @param {Object} [options]
 * @param {Engines} [engines] - Only `v2` is used.
 * @returns {Promise<Object>} The started execution state.
 * @throws {ServiceError} `WORKFLOW_FORMAT_UNSUPPORTED` for a legacy definition
 */
export async function startUnsavedWorkflow(workflow, initialData = {}, options = {}, engines = {}) {
  if (!isV2Workflow(workflow)) {
    throw new ServiceError(
      'WORKFLOW_FORMAT_UNSUPPORTED',
      'Only a workflow of steps (schemaVersion 2) can be tested'
    );
  }
  return (engines.v2 || getWorkflowEngineV2()).start(workflow, initialData, options);
}
