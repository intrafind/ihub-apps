// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the server and the browser both know about a PDF accessibility repair:
 * its states and those of its files.
 *
 * @module shared/pdfAccessibility/repair
 */

export const PDF_ACCESSIBILITY_FEATURE = 'pdfAccessibility';

/** The states of a repair: one upload with all its files. */
export const REPAIR_STATUSES = Object.freeze(['queued', 'running', 'done', 'failed', 'cancelled']);

/** Whether the server works on it, or will soon. */
export const isActiveRepair = status => status === 'queued' || status === 'running';

/**
 * The states of a file. `needsPerson`: repaired, and somebody has to look at
 * pages. `refused`: it cannot be repaired as it is, for example because it is
 * signed. `skipped`: no PDF; it is handed back as it came.
 */
export const FILE_STATUSES = Object.freeze([
  'waiting',
  'running',
  'done',
  'needsPerson',
  'refused',
  'failed',
  'skipped'
]);

/** Whether there is a repaired copy. */
export const isRepaired = status => status === 'done' || status === 'needsPerson';

/** Why a file has no repaired copy. The first ones are `REFUSALS` of the engine. */
export const FILE_REASONS = Object.freeze([
  'not-a-pdf',
  'damaged',
  'password',
  'signed',
  'dynamic-form',
  'too-large',
  'too-many-pages',
  'timed-out',
  'crashed',
  // Of a file in an archive that is no PDF.
  'other-type',
  'nested-archive',
  'unsafe-name'
]);

/** What the automatic check of the finished file (veraPDF) said. */
export const CHECK_STATES = Object.freeze(['passed', 'failed', 'notChecked', 'unavailable']);

/** What somebody has to look at, as text for people: `pdfAccessibility.reasons.<code>`. */
export const PAGE_REASONS = Object.freeze([
  'unsure-order',
  'unsure-table',
  'unsure-heading',
  'scanned',
  'read-from-scan',
  'outlined-text',
  'silent-text',
  'unseen-text',
  'unsure-numbers',
  'picture-text',
  'form-label',
  'link-text',
  'unreadable-text',
  'looks-different',
  'not-looked-at'
]);

export const LANGUAGE_TAG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/;

/**
 * The longest description of a picture: room for an organisation chart with a hundred boxes. A text
 * in a PDF/A file can have 32,767 bytes, which are about 16,000 characters.
 */
export const MAX_ALT_LENGTH = 12000;
export const MAX_TITLE_LENGTH = 500;
