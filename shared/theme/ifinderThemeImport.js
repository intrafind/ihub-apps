// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder theme import (#4222): read an iFinder theme file, keep only its
 * `--ifs-*` design tokens, and turn them into iHub tokens with the same
 * validation and contrast guard as the host theme bridge.
 *
 * An admin pastes or uploads the theme project's `custom-overrides.scss` or the
 * compiled `custom.css` under **Admin → UI Customization → Theme & styles**.
 * Customers style iFinder by overriding `--ifs-*` custom properties in one
 * `:root { … }` block, so that block is all iHub reads:
 *
 * - Only declarations directly inside a `:root` or `html` rule count. Other
 *   rules, nested blocks (`@media`, SCSS nesting), comments and SCSS variables
 *   are ignored.
 * - The last declaration of a key wins, as in CSS.
 * - A value that is exactly `var(--ifs-x)` or `var(--ifs-x, fallback)` is
 *   resolved against the other declarations of the file (iFinder's theme says
 *   `--ifs-font-color__standard: var(--ifs-grey-700)`). A reference that
 *   cannot be resolved drops the token.
 *
 * Nothing here touches the DOM or the configuration; the Style Editor calls
 * {@link importIfinderTheme} and the server validates what is saved.
 *
 * @module shared/theme/ifinderThemeImport
 */

import {
  IFINDER_TOKEN_KEYS,
  IFINDER_TOKEN_MAP,
  guardContrast,
  validateIfinderTokens
} from './ifinderTokens.js';

/** The largest theme file the import reads: 512 KB. */
export const MAX_THEME_FILE_BYTES = 512 * 1024;

/** The value of `theme.imported.source` for a pasted or uploaded file. */
export const IMPORT_SOURCE_FILE = 'ifinder-file';

/** The value of `theme.imported.source` for tokens the iFinder sync fetched (#4233). */
export const IMPORT_SOURCE_SYNC = 'ifinder-sync';

/** Every value `theme.imported.source` may hold. */
export const IMPORT_SOURCES = Object.freeze([IMPORT_SOURCE_FILE, IMPORT_SOURCE_SYNC]);

/** Selectors whose declarations are the page's tokens. */
const ROOT_SELECTORS = new Set([':root', 'html', 'html:root', ':root:root']);

/** How deep `var()` references are followed before a value counts as unresolved. */
const MAX_REFERENCE_DEPTH = 10;

/** The start of a `var(--ifs-…)` reference: the key, then `,` or `)`. */
const VAR_START = /^var\(\s*(--ifs-[A-Za-z0-9_-]+)\s*([,)])/;

/**
 * Splits a value that is exactly one `var(--ifs-…)` reference, matching the
 * parentheses, so `var(--ifs-a, rgb(1, 2, 3))` keeps its whole fallback and
 * `var(--ifs-a) 1px` or `var(--ifs-a, red) blue` are not a reference.
 *
 * @param {string} value - Trimmed
 * @returns {{ key: string, fallback?: string }|null}
 */
function splitVarReference(value) {
  const start = VAR_START.exec(value);
  if (!start) return null;
  let depth = 1;
  for (let i = 4; i < value.length; i += 1) {
    if (value[i] === '(') depth += 1;
    else if (value[i] === ')') {
      depth -= 1;
      if (depth === 0) {
        if (i !== value.length - 1) return null;
        if (start[2] === ')') return { key: start[1] };
        return { key: start[1], fallback: value.slice(start[0].length, i).trim() };
      }
    }
  }
  return null;
}

/** A custom property declaration inside a rule body. */
const DECLARATION = /^(--ifs-[A-Za-z0-9_-]+)\s*:\s*([\s\S]*)$/;

/**
 * Removes comments: CSS block comments everywhere, SCSS line comments where
 * `//` starts a line or follows a space, `;` or a brace, outside parentheses
 * (so `url(https://…)` and `url( //host/x)` stay). Quoted strings are kept.
 *
 * @param {string} text
 * @returns {string}
 */
