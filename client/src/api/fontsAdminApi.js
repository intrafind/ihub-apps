// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { makeAdminApiCall } from './adminApi.js';

/** Admin API for the uploaded fonts (`server/routes/admin/fonts.js`). */

const BASE = '/admin/fonts';

/**
 * @returns {Promise<Array<{ id: string, family: string, style: string, postscriptName: string,
 *   weight: number, isBold: boolean, isItalic: boolean, size: number }>>}
 */
export async function fetchFonts() {
  const response = await makeAdminApiCall(BASE);
  return Array.isArray(response.data?.items) ? response.data.items : [];
}

/** @param {File} file - A .ttf or .otf file. */
export async function uploadFont(file) {
  const form = new FormData();
  form.append('file', file);
  const response = await makeAdminApiCall(BASE, { method: 'POST', body: form });
  return response.data;
}

/** @param {string} id */
export async function deleteFont(id) {
  await makeAdminApiCall(`${BASE}/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
