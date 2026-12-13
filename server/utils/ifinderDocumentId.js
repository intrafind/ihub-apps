// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The one rule for an iFinder document id, wherever iHub takes one, and the
 * one way an id goes into an iFinder query.
 *
 * Where ids come in: the reference of an `ifinder-document` project item, the
 * picker's metadata lookup, `getMetadata` / `getContent` / the download link
 * lookup of `iFinderService`, the smart-collection writer and the title lookup
 * of the iFinder tier, and the iFinder `files` connector behind
 * `GET /api/integrations/ifinder/files/:id`.
 *
 * Why the rule is wide: iFinder's Indexing API takes custom ids, and some
 * sources (Confluence Data Center among them) hand out ids with spaces, quotes,
 * parentheses, `:` or `*`. Such a document has to be addable to a project. An
 * id is therefore never spliced into a query as it is: {@link ifinderDocumentIdQuery}
 * quotes it and escapes every query-syntax character exactly as iFinder's own
 * server does when it looks a document up by id, so an id such as
 * `a"||*:*||"b` stays one phrase that matches that id and nothing else.
 *
 * An id is accepted when it
 *  - is a string of 1 to {@link IFINDER_DOCUMENT_ID_MAX_LENGTH} UTF-16 code units,
 *  - is not whitespace only (`value.trim() !== ''`): an id is never trimmed,
 *    so `' doc '` stays `' doc '`, but an id of spaces names no document,
 *  - holds no control character (C0 U+0000-U+001F, DEL U+007F and C1
 *    U+0080-U+009F; C1 holds U+0085 "next line", a line break for Java and
 *    many log viewers),
 *  - holds no line or paragraph separator (U+2028, U+2029: line breaks for
 *    JavaScript and many log viewers) and no format character (`\p{Cf}`: the
 *    bidi controls U+202A-U+202E and U+2066-U+2069, which make an id read
 *    differently from what it is, the zero-width characters U+200B-U+200D and
 *    U+2060, the byte order mark U+FEFF, the soft hyphen U+00AD and the rest
 *    of the class), which nobody can see in a picker, a log or an error,
 *  - is well-formed UTF-16 (no lone surrogate: `encodeURIComponent` throws on
 *    one, and JSON would carry it to iFinder as an invalid character), and
 *  - is not `.` or `..`, which a URL path resolves instead of sending
 *    (`…/docs/..` is the profile itself; `encodeURIComponent` leaves dots as
 *    they are, and the WHATWG URL parser also resolves `%2e%2e`).
 *
 * Every other character is allowed, other whitespace and query syntax included.
 * Where an id goes into a URL it is encoded (`encodeURIComponent` for a path
 * segment, `URLSearchParams` for a query parameter); where it goes into a
 * `Content-Disposition` header it passes `safeContentDisposition.js` or is
 * reduced to `[A-Za-z0-9._-]`.
 *
 * @module utils/ifinderDocumentId
 */

/**
 * The longest document id iHub passes to iFinder, in UTF-16 code units. It is
 * the bound S1a set: above what iFinder can index (an OpenSearch `_id` holds at
 * most 512 bytes of UTF-8), so it refuses no real id, while it keeps an
 * escaped query term below 2 KiB per id.
 */
export const IFINDER_DOCUMENT_ID_MAX_LENGTH = 1024;

/**
 * Characters an id may not hold: every control character (`\p{Cc}`: C0, DEL
 * and C1), the line and paragraph separators (`\p{Zl}`, `\p{Zp}`: U+2028 and
 * U+2029), every format character (`\p{Cf}`: bidi controls, zero-width
 * characters, the byte order mark) and every lone surrogate (`\p{Cs}`; with
 * the `u` flag a valid surrogate pair is one code point outside that class).
 */
const FORBIDDEN_CHARACTERS = /\p{Cc}|\p{Zl}|\p{Zp}|\p{Cf}|\p{Cs}/u;

