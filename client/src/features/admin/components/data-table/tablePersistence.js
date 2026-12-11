// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where a DataTable with a `persistKey` keeps its paging between visits.
 *
 * - The page size is a preference: it is kept in `localStorage`, so it survives
 *   opening a row, a reload and a new browser session.
 * - The page belongs to one look at the list: it is kept in `sessionStorage`
 *   together with the URL query it was shown for, and is only restored while
 *   that query (the list's filters and sort) is still the same.
 *
 * Storage can be unavailable (private mode, blocked by policy, quota); every
 * access is guarded and falls back to the defaults.
 */

const PREFIX = 'ihub.dataTable.';

function storage(kind) {
  try {
    return typeof window !== 'undefined' ? window[kind] : null;
  } catch {
    return null;
  }
}

function read(kind, key) {
  try {
    return storage(kind)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(kind, key, value) {
  try {
    storage(kind)?.setItem(key, value);
  } catch {
    // Storage full or blocked: paging simply is not kept.
  }
}

export const pageSizeStorageKey = persistKey => `${PREFIX}${persistKey}.pageSize`;
export const pageStorageKey = persistKey => `${PREFIX}${persistKey}.page`;

/** The saved page size, if it is one of `options`; otherwise `null`. */
export function readPageSize(persistKey, options) {
  if (!persistKey) return null;
  const value = Number.parseInt(read('localStorage', pageSizeStorageKey(persistKey)), 10);
  return Array.isArray(options) && options.includes(value) ? value : null;
}

export function writePageSize(persistKey, pageSize) {
  if (!persistKey) return;
  write('localStorage', pageSizeStorageKey(persistKey), String(pageSize));
}

/** The saved page, if it was saved for the same URL query; otherwise `null`. */
export function readPage(persistKey, search) {
  if (!persistKey) return null;
  try {
    const saved = JSON.parse(read('sessionStorage', pageStorageKey(persistKey)) || 'null');
    if (!saved || saved.search !== search) return null;
    const page = Number(saved.page);
    return Number.isInteger(page) && page >= 1 ? page : null;
  } catch {
    return null;
  }
}

export function writePage(persistKey, page, search) {
  if (!persistKey) return;
  write('sessionStorage', pageStorageKey(persistKey), JSON.stringify({ page, search }));
}

/** The URL query the list is shown with, as `location.search` gives it. */
export function currentSearch() {
  try {
    return typeof window !== 'undefined' ? window.location.search : '';
  } catch {
    return '';
  }
}
