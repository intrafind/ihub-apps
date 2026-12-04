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
 * @module validators/ifinderBrowserSchema
 */
import { z } from 'zod';
import {
  IFINDER_DOCUMENT_ID_MAX_LENGTH,
  INVALID_IFINDER_DOCUMENT_ID_MESSAGE,
  isIFinderDocumentId
} from '../utils/ifinderDocumentId.js';

/** A facet / field id: `creators.keyword`, `navigationTree`, `cust.region`. */
const FIELD = /^[A-Za-z_][A-Za-z0-9_.]{0,99}$/;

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

/** Longest serialized `filters` list, in UTF-8 bytes (what is stored and sent). */
export const MAX_FILTERS_JSON_BYTES = 8192;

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

const daySchema = z.string().refine(isCalendarDay, 'Not a calendar day (YYYY-MM-DD)');

/** One facet value of a value filter. */
const valueSchema = z
  .string()
  .min(1)
  .max(500)
  .refine(value => !CONTROL.test(value), 'A filter value may not hold control characters');

/** One folder level of a folder filter. */
const levelSchema = z
  .string()
  .min(1)
  .max(500)
  .refine(level => !CONTROL.test(level), 'A folder level may not hold control characters');

const facetSchema = z.string().regex(FIELD, 'Not a field name');

/**
 * One filter: the values of a facet (optionally excluded), a folder node, or a
 * date range with at least one end.
 */
export const ifinderFilterSchema = z.union([
  z
    .object({
      facet: facetSchema,
      values: z.array(valueSchema).min(1).max(50),
      exclude: z.boolean().optional()
    })
    .strict(),
  z
    .object({
      facet: facetSchema,
      node: z.array(levelSchema).min(1).max(32)
    })
    .strict(),
  z
    .object({
      facet: facetSchema,
      range: z
        .object({
          from: daySchema.optional(),
          to: daySchema.optional()
        })
        .strict()
        .refine(range => Boolean(range.from || range.to), 'A date range needs a start or an end')
        // Both ends are `YYYY-MM-DD`, so the strings compare as the days do.
        .refine(
          range => !range.from || !range.to || range.from <= range.to,
          'A date range may not end before it starts'
        )
    })
    .strict()
]);

/**
 * At most 20 filters, at most {@link MAX_FILTERS_JSON_BYTES} bytes serialized
 * as UTF-8: a limit in characters let a list of multi-byte values grow to
 * three or four times the size.
 */
export const ifinderFiltersSchema = z
  .array(ifinderFilterSchema)
  .max(20)
  .refine(
    filters => Buffer.byteLength(JSON.stringify(filters), 'utf8') <= MAX_FILTERS_JSON_BYTES,
    'The filters are too long'
  );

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
