// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables whose rows are parted by level lines of one length, and nothing else: what stands between
 * two lines is a row. The columns are told by the gaps that all rows share. A coloured bar over
 * the whole width names the rows below it; it stays a heading between two tables.
 *
 * @module services/documents/accessibility/engine/structure/ruledRows
 */
import { around, isBold, last, leastOf, linesOf, median, mostOf } from './glyphs.js';
import { rowsWithin } from './textTable.js';

/** So many rows between two lines tell a table from a text with a few lines in it. */
const FEWEST = 5;
const HIGHEST_ROW = 100;
/** Rows without a line above them that can stand over the first line: the head and the first row. */
const MOST_ABOVE = 2;
/** More letters than this in most cells are a text in columns. */
const LONGEST = 160;

const isLike = (a, b) => Math.abs(a.from - b.from) < 5 && Math.abs(a.to - b.to) < 5;

/** Lines that were drawn cell by cell, put together. */
function wholeLines(rules) {
  const whole = [];
  const sorted = [...rules].sort((a, b) => a.from - b.from);
  for (const { at, from, to } of sorted) {
    const line = whole.find(own => Math.abs(own.at - at) < 0.7 && from < own.to + 2);
    if (line) line.to = Math.max(line.to, to);
    else whole.push({ at, from, to });
  }
  return whole;
}

/** Lines of one length with the bars between them, from the top: `{ high, low, isBar }`. */
function boundariesOf(rules, areas, width) {
  const long = wholeLines(rules).filter(({ from, to }) => to - from > 0.25 * width);
  const groups = [];
  for (const rule of [...long].sort((a, b) => b.at - a.at)) {
    const group = groups.find(([first]) => isLike(first, rule));
    if (!group) groups.push([rule]);
    else if (last(group).at - rule.at > 3) group.push(rule);
  }
  return groups
    .filter(group => group.length >= FEWEST && group.length < 200)
    .map(group => {
      const [{ from, to }] = group;
      const bars = areas
        .filter(({ isBlank, isLine, box: [l, b, r, t] }) => {
          const isHigh = t - b > 8 && t - b < 40;
          return !isBlank && !isLine && isHigh && isLike({ from: l, to: r }, { from, to });
        })
        .map(({ box: [, low, , high] }) => ({ high, low, isBar: true }));
      const lines = group
        .filter(({ at }) => !bars.some(({ high, low }) => at < high + 2 && at > low - 2))
        .map(({ at }) => ({ high: at, low: at }));
      const all = [...lines, ...bars].sort((a, b) => b.high - a.high);
      return { from, to, all };
    });
}

/** Where the columns part: the gaps that no line of any row reaches into. */
function gapsIn(rows, size) {
  const spans = [];
  const texts = rows.flat().sort((a, b) => a.u0 - b.u0);
  for (const { u0, u1 } of texts) {
    const span = last(spans);
    if (span && u0 < span[1] + 0.9 * size) span[1] = Math.max(span[1], u1);
    else spans.push([u0, u1]);
  }
  return spans;
}

/** The lines of two rows without a line between them: far more room than in a text. */
function blocksOf(lines) {
  const sorted = [...lines].sort((a, b) => b.base - a.base);
  const blocks = [[]];
  sorted.forEach((line, at) => {
    if (at && sorted[at - 1].base - line.base > 1.9 * line.size) blocks.push([]);
    last(blocks).push(line);
  });
  return blocks;
}

/** Whether the first row starts like the others, so that nothing makes it a head. */
const isAlike = ([first, ...others]) =>
  others.some(({ size }) => Math.abs(size - first.size) < 0.05 * size) &&
  others.every(line => isBold(line) === isBold(first)) &&
  others.some(({ drawn: [{ color }] }) => String(color) === String(first.drawn[0].color));

/**
 * @param {Object[]} glyphs - What stands in no table yet.
 * @param {Object} drawn
 * @param {Object[]} drawn.level - The level lines of the page.
 * @param {Object[]} drawn.areas
 * @param {number[]} drawn.sheet
 * @param {Object[]} walls
 * @returns {Object[]} Tables, each with the `glyphs` in it.
 */
