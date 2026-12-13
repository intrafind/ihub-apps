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

/** HTTP tab or space (WHATWG Fetch): what "get, decode, and split" strips from each value. */
const HTTP_TAB_OR_SPACE = new Set(['\t', ' ']);

/**
 * The value without the characters of `strip` at its start and its end, in
 * one pass from each side (no regular expression: see
 * {@link trimTrailingHttpWhitespace}).
 *
 * Unlike `String.prototype.trim`, which also removes a non-breaking space and
 * every other Unicode space, only the characters the standard names go: a
 * `Content-Type` entry ending in a non-breaking space is no valid MIME type
 * for a browser, and must not be one here.
 *
 * @param {string} value
 * @param {Set<string>} strip - {@link HTTP_WHITESPACE} or {@link HTTP_TAB_OR_SPACE}.
 * @returns {string}
 *
 * @example
 * trimHttp(' image/png\u00a0 ', HTTP_TAB_OR_SPACE); // 'image/png\u00a0'
 */
function trimHttp(value, strip) {
  let start = 0;
  let end = value.length;
  while (start < end && strip.has(value[start])) start++;
  while (end > start && strip.has(value[end - 1])) end--;
  return value.slice(start, end);
}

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
 * @returns {string[]} the values, without the HTTP tab or space around each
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
      values.push(trimHttp(current, HTTP_TAB_OR_SPACE));
      current = '';
      continue;
    }
    current += char;
  }
  values.push(trimHttp(current, HTTP_TAB_OR_SPACE));
  return values;
}

/**
 * HTTP quoted-string token code points (WHATWG MIME Sniffing): the characters a
 * MIME type parameter value may hold.
 */
const HTTP_QUOTED_STRING_TOKEN = /^[\t\u0020-\u007e\u0080-\u00ff]*$/;

/**
 * Collect an HTTP quoted string, its value only (WHATWG Fetch, "collect an HTTP
 * quoted string" with extract-value): the text between the quotes, with each
 * backslash escape replaced by the character it escapes.
 *
 * @param {string} text
 * @param {number} start - The position of the opening `"`.
 * @returns {[string, number]} the value, and the position after the closing quote
 */
function collectQuotedString(text, start) {
  let value = '';
  let position = start + 1;
  while (position < text.length) {
    const char = text[position];
    position += 1;
    if (char === '"') break;
    if (char !== '\\') {
      value += char;
    } else if (position >= text.length) {
      value += '\\';
    } else {
      value += text[position];
      position += 1;
    }
  }
  return [value, position];
}

/**
 * The value of one parameter, from the character after its `=` (WHATWG MIME
 * Sniffing, "parse a MIME type", steps 11.8 to 11.10).
 *
 * @param {string} text
 * @param {number} position - The position after the `=`.
 * @returns {[string, number]} the value (empty when there is none), and the
 *   position of the `;` that ends it, or the end of the text
 */
function parameterValueAt(text, position) {
  if (text[position] === '"') {
    const [value, after] = collectQuotedString(text, position);
    const semicolon = text.indexOf(';', after);
    return [value, semicolon === -1 ? text.length : semicolon];
  }
  const semicolon = text.indexOf(';', position);
  const end = semicolon === -1 ? text.length : semicolon;
  return [trimTrailingHttpWhitespace(text.slice(position, end)), end];
}

/**
 * The parameters of one MIME type: what follows its subtype, from the first
 * `;` on (WHATWG MIME Sniffing, "parse a MIME type", step 11). A name is
 * lower case; the first occurrence of a name wins; a parameter whose name is
 * not an HTTP token, or whose value is empty when unquoted or holds a
 * character outside the HTTP quoted-string token code points, is skipped.
 *
 * @param {string} text - The rest of the value from the `;` after the subtype on, or ''.
 * @returns {Map<string, string>}
 */
function parseMimeParameters(text) {
  const parameters = new Map();
  let position = 0;
  while (position < text.length) {
    position += 1; // the `;`
    while (position < text.length && HTTP_WHITESPACE.has(text[position])) position += 1;
    const nameStart = position;
    while (position < text.length && text[position] !== ';' && text[position] !== '=') {
      position += 1;
    }
    const name = text.slice(nameStart, position).toLowerCase();
    if (position >= text.length - 1) break; // no `=`, or nothing after it
    if (text[position] === ';') continue;
    const quoted = text[position + 1] === '"';
    const [value, end] = parameterValueAt(text, position + 1);
    position = end;
    const usable = quoted || value !== '';
    if (
      usable &&
      HTTP_TOKEN.test(name) &&
      HTTP_QUOTED_STRING_TOKEN.test(value) &&
      !parameters.has(name)
    ) {
      parameters.set(name, value);
    }
  }
  return parameters;
}

/**
 * One MIME type value, parsed (WHATWG MIME Sniffing, "parse a MIME type"): its
 * essence (`type/subtype`, lower case) and its parameters, or null when it is
 * not a valid MIME type.
 *
 * @param {string} value
 * @returns {{essence: string, parameters: Map<string, string>}|null}
 */
