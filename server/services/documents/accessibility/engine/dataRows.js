// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables whose first row is marked as their head and is a row like all others. Word marks it so by
 * itself, and a table that goes on over ten pages is ten tables for some programs. Then the values of
 * one row are said before each value of all rows below: a tree of one street with the numbers of
 * another. Only what the values themselves prove counts.
 *
 * @module services/documents/accessibility/engine/dataRows
 */
import { gathererOf } from './readingView.js';
import { rowsOf } from './reviewBlocks.js';

/** So many rows have to say what the values of a column look like. */
const LEAST_ROWS = 3;
const MOSTLY = 0.6;
/** More rows say nothing new. */
const MOST_ROWS = 40;
/** `289`, `1.`, `0,75`, `18.05.1995`, `21,00 €`: digits and no word. */
const isNumber = text => /\d/.test(text) && !/\p{L}{2}/u.test(text);
const isYear = text => /^(?:19|20)\d\d(?:\s*[-–/]\s*\d{2,4})?\*?$/.test(text);
/** `0,75` and `1,20` look alike, `0,75` and `18.05.1995` do not. */
const shapeOf = text => text.replace(/\d+/g, '9').replace(/\s+/g, '');
const orderOf = text => /^(\d{1,5})\.?$/.exec(text)?.[1];

/** What the first cell of a column says about the first row: a value, a name, or nothing. */
function columnSays(head, values) {
  if (!head || values.length < LEAST_ROWS) return null;
  const numbers = values.filter(isNumber);
  if (!isNumber(head)) {
    return /\p{L}{2}/u.test(head) && numbers.length >= MOSTLY * values.length ? 'name' : null;
  }
  if (isYear(head)) return null;
  // `1.`, `2.`, `3.` down the column: the first row is the first entry.
  const [own, next] = [head, values[0]].map(orderOf).map(Number);
  const isCounted =
    next === own + 1 && values.filter(text => orderOf(text.split('.')[0])).length >= LEAST_ROWS;
  if (isCounted) return 'first';
  const isAlike = /\d[.,]\d/.test(head) && values.filter(text => shapeOf(text) === shapeOf(head));
  return isAlike && isAlike.length >= MOSTLY * values.length ? 'value' : null;
}

/** Whether the first row of a table holds values like the rows below it. */
export function isDataRow([first, ...rest]) {
  if (first.length < 2 || rest.length < LEAST_ROWS) return false;
  const says = first.map((head, column) =>
    columnSays(head, rest.map(cells => cells[column]).filter(Boolean))
  );
  if (says.includes('name')) return false;
  return says.includes('first') || says.filter(word => word === 'value').length > 1;
}

const cellsIn = table =>
  rowsOf(table).map(({ children = [] }) =>
    children.filter(({ role }) => role === 'TH' || role === 'TD')
  );
const isHeadRow = cells => cells.length > 1 && cells.slice(1).every(({ role }) => role === 'TH');

/** A table whose head is none: its cells become values, and the first one names its row. */
function freeHead(table, textOf) {
  const rows = cellsIn(table);
  const [first, second] = rows;
  if (!first || !isHeadRow(first) || (second && isHeadRow(second))) return;
  if (first.some(({ colSpan, rowSpan }) => colSpan > 1 || rowSpan > 1)) return;
  const own = rows.filter(({ length }) => length === first.length).slice(0, MOST_ROWS);
  if (!isDataRow(own.map(cells => cells.map(textOf)))) return;
  first.forEach((cell, column) => {
    if (!column && second[0].role === 'TH') cell.scope = 'Row';
    else {
      cell.role = 'TD';
      delete cell.scope;
    }
  });
  for (const part of table.children) if (part.role === 'THead') part.role = 'TBody';
  table.hasNoHead = true;
  // An empty first column names nothing: the one behind it does.
  const isUnnamed = rows.every(cells => cells.length > 2 && !textOf(cells[0]) && textOf(cells[1]));
  if (!isUnnamed) return;
  for (const [empty, name] of rows) {
    empty.role = 'TD';
    delete empty.scope;
    Object.assign(name, { role: 'TH', scope: 'Row' });
  }
}

/** Whether the rows of a table can go on in another one: as many columns, and alike in most. */
function goesOn(above, table, textOf) {
  const [rows, next] = [cellsIn(above), cellsIn(table)[0]];
  if (!isHeadRow(rows[0]) || above.hasNoHead) return false;
  const last = rows.slice(1).filter(({ length }) => length === next.length);
  if (rows[0].length !== next.length || !last.length) return false;
  const kindOf = text => (isNumber(text) ? shapeOf(text) : 'text');
  const pairs = next.flatMap((cell, column) => {
    const own = textOf(cell);
    const before = last.slice(-MOST_ROWS).map(cells => textOf(cells[column]));
    const filled = before.filter(Boolean);
    return own && filled.length ? [filled.some(text => kindOf(text) === kindOf(own))] : [];
  });
  return pairs.length > 1 && pairs.filter(Boolean).length > 0.7 * pairs.length;
}

/**
 * Takes the head from tables whose first row is one like all others, in place, and puts them to the
 * table on the page before when they go on with its columns: then its names count for them as well.
 * `hasNoHead` of a table says that nobody has to look for another head in its first row.
 *
 * @param {Object} plan - Of ours or of the author, before `normalizePlan`.
 * @param {Object[]} pages - From `readDocument`.
 */
export function freeDataRows(plan, pages) {
  const gather = gathererOf(pages);
  const texts = new Map();
  const textOf = cell => {
    if (!texts.has(cell)) texts.set(cell, gather(cell).text);
    return texts.get(cell);
  };
  const isSilent = node => !gather(node).text && !/Figure|Form/.test(node.role);
  const visit = node => {
    let above = null;
    node.children = node.children.filter(child => {
      if (child.children) visit(child);
      if (child.role !== 'Table') {
        if (above && !isSilent(child)) above = null;
        return true;
      }
      freeHead(child, textOf);
      if (above && child.hasNoHead && goesOn(above, child, textOf)) {
        above.children.push(...child.children.filter(({ role }) => role !== 'Caption'));
        return false;
      }
      above = child;
      return true;
    });
  };
  visit(plan);
}
