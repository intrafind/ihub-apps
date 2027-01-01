// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds rows of numbers that nobody can tell apart: a table goes on in a later part, and the page
 * does not say the names of its rows once more. A person who sees the page looks up to the first
 * part. A person who hears it has only numbers. No name is made up for them; the page goes to a
 * person. Looks at the finished plan, whoever made it.
 *
 * @module services/documents/accessibility/engine/namelessRows
 */
import { gathererOf } from './readingView.js';
import { rowsOf } from './reviewBlocks.js';
import { isNumeric } from './structure/textTable.js';

/** One row without a name is a sum. Two are a part of their own. */
const FEWEST_ROWS = 2;
const FEWEST_NUMBERS = 2;

const isName = text => /\p{L}{2}/u.test(text || '');

/** Every row of a table as the texts of its columns; a cell over several rows stands in each. */
function gridOf(table, textOf) {
  const rows = rowsOf(table);
  const grid = rows.map(() => []);
  rows.forEach(({ children = [] }, at) => {
    let column = 0;
    for (const cell of children) {
      while (grid[at][column] !== undefined) column += 1;
      const { rowSpan = 1, colSpan = 1 } = cell;
      const text = textOf(cell);
      for (let y = at; y < Math.min(at + rowSpan, rows.length); y += 1)
        for (let x = column; x < column + colSpan; x += 1) grid[y][x] = text;
    }
  });
  return grid;
}

const numbersIn = row => row.filter(text => text && isNumeric(text)).length;
const isNamed = ([first, ...row]) => isName(first) && numbersIn(row) >= FEWEST_NUMBERS;
const isNameless = ([first, ...row]) => !first && numbersIn(row) >= FEWEST_NUMBERS;
/** A later part can say which names of the first part count for it. */
const hasNames = ({ children = [] }) => children.some(({ headers }) => headers?.length);
/** Nothing but numbers, as many as the rows above have beside their names. */
const isBare = (row, count) => row.length === count && row.every(text => text && isNumeric(text));

const pageOf = node => node.content?.[0]?.page ?? node.children?.map(pageOf).find(at => at >= 0);

/**
 * @param {Object} plan - As it is written.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {number[]} The pages with such rows.
 */
export function namelessRows(plan, pages) {
  const gather = gathererOf(pages);
  const textOf = node => gather(node).text.trim();
  const found = new Set();
  let before = null;
  const look = table => {
    const rows = rowsOf(table);
    const grid = gridOf(table, textOf);
    let [named, open] = [0, 0];
    for (const [at, row] of grid.entries()) {
      open = isNameless(row) && !hasNames(rows[at]) ? open + 1 : 0;
      if (isNamed(row)) named += 1;
      if (named >= FEWEST_ROWS && open >= FEWEST_ROWS) found.add(pageOf(rows[at]));
    }
    const bare = grid.filter(row => isBare(row, before?.beside)).length;
    if (!named && bare >= FEWEST_ROWS && bare >= grid.length - 1) found.add(pageOf(table));
    const isList = named >= FEWEST_ROWS && named >= grid.length - 2;
    before = isList ? { beside: grid.at(-1).length - 1 } : null;
  };
  const visit = node => {
    if (node.role === 'Table') look(node);
    else {
      // A heading or a line can stand between two parts, a text between two tables.
      if (node.role === 'P' && textOf(node).length > 80) before = null;
      node.children?.forEach(visit);
    }
  };
  plan.children.forEach(visit);
  found.delete(undefined);
  return [...found];
}
