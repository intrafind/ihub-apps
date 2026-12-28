// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../client';
import { handleApiResponse } from '../utils/requestHandler';

/**
 * Personal workflows: the step-by-step workflows users build for themselves
 * and share with other users or groups. Every view carries its `scope`
 * (`mine`, `shared`) and the `permissions` the server computed; the UI only
 * uses those to show or hide actions.
 *
 * Admin workflows stay under `/workflows`. Errors keep the server's `code`
 * (`REVISION_CONFLICT`, `QUOTA_USER_WORKFLOWS`, …);
 * `features/workflows/utils/userWorkflowErrors.js` turns them into messages.
 */

const call = request => handleApiResponse(request, null, null, false);

const workflowPath = id => `/user-workflows/${encodeURIComponent(id)}`;

/**
 * What personal workflows may use here and the caller's own rights
 * (`canCreate`, `canShare`). Fails with 403 for a caller who may not hold any.
 *
 * @returns {Promise<Object>}
 */
export const fetchUserWorkflowSettings = async () =>
  call(() => apiClient.get('/user-workflows/settings'));

/**
 * What the steps of a personal workflow may name: the actions, each with
 * `parameters`, the JSON schema of what it takes, and the web search engines.
 *
 * @param {string} [language] - The language of the names.
 * @returns {Promise<{items: Object[], webSearchEngines: Array<{id: string, name: string}>}>}
 */
export const fetchUserWorkflowActions = async language => {
  const data = await call(() =>
    apiClient.get('/user-workflows/actions', { params: language ? { lang: language } : {} })
  );
  return { items: data?.items || [], webSearchEngines: data?.webSearchEngines || [] };
};

/**
 * The personal workflows the caller may see, newest first, without steps.
 *
 * @param {'all'|'mine'|'shared'} [scope='all']
 * @returns {Promise<{items: Object[], nextCursor: null}>}
 */
export const fetchUserWorkflows = async (scope = 'all') =>
  call(() => apiClient.get('/user-workflows', { params: { scope } }));

/**
 * One personal workflow with its steps (`workflow`).
 *
 * @param {string} workflowId - `uwf_…`
 * @returns {Promise<Object>}
 */
export const fetchUserWorkflow = async workflowId =>
  call(() => apiClient.get(workflowPath(workflowId)));

/**
 * Create a workflow owned by the caller, private until shared.
 *
 * @param {Object} workflow - `{ name, description, steps, results?, config?, delegation? }`
 * @param {'chat'|'list'} [builtBy] - How it was built, for the usage numbers only.
 * @returns {Promise<Object>} The created workflow.
 */
export const createUserWorkflow = async (workflow, builtBy) =>
  call(() =>
    apiClient.post('/user-workflows', { workflow }, builtBy ? { params: { builtBy } } : undefined)
  );

/**
 * Save a personal workflow as a new revision. `expectedRevision` makes the
 * save fail with 409 `REVISION_CONFLICT` when someone else saved in between.
 *
 * @param {string} workflowId
 * @param {Object} workflow
 * @param {number} [expectedRevision]
 * @param {'chat'|'list'} [builtBy] - How the change was made, for the usage numbers only.
 * @returns {Promise<Object>} The saved workflow.
 */
export const updateUserWorkflow = async (workflowId, workflow, expectedRevision, builtBy) =>
  call(() =>
    apiClient.put(
      workflowPath(workflowId),
      { workflow, ...(expectedRevision ? { expectedRevision } : {}) },
      builtBy ? { params: { builtBy } } : undefined
    )
  );

/**
 * Delete a personal workflow (owner or admin).
 *
 * @param {string} workflowId
 * @returns {Promise<void>}
 */
export const deleteUserWorkflow = async workflowId =>
  call(() => apiClient.delete(workflowPath(workflowId)));

/**
 * Replace who a personal workflow is shared with.
 *
 * @param {string} workflowId
 * @param {Array<{type: 'user'|'group'|'everyone', id?: string, permission: 'use'|'edit'}>} shares
 * @returns {Promise<Object>} The workflow with its new share list.
 */
export const updateUserWorkflowShares = async (workflowId, shares) =>
  call(() => apiClient.put(`${workflowPath(workflowId)}/shares`, { shares }));

/**
 * The users (matching `q`) and groups a workflow can be shared with.
 *
 * @param {string} [q]
 * @returns {Promise<{allowed: Object, users: Object[], groups: Object[]}>}
 */
export const fetchUserWorkflowShareTargets = async (q = '') =>
  call(() => apiClient.get('/user-workflows/share-targets', { params: { q } }));

/**
 * Copy a personal workflow (own or shared) into the caller's own workflows.
 *
 * @param {string} workflowId
 * @param {{name?: string}} [body]
 * @returns {Promise<Object>} The copy.
 */
