// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Test runs of a workflow: the editors start the workflow as it stands there,
 * saved or not (`POST /api/workflows/_test`, `POST /api/user-workflows/_test`).
 *
 * A test is a real run of the new engine, with the rights of the person who
 * starts it. The engine keeps the definition the run started with, so nothing
 * is saved as a workflow. What differs from another run is decided by the
 * engine (`isTestRun`): an Action step asks before it calls anything that is
 * not a trusted read, a For each keeps what each item read and returned, and
 * the run is not started again after its end.
 *
 * @module services/workflow/workflowTestRun
 */
import { z } from 'zod';
import { getExecutionRegistry } from './ExecutionRegistry.js';
import { startUnsavedWorkflow } from './startWorkflow.js';
import { TEST_RUN_SOURCE } from './testRunSource.js';
import { withRunLanguage } from './v2/runLanguage.js';

/** The workflow id of a test of a workflow that was never saved. */
export const UNSAVED_WORKFLOW_ID = 'unsaved-draft';

/** The body of the test routes; `workflowId` is read for personal workflows only. */
export const workflowTestSchema = z
  .object({
    workflow: z.record(z.string(), z.unknown()),
    workflowId: z.string().min(1).max(200).nullish(),
    initialData: z.record(z.string(), z.unknown()).optional(),
    language: z.string().max(20).optional()
  })
  .strict();

/** The models the steps of a workflow name, each once. */
export function stepModelsOf(workflow) {
  const models = (workflow.steps || []).map(step => step.model);
  return [...new Set(models.filter(model => typeof model === 'string' && model))];
}

/**
 * Start a test run. The caller checked the workflow and who may test it.
 *
 * @param {Object} params
 * @param {Object} params.workflow - A valid version 2 workflow with its id.
 * @param {Object} [params.initialData] - The values of the Start step.
 * @param {string} [params.language] - The language the run speaks in.
 * @param {Object} params.user - The run acts for this person.
 * @param {Object} [params.engines] - As `startWorkflow` takes them.
 * @returns {Promise<{executionId: string, status: string, workflowId: string, startedAt: string}>}
 */
export async function startTestRun({ workflow, initialData = {}, language, user, engines = {} }) {
  const state = await startUnsavedWorkflow(
    workflow,
    withRunLanguage(workflow, initialData, language),
    { user, test: true },
    engines
  );
  getExecutionRegistry().register(state.executionId, {
    userId: String(user.id),
    workflowId: workflow.id,
    workflowName: workflow.name,
    status: state.status,
    startedAt: state.createdAt,
    source: TEST_RUN_SOURCE,
    models: stepModelsOf(workflow)
  });
  return {
    executionId: state.executionId,
    status: state.status,
    workflowId: workflow.id,
    startedAt: state.createdAt
  };
}
