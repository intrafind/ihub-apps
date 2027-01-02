// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables whose cells are drawn: from rules that meet to rows and cells with
 * the characters in them.
 *
 * @module services/documents/accessibility/engine/structure/grid
 */
import { isInside } from '../boxes.js';

const NEAR = 3.2;

/** Places that lie close together, as one. */
function placesOf(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const places = [];
  for (const value of sorted) {
    const group = places[places.length - 1];
    if (group && value - group[group.length - 1] <= NEAR) group.push(value);
    else places.push([value]);
  }
  return places.map(group => group.reduce((sum, value) => sum + value, 0) / group.length);
}

const isCovered = (rules, at, from, to) => {
  const need = 0.6 * (to - from);
  let covered = 0;
  for (const rule of rules) {
    if (Math.abs(rule.at - at) > NEAR) continue;
    covered += Math.max(0, Math.min(rule.to, to) - Math.max(rule.from, from));
  }
  return covered >= need;
};

/** Whether a cell has lines on its sides, also at the edge of its grid; one side can be open. */
export const isFramed = ({ level, upright }, [l, b, r, t]) =>
  [
    ...[b, t].map(at => isCovered(level, at, l, r)),
    ...[l, r].map(at => isCovered(upright, at, b, t))
  ].filter(Boolean).length > 2;

/**
 * The cells of a group of rules.
 *
 * @returns {{ xs: number[], ys: number[], cells: Object[] }|null} Cells `{ row, column, rowSpan,
 *   colSpan, box }`, rows from the top.
 */
export function cellsOf({ level, upright, box }) {
  const xs = placesOf([...upright.map(({ at }) => at), box[0], box[2]]);
  const ys = placesOf([...level.map(({ at }) => at), box[1], box[3]]).reverse();
  const columns = xs.length - 1;
  const rows = ys.length - 1;
  if (columns < 1 || rows < 1 || columns * rows > 20000) return null;
  const index = (row, column) => row * columns + column;
  const parent = Array.from({ length: rows * columns }, (_, at) => at);
  const find = at => {
    while (parent[at] !== at) at = parent[at];
    return at;
  };
  const join = (a, b) => {
    const [low, high] = [find(a), find(b)].sort((x, y) => x - y);
    parent[high] = low;
  };
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      if (column + 1 < columns && !isCovered(upright, xs[column + 1], ys[row + 1], ys[row])) {
        join(index(row, column), index(row, column + 1));
      }
      if (row + 1 < rows && !isCovered(level, ys[row + 1], xs[column], xs[column + 1])) {
        join(index(row, column), index(row + 1, column));
      }
    }
  }
  const spans = new Map();
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const root = find(index(row, column));
      const span = spans.get(root);
      if (!span) spans.set(root, { row, column, bottom: row, right: column, count: 1 });
      else {
        span.bottom = Math.max(span.bottom, row);
        span.right = Math.max(span.right, column);
        span.column = Math.min(span.column, column);
        span.count += 1;
      }
    }
  }
  const cells = [];
  const add = (row, column, rowSpan, colSpan) =>
    cells.push({
      row,
      column,
      rowSpan,
      colSpan,
      box: [xs[column], ys[row + rowSpan], xs[column + colSpan], ys[row]]
    });
  for (const [root, { row, column, bottom, right, count }] of spans) {
    const rowSpan = bottom - row + 1;
    const colSpan = right - column + 1;
    if (count === rowSpan * colSpan) {
      add(row, column, rowSpan, colSpan);
      continue;
    }
    // An L-shaped cell is no cell: a line is missing, so it is cut into its rows.
    for (let y = row; y <= bottom; y += 1) {
      let from = -1;
      for (let x = column; x <= right + 1; x += 1) {
        const isOwn = x <= right && find(index(y, x)) === root;
        if (isOwn && from < 0) from = x;
        if (!isOwn && from >= 0) {
          add(y, from, 1, x - from);
          from = -1;
        }
      }
    }
  }
  return { xs, ys, cells, rows, columns };
}

/** Which cell a point is in. */
export function cellFinder({ xs, ys, cells, rows, columns }) {
  const owner = new Array(rows * columns);
  for (const cell of cells) {
    for (let row = cell.row; row < cell.row + cell.rowSpan; row += 1) {
      for (let column = cell.column; column < cell.column + cell.colSpan; column += 1) {
        owner[row * columns + column] = cell;
      }
    }
  }
  return (u, v) => {
    if (!isInside([xs[0], ys[rows], xs[columns], ys[0]], u, v)) return null;
    let column = 0;
    while (column < columns - 1 && u > xs[column + 1]) column += 1;
    let row = 0;
    while (row < rows - 1 && v < ys[row + 1]) row += 1;
    return owner[row * columns + column];
  };
}

/** Rows and columns nobody uses (double lines, a gap between two cells) are taken out. */
export function compact(cells) {
  for (const [at, span] of [
    ['row', 'rowSpan'],
    ['column', 'colSpan']
  ]) {
    const used = [...new Set(cells.map(cell => cell[at]))].sort((a, b) => a - b);
    const place = new Map(used.map((value, index) => [value, index]));
    for (const cell of cells) {
      const end = cell[at] + cell[span];
      const spanned = used.filter(value => value >= cell[at] && value < end).length;
      cell[at] = place.get(cell[at]);
      cell[span] = Math.max(1, spanned);
    }
  }
  return cells;
}
