// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../client';
import { handleApiResponse } from '../utils/requestHandler';

/**
 * Admin calls for the triggers that start workflows without a person:
 * schedules and webhooks of the workflow files and of personal workflows.
 */

const call = request => handleApiResponse(request, null, null, false);

const triggerPath = (workflowId, triggerId) =>
  `/admin/workflow-triggers/${encodeURIComponent(workflowId)}/${encodeURIComponent(triggerId)}`;

/**
 * Every trigger, or those of one workflow: whom it runs as, its next run,
 * whether it is paused and why, and its last outcome. Never a secret.
 *
 * @param {Object} [options]
 * @param {string} [options.workflow] - Keep one workflow.
 * @returns {Promise<{items: Object[]}>}
 */
export const fetchAdminWorkflowTriggers = async ({ workflow } = {}) =>
  call(() => apiClient.get('/admin/workflow-triggers', { params: workflow ? { workflow } : {} }));

/** Pause a trigger: it starts nothing until an admin resumes it. Answers its row. */
export const pauseWorkflowTrigger = async (workflowId, triggerId) =>
  call(() => apiClient.post(`${triggerPath(workflowId, triggerId)}/_pause`));

/** Resume a trigger an admin paused. Answers its row. */
export const resumeWorkflowTrigger = async (workflowId, triggerId) =>
  call(() => apiClient.post(`${triggerPath(workflowId, triggerId)}/_resume`));

/**
 * Make a new secret for a webhook of a workflow file. The answer is the only
 * time the secret is shown.
 *
 * @returns {Promise<{secret: string}>}
 */
export const newAdminWorkflowTriggerSecret = async (workflowId, triggerId) =>
  call(() =>
    apiClient.post(
      `/admin/workflows/${encodeURIComponent(workflowId)}/triggers/${encodeURIComponent(triggerId)}/_new-secret`
    )
  );

/**
 * The mailboxes a workflow of the caller can look into for new mail:
 * `{ id, name, mailboxes, connected }` per Outlook Mail installation, where
 * the mailbox `me` is the caller's own.
 *
 * @returns {Promise<{items: Object[]}>}
 */
export const fetchMailSources = async () => call(() => apiClient.get('/workflow-mail-sources'));
