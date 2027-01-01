// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Addresses, opening hours and other short texts that stand beside each other, each of them read
 * from its top to its end. Their lines stand level, so they look like the rows of a table. Row by
 * row, the postal address of one office is mixed with the street of another.
 *
 * @module services/documents/accessibility/engine/structure/cards
 */
import { median } from './glyphs.js';
import { isNumeric } from './textTable.js';

const TOWN = /^(?:[A-Z]{1,2}[- ]?)?\d{5} \p{Lu}/u;
/** How to reach somebody, with its value: a name such as `Phone` alone is the name of a row. */
const REACHED =
  /^(?:(?:tel(?:efon)?|phone|fax|telefax|mobil(?:e|telefon)?)\b[.:]{0,2}\s?[+(\d]|(?:e-?mail:?\s?)?\S+@\S+\.\p{L}{2,}$|(?:https?:\/\/|www\.)\S+$)/iu;
/** A card has its name, its street and its town. */
const FEWEST_LINES = 3;
/** Of the lines of a column: more of them are a list of numbers or addresses. */
const MOST_REACHED = 0.6;
/** Of the usual letters: a title that begins in the middle of one column. */
const TITLE = 1.45;
/** Of the lines beside a title: numbers alone. */
const MOST_VALUES = 0.1;

const isReached = ({ text }) => TOWN.test(text) || REACHED.test(text.trim());

/** Whether a column tells by itself who or what it is about, and where that is. */
function isCard(lines) {
  if (lines.length < FEWEST_LINES) return false;
  const found = lines.filter(isReached).length;
  return found > 0 && found <= MOST_REACHED * lines.length && /\p{L}{3}/u.test(lines[0].text);
}

/** Whether a column has a title in large letters below its first line, and no other one beside it. */
function hasTitle(lines, others, usual) {
  return lines
    .slice(1)
    .some(
      ({ size, text, base }) =>
        size > TITLE * usual &&
        /\p{L}{4}/u.test(text) &&
        !others.some(line => line.size > TITLE * usual && Math.abs(line.base - base) < 2 * size)
    );
}

/** Cards beside each other. The names of the rows of a table would stand in the first column. */
function areAddresses(columns) {
  const [first, ...others] = columns.filter(({ length }) => length);
  return Boolean(first) && isCard(first) && others.some(isCard);
}

/**
 * @param {Object[][]} columns - Items of a group by column.
 * @returns {boolean} Whether each column is a text of its own, for sure.
 */
export function areCards(columns) {
  const own = columns
    .map(column => column.flatMap(({ line }) => (line && !line.turn ? [line] : [])))
    .map(lines => lines.sort((a, b) => b.base - a.base));
  const filled = own.filter(({ length }) => length);
  if (filled.length < 2) return false;
  if (areAddresses(filled)) return true;
  // Numbers and marks beside notes, steps or answers belong to them.
  if (filled.some(lines => !lines.some(({ text }) => /\p{L}{3}/u.test(text)))) return false;
  // Names and values around a title can be the labels of a chart.
  const all = filled.flat();
  if (all.filter(({ text }) => isNumeric(text.trim())).length > MOST_VALUES * all.length)
    return false;
  const usual = median(filled.flat().map(({ size }) => size));
  return filled.some(
    (lines, at) => at > 0 && hasTitle(lines, filled.toSpliced(at, 1).flat(), usual)
  );
}

const linesIn = ({ blocks }) => blocks.flatMap(({ lines = [] }) => lines);

/**
 * A table of a page that is none: one address in each column, and each of its lines in a row of its
 * own.
 *
 * @param {Object} block
 * @returns {Object[]} Its texts column by column, or the block as it is.
 */
export function cardsApart(block) {
  if (block.kind !== 'table' || block.rows < FEWEST_LINES) return [block];
  const { cells, columns } = block;
  if (cells.some(cell => cell.rowSpan > 1 || linesIn(cell).length > 2)) return [block];
  const own = Array.from({ length: columns }, (_, column) =>
    cells.filter(cell => cell.column === column).sort((a, b) => a.row - b.row)
  );
  const isCut = own.flat().some(({ blocks }) => blocks.some(({ kind }) => kind !== 'text'));
  const lines = own.map(column => column.flatMap(linesIn));
  if (isCut || !areAddresses(lines)) return [block];
  return own.flatMap(column => column.flatMap(({ blocks }) => blocks));
}
