// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Shapes of the iFinder project browser (concept `concepts/ifinder-project-browser/`,
 * implementation plan section 4.2), shared by the stored `ifinder-query` reference
 * and, later, the browser's request bodies, so a stored search can never hold
 * what the browser could not send.
 *
 * A saved search accepts `filters` and `sort` ("expand first") and uses them
 * in a later release; a server rolled back to that release still reads a
 * saved search that a newer one stored. The same module holds the `profileId`
 * rule of the browser routes (E2's path, E3's and E4's body), E3's request
 * body ({@link ifinderSearchBodySchema}) and E4's
 * ({@link ifinderFacetValuesBodySchema}), so the facet ids E2 offers and the
 * ids E3 and E4 accept follow one rule ({@link IFINDER_FIELD_PATTERN}).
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
import { ServiceError } from '../utils/ServiceError.js';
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
export const IFINDER_MAX_FILTER_VALUES = 50;

/**
 * Most fields outside the search profile's own facets that the filters of one
 * request may name: the "+ Add filter" fields of iFinder's field list (plan
 * S14, E8). The profile's own facets do not count.
 */
export const IFINDER_MAX_ADDED_FIELDS = 5;

/** Longest filter value or folder level, in characters (code points, as Zod counts them). */
export const IFINDER_MAX_FILTER_VALUE_LENGTH = 500;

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
 * `classifyZod`). The client knows all seven codes below, `UNKNOWN_FACET`,
 * `FACET_NOT_TREE`, `FACET_KIND_MISMATCH`, `UNSUPPORTED_CHARACTERS`,
 * `INVALID_SORT`, `NOT_WITH_DOCUMENT_IDS` (the selection restore, S3b
 * follow-up) and `TOO_MANY_ADDED_FIELDS` (S14), plus `QUERY_SYNTAX`
 * (`VALIDATION_ITEM_CODES` of the S6a contract).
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
  INVALID_SORT: 'INVALID_SORT',
  /**
   * A member a restore does not take: `q` with text, `filters`, `sort` or a
   * `cursor` next to `documentIds` (a restore is a lookup, not a search).
   */
  NOT_WITH_DOCUMENT_IDS: 'NOT_WITH_DOCUMENT_IDS',
  /**
   * The filters name more than {@link IFINDER_MAX_ADDED_FIELDS} fields that are
   * not facets of the search profile ("+ Add filter", plan S14); set at the
   * `facet` of each filter on a field beyond the fifth.
   */
  TOO_MANY_ADDED_FIELDS: 'TOO_MANY_ADDED_FIELDS'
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

/**
 * Whether a facet value can be sent back as a filter value: what a value
 * filter takes (1 to 500 characters, no character {@link hasUnsupportedCharacters}
 * refuses). E3 offers no facet value it would refuse when the user picks it.
 *
 * @param {unknown} value
 * @returns {boolean}
 *
 * @example
 * isIFinderFilterValue('Rahmenvertrag'); // true
 * isIFinderFilterValue('Ada\u200BLovelace'); // false (a zero-width space)
 */
export function isIFinderFilterValue(value) {
  return valueSchema.safeParse(value).success;
}

/** One folder level of a folder filter. */
const levelSchema = z
  .string()
  .min(1)
  .max(IFINDER_MAX_FILTER_VALUE_LENGTH)
  .refine(level => !hasUnsupportedCharacters(level), {
    error: 'A folder level may not hold characters that cannot be searched for',
    params: { code: IFINDER_FILTER_ISSUE_CODES.UNSUPPORTED_CHARACTERS }
  });

/**
 * The characters besides those up to U+0020 that Java's
 * `Character.isWhitespace` counts: the space separators that are no
 * non-breaking space (U+1680, U+2000–U+2006, U+2008–U+200A, U+205F, U+3000),
 * the line separator U+2028 and the paragraph separator U+2029.
 */
const JAVA_WHITESPACE = /^[\u1680\u2000-\u2006\u2008-\u200A\u2028\u2029\u205F\u3000]$/u;

