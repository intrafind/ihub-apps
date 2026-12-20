// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { makeAdminApiCall } from './adminApi.js';

/**
 * Admin API of guardrail evaluation (`server/routes/admin/guardrailEval.js`,
 * issue #4433): evaluation sets, runs and their results.
 */

const BASE = '/admin/guardrail-eval';
const enc = encodeURIComponent;

function query(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

/** @returns {Promise<Object[]>} The evaluation sets, shipped first. */
export async function fetchEvalSets() {
  const response = await makeAdminApiCall(`${BASE}/sets`);
  return Array.isArray(response.data?.items) ? response.data.items : [];
}

/** @returns {Promise<Object[]>} What can be evaluated: built-in patterns and guardrails. */
export async function fetchEvalDetectors() {
  const response = await makeAdminApiCall(`${BASE}/detectors`);
  return Array.isArray(response.data?.items) ? response.data.items : [];
}

/**
 * @param {{setId?: string, guardrailId?: string, cursor?: string}} [filters]
 * @returns {Promise<{items: Object[], nextCursor: string|null}>} Runs, newest first.
 */
export async function fetchEvalRuns(filters = {}) {
  const response = await makeAdminApiCall(`${BASE}/runs${query({ limit: 50, ...filters })}`);
  return {
    items: Array.isArray(response.data?.items) ? response.data.items : [],
    nextCursor: response.data?.nextCursor ?? null
  };
}

/** @returns {Promise<Object>} One run with its scores. */
export async function fetchEvalRun(runId) {
  const response = await makeAdminApiCall(`${BASE}/runs/${enc(runId)}`);
  return response.data;
}

/**
 * Start a run.
 *
 * @param {{setId: string, detectors: Object[]}} request
 * @returns {Promise<Object>} The queued run
 */
export async function startEvalRun(request) {
  const response = await makeAdminApiCall(`${BASE}/runs`, { method: 'POST', body: request });
  return response.data;
}

/** @returns {Promise<Object>} The run, cancelled or about to be. */
export async function cancelEvalRun(runId) {
  const response = await makeAdminApiCall(`${BASE}/runs/${enc(runId)}/_cancel`, {
    method: 'POST',
    body: {}
  });
  return response.data;
}

export async function deleteEvalRun(runId) {
  await makeAdminApiCall(`${BASE}/runs/${enc(runId)}`, { method: 'DELETE' });
}

/**
 * The texts behind a number of a run.
 *
 * @param {string} runId
 * @param {{detector?: string, kind?: string, outcome?: string, cursor?: string}} filters
 * @returns {Promise<{items: Object[], nextCursor: string|null}>}
 */
export async function fetchEvalRunItems(runId, filters = {}) {
  const response = await makeAdminApiCall(
    `${BASE}/runs/${enc(runId)}/items${query({ limit: 20, ...filters })}`
  );
  return {
    items: Array.isArray(response.data?.items) ? response.data.items : [],
    nextCursor: response.data?.nextCursor ?? null
  };
}

/**
 * The newest result of a guardrail, or `null` when it was never evaluated.
 *
 * @returns {Promise<{runId: string, setId: string, endedAt: string, overall: Object, stale: boolean}|null>}
 */
export async function fetchLastEvalResult(guardrailId) {
  const response = await makeAdminApiCall(`${BASE}/guardrails/${enc(guardrailId)}/last-result`);
  return response.data?.lastResult ?? null;
}

/**
 * The newest result of every guardrail, in one request: guardrail id →
 * result. A guardrail that was never evaluated is missing from it.
 *
 * @returns {Promise<Object<string, {runId: string, setId: string, endedAt: string, overall: Object, errors: number, stale: boolean}>>}
 */
export async function fetchLastEvalResults() {
  const response = await makeAdminApiCall(`${BASE}/last-results`);
  return Object.fromEntries(
    (response.data?.items || []).map(({ guardrailId, ...result }) => [guardrailId, result])
  );
}