export function ruledTablesOf(glyphs, { level, areas, sheet }, walls) {
  if (level.length > 3000) return [];
  const found = [];
  const taken = new Set();
  for (const { from, to, all } of boundariesOf(level, areas, sheet[2] - sheet[0])) {
    const free = glyphs.filter(
      ({ turn, isSpace, u0, u1 }) => !turn && !isSpace && u0 > from - 3 && u1 < to + 3
    );
    const linesIn = (high, low) =>
      linesOf(
        free.filter(glyph => glyph.base < high && glyph.base > low && !taken.has(glyph)),
        walls
      ).lines;
    // The rows between two boundaries, and before and after a bar.
    const groups = [[]];
    all.slice(1).forEach((next, at) => {
      const before = all[at];
      if (before.isBar) groups.push([]);
      if (before.low - next.high > HIGHEST_ROW) groups.push([]);
      else last(groups).push({ high: before.low, low: next.high });
    });
    if (last(all).isBar) groups.push([]);
    const closed = groups.flat().map(({ high, low }) => linesIn(high, low));
    const filled = closed.filter(lines => lines.length);
    if (filled.length < FEWEST || filled.length < 0.9 * closed.length) continue;
    if (filled.flat().some(({ drawn }) => drawn.some(({ form }) => form))) continue;
    const size = median(filled.flat().map(line => line.size));
    const spans = gapsIn(filled, size);
    if (spans.length < 2 || spans.length > 20) continue;
    const columnAt = ({ u0 }) => spans.findLastIndex(([start]) => u0 > start - 1);
    const columnsOf = lines => {
      const columns = spans.map(() => []);
      for (const line of lines) columns[Math.max(0, columnAt(line))].push(line);
      return columns;
    };
    const isRow = lines => {
      const columns = columnsOf(lines);
      return columns[0].length > 0 && columns.filter(own => own.length).length > 1;
    };
    const lengthOf = lines => lines.reduce((sum, { drawn }) => sum + drawn.length, 0);
    const cellsOf = filled.flatMap(columnsOf).filter(own => own.length);
    if (filled.filter(isRow).length < 0.9 * filled.length) continue;
    if (median(cellsOf.map(lengthOf)) > LONGEST) continue;

    // What stands in the columns above the first line and below the last one.
    const isFit = lines =>
      isRow(lines) &&
      lines.every(({ u0, u1 }) => {
        const [first, end] = [columnAt({ u0 }), spans.findLastIndex(([start]) => u1 > start + 1)];
        return first >= 0 && first === end && Math.abs(u0 - spans[first][0]) < 3 * size;
      });
    const heights = groups.flat().map(({ high, low }) => high - low);
    const usual = Math.min(median(heights), HIGHEST_ROW);
    const above = high => {
      const rows = [];
      for (let from = high; rows.length < MOST_ABOVE;) {
        const lines = linesIn(from + 1.3 * usual, from);
        const lowest = leastOf(lines.map(({ base }) => base));
        const row = lines.filter(({ base }) => base - lowest < 0.5 * size);
        if (!row.length || !isFit(row)) break;
        rows.unshift(row);
        from = mostOf(row.map(({ base }) => base)) + 0.5 * size;
      }
      return rows;
    };
    const below = low => {
      const lines = linesIn(low, low - usual - size).sort((a, b) => b.base - a.base);
      const end = lines.findIndex(({ base }, at) => at && lines[at - 1].base - base > 1.6 * size);
      const row = end < 0 ? lines : lines.slice(0, end);
      return row.length && isFit(row) ? [row] : [];
    };
    // Lines start and end with a bar or with the end of a table.
    const [first, end] = [all[0], last(all)];
    const bodies = groups.map(group =>
      group.flatMap(({ high, low }) => {
        const lines = linesIn(high, low);
        if (!lines.length) return [];
        const parts = rowsWithin(columnsOf(lines))?.map(row =>
          row.flatMap(({ entries }) => entries.map(({ line }) => line))
        );
        return [parts, blocksOf(lines)].find(rows => rows?.every(isRow)) || [lines];
      })
    );
    if (!first.isBar) bodies[0].unshift(...above(first.high));
    last(bodies).push(...below(end.low));
    for (const rows of bodies) {
      if (rows.length < 2) continue;
      const lines = rows.flat();
      const own = lines.flatMap(line => line.glyphs);
      for (const glyph of own) taken.add(glyph);
      found.push({
        kind: 'table',
        box: around(lines.map(({ u0, v0, u1, v1 }) => [u0, v0, u1, v1])),
        cells: rows.flatMap((row, at) =>
          columnsOf(row).map((texts, column) => ({
            row: at,
            column,
            rowSpan: 1,
            colSpan: 1,
            lines: texts.sort((a, b) => b.base - a.base || a.u0 - b.u0)
          }))
        ),
        rows: rows.length,
        columns: spans.length,
        isDrawn: false,
        isHeadless: spans.length === 2 && isAlike(rows.map(([line]) => line)),
        order: leastOf(own.map(({ order }) => order)),
        glyphs: own
      });
    }
  }
  return found;
}