/**
 * The folder iFinder's search service reads as the top level
 * (`Search.ROOT`, `RequestBuilder.isRootLevelNode`, `RequestBuilder.java:1003-1005`).
 */
export const IFINDER_ROOT_LEVEL = '__ROOT__';

/** Whether a character is one iFinder trims or reads as blank: up to U+0020, or Java whitespace. */
function isTrimmedByIFinder(character) {
  return character.codePointAt(0) <= 0x20 || JAVA_WHITESPACE.test(character);
}

/**
 * Whether a folder level reaches iFinder's folder call (`getfacetentries`,
 * `sPath`) as exactly this level. iFinder reads `sPath` with
 * `ParameterHelper.getStringParameter` (`ParameterHelper.java:123-128`): a
 * blank value (`StringUtils.isBlank`, Java whitespace) is no folder, any other
 * is trimmed (`String.trim`: every character up to U+0020 at both ends). And
 * its search service reads {@link IFINDER_ROOT_LEVEL} as the top level. So a
 * level is refused when it starts or ends with a character up to U+0020 or a
 * Java whitespace character (which covers a blank level), or is
 * {@link IFINDER_ROOT_LEVEL}: iFinder would list another folder than the one
 * the user opened.
 *
 * @param {string} level
 * @returns {boolean}
 *
 * @example
 * isFolderViewLevel('Verträge');  // true
 * isFolderViewLevel('PSO ');      // false (iFinder reads "PSO")
 * isFolderViewLevel('\u3000');    // false (blank to Java)
 * isFolderViewLevel('__ROOT__');  // false (the top level)
 */
export function isFolderViewLevel(level) {
  if (typeof level !== 'string' || level === '' || level === IFINDER_ROOT_LEVEL) return false;
  const characters = Array.from(level);
  return !isTrimmedByIFinder(characters[0]) && !isTrimmedByIFinder(characters.at(-1));
}

/** The message of a level iFinder's folder call would read as another folder; it names no level. */
export const FOLDER_VIEW_LEVEL_MESSAGE =
  'A folder level may not start or end with a blank, or be the name iFinder gives the top level';

/**
 * One level of the `node` of the folder view (E4): a folder filter's level
 * that iFinder's folder call also reads as exactly this level
 * ({@link isFolderViewLevel}), refused with `UNSUPPORTED_CHARACTERS` at its
 * pointer. Checked only when the level passed the filter level's own checks,
 * so a level gets one issue.
 */
const folderViewLevelSchema = levelSchema.refine(level => isFolderViewLevel(level), {
  error: FOLDER_VIEW_LEVEL_MESSAGE,
  params: { code: IFINDER_FILTER_ISSUE_CODES.UNSUPPORTED_CHARACTERS },
  when: payload => payload.issues.length === 0
});

const facetSchema = z.string().regex(IFINDER_FIELD_PATTERN, 'Not a field name');

/**
 * One filter: the values of a facet (optionally excluded), a folder node
 * (optionally excluded: everything outside that folder and its subfolders), or
 * a date range with at least one end.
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
      node: z.array(levelSchema).min(1).max(IFINDER_MAX_FOLDER_DEPTH),
      exclude: z.boolean().optional()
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

/** Longest profile id, in characters. */
export const PROFILE_ID_MAX_LENGTH = 200;

/** A control character (`\p{Cc}`: C0, DEL, C1), which no profile id holds. */
const CONTROL = /\p{Cc}/u;

/**
 * A decoded profile id (`searchprofile-standard`, `contracts`, `ifall`): what
 * iFinder names a search profile, as `getconfiguration` lists it after
 * Base64-decoding its `value`. 1 to {@link PROFILE_ID_MAX_LENGTH} characters,
 * none of them a control character. iHub only checks that it can be one;
 * whether the caller may use it is the scope check's question.
 */
export const ifinderProfileIdSchema = z
  .string()
  .min(1, 'A search profile id is required')
  .max(PROFILE_ID_MAX_LENGTH, `A search profile id has at most ${PROFILE_ID_MAX_LENGTH} characters`)
  .refine(value => !CONTROL.test(value), 'A search profile id holds no control characters');