function parseMimeType(value) {
  const text = trimHttp(value, HTTP_WHITESPACE);
  const slash = text.indexOf('/');
  if (slash <= 0) return null;
  const type = text.slice(0, slash);
  const rest = text.slice(slash + 1);
  const semicolon = rest.indexOf(';');
  const subtype = trimTrailingHttpWhitespace(semicolon === -1 ? rest : rest.slice(0, semicolon));
  if (!HTTP_TOKEN.test(type) || !subtype || !HTTP_TOKEN.test(subtype)) return null;
  return {
    essence: `${type}/${subtype}`.toLowerCase(),
    parameters: parseMimeParameters(semicolon === -1 ? '' : rest.slice(semicolon))
  };
}

/**
 * The media type a browser takes from a `Content-Type` header value, or null
 * when it finds none.
 *
 * Follows WHATWG Fetch, "extract a MIME type": the value is a list, split on
 * commas outside quoted strings; every entry that is not a valid MIME type, or
 * is the wildcard type, is skipped; the last valid one wins. A `charset` is
 * carried over from an earlier entry of the same essence when the last one
 * names none, and dropped when the essence changes:
 * `text/plain;charset=gbk, text/plain` is `text/plain` in `gbk`.
 *
 * @param {unknown} contentType - A `Content-Type` header value.
 * @returns {{essence: string, charset: string|null}|null}
 *
 * @example
 * extractMimeType('text/html;charset=gbk;a=b, text/html;x=y'); // { essence: 'text/html', charset: 'gbk' }
 * extractMimeType('text/html;charset=gbk, x/x, text/html');     // { essence: 'text/html', charset: null }
 */
export function extractMimeType(contentType) {
  const mimeType = selectMimeType(contentType);
  return mimeType
    ? { essence: mimeType.essence, charset: mimeType.parameters.get('charset') ?? null }
    : null;
}

/**
 * The entry of a `Content-Type` list a browser takes, parsed, with the
 * `charset` it carries over ({@link extractMimeType}); its other parameters
 * are the entry's own.
 *
 * @param {unknown} contentType
 * @returns {{essence: string, parameters: Map<string, string>}|null}
 */
function selectMimeType(contentType) {
  if (typeof contentType !== 'string') return null;
  let charset = null;
  let essence = null;
  let mimeType = null;
  for (const value of splitHeaderValues(contentType)) {
    const parsed = parseMimeType(value);
    if (!parsed || parsed.essence === '*/*') continue;
    mimeType = parsed;
    if (mimeType.essence !== essence) {
      charset = mimeType.parameters.get('charset') ?? null;
      essence = mimeType.essence;
    } else if (!mimeType.parameters.has('charset') && charset !== null) {
      mimeType.parameters.set('charset', charset);
    }
  }
  return mimeType;
}

/**
 * The media type a browser takes from a `Content-Type` header value, as its
 * essence (`text/html`), or null when it finds none ({@link extractMimeType}).
 * So `text/plain, text/html` is `text/html`: a check that only splits on `;`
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
  return extractMimeType(contentType)?.essence ?? null;
}

/**
 * The replacement that escapes a matched `"` or `\` inside a quoted string:
 * a backslash before the match (`$&`), an HTTP quoted-pair.
 */
const QUOTED_PAIR = String.raw`\$&`;

/**
 * A parameter value as WHATWG MIME Sniffing serializes it: as it is when it is
 * a non-empty HTTP token, else quoted, with `"` and `\` escaped.
 *
 * @param {string} value
 * @returns {string}
 */
function serializeParameterValue(value) {
  if (value && HTTP_TOKEN.test(value)) return value;
  return `"${value.replace(/["\\]/g, QUOTED_PAIR)}"`;
}

/**
 * The value to send as `Content-Type`: the value as given when it is one MIME
 * type, the type a browser would take from it when it is a list, and
 * `application/octet-stream` when it holds no valid type.
 *
 * For a list, the type is sent as its essence, with the `charset` the browser
 * would take ({@link extractMimeType}) for a passive type, so text in `gbk`
 * is not read as another encoding. A type a browser runs as a document
 * ({@link isActiveDocumentType}) is sent without its charset: it is served as
 * an attachment in a sandbox anyway. A `multipart/*` type keeps the `boundary`
 * of the entry the browser takes, active or not: without it, whoever reads
 * the parts cannot find where one ends.
 *
 * @param {unknown} contentType
 * @returns {string}
 *
 * @example
 * servedContentType('text/plain;charset=gbk, text/plain'); // 'text/plain;charset=gbk'
 * servedContentType('text/plain, text/html');               // 'text/html'
 * servedContentType('text/plain, multipart/mixed; boundary=b'); // 'multipart/mixed;boundary=b'
 */
export function servedContentType(contentType) {
  const mimeType = selectMimeType(contentType);
  if (!mimeType) return 'application/octet-stream';
  if (splitHeaderValues(contentType).length <= 1) return trimHttp(contentType, HTTP_WHITESPACE);
  const { essence, parameters } = mimeType;
  const kept = [];
  if (parameters.has('charset') && !isActiveDocumentType(essence)) kept.push('charset');
  if (essence.startsWith('multipart/') && parameters.has('boundary')) kept.push('boundary');
  return [
    essence,
    ...kept.map(name => `${name}=${serializeParameterValue(parameters.get(name))}`)
  ].join(';');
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
