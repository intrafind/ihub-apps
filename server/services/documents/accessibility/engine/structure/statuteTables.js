// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables as statutes have them: names of columns over several lines and a row that counts the
 * columns below them, with the sign of the next paragraph close below the last row. The names were
 * read as rows with values, and `§ 2` as the last row.
 *
 * @module services/documents/accessibility/engine/structure/statuteTables
 */
import { around } from '../boxes.js';
import { boxOf } from './glyphs.js';
import { textOf } from './headings.js';
import { isNumeric } from './textTable.js';

/** The row that counts the columns stands no further down. */
const LOWEST = 6;
const YEAR = /^(?:19|20)\d\d$/;
const PARAGRAPH = /^(?:§|Art\.|Artikel)\s?\d{1,3}\s?[a-z]?\.?$/;

const linesIn = ({ blocks = [] }) => blocks.flatMap(({ lines = [] }) => lines);
const textIn = cell => textOf(linesIn(cell)).trim();
const isPlain = ({ blocks = [] }) => blocks.every(({ kind }) => kind === 'text');

/** `1 | 2 | 3 | 4`: nothing but the numbers of the columns. */
function isCount(row) {
  const values = row
    .map(textIn)
    .filter(Boolean)
    .map(text => Number(/^\(?(\d{1,2})\)?$/.exec(text)?.[1]));
  return (
    values.length > 2 &&
    (values[0] === 1 || values[0] === 2) &&
    values.every((value, at) => !at || value === values[at - 1] + 1)
  );
}

/** Takes out a column that holds nothing but one of the numbers, beside a column without any. */
function foldColumn(table, counted) {
  for (let column = 1; column < table.columns; column += 1) {
    const at = column;
    const own = table.cells.filter(cell => cell.column === at && textIn(cell));
    const beside = table.cells.find(
      cell => cell.row === counted && cell.column === at - 1 && cell.colSpan === 1
    );
    const isOnlyCount = own.length === 1 && own[0].row === counted && own[0].colSpan === 1;
    if (!isOnlyCount || (beside && textIn(beside))) continue;
    table.cells = table.cells.flatMap(cell => {
      if (cell === beside) return [];
      if (cell === own[0]) return [{ ...cell, column: at - 1 }];
      if (cell.column > at) return [{ ...cell, column: cell.column - 1 }];
      const isOver = cell.column + cell.colSpan > at;
      if (!isOver) return [cell];
      return cell.colSpan > 1 ? [{ ...cell, colSpan: cell.colSpan - 1 }] : [];
    });
    table.columns -= 1;
    return;
  }
}

/** The sign of a paragraph alone in the last row, as a text behind the table. */
function cutParagraph(table) {
  const signs = table.cells.filter(cell => PARAGRAPH.test(textIn(cell)));
  const own = table.cells.filter(({ row }) => row === table.rows - 1);
  const filled = own.filter(({ blocks }) => blocks?.length);
  if (table.rows < 3 || signs.length !== 1 || filled.length !== 1 || filled[0] !== signs[0])
    return [];
  const reaches = table.cells.some(
    ({ row, rowSpan }) => row < table.rows - 1 && row + rowSpan >= table.rows
  );
  if (reaches || !isPlain(signs[0])) return [];
  const lines = linesIn(signs[0]);
  // In line with the names of the rows it is the name of one.
  const names = table.cells.filter(cell => !cell.column && cell !== signs[0]).flatMap(linesIn);
  if (names.some(({ u0, size }) => Math.abs(u0 - lines[0].u0) < 0.5 * size)) return [];
  table.cells = table.cells.filter(cell => !own.includes(cell));
  table.rows -= 1;
  const rest = table.cells.flatMap(linesIn).map(boxOf);
  if (!table.isDrawn && rest.length) table.box = around(rest);
  return [{ kind: 'text', lines, mark: null }];
}

/**
 * @param {Object} block - Of the kind `table`, or any other one. A table is changed.
 * @returns {Object[]} The block, and what is no part of it.
 */
export function asInStatutes(block) {
  const { kind, cells, rows } = block;
  if (kind !== 'table' || !cells || rows < 3) return [block];
  const rowAt = at => cells.filter(({ row }) => row === at).sort((a, b) => a.column - b.column);
  let counted = 1;
  while (counted < Math.min(LOWEST, rows - 1) && !isCount(rowAt(counted))) counted += 1;
  if (counted < Math.min(LOWEST, rows - 1)) {
    const above = cells.filter(({ row }) => row < counted);
    const names = above.filter(cell => textIn(cell));
    const isName = text => YEAR.test(text) || !isNumeric(text);
    const isNamed = names.length > 1 && names.every(cell => isPlain(cell) && isName(textIn(cell)));
    if (isNamed) {
      block.headRows = Math.max(block.headRows || 0, counted + 1);
      foldColumn(block, counted);
    }
  }
  return [block, ...cutParagraph(block)];
}
