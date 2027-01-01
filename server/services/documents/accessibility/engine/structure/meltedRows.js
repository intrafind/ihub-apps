// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Rows of a table that came into one: a cell with `1994` and `%`, the next ones with `642` above
 * `65.3`. In other places of the same table they stand apart. Whoever hears such a cell does not
 * know which value belongs to which name.
 *
 * They are parted where the names say it: one column has a name on the line of every value.
 *
 * @module services/documents/accessibility/engine/structure/meltedRows
 */
import { around, mostOf } from './glyphs.js';
import { isNumeric } from './textTable.js';
import { isRestOf } from './wrappedNames.js';

/** One cell with two values can be a value and its share. */
const FEWEST = 2;
/** Of the height of a letter: lines of one row. */
const LEVEL = 0.35;
/** Letters of the name of some rows. */
const LONGEST_GROUP = 48;
const CODE = /[,;/]$/;
const YEAR = /^(?:19|20)\d\d(?:\s?[/–-]\s?(?:\d\d){1,2})?$/;

const linesIn = ({ blocks }) => blocks.flatMap(({ lines = [] }) => lines);
const isValue = ({ text }) => isNumeric(text.trim()) && !CODE.test(text.trim());
const isNear = (a, b) => Math.abs(a.base - b.base) < LEVEL * Math.max(a.size, b.size);

/** The lines of a column as the texts of each level, from the top. */
function levelsOf(lines) {
  const levels = [];
  for (const line of [...lines].sort((a, b) => b.base - a.base)) {
    const level = levels.at(-1);
    if (level && isNear(level, line)) level.lines.push(line);
    else levels.push({ base: line.base, size: line.size, lines: [line] });
  }
  for (const level of levels) level.lines.sort((a, b) => a.u0 - b.u0);
  return levels;
}

/** Rows that a cell over several of them holds together, as `[first, last]`. */
function bandsOf({ cells, rows }) {
  const bands = [];
  for (let row = 0; row < rows; row += 1) {
    const end = mostOf(
      cells.filter(cell => cell.row === row).map(cell => row + (cell.rowSpan || 1) - 1)
    );
    const band = bands.at(-1);
    if (band && row <= band[1]) band[1] = Math.max(band[1], end);
    else bands.push([row, Math.max(row, end)]);
  }
  return bands;
}

/**
 * Lines between some cells only cut a row in two: what stands below such a line is level with a name
 * above it. Such rows belong to the band.
 */
function takeRowsBeside(table, band) {
  const linesAt = (from, to) =>
    table.cells
      .filter(({ row, rowSpan = 1 }) => row >= from && row + rowSpan - 1 <= to)
      .flatMap(cell => linesIn(cell).map(line => ({ line, column: cell.column })));
  const names = linesAt(...band).filter(({ line }) => !isValue(line));
  while (band[1] + 1 < table.rows) {
    const next = linesAt(band[1] + 1, band[1] + 1);
    const isBeside = ({ line, column }) =>
      names.some(name => name.column < column && isNear(name.line, line));
    if (!next.length || !next.every(isBeside)) break;
    band[1] += 1;
  }
}

/** What a band holds in each column, or null when that cannot be told. */
function columnsIn(table, [first, final]) {
  const cells = table.cells.filter(({ row }) => row >= first && row <= final);
  const columns = new Map();
  for (const cell of cells) {
    if (cell.blocks.some(({ kind, mark }) => kind !== 'text' || mark?.kind === 'form')) return null;
    const marked = cell.blocks.flatMap(({ mark, lines: own }) => (mark ? [own[0]] : []));
    const lines = linesIn(cell);
    if (lines.some(({ turn }) => turn)) return null;
    const own = columns.get(cell.column);
    if (own && own.colSpan !== cell.colSpan) return null;
    if (own) {
      own.cells.push(cell);
      own.lines.push(...lines);
      own.marked.push(...marked);
    } else {
      const { column, colSpan } = cell;
      columns.set(column, { column, colSpan, cells: [cell], lines, marked });
    }
  }
  const list = [...columns.values()].sort((a, b) => a.column - b.column);
  if (list.some(({ column, colSpan }, at) => list[at + 1]?.column < column + colSpan)) return null;
  for (const own of list) {
    own.levels = levelsOf(own.lines);
    own.isValues = own.lines.length > 0 && own.lines.every(isValue);
    own.isMelted = own.isValues && own.cells.some(cell => levelsOf(linesIn(cell)).length > 1);
  }
  return list;
}

/** `insgesamt`, `männlich`, `weiblich` are names, `Bau von Straßen` and `und Wegen` are one. */
function isGoingOn(above, below, edge) {
  const [upper, lower] = [above, below].map(({ lines }) => lines);
  const [words] = [
    upper
      .map(({ text }) => text)
      .join(' ')
      .trim()
  ];
  if (!/\s/.test(words) && !/-$/.test(words)) return false;
  return isRestOf(upper, lower, edge);
}

/**
 * The lines of the names for each level of the values, or null. A name can go on below the line of
 * its value or begin above it.
 */
