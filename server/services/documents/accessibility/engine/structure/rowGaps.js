// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Rows of a drawn table for which nothing is drawn.
 *
 * - Only the first column has them: `of which:` between two rows of values. Where every row of values
 *   has a ground of its own, the names of all rows seem to be one cell.
 * - The borders of form fields are their lines. The fields of all rows seem to stand in one cell.
 *
 * @module services/documents/accessibility/engine/structure/rowGaps
 */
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

/** The levels of fields that stand in rows, from the top. */
function levelsOf(fields) {
  const levels = [];
  for (const field of [...fields].sort((a, b) => b.place[3] - a.place[3])) {
    const [, low, , high] = field.place;
    const level = levels.at(-1);
    if (level && (low + high) / 2 > level.low) level.fields.push(field);
    else levels.push({ low, high, fields: [field] });
  }
  return levels;
}

/**
 * @param {{ cells: Object[], rows: number, columns: number }} table - From the grid.
 * @returns {Object} The table with a row for each row of fields in a cell over all columns.
 */
export function withRowsOfFields(table) {
  const { cells, rows, columns } = table;
  const whole = cells.filter(
    ({ row, rowSpan, colSpan }) => row + rowSpan === rows && rowSpan === 1 && colSpan === columns
  );
  const [cell] = whole;
  if (!cell || columns < 2 || !cell.glyphs.every(({ form, isSpace }) => form || isSpace)) {
    return table;
  }
  const edges = Array.from({ length: columns }, (_, at) => {
    const own = cells.find(({ column, colSpan }) => column === at && colSpan === 1);
    return own && [own.box[0], own.box[2]];
  });
  if (!edges.every(Boolean)) return table;
  const levels = levelsOf(cell.glyphs.filter(({ form }) => form));
  const placed = levels.map(({ fields }) =>
    edges.map(([left, right]) =>
      fields.filter(({ place }) => place[0] > left - 3 && place[2] < right + 3)
    )
  );
  const isGrid = placed.every((row, at) =>
    row.every(own => own.length === 1 && levels[at].fields.length === columns)
  );
  if (levels.length < 2 || !isGrid) return table;
  const [, bottom, , top] = cell.box;
  const cuts = levels.map(({ low }, at) =>
    at + 1 < levels.length ? (low + levels[at + 1].high) / 2 : bottom
  );
  const own = placed.flatMap((row, at) =>
    row.map((glyphs, column) => ({
      row: cell.row + at,
      rowSpan: 1,
      column,
      colSpan: 1,
      box: [edges[column][0], cuts[at], edges[column][1], at ? cuts[at - 1] : top],
      glyphs
    }))
  );
  return {
    ...table,
    cells: [...cells.filter(other => other !== cell), ...own],
    rows: rows + levels.length - 1
  };
}
