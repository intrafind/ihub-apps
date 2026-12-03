// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Headers for serving a user-supplied file from the application's own origin.
 *
 * A file a user uploaded is served under the media type it was stored with. For
 * an HTML, XHTML, SVG or any other XML file (an XML document in the XHTML namespace
 * runs its script too) that type makes a browser run the document, with
 * script, on the origin of the application: whoever follows the link (a shared
 * chat's viewer, say) would run the uploader's code as themselves. `nosniff`
 * does not help, as the type is honest.
 *
 * The files are fetched and rendered by the client itself, so a document opened
 * on its own, through a link, is the only case to close. A `sandbox` content
 * security policy without `allow-scripts` does that: the document gets an opaque
 * origin and runs nothing, and a `fetch` of the same URL is not affected.
 */

/**
 * Media types a browser opens as a document that can run script, or that
 * renders the next part of the answer as such a document:
 * `text/xsl` runs as an XSLT stylesheet document, and
 * `multipart/x-mixed-replace` shows each part under that part's own type.
 */
const ACTIVE_DOCUMENT_TYPES = new Set([
  'text/html',
  'text/xml',
  'application/xml',
  'text/xsl',
  'multipart/x-mixed-replace'
]);

/** HTTP token code points, the characters a MIME type and subtype consist of. */
const HTTP_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** HTTP whitespace (WHATWG Fetch): tab, line feed, carriage return and space. */
const HTTP_WHITESPACE = new Set(['\t', '\n', '\r', ' ']);

/**
 * The value without the HTTP whitespace at its end, in one pass from the end.
 *
 * A regular expression such as `/[\t\n\r ]+$/` backtracks: it tries every
 * start of a whitespace run that is not at the end, which is quadratic in the
 * run's length, and the value comes from a header an outside system sends.
 *
 * @param {string} value
 * @returns {string}
 *
 * @example
 * trimTrailingHttpWhitespace('html \t'); // 'html'
 */
function trimTrailingHttpWhitespace(value) {
  let end = value.length;
  while (end > 0 && HTTP_WHITESPACE.has(value[end - 1])) end--;
  return value.slice(0, end);
}

/**
 * The values of a header that may hold a comma-separated list, split on the
 * commas outside quoted strings (WHATWG Fetch, "get, decode, and split").
 *
 * @param {string} value
 * @returns {string[]} the values, trimmed
 */
function splitHeaderValues(value) {
  const values = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (quoted && char === '\\' && index + 1 < value.length) {
      current += char + value[++index];
      continue;
    }
    if (char === '"') quoted = !quoted;
    if (char === ',' && !quoted) {
      values.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  values.push(current.trim());
  return values;
}

/**
 * The essence (`type/subtype`, lower case) of one MIME type value, or null
 * when it is not a valid MIME type (WHATWG MIME Sniffing, "parse a MIME type").
 *
 * @param {string} value
 * @returns {string|null}
 */
function parseMimeEssence(value) {
  const text = value.trim();
  const slash = text.indexOf('/');
  if (slash <= 0) return null;
  const type = text.slice(0, slash);
  const rest = text.slice(slash + 1);
  const semicolon = rest.indexOf(';');
  const subtype = trimTrailingHttpWhitespace(semicolon === -1 ? rest : rest.slice(0, semicolon));
  if (!HTTP_TOKEN.test(type) || !subtype || !HTTP_TOKEN.test(subtype)) return null;
  return `${type}/${subtype}`.toLowerCase();
}

/**
 * The media type a browser takes from a `Content-Type` header value, as its
 * essence (`text/html`), or null when it finds none.
 *
 * Follows WHATWG Fetch, "extract a MIME type": the value is a list, split on
 * commas outside quoted strings; every entry that is not a valid MIME type, or
 * is the wildcard type, is skipped; the last valid one wins. So
 * `text/plain, text/html` is `text/html`: a check that only splits on `;`
 * reads it as the passive `text/plain` and serves HTML inline.
 *
 * @param {unknown} contentType - A `Content-Type` header value.
 * @returns {string|null}
 *
 * @example
 * extractMimeEssence('Text/HTML; charset=utf-8'); // 'text/html'
 * extractMimeEssence('text/plain, text/html');    // 'text/html'
 * extractMimeEssence('nonsense');                 // null
 */
export function extractMimeEssence(contentType) {
  if (typeof contentType !== 'string') return null;
  let essence = null;
  for (const value of splitHeaderValues(contentType)) {
    const parsed = parseMimeEssence(value);
    if (parsed && parsed !== '*/*') essence = parsed;
  }
  return essence;
}

/**
 * The value to send as `Content-Type`: the value as given when it is one MIME
 * type, the type a browser would take from it when it is a list, and
 * `application/octet-stream` when it holds no valid type.
 *
 * @param {unknown} contentType
 * @returns {string}
 */
export function servedContentType(contentType) {
  const essence = extractMimeEssence(contentType);
  if (!essence) return 'application/octet-stream';
  return splitHeaderValues(contentType).length > 1 ? essence : contentType.trim();
}

/**
 * Whether a browser would run a document served under this `Content-Type`.
 *
 * @param {unknown} contentType - A `Content-Type` value, parameters allowed,
 *   read as a browser reads it ({@link extractMimeEssence}).
 * @returns {boolean}
 */
export function isActiveDocumentType(contentType) {
  const mediaType = extractMimeEssence(contentType);
  if (!mediaType) return false;
  // Every `+xml` subtype is an XML media type, so a browser parses it as XML and runs XHTML
  // script in it (`application/xhtml+xml`, `image/svg+xml`, `text/example+xml`, ...).
  return ACTIVE_DOCUMENT_TYPES.has(mediaType) || mediaType.endsWith('+xml');
}

/**
 * Serve a file under its media type, without letting it run in the
 * application's origin. Sets `Content-Type` and `X-Content-Type-Options`, and
 * for a type a browser would run as a document, a sandboxing
 * `Content-Security-Policy`.
 *
 * @param {import('express').Response} res - The response, before its body is sent.
 * @param {string} contentType - The `Content-Type` to answer with.
 */
export function setUserFileContentType(res, contentType) {
  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (isActiveDocumentType(contentType)) {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    );
  }
}
