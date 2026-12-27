// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Placeholders of masked values: the tag the model gets instead of a value
 * (`<pii type='email' id='1'/>`), the ways a model writes it back, and putting
 * the values back. The server restores its own placeholders
 * (`services/guardrails/pseudonymizer.js`); the browser restores those of
 * "Send masked", whose values never left it (#4434 Q5).
 *
 * A placeholder is known by its token, `EMAIL_1`: the type in capitals and
 * the number. Only the text a model reads is a tag.
 *
 * @module shared/guardrails/placeholders
 */

/**
 * The placeholder the model gets for a token: `EMAIL_1` →
 * `<pii type='email' id='1'/>`. Single quotes, so a placeholder inside a JSON
 * string keeps the JSON valid.
 *
 * @param {string} token
 * @returns {string}
 */
export function formatPlaceholder(token) {
  const cut = token.lastIndexOf('_');
  return `<pii type='${token.slice(0, cut).toLowerCase()}' id='${token.slice(cut + 1)}'/>`;
}

/** A placeholder exactly as {@link formatPlaceholder} writes it. */
export const OWN_PLACEHOLDER = /<pii type='([a-z][a-z0-9_]*)' id='(\d+)'\/>/g;

/** The token of a placeholder as {@link formatPlaceholder} writes it. */
export const ownToken = (type, id) => `${type.toUpperCase()}_${id}`;

/** A quote as a model writes it: plain, escaped, or as an HTML entity. */
const QUOTE = `(?:\\\\?["']|&quot;|&#0*39;|&apos;)`;
/** One attribute: `type='email'`, `id="1"`, `id=1`. */
const ATTRIBUTE = `[A-Za-z]+\\s*=\\s*(?:${QUOTE}[\\w\\\\ -]{1,64}?${QUOTE}|[\\w\\\\-]{1,64})`;
const OPEN = `(?:\\\\?<|&lt;)`;
const CLOSE = `\\\\?(?:>|&gt;)`;
/** A closing tag after the placeholder: `<pii type="email" id="1"></pii>`. */
const END_TAG = `(?:\\s*${OPEN}\\\\?\\/pii\\s*${CLOSE})?`;
/** The tag as written in text, in Markdown or in HTML. */
const TAG = `${OPEN}pii((?:\\s+${ATTRIBUTE}){1,4})\\s*\\\\?\\/?\\s*${CLOSE}${END_TAG}`;
/** The tag in a URL: `%3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E`. */
const ENCODED_TAG = `%3Cpii((?:%20|\\+)(?:[A-Za-z0-9_.~+-]|%(?!3E)[0-9A-Fa-f]{2}){1,200}?)%3E(?:%3C%2Fpii%3E)?`;

/** Every way a model writes a placeholder back. */
const WRITTEN = new RegExp(`${TAG}|${ENCODED_TAG}`, 'gi');

const ATTRIBUTE_PARTS = new RegExp(
  `([A-Za-z]+)\\s*=\\s*(?:${QUOTE}([\\w\\\\ -]*?)${QUOTE}|([\\w\\\\-]+))`,
  'g'
);

/**
 * The token of a placeholder's attributes (` type="email" id="1"`), or null
 * when they are not a type and a number.
 */
function tokenOfAttributes(attributes) {
  let type = null;
  let id = null;
  for (const [, name, quoted, bare] of attributes.matchAll(ATTRIBUTE_PARTS)) {
    const value = (quoted ?? bare ?? '').replace(/\\/g, '').trim();
    if (/^type$/i.test(name)) type = value;
    else if (/^id$/i.test(name)) id = value;
  }
  if (!type || !id || !/^\d+$/.test(id)) return null;
  const kind = type.replace(/[\s-]+/g, '_').toUpperCase();
  return /^[A-Z][A-Z0-9_]*$/.test(kind) ? `${kind}_${Number(id)}` : null;
}

/** The token of one match of {@link WRITTEN}, or null. */
function tokenOfMatch(plain, encoded) {
  if (plain !== undefined) return tokenOfAttributes(plain);
  try {
    return tokenOfAttributes(decodeURIComponent(encoded.replace(/\+/g, ' ')).replace(/\/$/, ''));
  } catch {
    return null;
  }
}

/**
 * Put values back into `text`. A placeholder `valueOf` does not know stays as
 * written.
 *
 * @param {string} text
 * @param {(token: string, at: {offset: number, length: number}) => (string|undefined)} valueOf -
 *   `IBAN_1` → the value; `at` is where the placeholder stands in `text`
 * @returns {string}
 */
export function restorePlaceholders(text, valueOf) {
  if (typeof text !== 'string' || !text) return text;
  return text.replace(WRITTEN, (match, plain, encoded, offset) => {
    const token = tokenOfMatch(plain, encoded);
    if (!token) return match;
    const value = valueOf(token, { offset, length: match.length });
    return value ?? match;
  });
}

/**
 * The token of `text` when it is one placeholder as a model writes it
 * (`<pii type="Email" id="1" />` → `EMAIL_1`), or null.
 *
 * @param {string} text
 * @returns {string|null}
 */
export function placeholderToken(text) {
  if (typeof text !== 'string') return null;
  const matches = [...text.trim().matchAll(WRITTEN)];
  if (matches.length !== 1 || matches[0][0] !== text.trim()) return null;
  return tokenOfMatch(matches[0][1], matches[0][2]);
}

/**
 * Every placeholder token in `text`, in any way a model writes it.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function placeholderTokens(text) {
  if (typeof text !== 'string') return [];
  return [...text.matchAll(WRITTEN)]
    .map(([, plain, encoded]) => tokenOfMatch(plain, encoded))
    .filter(Boolean);
}

/**
 * Whether `rest`, the end of a streamed text, may still grow into a
 * placeholder: `<`, `<pi`, `<pii type='em`, `&lt;pii`, `%3Cpii%20`.
 *
 * @param {string} rest
 * @returns {boolean}
 */
export function mayOpenPlaceholder(rest) {
  if (/^(?:\\|&|&l|&lt|%|%3)$/i.test(rest)) return true;
  const open = /^(?:\\?<|&lt;|%3C)/i.exec(rest);
  if (!open) return false;
  const encoded = open[0].toUpperCase() === '%3C';
  let after = rest.slice(open[0].length);
  if (encoded && /^%2?$/i.test(after)) return true;
  if (!encoded && /^(?:\\)$/.test(after)) return true;
  const closing = encoded ? /^%2F/i.test(after) : /^\\?\//.test(after);
  after = after.replace(encoded ? /^%2F/i : /^\\?\//, '');
  if ('pii'.startsWith(after.toLowerCase())) return true;
  if (!/^pii/i.test(after)) return false;
  const tail = after.slice(3);
  // `</pii` waits only for its `>`.
  if (closing) return encoded ? /^(?:%3?)?$/i.test(tail) : /^\s*(?:\\|&|&g|&gt)?$/.test(tail);
  if (!(encoded ? /^(?:%2?$|%20|\+)/i : /^(?:$|\s)/).test(tail)) return false;
  // A whole tag at the end is held too: a closing `</pii>` may follow it.
  const end = encoded ? /%3E/i.exec(tail) : /\\?>|&gt;|\n/.exec(tail);
  if (!end) return true;
  if (end[0] === '\n') return false;
  const next = tail.slice(end.index + end[0].length).trimStart();
  if (next === '' || /^(?:\\|&|&l|&lt|%|%3|%3C|%3C%|%3C%2)$/i.test(next)) return true;
  return /^(?:\\?<\\?\/|&lt;\\?\/|%3C%2F)/i.test(next) && mayOpenPlaceholder(next);
}