/**
 * Whether a value may be used as an iFinder document id.
 *
 * @param {unknown} value - The id as the caller sent it (not trimmed here:
 *   spaces around an id are part of it).
 * @returns {boolean} true when the id follows the rule
 *
 * @example
 * isIFinderDocumentId('onedrive-d4HF8X5AZOWTbeGW'); // true
 * isIFinderDocumentId('Confluence page (draft)');   // true, quoted and escaped in a query
 * isIFinderDocumentId('doc\nid');                   // false
 * isIFinderDocumentId('doc\u202eid');               // false, a bidi control
 * isIFinderDocumentId('   ');                       // false, spaces only
 */
export function isIFinderDocumentId(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= IFINDER_DOCUMENT_ID_MAX_LENGTH &&
    value.trim() !== '' &&
    !FORBIDDEN_CHARACTERS.test(value) &&
    value !== '.' &&
    value !== '..'
  );
}

/** The message every caller refuses an id with. Names the rule, never the id. */
export const INVALID_IFINDER_DOCUMENT_ID_MESSAGE =
  `Invalid document id: 1 to ${IFINDER_DOCUMENT_ID_MAX_LENGTH} characters, not only spaces, ` +
  'without control, line-separator or invisible format characters or broken Unicode, ' +
  'and not "." or ".."';

/**
 * The characters iFinder escapes with a backslash in a query value: the ones
 * Lucene's `QueryParserBase.escape()` escapes, plus line breaks. Copied from
 * `LUCENE_SPECIAL_CHARS` in iFinder's
 * `ifinder/webapp/service/src/main/java/com/intrafind/ifinder/tools/ParameterHelper.java:53`
 * (release-6.9 and main). release-6.7 and 6.8 (`ParameterHelper.java:577-606`
 * there) escape the same set less `{`, `}`, `&` and `/`; inside a quoted
 * phrase iFinder's parser drops the backslash before any character
 * (`IntraFindQueryParser.jj:144`), so the extra escapes read the same on every
 * version. Line breaks never reach here: the rule refuses them.
 */
const QUERY_SPECIAL_CHARACTERS = new Set('\\+-!():^[]"{}~*?|&/\n\r');

/** The field iFinder looks a document up by (`IFinderFields.ID.getFilterName()`). */
const ID_FIELD = '_id';

/**
 * The query clause that looks up one document by its id: `_id:"<id>"`, the
 * id quoted and every query-syntax character in it escaped with a backslash,
 * exactly as iFinder builds its own `_id` lookups (`DocumentController.java:58-59`,
 * `DocumentSkillsController.java:124-125` and `:307-308` in
 * `ifinder/webapp/app/src/main/java/com/intrafind/ifinder/publicapi/`, all
 * through `ParameterHelper.escapeSpecialChar`, `ParameterHelper.java:1109-1125`).
 *
 * The only difference: `escapeSpecialChar` drops the outer pair of quotes of a
 * value in two pairs (`""x""` → matches `"x"`), a convention for facet values
 * a user types. For an id that would look up another document, so this keeps
 * every character of the id.
 *
 * This is the only place iHub turns a document id into query syntax. Several
 * ids are joined with ` OR `; each clause is closed, so no id can reach into
 * its neighbour.
 *
 * @param {string} documentId - An id that follows {@link isIFinderDocumentId}.
 * @returns {string} the clause, for `query` (public search API) or `sSearchTerm`
 *   (internal search API)
 * @throws {TypeError} for an id the rule refuses (callers check it first and
 *   answer 400; this guards a caller that forgot)
 *
 * @example
 * ifinderDocumentIdQuery('onedrive-d4HF8X5AZOWTbeGW'); // '_id:"onedrive\\-d4HF8X5AZOWTbeGW"'
 * ifinderDocumentIdQuery('a"||*:*||"b');               // '_id:"a\\"\\|\\|\\*\\:\\*\\|\\|\\"b"'
 * ['a', 'b'].map(ifinderDocumentIdQuery).join(' OR '); // '_id:"a" OR _id:"b"'
 */
export function ifinderDocumentIdQuery(documentId) {
  if (!isIFinderDocumentId(documentId)) {
    throw new TypeError(INVALID_IFINDER_DOCUMENT_ID_MESSAGE);
  }
  let escaped = '';
  for (const char of documentId) {
    escaped += QUERY_SPECIAL_CHARACTERS.has(char) ? `\\${char}` : char;
  }
  return `${ID_FIELD}:"${escaped}"`;
}
