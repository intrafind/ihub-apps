// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Takes what stands in a box of its own above a table out of the table.
 *
 * @module services/documents/accessibility/engine/structure/framedRows
 */
import { leastOf, mostOf } from './glyphs.js';

/**
 * A first row in a frame of its own, far above the others, is no head of them: the day and the
 * number of a gazette stand in a box above its contents.
 *
 * @param {Object} block - Of the kind `table`, or any other one.
 * @param {number[][]} grids - The boxes of all closed frames of the page.
 * @returns {Object[]}
 */
export function cutFramed(block, grids) {
  const { kind, isDrawn, cells, rows } = block;
  if (kind !== 'table' || isDrawn || rows < 4 || !grids.length) return [block];
  const linesAt = at => cells.filter(({ row }) => row === at).flatMap(({ lines = [] }) => lines);
  const [first, second] = [linesAt(0), linesAt(1)];
  if (!first.length || !second.length || first.some(({ turn }) => turn)) return [block];
  const low = leastOf(first.map(({ base }) => base));
  const gap = low - mostOf(second.map(({ base }) => base));
  const isIn = ([l, b, r, t], { u0, u1, base }) => u0 > l && u1 < r && base > b && base < t;
  const isFramed = grids.some(
    box => first.every(line => isIn(box, line)) && !second.some(line => isIn(box, line))
  );
  if (!isFramed || gap < 4 * first[0].size) return [block];
  // The title of the rows below it can come next, alone in its row.
  const isTitled = cells.filter(({ row, lines }) => row === 1 && lines?.length).length === 1;
  const cut = isTitled ? 2 : 1;
  const rest = cells
    .filter(({ row }) => row >= cut)
    .map(cell => ({ ...cell, row: cell.row - cut }));
  const lines = rest.flatMap(cell => cell.lines || []);
  const box = [block.box[0], block.box[1], block.box[2], mostOf(lines.map(({ v1 }) => v1))];
  return [
    ...[first, ...(isTitled ? [second] : [])].map(own => ({
      kind: 'text',
      lines: own.sort((a, b) => b.base - a.base || a.u0 - b.u0),
      mark: null
    })),
    { ...block, cells: rest, rows: rows - cut, box }
  ];
}
