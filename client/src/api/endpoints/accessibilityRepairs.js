// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { filenameFromContentDisposition, saveBlobAs } from '../../utils/externalNavigation';
import { apiClient } from '../client';

const PATH = '/services/documents/accessibility-repairs';
const of = (id, rest = '') => `${PATH}/${encodeURIComponent(id)}${rest}`;
const fileOf = (id, fileId, rest = '') => of(id, `/files/${encodeURIComponent(fileId)}${rest}`);
/** Reading a large file, and writing it again before a download, takes its time. */
const FILE_TIMEOUT_MS = 600_000;
/** The most files the server lists at once. */
const FILES_PER_PAGE = 200;

/**
 * Upload PDF files or ZIP archives. The repair starts at once.
 *
 * @param {Object} params
 * @param {File[]} params.files
 * @param {string} params.appId
 * @param {string} [params.language] - Without it each file says it itself.
 * @param {boolean} params.describePictures
 * @param {boolean} params.reviewPages - A model looks at how each page is read.
 * @param {(percent: number) => void} [params.onProgress] - Of the upload.
 */
export async function createRepair({
  files,
  appId,
  language,
  describePictures,
  reviewPages,
  onProgress
}) {
  const form = new FormData();
  // The fields first: the server reads them before it takes the files.
  form.append('appId', appId);
  if (language) form.append('language', language);
  form.append('describePictures', String(describePictures));
  form.append('reviewPages', String(reviewPages));
  for (const file of files) form.append('files', file);
  const { data } = await apiClient.post(PATH, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
    // A large archive over a slow line: the server has its own limits.
    timeout: 0,
    onUploadProgress: ({ loaded, total }) =>
      total && onProgress?.(Math.floor((100 * loaded) / total))
  });
  return data;
}

/** The caller's repairs, the newest first. */
export async function fetchRepairs({ signal } = {}) {
  const { data } = await apiClient.get(PATH, { params: { limit: 100 }, signal });
  return data.items;
}

export async function fetchRepair(id, { signal } = {}) {
  const { data } = await apiClient.get(of(id), { signal });
  return data;
}

export async function cancelRepair(id) {
  const { data } = await apiClient.post(of(id, '/_cancel'));
  return data;
}

/** Go on after a stop, or try the files again that failed. */
export async function resumeRepair(id) {
  const { data } = await apiClient.post(of(id, '/_resume'));
  return data;
}

export async function deleteRepair(id) {
  await apiClient.delete(of(id));
}

/**
 * The first files of a repair.
 *
 * @param {string} id
 * @param {Object} options
 * @param {string} [options.status] - Only files in this state.
 * @param {number} options.count - How many at most.
 * @returns {Promise<{ files: Object[], hasMore: boolean }>}
 */
export async function fetchRepairFiles(id, { status, count, signal }) {
  const files = [];
  let cursor = null;
  do {
    const params = {
      limit: Math.min(FILES_PER_PAGE, count - files.length),
      ...(status ? { status } : {}),
      ...(cursor ? { cursor } : {})
    };
    const { data } = await apiClient.get(of(id, '/files'), { params, signal });
    files.push(...data.items);
    cursor = data.nextCursor;
  } while (cursor && files.length < count);
  return { files, hasMore: Boolean(cursor) };
}

/** A file with its pictures, its open pages and what the automatic check found. */
export async function fetchRepairedFile(id, fileId, { signal } = {}) {
  const { data } = await apiClient.get(fileOf(id, fileId), { signal });
  return data;
}

/** Change the title, the language, words for pictures, or which pages were looked at. */
export async function changeRepairedFile(id, fileId, change) {
  const { data } = await apiClient.patch(fileOf(id, fileId), change);
  return data;
}

/**
 * How a page is read, block by block, to correct it. Waits until the copy has the last changes.
 *
 * @returns {Promise<{ page: Object, version: string }>} `version`: for `correctRepairedPage`.
 */
export async function fetchRepairedPage(id, fileId, page, { signal } = {}) {
  const { data, headers } = await apiClient.get(fileOf(id, fileId, `/pages/${page}`), {
    timeout: FILE_TIMEOUT_MS,
    signal
  });
  return { page: data, version: headers.etag };
}

/** Correct how a page is read; refused when somebody else corrected the file since `version`. */
export async function correctRepairedPage(id, fileId, page, correction, version) {
  const { data } = await apiClient.post(fileOf(id, fileId, `/pages/${page}/_correct`), correction, {
    headers: { 'If-Match': version }
  });
  return data;
}

/** What a screen reader says on a page, in its order. */
export async function fetchReadingList(id, fileId, page, { signal } = {}) {
  const entries = [];
  let cursor = null;
  do {
    const { data } = await apiClient.get(fileOf(id, fileId, '/reading-list'), {
      // `page` is a page of the PDF.
      params: { page, limit: 1000, ...(cursor ? { cursor } : {}) },
      timeout: FILE_TIMEOUT_MS,
      signal
    });
    entries.push(...data.items);
    cursor = data.nextCursor;
  } while (cursor);
  return entries;
}

/**
 * One side of a file as PDF, for `usePages`.
 *
 * @param {string} key - `<repair>/<file>`
 * @param {'original'|'result'} side
 * @returns {Promise<ArrayBuffer>}
 */
export async function fetchRepairPages(key, side, { signal } = {}) {
  const [id, fileId] = key.split('/');
  const { data } = await apiClient.get(fileOf(id, fileId, `/${side}`), {
    responseType: 'arraybuffer',
    timeout: FILE_TIMEOUT_MS,
    signal
  });
  return data;
}

async function download(url, fallbackName, params) {
  const { data, headers } = await apiClient.get(url, {
    params,
    responseType: 'blob',
    timeout: 0
  });
  saveBlobAs(
    data,
    filenameFromContentDisposition(headers?.['content-disposition']) || fallbackName
  );
}

export const downloadRepairedFile = (id, fileId) =>
  download(fileOf(id, fileId, '/result'), 'document.repaired.pdf');

/** Every file at its old place in a ZIP archive, with the report. */
export const downloadArchive = (id, language) =>
  download(of(id, '/archive'), 'repaired.zip', { language });

export const downloadReport = (id, language) =>
  download(of(id, '/report'), 'report.csv', { format: 'csv', language });
