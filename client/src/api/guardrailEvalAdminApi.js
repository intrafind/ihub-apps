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

/** @returns {Promise<Object>} One set's metadata (counts, content hash). */
export async function fetchEvalSet(setId) {
  const response = await makeAdminApiCall(`${BASE}/sets/${enc(setId)}`);
  return response.data;
}

/**
 * Every text of a set, page by page. Each page read is an audit entry.
 *
 * @returns {Promise<Object[]>} `{ id, text, expect, tags }`
 */
export async function fetchEvalSetEntries(setId) {
  const entries = [];
  let cursor = null;
  do {
    const response = await makeAdminApiCall(
      `${BASE}/sets/${enc(setId)}/entries${query({ limit: 100, cursor })}`
    );
    entries.push(...(response.data?.items || []));
    cursor = response.data?.nextCursor ?? null;
  } while (cursor);
  return entries;
}

/**
 * Add own sample texts from the editor.
 *
 * @param {{name: string, language: string, entries: Object[]}} set
 * @returns {Promise<Object>} The set's metadata
 */
export async function createEvalSet(set) {
  const response = await makeAdminApiCall(`${BASE}/sets`, { method: 'POST', body: set });
  return response.data;
}

/**
 * Add own sample texts from a JSONL or CSV file.
 *
 * @param {{file: File, name: string, language: string, format: 'jsonl'|'csv'}} upload
 * @returns {Promise<Object>} The set's metadata
 */
export async function uploadEvalSet({ file, name, language, format }) {
  const form = new FormData();
  form.append('name', name);
  form.append('language', language);
  form.append('format', format);
  form.append('file', file);
  const response = await makeAdminApiCall(`${BASE}/sets`, { method: 'POST', body: form });
  return response.data;
}

/**
 * Save own sample texts.
 *
 * @param {string} setId
 * @param {{name: string, language: string, entries: Object[]}} set
 * @param {string} contentHash - What the change was made on
 * @returns {Promise<Object>} The set's metadata
 */
export async function saveEvalSet(setId, set, revision) {
  const response = await makeAdminApiCall(`${BASE}/sets/${enc(setId)}`, {
    method: 'PUT',
    body: set,
    headers: { 'If-Match': `"${revision}"` }
  });
  return response.data;
}

/** @returns {Promise<Object>} The copy's metadata. */
export async function duplicateEvalSet(setId, { name } = {}) {
  const response = await makeAdminApiCall(`${BASE}/sets/${enc(setId)}/_duplicate`, {
    method: 'POST',
    body: name ? { name } : {}
  });
  return response.data;
}

export async function deleteEvalSet(setId) {
  await makeAdminApiCall(`${BASE}/sets/${enc(setId)}`, { method: 'DELETE' });
}

/** Download a set as JSONL or CSV. */
export async function downloadEvalSet(setId, format = 'jsonl') {
  let response;
  try {
    response = await makeAdminApiCall(`${BASE}/sets/${enc(setId)}/_export${query({ format })}`, {
      responseType: 'blob'
    });
  } catch (error) {
    // A problem+json body arrives as a Blob here: read it, so the message is the server's.
    const data = error?.response?.data;
    if (data instanceof Blob) {
      try {
        error.response.data = JSON.parse(await data.text());
      } catch {
        // Not JSON: keep the generic message.
      }
    }
    throw error;
  }
  const url = URL.createObjectURL(response.data);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${setId}.${format}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
