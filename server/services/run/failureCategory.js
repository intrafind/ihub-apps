// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Why a run failed, sorted into a closed set, so a page has a word for each
 * and an unknown code never reaches it as text. Read by the health of
 * workflows, the problems of agents and the activity of agents.
 *
 * @module services/run/failureCategory
 */

export const FAILURE_CATEGORIES = Object.freeze([
  'input',
  'model_unavailable',
  'model',
  'no_access',
  'tool',
  'limit',
  'server',
  'needs_attention',
  'step'
]);

/** In this order: the first that fits is the category. */
const PATTERNS = [
  ['needs_attention', /^UNKNOWN_OUTCOME$/],
  // Also a source nobody may read: what matters is that the run lacked it.
  ['input', /^(STEP_)?(SOURCE_|INPUT_|MISSING_INPUT|VALIDATION_FAILED|INVALID_INPUT)/],
  [
    'no_access',
    /(FORBIDDEN|UNAUTHORIZED|PERMISSION|NOT_ALLOWED|NOT_ACCESSIBLE|ACCESS_DENIED|AUTH_REQUIRED|AUTHENTICATION|^AUTH_FAILED$|NOT_CONNECTED|SIGNED_IN)/
  ],
  ['server', /(LEASE_LOST|EXECUTION_GONE|INTERRUPTED|PICKUP_LIMIT|RUN_CRASHED)/],
  [
    'model_unavailable',
    /(^RATE_LIMIT|^SERVICE_UNAVAILABLE$|^NETWORK|OVERLOADED|^CONNECT_TIMEOUT$|MODEL_UNAVAILABLE|MODEL_WAIT)/
  ],
  ['limit', /(BUDGET|LIMIT|TIMEOUT|TIMED_OUT|TOO_MANY|QUOTA)/],
  ['model', /(MODEL|LLM|PROVIDER|CONTEXT_LENGTH|CONTENT_FILTER|^INVALID_REQUEST$)/],
  ['tool', /(TOOL|INTEGRATION|CONNECTOR|MCP|ACTION)/]
];

/**
 * The category of a failure code.
 *
 * - `input`: a file, project, search or document it was given could not be read;
 * - `model_unavailable`: the model was overloaded or could not be reached;
 * - `model`: the model or its provider refused or failed;
 * - `no_access`: a right or a sign-in was missing;
 * - `tool`: a tool or a connected system failed;
 * - `limit`: a limit, a budget or a time limit was reached;
 * - `server`: the server stopped or lost the run;
 * - `needs_attention`: a step may have taken effect before the server stopped;
 * - `step`: any other failure of a step.
 *
 * @param {string|null} code
 * @returns {string|null} null for a run that did not fail with a code
 */
export function failureCategoryOf(code) {
  if (typeof code !== 'string' || code === '') return null;
  const c = code.toUpperCase();
  return PATTERNS.find(([, pattern]) => pattern.test(c))?.[0] || 'step';
}
