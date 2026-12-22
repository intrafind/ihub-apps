// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Small pure helpers of Admin → Models → Routing: lists edited one item per
 * line, localized texts edited in one language, and new kinds of request.
 *
 * @module features/admin/utils/modelRoutingForm
 */

/** The non-empty lines of a text, trimmed. */
export function linesOf(text) {
  return String(text || '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
}

/** A list as a text with one item per line. */
export function textOfLines(list) {
  return Array.isArray(list) ? list.join('\n') : '';
}

/** The list with `item` added, or taken out when it is there. */
export function toggleIn(list, item) {
  const current = Array.isArray(list) ? list : [];
  return current.includes(item) ? current.filter(entry => entry !== item) : [...current, item];
}

/**
 * A localized text with the text of one language replaced. English follows
 * along while it is empty or still the same as this language's text, because
 * it is the language every text falls back to and the one the judge reads.
 *
 * @param {Object|string|undefined} value - `{ lang: text }`
 * @param {string} lang
 * @param {string} text
 * @returns {Object}
 */
export function setLocalized(value, lang, text) {
  const base = value && typeof value === 'object' ? { ...value } : {};
  const mirrors = lang !== 'en' && (!base.en || base.en === base[lang]);
  base[lang] = text;
  if (mirrors) base.en = text;
  return base;
}

/**
 * An id for a new kind of request: lower case letters, digits and dashes,
 * never `other` (the default route) and never one that is taken.
 *
 * @param {string} name
 * @param {string[]} taken
 * @returns {string}
 */
export function routeIdFrom(name, taken = []) {
  const base =
    String(name || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'kind';
  const used = new Set([...taken, 'other']);
  if (!used.has(base)) return base;
  let number = 2;
  while (used.has(`${base}-${number}`)) number += 1;
  return `${base}-${number}`;
}

/** A new kind of request with a name and nothing else yet. */
export function emptyRoute(id, lang, name) {
  return {
    id,
    name: setLocalized(undefined, lang, name),
    description: setLocalized(undefined, lang, name),
    examples: [],
    patterns: [],
    models: []
  };
}
