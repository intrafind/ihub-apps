// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a failed workflow save says: the server's per-field messages
 * (problem+json `errors[]`, e.g. which step needs an option), else its
 * `detail`, else the request error's message.
 *
 * @param {Error & {response?: {data?: object}}} err - The failed request.
 * @returns {string}
 *
 * @example
 * workflowSaveErrorMessage({ response: { data: { detail: 'Invalid', errors: [{ message: 'Step "A" …' }] } } });
 * // → 'Step "A" …'
 */
export function workflowSaveErrorMessage(err) {
  const problem = err?.response?.data;
  const fieldMessages = Array.isArray(problem?.errors)
    ? problem.errors.map(issue => issue?.message).filter(Boolean)
    : [];
  if (fieldMessages.length > 0) return fieldMessages.join(' ');
  return problem?.detail || err?.message || '';
}
