// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How the server's start resumes interrupted workflow runs
 * (`startup/worker.js`): the definition each run continues on, and the engine
 * that continues it.
 *
 * - A run of the new engine continues on the definition it keeps itself
 *   (#3788): the file is not read for it, the marker only names the engine.
 * - A legacy run is reloaded by id from disk. When its file was replaced by a
 *   version 2 workflow, or lost its nodes, while the run was interrupted, the
 *   legacy loop cannot run on it: it is not resumed, and the orphan sweep ends
 *   it as failed.
 * - A run of the removed Agent Factory is never resumed.
 *
 * @module services/workflow/bootResume
 */
import logger from '../../utils/logger.js';
import { findByIdCaseInsensitive } from '../../utils/resourceLookup.js';
import { engineForState } from './startWorkflow.js';

/** The node timeout of a resumed legacy run, so a long node does not hit the 5-minute default. */
export const RESUME_NODE_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * @param {Object} params
 * @param {Object} params.legacy - The legacy engine (`getState`, `resumeFromCheckpoint`).
 * @param {Object} [params.v2] - The new engine; the singleton when left out.
 * @param {(useCache?: boolean) => Promise<Object[]>} params.loadWorkflows
 * @param {(state: Object) => boolean} [params.isAgentFactoryExecution]
 * @returns {{
 *   resolveDefinition: (state: Object) => Promise<{definition: Object, options: Object}|null>,
 *   resumingEngine: {resumeFromCheckpoint: Function}
 * }}
 */
export function createBootResume({
  legacy,
  v2,
  loadWorkflows,
  isAgentFactoryExecution = () => false
}) {
  const engines = v2 ? { legacy, v2 } : { legacy };

  const resolveDefinition = async state => {
    if (isAgentFactoryExecution(state)) return null;
    if (engineForState(state, engines) !== legacy) {
      return { definition: { id: state.workflowId, schemaVersion: 2 }, options: {} };
    }
    const workflows = await loadWorkflows(false);
    const definition = findByIdCaseInsensitive(workflows, state.workflowId);
    if (!definition) return null;
    if (definition.schemaVersion === 2 || !Array.isArray(definition.nodes)) {
      logger.warn({
        component: 'Server',
        message:
          'Not resuming a workflow run: its workflow is no longer in the format it started with',
        executionId: state.executionId,
        workflowId: state.workflowId
      });
      return null;
    }
    return {
      definition,
      options: {
        user: { id: 'system', name: 'System (resumed)', groups: [] },
        timeout: RESUME_NODE_TIMEOUT_MS
      }
    };
  };

  // Each run resumes on the engine that started it (startWorkflow.js).
  const resumingEngine = {
    resumeFromCheckpoint: async (definition, executionId, options) =>
      engineForState(await legacy.getState(executionId), engines).resumeFromCheckpoint(
        definition,
        executionId,
        options
      )
  };

  return { resolveDefinition, resumingEngine };
}