/**
 * The profile id of a request's path parameters, or a 400 (E2,
 * `GET /api/integrations/ifinder/profiles/{profileId}`).
 *
 * Express has decoded the parameter already (`%2F` is `/`); the rule applies to
 * the decoded id.
 *
 * @param {Object} params - `req.params`
 * @returns {string} the profile id
 * @throws {ServiceError} `VALIDATION_FAILED` with one issue at `/profileId`
 *
 * @example
 * const profileId = parseProfileIdParam(req.params); // 'contracts'
 */
export function parseProfileIdParam(params) {
  const parsed = ifinderProfileIdSchema.safeParse(params?.profileId);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new ServiceError('VALIDATION_FAILED', issue.message, {
    details: { issues: [{ path: ['profileId'], code: issue.code, message: issue.message }] }
  });
}

/** Longest search query (`q`), in characters (as the stored ref, `linkKinds.js`). */
export const IFINDER_MAX_QUERY_LENGTH = 1000;

/** Hits on one page when the request names no `limit`. */
export const IFINDER_DEFAULT_PAGE_SIZE = 20;

/** Most hits on one page: a larger `limit` is cut to it, not refused (plan 4.5). */
export const IFINDER_MAX_PAGE_SIZE = 50;

/** Longest `cursor`, in characters. */
export const IFINDER_MAX_CURSOR_LENGTH = 200;

/** Longest `projectId`, in characters. */
const IFINDER_MAX_PROJECT_ID_LENGTH = 200;

/** A project id: the characters of every iHub id (`pathSecurity.SAFE_ID_PATTERN`). */
const PROJECT_ID = /^[a-zA-Z0-9._-]+$/;

/** A language tag such as `de`, `en-GB`. */
const LANGUAGE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

/** Most document ids one restore names: the cap of the stored selection, which is the batch cap. */
export const IFINDER_MAX_RESTORE_IDS = 200;

/** The message of an id that a restore names twice; it does not repeat the id. */
const DUPLICATE_RESTORE_ID_MESSAGE = 'This document id is listed more than once';

/** The message of a member a restore does not take; it names no value. */
export const NOT_WITH_DOCUMENT_IDS_MESSAGE =
  'A restore of selected documents takes no search terms, filters, sort order or cursor';

/**
 * The `documentIds` of E3 (plan 4.2, backend.md E3, security C35): the ids of
 * a stored selection to look up again as the caller. 1 to
 * {@link IFINDER_MAX_RESTORE_IDS} ids, each by the one document id rule
 * ({@link ifinderDocumentIdSchema}, as stored refs and E5 use it), none twice.
 * A bad or repeated id is reported at its own index (`/documentIds/3`), every
 * one at once; too many or none at `/documentIds`.
 */
export const ifinderRestoreIdsSchema = z
  .array(ifinderDocumentIdSchema)
  .min(1)
  .max(IFINDER_MAX_RESTORE_IDS)
  .superRefine((ids, context) => {
    const seen = new Set();
    ids.forEach((id, index) => {
      if (seen.has(id)) {
        context.addIssue({ code: 'custom', path: [index], message: DUPLICATE_RESTORE_ID_MESSAGE });
      }
      seen.add(id);
    });
  });

/**
 * The members of an E3 body that a restore (`documentIds`) does not take:
 * a restore is a lookup of known documents, not a search, so a `q` with text,
 * `filters`, `sort` or a `cursor` beside it is refused rather than silently
 * dropped. Their harmless empty forms pass: `q` empty or blank (the S6a
 * client always sends `q`, `''` for none), `filters` `[]` or `null`, `cursor`
 * `null`. `limit` and `facets` pass too and are ignored (a restore answers
 * every id it finds, without facets). Values of the wrong type are left to
 * {@link ifinderSearchBodySchema}, which reports them anyway.
 *
 * @param {unknown} body - The raw request body.
 * @returns {Array<{path: string[], code: string, message: string}>} One issue
 *   per offending member, empty when the body is no restore or has none.
 *
 * @example
 * restoreConflicts({ documentIds: ['d1'], q: '', facets: false }); // []
 * restoreConflicts({ documentIds: ['d1'], q: 'x', cursor: 'eyJ…' });
 * // → issues at ['q'] and ['cursor'], code NOT_WITH_DOCUMENT_IDS
 */
