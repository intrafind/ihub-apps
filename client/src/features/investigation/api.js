// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../../api/client';
import { filenameFromContentDisposition, saveBlobAs } from '../../utils/externalNavigation';

/**
 * The cases of the signed-in person (`/api/investigations`, `server/routes/investigations.js`).
 * A failed call rejects with the axios error; `errorCodeOf` names it.
 */

// Reading scans and fetching documents from iFinder take longer than an ordinary request.
const FILE_TIMEOUT_MS = 600_000;
const PATH = '/investigations';
const of = (id, suffix = '') => `${PATH}/${encodeURIComponent(id)}${suffix}`;
const dataOf = async request => (await request).data;

/** @returns {Promise<{ items: Object[], nextCursor: string|null }>} */
export const fetchInvestigations = ({ cursor } = {}) =>
  dataOf(apiClient.get(PATH, { params: cursor ? { cursor } : {} }));

/** @param {{ title: string, reference: string, language: 'de'|'en' }} info */
export const createInvestigation = info => dataOf(apiClient.post(PATH, info));

export const fetchInvestigation = id => dataOf(apiClient.get(of(id)));

export const deleteInvestigation = id => dataOf(apiClient.delete(of(id)));

async function allDocuments(id, params) {
  const items = [];
  let cursor;
  do {
    const page = await dataOf(
      apiClient.get(of(id, '/documents'), {
        params: { ...params, limit: 200, ...(cursor ? { cursor } : {}) },
        timeout: FILE_TIMEOUT_MS
      })
    );
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

/** Every document with the text of its pages: many megabytes for a large case. */
export const fetchCaseDocuments = id => allDocuments(id);

/** Every document without the text of its pages. */
export const fetchCaseDocumentList = id => allDocuments(id, { fields: 'summary' });

/** @returns {Promise<{ items: Object[], skipped: Array<{ name: string, code: string }> }>} */
export function uploadCaseFile(id, file) {
  const form = new FormData();
  form.append('files', file);
  return dataOf(
    apiClient.post(of(id, '/documents'), form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: FILE_TIMEOUT_MS
    })
  );
}

/** @param {{ query: string, searchProfile?: string }} request */
export const importFromIFinder = (id, request) =>
  dataOf(
    apiClient.post(of(id, '/documents/_import-ifinder'), request, { timeout: FILE_TIMEOUT_MS })
  );

export const removeCaseDocument = (id, documentId) =>
  dataOf(apiClient.delete(of(id, `/documents/${encodeURIComponent(documentId)}`)));

export const runInvestigation = (id, modelId) =>
  dataOf(apiClient.post(of(id, '/_run'), { modelId }));

export const stopInvestigation = id => dataOf(apiClient.post(of(id, '/_stop')));

export const fetchResult = id =>
  dataOf(apiClient.get(of(id, '/result'), { timeout: FILE_TIMEOUT_MS }));

export const fetchReview = id => dataOf(apiClient.get(of(id, '/review')));

/** @returns {Promise<{ revision: number, review: Object }>} */
export const saveReview = (id, { revision, review }) =>
  dataOf(apiClient.put(of(id, '/review'), { revision, review }));

/**
 * Download the reviewed report as the server has it: save the review first.
 *
 * @returns {Promise<boolean>} Whether the browser could save the file
 */
export async function downloadReport(id) {
  try {
    const { data, headers } = await apiClient.post(
      of(id, '/_export'),
      {},
      { responseType: 'blob', timeout: FILE_TIMEOUT_MS }
    );
    const name = filenameFromContentDisposition(headers?.['content-disposition']);
    return saveBlobAs(data, name || 'report.docx');
  } catch (error) {
    // The problem body of a failed download arrives as a Blob too.
    if (error?.response?.data instanceof Blob) {
      const text = await error.response.data.text();
      try {
        error.response.data = JSON.parse(text);
      } catch {
        error.response.data = null;
      }
    }
    throw error;
  }
}

/** The registry code of a failed call (`shared/apiErrors.js`), or undefined. */
export const errorCodeOf = error => error?.response?.data?.code;
