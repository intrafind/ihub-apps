// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How a workflow is started (#3788 PR 0, #3784).
 *
 * {@link startWorkflow} runs a workflow of steps (`schemaVersion: 2`) on the
 * engine (`v2/engine.js`). A workflow of nodes and edges is refused: the engine
 * it was written for was removed. Every start site calls it; nothing else calls
 * the engine's `start` (a guard test holds that).
 *
 * @module services/workflow/startWorkflow
 */
import { ServiceError } from '../../utils/ServiceError.js';
import { getWorkflowEngineV2, isV2Workflow } from './v2/engine.js';

/**
 * @typedef {Object} Engines
 * @property {Object} [v2] - The engine (default: the shared one).
 */

/**
 * Refuse a workflow of nodes and edges: no engine runs it any more.
 *
 * @param {Object} workflow - The stored workflow definition.
 * @throws {ServiceError} `WORKFLOW_FORMAT_UNSUPPORTED`
 */
export function assertRunnableFormat(workflow) {
  if (isV2Workflow(workflow)) return;
  throw new ServiceError(
    'WORKFLOW_FORMAT_UNSUPPORTED',
    'This workflow was built for the old workflow engine, which was removed. Build it again with steps.'
  );
}

/**
 * The engine that runs a workflow definition.
 *
 * @param {Object} workflow - The stored workflow definition.
 * @param {Engines} [engines]
 * @returns {Object}
 * @throws {ServiceError} `WORKFLOW_FORMAT_UNSUPPORTED` for a workflow of nodes and edges
 */
export function engineForWorkflow(workflow, engines = {}) {
  assertRunnableFormat(workflow);
  return engines.v2 || getWorkflowEngineV2();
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
 * @throws {ServiceError} `WORKFLOW_FORMAT_UNSUPPORTED` for a workflow of nodes and edges
 */
export async function startWorkflow(workflow, initialData = {}, options = {}, engines = {}) {
  return engineForWorkflow(workflow, engines).start(workflow, initialData, options);
}

/**
 * Start a workflow whose definition comes from a request instead of the store:
 * the test of a draft.
 *
 * @param {Object} workflow - A valid version 2 workflow.
 * @param {Object} [initialData]
 * @param {Object} [options]
 * @param {Engines} [engines]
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
