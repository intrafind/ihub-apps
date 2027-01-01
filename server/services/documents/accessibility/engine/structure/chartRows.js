// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tells the tables above and below a chart from the names and numbers of the chart.
 *
 * @module services/documents/accessibility/engine/structure/chartRows
 */
import { last } from './glyphs.js';

const VALUE = /^[-–+]?\d[\d.,\s]*%?$/;

/**
 * Rows of a table above or below a chart: a name and its values, in columns that end below each
 * other. They belong to the table, however near to the chart it begins.
 */
export function rowsBeyond([l, b, r, t], free) {
  const rows = [];
  const level = [...free].filter(
    ({ turn, v0, v1, u0, u1 }) =>
      turn === 0 && ((v0 + v1) / 2 < b || (v0 + v1) / 2 > t) && u1 > l && u0 < r
  );
  for (const line of level.sort((x, y) => y.base - x.base || x.u0 - y.u0)) {
    const row = last(rows);
    if (row && Math.abs(row[0].base - line.base) < 0.2 * line.size) row.push(line);
    else rows.push([line]);
  }
  const valuesOf = row =>
    row.filter((line, at) => VALUE.test(line.text) && row.slice(0, at).some(isWords));
  const isWords = ({ text }) => /\p{L}{2}/u.test(text);
  const ends = (one, other) => Math.abs(one.u1 - other.u1) < 0.3 * one.size;
  const isOver = (one, other) => one.u0 < other.u1 && one.u1 > other.u0;
  const taken = new Set();
  const near = (row, other) =>
    row !== other && Math.abs(row[0].base - other[0].base) < 8 * row[0].size;
  const isRow = row => {
    const values = valuesOf(row);
    return (
      values.length > 0 &&
      rows.filter(
        other =>
          near(row, other) && values.every(value => valuesOf(other).some(own => ends(own, value)))
      ).length > 1
    );
  };
  const found = rows.filter(isRow);
  for (const row of found) for (const line of row) taken.add(line);
  // The names of the columns, right above the first of them.
  for (const row of rows) {
    if (found.includes(row) || row.length < 3) continue;
    const isHead = found.some(
      other =>
        row[0].base > other[0].base &&
        row[0].base - other[0].base < 2.5 * row[0].size &&
        valuesOf(other).every(value => row.some(line => isOver(line, value)))
    );
    if (isHead) for (const line of row) taken.add(line);
  }
  return taken;
}
