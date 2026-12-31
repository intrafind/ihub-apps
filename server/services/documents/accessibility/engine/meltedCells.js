// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether a table that was laid again is better than before, as far as code can tell: a cell with the
 * values of several rows in it is wrong whatever its heads are.
 *
 * @module services/documents/accessibility/engine/meltedCells
 */
import { turned } from './reviewLines.js';

/** `1.234,50`, `- 12 %`, `(3,4)`, `120 EUR` */
const VALUE = /^[-+–−(]?\s?\d[\d.,\s]*\)?\s*(?:%|€|EUR|T€)?$/u;

/** Cells with values below each other, and all values in the tables of a page. */
function countIn({ before, blocks }) {
  const count = { melted: 0, values: 0 };
  const cells = [...before, ...blocks].flatMap(({ rows = [] }) => rows.flat());
  for (const { lines = [] } of cells) {
    const values = lines.filter(({ kind, text }) => !kind && VALUE.test(text || ''));
    count.values += values.length;
    const middles = values
      .map(({ box, turn }) => turned(box, turn))
      .map(([, bottom, , top]) => ({ at: (bottom + top) / 2, height: top - bottom }));
    const isBelow = ({ at, height }) => middles[0].at - at > 0.5 * height;
    if (middles.length > 1 && middles.sort((a, b) => b.at - a.at).some(isBelow)) count.melted += 1;
  }
  return count;
}

/**
 * @param {Object} old - The page as `blocksOf` gave it before.
 * @param {Object} now - The same page with the new table.
 * @returns {boolean} At most half as many cells hold several rows, and no value left the tables.
 */
export function isLessMelted(old, now) {
  const [was, is] = [old, now].map(countIn);
  return was.melted > 0 && is.melted * 2 <= was.melted && is.values >= was.values;
}
