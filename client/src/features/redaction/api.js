// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../../api/client';

/**
 * The redaction app's API (`server/routes/redactionRoutes.js`, #4436).
 * Errors keep the server's problem body, so `apiErrorMessage` can show the
 * message of its `REDACTION_*` code.
 *
 * @module features/redaction/api
 */

const BASE = '/redaction-jobs';
const enc = encodeURIComponent;

/** Read a problem body that arrived as a Blob (downloads), so its code is kept. */
async function withProblemBody(error) {
  const data = error?.response?.data;
  if (data instanceof Blob) {
    try {
      error.response.data = JSON.parse(await data.text());
    } catch {
      // Not JSON: the generic message stays.
    }
  }
  return error;
}

/**
 * Start a job.
 *
 * @param {string} appId
 * @param {File} file
 * @returns {Promise<Object>} The job, analysing
 */
export async function startRedaction(appId, file) {
  const form = new FormData();
  form.append('appId', appId);
  form.append('file', file);
  // The shared client defaults to a JSON content type, which would turn the
  // form into JSON: `undefined` lets the browser set the multipart boundary.
  const { data } = await apiClient.post(BASE, form, {
    headers: { 'Content-Type': undefined },
    // A large file takes longer than the client's default 30 s.
    timeout: 0
  });
  return data;
}

/** @returns {Promise<Object>} One job */
export async function fetchRedactionJob(jobId) {
  const { data } = await apiClient.get(`${BASE}/${enc(jobId)}`);
  return data;
}

/** All pages of a list. */
async function readAll(path) {
  const items = [];
  let cursor = null;
  do {
    const query = cursor ? `?limit=500&cursor=${enc(cursor)}` : '?limit=500';
    const { data } = await apiClient.get(`${path}${query}`);
    items.push(...(data?.items || []));
    cursor = data?.nextCursor || null;
  } while (cursor);
  return items;
}

/** @returns {Promise<Object[]>} The job's findings, in text order */
export function fetchRedactionFindings(jobId) {
  return readAll(`${BASE}/${enc(jobId)}/findings`);
}

/** @returns {Promise<Array<{id: string, start: number, text: string}>>} The lines of a text job */
export function fetchRedactionUnits(jobId) {
  return readAll(`${BASE}/${enc(jobId)}/units`);
}

/**
 * Change the review.
 *
 * @param {string} jobId
 * @param {{remove?: string[], restore?: string[], addText?: Object[], addArea?: Object[], everyOccurrence?: string[]}} changes
 * @returns {Promise<Object[]>} The findings that changed or were added
 */
export async function changeRedactionFindings(jobId, changes) {
  const { data } = await apiClient.patch(`${BASE}/${enc(jobId)}/findings`, changes);
  return data?.items || [];
}

/**
 * The picture of one page of a PDF job, with nothing redacted yet.
 *
 * @param {string} jobId
 * @param {number} page From 1
 * @param {number} [width] In pixels, 300 to 1600
 * @returns {Promise<Blob>} A PNG
 */
export async function fetchRedactionPageImage(jobId, page, width = 1000) {
  const { data } = await apiClient.get(
    `${BASE}/${enc(jobId)}/pages/${enc(page)}/image?width=${enc(width)}`,
    { responseType: 'blob' }
  );
  return data;
}

/** Write and check the result. */
export async function applyRedaction(jobId, { output, deleteOriginal }) {
  const { data } = await apiClient.post(`${BASE}/${enc(jobId)}/_apply`, {
    output,
    deleteOriginal
  });
  return data;
}

function save(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Download the redacted file. */
export async function downloadRedactionResult(jobId, fileName) {
  try {
    const { data } = await apiClient.get(`${BASE}/${enc(jobId)}/result`, {
      responseType: 'blob',
      timeout: 0
    });
    save(data, fileName);
  } catch (error) {
    throw await withProblemBody(error);
  }
}

/** Download the label map; the server deletes it with this download. */
export async function downloadRedactionMapping(jobId, fileName) {
  try {
    const { data } = await apiClient.get(`${BASE}/${enc(jobId)}/mapping`, {
      responseType: 'blob',
      timeout: 0
    });
    save(data, fileName);
  } catch (error) {
    throw await withProblemBody(error);
  }
}

/** Delete a job with its files. */
export async function deleteRedaction(jobId) {
  await apiClient.delete(`${BASE}/${enc(jobId)}`);
}
