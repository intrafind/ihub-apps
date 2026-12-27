// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The closed lists of the redaction app (#4436), shared by the server and the
 * browser: what a finding can be, which engines look for findings, how a
 * result is written, and which files are taken.
 *
 * @module shared/redaction/kinds
 */

/**
 * What a finding can be. Also the i18n key suffix `redaction.kinds.<kind>`.
 * `custom` carries the admin's label (a word list or an own pattern); `other`
 * is what has no kind of its own (an installation's key). `picture` is a
 * picture of a Word file (Q4): listed, and replaced by a grey box when ticked.
 */
export const REDACTION_KINDS = Object.freeze([
  'name',
  'email',
  'phone',
  'iban',
  'creditCard',
  'taxId',
  'address',
  'organisation',
  'dateOfBirth',
  'custom',
  'picture',
  'other'
]);

/** The engines that look for findings. Slice 1 runs `patterns`. */
export const REDACTION_ENGINES = Object.freeze(['patterns', 'entities', 'llm']);

/** How a result is written: values blacked out, or replaced by labels such as `[NAME_1]`. */
export const REDACTION_OUTPUTS = Object.freeze(['blackOut', 'labels']);

/** What stands in for a value in a text result when it is blacked out (Q5: fixed length). */
export const BLACK_OUT_TEXT = '██████';

/**
 * The state of a job. `uploaded → analysing → review → applying → ready`; any
 * step can end in `failed`.
 */
export const REDACTION_JOB_STATES = Object.freeze([
  'analysing',
  'review',
  'applying',
  'ready',
  'failed'
]);

/** The formats a job can have. */
export const REDACTION_FORMATS = Object.freeze(['text', 'pdf', 'docx']);

/** File name endings a text job takes. */
export const TEXT_EXTENSIONS = Object.freeze(['.txt', '.md', '.csv']);

/** File name endings a PDF job takes. */
export const PDF_EXTENSIONS = Object.freeze(['.pdf']);

/** File name endings a Word job takes. */
export const DOCX_EXTENSIONS = Object.freeze(['.docx']);

/** Every file name ending the app takes, as the upload offers them. */
export const ACCEPTED_EXTENSIONS = Object.freeze([
  ...PDF_EXTENSIONS,
  ...DOCX_EXTENSIONS,
  ...TEXT_EXTENSIONS
]);

/** What the guardrail pattern kinds become in a redaction. */
const FROM_GUARDRAIL_KIND = Object.freeze({
  email: 'email',
  phone: 'phone',
  iban: 'iban',
  creditCard: 'creditCard',
  deTaxId: 'taxId',
  name: 'name',
  address: 'address',
  organisation: 'organisation',
  dateOfBirth: 'dateOfBirth',
  word: 'custom',
  custom: 'custom'
});

/**
 * The redaction kind of a guardrail finding kind; `other` for what has none
 * (keys and secrets are redacted too, under "other").
 *
 * @param {string} kind
 * @returns {string}
 */
export function redactionKindOf(kind) {
  return Object.hasOwn(FROM_GUARDRAIL_KIND, kind) ? FROM_GUARDRAIL_KIND[kind] : 'other';
}

/**
 * The label prefix of a kind in a labelled result: `name` → `NAME`,
 * `creditCard` → `CREDIT_CARD`, `custom` → the admin's label in capitals.
 *
 * @param {string} kind
 * @param {string|null} [label]
 * @returns {string}
 */
export function labelPrefixOf(kind, label = null) {
  const source = kind === 'custom' && label ? label : kind;
  const words = String(source)
    .slice(0, 64)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  const prefix = words.join('_').toUpperCase().slice(0, 24);
  return prefix || 'OTHER';
}
