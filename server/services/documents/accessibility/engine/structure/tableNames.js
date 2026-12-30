// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The names in a table that are not the name of one row or column: the title of the table, the
 * unit of all its values, and the name of a group of rows.
 *
 * @module services/documents/accessibility/engine/structure/tableNames
 */
import { around, isBold, last, leastOf, lineOf, median, mostOf } from './glyphs.js';
import { textOf } from './headings.js';
import { isNumeric } from './textTable.js';

export const UNIT =
  /^[([]?(?:in\s)?(?:€|EUR|Euro|T€|TEUR|Tsd\.?\s?(?:€|EUR|Euro|t)?|Mio\.?\s?(?:€|EUR|Euro|t)?|Mrd\.?\s?(?:€|EUR|Euro)?|%|Prozent|t|kg|km|ha|m²|m³|qm|kWh|MWh|GWh|Stück|Anzahl|Personen)[)\]]?$/;

const linesIn = ({ blocks }) => blocks.flatMap(({ lines = [] }) => lines);
const wordsIn = cell => textOf(linesIn(cell));
const isFilled = ({ blocks }) => blocks.length > 0;
const cover = ({ row, rowSpan }, at) => row <= at && row + rowSpan > at;

/** The first row with a number in most of its cells: the rows above it name the columns. */
function headEnd({ cells, rows }) {
  for (let at = 0; at < Math.min(6, rows); at += 1) {
    const own = cells.filter(cell => cell.row === at && cell.column > 0 && isFilled(cell));
    const values = own.filter(cell => {
      const text = wordsIn(cell);
      return isNumeric(text) && !/^(?:19|20)\d\d$/.test(text);
    });
    if (own.length && values.length > 0.5 * own.length) return at;
  }
  return 0;
}

/**
 * `including:` above the first of the rows it stands for, with the values of that row: it is a row
 * of its own.
 */
function partGroups(table) {
  for (let row = table.rows - 1; row > 0; row -= 1) {
    const cell = table.cells.find(own => own.row === row && own.column === 0);
    if (!cell || cell.rowSpan > 1 || cell.colSpan > 1 || cell.blocks.length < 2) continue;
    if (!cell.blocks.every(({ kind, lines }) => kind === 'text' && lines)) continue;
    const others = table.cells.filter(
      own => own.row === row && own.column > 0 && own.rowSpan === 1 && isFilled(own)
    );
    const values = others.flatMap(linesIn);
    if (!values.length || others.some(own => linesIn(own).length > 1)) continue;
    const [name, next] = cell.blocks;
    const isLevel = ({ base, size }) =>
      values.every(value => Math.abs(value.base - base) < 0.4 * size);
    const isName =
      /:$/.test(textOf(name.lines)) || (name.lines.every(isBold) && !isBold(next.lines[0]));
    if (
      !isName ||
      name.lines.some(isLevel) ||
      !cell.blocks.slice(1).some(own => own.lines.some(isLevel))
    )
      continue;
    const above = { ...cell, blocks: [name] };
    cell.blocks = cell.blocks.slice(1);
    // The new row stands above this one; what reaches over this row reaches over both.
    for (const own of table.cells) {
      if (own.row >= row) own.row += 1;
      else if (own.row + own.rowSpan > row) own.rowSpan += 1;
    }
    table.rows += 1;
    table.cells.push(above);
    for (const { column, colSpan, box } of others)
      table.cells.push({ row, column, rowSpan: 1, colSpan, box, blocks: [] });
  }
}

/** A unit between two columns, read as the name of one more: it stands below all names. */
function freeUnit(table) {
  const end = headEnd(table);
  if (!end || table.columns < 4) return;
  for (let at = 2; at < table.columns - 1; at += 1) {
    const own = table.cells.filter(({ column, colSpan }) => column <= at && column + colSpan > at);
    const [unit, ...more] = own.filter(isFilled);
    if (!unit || more.length || own.some(({ colSpan }) => colSpan > 1)) continue;
    if (unit.row >= end || !UNIT.test(wordsIn(unit))) continue;
    table.cells = table.cells.filter(cell => !own.includes(cell));
    for (const cell of table.cells) {
      if (cell.column > at) cell.column -= 1;
      if (cell.row >= end) cell.row += 1;
    }
    table.columns -= 1;
    table.rows += 1;
    if (table.headRows) table.headRows += 1;
    const wide = { ...unit, row: end, rowSpan: 1, column: 1, colSpan: table.columns - 1 };
    table.cells.push({ ...unit, row: end, rowSpan: 1, column: 0, blocks: [] }, wide);
    return;
  }
}

