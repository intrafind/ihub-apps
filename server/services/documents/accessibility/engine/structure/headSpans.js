// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Names in the head of a table that stand over several columns: `of these` in the middle above
 * `glass`, `paper` and `metal`. Without lines beside it such a name was put into the one column it
 * stands above, and nobody hears it with the values of the others.
 *
 * @module services/documents/accessibility/engine/structure/headSpans
 */
import { leastOf, mostOf } from './glyphs.js';

const linesIn = ({ blocks }) => blocks.flatMap(({ lines = [] }) => lines);
const MOST_COLUMNS = 40;

/** Where the texts of each column, or its cells, begin and end. */
function edgesOf(table) {
  return Array.from({ length: table.columns }, (_, column) => {
    const own = table.cells.filter(cell => cell.column === column && cell.colSpan === 1);
    const lines = own.flatMap(linesIn);
    const boxes = table.isDrawn ? own.map(({ box }) => box).filter(Boolean) : [];
    const starts = boxes.length ? boxes.map(([from]) => from) : lines.map(({ u0 }) => u0);
    const ends = boxes.length ? boxes.map(([, , to]) => to) : lines.map(({ u1 }) => u1);
    return starts.length ? [leastOf(starts), mostOf(ends)] : null;
  });
}

/**
 * The columns from `from` on as groups of neighbours, one around each name and with the name in
 * its middle.
 *
 * @returns {Array<{ name: Object, from: number, to: number }>|null}
 */
function groupsFrom(from, names, end, isMiddle) {
  if (!names.length) return from === end ? [] : null;
  const [name, ...others] = names;
  const next = others[0]?.column ?? end;
  // The widest group first: a name over one column says nothing about its neighbours.
  for (let to = next; to > name.column; to -= 1) {
    if (!isMiddle(name, from, to - 1)) continue;
    const rest = groupsFrom(to, others, end, isMiddle);
    if (rest) return [{ name, from, to: to - 1 }, ...rest];
  }
  return null;
}

/**
 * @param {Object} table - Its names in rows above `end` get the columns they stand over.
 * @param {number} end - The first row with values.
 */
export function spreadHeads(table, end) {
  if (table.columns < 3 || table.columns > MOST_COLUMNS) return;
  let edges = null;
  for (let row = Math.min(end, table.rows - 1) - 1; row >= 0; row -= 1) {
    const own = table.cells.filter(cell => cell.row === row).sort((a, b) => a.column - b.column);
    // Stretches of cells beside each other, as far as a name from the row above leaves them.
    const stretches = [];
    for (const cell of own) {
      const before = stretches.at(-1)?.at(-1);
      const isNext = before && before.column + before.colSpan === cell.column;
      const isOpen = cell.rowSpan === 1 && !linesIn(cell).some(({ turn }) => turn);
      if (!isOpen) stretches.push([]);
      else if (isNext) stretches.at(-1).push(cell);
      else stretches.push([cell]);
    }
    for (const stretch of stretches) {
      const first = stretch.findIndex(cell => cell.column > 0);
      const cells = first < 0 ? [] : stretch.slice(first);
      const names = cells.filter(cell => cell.blocks.length);
      const isPlain = names.every(
        cell => cell.blocks.every(({ kind, lines }) => kind === 'text' && lines) && linesIn(cell)[0]
      );
      if (!names.length || names.length === cells.length || !isPlain) continue;
      const [from, to] = [cells[0].column, cells.at(-1).column + cells.at(-1).colSpan];
      // Every column below has a name of its own, or a value.
      const isNamed = column =>
        table.cells.some(
          cell =>
            cell.row === row + 1 &&
            cell.column <= column &&
            cell.column + cell.colSpan > column &&
            cell.blocks.length
        );
      const columns = Array.from({ length: to - from }, (_, at) => from + at);
      if (!columns.every(isNamed)) continue;
      edges ??= edgesOf(table);
      if (!columns.every(column => edges[column])) continue;
      const isMiddle = (name, left, right) => {
        const lines = linesIn(name);
        const middle = (leastOf(lines.map(({ u0 }) => u0)) + mostOf(lines.map(({ u1 }) => u1))) / 2;
        const away = (one, other) =>
          Math.abs(middle - (edges[one][0] + edges[other][1]) / 2) - lines[0].size;
        if (left === right) return away(left, right) < 2 * lines[0].size;
        const width = edges[right][1] - edges[left][0];
        // Alone, and not in the middle of its own column, it can only stand for all of them.
        const isAlone =
          names.length === 1 && right - left > 1 && away(name.column, name.column) > 0;
        return away(left, right) < (isAlone ? 0.1 : 0.03) * width;
      };
      const groups = groupsFrom(from, names, to, isMiddle);
      if (!groups) continue;
      for (const { name, from: left, to: right } of groups)
        Object.assign(name, { column: left, colSpan: right - left + 1 });
      const empty = new Set(cells.filter(cell => !names.includes(cell)));
      table.cells = table.cells.filter(cell => !empty.has(cell));
    }
  }
}
