// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Two pages of a booklet on one sheet. Their columns stand side by side like those of one page,
 * but the left page is read to its end before the right one. The page numbers tell: `12` at the
 * left edge and `13` at the right edge, at one height.
 *
 * @module services/documents/accessibility/engine/structure/spreads
 */
import { last } from './glyphs.js';

const NARROWEST = 1.2;
const WIDEST = 2.2;

/** Numbers that stand alone at a height near the upper or lower edge of the sheet. */
function numbersAtEdges(glyphs, [left, bottom, right, top]) {
  const room = 0.13 * (top - bottom);
  const near = glyphs
    .filter(
      ({ isSpace, turn, base }) => !isSpace && !turn && (base < bottom + room || base > top - room)
    )
    .sort((a, b) => b.base - a.base || a.u0 - b.u0);
  const words = [];
  for (const glyph of near) {
    const word = last(words);
    const isNext =
      word && Math.abs(word.base - glyph.base) < 1 && glyph.u0 - word.u1 < 0.25 * glyph.size;
    if (isNext) {
      word.text += glyph.char;
      word.u1 = glyph.u1;
    } else words.push({ text: glyph.char, base: glyph.base, u0: glyph.u0, u1: glyph.u1 });
  }
  const side = 0.14 * (right - left);
  const numbers = words.filter(({ text }) => /^\d{1,3}$/.test(text));
  return {
    lefts: numbers.filter(({ u1 }) => u1 < left + side),
    rights: numbers.filter(({ u0 }) => u0 > right - side)
  };
}

/**
 * @param {Object[]} glyphs - All of the sheet, with its page numbers.
 * @param {number[]} sheet
 * @returns {number|null} Where the two pages meet.
 */
export function foldOf(glyphs, sheet) {
  const [left, bottom, right, top] = sheet;
  const ratio = (right - left) / (top - bottom);
  if (ratio < NARROWEST || ratio > WIDEST) return null;
  const { lefts, rights } = numbersAtEdges(glyphs, sheet);
  const isPair = lefts.some(({ text, base }) =>
    rights.some(other => Number(other.text) === Number(text) + 1 && Math.abs(other.base - base) < 3)
  );
  return isPair ? (left + right) / 2 : null;
}

/**
 * The lines and drawings of a sheet by its pages: what goes over both stands first, if nothing
 * is above it.
 *
 * @param {Object[]} items - `{ box, line, atom }`
 * @param {number|null} fold
 * @returns {Object[][]} One group when the sheet is read as a whole.
 */
export function pagesOf(items, fold) {
  if (fold === null || fold === undefined) return [items];
  const isOver = ({ box }) => box[0] < fold - 5 && box[2] > fold + 5;
  const over = items.filter(isOver);
  const isLeft = ({ box }) => box[0] + box[2] < 2 * fold;
  const rest = items.filter(item => !over.includes(item));
  const sides = [rest.filter(isLeft), rest.filter(item => !isLeft(item))];
  if (sides.some(own => own.filter(({ line }) => line).length < 3)) return [items];
  const first = [];
  for (const item of over) {
    if (item.atom?.kind === 'figure') {
      sides[isLeft(item) ? 0 : 1].push(item);
      continue;
    }
    const isOnTop = item.line && rest.every(({ line, box }) => !line || box[3] < item.box[3] + 2);
    if (!isOnTop) return [items];
    first.push(item);
  }
  // A picture beside all lines of its page would stand in the way of their columns.
  const isBeside = own => item => {
    const lines = own.filter(({ line }) => line);
    return (
      item.atom?.kind === 'figure' &&
      lines.every(({ box }) => box[1] > item.box[1] - 5 && box[3] < item.box[3] + 5)
    );
  };
  const parts = sides.flatMap(own => [
    own.filter(isBeside(own)),
    own.filter(item => !isBeside(own)(item))
  ]);
  return [first, ...parts].filter(own => own.length);
}