export function restoreConflicts(body) {
  if (!isRestoreBody(body)) return [];
  const offending = [];
  if (typeof body.q === 'string' && body.q.trim() !== '') offending.push('q');
  const filters = body.filters;
  if (
    filters !== undefined &&
    filters !== null &&
    !(Array.isArray(filters) && filters.length === 0)
  ) {
    offending.push('filters');
  }
  if (body.sort !== undefined) offending.push('sort');
  if (body.cursor !== undefined && body.cursor !== null) offending.push('cursor');
  return offending.map(member => ({
    path: [member],
    code: IFINDER_FILTER_ISSUE_CODES.NOT_WITH_DOCUMENT_IDS,
    message: NOT_WITH_DOCUMENT_IDS_MESSAGE
  }));
}

/**
 * Whether an E3 body asks for a restore: it carries a `documentIds` member,
 * valid or not.
 *
 * @param {unknown} body
 * @returns {boolean}
 */
export function isRestoreBody(body) {
  return (
    Boolean(body) &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    Object.hasOwn(body, 'documentIds') &&
    body.documentIds !== undefined
  );
}

/**
 * The body of E3 (`POST /api/integrations/ifinder/documents/_search`, plan 4.2),
 * strict: an unknown member is refused without its name in the message.
 *
 * - `profileId`: optional, the user's default profile when absent;
 * - `q`: 0 to 1000 characters, trimmed; empty browses the profile newest first;
 * - `filters`: taken as it is here and checked entry by entry against the
 *   search profile by `resolveSearchFilters` (`filterCompiler.js`), so that
 *   its issues are answered with the body's other issues and with precise
 *   pointers;
 * - `sort`: one of the browser's orders, else `INVALID_SORT` at `/sort`;
 * - `limit`: a positive integer; more than {@link IFINDER_MAX_PAGE_SIZE} is
 *   cut to it by the search, not refused;
 * - `cursor`: the opaque `nextCursor` of the previous page (`null` is none);
 * - `facets`: whether page 1 carries facet counts (default `true`; ignored with a cursor);
 * - `projectId`: marks the hits already in that project (`inProject`);
 * - `lang`: the language of the facet labels;
 * - `documentIds`: restores a stored selection ({@link ifinderRestoreIdsSchema});
 *   which other members it may come with is {@link restoreConflicts}' rule.
 */
export const ifinderSearchBodySchema = strictObject({
  profileId: ifinderProfileIdSchema.optional(),
  q: z.string().trim().max(IFINDER_MAX_QUERY_LENGTH).optional(),
  filters: z.unknown().optional(),
  sort: z
    .unknown()
    .refine(value => value === undefined || ifinderSortSchema.safeParse(value).success, {
      error: 'Not a sort order of the browser.',
      params: { code: IFINDER_FILTER_ISSUE_CODES.INVALID_SORT }
    })
    .optional(),
  limit: z.number().int().min(1).optional(),
  cursor: z.string().min(1).max(IFINDER_MAX_CURSOR_LENGTH).nullable().optional(),
  facets: z.boolean().optional(),
  projectId: z
    .string()
    .min(1)
    .max(IFINDER_MAX_PROJECT_ID_LENGTH)
    .regex(PROJECT_ID, 'Not a project id')
    .optional(),
  lang: z.string().max(35).regex(LANGUAGE_TAG, 'Not a language tag').optional(),
  documentIds: ifinderRestoreIdsSchema.optional()
});

/** Facet values E4 answers when the request names no `limit` (plan 4.5). */
export const IFINDER_DEFAULT_FACET_VALUES = 100;