/** One unit in the middle below the names of the columns: it stands for all of them. */
function spreadUnit(table) {
  const end = headEnd(table);
  for (let row = 1; row < end; row += 1) {
    const own = table.cells.filter(cell => cell.row === row);
    const filled = own.filter(cell => cell.column > 0 && isFilled(cell));
    if (filled.length !== 1 || !UNIT.test(wordsIn(filled[0])) || table.columns < 4) continue;
    const [unit] = filled;
    if (unit.colSpan > 1 || own.some(({ rowSpan }) => rowSpan > 1)) continue;
    const free = own.filter(cell => cell.column > 0).length;
    if (free < table.columns - 1) continue;
    // At the edge it names the last column alone.
    if (unit.column === 1 || unit.column === table.columns - 1) continue;
    table.cells = table.cells.filter(cell => !own.includes(cell) || cell === unit || !cell.column);
    unit.column = 1;
    unit.colSpan = table.columns - 1;
    const [first] = own.filter(cell => cell.column === 0);
    const above = table.cells.find(cell => cell.column === 0 && cover(cell, row - 1));
    if (!first || !above || above.colSpan > 1) return;
    // The name of the first column goes on beside the unit.
    above.blocks = joinTexts(above.blocks, first.blocks);
    above.rowSpan += 1;
    table.cells = table.cells.filter(cell => cell !== first);
    return;
  }
}

function joinTexts(blocks, more) {
  const [before, next] = [last(blocks), more[0]];
  if (!before?.lines || !next?.lines) return [...blocks, ...more];
  next.lines[0].drawn[0].isWord = true;
  return [
    ...blocks.slice(0, -1),
    { ...before, lines: [...before.lines, ...next.lines] },
    ...more.slice(1)
  ];
}

/**
 * The title of a table in larger letters above its first column, on the lines of the names of the
 * other columns.
 *
 * @returns {Object|null} The title as a text of its own.
 */
function takeTitle(table) {
  const end = headEnd(table);
  if (end < 2 || table.isDrawn) return null;
  const all = table.cells.flatMap(linesIn);
  const usual = median(all.map(({ size }) => size));
  const [first] = table.cells.filter(cell => cell.row === 0 && cell.column === 0);
  const [line] = first ? linesIn(first) : [];
  if (!line || line.size < 1.12 * usual || !/\p{L}{3}/u.test(line.text)) return null;
  // What stands beside it on its line belongs to it; the names of the columns stand below.
  const title = table.cells.filter(
    cell =>
      cell.row < end &&
      cell.column + cell.colSpan < table.columns &&
      linesIn(cell).length > 0 &&
      linesIn(cell).every(({ base }) => Math.abs(base - line.base) < 0.5 * line.size)
  );
  const gone = new Set(title);
  const kept = table.cells.filter(cell => !gone.has(cell) && (cell.row >= end || isFilled(cell)));
  const names = kept.filter(cell => cell.row < end);
  const columnsOf = cell => Array.from({ length: cell.colSpan }, (_, at) => cell.column + at);
  const taken = names.flatMap(columnsOf);
  // Each column has one name left: they are one row.
  if (new Set(taken).size !== taken.length || taken.length < table.columns - 1) return null;
  for (const cell of names) [cell.row, cell.rowSpan] = [0, 1];
  for (const cell of kept) if (!names.includes(cell)) cell.row -= end - 1;
  table.cells = kept;
  table.rows -= end - 1;
  table.headRows = 1;
  const lines = title.flatMap(linesIn).sort((a, b) => a.u0 - b.u0);
  return { kind: 'text', lines, mark: null };
}

const CAPTIONED = /^tab(?:elle|le|\.)\s?\w*\d/i;
const isCaption = block => block?.lines && CAPTIONED.test(block.lines[0].text);

