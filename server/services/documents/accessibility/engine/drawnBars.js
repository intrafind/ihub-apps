// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds the bars of charts among the shapes of a page that no figure holds:
 * equally wide pieces that stand on one line and are not equally long.
 *
 * @module services/documents/accessibility/engine/drawnBars
 */

import { byPlace } from './touching.js';

const FEWEST_BARS = 4;
const FEWEST_LENGTHS = 3;
/** Points. */
const SAME = 1;
const SMALLEST = 3;
/** Of the page. What is larger is a ground. */
const LARGEST = 0.15;
/** Of a channel of a color. What is lighter in all of them is paper. */
const LIGHT = 245;
/** Points between two bars of one chart, in widths of a bar. */
const APART = 8;

const sideOf = (box, axis) => box[axis + 2] - box[axis];

/** Bars of one chart lie beside each other, not behind each other as the lines of a table do. */
function rowsOfBars(parts, axis) {
  const along = 1 - axis;
  const groups = [];
  const seen = new Set();
  const endingIn = byPlace(parts, ({ box }) => [box[along], box[along + 2]]);
  for (const first of parts) {
    // The end all bars share: the line they stand on, or hang from.
    for (const base of [first.box[along], first.box[along + 2]]) {
      if (seen.has(first)) break;
      const thick = sideOf(first.box, axis);
      // A bit more room: the exact check is the one below.
      const row = endingIn(base - 2 * SAME, base + 2 * SAME)
        .filter(
          ({ box }) =>
            Math.abs(sideOf(box, axis) - thick) <= 1.5 * SAME &&
            Math.min(Math.abs(box[along] - base), Math.abs(box[along + 2] - base)) <= SAME
        )
        .sort((a, b) => a.box[axis] - b.box[axis]);
      const beside = row.filter(
        ({ box }, at) =>
          !at ||
          (box[axis] >= row[at - 1].box[axis + 2] - 0.2 * thick &&
            box[axis] - row[at - 1].box[axis + 2] < APART * thick)
      );
      const lengths = new Set(row.map(({ box }) => Math.round(sideOf(box, along) / 2)));
      if (beside.length < FEWEST_BARS || beside.length < row.length) continue;
      if (lengths.size < FEWEST_LENGTHS) continue;
      row.forEach(part => seen.add(part));
      groups.push(row);
    }
  }
  return groups;
}

/** Whether a shape can be a bar or another piece of a drawing: filled, and not a line or paper. */
export const isSolid = ({ box, isPicture, isFilled, color = [0] }, pageArea) =>
  !isPicture &&
  isFilled !== false &&
  Math.min(sideOf(box, 0), sideOf(box, 1)) >= SMALLEST &&
  sideOf(box, 0) * sideOf(box, 1) < LARGEST * pageArea &&
  !(Array.isArray(color) && Math.min(...color) >= LIGHT);

/**
 * @param {Object[]} shapes - Of one page, those that belong to nothing.
 * @param {number} pageArea
 * @returns {Array<Object[]>} The bars of each chart.
 */
export function barsOf(shapes, pageArea) {
  const parts = shapes
    .filter(shape => isSolid(shape, pageArea) && !shape.hasCurves)
    .flatMap(shape => (shape.rects || [shape.box]).map(box => ({ shape, box })))
    .filter(({ box }) => Math.min(sideOf(box, 0), sideOf(box, 1)) >= SMALLEST);
  return [0, 1].flatMap(axis => rowsOfBars(parts, axis)).map(row => row.map(({ shape }) => shape));
}
