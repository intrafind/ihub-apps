// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables with nothing but words, without lines: measures and who is responsible, members and their
 * deputies. No number tells that they are tables, and the file can write them column by column.
 * Their rows do: what stands beside each other begins and ends together, whatever its length.
 *
 * Columns of a running text, cards with addresses and lists side by side are no tables.
 *
 * @module services/documents/accessibility/engine/structure/alignedRows
 */
import { around, isBold, last, leastOf, median, mostOf } from './glyphs.js';
import { isNumeric } from './textTable.js';

const MARK = /^(?:[•◦▪▫‣●○■□►▶➢\uE000-\uF8FF\uFFFD\-–—*·]|\(?\d{1,3}[.)]|\(?[a-z][.)])\s/u;
const ENDED = /[.!?:;]["“”»)]?$/;
const TOWN = /^(?:[A-Z]{1,2}[- ]?)?\d{5} \p{Lu}/u;
const REACHED = /^(?:tel|fax|phone|e-?mail|mobil|internet|www\.)|@/i;
const textOf = lines => lines.map(({ text }) => text).join(' ');
const share = (items, test) => items.filter(test).length / items.length;

/** The usual step from line to line in the columns. */
function stepIn(columns) {
  const steps = columns.flatMap(lines =>
    lines
      .slice(1)
      .map((line, at) => lines[at].base - line.base)
      .filter((step, at) => step > 0.8 * lines[at].size)
  );
  return leastOf(steps);
}

/** How wide the first word of a line is. */
function firstWord({ drawn }) {
  const end = drawn.findIndex(({ isWord }, at) => at && isWord);
  return (end < 0 ? last(drawn) : drawn[end - 1]).u1 - drawn[0].u0;
}

/** Whether a line begins something new in its column. */
function startsNew(lines, at, step, edge) {
  if (!at) return true;
  const [before, line] = [lines[at - 1], lines[at]];
  if (before.base - line.base > 1.2 * step || isBold(before) !== isBold(line)) return true;
  if (/^\p{Ll}/u.test(line.text) || /[\p{L}/]-$/u.test(before.text)) return false;
  return MARK.test(line.text) || before.u1 + firstWord(line) + 0.4 * line.size < edge;
}

/** The lines of all columns in rows that a gap over the full width parts, from the top. */
function rowsByGap(entries, step) {
  const rows = [];
  for (const entry of entries) {
    const row = last(rows);
    if (row && last(row).line.base - entry.line.base < 1.2 * step) row.push(entry);
    else rows.push([entry]);
  }
  return rows;
}

/**
 * The lines of all columns in rows that begin where something new begins in every column. In two
 * texts side by side that happens here and there, in a table it is the rule.
 *
 * @returns {Object[][]} With `isUnsure` when something begins in between as well, `isLoose` when
 *   that happens often.
 */
function rowsByStart(entries, columns, step) {
  const edges = columns.map(lines => mostOf(lines.map(({ u1 }) => u1)));
  const starts = columns.map((lines, column) =>
    lines.filter((_, at) => startsNew(lines, at, step, edges[column]))
  );
  const isNear = (a, b) => Math.abs(a.base - b.base) < 0.3 * a.size;
  // Of a narrow column nobody knows its edge: a line that leaves some room can be the last one.
  const fits = (own, column, line) => {
    const at = own.findIndex(other => isNear(line, other));
    if (at < 1 || starts[column].includes(own[at])) return at >= 0;
    const room = edges[column] - own[at - 1].u1;
    return /^[^\p{Ll}]/u.test(own[at].text) && room > 0.4 * firstWord(own[at]);
  };
  const isStart = line =>
    columns.every((own, column) => fits(own, column, line)) &&
    share(starts, own => own.some(other => isNear(line, other))) >= 0.5;
  const tops = columns[0].filter(isStart);
  const all = starts.flat();
  const inRow = share(all, line => tops.some(top => isNear(line, top)));
  const isEven = top => starts.every(own => own.some(other => isNear(top, other)));
  if (inRow < 0.7 || share(tops, isEven) < 0.8) return [];
  const rows = tops.map(() => []);
  for (const entry of entries) {
    const at = tops.findLastIndex(({ base, size }) => entry.line.base < base + 0.3 * size);
    if (at < 0) return [];
    rows[at].push(entry);
  }
  return Object.assign(rows, { isUnsure: inRow < 0.95, isLoose: inRow < 0.8 });
}

/** Whether a line looks like the heading of the one below it. */
const isHeadOver = (line, next) =>
  line.size > 1.1 * next.size || (isBold(line) && !isBold(next)) || /:$/.test(line.text);

/**
 * Whether what stands in the rows are parts of one entry. Cards have a name and several lines each,
 * and two languages side by side have long texts on both sides.
 */
function areCells(grid) {
  const columns = grid[0].map((_, column) => grid.map(row => row[column]));
  const body = columns.map(cells => cells.slice(1).filter(({ length }) => length));
  if (body.some(({ length }) => length < 2)) return false;
  const headed = body.filter(cells => {
    const long = cells.filter(({ length }) => length > 1);
    return long.length > 1 && share(long, ([first, next]) => isHeadOver(first, next)) > 0.5;
  });
  if (headed.length > 1) return false;
  // Headings in more than one column: each is a text of its own.
  const isStrong = lines => lines.some(isBold);
  const strong = body.map(cells => share(cells, isStrong));
  if (strong.filter(own => own > 0 && own < 1).length > 1) return false;
  if (isContents(columns)) return false;
  const isList = lines => lines.filter(({ text }) => MARK.test(text)).length > 1;
  if (share(body.flat(), isList) > 0.15) return false;
  const texts = body.map(cells => cells.map(textOf));
  if (texts.some(isContact) || !areWords(texts.flat())) return false;
  const counts = body.map(cells => median(cells.map(({ length }) => length)));
  const lengths = texts.map(own => median(own.map(text => text.length)));
  if (leastOf(counts) > 2 || leastOf(lengths) > 60) return false;
  // A sentence does not go on from one row to the next.
  const cut = columns.flatMap(cells =>
    cells
      .slice(1)
      .filter(
        (lines, at) =>
          /^\p{Ll}{2}/u.test(lines[0]?.text) && cells[at].length && !ENDED.test(textOf(cells[at]))
      )
  );
  return cut.length < 0.15 * grid.length * columns.length;
}

/** Whether a column is an address or how to reach somebody: its lines belong together. */
function isContact(texts) {
  const found = texts.filter(text => TOWN.test(text) || REACHED.test(text)).length;
  return found > 0 && found < 0.7 * texts.length;
}

/** Whether most cells have a word: not the signs that a picture was read as. */
const areWords = texts => share(texts, text => /\p{L}{3}/u.test(text)) > 0.5;

/** Whether the first column counts the entries of a list, or dots lead to the pages of a contents. */
function isContents(columns) {
  const lines = columns.flat(2);
  if (share(lines, ({ text }) => /(?:[.·…_]\s?){4,}/.test(text)) > 0.1) return true;
  const [numbers, ...others] = [columns[0], columns.at(-1)].map(cells =>
    share(
      cells.filter(({ length }) => length),
      own => /^[\p{N}\p{P}\s]+$/u.test(textOf(own))
    )
  );
  return columns.length === 2 && (numbers > 0.5 || others[0] > 0.5);
}

/** Whether columns are signs with their texts: the entries of a list. */
const isMarks = cells =>
  share(
    cells.filter(({ length }) => length),
    lines => MARK.test(`${textOf(lines)} `) && textOf(lines).length < 5
  ) > 0.5;

function tableOf(items, grid) {
  const box = around(items.map(item => item.box));
  const cells = grid.flatMap((row, at) =>
    row.map((lines, column) => ({ row: at, column, rowSpan: 1, colSpan: 1, lines }))
  );
  return {
    box,
    order: leastOf(items.map(({ order }) => order)),
    atom: {
      kind: 'table',
      box,
      cells,
      rows: grid.length,
      columns: grid[0].length,
      isDrawn: false
    }
  };
}

/** The lines of each column from the top, or null where there is something else than lines. */
function linesOf(columns) {
  if (columns.length < 2 || columns.length > 8) return null;
  if (columns.some(column => column.length < 2)) return null;
  const isPlain = ({ line }) => line && !line.turn && !line.drawn.some(({ form }) => form);
  if (!columns.every(column => column.every(isPlain))) return null;
  return columns.map(column => column.map(({ line }) => line).sort((a, b) => b.base - a.base));
}

const gridOf = (rows, count) =>
  rows.map(row =>
    Array.from({ length: count }, (_, column) =>
      row.filter(entry => entry.column === column).map(({ line }) => line)
    )
  );

/** Whether the first row holds a bold name for each column, and the others are no such rows. */
function hasNames([names, ...others]) {
  const isName = ([line]) =>
    line && isBold(line) && /\p{L}{2}/u.test(line.text) && line.text.length < 40;
  return names.every(isName) && others.every(row => !row.every(([line]) => line && isBold(line)));
}

/**
 * A table whose cells have several lines: the rows are as high as their longest cell, and all
 * columns keep to them.
 *
 * @param {Object[][]} columns - Items of a group by column.
 * @returns {{ table?: Object, isUnsure?: boolean }} An item with a table as atom.
 */
export function wrappedTableOf(columns) {
  const lines = linesOf(columns);
  if (!lines) return {};
  const entries = lines
    .flatMap((own, column) => own.map(line => ({ line, column })))
    .sort((a, b) => b.line.base - a.line.base);
  const step = stepIn(lines);
  if (!Number.isFinite(step) || step > 2 * entries[0].line.size) return {};
  // Small words in the margin are notes to the text beside them.
  const sizes = lines.map(own => median(own.map(({ size }) => size)));
  if (columns.length === 2 && leastOf(sizes) < 0.9 * mostOf(sizes)) return {};
  let isUnsure = false;
  for (const rows of [rowsByGap(entries, step), rowsByStart(entries, lines, step)]) {
    if (rows.length < 4) continue;
    const grid = gridOf(rows, columns.length);
    const isFull = row => row.every(({ length }) => length);
    const isUneven = row => new Set(row.map(({ length }) => length)).size > 1;
    if (share(grid, isFull) < 0.8) continue;
    if (isMarks(grid.map(([first]) => first)) || !areCells(grid)) continue;
    if (rows.isLoose || grid.slice(1).filter(isUneven).length < 2) {
      // That does not prove the rows, but names above all columns speak for them.
      isUnsure ||= hasNames(grid);
      continue;
    }
    // Amounts below each other are rows of their own, whatever stands beside them.
    const isMelted = cell => cell.length > 1 && cell.every(({ text }) => isNumeric(text));
    const isInDoubt = rows.isUnsure || grid.some(row => row.some(isMelted));
    return isInDoubt ? { isUnsure: true } : { table: tableOf(columns.flat(), grid) };
  }
  return { isUnsure };
}

/**
 * Rows of words below names whose boxes tell the columns: each one starts with more room above it
 * than a text has between its lines, and has something in most columns on its first line.
 *
 * @param {Object[][]} columns - Items by column.
 * @returns {Object|null} The rows as a table.
 */
export function rowsBelowNames(columns) {
  const lines = columns.map(own => own.map(({ line }) => line).sort((a, b) => b.base - a.base));
  const entries = lines
    .flatMap((own, column) => own.map(line => ({ line, column })))
    .sort((a, b) => b.line.base - a.line.base);
  const step = stepIn(lines);
  if (!Number.isFinite(step) || entries.some(({ line }) => line.turn)) return null;
  const rows = rowsByGap(entries, step);
  const isRow = row => {
    const [{ line: top }] = row;
    const first = row.filter(({ line }) => top.base - line.base < 0.3 * top.size);
    return (
      first.some(({ column }) => !column) &&
      new Set(first.map(({ column }) => column)).size > 0.5 * columns.length
    );
  };
  if (rows.length < 4 || !rows.every(isRow)) return null;
  const grid = gridOf(rows, columns.length);
  const lengthOf = own => textOf(own).length;
  if (
    median(
      grid
        .flat()
        .filter(({ length }) => length)
        .map(lengthOf)
    ) > 60
  )
    return null;
  return tableOf(columns.flat(), grid).atom;
}

const isSorted = texts => texts.every((text, at) => !at || text.localeCompare(texts[at - 1]) >= 0);

/** Whether what two columns say differs in kind: names and dates, towns and sentences. */
function differ(a, b) {
  const digits = texts => share(texts, text => /\d/.test(text));
  const length = texts => median(texts.map(text => text.length));
  const repeats = texts => 1 - new Set(texts).size / texts.length;
  const [short, long] = [length(a), length(b)].sort((x, y) => x - y);
  return (
    Math.abs(digits(a) - digits(b)) > 0.6 ||
    long > 1.7 * short ||
    Math.abs(repeats(a) - repeats(b)) > 0.3
  );
}

/**
 * Columns with one line in each row, all at the same height. Two lists side by side look like
 * that as well: only names above all columns tell a table.
 *
 * @param {Object[][]} columns - Items of a group by column.
 * @param {boolean} isByRow - Whether the file goes on from column to column in each row.
 * @returns {{ table?: Object, isUnsure?: boolean }}
 */
export function levelTableOf(columns, isByRow) {
  const lines = linesOf(columns);
  if (!lines || lines[0].length < 4) return {};
  const entries = lines
    .flatMap((own, column) => own.map(line => ({ line, column })))
    .sort((a, b) => b.line.base - a.line.base);
  const rows = rowsByGap(entries, 0.3 * median(entries.map(({ line }) => line.size)));
  const grid = gridOf(rows, columns.length);
  const isFull = row => row.every(({ length }) => length === 1);
  if (rows.length < 4 || share(grid, isFull) < 0.9 || !isFull(grid[0])) return {};
  const hasHead = hasNames(grid);
  const texts = lines.map(own => own.slice(hasHead ? 1 : 0).map(({ text }) => text));
  if (texts.some(own => median(own.map(text => text.length)) > 40)) return {};
  if (texts.some(isContact) || !areWords(texts.flat())) return {};
  // One list that goes on in the next column, or blocks with names of their own.
  if (texts.length > 1 && isSorted(texts.flat())) return {};
  const heads = lines.map(
    own => own.slice(1, -1).filter((line, at) => isHeadOver(line, own[at + 2])).length
  );
  if (heads.filter(Boolean).length > 1) return {};
  if (texts.some(own => share(own, text => /^\p{Ll}/u.test(text)) > 0.3)) return {};
  if (hasHead && (isByRow || columns.length > 2)) return { table: tableOf(columns.flat(), grid) };
  const isMixed = texts.slice(1).some(own => differ(texts[0], own));
  return { isUnsure: !isByRow && (hasHead || isMixed) };
}