export const duplicateUserWorkflow = async (workflowId, body = {}) =>
  call(() => apiClient.post(`${workflowPath(workflowId)}/_duplicate`, body));

/**
 * Start a run of a personal workflow as the caller.
 *
 * @param {string} workflowId
 * @param {Object} [initialData]
 * @returns {Promise<{executionId: string}>}
 */
export const startUserWorkflow = async (workflowId, initialData = {}) =>
  call(() => apiClient.post(`${workflowPath(workflowId)}/executions`, { initialData }));

/**
 * Drafts simple steps from what the caller describes in words. Nothing is
 * stored: the editor adds the steps unsaved.
 *
 * @param {{text: string, workflow: Object, workflowId?: string|null, parent?: string|null,
 *   language?: string}} request - `workflowId`: the stored workflow it edits, if any.
 * @returns {Promise<{steps: Object[], note: string}>}
 */
export const draftUserWorkflowSteps = async ({
  text,
  workflow,
  workflowId = null,
  parent = null,
  language
}) =>
  call(() =>
    apiClient.post('/user-workflows/_draft-steps', {
      text,
      workflow: { steps: workflow?.steps || [] },
      workflowId,
      parent,
      language
    })
  );

/** What a draft request sends: the conversation and the parts of the workflow the drafter reads. */
const draftBody = ({ messages, workflow, language }) => ({
  messages,
  workflow: { name: workflow?.name, steps: workflow?.steps || [], results: workflow?.results },
  language
});

/**
 * Revises a whole workflow from a conversation: the messages so far (the last
 * one the caller's) and the workflow as it stands in the editor, with the
 * caller's own changes. Nothing is stored.
 *
 * @param {{messages: Array<{role: 'user'|'assistant', text: string}>, workflow: Object,
 *   workflowId?: string|null, language?: string}} request
 * @returns {Promise<{steps: Object[]|null, name: string, description: string, reply: string}>}
 */
export const draftUserWorkflow = async ({ messages, workflow, workflowId = null, language }) =>
  call(() =>
    apiClient.post('/user-workflows/_draft', {
      ...draftBody({ messages, workflow, language }),
      workflowId
    })
  );

/**
 * The same for a workflow of the admin editor. Content admins only.
 *
 * @param {{messages: Array<{role: 'user'|'assistant', text: string}>, workflow: Object,
 *   language: string}} request
 * @returns {Promise<{steps: Object[]|null, name: string, description: string, reply: string}>}
 */
export const draftAdminWorkflow = async request =>
  call(() => apiClient.post('/workflows/_draft', draftBody(request)));

/**
 * When a personal workflow runs by itself: its schedules, webhooks and mailboxes, with
 * whom each runs as, whether it is paused and why, and its last outcome.
 * Owner only.
 *
 * @param {string} workflowId
 * @returns {Promise<{items: Object[]}>}
 */
export const fetchUserWorkflowTriggers = async workflowId =>
  call(() => apiClient.get(`${workflowPath(workflowId)}/triggers`));

/**
 * Replace when a personal workflow runs by itself. A webhook keeps its secret.
 *
 * @param {string} workflowId
 * @param {Array<{id: string, type: 'schedule'|'webhook'|'mail', cron?: string, timezone?: string,
 *   integration?: string, mailbox?: string}>} triggers
 * @returns {Promise<{items: Object[]}>}
 */
export const updateUserWorkflowTriggers = async (workflowId, triggers) =>
  call(() => apiClient.put(`${workflowPath(workflowId)}/triggers`, { triggers }));

/**
 * Make a new secret for a personal workflow's webhook. The answer is the only
 * time the secret is shown.
 *
 * @param {string} workflowId
 * @param {string} triggerId
 * @returns {Promise<{secret: string}>}
 */
export const newUserWorkflowTriggerSecret = async (workflowId, triggerId) =>
  call(() =>
    apiClient.post(
      `${workflowPath(workflowId)}/triggers/${encodeURIComponent(triggerId)}/_new-secret`
    )
  );

/**
 * Test a personal workflow as it stands in the editor, saved or not. It is a
 * real run with the caller's rights; nothing is saved as a workflow.
 *
 * @param {{workflow: Object, workflowId?: string|null, initialData?: Object, language?: string}} request
 * @returns {Promise<{executionId: string, status: string, workflowId: string, startedAt: string}>}
 */
export const testUserWorkflow = async ({ workflow, workflowId = null, initialData, language }) =>
  call(() =>
    apiClient.post('/user-workflows/_test', { workflow, workflowId, initialData, language })
  );

/**
 * The same for a workflow of the admin editor. Content admins only.
 *
 * @param {{workflow: Object, initialData?: Object, language?: string}} request
 * @returns {Promise<{executionId: string, status: string, workflowId: string, startedAt: string}>}
 */
export const testAdminWorkflow = async ({ workflow, initialData, language }) =>
  call(() => apiClient.post('/workflows/_test', { workflow, initialData, language }));