/** The last words of a caption, read as the only name in the first row below it. */
function restOfCaption(above, table) {
  if (table.rows < 4) return;
  const first = table.cells.filter(cell => cell.row === 0 && isFilled(cell));
  const isWithin = first.length === 1 && first[0].blocks.length === 1;
  const at = isWithin && isCaption(first[0].blocks[0]) ? 1 : 0;
  const before = at ? first[0].blocks[0] : above;
  if (!isCaption(before)) return;
  const own = table.cells.filter(({ row }) => row === at);
  const filled = own.filter(isFilled);
  if (filled.length !== 1 || own.some(({ rowSpan }) => rowSpan > 1)) return;
  const end = last(before.lines);
  const [line, ...more] = linesIn(filled[0]);
  const goesOn =
    line &&
    !more.length &&
    end.base - line.base < 1.7 * end.size &&
    Math.abs(line.size - end.size) < 0.05 * end.size &&
    isBold(line) === isBold(end) &&
    line.u0 < end.u0 + 0.5 * (end.u1 - end.u0) &&
    end.u1 > line.u1;
  if (!goesOn) return;
  before.lines = [...before.lines, line];
  if (before.box) before.box = [before.box[0], line.v0, before.box[2], before.box[3]];
  table.cells = table.cells.filter(cell => !own.includes(cell));
  for (const cell of table.cells) if (cell.row > at) cell.row -= 1;
  table.rows -= 1;
  if (table.headRows > at) table.headRows -= 1;
}

/** Words alone in their row, in the middle of the table: the name of the rows below. */
function spreadGroups(table) {
  for (let row = 1; row < table.rows - 1; row += 1) {
    const own = table.cells.filter(cell => cell.row === row);
    const filled = own.filter(isFilled);
    const [name] = filled;
    if (filled.length !== 1 || name.colSpan === table.columns) continue;
    if (own.some(({ rowSpan }) => rowSpan > 1) || isNumeric(wordsIn(name))) continue;
    if (UNIT.test(wordsIn(name))) continue;
    if (name.blocks.some(({ lines }) => !lines)) continue;
    // Or in the middle by chance above the values of one column, which are no words.
    const isAbove =
      name.column > 0 &&
      /\p{L}{3}/u.test(wordsIn(name)) &&
      row >= headEnd(table) - 1 &&
      table.cells.filter(cell => cell.row > row && cell.column === name.column && isFilled(cell))
        .length > 1 &&
      table.cells.every(
        cell =>
          cell.row !== row + 1 ||
          cell.column !== name.column ||
          cell.colSpan > 1 ||
          isNumeric(wordsIn(cell))
      );
    if (name.colSpan < 0.5 * table.columns && !isAbove) continue;
    if (own.reduce((sum, { colSpan }) => sum + colSpan, 0) !== table.columns) continue;
    table.cells = table.cells.filter(cell => cell === name || !own.includes(cell));
    [name.column, name.colSpan] = [0, table.columns];
  }
}

/** A column that only stands below the wide name of the one beside it, with nothing in it. */
function dropEmpty(table) {
  if (table.isDrawn) return;
  const covers = ({ column, colSpan }, at) => column <= at && column + colSpan > at;
  for (let at = table.columns - 1; at > 1; at -= 1) {
    const own = table.cells.filter(cell => covers(cell, at));
    if (!own.some(cell => cell.colSpan === 2 && isFilled(cell) && cell.column === at - 1)) continue;
    if (own.some(cell => cell.colSpan === 1 && isFilled(cell))) continue;
    table.cells = table.cells.filter(cell => !own.includes(cell) || cell.colSpan > 1);
    for (const cell of table.cells) {
      if (own.includes(cell)) cell.colSpan -= 1;
      else if (cell.column > at) cell.column -= 1;
    }
    table.columns -= 1;
  }
}

/** A caption beside the lower end of a table, read as the values of one more column. */
function captionBeside(table) {
  const at = table.columns - 1;
  if (at < 2 || table.isDrawn) return null;
  const own = table.cells.filter(({ column, colSpan }) => column + colSpan > at);
  const filled = own.filter(isFilled).sort((a, b) => a.row - b.row);
  if (!filled.length || filled.some(({ column }) => column < at)) return null;
  const lines = filled.flatMap(linesIn);
  const isOne = lines.every((line, no) => !no || lines[no - 1].base - line.base < 1.7 * line.size);
  if (!isOne || !CAPTIONED.test(lines[0]?.text) || filled.length > 0.4 * table.rows) return null;
  table.cells = table.cells.filter(cell => cell.column < at);
  for (const cell of table.cells) cell.colSpan = Math.min(cell.colSpan, at - cell.column);
  table.columns = at;
  return { kind: 'text', lines, mark: null };
}

/** The first line of a name in the head that was left above the table: `Post-` over `code`. */
function nameAbove(above, table) {
  if (above?.kind !== 'text' || above.lines?.length !== 1) return false;
  const [line] = above.lines;
  if (!/\p{Ll}-$/u.test(line.text)) return false;
  const cell = table.cells.find(own => {
    const [first] = linesIn(own);
    return (
      own.row === 0 &&
      first &&
      /^\p{Ll}/u.test(first.text) &&
      Math.abs(first.u0 - line.u0) < line.size &&
      Math.abs(first.size - line.size) < 0.05 * line.size &&
      line.base - first.base < 1.7 * line.size
    );
  });
  if (!cell) return false;
  cell.blocks[0].lines = [line, ...cell.blocks[0].lines];
  return true;
}

