// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The classes of a map often stand in columns of their own: `-7,5`, `bis unter`, `-2,5`. Here the
 * pieces of each class become one line again, and all lines begin at one edge. Without this, the
 * sign of the class stands beside a number, and the legend is a list of `bis unter`.
 *
 * @module services/documents/accessibility/engine/classRows
 */
import { join } from './boxes.js';
import { textIn } from './letters.js';

/** `bis unter`, `7,5 bis unter`, `und darüber`. */
const RANGE =
  /^(?:[-−–+]?\s?\d[\d.,]*\s)?(?:bis(?: unter)?|unter|über|von|ab|weniger als|mehr als|(?:oder|und) (?:mehr|darüber|weniger)|to(?: under)?|under|over|less than|more than|(?:or|and) (?:more|over|above|less))(?=$|\s)/iu;
const WANTS_NUMBER = /(?:^|\s)(?:bis|unter|über|von|ab|als|to|under|over|than)$/iu;
const NUMBER = /^[-−–+]?\s?\d[\d.,\s]*(?:%|€)?$/u;
const BEGINS_WITH_NUMBER = /^[-−–+]?\s?\d/u;
const WORD = /\p{L}{3}/u;
const FEWEST_ROWS = 3;
/** In heights of a letter. */
const GAP = 3;
const OFF_LINE = 0.2;
const ROW_STEP = 2.5;
/** In heights of a letter: how far a class without a first number, as `unter 2`, may be moved in. */
const MOVED_IN = 7;

const isInRow = (one, other) =>
  Math.abs(one.size - other.size) < 0.5 &&
  Math.abs(one.box[1] - other.box[1]) < OFF_LINE * one.size;

/** The pieces of the class this word belongs to, from the left. */
function piecesOf(word, lines) {
  const row = lines
    .filter(line => !line.isTurned && isInRow(line, word))
    .sort((a, b) => a.box[0] - b.box[0]);
  const pieces = [word];
  let at = row.indexOf(word);
  const isClose = (left, right) => right.box[0] - left.box[2] < GAP * word.size;
  const before = row[at - 1];
  if (before && NUMBER.test(before.text) && isClose(before, word)) pieces.unshift(before);
  for (at += 1; at < row.length && isClose(pieces.at(-1), row[at]); at += 1) {
    const isWanted = WANTS_NUMBER.test(pieces.at(-1).text) && BEGINS_WITH_NUMBER.test(row[at].text);
    const isNamed = !WANTS_NUMBER.test(pieces.at(-1).text) && WORD.test(row[at].text);
    if (!isWanted && !isNamed && !RANGE.test(row[at].text)) break;
    pieces.push(row[at]);
  }
  return pieces;
}

/**
 * @param {Object[]} lines - From `linesOf`.
 * @returns {Object[]} The same lines, with each class of three or more under each other as one.
 */
export function joinClasses(lines) {
  const words = lines.filter(({ text, isTurned }) => !isTurned && RANGE.test(text));
  if (words.length < FEWEST_ROWS) return lines;
  const used = new Set();
  const rows = [];
  for (const word of words.sort((a, b) => b.box[3] - a.box[3] || a.box[0] - b.box[0])) {
    if (used.has(word)) continue;
    const pieces = piecesOf(word, lines).filter(piece => !used.has(piece));
    pieces.forEach(piece => used.add(piece));
    rows.push({ pieces, size: word.size, box: pieces.map(({ box }) => box).reduce(join) });
  }
  const columns = [];
  for (const row of rows) {
    const column = columns.find(own => {
      const last = own.at(-1);
      const step = last.box[1] - row.box[1];
      return (
        Math.abs(last.size - row.size) < 0.5 &&
        step > 0.5 * row.size &&
        step < ROW_STEP * row.size &&
        Math.abs(last.box[0] - row.box[0]) < MOVED_IN * row.size &&
        row.box[0] < last.box[2] &&
        last.box[0] < row.box[2]
      );
    });
    if (column) column.push(row);
    else columns.push([row]);
  }
  const joined = new Map();
  for (const column of columns) {
    if (column.length < FEWEST_ROWS || !column.some(({ pieces }) => pieces.length > 1)) continue;
    const left = Math.min(...column.map(({ box }) => box[0]));
    for (const { pieces, size, box } of column) {
      const line = {
        text: textIn(pieces),
        box: [left, box[1], box[2], box[3]],
        size
      };
      pieces.forEach(piece => joined.set(piece, line));
    }
  }
  return joined.size ? [...new Set(lines.map(line => joined.get(line) || line))] : lines;
}
