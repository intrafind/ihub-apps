// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a table is made of when it was read: columns glued together that the days of a calendar
 * part, an inner title cut by the lines between the columns, the number of the page taken for the
 * last row, and a second part below an inner title that has lost the names of its columns.
 *
 * @module services/documents/accessibility/engine/structure/tableParts
 */
import { around, last, leastOf, lineOf, median, mostOf } from './glyphs.js';
import { headOf } from './nodes.js';
import { columnsOver, partsOf, placesIn } from './tableNames.js';
import { isNumeric } from './textTable.js';

const linesIn = ({ blocks }) => blocks.flatMap(({ lines = [] }) => lines);
const isPlain = cell => cell.blocks.every(({ kind }) => kind === 'text');
const boxOf = lines => around(lines.map(({ u0, v0, u1, v1 }) => [u0, v0, u1, v1]));
const blocksOf = lines => (lines.length ? [{ kind: 'text', lines, mark: null }] : []);
const rowsIn = ({ rows, cells }) =>
  Array.from({ length: rows }, (_, row) =>
    cells.filter(cell => cell.row === row).sort((a, b) => a.column - b.column)
  );

/** The words of some lines, each as a line of its own. */
function wordLines(lines) {
  return lines.flatMap(({ drawn }) => {
    const words = [];
    drawn.forEach((glyph, at) => {
      if (!at || glyph.isWord) words.push([glyph]);
      else last(words).push(glyph);
    });
    return words.map(lineOf);
  });
}

const DAY = /^\d{1,2}\.?$/;

/** Where the days of a column stand, when several stand side by side in most of its rows. */
function daysIn(cells) {
  const rows = cells.map(cell => wordLines(linesIn(cell))).filter(words => words.length);
  const days = rows.filter(words => words.every(({ text }) => DAY.test(text)));
  const count = mostOf(days.map(({ length }) => length));
  const full = days.filter(({ length }) => length === count);
  // All rows but those of the names hold days, and most as many as there are columns.
  if (count < 2 || rows.length - days.length > 1 || full.length < Math.max(3, 0.5 * days.length))
    return null;
  const places = full[0].map((_, at) => [
    leastOf(full.map(words => words[at].u0)),
    mostOf(full.map(words => words[at].u1))
  ]);
  const { size } = full[0][0];
  return places.every(([from], at) => !at || from - places[at - 1][1] > 0.6 * size) ? places : null;
}

/** The words of a cell by column, or null when they do not fit. */
function partedCell(cell, places) {
  const words = wordLines(linesIn(cell));
  const own = places.map(() => []);
  const isDays = words.every(({ text }) => DAY.test(text));
  if (!isDays && words.length === places.length) {
    words.sort((a, b) => a.u0 - b.u0).forEach((word, at) => own[at].push(word));
    return own;
  }
  for (const word of words) {
    const away = places.map(([from, to]) => Math.abs(from + to - word.u0 - word.u1));
    own[away.indexOf(leastOf(away))].push(word);
  }
  const isOnce = own.every(({ length }) => length < 2);
  return isOnce && (isDays || own.every(({ length }) => length)) ? own : null;
}

/** Columns that the long names of the days close up, where the days below them stand apart. */
export function partDays(table) {
  for (let column = 0; column < table.columns; column += 1) {
    const at = column;
    const own = table.cells.filter(cell => cell.column === at && cell.colSpan === 1);
    const places = own.every(isPlain) ? daysIn(own) : null;
    if (!places) continue;
    const parted = new Map(own.map(cell => [cell, partedCell(cell, places)]));
    if ([...parted.values()].includes(null)) continue;
    const more = places.length - 1;
    table.cells = table.cells.flatMap(cell => {
      if (cell.column > at) return [{ ...cell, column: cell.column + more }];
      if (!parted.has(cell))
        return [cell.column + cell.colSpan > at ? { ...cell, colSpan: cell.colSpan + more } : cell];
      return parted.get(cell).map((lines, no) => ({
        ...cell,
        column: at + no,
        box: lines.length ? boxOf(lines) : cell.box,
        blocks: blocksOf(lines)
      }));
    });
    table.columns += more;
    column += more;
  }
}