function namesAt(names, values) {
  const { levels } = names;
  const at = values.map(value => levels.findIndex(level => isNear(level, value)));
  if (at.includes(-1)) return null;
  const edge = mostOf(names.lines.map(({ u1 }) => u1));
  const isMarked = ({ lines }) => lines.some(line => names.marked.includes(line));
  const goesOn = levels
    .slice(1)
    .map((level, above) => !isMarked(level) && isGoingOn(levels[above], level, edge));
  // Where the lines part: before each line that begins a name.
  const starts = [0];
  for (let value = 1; value < at.length; value += 1) {
    const between = [];
    for (let line = at[value - 1] + 1; line <= at[value]; line += 1) between.push(line);
    const open = between.filter(line => !goesOn[line - 1]);
    if (open.length === 1) starts.push(open[0]);
    else {
      // All values stand on the last line of their name, or all on the first.
      const isBelow = at[0] > 0 && at.at(-1) === levels.length - 1;
      const isAbove = at[0] === 0 && at.at(-1) < levels.length - 1;
      if (between.length < 2 || isBelow === isAbove) return null;
      starts.push(isBelow ? between[0] : between.at(-1));
    }
  }
  return starts.map((start, index) => levels.slice(start, starts[index + 1] ?? levels.length));
}

const boxOf = lines => around(lines.map(({ u0, v0, u1, v1 }) => [u0, v0, u1, v1]));

/** The rows of one band, parted, or null. `isUnsure`: there are several, and nobody can tell them. */
function partBand(table, band) {
  const columns = columnsIn(table, band);
  const melted = columns?.filter(({ isMelted, column }) => isMelted && column > 0) || [];
  if (melted.length < FEWEST) return null;
  const values = levelsOf(melted.flatMap(({ lines }) => lines));
  if (melted.flatMap(({ lines }) => lines).every(({ text }) => YEAR.test(text.trim()))) return null;
  const count = values.length;
  const isLevel = melted.every(({ levels }) => levels.length > 1);
  const unsure = isLevel ? { isUnsure: true } : null;
  if (count < band[1] - band[0] + 1) return null;
  const left = columns.filter(({ column }) => column < melted[0].column);
  const names = left.findLast(({ lines, isValues }) => lines.length && !isValues);
  const parts = names && namesAt(names, values);
  if (!parts) return unsure;
  const ranges = parts.map(own => [own.at(-1).base, own[0].base, own[0].size]);
  const rowOf = line =>
    ranges.findIndex(
      ([low, high, size]) => line.base > low - LEVEL * size && line.base < high + LEVEL * size
    );
  const made = [];
  for (const own of columns) {
    const { column, colSpan, lines, levels, cells } = own;
    const [model] = cells;
    const cellAt = (row, text, rowSpan = 1) => ({
      ...model,
      row: band[0] + row,
      rowSpan,
      column,
      colSpan,
      box: text.length
        ? boxOf(text)
        : [model.box?.[0], ranges[row][0], model.box?.[2], ranges[row][1]],
      glyphs: text.flatMap(({ glyphs }) => glyphs || []),
      blocks: text.length ? [{ kind: 'text', lines: text, mark: null }] : []
    });
    const rows = own === names ? parts : ranges.map(() => []);
    if (own !== names) {
      for (const level of levels) {
        const row = rowOf(level);
        if (row < 0) return unsure;
        rows[row].push(level);
      }
      if (own.isValues && column > names.column) {
        const isOff = levels.some(level => !values.some(value => isNear(value, level)));
        if (isOff || rows.some(({ length }) => length > 1)) return unsure;
      }
      const filled = rows.filter(({ length }) => length).length;
      const isText = lines.length > 0 && !own.isValues;
      if (isText && column > names.column && filled < count) return unsure;
      // The name of all these rows, right before their own names.
      const isGroup =
        isText &&
        filled < count &&
        rows[0].length > 0 &&
        lines.reduce((sum, { text }) => sum + text.length, 0) < LONGEST_GROUP &&
        !left.some(
          other => other.column > column && other.column < names.column && !other.lines.length
        );
      if (isGroup) {
        made.push(cellAt(0, lines, count));
        continue;
      }
    }
    rows.forEach((text, row) =>
      made.push(
        cellAt(
          row,
          text.flatMap(level => level.lines)
        )
      )
    );
  }
  return { cells: made, rows: count };
}

/**
 * Parts the rows of a table that came into one, in place.
 *
 * @param {Object} table - A block of a page, its cells with their texts.
 * @returns {boolean} Whether rows are left that nobody can part.
 */
export function partMeltedRows(table) {
  let isUnsure = false;
  for (const band of bandsOf(table).reverse()) {
    if (band[0] < (table.headRows || 0)) continue;
    takeRowsBeside(table, band);
    const parted = partBand(table, band);
    if (!parted) continue;
    if (parted.isUnsure) {
      isUnsure = true;
      continue;
    }
    const added = parted.rows - (band[1] - band[0] + 1);
    const others = table.cells.filter(({ row }) => row < band[0] || row > band[1]);
    for (const cell of others) if (cell.row > band[1]) cell.row += added;
    table.cells = [...others, ...parted.cells].sort((a, b) => a.row - b.row || a.column - b.column);
    table.rows += added;
  }
  return isUnsure;
}
