// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A few amounts with their unit, each beside what it is for, and in front the name of the two or
 * three that belong together: `in the plan: | income | 18.000 Euro` above `| expenses | 17.000 Euro`.
 * Statutes of budgets have them. Without lines and with so few rows they were read column by column.
 *
 * @module services/documents/accessibility/engine/structure/groupedAmounts
 */
import { around } from '../boxes.js';
import { leastOf, linesOf, mostOf } from './glyphs.js';

const FEWEST = 3;
/** In the size of the letters. */
const GAP = 1.5;
const ALIGNED = 0.3;
const SAME_LINE = 0.2;
const MOST_BELOW = 2.8;
const LONGEST_NAME = 80;
const AMOUNT = /^[-–+]?\s?\d[\d.\s']*(?:,(?:\d+|[-–]+))?\s?(?:Euro|EUR|€)[.,;]?$/;

const textOf = part =>
  part
    .map(({ char, u0, size }, at) => (at && u0 - part[at - 1].u1 > 0.15 * size ? ` ${char}` : char))
    .join('');
const startOf = part => part[0].u0;
const endOf = part => part.at(-1).u1;

/** The lines of a page, each in parts with wide gaps between them. */
function rowsOf(glyphs) {
  const rows = [];
  for (const glyph of [...glyphs].sort((a, b) => b.base - a.base)) {
    const row = rows.at(-1);
    if (row && row.base - glyph.base < SAME_LINE * glyph.size) row.glyphs.push(glyph);
    else rows.push({ base: glyph.base, size: glyph.size, glyphs: [glyph] });
  }
  for (const row of rows) {
    row.parts = [];
    for (const glyph of row.glyphs.sort((a, b) => a.u0 - b.u0)) {
      const part = row.parts.at(-1);
      if (part && glyph.u0 - endOf(part) < GAP * glyph.size) part.push(glyph);
      else row.parts.push([glyph]);
    }
  }
  return rows;
}

const isEntry = ({ parts }) =>
  (parts.length === 2 || parts.length === 3) &&
  AMOUNT.test(textOf(parts.at(-1))) &&
  parts.slice(0, -1).every(part => {
    const text = textOf(part);
    return /\p{L}{2}/u.test(text) && text.length < LONGEST_NAME;
  });

/** Whether a row stands in the columns of the one above it. */
function goesOn(above, row) {
  const near = ALIGNED * row.size;
  const [name, before] = [row.parts.at(-2), above.parts.at(-2)];
  const [amount, other] = [row.parts.at(-1), above.parts.at(-1)];
  return (
    above.base - row.base < MOST_BELOW * row.size &&
    Math.abs(startOf(name) - startOf(before)) < near &&
    (Math.abs(endOf(amount) - endOf(other)) < near ||
      Math.abs(startOf(amount) - startOf(other)) < near)
  );
}

function tableOf(rows) {
  const starts = rows.flatMap(({ parts }, at) => (parts.length === 3 ? [at] : []));
  const cells = rows.flatMap(({ parts }, row) => {
    const own = parts
      .slice(-2)
      .map((glyphs, at) => ({ row, column: at + 1, rowSpan: 1, colSpan: 1, glyphs }));
    if (parts.length < 3) return own;
    const next = starts.find(at => at > row) ?? rows.length;
    return [{ row, column: 0, rowSpan: next - row, colSpan: 1, glyphs: parts[0] }, ...own];
  });
  for (const cell of cells) cell.lines = linesOf(cell.glyphs).lines;
  const glyphs = cells.flatMap(cell => cell.glyphs);
  const atom = {
    kind: 'table',
    box: around(
      glyphs.map(({ u0, u1, base, size }) => [u0, base - 0.2 * size, u1, base + 0.75 * size])
    ),
    cells,
    rows: rows.length,
    columns: 3,
    isHeadless: true,
    isGrouped: true,
    headColumns: 2,
    isDrawn: false,
    order: leastOf(glyphs.map(({ order }) => order))
  };
  return { atom, glyphs };
}

/**
 * @param {Object[]} glyphs - Those of the page that are in no table yet.
 * @returns {{ atom: Object, glyphs: Object[] }[]}
 */
export function groupedAmounts(glyphs) {
  const drawn = glyphs.filter(({ isSpace, turn, form }) => !isSpace && !turn && !form);
  const runs = [];
  let run = [];
  for (const row of rowsOf(drawn)) {
    const isNext = isEntry(row);
    if (isNext && run.length && goesOn(run.at(-1), row)) run.push(row);
    else {
      run = isNext ? [row] : [];
      if (isNext) runs.push(run);
    }
  }
  return runs
    .filter(rows => {
      if (rows.length < FEWEST || rows[0].parts.length < 3) return false;
      const groups = rows.filter(({ parts }) => parts.length === 3).map(({ parts }) => parts[0]);
      const middle = leastOf(rows.map(({ parts }) => startOf(parts.at(-2))));
      const starts = groups.map(startOf);
      return (
        groups.length < rows.length &&
        mostOf(groups.map(endOf)) < middle &&
        mostOf(starts) - leastOf(starts) < rows[0].size
      );
    })
    .map(tableOf);
}
