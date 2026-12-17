// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The response body of a failed personal workflow call, whichever way the
 * error reached us: wrapped by `handleApiResponse` (`originalError.response`)
 * or as the raw axios error (`response`).
 *
 * @param {Error} error
 * @returns {Object|null}
 */
function responseData(error) {
  return error?.originalError?.response?.data || error?.response?.data || null;
}

/**
 * The API error code of a failed call, if any.
 *
 * @param {Error} error
 * @returns {string|null}
 */
export function userWorkflowErrorCode(error) {
  return responseData(error)?.code || error?.code || null;
}

/**
 * A message for a failed personal workflow call that a user can act on. The
 * server's own `detail` is kept where there is no better one: it says which
 * step or capability was refused.
 *
 * @param {Error} error
 * @param {Function} t - i18next `t`.
 * @returns {string}
 */
export function userWorkflowErrorMessage(error, t) {
  const data = responseData(error);
  switch (userWorkflowErrorCode(error)) {
    case 'REVISION_CONFLICT':
      return t(
        'workflows.personal.errors.conflict',
        'Someone else changed this workflow in the meantime. Open it again to see the latest version.'
      );
    case 'QUOTA_USER_WORKFLOWS':
      return t(
        'workflows.personal.errors.limit',
        'You have reached the maximum number of workflows. Delete one to make room.'
      );
    case 'WORKFLOW_DRAFT_INVALID_ANSWER':
      return t(
        'workflows.describeStep.errors.invalid',
        'The assistant did not answer with steps. Try again, or describe the step in other words.'
      );
    case 'RATE_LIMITED':
      // Only the drafting budget's own limit: a busy model or another limit says its own detail.
      if (data?.details?.limiter === 'appRevise') {
        return t(
          'workflows.describeStep.errors.limit',
          'You have described many steps in a short time. Wait a little and try again.'
        );
      }
      return (
        data?.detail ||
        error?.message ||
        t('workflows.personal.errors.generic', 'Something went wrong. Please try again.')
      );
    case 'VALIDATION_FAILED': {
      // Name the first field outside the steps; a step's own problems show on the step.
      const issue = (data?.details?.issues || []).find(
        entry => !(entry.path || '').startsWith('steps.')
      );
      if (issue) return `${data.detail}: ${issue.path} – ${issue.message}`;
      return data?.detail || error?.message;
    }
    default:
      return (
        data?.detail ||
        error?.message ||
        t('workflows.personal.errors.generic', 'Something went wrong. Please try again.')
      );
  }
}

/**
 * What a refused save said about each step, by step id: the `problems` of a
 * step that is not allowed, the `denied` capabilities with their steps, and
 * schema issues whose path names a step (`steps.3.instructions`).
 *
 * @param {Error} error
 * @param {Object[]} steps - The steps as sent.
 * @returns {Object<string, string[]>}
 */
export function userWorkflowProblemsByStep(error, steps = []) {
  const details = responseData(error)?.details || {};
  const byStep = {};
  const add = (stepId, message) => {
    if (!stepId || !message) return;
    byStep[stepId] ??= [];
    if (!byStep[stepId].includes(message)) byStep[stepId].push(message);
  };
  for (const problem of details.problems || []) add(problem.stepId, problem.message);
  for (const denied of details.denied || []) {
    for (const stepId of denied.steps || []) add(stepId, denied.message);
  }
  for (const issue of details.issues || []) {
    const match = /^steps\.(\d+)(?:\.|$)/.exec(issue.path || '');
    if (match) add(steps[Number(match[1])]?.id, issue.message);
  }
  return byStep;
}