/** The words of a line with wide gaps between them, each as a line of its own. */
function partsOf({ drawn, size }) {
  const parts = [];
  for (const glyph of [...drawn].sort((a, b) => a.u0 - b.u0)) {
    const before = parts.length && last(last(parts));
    if (before && glyph.u0 - before.u1 < 1.2 * size) last(parts).push(glyph);
    else parts.push([glyph]);
  }
  return parts.map(lineOf);
}

/**
 * Names over groups of columns, right above a table whose lines or gaps leave them out:
 * `Visitors` and `Letters`, each over `2030` and `2031`. They are its first row.
 *
 * @returns {Object[]} The texts that are in the table now.
 */
function groupsAbove(blocks, index, table) {
  const first = table.cells.filter(({ row }) => row === 0);
  const count = table.columns - 1;
  if (count < 4 || table.rows < 3 || first.length !== table.columns) return [];
  if (first.some(({ colSpan, rowSpan }) => colSpan > 1 || rowSpan > 1)) return [];
  const names = [...first].sort((a, b) => a.column - b.column).slice(1);
  const texts = names.map(wordsIn);
  if (!texts.every(text => text && (!isNumeric(text) || /^(?:19|20)\d\d$/.test(text)))) return [];
  const above = [];
  for (let at = index - 1; at >= 0 && blocks[at].kind === 'text'; at -= 1) {
    const { lines, isTurned } = blocks[at];
    const [line] = lines;
    if (lines.length > 1 || isTurned || Math.abs(line.base - (above[0]?.lines[0] ?? line).base) > 2)
      break;
    above.push(blocks[at]);
  }
  if (!above.length) return [];
  const parts = above.flatMap(({ lines }) => partsOf(lines[0])).sort((a, b) => a.u0 - b.u0);
  const wide = count / parts.length;
  const top = mostOf(names.flatMap(linesIn).map(({ base }) => base));
  const [{ base, size }] = parts;
  const isNear = base - top > 0.8 * size && base - top < 3 * size;
  if (parts.length < 2 || wide < 2 || !Number.isInteger(wide) || !isNear) return [];
  if (!parts.every(({ text }) => /\p{L}{3}/u.test(text))) return [];
  const isAgain = texts.every((text, at) => text === texts[at % wide]);
  const groups = parts.map((part, at) => {
    const own = names.slice(at * wide, (at + 1) * wide).flatMap(linesIn);
    return [leastOf(own.map(({ u0 }) => u0)), mostOf(own.map(({ u1 }) => u1))];
  });
  const isFit = parts.every(({ u0, u1 }, at) => {
    const [from, to] = groups[at];
    const isOver =
      (groups[at - 1]?.[1] ?? -Infinity) < u0 && (groups[at + 1]?.[0] ?? Infinity) > u1;
    const isCentred = Math.abs(u0 + u1 - from - to) < 2 * size;
    return isOver && u0 < to && u1 > from && (isAgain || isCentred);
  });
  if (!isFit) return [];
  for (const cell of table.cells) cell.row += 1;
  table.rows += 1;
  table.headRows = 1 + Math.max(1, table.headRows || 0);
  const added = { row: 0, rowSpan: 1 };
  table.cells.unshift(
    { ...added, column: 0, colSpan: 1, box: null, blocks: [] },
    ...parts.map((line, at) => ({
      ...added,
      column: 1 + at * wide,
      colSpan: wide,
      box: [line.u0, line.v0, line.u1, line.v1],
      blocks: [{ kind: 'text', lines: [line], mark: null }]
    }))
  );
  return above;
}

const DAY_OR_YEAR = /^(?:\d{1,2}\.\s?\d{1,2}\.\s?)?(?:19|20)\d\d(?:\/\d\d(?:\d\d)?)?$/;

/**
 * Two tables under each other with the same first name in their heads, read as one: the lower one
 * begins there, and a name alone in the row above it is its heading.
 */
