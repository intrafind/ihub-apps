// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How the server's start resumes interrupted workflow runs
 * (`startup/worker.js`): the definition each run continues on, and the engine
 * that continues it.
 *
 * - A run of the new engine continues on the definition it keeps itself
 *   (#3788): the file is not read for it, the marker only names the engine.
 * - A run of the removed old engine is never resumed: the start of the server
 *   ends it before (`legacyRuns.js`).
 *
 * @module services/workflow/bootResume
 */
import { getWorkflowEngineV2, isV2State } from './v2/engine.js';

/**
 * @param {Object} [params]
 * @param {Object} [params.v2] - The engine; the singleton when left out.
 * @returns {{
 *   resolveDefinition: (state: Object) => Promise<{definition: Object, options: Object}|null>,
 *   resumingEngine: {resumeFromCheckpoint: Function}
 * }}
 */
export function createBootResume({ v2 } = {}) {
  return {
    resolveDefinition: async state =>
      isV2State(state)
        ? { definition: { id: state.workflowId, schemaVersion: 2 }, options: {} }
        : null,
    resumingEngine: v2 || getWorkflowEngineV2()
  };
}
