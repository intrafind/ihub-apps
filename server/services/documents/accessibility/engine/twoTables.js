// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables that stand beside each other and were read as one. Each row is then heard with the values of
 * two things: "1 person, 8.55, 6 persons, 31.30".
 *
 * @module services/documents/accessibility/engine/twoTables
 */
import { gathererOf } from './readingView.js';
import { gridOf, rowsOf } from './reviewBlocks.js';

/** The heads stand in one of the first rows. */
const MOST_TITLES = 3;
const LEAST_ROWS = 3;

const isCell = ({ role }) => role === 'TH' || role === 'TD';
const cellsIn = row => (row.children || []).filter(isCell);
const isFilled = ({ content, children }) => Boolean(content?.length || children?.length);
const wordsIn = text => text.replace(/[\s\p{Pd}\u00AD]/gu, '').toLowerCase();

/**
 * Parts a table in several that stand beside each other.
 *
 * @param {Object} table - Of a plan; it is left alone.
 * @param {number[]} columns - Where another table begins, counted from 0.
 * @param {(role: string, rest: Object) => Object} make - Makes a node with a new id.
 * @returns {Object[]|null} The tables from left to right, or null when a cell lies across them. The
 *   first one keeps the id and the caption.
 */
export function partedAt(table, columns, make) {
  const starts = [0, ...new Set(columns)].sort((a, b) => a - b);
  const rows = rowsOf(table);
  const grid = gridOf(rows.map(cellsIn));
  const width = Math.max(0, ...grid.map(({ length }) => length));
  if (starts.length < 2 || starts[1] < 1 || starts.at(-1) >= width) return null;
  const partOf = column => starts.findLastIndex(start => start <= column);
  const own = rows.map(() => starts.map(() => []));
  for (const [at, line] of grid.entries()) {
    for (const [column, place] of line.entries()) {
      if (!place?.isFirst) continue;
      const { cell } = place;
      const part = partOf(column);
      if (partOf(column + (cell.colSpan || 1) - 1) !== part) return null;
      // The names of the rows are those of the first table. The others name theirs in the same way.
      const model = part ? grid[at][column - starts[part]] : null;
      const isName = model?.cell.role === 'TH' && model.cell.scope === 'Row' && isFilled(cell);
      own[at][part].push(
        isName && cell.role === 'TD' ? { ...cell, role: 'TH', scope: 'Row' } : { ...cell }
      );
    }
  }
  const captions = (table.children || []).filter(({ role }) => role === 'Caption');
  const sections = (table.children || []).filter(({ role }) => /^T(?:Head|Body|Foot)$/.test(role));
  const isIn = (section, row) => section.children?.includes(row);
  return starts.map((_, part) => {
    // A shorter table ends before the one beside it.
    const last = own.findLastIndex(cells => cells[part].some(isFilled));
    const made = new Map(
      rows.slice(0, last + 1).map((row, at) => {
        const cells = own[at][part].map(cell =>
          at + (cell.rowSpan || 1) > last + 1 ? { ...cell, rowSpan: last + 1 - at } : cell
        );
        return [row, part ? make('TR', { children: cells }) : { ...row, children: cells }];
      })
    );
    const bodies = sections
      .map(section => ({
        role: section.role,
        children: [...made].filter(([row]) => isIn(section, row)).map(([, row]) => row)
      }))
      .filter(({ children }) => children.length)
      .map(({ role, children }) => make(role, { children }));
    const loose = [...made]
      .filter(([row]) => !sections.some(section => isIn(section, row)))
      .map(([, row]) => row);
    const children = [...(part ? [] : captions), ...bodies, ...loose];
    return part ? make('Table', { children }) : { ...table, children };
  });
}

/**
 * Parts a table in several that stand below each other.
 *
 * @param {Object} table - Of a plan; it is left alone.
 * @param {number[]} starts - The first rows of the others, counted from 0.
 * @param {(role: string, rest: Object) => Object} make - Makes a node with a new id.
 * @returns {Object[]|null} The tables from top to bottom, or null when a cell stands in two of them.
 */
