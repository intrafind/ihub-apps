// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Cells of one drawn row whose lines stand beside each other: a table of words
 * without lines between its rows, or columns of a running text? A text is
 * broken where its column ends. An entry ends earlier.
 *
 * @module services/documents/accessibility/engine/structure/levelRows
 */
import { last } from './glyphs.js';
import { isNumeric } from './textTable.js';

const MARKED = /^(?:[•◦▪▫‣●○■□►▶➢➔✓\-–—*\uE000-\uF8FF\uFFFD]|\(?(?:\d{1,3}|[a-z])[.)])\s?\S/iu;

/** Where the first word of a line ends. */
function wordEnd(drawn) {
  const next = drawn.findIndex(({ isWord }, at) => at && isWord);
  return drawn[next < 0 ? drawn.length - 1 : next - 1].u1;
}

/** How many lines ended although the first word of the next one had room there. */
const roomy = ({ cell, lines }) =>
  lines
    .slice(1)
    .filter(
      ({ drawn, size, u0 }, at) =>
        lines[at].u1 + 0.4 * size + wordEnd(drawn) - u0 < cell.box[2] - 0.3 * size
    ).length;

/** The lines of all cells by their height, from the top. */
export function basesOf(filled) {
  const bases = [];
  const all = filled.flatMap(({ lines }) => lines).sort((a, b) => b.base - a.base);
  for (const { base, size } of all) {
    if (!bases.length || last(bases).base - base > 0.4 * size) bases.push({ base, size, count: 1 });
    else last(bases).count += 1;
  }
  return bases;
}

/**
 * Words in every line of every cell that were not broken there: each line is a row.
 *
 * @param {{ cell: Object, lines: Object[] }[]} filled - The cells of a row that have a text.
 * @param {Object[]} bases - From `basesOf`.
 */
export function isFullText(filled, bases) {
  if (bases.length < 3) return false;
  const isWhole = ({ lines }) =>
    lines.length === bases.length && lines.every(({ text }) => !/[-,;]$/.test(text));
  const isAlike = ({ lines }) => {
    const small = lines.filter(({ text }) => /^\p{Ll}/u.test(text)).length;
    return small === 0 || small === lines.length;
  };
  if (!filled.every(own => isWhole(own) && isAlike(own))) return false;
  return filled.filter(own => roomy(own) === own.lines.length - 1).length > 0.5 * filled.length;
}

/**
 * Whether the rows of a table may have melted: nearly all lines of its cells are level with one of
 * another cell, and most of them are entries, not a running text. Nobody can tell for sure.
 */
export function isMelted(filled) {
  const long = filled.filter(({ lines }) => lines.length > 3);
  if (long.length < 2) return false;
  if (long.some(({ lines }) => lines.filter(({ text }) => MARKED.test(text)).length > 1)) {
    return false;
  }
  const bases = basesOf(long);
  const level = bases.filter(({ count }) => count > 1).length;
  // A number ends where it ends, however narrow its column is.
  const isOfEntries = own =>
    own.lines.every(({ text }) => isNumeric(text)) || roomy(own) >= 0.7 * (own.lines.length - 1);
  return level > 3 && level >= 0.7 * bases.length && long.filter(isOfEntries).length > 1;
}
