// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { saveBlobAs } from '../../utils/externalNavigation';
import { apiClient } from '../client';

const PATH = '/services/documents/translations';
const of = (id, rest = '') => `${PATH}/${encodeURIComponent(id)}${rest}`;
/** Reading a large file, and writing it again before a download, takes its time. */
const FILE_TIMEOUT_MS = 180_000;
const LARGEST_PAGE = 500;

/** Upload a file. It is read, not translated yet. */
export async function uploadForTranslation(appId, file) {
  const form = new FormData();
  form.append('appId', appId);
  form.append('file', file);
  const { data } = await apiClient.post(PATH, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: FILE_TIMEOUT_MS
  });
  return data;
}

/** The caller's translations made in an app, the newest first. */
export async function fetchDocumentTranslations(appId, { signal } = {}) {
  const { data } = await apiClient.get(PATH, { params: { appId }, signal });
  return data.items;
}

export async function fetchTranslation(id, { signal } = {}) {
  const { data } = await apiClient.get(of(id), { signal });
  return data;
}

/** Translate, or go on after a stop. */
export async function startTranslation(id, { targetLanguage, sourceLanguage }) {
  const body = { targetLanguage, ...(sourceLanguage ? { sourceLanguage } : {}) };
  const { data } = await apiClient.post(of(id, '/_start'), body);
  return data;
}

export async function cancelTranslation(id) {
  const { data } = await apiClient.post(of(id, '/_cancel'));
  return data;
}

/** The same file as a new translation. */
export async function duplicateTranslation(id) {
  const { data } = await apiClient.post(of(id, '/_duplicate'), {}, { timeout: FILE_TIMEOUT_MS });
  return data;
}

export async function deleteTranslation(id) {
  await apiClient.delete(of(id));
}

/** Every text of a finished translation, in the order of the file. */
export async function fetchTranslationTexts(id, { signal } = {}) {
  const texts = [];
  let cursor = null;
  do {
    const params = { limit: LARGEST_PAGE, ...(cursor ? { cursor } : {}) };
    const { data } = await apiClient.get(of(id, '/segments'), { params, signal });
    texts.push(...data.items);
    cursor = data.nextCursor;
  } while (cursor);
  return texts;
}

/** A sheet of an Excel file as a table; its cells name the texts by id. */
export async function fetchTranslationSheet(id, part, { signal } = {}) {
  const { data } = await apiClient.get(of(id, `/sheets/${part}`), { signal });
  return data;
}

/** Change a text or mark it as checked. Returns the translation with its new counts. */
export async function changeTranslationText(id, textId, change) {
  const { data } = await apiClient.patch(of(id, `/segments/${textId}`), change);
  return data;
}

/** Download the translated file, with every change made until now. */
export async function downloadTranslation({ id, name, format, targetLanguage }) {
  const { data } = await apiClient.get(of(id, '/result'), {
    responseType: 'blob',
    timeout: FILE_TIMEOUT_MS
  });
  saveBlobAs(data, translatedName(name, format, targetLanguage));
}

/** `Plan.pptx` in German is `Plan.de.pptx`, as the server names it too. */
export function translatedName(name, format, targetLanguage) {
  const ending = `.${format}`;
  const base = name.toLowerCase().endsWith(ending) ? name.slice(0, -ending.length) : name;
  return `${base}.${targetLanguage}${ending}`;
}

/**
 * The original or the translated file as PDF, one page per slide.
 *
 * @param {string} id
 * @param {'original'|'translation'} side
 * @returns {Promise<ArrayBuffer>}
 */
export async function fetchTranslationPages(id, side, { signal } = {}) {
  const { data } = await apiClient.get(of(id, '/preview'), {
    params: { side },
    responseType: 'arraybuffer',
    timeout: FILE_TIMEOUT_MS,
    signal
  });
  return data;
}