/**
 * Most facet values E4 asks iFinder for: a larger `limit` is cut to it, not
 * refused (plan 4.5; the cap `getFacetValues` applies too).
 */
export const IFINDER_MAX_FACET_VALUES = 1000;

/** Longest `prefix` of E4, in characters (plan 4.2). */
export const IFINDER_MAX_FACET_PREFIX_LENGTH = 100;

/** The message of a `prefix` sent together with a `node`; it names no value. */
export const PREFIX_WITH_NODE_MESSAGE = 'A prefix cannot be combined with a folder path';

/**
 * The body of E4 (`POST /api/integrations/ifinder/facets/{facetId}/_search`,
 * plan 4.2), strict: an unknown member is refused without its name in the
 * message.
 *
 * - `profileId`: optional, the user's default profile when absent (as E3);
 * - `q`: 0 to 1000 characters, trimmed; empty counts over the whole profile;
 * - `filters`: taken as it is here and checked entry by entry against the
 *   search profile by `resolveSearchFilters`, as E3's;
 * - `prefix`: at most {@link IFINDER_MAX_FACET_PREFIX_LENGTH} characters; the
 *   values are filtered by it in iHub, it is never sent to iFinder;
 * - `node`: a folder path, outermost level first (`[]` is the root), for a
 *   folder (tree) facet only; never together with `prefix`
 *   ({@link facetValuesConflicts}); each level as a folder filter's, and one
 *   iFinder's folder call reads as itself ({@link isFolderViewLevel});
 * - `limit`: a positive integer, {@link IFINDER_DEFAULT_FACET_VALUES} when
 *   absent; more than {@link IFINDER_MAX_FACET_VALUES} is cut to it, not refused;
 * - `lang`: the language of the labels.
 */
export const ifinderFacetValuesBodySchema = strictObject({
  profileId: ifinderProfileIdSchema.optional(),
  q: z.string().trim().max(IFINDER_MAX_QUERY_LENGTH).optional(),
  filters: z.unknown().optional(),
  prefix: z.string().max(IFINDER_MAX_FACET_PREFIX_LENGTH).optional(),
  node: z.array(folderViewLevelSchema).max(IFINDER_MAX_FOLDER_DEPTH).optional(),
  limit: z.number().int().min(1).optional(),
  lang: z.string().max(35).regex(LANGUAGE_TAG, 'Not a language tag').optional()
});

/**
 * The members of an E4 body that may not come together: a `prefix` with a
 * `node` (backend.md E4: a prefix filters terms values, a node names a folder
 * level). Checked apart from {@link ifinderFacetValuesBodySchema}, so it is
 * answered with the body's other issues, all at once.
 *
 * @param {unknown} body - The raw request body.
 * @returns {Array<{path: string[], code: string, message: string}>} One issue
 *   at `prefix`, or none.
 *
 * @example
 * facetValuesConflicts({ prefix: 'hu', node: [] }); // → [{ path: ['prefix'], code: 'custom', … }]
 * facetValuesConflicts({ prefix: 'hu' });           // → []
 */
export function facetValuesConflicts(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
  if (body.prefix === undefined || body.node === undefined) return [];
  return [{ path: ['prefix'], code: 'custom', message: PREFIX_WITH_NODE_MESSAGE }];
}

/**
 * The facet id of E4's path, or `null` when it cannot name a facet: a facet
 * id follows {@link IFINDER_FIELD_PATTERN}, as every facet E2 offers does.
 * Express has decoded the parameter already (`%2F` is `/`).
 *
 * @param {Object} params - `req.params`
 * @returns {string|null}
 *
 * @example
 * facetIdOfParams({ facetId: 'application.keyword' }); // 'application.keyword'
 * facetIdOfParams({ facetId: '../x' });                // null
 */
export function facetIdOfParams(params) {
  const facetId = params?.facetId;
  return typeof facetId === 'string' && IFINDER_FIELD_PATTERN.test(facetId) ? facetId : null;
}