function stripComments(text) {
  let out = '';
  let i = 0;
  let quote = null;
  let parens = 0;
  while (i < text.length) {
    const char = text[i];
    if (quote) {
      out += char;
      if (char === '\\') {
        out += text[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (char === quote) quote = null;
      i += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      out += char;
      i += 1;
      continue;
    }
    if (char === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
      out += ' ';
      continue;
    }
    if (char === '(') parens += 1;
    else if (char === ')') parens = Math.max(0, parens - 1);
    else if (char === '{' || char === '}' || char === ';') parens = 0;
    if (
      char === '/' &&
      text[i + 1] === '/' &&
      parens === 0 &&
      (i === 0 || /[\s;{}]/.test(text[i - 1]))
    ) {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end;
      continue;
    }
    out += char;
    i += 1;
  }
  return out;
}

/**
 * Whether a rule's selector is the page root: every comma-separated part is
 * `:root` or `html`.
 * @param {string} selector
 * @returns {boolean}
 */
function isRootSelector(selector) {
  const parts = selector
    .split(',')
    .map(part => part.trim().toLowerCase())
    .filter(Boolean);
  return parts.length > 0 && parts.every(part => ROOT_SELECTORS.has(part));
}

/**
 * Reads the `--ifs-*` declarations of the root rules, without resolving them.
 *
 * SCSS interpolation (`#{$brand}`) is kept as text, so its braces do not open
 * a block; such a value is later refused by the validator.
 *
 * @param {string} text - Comments already removed
 * @returns {Map<string, string>} key → raw value, last declaration wins
 */
function readRootDeclarations(text) {
  const declarations = new Map();
  /** One entry per open block: whether it is a root rule. */
  const stack = [];
  let buffer = '';
  let quote = null;
  let parens = 0;

  const flush = () => {
    const inRoot = stack.length === 1 && stack[0] === true;
    if (inRoot) {
      const match = DECLARATION.exec(buffer.trim());
      if (match) {
        const value = match[2]
          .trim()
          .replace(/\s*!(important|default)\s*$/i, '')
          .trim();
        // Re-insert so that the order follows the last declaration.
        declarations.delete(match[1]);
        declarations.set(match[1], value);
      }
    }
    buffer = '';
  };

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      buffer += char;
      if (char === '\\') {
        buffer += text[i + 1] ?? '';
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      buffer += char;
    } else if (char === '#' && text[i + 1] === '{') {
      const end = text.indexOf('}', i + 2);
      const stop = end === -1 ? text.length - 1 : end;
      buffer += text.slice(i, stop + 1);
      i = stop;
    } else if (char === '(') {
      parens += 1;
      buffer += char;
    } else if (char === ')') {
      parens = Math.max(0, parens - 1);
      buffer += char;
    } else if (char === ';' && parens === 0) {
      flush();
    } else if (char === '{') {
      stack.push(stack.length === 0 && isRootSelector(buffer));
      buffer = '';
      parens = 0;
    } else if (char === '}') {
      flush();
      stack.pop();
      parens = 0;
    } else {
      buffer += char;
    }
  }
  return declarations;
}

/**
 * Resolves a value that is one `var(--ifs-…)` reference. Any other value
 * with a `var(` in it (a reference inside a function, a non-iFinder
 * variable) cannot be resolved here and counts as unresolved.
 *
 * @param {string} value
 * @param {Map<string, string>} declarations
 * @param {number} depth
 * @returns {string|null} the resolved value, or null when it cannot be resolved
 */
function resolveValue(value, declarations, depth = 0) {
  const reference = splitVarReference(value.trim());
  if (!reference) return /var\(/i.test(value) ? null : value;
  if (depth >= MAX_REFERENCE_DEPTH) return null;
  const { key, fallback } = reference;
  if (declarations.has(key)) {
    const resolved = resolveValue(declarations.get(key), declarations, depth + 1);
    if (resolved !== null) return resolved;
  }
  if (fallback !== undefined && fallback.trim() !== '') {
    return resolveValue(fallback.trim(), declarations, depth + 1);
  }
  return null;
}

/**
 * Extracts the `--ifs-*` tokens of an iFinder theme file.
 *
 * @param {string} text - The content of `custom-overrides.scss` or a compiled `custom.css`
 * @returns {{ tokens: Record<string, string>, unresolved: string[] }}
 *   every root `--ifs-*` declaration with its references resolved, and the
 *   keys whose reference could not be resolved (left out of `tokens`)
 * @throws {RangeError} when the text is longer than {@link MAX_THEME_FILE_BYTES}
 * @example
 * parseIfinderTheme(':root { --ifs-grey-700: #3e444c; --ifs-font-color__standard: var(--ifs-grey-700); }');
 * // { tokens: { '--ifs-grey-700': '#3e444c', '--ifs-font-color__standard': '#3e444c' }, unresolved: [] }
 */
export function parseIfinderTheme(text) {
  if (typeof text !== 'string') return { tokens: {}, unresolved: [] };
  if (text.length > MAX_THEME_FILE_BYTES) {
    throw new RangeError(`The theme file is larger than ${MAX_THEME_FILE_BYTES} bytes`);
  }
  const declarations = readRootDeclarations(stripComments(text));
  const tokens = {};
  const unresolved = [];
  for (const [key, value] of declarations) {
    const resolved = resolveValue(value, declarations);
    if (resolved === null) unresolved.push(key);
    else tokens[key] = resolved;
  }
  return { tokens, unresolved };
}

/**
 * @typedef {Object} IfinderImportResult
 * @property {Record<string, string>} tokens - The iHub tokens to store, after the contrast guard
 * @property {Array<{ key: string, token: string, value: string, dropped: boolean }>} accepted - Each valid iFinder token with the iHub token it sets; `dropped` when the contrast guard keeps iHub's value instead
 * @property {Array<{ key: string, value?: string, reason: string }>} rejected - Each iFinder token iHub knows but did not take, with the reason
 * @property {import('./ifinderTokens.js').ContrastFallback[]} fallbacks - Pairs below AA whose role keeps iHub's value
 * @property {number} ignored - How many other `--ifs-*` declarations the file has (not part of the mapping)
 */

/**
 * Reads an iFinder theme file and prepares the import: parse, keep the known
 * keys, validate, map, and guard the contrast.
 *
 * @param {string} text - The theme file
 * @param {Object} [options]
 * @param {Array<'intrafind'|'classic'>} [options.looks] - The looks the contrast guard checks; both by default, as on the server
 * @param {string[]} [options.fontAllowlist] - Extra font names the admin allows
 * @param {(property: string, value: string) => boolean} [options.cssSupports] - `CSS.supports`, in the browser
 * @returns {IfinderImportResult}
 * @throws {RangeError} when the text is too large
 * @example
 * const result = importIfinderTheme(fileText, { cssSupports: (p, v) => CSS.supports(p, v) });
 * config.theme.imported = { source: 'ifinder-file', importedAt: new Date().toISOString(), tokens: result.tokens };
 */
export function importIfinderTheme(text, { looks, ...options } = {}) {
  const { tokens: parsed, unresolved } = parseIfinderTheme(text);
  const known = {};
  let ignored = 0;
  for (const [key, value] of Object.entries(parsed)) {
    if (Object.hasOwn(IFINDER_TOKEN_MAP, key)) known[key] = value;
    else ignored += 1;
  }
  const { accepted, rejected } = validateIfinderTokens(known, options);
  const guarded = guardContrast(accepted, looks);

  const acceptedList = [];
  for (const key of IFINDER_TOKEN_KEYS) {
    for (const token of IFINDER_TOKEN_MAP[key]) {
      if (Object.hasOwn(accepted, token)) {
        acceptedList.push({
          key,
          token,
          value: accepted[token],
          dropped: !Object.hasOwn(guarded.tokens, token)
        });
      }
    }
  }
  const rejectedList = [
    ...rejected.map(entry => ({ ...entry, value: known[entry.key] })),
    ...unresolved
      .filter(key => Object.hasOwn(IFINDER_TOKEN_MAP, key))
      .map(key => ({ key, reason: 'unresolved' }))
  ];
  ignored += unresolved.filter(key => !Object.hasOwn(IFINDER_TOKEN_MAP, key)).length;

  return {
    tokens: guarded.tokens,
    accepted: acceptedList,
    rejected: rejectedList,
    fallbacks: guarded.fallbacks,
    ignored
  };
}