/** `Election | 2029` alone in its row: one title that the lines between the columns cut. */
export function joinTitles(table) {
  if (table.columns < 3) return;
  for (const row of rowsIn(table).slice(1)) {
    const filled = row.filter(({ blocks }) => blocks.length);
    const lines = filled.flatMap(linesIn);
    const isOne =
      filled.length > 1 &&
      filled.length < 4 &&
      filled[0].column > 0 &&
      row.every(({ rowSpan }) => rowSpan === 1) &&
      filled.every(cell => isPlain(cell) && linesIn(cell).length === 1) &&
      filled.every((cell, at) => !at || cell.column === filled[at - 1].column + 1) &&
      /\p{L}{3}/u.test(lines[0].text) &&
      lines.every(
        ({ u0, base, size }, at) =>
          !at ||
          (Math.abs(base - lines[at - 1].base) < 0.1 * size && u0 - lines[at - 1].u1 < 0.45 * size)
      );
    if (!isOne) continue;
    lines.slice(1).forEach(({ drawn }) => (drawn[0].isWord = true));
    const line = lineOf(lines.flatMap(({ glyphs }) => glyphs));
    const title = {
      ...filled[0],
      column: 0,
      colSpan: table.columns,
      box: boxOf([line]),
      blocks: blocksOf([line])
    };
    table.cells = table.cells.filter(cell => !row.includes(cell)).concat(title);
  }
}

const PAGE = /^[-–—]?\s?\d{1,4}\s?[-–—]?$/;

/** The number of the page below the last row, which fell into one of the columns. */
export function takePage(table, sheet) {
  const rows = rowsIn(table);
  if (table.isDrawn || rows.length < 4 || table.columns < 2) return [];
  const filled = last(rows).filter(({ blocks }) => blocks.length);
  const bases = rows.map(row => leastOf(row.flatMap(linesIn).map(({ base }) => base)));
  const [line, ...more] = filled.flatMap(linesIn);
  const isPage =
    filled.length === 1 &&
    !more.length &&
    line &&
    PAGE.test(line.text.trim()) &&
    line.base < sheet[1] + 0.12 * (sheet[3] - sheet[1]) &&
    // A sum alone is no number of a page: the rows before it say more than one thing.
    rows.at(-2).filter(({ blocks }) => blocks.length).length > 1;
  if (!isPage) return [];
  // In the step of the rows, and in line with its column, it can be a value.
  const steps = bases.slice(1, -1).map((base, at) => bases[at] - base);
  const column = table.cells
    .filter(cell => cell.column === filled[0].column && cell.colSpan === 1 && cell !== filled[0])
    .flatMap(linesIn)
    .filter(({ text }) => isNumeric(text));
  const isInLine = column.some(
    ({ u0, u1, size }) =>
      Math.abs(u1 - line.u1) < 0.15 * size || Math.abs(u0 + u1 - line.u0 - line.u1) < 0.2 * size
  );
  if (isInLine && bases.at(-2) - bases.at(-1) < 1.3 * median(steps)) return [];
  table.cells = table.cells.filter(({ row }) => row < rows.length - 1);
  table.rows -= 1;
  table.box = boxOf(table.cells.flatMap(linesIn));
  return [{ ...filled[0].blocks[0], page: table.page }];
}

/** An amount, with a sign of any currency or unit behind it. */
const AMOUNT = /^[^\p{L}]*\d[^\p{L}]*\p{L}{0,4}\.?$/u;
const isValued = cells => {
  const own = cells.flatMap(linesIn);
  return (
    own.length > 0 && own.filter(line => AMOUNT.test(line.text.trim())).length > 0.6 * own.length
  );
};

/** Values side by side in one cell over several columns, each below the name of its own column. */
export function partValues(table) {
  const wide = table.cells.filter(({ row, colSpan }) => row && colSpan > 1);
  const found = wide.length ? placesIn(table) : null;
  if (!found || found.places.includes(null)) return;
  for (const cell of wide) {
    const own = found.places.map(() => []);
    const pieces = isPlain(cell) ? linesIn(cell).flatMap(line => partsOf(line)) : [];
    const isFit = pieces.every(piece => {
      const over = columnsOver(piece, found.places, 0.5);
      if (over.length === 1) own[over[0]].push(piece);
      return over.length === 1 && AMOUNT.test(piece.text.trim());
    });
    const places = own.slice(cell.column, cell.column + cell.colSpan);
    if (!pieces.length || !isFit || !places.every(({ length }) => length)) continue;
    if (places.flat().length < pieces.length) continue;
    const parted = places.map((lines, at) => ({
      ...cell,
      column: cell.column + at,
      colSpan: 1,
      box: boxOf(lines),
      blocks: blocksOf(lines)
    }));
    table.cells = table.cells.flatMap(other => (other === cell ? parted : [other]));
  }
}

