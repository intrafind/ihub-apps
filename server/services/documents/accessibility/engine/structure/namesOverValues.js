// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `Product:      Amount (EUR)` with `160102      36.000` below it: two names beside each other, each
 * over its value, as forms have them. Read line by line nobody knows which value belongs to which
 * name. One such pair of lines is no table.
 *
 * @module services/documents/accessibility/engine/structure/namesOverValues
 */
import { linesOf } from './glyphs.js';

/** In the size of the letters: a gap that parts two fields, and how well a value stands below. */
const GAP = 1.5;
const ALIGNED = 0.35;
const MOST_BELOW = 2.2;
const LONGEST = 40;

const isOneLine = block =>
  block?.kind === 'text' && block.lines?.length === 1 && !block.mark && !block.lines[0].turn;

/** The parts of a line with wide gaps between them. */
function partsOf({ glyphs, size }) {
  const parts = [];
  let end = -Infinity;
  for (const glyph of glyphs) {
    if (!glyph.isSpace && glyph.u0 - end > GAP * size) parts.push([]);
    parts.at(-1)?.push(glyph);
    if (!glyph.isSpace) end = glyph.u1;
  }
  return parts;
}

const textOf = part => part.map(({ char, isSpace }) => (isSpace ? ' ' : char)).join('');
const startOf = part => part.find(({ isSpace }) => !isSpace).u0;

/** Whether both lines have the same number of parts, one below the other. */
function areAligned(above, below, size) {
  return (
    above.length === below.length &&
    above.every((part, at) => Math.abs(startOf(part) - startOf(below[at])) < ALIGNED * size)
  );
}

/**
 * @param {Object[]} blocks - Those of a page, in reading order.
 * @returns {Object[]} The same with each value right behind its name.
 */
export function valuesToNames(blocks) {
  const result = [];
  for (let at = 0; at < blocks.length; at += 1) {
    const [block, next] = [blocks[at], blocks[at + 1]];
    const pairs = isOneLine(block) && isOneLine(next) ? pairsOf(block, next, blocks[at + 2]) : null;
    if (!pairs) {
      result.push(block);
      continue;
    }
    for (const glyphs of pairs) result.push({ ...block, lines: linesOf(glyphs).lines });
    at += 1;
  }
  return result;
}

function pairsOf(block, next, after) {
  const [[line], [below]] = [block.lines, next.lines];
  const { size } = line;
  const away = line.base - below.base;
  if (away < 0.8 * size || away > MOST_BELOW * size) return null;
  const [names, values] = [partsOf(line), partsOf(below)];
  if (names.length < 2 || !areAligned(names, values, size)) return null;
  if (!names.some(part => /:\s*$/.test(textOf(part)))) return null;
  if (!names.every(part => part.length < LONGEST && !/\d/.test(textOf(part)))) return null;
  if (!values.every(part => part.length < LONGEST && /\d/.test(textOf(part)))) return null;
  // With a second line of values it is a table.
  if (isOneLine(after) && areAligned(names, partsOf(after.lines[0]), size)) return null;
  return names.map((part, at) => [...part, ...values[at]]);
}
