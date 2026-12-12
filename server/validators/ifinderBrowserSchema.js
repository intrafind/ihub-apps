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
 * Characters no filter value or folder level may hold (security review #11,
 * S3a security review H2): every control character (`\p{Cc}`: C0 with the
 * U+001F iFinder joins folder levels with, DEL, C1), every format character
 * (`\p{Cf}`: zero-width characters, bidirectional overrides, the BOM), every
 * default-ignorable code point (variation selectors such as U+FE0F, the
 * combining grapheme joiner U+034F, the Hangul fillers U+115F, U+1160, U+3164,
 * U+FFA0), the Braille blank U+2800, and half of a surrogate pair (`\p{Cs}`
 * matches only a lone half under the `u` flag), which is no character at all
 * and reaches iFinder's Java side as an unpaired `char`. Each of them can hide
 * or reorder what the value looks like on screen.
 */
const UNSUPPORTED_CHARACTER = /[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800]/u;

/** Most filters in one list. */
const IFINDER_MAX_FILTERS = 20;

/** Most values in one value filter. */
const IFINDER_MAX_FILTER_VALUES = 50;

/** Longest filter value or folder level, in characters. */
const IFINDER_MAX_FILTER_VALUE_LENGTH = 500;

/** Most levels of a folder filter (`node`). */
const IFINDER_MAX_FOLDER_DEPTH = 32;

/** Longest serialized `filters` list, in UTF-8 bytes (what is stored and sent). */
export const MAX_FILTERS_JSON_BYTES = 8192;

/**
 * The `code` of an `errors[]` entry for a refused filter or sort order that
 * iHub sets itself (plan 4.4, backend.md 1.5). These are validation item
 * codes, not registry codes of `shared/apiErrors.js`; the response's `code`
 * stays `VALIDATION_FAILED`. Any other refusal of the schema carries Zod's own
 * issue code (`invalid_type`, `too_big`, `unrecognized_keys`, `custom`, …),
 * as every other route's validation error does (`utils/errorResponse.js`,
 * `classifyZod`). The client knows all five codes below, `UNKNOWN_FACET`,
 * `FACET_NOT_TREE`, `FACET_KIND_MISMATCH`, `UNSUPPORTED_CHARACTERS` and
 * `INVALID_SORT`, plus `QUERY_SYNTAX` (`VALIDATION_ITEM_CODES` of the S6a
 * contract).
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
  /** A sort order the browser does not offer. */
  INVALID_SORT: 'INVALID_SORT'
});

/**
 * Whether a filter value or folder level holds a character iHub refuses to
 * put into an iFinder query (see `UNSUPPORTED_CHARACTER`).
 *
 * @param {string} value
 * @returns {boolean} `true` when the value must be refused.
 *
 * @example
 * hasUnsupportedCharacters('Verträge'); // false
 * hasUnsupportedCharacters('A\u001FB'); // true (U+001F joins folder levels)
 * hasUnsupportedCharacters('\uD800');   // true (lone surrogate)
 * hasUnsupportedCharacters('\u2764\uFE0F'); // true (a variation selector)
 */
function hasUnsupportedCharacters(value) {
  return UNSUPPORTED_CHARACTER.test(value);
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
  // `Date.UTC` reads the years 0 to 99 as 1900 to 1999; `setUTCFullYear` does not.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/**
 * A strict object whose refusal of an unknown member does not repeat the
 * member's name (Zod's default message quotes it, and a message reaches the
 * response and the logs). Every other issue keeps Zod's default message,
 * which names types and limits only. Use it for every iFinder browser shape
 * and stored ref, so that no request can make iHub write its own text back.
 *
 * @param {import('zod').ZodRawShape} shape
 * @param {string} [message] - The message of an unknown member; never a member name.
 * @returns {import('zod').ZodObject}
 *
 * @example
 * strictObject({ query: z.string() }).safeParse({ query: 'x', SECRET: 1 });
 * // → issue { code: 'unrecognized_keys', path: [], message: 'This object may not hold other members' }
 */
export function strictObject(shape, message = 'This object may not hold other members') {
  return z.strictObject(shape, {
    error: issue => (issue.code === 'unrecognized_keys' ? message : undefined)
  });
}

/** The message of an unknown member in a filter. */
const FILTER_MEMBERS_MESSAGE = 'A filter may not hold other members';

const daySchema = z.string().refine(isCalendarDay, 'Not a calendar day (YYYY-MM-DD)');

