// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A timetable or a price list that goes on below itself and does not say the names of its rows once
 * more: `With sauna`, and then only the prices. Whoever sees it looks up to the first part.
 *
 * The parts become one table, and each value of a later part says which names count for it: the one
 * of its row and the ones of its column in the first part, and the title of its own part. Nothing
 * is written that the page does not say. This is done only when the rows match for sure.
 *
 * @module services/documents/accessibility/engine/structure/laterParts
 */
import { around, isBold, leastOf, median, mostOf } from './glyphs.js';
import { textOf } from './headings.js';
import { headOf } from './nodes.js';
import { isNumeric } from './textTable.js';

/** Fewer rows are like each other by chance. */
const FEWEST_ROWS = 3;
/** Of the height of a letter: how far rows and columns can be off. */
const LEVEL = 0.35;
const BESIDE = 1.2;
const LONGEST_TITLE = 60;
/** Of the step of the rows: the widest space between two parts. */
const WIDEST_GAP = 5;

const linesIn = ({ blocks }) => blocks.flatMap(({ lines = [] }) => lines);
const wordsIn = cell => textOf(linesIn(cell)).trim();
const isPlain = cell =>
  cell.rowSpan === 1 &&
  cell.colSpan === 1 &&
  cell.blocks.every(({ kind, mark }) => kind === 'text' && !mark) &&
  linesIn(cell).every(({ turn }) => !turn);
const isTitle = text =>
  /\p{L}{3}/u.test(text) && text.length < LONGEST_TITLE && !/[.;]$/.test(text);

/** The filled cells of each row. */
const rowsIn = ({ cells, rows }) =>
  Array.from({ length: rows }, (_, row) => cells.filter(cell => cell.row === row && wordsIn(cell)));
const baseOf = cells => median(cells.flatMap(linesIn).map(({ base }) => base));
const middleOf = cell => {
  const lines = linesIn(cell);
  return (leastOf(lines.map(({ u0 }) => u0)) + mostOf(lines.map(({ u1 }) => u1))) / 2;
};

/** The first part: its head, and rows that all have a name and numbers. Or null. */
function firstOf(table) {
  if (table.columns < 3 || table.rows < FEWEST_ROWS || table.isMelted) return null;
  const rows = rowsIn(table);
  const head = headOf(table).rows;
  const isNamed = own =>
    own.length > 1 &&
    own.every(isPlain) &&
    own[0].column === 0 &&
    /\p{L}{2}/u.test(wordsIn(own[0])) &&
    own.slice(1).every(cell => isNumeric(wordsIn(cell)));
  let end = head;
  while (end < rows.length && isNamed(rows[end])) end += 1;
  if (end - head < FEWEST_ROWS) return null;
  const isInHead = ({ row, rowSpan }) => row + rowSpan <= head;
  if (!rows.slice(0, head).flat().every(isInHead)) return null;
  const names = rows.slice(head, end).map(own => own[0]);
  if (new Set(names.map(wordsIn)).size < names.length) return null;
  return {
    head,
    end,
    rows: rows.slice(head, end),
    heads: rows.slice(0, head),
    rest: rows.slice(end)
  };
}

const sizeOf = first =>
  median(
    first.rows
      .flat()
      .flatMap(linesIn)
      .map(({ size }) => size)
  );
const stepOf = ({ rows }) =>
  (baseOf(rows[0].slice(1)) - baseOf(rows.at(-1).slice(1))) / (rows.length - 1);

/**
 * A later part at the start of these rows, or null: a title over it, names of its columns as many
 * as in the first part, and the same rows without their names.
 */
function laterAt(rows, first) {
  const { head, rows: named } = first;
  const size = sizeOf(first);
  const count = named.length;
  let at = 0;
  let title = null;
  if (rows[0]?.length === 1 && isTitle(wordsIn(rows[0][0]))) {
    title = rows[0][0];
    at = 1;
  }
  const isValues = own =>
    own.length > 0 &&
    own.every(cell => cell.column > 0 && isPlain(cell) && isNumeric(wordsIn(cell)));
  const isSame = own => {
    if (own.length !== count || !own.every(isValues)) return false;
    const [top, below] = [named, own].map(part =>
      part.map(cells => baseOf(cells.slice(part === named ? 1 : 0)))
    );
    return top.every(
      (base, row) => Math.abs(top[0] - base - (below[0] - below[row])) < LEVEL * size
    );
  };
  // Without a head of its own the columns are the ones of the first part, and only a title tells
  // the two apart.
  const isInLine = own => {
    const places = new Map(named.flat().map(cell => [cell.column, middleOf(cell)]));
    return own
      .flat()
      .every(
        cell => Math.abs((places.get(cell.column) ?? Infinity) - middleOf(cell)) < BESIDE * size
      );
  };
  const plain = rows.slice(at, at + count);
  if (isSame(plain) && (title || !head) && isInLine(plain))
    return { title, heads: [], rows: plain, end: at + count };
  const heads = rows.slice(at, at + head);
  const own = rows.slice(at + head, at + head + count);
  const isBodyBold = own.flat().flatMap(linesIn).some(isBold);
  const isHead = cells =>
    cells.length > 0 &&
    cells.every(
      cell =>
        cell.column > 0 &&
        (!isNumeric(wordsIn(cell)) || (!isBodyBold && linesIn(cell).every(isBold)))
    );
  const isNamed = cell =>
    heads
      .flat()
      .some(({ column, colSpan }) => column <= cell.column && column + colSpan > cell.column);
  if (!head || !heads.every(isHead) || !isSame(own) || !own.flat().every(isNamed)) return null;
  return { title, heads, rows: own, end: at + head + count };
}

