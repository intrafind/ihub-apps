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
import { spreadHeads } from './headSpans.js';
import { isNumeric } from './textTable.js';
import { joinNames } from './wrappedNames.js';

export const UNIT =
  /^[([]?(?:in\s)?(?:€|EUR|Euro|T€|TEUR|Tsd\.?\s?(?:€|EUR|Euro|t)?|Mio\.?\s?(?:€|EUR|Euro|t)?|Mrd\.?\s?(?:€|EUR|Euro)?|%|Prozent|t|kg|km|ha|m²|m³|qm|kWh|MWh|GWh|Stück|Anzahl|Personen)[)\]]?$/;

const MANY =
  '(?:1\\.?000|1\\.000\\.000|T(?:sd|ausend)\\.?|Mio\\.?|Mill(?:\\.|ionen)|Mrd\\.?|Milliarden|thousand|million)';
const MONEY = `(?:T€|TEUR|T-?EUR|(?:${MANY}\\s?)?(?:€|EUR|Euro))`;
const AMOUNT = `(?:${MONEY}|${MANY}|%|Prozent|per cent|percent|Tonnen|t|kg|km|ha|m²|m³|qm|kWh|MWh|GWh)`;
/** The unit of a whole table and nothing else: `(in T€)`, `all values in per cent`, `- EUR -`. */
const WHOLE_UNIT = new RegExp(
  `^(?:(?:(?:alle|sämtliche|all)\\s)?(?:angaben|beträge|werte|zahlen|figures|values|amounts)\\s)?in\\s${AMOUNT}$|^${MONEY}$`,
  'i'
);
export const isWholeUnit = text =>
  WHOLE_UNIT.test(text.replace(/^[\s\-–—([]+|[\s\-–—)\]:]+$/g, ''));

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
 * of its own. `(per household)` below a name goes on with it.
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
      /:$/.test(textOf(name.lines)) ||
      (name.lines.every(isBold) && !isBold(next.lines[0]) && !/^\(/.test(next.lines[0].text));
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

/**
 * `Treat-` and `ment` below it in rows of their own: names of columns that were broken, each half a
 * name. They are one cell again, and rows that are left without a name are none.
 */
function joinBroken(table) {
  const end = headEnd(table);
  if (end < 2) return;
  const heads = table.cells.filter(cell => cell.row < end && isFilled(cell));
  const joined = [];
  for (const upper of heads) {
    const line = last(linesIn(upper));
    if (!line || line.turn || !/\p{L}-$/u.test(line.text)) continue;
    const rest = heads.find(lower => {
      const [next] = linesIn(lower);
      return (
        lower.row > upper.row &&
        next &&
        /^\p{Ll}/u.test(next.text) &&
        line.base - next.base > 0.7 * line.size &&
        line.base - next.base < 1.5 * line.size &&
        Math.min(line.u1, next.u1) > Math.max(line.u0, next.u0)
      );
    });
    if (rest) joined.push([upper, rest]);
  }
  if (!joined.length) return;
  const parts = joined.flat();
  const top = leastOf(parts.map(({ row }) => row));
  const below = heads.filter(cell => cell.row >= top && !parts.includes(cell));
  if (below.length || joined.some(([, rest]) => rest.row + rest.rowSpan < end)) return;
  for (const [upper, rest] of joined) {
    upper.blocks = joinTexts(upper.blocks, rest.blocks);
    const narrow = rest.colSpan < upper.colSpan ? rest : upper;
    Object.assign(upper, { row: top, rowSpan: 1, column: narrow.column, colSpan: narrow.colSpan });
  }
  const gone = end - 1 - top;
  table.cells = table.cells.filter(
    cell =>
      cell.row < top ||
      cell.row >= end ||
      (parts.includes(cell) && joined.some(([upper]) => upper === cell))
  );
  for (const cell of table.cells) {
    if (cell.row >= end) cell.row -= gone;
    else if (cell.row < top && cell.row + cell.rowSpan > top + 1)
      cell.rowSpan = Math.min(cell.rowSpan, top + 1 - cell.row);
  }
  table.rows -= gone;
  if (table.headRows) table.headRows = top + 1;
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

/**
 * The title of a table in the middle above all names, without a line between them: it was read
 * with the name of the column it stands above.
 *
 * @returns {Object|null} The title as a text of its own.
 */
function takeOver(table) {
  if (table.columns < 3 || table.rows < 3) return null;
  const top = table.cells.filter(cell => cell.row === 0);
  const names = top.flatMap(linesIn);
  if (names.length < 3 || names.some(({ turn }) => turn)) return null;
  const all = table.cells.flatMap(linesIn);
  const [left, right] = [leastOf(all.map(({ u0 }) => u0)), mostOf(all.map(({ u1 }) => u1))];
  const middleOf = ({ u0, u1 }) => (u0 + u1) / 2;
  const found = [];
  for (const line of names.sort((a, b) => b.base - a.base)) {
    const rest = names.filter(other => !found.includes(other) && other !== line);
    const cell = top.find(own => linesIn(own).includes(line));
    const below = linesIn(cell).filter(own => own !== line && !found.includes(own));
    const isApart = rest.every(({ base }) => line.base - base > 0.8 * line.size);
    const isOver =
      below.length > 0 &&
      Math.abs(middleOf(line) - (left + right) / 2) < 2 * line.size &&
      // Neither in the middle of its column nor at one of the edges, or wider than its cell.
      below.every(
        own =>
          (table.isDrawn && cell.box && (line.u0 < cell.box[0] || line.u1 > cell.box[2])) ||
          (Math.abs(middleOf(own) - middleOf(line)) > line.size &&
            Math.abs(own.u0 - line.u0) > 0.5 * line.size &&
            Math.abs(own.u1 - line.u1) > 0.5 * line.size)
      );
    if (!isApart || !isOver || !/\p{L}{3}/u.test(line.text)) break;
    found.push(line);
  }
  // Every other column has its name left.
  if (!found.length || names.length - found.length < 0.6 * table.columns) return null;
  for (const cell of top)
    cell.blocks = cell.blocks
      .map(block => ({ ...block, lines: block.lines?.filter(line => !found.includes(line)) }))
      .filter(({ lines }) => !lines || lines.length);
  return { kind: 'text', lines: found, mark: null };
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

/** The words of a line with wide gaps between them, each as a line of its own. */
export function partsOf({ drawn, size }) {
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

/** Where the texts of each column start and end, and the top of the table. */
export function placesIn(table) {
  const places = Array.from({ length: table.columns }, () => null);
  const all = [];
  for (const cell of table.cells) {
    for (const line of linesIn(cell)) {
      if (line.turn) return null;
      all.push(line);
      if (cell.colSpan > 1) continue;
      const own = places[cell.column];
      places[cell.column] = own
        ? [Math.min(own[0], line.u0), Math.max(own[1], line.u1)]
        : [line.u0, line.u1];
    }
  }
  if (!all.length) return null;
  // A column without a cell of its own begins where the cells over it and the next one begin.
  for (const cell of table.cells.filter(({ column, colSpan }) => colSpan > 1 && !places[column])) {
    const lines = linesIn(cell);
    if (!lines.length) continue;
    const start = leastOf(lines.map(({ u0 }) => u0));
    const end = leastOf([
      mostOf(lines.map(({ u1 }) => u1)),
      ...places.flatMap(own => (own?.[0] > start ? [own[0] - 1] : []))
    ]);
    places[cell.column] = [start, end];
  }
  const [left, , right] = around(all.map(({ u0, u1, v0, v1 }) => [u0, v0, u1, v1]));
  return { places, left, right, top: mostOf(all.map(({ base }) => base)) };
}

/** The columns a name stands over, or the nearest one when it is beside all of them. */
export function columnsOver({ u0, u1, size }, places, room = 4) {
  const shares = places.map(own => (own ? Math.min(own[1], u1) - Math.max(own[0], u0) : -Infinity));
  const wide = shares.flatMap((share, at) =>
    share > 0.7 * (places[at]?.[1] - places[at]?.[0]) ? [at] : []
  );
  if (wide.length > 1) return wide;
  const most = mostOf(shares);
  return most > -room * size ? [shares.indexOf(most)] : [];
}

/**
 * The names of the columns can stand further above a table than its rows do, or in letters of
 * another kind, and were read as loose lines before it. So can its first row.
 *
 * @returns {Object[]} The texts that are in the table now.
 */
function headAbove(blocks, index, table) {
  const found = table.columns > 2 && table.rows > 1 ? placesIn(table) : null;
  if (!found || table.headRows || table.isMelted) return [];
  const { places, left, right, top } = found;
  const isValue = text => isNumeric(text) && !DAY_OR_YEAR.test(text);
  const first = table.cells.filter(cell => cell.row === 0 && cell.column > 0 && isFilled(cell));
  const isData = own => own.filter(isValue).length >= 0.5 * own.length;
  if (!first.length || !isData(first.map(wordsIn))) return [];
  const used = [];
  for (let at = index - 1; at >= 0; at -= 1) {
    const { kind, lines, isTurned } = blocks[at];
    if (kind !== 'text' || isTurned) break;
    const isInside = ({ turn, u0, u1, base, size }) =>
      !turn && u0 > left - 2 * size && u1 < right + 2 * size && base > top && base < top + 9 * size;
    if (!lines.every(isInside)) break;
    used.push(blocks[at]);
  }
  const levels = [];
  for (const { block, line } of used
    .flatMap(block => block.lines.map(line => ({ block, line })))
    .sort((a, b) => a.line.base - b.line.base)) {
    const level = last(levels);
    if (level && line.base - level.base < 0.4 * line.size) level.entries.push({ block, line });
    else levels.push({ base: line.base, size: line.size, entries: [{ block, line }] });
  }
  const rows = [];
  const names = [];
  let low = top;
  for (const { base, size, entries } of levels) {
    if (base - low > (names.length ? 1.9 : 3.2) * size) break;
    const parts = entries
      .flatMap(({ line }) => partsOf(line))
      .map(line => ({ line, over: columnsOver(line, places) }));
    if (parts.length === 1 && isWholeUnit(parts[0].line.text) && !names.length) {
      low = base;
      continue;
    }
    const isPlain = parts.every(({ line, over }) => over.length && line.text.length < 60);
    const columns = parts.flatMap(({ over }) => over);
    if (!isPlain || new Set(columns).size < columns.length) break;
    const values = parts.filter(({ over }) => over[0] > 0).map(({ line }) => line.text.trim());
    if (values.length && isData(values)) {
      if (names.length || parts.length < 3) break;
      rows.unshift(parts);
    } else {
      // A name alone goes on with the line below it, or stands over several columns.
      const isPart = ({ over }) => over.length > 1 || names.some(own => own.over[0] === over[0]);
      if (parts.length < 2 && !(names.length && isPart(parts[0]))) break;
      names.unshift(...parts);
    }
    for (const entry of entries) entry.isTaken = true;
    low = base;
  }
  const isFull = at => places[at] && at > 0;
  const named = new Set(names.flatMap(({ over }) => (over.length === 1 ? over : [])));
  const count = places.filter((_, at) => isFull(at)).length;
  if ([...named].filter(isFull).length < Math.max(2, 0.6 * count)) return [];
  if (!names.some(({ line }) => /\p{L}{2}|(?:19|20)\d\d/u.test(line.text))) return [];
  const taken = new Set(levels.flatMap(level => level.entries).filter(({ isTaken }) => isTaken));
  const gone = new Set([...taken].map(({ line }) => line));
  // A paragraph is a part of the head as a whole or not at all.
  const own = used.filter(({ lines }) => lines.some(line => gone.has(line)));
  if (own.some(({ lines }) => !lines.every(line => gone.has(line)))) return [];
  const wide = names.filter(({ over }) => over.length > 1);
  const bases = [...new Set(wide.map(({ line }) => Math.round(line.base)))].sort((a, b) => b - a);
  const depth = bases.length + 1;
  const cellOf = (row, rowSpan, column, colSpan, lines) => ({
    row,
    rowSpan,
    column,
    colSpan,
    box: around(lines.map(({ u0, v0, u1, v1 }) => [u0, v0, u1, v1])),
    blocks: [{ kind: 'text', lines, mark: null }]
  });
  const spans = wide.map(({ line, over }) =>
    cellOf(bases.indexOf(Math.round(line.base)), 1, over[0], last(over) - over[0] + 1, [line])
  );
  const singles = [...named].map(column => {
    const lines = names
      .filter(({ over }) => over.length === 1 && over[0] === column)
      .map(({ line }) => line);
    for (const { drawn } of lines.slice(1)) drawn[0].isWord = true;
    let row = depth - 1;
    const isUnder = cell =>
      cell.row === row - 1 && cell.column <= column && cell.column + cell.colSpan > column;
    while (row > 0 && !spans.some(isUnder)) row -= 1;
    return cellOf(row, depth - row, column, 1, lines);
  });
  const data = rows.flatMap((parts, at) =>
    parts.map(({ line, over }) => cellOf(depth + at, 1, over[0], last(over) - over[0] + 1, [line]))
  );
  for (const cell of table.cells) cell.row += depth + rows.length;
  table.rows += depth + rows.length;
  table.headRows = depth;
  table.cells.unshift(...spans, ...singles, ...data);
  table.box = around([table.box, ...[...spans, ...singles].map(({ box }) => box)]);
  return own;
}

/** Points, in letters of the names: how far above the first row they end, and how high they are. */
const NEAR_HEAD = 3.2;
const MOST_NAMES = 9;
const isCount = texts => texts.length > 2 && texts.every((text, at) => text === String(at + 1));

/**
 * The same where the names have several lines each: then they stand level with their first lines and
 * not with their last ones, and each one is a paragraph over its column. All columns with numbers
 * need a name of their own, or nothing is sure.
 *
 * @returns {Object[]} The texts that are in the table now.
 */
function namesAbove(blocks, index, table) {
  const found = table.columns > 2 && table.rows > 1 ? placesIn(table) : null;
  if (!found || table.headRows > 1 || table.isMelted) return [];
  const { places, left, right, top } = found;
  const inRow = at => table.cells.filter(({ row }) => row === at);
  const first = inRow(0).filter(isFilled);
  if (first.some(({ colSpan, rowSpan }) => colSpan > 1 || rowSpan > 1)) return [];
  const isValue = text => isNumeric(text) && !DAY_OR_YEAR.test(text);
  const numbered = Array.from({ length: table.columns }, (_, column) => column).filter(column => {
    const own = table.cells.filter(cell => cell.column === column && isFilled(cell)).map(wordsIn);
    return own.length > 1 && own.filter(isValue).length > 0.6 * own.length;
  });
  const values = first.filter(({ column }) => numbered.includes(column)).map(wordsIn);
  if (numbered.length < 2 || !values.length || !values.every(isValue)) return [];
  // `1`, `2`, `3` below the names count the columns.
  const isCounted = isCount(values);
  if (table.headRows && !isCounted) return [];
  const names = [];
  const counts = [];
  for (let at = index - 1; at >= 0; at -= 1) {
    const block = blocks[at];
    if (block.kind !== 'text' || block.isTurned || block.mark) break;
    const { lines } = block;
    const [u0, v0, u1, v1] = around(lines.map(own => [own.u0, own.base, own.u1, own.v1]));
    const { size } = lines[0];
    const isInside =
      lines.every(({ turn }) => !turn) &&
      u0 > left - 2 * size &&
      u1 < right + 2 * size &&
      v0 > top &&
      v1 < top + MOST_NAMES * size;
    const below = isInside ? columnsOver({ u0, u1, size }, places) : [];
    // The name of the rows stands over their numbers and signs as well.
    const over = below.some(column => numbered.includes(column)) ? below : below.slice(-1);
    const text = lines.map(line => line.text).join(' ');
    if (!isCounted && over.length === 1 && /^\d{1,2}$/.test(text)) {
      counts.push({ block, lines, column: over[0], box: [u0, v0, u1, v1], text });
      continue;
    }
    const isName = over.length === 1 && /\p{L}{2}/u.test(text) && text.length < 60;
    if (!isName || names.some(name => name.column === over[0])) break;
    names.push({ block, lines, column: over[0], box: [u0, v0, u1, v1], size });
  }
  if (names.length < 3) return [];
  // They stand beside each other, and the longest one ends right above the first row.
  const [start, end] = [
    leastOf(names.map(({ box }) => box[3])),
    mostOf(names.map(({ box }) => box[1]))
  ];
  const low = leastOf(names.map(({ box }) => box[1]));
  counts.sort((a, b) => a.column - b.column);
  const isBelow = counts.every(({ box }) => box[3] < low + 1 && box[1] > top);
  if (counts.length && !(isBelow && isCount(counts.map(({ text }) => text)))) return [];
  const hasCounts = isCounted || counts.length > 0;
  const near = (hasCounts ? 2 : 1) * NEAR_HEAD * names[0].size;
  if (start < end || low - top > near) return [];
  const isNamed = column => names.some(name => name.column === column);
  if (!numbered.every(isNamed)) return [];
  const rows = counts.length ? [names, counts] : [names];
  for (const cell of table.cells) cell.row += rows.length;
  table.rows += rows.length;
  table.headRows = hasCounts ? 2 : 1;
  const cellsOf = (own, row) =>
    Array.from({ length: table.columns }, (_, column) => {
      const name = own.find(each => each.column === column);
      return {
        row,
        rowSpan: 1,
        column,
        colSpan: 1,
        box: name?.box ?? null,
        blocks: name ? [name.block] : []
      };
    });
  table.cells.unshift(...rows.flatMap(cellsOf));
  table.box = around([table.box, ...names.map(({ box }) => box)]);
  return rows.flat().map(({ block }) => block);
}

const DAY_OR_YEAR = /^(?:\d{1,2}\.\s?\d{1,2}\.\s?)?(?:19|20)\d\d(?:\/\d\d(?:\d\d)?)?$/;

/**
 * Two tables under each other with the same first name in their heads, read as one: the lower one
 * begins there, and a name alone in the row above it is its heading.
 */
function splitHeads(table) {
  const wordsAt = (row, column) => {
    const cell = table.cells.find(own => own.row === row && own.column === column);
    return cell && cell.colSpan === 1 ? wordsIn(cell).trim() : '';
  };
  const name = wordsAt(0, 0);
  if (!name || table.cells.some(({ rowSpan }) => rowSpan > 1)) return [table];
  const filledIn = row => table.cells.filter(cell => cell.row === row && isFilled(cell));
  // Values of a street or a year that comes back are no names.
  const isHead = row => {
    const own = filledIn(row).filter(({ column }) => column > 0);
    const values = own.map(wordsIn).filter(text => isNumeric(text) && !DAY_OR_YEAR.test(text));
    return values.length < 0.5 * Math.max(1, own.length);
  };
  if (!isHead(0)) return [table];
  const names = filledIn(0).filter(({ column }) => column > 0);
  const isWord = text => /\p{L}{3}/u.test(text) && !isNumeric(text);
  const isAgain = row =>
    names.length > 1 &&
    names.length === table.columns - 1 &&
    names.some(cell => isWord(wordsIn(cell))) &&
    names.every(({ column }) => wordsAt(row, column) === wordsAt(0, column));
  for (let row = 3; row < table.rows - 2; row += 1) {
    if (filledIn(row).length !== filledIn(0).length || !isHead(row)) continue;
    // `Large bins`, `a year`, `a month` below `Small bins`, `a year`, `a month`: another first name.
    const isOther = wordsAt(row, 0) !== name;
    if (isOther ? !isAgain(row) || !isWord(wordsAt(row, 0)) : !isWord(name) && !isAgain(row))
      continue;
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

/**
 * The blocks of a page with the names in its tables put right.
 *
 * @param {Object[]} blocks
 * @param {Object[]} [rules] - The level lines of the page.
 */
export function nameTables(blocks, rules = []) {
  const gone = new Set();
  const named = blocks.flatMap((block, index) => {
    if (block.kind !== 'table') return [block];
    for (const cell of block.cells) sortLevel(cell);
    for (const own of groupsAbove(blocks, index, block)) gone.add(own);
    for (const own of headAbove(blocks, index, block)) gone.add(own);
    for (const own of namesAbove(blocks, index, block)) gone.add(own);
    const title = takeTitle(block) || takeOver(block);
    partGroups(block);
    const parts = splitHeads(block);
    for (const table of parts.filter(({ kind }) => kind === 'table')) {
      joinNames(table, rules);
      joinBroken(table);
      freeUnit(table);
      spreadUnit(table);
      spreadHeads(table, Math.max(headEnd(table), table.headRows || 0));
      spreadGroups(table);
    }
    return [title, ...parts].filter(Boolean);
  });
  return named.filter(block => !gone.has(block));
}

/** The unit in the corner of a table whose first column has nothing but names. */
function takeCorner(table) {
  const corner = table.cells.find(({ row, column }) => !row && !column);
  const lines = corner && corner.colSpan === 1 ? linesIn(corner) : [];
  const unit = last(lines);
  if (!unit || !isWholeUnit(unit.text) || corner.blocks.some(({ kind }) => kind !== 'text'))
    return null;
  const names = table.cells.filter(({ row, column }) => row >= corner.rowSpan && !column);
  const isValue = cell => isNumeric(wordsIn(cell)) && !DAY_OR_YEAR.test(wordsIn(cell));
  if (!names.some(isFilled) || names.some(isValue)) return null;
  const block = last(corner.blocks);
  corner.blocks = corner.blocks.slice(0, -1);
  if (block.lines.length > 1) corner.blocks.push({ ...block, lines: block.lines.slice(0, -1) });
  return { kind: 'text', lines: [unit], mark: null, page: table.page };
}

/**
 * The unit of all values stands above a table or in its corner, where nobody hears it at a value.
 * It becomes a part of the name of the table, or its name when it has none.
 */
export function nameUnits(blocks) {
  const result = [...blocks];
  for (const table of blocks) {
    if (table.kind !== 'table') continue;
    const at = result.indexOf(table);
    const isNear = block =>
      block?.kind === 'text' && block.page === table.page && !block.isTurned && !block.isNote;
    const isUnit = block =>
      isNear(block) &&
      block.lines.length === 1 &&
      isWholeUnit(block.lines[0].text) &&
      block.lines[0].base > table.box[3] - 2 &&
      block.lines[0].base < table.box[3] + 6 * block.lines[0].size;
    const found = [at - 1, at - 2, at + 1].find(
      index => isUnit(result[index]) && (index !== at - 2 || result[at - 1]?.isCaption)
    );
    const unit = found === undefined ? takeCorner(table) : result[found];
    if (!unit) continue;
    if (found !== undefined) result.splice(found, 1);
    const place = result.indexOf(table);
    const name = result[place - 1];
    if (name?.isCaption && name.captionOf === table) {
      unit.lines[0].drawn[0].isWord = true;
      name.lines = [...name.lines, ...unit.lines];
      continue;
    }
    result.splice(place, 0, { ...unit, level: undefined, isCaption: true, captionOf: table });
  }
  return result;
}