export function partedBelow(table, starts, make) {
  const rows = rowsOf(table);
  const from = [0, ...new Set(starts)].sort((a, b) => a - b);
  if (from.length < 2 || from[1] < 1 || from.at(-1) >= rows.length) return null;
  const grid = gridOf(rows.map(cellsIn));
  const isOver = from.slice(1).some(at => grid[at].some(place => place?.isBelow));
  if (isOver) return null;
  const captions = (table.children || []).filter(({ role }) => role === 'Caption');
  return from.map((start, part) => {
    const children = [...(part ? [] : captions), ...rows.slice(start, from[part + 1])];
    return part ? make('Table', { children }) : { ...table, children };
  });
}

/** Where the heads of a table begin again, or null: `Ort, Durchwahl, Ort, Durchwahl`. */
export function repeatedHeads(rows) {
  for (const line of rows.slice(0, MOST_TITLES)) {
    const width = line.length;
    for (let wide = 2; wide <= width / 2; wide += 1) {
      if (width % wide) continue;
      const first = line.slice(0, wide);
      // `Plan, Plan` are two heads of one table. A number is a value.
      const isNamed =
        new Set(first).size === wide && first.every(text => /\p{L}{2}/u.test(text || ''));
      if (isNamed && line.every((text, at) => text === first[at % wide]))
        return Array.from({ length: width / wide - 1 }, (_, at) => (at + 1) * wide);
    }
  }
  return null;
}

/**
 * Takes tables out of a plan, in place, that have no word, picture or field: some programs leave the
 * empty rows of a table they drew somewhere else.
 *
 * @param {Object} plan
 * @param {Object[]} pages - From `readDocument`.
 */
export function dropBlankTables(plan, pages) {
  const gather = gathererOf(pages);
  const hasMore = ({ role, content = [], children = [] }) =>
    /^(?:Figure|Formula|Form|Link|Annot)$/.test(role) ||
    content.some(({ annotation }) => annotation !== undefined) ||
    children.some(hasMore);
  const visit = nodes =>
    nodes.filter(node => {
      if (node.role === 'Table') return hasMore(node) || Boolean(gather(node).text);
      if (node.children) node.children = visit(node.children);
      return true;
    });
  plan.children = visit(plan.children);
}

/**
 * Parts the tables of a plan whose heads come back in the same row, in place.
 *
 * @param {Object} plan - Before `normalizePlan`.
 * @param {Object[]} pages - From `readDocument`.
 */
export function partTables(plan, pages) {
  const gather = gathererOf(pages);
  let last = 0;
  const count = node => {
    last = Math.max(last, node.id || 0);
    node.children?.forEach(count);
  };
  plan.children.forEach(count);
  const make = (role, rest) => ({ id: (last += 1), role, ...rest });
  const pagesIn = node => [
    ...(node.content || []).map(({ page }) => page),
    ...(node.children || []).flatMap(pagesIn)
  ];
  const part = table => {
    const rows = rowsOf(table);
    // On the next page the first table would go on after the second one.
    if (rows.length < LEAST_ROWS || new Set(pagesIn(table)).size > 1) return [table];
    const grid = gridOf(rows.map(cellsIn));
    const width = Math.max(0, ...grid.map(({ length }) => length));
    const texts = grid.slice(0, MOST_TITLES).map(line =>
      Array.from({ length: width }, (_, column) => {
        const place = line[column];
        return place?.isFirst && (place.cell.colSpan || 1) === 1
          ? wordsIn(gather(place.cell).text)
          : '';
      })
    );
    const columns = repeatedHeads(texts);
    if (!columns) return [table];
    // A title over the columns of each part says that they belong to one table: `2024 | 2025`.
    const at = texts.findIndex(line => repeatedHeads([line]));
    const isUnderTitles = grid
      .slice(0, at)
      .some(line => line.some(place => place?.isFirst && (place.cell.colSpan || 1) > 1));
    return (!isUnderTitles && partedAt(table, columns, make)) || [table];
  };
  const visit = nodes =>
    nodes.flatMap(node => {
      if (node.role === 'Table') return part(node);
      if (node.children) node.children = visit(node.children);
      return [node];
    });
  plan.children = visit(plan.children);
}
