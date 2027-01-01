// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The names of the rows that were left beside a table: it has nothing but numbers, and the names
 * are read before or after it as loose lines. They become its first column when each row has one.
 *
 * @module services/documents/accessibility/engine/structure/namesBeside
 */
import { around, leastOf, mostOf } from './glyphs.js';
import { textOf } from './headings.js';
import { isNumeric } from './textTable.js';

/** Of the height of a letter: a name and its values stand on one line. */
const LEVEL = 0.3;
/** Letters of the widest space between a name and its first value. */
const WIDEST_GAP = 14;
const LONGEST_NAME = 60;
const FEWEST_ROWS = 2;
/** Names begin at one edge. */
const EDGE = 1;

const linesIn = ({ blocks }) => blocks.flatMap(({ lines = [] }) => lines);
const wordsIn = cell => textOf(linesIn(cell)).trim();
const isName = ({ text, turn }) =>
  !turn && /\p{L}{3}/u.test(text) && text.trim().length < LONGEST_NAME && !isNumeric(text.trim());

/** Where the rows of a table with nothing but numbers stand, or null. */
function rowsOf(table) {
  const { cells, rows, columns, headRows, isMelted } = table;
  if (rows < FEWEST_ROWS || columns < 2 || headRows || isMelted) return null;
  const filled = cells.filter(wordsIn);
  if (filled.some(cell => cell.rowSpan > 1 || cell.column + cell.colSpan > columns)) return null;
  if (!filled.every(cell => isNumeric(wordsIn(cell)) && linesIn(cell).length === 1)) return null;
  const own = Array.from({ length: rows }, (_, row) =>
    filled.filter(cell => cell.row === row).flatMap(linesIn)
  );
  const isRow = lines =>
    lines.length > 1 &&
    lines.every(({ base, size, turn }) => !turn && Math.abs(base - lines[0].base) < LEVEL * size);
  return own.every(isRow) ? own.map(([line]) => line) : null;
}

/**
 * @param {Object[]} blocks - Of a page. Its tables get their names in place.
 * @returns {Object[]} The blocks without these names.
 */
export function takeNamesBeside(blocks) {
  const gone = new Set();
  for (const table of blocks) {
    const rows = table.kind === 'table' ? rowsOf(table) : null;
    if (!rows) continue;
    const left = leastOf(table.cells.flatMap(linesIn).map(({ u0 }) => u0));
    const near = blocks.flatMap(block =>
      block.kind === 'text' && !block.isTurned && !block.mark
        ? block.lines
            .filter(
              line => !gone.has(line) && line.u1 < left && line.u1 > left - WIDEST_GAP * line.size
            )
            .map(line => ({ block, line }))
        : []
    );
    const names = rows.map(row =>
      near.filter(({ line }) => Math.abs(line.base - row.base) < LEVEL * row.size)
    );
    if (!names.every(own => own.length === 1 && isName(own[0].line))) continue;
    const lines = names.map(([{ line }]) => line);
    const start = leastOf(lines.map(({ u0 }) => u0));
    const end = mostOf(lines.map(({ u1 }) => u1));
    if (!lines.every(({ u0, size }) => u0 < start + EDGE * size)) continue;
    // Nothing else may stand between them, such as the values of another table.
    const [low, high] = [
      leastOf(rows.map(({ base }) => base)),
      mostOf(rows.map(({ base }) => base))
    ];
    const isBetween = ({ u0, u1, base }) =>
      base > low - 1 && base < high + 1 && u1 > end && u0 < left;
    const others = blocks.filter(({ kind }) => kind === 'table').flatMap(({ cells }) => cells);
    if (others.flatMap(linesIn).some(isBetween)) continue;
    for (const cell of table.cells) cell.column += 1;
    table.cells.push(
      ...lines.map((line, row) => ({
        row,
        rowSpan: 1,
        column: 0,
        colSpan: 1,
        box: [line.u0, line.v0, line.u1, line.v1],
        blocks: [{ kind: 'text', lines: [line], mark: null, page: table.page }]
      }))
    );
    table.cells.sort((a, b) => a.row - b.row || a.column - b.column);
    table.columns += 1;
    table.box = around([table.box, ...lines.map(({ u0, v0, u1, v1 }) => [u0, v0, u1, v1])]);
    for (const line of lines) gone.add(line);
  }
  if (!gone.size) return blocks;
  return blocks.flatMap(block => {
    if (block.kind !== 'text' || !block.lines.some(line => gone.has(line))) return [block];
    const lines = block.lines.filter(line => !gone.has(line));
    return lines.length ? [{ ...block, lines }] : [];
  });
}
