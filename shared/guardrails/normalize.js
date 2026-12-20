// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Text normalisation before a guardrail matches, with a map back to the
 * offsets of the original text.
 *
 * Without it a person (or a pasted document) slips past a pattern with a
 * zero-width space inside an IBAN, full-width digits, or a soft hyphen in a
 * word of a word list. NFKC folds the compatibility forms (full-width digits
 * and letters, ligatures); the invisible characters are dropped.
 *
 * Findings are reported on the ORIGINAL text, so the chat can point at what
 * the person typed: {@link toOriginalRange} maps a range back.
 *
 * Shared by server and browser. Dependency-free.
 *
 * @module shared/guardrails/normalize
 */

/** Characters that render as nothing and only serve to split a match. */
const INVISIBLE = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/u;

/**
 * Normalise `text` for matching.
 *
 * @param {string} text
 * @returns {{text: string, starts: number[], ends: number[]}} The normalised
 *   text; for each of its UTF-16 code units, the start and end offset of the
 *   original character it came from
 */
export function normalizeForMatching(text) {
  const source = typeof text === 'string' ? text : '';
  // The common case: plain ASCII has nothing to fold or drop.
  if (/^[\x00-\x7F]*$/.test(source)) {
    return { text: source, starts: null, ends: null };
  }
  let out = '';
  const starts = [];
  const ends = [];
  let offset = 0;
  for (const char of source) {
    const start = offset;
    offset += char.length;
    if (INVISIBLE.test(char)) continue;
    const folded = char.normalize('NFKC');
    out += folded;
    for (let i = 0; i < folded.length; i++) {
      starts.push(start);
      ends.push(offset);
    }
  }
  return { text: out, starts, ends };
}

/**
 * Map a range of the normalised text back to the original text.
 *
 * @param {{starts: number[]|null, ends: number[]|null}} normalized - From {@link normalizeForMatching}
 * @param {number} start - Start in the normalised text
 * @param {number} end - End (exclusive) in the normalised text
 * @returns {{start: number, end: number}}
 */
export function toOriginalRange(normalized, start, end) {
  if (!normalized.starts) return { start, end };
  if (end <= start) {
    const at = normalized.starts[start] ?? normalized.ends[normalized.ends.length - 1] ?? 0;
    return { start: at, end: at };
  }
  return { start: normalized.starts[start], end: normalized.ends[end - 1] };
}
