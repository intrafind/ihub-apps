// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Shapes of the iFinder project browser (concept `concepts/ifinder-project-browser/`,
 * implementation plan section 4.2), shared by the stored `ifinder-query` reference
 * and, later, the browser's request bodies, so a stored search can never hold
 * what the browser could not send.
 *
 * Only `filters` and `sort` exist yet: a saved search accepts them now
 * ("expand first") and uses them in a later release. A server rolled back to
 * this release still reads a saved search that a newer one stored.
 *
 * Every message below is iHub's own text: none repeats a value, a folder level
 * or a member name of the request (plan 4.4, S6a decision on `errors[].message`),
 * so a refused filter never lands in a response, a log line or a span.
 *
 * The filter compiler (`services/integrations/ifinder/filterCompiler.js`) runs
 * this schema again before it turns filters into iFinder query syntax.
 *
 * @module validators/ifinderBrowserSchema
 */
import { z } from 'zod';
import {
  IFINDER_DOCUMENT_ID_MAX_LENGTH,
  INVALID_IFINDER_DOCUMENT_ID_MESSAGE,
  isIFinderDocumentId
} from '../utils/ifinderDocumentId.js';

/**
 * A facet / field id: `creators.keyword`, `navigationTree`, `cust.region`.
 * Letters, digits, `_` and `.` only, so a field name can never carry query
 * syntax (`:`, `(`, `"`, whitespace, `-`, `*`).
 */
export const IFINDER_FIELD_PATTERN = /^[A-Za-z_][A-Za-z0-9_.]{0,99}$/;

/** A calendar day, `YYYY-MM-DD`. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Characters no filter value or folder level may hold (security review #11):
 * every control character (`\p{Cc}`: C0 with the U+001F iFinder joins folder
 * levels with, DEL, C1) and every format character (`\p{Cf}`: zero-width
 * characters, bidirectional overrides, the BOM), which can hide or reorder
 * what the value looks like on screen.
 */
const CONTROL = /[\p{Cc}\p{Cf}]/u;

/** Most filters in one list. */
export const MAX_FILTERS = 20;

/** Most values in one value filter. */
export const MAX_FILTER_VALUES = 50;

/** Longest filter value or folder level, in characters. */
export const MAX_FILTER_VALUE_LENGTH = 500;

/** Most levels of a folder filter (`node`). */
export const MAX_FOLDER_DEPTH = 32;

/** Longest serialized `filters` list, in UTF-8 bytes (what is stored and sent). */
export const MAX_FILTERS_JSON_BYTES = 8192;

/**
 * The `code` of an `errors[]` entry for a refused filter (plan 4.4,
 * backend.md 1.5). These are validation item codes, not registry codes of
 * `shared/apiErrors.js`; the response's `code` stays `VALIDATION_FAILED`.
 * The client knows `UNKNOWN_FACET`, `FACET_NOT_TREE` and
 * `UNSUPPORTED_CHARACTERS` (`VALIDATION_ITEM_CODES` of the S6a contract);
 * `FACET_KIND_MISMATCH` and `INVALID_FILTER` are read like any other code.
 */
export const IFINDER_FILTER_ISSUE_CODES = Object.freeze({
  /** The filter names a facet the search profile does not have. */
  UNKNOWN_FACET: 'UNKNOWN_FACET',
  /** A folder filter (`node`) on a facet that is not a folder tree. */
  FACET_NOT_TREE: 'FACET_NOT_TREE',
  /** Values on a facet that is not a terms facet, or a range on one that is not a date facet. */
  FACET_KIND_MISMATCH: 'FACET_KIND_MISMATCH',
  /** A value or folder level with a character no literal phrase may carry. */
  UNSUPPORTED_CHARACTERS: 'UNSUPPORTED_CHARACTERS',
  /** Anything else the filter schema refuses (shape, length, count, dates). */
  INVALID_FILTER: 'INVALID_FILTER'
});

/**
 * Whether a filter value or folder level holds a character iHub refuses to
 * put into an iFinder query: a control or format character (see `CONTROL`),
 * or half of a surrogate pair, which is no character at all and reaches
 * iFinder's Java side as an unpaired `char`.
 *
 * @param {string} value
 * @returns {boolean} `true` when the value must be refused.
 *
 * @example
 * hasUnsupportedCharacters('Verträge'); // false
 * hasUnsupportedCharacters('A\u001FB'); // true (U+001F joins folder levels)
 * hasUnsupportedCharacters('\uD800');   // true (lone surrogate)
 */
