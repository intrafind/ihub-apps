// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Rows of a drawn table for which nothing is drawn.
 *
 * - Only the first column has them: `of which:` between two rows of values. Where every row of values
 *   has a ground of its own, the names of all rows seem to be one cell.
 * - The values of a row have a cell as high as the row and the name of the group above it.
 * - The borders of form fields are their lines. The fields of all rows seem to stand in one cell.
 *
 * @module services/documents/accessibility/engine/structure/rowGaps
 */
import { linesOf } from './glyphs.js';
import { isNumeric } from './textTable.js';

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

const isDrawnIn = ({ glyphs }) => glyphs.some(({ isSpace }) => !isSpace);

/**
 * Values with a cell over two rows that both have a name of their own: `Homes` in a coloured bar
 * and `Finished` below it. The values belong to the name they are level with, not to the first.
 *
 * @param {{ cells: Object[], rows: number }} table - From the grid; its cells have `glyphs`.
 * @param {Object[]} walls
 * @returns {Object} The table with a cell for each of these rows.
 */
export function withLevelValues(table, walls) {
  const lined = new Map();
  const linesIn = cell => {
    if (!lined.has(cell)) lined.set(cell, linesOf(cell.glyphs, walls).lines);
    return lined.get(cell);
  };
  const names = table.cells.filter(({ column, rowSpan }) => column === 0 && rowSpan === 1);
  const parted = new Map();
  for (let row = 0; row < table.rows - 1; row += 1) {
    const own = names.filter(cell => (cell.row === row || cell.row === row + 1) && isDrawnIn(cell));
    const others = table.cells.filter(
      cell => cell.column > 0 && cell.row <= row + 1 && cell.row + cell.rowSpan > row
    );
    const values = others.filter(isDrawnIn);
    const isShared = values.every(cell => cell.row === row && cell.rowSpan === 2);
    if (own.length !== 2 || !values.length || !isShared) continue;
    const lines = values.flatMap(linesIn);
    if (!lines.some(({ text }) => isNumeric(text))) continue;
    const isLevel = name =>
      lines.every(line =>
        linesIn(name).some(({ base }) => Math.abs(base - line.base) < 0.35 * line.size)
      );
    const level = own.filter(isLevel);
    if (level.length !== 1) continue;
    for (const cell of values) parted.set(cell, level[0].row);
  }
  if (!parted.size) return table;
  const cells = table.cells.flatMap(cell => {
    if (!parted.has(cell)) return [cell];
    return [cell.row, cell.row + 1].map(row => {
      const name = names.find(own => own.row === row);
      const box = [cell.box[0], name.box[1], cell.box[2], name.box[3]];
      return { ...cell, row, rowSpan: 1, box, glyphs: row === parted.get(cell) ? cell.glyphs : [] };
    });
  });
  return { ...table, cells };
}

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
      return text.length < 40 && (/^(?:19|20)\d\d$/.test(text) || /^\p{L}{3}/u.test(text));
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
