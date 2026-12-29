// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { makeAdminApiCall } from './adminApi.js';
import { pathSegment } from './utils/pathSegment.js';

/**
 * Admin API of the switch-over (`server/routes/admin/switchOvers.js`): exports
 * of other AI products, their import as apps, and the comparison of answers.
 */

const BASE = '/admin/switch-overs';

/** What the server takes in one upload (`server/services/switchOver/limits.js`). */
export const UPLOAD_LIMITS = Object.freeze({ bytes: 200 * 1024 * 1024, files: 20 });

const runPath = id => `${BASE}/${pathSegment(id)}`;
const comparisonPath = (id, comparisonId) =>
  `${runPath(id)}/comparisons/${pathSegment(comparisonId)}`;

const get = async path => (await makeAdminApiCall(path)).data;
const post = async (path, body = {}) =>
  (await makeAdminApiCall(path, { method: 'POST', body })).data;

async function getPage(path, cursor) {
  const data = await get(cursor ? `${path}?cursor=${encodeURIComponent(cursor)}` : path);
  return { items: data?.items ?? [], nextCursor: data?.nextCursor ?? null };
}

/** @returns {Promise<{items: Object[], nextCursor: string|null}>} Newest first. */
export const fetchSwitchOvers = cursor => getPage(BASE, cursor);

/** @returns {Promise<Object>} With its assistants and the last import. */
export const fetchSwitchOver = id => get(runPath(id));

/**
 * Upload an export. Without the client's usual time limit: 200 MB take a
 * while, and the server reads the export before it answers.
 *
 * @param {{files: File[], language: string, onProgress?: (share: number) => void}} upload
 * @returns {Promise<Object>} The new switch-over
 */
export async function uploadExport({ files, language, onProgress }) {
  const form = new FormData();
  form.append('language', language);
  for (const file of files) form.append('files', file);
  const response = await makeAdminApiCall(BASE, {
    method: 'POST',
    body: form,
    timeout: 0,
    onUploadProgress: ({ loaded, total }) => {
      if (total) onProgress?.(loaded / total);
    }
  });
  return response.data;
}

export async function deleteSwitchOver(id) {
  await makeAdminApiCall(runPath(id), { method: 'DELETE' });
}

/** @returns {Promise<Object>} One assistant as the app it becomes. */
export const fetchSwitchOverAssistant = (id, key) =>
  get(`${runPath(id)}/assistants/${pathSegment(key)}`);

/** The most lines of a report the server sends at once. */
const REPORT_PAGE = 1000;

/**
 * @param {string} id
 * @param {string} language - Language of the UI. `language` of the answer says which one the
 *   texts are in.
 * @returns {Promise<{totals: Object, language: string, items: Object[]}>} Every line of the
 *   report: the page counts them, so it reads all pages of it
 */
export async function fetchSwitchOverReport(id, language) {
  const query = `lang=${encodeURIComponent(language)}&limit=${REPORT_PAGE}`;
  const items = [];
  let cursor = null;
  let report;
  do {
    report = await get(
      `${runPath(id)}/report?${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
    );
    items.push(...report.items);
    cursor = report.nextCursor;
  } while (cursor);
  return { totals: report.totals, language: report.language, items };
}

/** Save the report as a CSV file, in the language of the UI where there is one. */
export async function downloadSwitchOverReport(id, language) {
  const response = await makeAdminApiCall(
    `${runPath(id)}/report?format=csv&lang=${encodeURIComponent(language)}`,
    { responseType: 'blob' }
  );
  const url = URL.createObjectURL(response.data);
  const link = document.createElement('a');
  link.href = url;
  link.download = `switch-over-${id}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * @param {string} id
 * @param {{assistants: string[], models?: Object, credentials?: Object}} request
 * @returns {Promise<Object>} The queued import
 */
export const startImport = (id, request) => post(`${runPath(id)}/_import`, request);

export const cancelImport = (id, importId) =>
  post(`${runPath(id)}/imports/${pathSegment(importId)}/_cancel`);

/**
 * @param {string} id
 * @param {{assistant: string, questions?: Object[], modelId?: string, judgeModelId?: string}} request
 * @returns {Promise<Object>} The queued comparison
 */
export const startComparison = (id, request) => post(`${runPath(id)}/_compare`, request);

/** @returns {Promise<{items: Object[], nextCursor: string|null}>} Newest first. */
export const fetchComparisons = (id, cursor) => getPage(`${runPath(id)}/comparisons`, cursor);

export const fetchComparison = (id, comparisonId) => get(comparisonPath(id, comparisonId));

export const cancelComparison = (id, comparisonId) =>
  post(`${comparisonPath(id, comparisonId)}/_cancel`);

/** @param {{question: number, better: 'A'|'B'|'same'}} rating */
export const rateAnswers = (id, comparisonId, rating) =>
  post(`${comparisonPath(id, comparisonId)}/_rate`, rating);

export const revealComparison = (id, comparisonId) =>
  post(`${comparisonPath(id, comparisonId)}/_reveal`);

export async function deleteComparison(id, comparisonId) {
  await makeAdminApiCall(comparisonPath(id, comparisonId), { method: 'DELETE' });
}
