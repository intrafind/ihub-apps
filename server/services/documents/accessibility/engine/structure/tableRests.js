// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What belongs to a table and was left outside of it: the last rows, the first line of its first
 * row, a remark beside one row. And names of rows that stand over two rows.
 *
 * @module services/documents/accessibility/engine/structure/tableRests
 */
import { around, last, leastOf, median, mostOf } from './glyphs.js';
import { textOf } from './headings.js';
import { columnsOver, partsOf, placesIn } from './tableNames.js';
import { joinTitles, partDays, partValues, takePage, takePart } from './tableParts.js';
import { isNumeric } from './textTable.js';

const linesIn = ({ blocks }) => blocks.flatMap(({ lines = [] }) => lines);
const wordsIn = cell => textOf(linesIn(cell)).trim();
const ENTRY = /^(?:\(?(?:\d{1,2}|[a-z])[.)]|[•–-])\s/;
const MOST_BETWEEN = 4;
const LONGEST_REMARK = 60;

const isText = ({ kind, level, lines, isTurned, isNote }) =>
  kind === 'text' && !level && !isTurned && !isNote && lines.every(({ turn }) => !turn);
const cellsAt = (table, row) => table.cells.filter(cell => cell.row === row);

/** Where the lines of each row stand: the base of the last one. */
function basesOf(table) {
  return Array.from({ length: table.rows }, (_, row) =>
    leastOf(
      cellsAt(table, row)
        .filter(({ rowSpan = 1 }) => rowSpan === 1)
        .flatMap(linesIn)
        .map(({ base }) => base)
    )
  );
}

/** The lines of blocks that stand level, from the top. */
function levelsOf(blocks) {
  const levels = [];
  const entries = blocks.flatMap(block => block.lines.map(line => ({ block, line })));
  for (const entry of entries.sort((a, b) => b.line.base - a.line.base)) {
    const level = last(levels);
    if (level && level[0].line.base - entry.line.base < 0.3 * entry.line.size) level.push(entry);
    else levels.push([entry]);
  }
  return levels;
}

/**
 * Rows right below a table, in its step and with a value in its columns: a bar behind the last row
 * or a picture beside the table has parted them from it.
 *
 * @returns {Object[]} The blocks that are now a part of the table.
 */
function takeRows(blocks, index, table) {
  const bases = basesOf(table).filter(Number.isFinite);
  // Many columns in line prove as much as many rows.
  const isProved = bases.length > (table.columns > 4 ? 1 : 3) && table.columns > 1;
  const found = isProved && !table.isMelted ? placesIn(table) : null;
  if (!found) return [];
  const { places } = found;
  const step = median(bases.slice(1).map((base, at) => bases[at] - base));
  const near = [];
  for (const block of blocks.slice(index + 1, index + 1 + MOST_BETWEEN + 2)) {
    if (block.page !== table.page) break;
    // A bar behind a row can have made a table of this row alone.
    if (block.kind === 'table' && block.rows === 1) {
      near.push({ block, lines: block.cells.flatMap(linesIn) });
    } else if (block.kind === 'table') break;
    else if (isText(block) && !block.isCaption) near.push({ block, lines: block.lines });
  }
  const values = column =>
    table.cells.filter(cell => cell.column === column && cell.colSpan === 1 && wordsIn(cell));
  const hasValues = column => {
    const own = values(column);
    return own.filter(cell => isNumeric(wordsIn(cell))).length > 0.6 * own.length;
  };
  const taken = new Set();
  const rows = [];
  let low = last(bases);
  for (const level of levelsOf(near)) {
    const { base } = level[0].line;
    if (base > low - 0.5 * step) continue;
    if (base < low - 1.5 * step) break;
    const parts = level
      .flatMap(({ line }) => partsOf(line))
      .map(line => ({ line, over: columnsOver(line, places, 0.5) }));
    const columns = parts.flatMap(({ over }) => over);
    const isRow =
      parts.every(({ over }) => over.length === 1) &&
      new Set(columns).size === columns.length &&
      columns.length >= Math.max(2, 0.7 * table.columns) &&
      columns.includes(0) &&
      parts.every(
        ({ line, over: [column] }) => !column || !hasValues(column) || isNumeric(line.text.trim())
      ) &&
      columns.some(column => column > 0 && hasValues(column));
    if (!isRow) break;
    for (const entry of level) taken.add(entry.line);
    rows.push(parts);
    low = base;
  }
  const own = near.filter(({ lines }) => lines.some(line => taken.has(line)));
  // A paragraph is a part of the table as a whole or not at all.
  if (!rows.length || own.some(({ lines }) => !lines.every(line => taken.has(line)))) return [];
  for (const parts of rows) {
    for (const { line, over } of parts) {
      table.cells.push({
        row: table.rows,
        rowSpan: 1,
        column: over[0],
        colSpan: 1,
        box: [line.u0, line.v0, line.u1, line.v1],
        blocks: [{ kind: 'text', lines: [line], mark: null }]
      });
    }
    table.rows += 1;
  }
  const lines = rows.flatMap(parts => parts.map(({ line }) => line));
  table.box = around([table.box, ...lines.map(({ u0, v0, u1, v1 }) => [u0, v0, u1, v1])]);
  return own.map(({ block }) => block);
}