/** The cells of a part below in the columns of the table above it, or null. */
function cellsUnder(part, { places, left, right }) {
  const cells = [];
  for (const row of rowsIn(part)) {
    const own = places.map(() => []);
    for (const cell of row) {
      if (!isPlain(cell) || cell.rowSpan > 1 || cell.colSpan > 1) return null;
      for (const line of linesIn(cell)) {
        if (line.turn || line.u0 < left - line.size || line.u1 > right + line.size) return null;
        for (const piece of partsOf(line)) {
          const over = columnsOver(piece, places, 0.5);
          if (over.length !== 1) return null;
          own[over[0]].push(piece);
        }
      }
    }
    cells.push(own);
  }
  return cells;
}

/**
 * The part of a table below an inner title. It keeps to the columns of the part above, which has
 * their names, and has none of its own.
 *
 * @returns {Object[]} The blocks that are now a part of the table.
 */
export function takePart(blocks, index, table) {
  const known = headOf(table);
  const head = table.columns > 2 && !table.isMelted ? known.rows : 0;
  if (!head || table.rows - head < 2) return [];
  const found = placesIn(table);
  if (!found || found.places.includes(null)) return [];
  const all = table.cells.flatMap(linesIn);
  const size = median(all.map(line => line.size));
  const low = leastOf(all.map(({ base }) => base));
  const [next, after] = blocks.slice(index + 1, index + 3);
  const title = next?.kind === 'text' ? next : null;
  const part = title ? after : next;
  if (part?.kind !== 'table' || part.columns > table.columns || part.isMelted) return [];
  if (part.page !== table.page || headOf(part).rows || part.rows < 2) return [];
  const top = mostOf(part.cells.flatMap(linesIn).map(({ base }) => base));
  if (top > low || low - top > (title ? 7 : 4) * size) return [];
  if (title) {
    const [line, ...more] = title.lines;
    const isTitle =
      !more.length &&
      !line.turn &&
      !title.isTurned &&
      line.base < low &&
      line.base > top &&
      line.u0 > found.left - size &&
      line.u1 < found.right + size &&
      line.size < 1.4 * size &&
      /\p{L}{3}|^(?:19|20)\d\d$/u.test(line.text) &&
      !/[.;,]$/.test(line.text);
    if (!isTitle) return [];
  }
  const rows = cellsUnder(part, found);
  if (!rows) return [];
  // The same kind of thing stands in each column above and below.
  const body = table.cells.filter(({ row, colSpan }) => row >= head && colSpan === 1);
  const isAlike = found.places.every((_, column) => {
    const own = rows.map(row => ({ blocks: blocksOf(row[column]) }));
    const before = body.filter(cell => cell.column === column);
    const isEmpty = !own.some(({ blocks: lines }) => lines.length);
    return isEmpty || isValued(own) === isValued(before);
  });
  const valued = rows.filter(row => row.slice(1).some(({ length }) => length)).length;
  if (!isAlike || valued < 0.7 * rows.length) return [];
  const rule = { rowSpan: 1, colSpan: 1 };
  if (title) {
    const box = boxOf(title.lines);
    const own = { kind: 'text', lines: title.lines, mark: null };
    table.cells.push({
      ...rule,
      row: table.rows,
      column: 0,
      colSpan: table.columns,
      box,
      blocks: [own]
    });
    table.rows += 1;
  }
  for (const row of rows) {
    row.forEach((lines, column) => {
      const box = lines.length ? boxOf(lines) : part.box;
      table.cells.push({ ...rule, row: table.rows, column, box, blocks: blocksOf(lines) });
    });
    table.rows += 1;
  }
  table.headRows = head;
  // One word again and again, as a town in a list of its fields, names no row.
  const names = table.cells.filter(({ row, column }) => row >= head && !column).flatMap(linesIn);
  const isSame = new Set(names.map(({ text }) => text)).size < 0.5 * names.length;
  table.headColumns = known.columns || (isSame ? 0 : headOf(part).columns || null);
  table.box = around([table.box, part.box]);
  return title ? [title, part] : [part];
}