function splitHeads(table) {
  const wordsAt = (row, column) => {
    const cell = table.cells.find(own => own.row === row && own.column === column);
    return cell && cell.colSpan === 1 ? wordsIn(cell) : '';
  };
  const name = wordsAt(0, 0);
  if (!/\p{L}{3}/u.test(name) || table.cells.some(({ rowSpan }) => rowSpan > 1)) return [table];
  const filledIn = row => table.cells.filter(cell => cell.row === row && isFilled(cell));
  // Values of a street or a year that comes back are no names.
  const isHead = row => {
    const own = filledIn(row).filter(({ column }) => column > 0);
    const values = own.map(wordsIn).filter(text => isNumeric(text) && !DAY_OR_YEAR.test(text));
    return values.length < 0.5 * Math.max(1, own.length);
  };
  if (!isHead(0)) return [table];
  for (let row = 3; row < table.rows - 2; row += 1) {
    if (wordsAt(row, 0) !== name || filledIn(row).length !== filledIn(0).length) continue;
    if (!isHead(row)) continue;
    const isSame = filledIn(row).every(cell => wordsIn(cell) === wordsAt(0, cell.column));
    const [title, ...more] = filledIn(row - 1);
    const isTitled = title && !more.length && title.column === 0;
    // The head of the same table comes back on its next part.
    if (isSame && !isTitled) continue;
    const upper = table.cells.filter(cell => cell.row < row - (isTitled ? 1 : 0));
    const lower = table.cells
      .filter(cell => cell.row >= row)
      .map(cell => ({ ...cell, row: cell.row - row }));
    const partOf = cells => ({
      ...table,
      cells,
      rows: 1 + mostOf(cells.map(({ row }) => row)),
      box: around(cells.flatMap(linesIn).map(({ u0, u1, v0, v1 }) => [u0, v0, u1, v1]))
    });
    return [partOf(upper), ...(isTitled ? title.blocks : []), ...splitHeads(partOf(lower))];
  }
  return [table];
}

/** Two names in the first column, one above and one below the values of both. */
function joinNames(table) {
  const at = (row, column) =>
    table.cells.find(cell => cell.row === row && cell.column === column && cell.colSpan === 1);
  const isAlone = row =>
    table.cells.every(
      cell => cell.row !== row || ((!cell.column || !isFilled(cell)) && cell.rowSpan === 1)
    );
  for (let row = table.rows - 2; row > 0; row -= 1) {
    const [above, name, below] = [row - 1, row, row + 1].map(own => at(own, 0));
    if (!above || !name || !below || isFilled(name) || !isFilled(above) || !isFilled(below))
      continue;
    const values = table.cells.filter(cell => cell.row === row).flatMap(linesIn);
    if (!values.length || !isAlone(row - 1) || !isAlone(row + 1)) continue;
    const [first, second] = [linesIn(above), linesIn(below)];
    if (first.length !== 1 || second.length !== 1) continue;
    if (first[0].base - second[0].base > 1.7 * first[0].size) continue;
    name.blocks = [...above.blocks, ...below.blocks];
    table.cells = table.cells.filter(cell => cell.row !== row - 1 && cell.row !== row + 1);
    for (const cell of table.cells) {
      if (cell.row > row) cell.row -= 2;
      else if (cell.row === row) cell.row -= 1;
    }
    table.rows -= 2;
    row -= 1;
  }
}

/** Texts of a cell that stand on one line are read from left to right. */
function sortLevel(cell) {
  const [first] = linesIn(cell);
  const isLevel =
    cell.blocks.length > 1 &&
    cell.blocks.every(
      ({ kind, lines }) =>
        kind === 'text' &&
        lines.length === 1 &&
        Math.abs(lines[0].base - first.base) < 0.3 * first.size
    );
  if (isLevel) cell.blocks = [...cell.blocks].sort((a, b) => a.lines[0].u0 - b.lines[0].u0);
}

/** The blocks of a page with the names in its tables put right. */
export function nameTables(blocks) {
  const gone = new Set();
  const named = blocks.flatMap((block, index) => {
    if (block.kind !== 'table') return [block];
    const above = blocks[index - 1];
    for (const cell of block.cells) sortLevel(cell);
    if (nameAbove(above, block)) gone.add(above);
    restOfCaption(above, block);
    for (const own of groupsAbove(blocks, index, block)) gone.add(own);
    const beside = captionBeside(block);
    const title = takeTitle(block);
    partGroups(block);
    const parts = splitHeads(block);
    for (const table of parts.filter(({ kind }) => kind === 'table')) {
      dropEmpty(table);
      freeUnit(table);
      spreadUnit(table);
      joinNames(table);
      spreadGroups(table);
    }
    return [beside, title, ...parts].filter(Boolean);
  });
  return named.filter(block => !gone.has(block));
}