/** All later parts in these rows, or an empty list when a row is left. */
function partsIn(rows, first) {
  const parts = [];
  let at = 0;
  while (at < rows.length) {
    const part = laterAt(rows.slice(at), first);
    if (!part) return [];
    parts.push(part);
    at += part.end;
  }
  return parts;
}

/**
 * The next table below the last rows so far, with the columns it has in the first part, and the
 * title before it.
 */
function nextBelow(blocks, index, first, lowest) {
  const table = blocks[index];
  const texts = [];
  let at = index + 1;
  if (blocks[at]?.kind === 'text') {
    texts.push(blocks[at]);
    at += 1;
  }
  const next = blocks[at];
  if (next?.kind !== 'table' || next.isMelted || next.columns > table.columns) return null;
  const isLine = ({ lines, mark, isTurned, isNote }) =>
    lines.length === 1 && !mark && !isTurned && !isNote && !lines[0].turn && isTitle(lines[0].text);
  if (!texts.every(isLine)) return null;
  const size = sizeOf(first);
  const own = next.cells.filter(wordsIn);
  const lines = own.flatMap(linesIn);
  const low = leastOf(lowest.flatMap(linesIn).map(({ base }) => base));
  const high = mostOf(lines.map(({ base }) => base));
  if (!own.length || high > low || low - high > WIDEST_GAP * stepOf(first)) return null;
  if (texts.some(({ lines: [{ base }] }) => base > low || base < high)) return null;
  // The place of the names is free: its first column stands below the values.
  const nameless = !own.some(({ column }) => column === 0);
  const places = new Map(first.rows.flat().map(cell => [cell.column, middleOf(cell)]));
  const shift = nameless ? 0 : 1;
  if (next.columns + shift > table.columns) return null;
  const begin = leastOf(lines.map(({ u0 }) => u0));
  const ends = first.rows.map(([cell]) => linesIn(cell)[0].u0);
  if (begin < mostOf(ends) + 2 * size || begin > places.get(1) + 4 * size) return null;
  const cells = next.cells
    .filter(cell => cell.column + shift < table.columns)
    .map(cell => ({ ...cell, column: cell.column + shift }));
  return { next, texts, cells, rows: next.rows };
}

/** The parts as rows of one table, each value with the names that count for it. */
function join(table, first, parts) {
  const { head, end, heads, rows: named } = first;
  const keep = table.cells.filter(({ row }) => row < end);
  const tokenOf = cell => (cell.token ??= {});
  const over = (own, { column }) =>
    own.flat().filter(cell => cell.column <= column && cell.column + cell.colSpan > column);
  let row = end;
  for (const { title, heads: own, rows } of parts) {
    const start = row;
    if (title) {
      keep.push(
        Object.assign(title, {
          row,
          column: 0,
          colSpan: table.columns,
          rowSpan: 1,
          isName: true
        })
      );
      row += 1;
    }
    for (const cells of own) {
      for (const cell of cells) keep.push(Object.assign(cell, { row, isHead: true }));
      row += 1;
    }
    rows.forEach((cells, at) => {
      const [name] = named[at];
      for (const cell of cells) {
        const names = [...(title ? [title] : []), name, ...over(own.length ? own : heads, cell)];
        keep.push(Object.assign(cell, { row, headers: names.map(tokenOf) }));
      }
      row += 1;
    });
    (table.partRows ??= []).push(start);
  }
  // The place of the names, and what has no value, is an empty cell.
  for (let at = end; at < row; at += 1) {
    const own = keep.filter(cell => cell.row === at);
    for (let column = 0; column < table.columns; column += 1) {
      if (own.some(cell => cell.column <= column && cell.column + cell.colSpan > column)) continue;
      keep.push({ row: at, rowSpan: 1, column, colSpan: 1, box: null, blocks: [] });
    }
  }
  Object.assign(table, {
    cells: keep,
    rows: row,
    headRows: head,
    headColumns: 1,
    isHeadless: !head
  });
  table.box = around([
    table.box,
    ...keep.flatMap(linesIn).map(({ u0, v0, u1, v1 }) => [u0, v0, u1, v1])
  ]);
}

/**
 * @param {Object[]} blocks - Of a page, its tables with their names.
 * @returns {Object[]} The blocks with the later parts in their tables.
 */
export function nameLaterParts(blocks) {
  const result = [...blocks];
  for (let index = 0; index < result.length; index += 1) {
    const table = result[index];
    const first = table.kind === 'table' ? firstOf(table) : null;
    if (!first) continue;
    let parts = first.rest.length ? partsIn(first.rest, first) : [];
    if (first.rest.length && !parts.length) continue;
    const next = () => nextBelow(result, index, first, (parts.at(-1) || first).rows.at(-1));
    for (let found = next(); found; found = next()) {
      const { texts, cells, rows } = found;
      // The title is the first row of its part.
      const title = { blocks: texts, colSpan: 1, rowSpan: 1, column: 0, box: null };
      const own = [...(texts.length ? [[title]] : []), ...rowsIn({ cells, rows })];
      const more = partsIn(own, first);
      if (!more.length) break;
      parts = [...parts, ...more];
      for (const block of [...texts, found.next]) result.splice(result.indexOf(block), 1);
    }
    if (parts.length) join(table, first, parts);
  }
  return result;
}
