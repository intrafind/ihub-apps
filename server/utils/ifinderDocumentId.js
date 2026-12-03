// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The one rule for an iFinder document id, wherever iHub takes one: the
 * reference of an `ifinder-document` project item, `getMetadata` /
 * `getContent` / the download link lookup of `iFinderService`, and the iFinder
 * `files` connector behind `GET /api/integrations/ifinder/files/:id`.
 *
 * Why one rule: a document id is embedded in iFinder queries (`_id:"…"`) and
 * in URLs. Before this rule each caller had its own limit (refs 500 characters,
 * metadata 100, the files route 1024) and the loosest check let an id such as
 * `a"||*:*||"b` through, which closes the quoted phrase and widens the query to
 * every document. The rule refuses such an id before any iFinder call.
 *
 * An id is accepted when it
 *  - is a string of 1 to {@link IFINDER_DOCUMENT_ID_MAX_LENGTH} characters,
 *  - holds none of: whitespace, `"`, `\`, `(`, `)`, `|`, or a control character, and
 *  - is not `.` or `..`, which a URL path would resolve instead of sending
 *    (`…/docs/..` is the profile itself).
 *
 * Every other character is allowed: real ids carry `-`, `_`, `.`, `:`, `/`,
 * `+`, `=` and letters outside ASCII (`onedrive-d4HF8X5AZOWTbeGW`,
 * `fileshare_ab12.cd34`, base64 hashes).
 *
 * @module utils/ifinderDocumentId
 */

/** The longest document id iHub passes to iFinder. */
export const IFINDER_DOCUMENT_ID_MAX_LENGTH = 1024;

/**
 * Characters an id may not hold: whitespace (`\s` covers the Unicode spaces),
 * the query-syntax characters that can leave a quoted phrase or start a
 * group (`"`, `\`, `(`, `)`, `|`), and every control character
 * (`\p{Cc}`: C0 U+0000-U+001F, DEL U+007F and C1 U+0080-U+009F). The control
 * characters are a separate alternative because `\s` already holds five of
 * them (U+0009-U+000D: tab, line feed, vertical tab, form feed, carriage return).
 */
const FORBIDDEN_CHARACTERS = /[\s"\\()|]|\p{Cc}/u;

/**
 * Whether a value may be used as an iFinder document id.
 *
 * @param {unknown} value - The id as the caller sent it (not trimmed here).
 * @returns {boolean} true when the id follows the rule
 *
 * @example
 * isIFinderDocumentId('onedrive-d4HF8X5AZOWTbeGW'); // true
 * isIFinderDocumentId('a"||*:*||"b');               // false
 */
export function isIFinderDocumentId(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= IFINDER_DOCUMENT_ID_MAX_LENGTH &&
    !FORBIDDEN_CHARACTERS.test(value) &&
    value !== '.' &&
    value !== '..'
  );
}

/** The message every caller refuses an id with. Names the rule, never the id. */
export const INVALID_IFINDER_DOCUMENT_ID_MESSAGE =
  `Invalid document id: at most ${IFINDER_DOCUMENT_ID_MAX_LENGTH} characters, ` +
  'without whitespace, quotes, backslashes, parentheses, "|" or control characters';
