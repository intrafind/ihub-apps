// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { FOLDER_LEVELS_SHOWN, PATH_LEVELS_SHOWN } from './config';

/**
 * Small formatting helpers of the iFinder browser. Everything they return is
 * plain text that React escapes; none of them builds markup.
 *
 * @module features/ifinder-browser/format
 */

/** Units of {@link formatBytes}, in steps of 1024. */
const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/**
 * A file size as people read it: `626424` → `612 KB`, `1317136` → `1.3 MB`
 * (German: `1,3 MB`).
 *
 * @param {number|null} bytes
 * @param {string} [locale]
 * @returns {string} `''` for a missing size.
 */
export function formatBytes(bytes, locale) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 10 ? 0 : 1;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value);
  return `${number} ${BYTE_UNITS[unit]}`;
}

/** The options of {@link formatDate} when the caller gives none. */
const DEFAULT_DATE_OPTIONS = Object.freeze({ dateStyle: 'medium' });

/**
 * A date of an ISO timestamp in the reader's language (`14.03.2024`,
 * `3/14/2024`); `''` when it does not parse.
 *
 * @param {string|null} iso
 * @param {string} [locale]
 * @param {Intl.DateTimeFormatOptions} [options] - Defaults to `{ dateStyle: 'medium' }`.
 * @returns {string}
 */
export function formatDate(iso, locale, options = DEFAULT_DATE_OPTIONS) {
  if (typeof iso !== 'string') return '';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(locale, options).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/**
 * The name a hit or a selected entry is shown with: its title, else its file
 * name, else the "Untitled document" text. **Never its document id**: an entry
 * that came back without a title (`normalizeHit` blanks a hit whose access is
 * not granted) must not be named by the id either, in text, `aria-label` or
 * `title`.
 *
 * @param {{title?: string, fileName?: string|null}} hit
 * @param {(key: string) => string} t
 * @returns {string}
 */
export function displayTitleOf(hit, t) {
  if (typeof hit?.title === 'string' && hit.title.trim()) return hit.title;
  if (typeof hit?.fileName === 'string' && hit.fileName.trim()) return hit.fileName;
  return t('ifinderBrowser.results.untitled');
}

/**
 * The last {@link PATH_LEVELS_SHOWN} folder levels of a hit, outermost first.
 *
 * @param {string[]} path
 * @returns {string[]}
 */
export function shortPathOf(path) {
  return Array.isArray(path) ? path.slice(-PATH_LEVELS_SHOWN) : [];
}

/** What a middle-truncated folder path shows in place of the levels it leaves out. */
export const PATH_GAP = '…';

/** Between two folder levels of a path as text. Display only: the server gets levels as a list. */
export const PATH_SEPARATOR = ' › ';

/**
 * A folder path as one line of text, cut in the middle when it is long: up to
 * {@link FOLDER_LEVELS_SHOWN} levels as they are, a longer path as its first
 * level, "…" and its last level (UI document, risk 6: "source › … › folder").
 * For display only; the full path belongs in the accessible name and the
 * tooltip.
 *
 * @param {string[]} levels - Outermost first.
 * @returns {string}
 *
 * @example
 * middleTruncatedPath(['SharePoint', 'Einkauf']); // 'SharePoint › Einkauf'
 * middleTruncatedPath(['SharePoint', 'Einkauf', 'Verträge', '2025']); // 'SharePoint › … › 2025'
 */
export function middleTruncatedPath(levels) {
  if (!Array.isArray(levels)) return '';
  if (levels.length <= FOLDER_LEVELS_SHOWN) return levels.join(PATH_SEPARATOR);
  return [levels[0], PATH_GAP, levels[levels.length - 1]].join(PATH_SEPARATOR);
}

/**
 * The plain text of a snippet's segments, for a passage handed to the document
 * preview (which highlights it in the document text).
 *
 * @param {import('./contract').IFinderSnippetSegment[]} segments
 * @returns {string}
 */
export function snippetTextOf(segments) {
  return Array.isArray(segments) ? segments.map(segment => segment.text).join('') : '';
}
