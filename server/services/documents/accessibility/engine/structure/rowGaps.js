// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Rows of a drawn table for which nothing is drawn. Only the first column has them: `of which:`
 * between two rows of values. Where every row of values has a ground of its own, the names of all
 * rows seem to be one cell.
 *
 * @module services/documents/accessibility/engine/structure/rowGaps
 */
import { YEAR } from '../letters.js';
import { linesOf } from './glyphs.js';

/** So many rows must stand level with a name before a gap between two of them counts. */
const FEWEST_ROWS = 4;
const MOST = 0.75;

/**
 * @param {{ cells: Object[], rows: number }} table - From the grid; its cells have `glyphs`.
 * @param {Object[]} walls
 * @returns {Object} The table with a row for each gap that holds a name.
 */
export function withRowsInGaps(table, walls) {
  const ranges = Array.from({ length: table.rows }, () => null);
  for (const { row, rowSpan, box } of table.cells) {
    if (rowSpan > 1) continue;
    const [low, high] = ranges[row] || [Infinity, -Infinity];
    ranges[row] = [Math.min(low, box[1]), Math.max(high, box[3])];
  }
  const gaps = new Map();
  for (const { row, rowSpan, glyphs } of table.cells) {
    if (rowSpan < FEWEST_ROWS || glyphs.some(({ turn, isSpace }) => turn && !isSpace)) continue;
    const { lines } = linesOf(glyphs, walls);
    const named = new Set();
    const between = new Map();
    for (const { base, size } of lines) {
      const middle = base + 0.3 * size;
      for (let at = row; at < row + rowSpan; at += 1) {
        const [low, high] = ranges[at] || [];
        if (middle > low && middle < high) named.add(at);
        const next = at + 1 < row + rowSpan ? ranges[at + 1] : null;
        if (next && middle < low && middle > next[1]) between.set(at, [next[1], low]);
      }
    }
    if (named.size >= Math.max(FEWEST_ROWS, MOST * rowSpan))
      for (const [at, gap] of between) gaps.set(at, gap);
  }
  if (!gaps.size) return table;
  const before = row => [...gaps.keys()].filter(at => at < row).length;
  const cells = table.cells.map(cell => {
    const end = cell.row + cell.rowSpan;
    const row = cell.row + before(cell.row);
    // What reaches over a gap reaches over the new row, too.
    return { ...cell, row, rowSpan: end - 1 + before(end - 1) - row + 1 };
  });
  for (const [at, [low, high]] of gaps) {
    for (const { row, rowSpan, column, colSpan, box } of table.cells) {
      if (row + rowSpan - 1 !== at) continue;
      const own = { row: at + 1 + before(at), rowSpan: 1, column, colSpan };
      cells.push({ ...own, box: [box[0], low, box[2], high], glyphs: [] });
    }
  }
  return { ...table, cells, rows: table.rows + gaps.size };
}

const isDrawnIn = ({ glyphs }) => glyphs.some(({ isSpace }) => !isSpace);

/**
 * Names of columns that stand below a first row or two that do not fill the columns: the area of a
 * town, and then `2017`, `2018` over the values. The rows from there on are a table with a head.
 *
 * @param {{ cells: Object[], rows: number, columns: number }} table - From the grid.
 * @param {Object[]} walls
 * @returns {Object[]} The table, or its two parts.
 */
export function partedAtNames(table, walls) {
  const { cells, rows, columns } = table;
  const textOf = cell =>
    linesOf(cell.glyphs, walls)
      .lines.map(({ text }) => text)
      .join(' ');
  const filled = at => cells.filter(cell => cell.row === at && isDrawnIn(cell));
  const isNames = at => {
    const own = filled(at);
    const isName = cell => {
      const text = textOf(cell);
      return text.length < 40 && (YEAR.test(text) || /^\p{L}{3}/u.test(text));
    };
    return (
      own.length === columns - 1 &&
      own.every(({ column, rowSpan, colSpan }) => column > 0 && rowSpan === 1 && colSpan === 1) &&
      own.every(isName)
    );
  };
  if (columns < 4 || rows < 6) return [table];
  const at = [1, 2].find(isNames);
  if (!at || cells.some(({ row, rowSpan }) => row < at && row + rowSpan > at)) return [table];
  const above = Array.from({ length: at }, (_, row) => filled(row));
  const isShort = own => own.length > 0 && own.length < 3;
  const below = filled(at + 1).length + filled(at + 2).length + filled(at + 3).length;
  if (!above.every(isShort) || below < columns) return [table];
  const upper = cells.filter(({ row }) => row < at);
  const lower = cells.filter(({ row }) => row >= at).map(cell => ({ ...cell, row: cell.row - at }));
  return [
    { ...table, cells: upper, rows: at },
    { ...table, cells: lower, rows: rows - at, headRows: 1 }
  ];
}
