// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Markers that carry the formatting of a paragraph through a translation.
 *
 * A model gets a paragraph as one text. Where the look changes, the text is
 * wrapped: `The launch is in <g1>March</g1>`. What is not text (a line break,
 * a page number field) is an empty marker: `<x1/>`. The translation must hold
 * exactly the same markers, so bold stays on the right words even when their
 * order changes.
 *
 * Shared with the browser, where a person edits a translated text.
 *
 * @module shared/documentTranslation/markers
 */

const MARKER = /<g(\d+)>|<\/g(\d+)>|<x(\d+)\/>/g;

/**
 * Anything that reads like a marker, like the tag around a text (`<s17>`) or
 * like the block around all of them (`<content …>`). A document that contains such text itself must not be able to
 * close a tag, so the reader turns these pieces into `<x…/>` markers.
 */
export const RESERVED_TEXT = /<\/?(?:[gsx]\d+\s*\/?|content(?=[\s>])[^<>]*)>/gi;

/**
 * Split a text into plain pieces and markers, in order.
 *
 * @param {string} text
 * @returns {Array<{ text: string } | { open: number } | { close: number } | { atom: number }>}
 */
export function tokenize(text) {
  const out = [];
  let at = 0;
  for (const match of String(text).matchAll(MARKER)) {
    if (match.index > at) out.push({ text: text.slice(at, match.index) });
    if (match[1]) out.push({ open: Number(match[1]) });
    else if (match[2]) out.push({ close: Number(match[2]) });
    else out.push({ atom: Number(match[3]) });
    at = match.index + match[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** The text a reader sees: without markers, a break or field as one space. */
export function plainText(text) {
  return String(text)
    .replace(/<x\d+\/>/g, ' ')
    .replace(MARKER, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Whether a translation holds the same markers as its source, each once,
 * closed in order and without nesting.
 *
 * @param {string} source
 * @param {string} target
 * @returns {boolean}
 */
export function sameMarkers(source, target) {
  const listOf = text =>
    [...String(text).matchAll(MARKER)]
      .map(match => match[0])
      .sort((a, b) => a.localeCompare(b))
      .join('');
  if (listOf(source) !== listOf(target)) return false;
  let open = null;
  for (const token of tokenize(target)) {
    if (token.open) {
      if (open) return false;
      open = token.open;
    } else if (token.close) {
      if (open !== token.close) return false;
      open = null;
    }
  }
  return open === null;
}