/** One facet value of a value filter. */
const valueSchema = z
  .string()
  .min(1)
  .max(IFINDER_MAX_FILTER_VALUE_LENGTH)
  .refine(value => !hasUnsupportedCharacters(value), {
    error: 'A filter value may not hold characters that cannot be searched for',
    params: { code: IFINDER_FILTER_ISSUE_CODES.UNSUPPORTED_CHARACTERS }
  });

/** One folder level of a folder filter. */
const levelSchema = z
  .string()
  .min(1)
  .max(IFINDER_MAX_FILTER_VALUE_LENGTH)
  .refine(level => !hasUnsupportedCharacters(level), {
    error: 'A folder level may not hold characters that cannot be searched for',
    params: { code: IFINDER_FILTER_ISSUE_CODES.UNSUPPORTED_CHARACTERS }
  });

const facetSchema = z.string().regex(IFINDER_FIELD_PATTERN, 'Not a field name');

/**
 * One filter: the values of a facet (optionally excluded), a folder node, or a
 * date range with at least one end.
 */
export const ifinderFilterSchema = z.union([
  strictObject(
    {
      facet: facetSchema,
      values: z.array(valueSchema).min(1).max(IFINDER_MAX_FILTER_VALUES),
      exclude: z.boolean().optional()
    },
    FILTER_MEMBERS_MESSAGE
  ),
  strictObject(
    {
      facet: facetSchema,
      node: z.array(levelSchema).min(1).max(IFINDER_MAX_FOLDER_DEPTH)
    },
    FILTER_MEMBERS_MESSAGE
  ),
  strictObject(
    {
      facet: facetSchema,
      range: strictObject(
        {
          from: daySchema.optional(),
          to: daySchema.optional()
        },
        FILTER_MEMBERS_MESSAGE
      )
        .refine(range => Boolean(range.from || range.to), 'A date range needs a start or an end')
        // Both ends are `YYYY-MM-DD`, so the strings compare as the days do.
        .refine(
          range => !range.from || !range.to || range.from <= range.to,
          'A date range may not end before it starts'
        )
    },
    FILTER_MEMBERS_MESSAGE
  )
]);

/** The message of a `filters` list over {@link MAX_FILTERS_JSON_BYTES}. */
export const FILTERS_TOO_LONG_MESSAGE = 'The filters are too long';

/**
 * Whether a `filters` list fits in {@link MAX_FILTERS_JSON_BYTES} bytes
 * serialized as UTF-8: a limit in characters let a list of multi-byte values
 * grow to three or four times the size.
 *
 * @param {unknown[]} filters
 * @returns {boolean}
 */
export function filtersFitInBytes(filters) {
  return Buffer.byteLength(JSON.stringify(filters), 'utf8') <= MAX_FILTERS_JSON_BYTES;
}

/**
 * The checks of a `filters` list as a whole, without its entries: a list, at
 * most `IFINDER_MAX_FILTERS` (20) entries. The filter compiler runs this and
 * then {@link ifinderFilterSchema} on each entry, so that it can report the
 * issues of every entry at once; the byte limit is checked by
 * {@link filtersFitInBytes}.
 */
export const ifinderFilterListSchema = z.array(z.unknown()).max(IFINDER_MAX_FILTERS);

/**
 * At most 20 filters, at most {@link MAX_FILTERS_JSON_BYTES} bytes serialized
 * as UTF-8. The schema of a stored `ifinder-query` ref and of a request body.
 */
export const ifinderFiltersSchema = z
  .array(ifinderFilterSchema)
  .max(IFINDER_MAX_FILTERS)
  .refine(filtersFitInBytes, FILTERS_TOO_LONG_MESSAGE);

/** The orders a search can be sorted in. */
export const ifinderSortSchema = z.enum(['relevance', '-modificationDate', 'modificationDate']);

/**
 * An iFinder document id after the one id rule (`utils/ifinderDocumentId.js`):
 * 1 to 1024 characters, not spaces only, without control, line-separator or
 * format characters or lone surrogates, not `.` or `..`. Not trimmed: ids may
 * hold spaces, and an id with a space cut off names another document; an id
 * of spaces only is refused instead. Query syntax in an id is allowed; it is
 * quoted and escaped where the id goes into a query.
 */
export const ifinderDocumentIdSchema = z
  .string()
  .min(1)
  .max(IFINDER_DOCUMENT_ID_MAX_LENGTH)
  .refine(value => value.trim() !== '', INVALID_IFINDER_DOCUMENT_ID_MESSAGE)
  .refine(isIFinderDocumentId, INVALID_IFINDER_DOCUMENT_ID_MESSAGE);