/** The first line of an entry whose second line has the value: `a) rooms that are` / `in use  4,00`. */
function takeStart(blocks, index, table) {
  const before = blocks[index - 1];
  const first = cellsAt(table, 0).find(({ column, colSpan }) => !column && colSpan === 1);
  const own = first ? linesIn(first) : [];
  if (!own.length || !before || !isText(before) || before.page !== table.page) return [];
  const end = last(before.lines);
  const [next] = own;
  const entries = table.cells.filter(
    cell => cell.row > 0 && !cell.column && ENTRY.test(wordsIn(cell))
  );
  const isOne =
    /^\p{Ll}/u.test(next.text) &&
    before.lines.length < 3 &&
    ENTRY.test(textOf(before.lines)) &&
    !/[.:;!?]$/.test(end.text) &&
    entries.length > 0 &&
    end.base - next.base > 0.8 * next.size &&
    end.base - next.base < 1.6 * next.size &&
    Math.abs(end.size - next.size) < 0.06 * next.size &&
    entries.some(cell => Math.abs(linesIn(cell)[0].u0 - before.lines[0].u0) < next.size);
  if (!isOne) return [];
  next.drawn[0].isWord = true;
  first.blocks[0] = { ...first.blocks[0], lines: [...before.lines, ...first.blocks[0].lines] };
  return [before];
}

/**
 * Words right beside the end of a row are a remark on this row. Behind a table nobody knows which
 * row they mean, so they are read with its last cell.
 */
function takeRemarks(blocks, index, table) {
  const [, , right] = table.box;
  const all = table.cells.flatMap(linesIn);
  if (!all.length || all.some(({ turn }) => turn) || table.rows < 3) return [];
  const size = median(all.map(line => line.size));
  const isBeside = block =>
    isText(block) &&
    block.page === table.page &&
    block.lines.some(
      ({ u0, base }) => u0 > right - 1 && base > table.box[1] - size && base < table.box[3] + size
    );
  const beside = blocks.filter(isBeside);
  if (!beside.length || beside.length > 0.5 * table.rows) return [];
  const remarks = beside.map(block => {
    const [line] = block.lines;
    const isShort =
      block.lines.length === 1 && line.text.length <= LONGEST_REMARK && line.u0 - right < 3 * size;
    if (!isShort || /^[\d.,\s]+$/.test(line.text)) return null;
    const level = table.cells.filter(cell =>
      linesIn(cell).some(own => Math.abs(own.base - line.base) < 0.35 * size)
    );
    const end = mostOf(level.map(({ column }) => column));
    const cell = level.find(({ column }) => column === end);
    return new Set(level.map(({ row }) => row)).size === 1 && cell.row >= (table.headRows || 1)
      ? { block, cell }
      : null;
  });
  // A text of its own stands beside several rows.
  if (remarks.some(remark => !remark)) return [];
  for (const { block, cell } of remarks) cell.blocks = [...cell.blocks, block];
  return beside;
}

/**
 * `Houses` with an amount in one row and its share in the next, which has no name: the name counts
 * for both. And `private places/` with its rest in the row of the shares.
 */
function spreadOverShares(table) {
  const filled = row => cellsAt(table, row).filter(cell => cell.column > 0 && wordsIn(cell));
  const isShare = cell => /^[\d.,\s]+%$/.test(wordsIn(cell));
  const isShares = row => filled(row).length > 1 && filled(row).every(isShare);
  const isPair = row =>
    row > 0 &&
    row + 1 < table.rows &&
    isShares(row + 1) &&
    filled(row).length > 1 &&
    !filled(row).some(isShare);
  const nameOf = row => {
    const [cell] = cellsAt(table, row).filter(({ column }) => !column);
    return cell?.rowSpan === 1 && cell.colSpan === 1 ? cell : null;
  };
  const pairs = Array.from({ length: table.rows }, (_, row) => row)
    .filter(isPair)
    .map(row => [nameOf(row), nameOf(row + 1)])
    .filter(([name, rest]) => name && rest && wordsIn(name));
  const isEmpty = ([, rest]) => !wordsIn(rest);
  const goesOn = ([name, rest]) => /[/,&-]$/.test(wordsIn(name)) || /^\p{Ll}/u.test(wordsIn(rest));
  if (pairs.filter(isEmpty).length < 2 || !pairs.every(pair => isEmpty(pair) || goesOn(pair)))
    return;
  for (const [name, rest] of pairs) {
    if (wordsIn(rest)) {
      linesIn(rest)[0].drawn[0].isWord = true;
      name.blocks = [{ ...name.blocks[0], lines: [...linesIn(name), ...linesIn(rest)] }];
    }
    name.rowSpan = 2;
    table.cells = table.cells.filter(cell => cell !== rest);
  }
}

/**
 * The blocks of a page with the rests of its tables in them.
 *
 * @param {Object[]} blocks
 * @param {number[]} sheet - The box of the page.
 */
export function gatherRests(blocks, sheet) {
  const result = blocks.flatMap(block => {
    if (block.kind !== 'table') return [block];
    partDays(block);
    joinTitles(block);
    partValues(block);
    return [block, ...takePage(block, sheet)];
  });
  // From below: a part that has taken the next one goes to the table above as a whole.
  for (let index = result.length - 1; index >= 0; index -= 1) {
    if (result[index].kind !== 'table') continue;
    for (;;) {
      const own = takePart(result, index, result[index]);
      if (!own.length) break;
      result.splice(index + 1, own.length);
    }
  }
  const gone = new Set();
  result.forEach((table, index) => {
    if (table.kind !== 'table') return;
    for (const take of [takeStart, takeRows, takeRemarks])
      for (const own of take(result, index, table)) gone.add(own);
    spreadOverShares(table);
  });
  return result.filter(block => !gone.has(block));
}