export function hasUnsupportedCharacters(value) {
  return CONTROL.test(value) || !value.isWellFormed();
}

/**
 * Whether a `YYYY-MM-DD` string names a day of the calendar (`2026-02-30` does not).
 *
 * @param {string} value
 * @returns {boolean}
 */
function isCalendarDay(value) {
  if (!DAY.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/**
 * The error of a strict object: a member the shape does not know is refused
 * without repeating its name (Zod's default message quotes it); every other
 * issue keeps Zod's default message, which names types and limits only.
 */
const strictObjectError = {
  error: issue =>
    issue.code === 'unrecognized_keys' ? 'A filter may not hold other members' : undefined
};

const daySchema = z.string().refine(isCalendarDay, 'Not a calendar day (YYYY-MM-DD)');

/** One facet value of a value filter. */
const valueSchema = z
  .string()
  .min(1)
  .max(MAX_FILTER_VALUE_LENGTH)
  .refine(value => !hasUnsupportedCharacters(value), {
    error: 'A filter value may not hold control characters',
    params: { code: IFINDER_FILTER_ISSUE_CODES.UNSUPPORTED_CHARACTERS }
  });

/** One folder level of a folder filter. */
const levelSchema = z
  .string()
  .min(1)
  .max(MAX_FILTER_VALUE_LENGTH)
  .refine(level => !hasUnsupportedCharacters(level), {
    error: 'A folder level may not hold control characters',
    params: { code: IFINDER_FILTER_ISSUE_CODES.UNSUPPORTED_CHARACTERS }
  });

const facetSchema = z.string().regex(IFINDER_FIELD_PATTERN, 'Not a field name');

/**
 * One filter: the values of a facet (optionally excluded), a folder node, or a
 * date range with at least one end.
 */
export const ifinderFilterSchema = z.union([
  z
    .object(
      {
        facet: facetSchema,
        values: z.array(valueSchema).min(1).max(MAX_FILTER_VALUES),
        exclude: z.boolean().optional()
      },
      strictObjectError
    )
    .strict(),
  z
    .object(
      {
        facet: facetSchema,
        node: z.array(levelSchema).min(1).max(MAX_FOLDER_DEPTH)
      },
      strictObjectError
    )
    .strict(),
  z
    .object(
      {
        facet: facetSchema,
        range: z
          .object(
            {
              from: daySchema.optional(),
              to: daySchema.optional()
            },
            strictObjectError
          )
          .strict()
          .refine(range => Boolean(range.from || range.to), 'A date range needs a start or an end')
          // Both ends are `YYYY-MM-DD`, so the strings compare as the days do.
          .refine(
            range => !range.from || !range.to || range.from <= range.to,
            'A date range may not end before it starts'
          )
      },
      strictObjectError
    )
    .strict()
]);

/**
 * At most {@link MAX_FILTERS} filters, at most {@link MAX_FILTERS_JSON_BYTES}
 * bytes serialized as UTF-8: a limit in characters let a list of multi-byte
 * values grow to three or four times the size.
 */
export const ifinderFiltersSchema = z
  .array(ifinderFilterSchema)
  .max(MAX_FILTERS)
  .refine(
    filters => Buffer.byteLength(JSON.stringify(filters), 'utf8') <= MAX_FILTERS_JSON_BYTES,
    'The filters are too long'
  );

/** The orders a search can be sorted in. */
export const ifinderSortSchema = z.enum(['relevance', '-modificationDate', 'modificationDate']);

/**
 * An iFinder document id after the one id rule (`utils/ifinderDocumentId.js`):
 * trimmed, then 1 to 1024 characters without whitespace, quotes, backslashes,
 * parentheses, `|` or control characters.
 */
export const ifinderDocumentIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(IFINDER_DOCUMENT_ID_MAX_LENGTH)
  .refine(isIFinderDocumentId, INVALID_IFINDER_DOCUMENT_ID_MESSAGE);
