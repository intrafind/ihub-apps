// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables without drawn cells: columns of short texts whose lines stand beside
 * each other. Wrong is worse than missing: columns of a running text, lists and
 * tables of contents are no tables.
 *
 * @module services/documents/accessibility/engine/structure/textTable
 */
import { around, isBold, last, median, shareBefore, leastOf } from './glyphs.js';

const MARK = /^(?:[•◦▪▫‣●○■□\-–—*·\uE000-\uF8FF\uFFFD]|\(?\d{1,3}[.)]|\(?[a-zA-Z][.)])$/u;
const MARKED = /^[•◦▪▫‣●○■□►▶➢➔✓\uE000-\uF8FF\uFFFD]\s?\S/u;
const PAGE_NUMBER = /^(?:\d{1,4}|[ivxlcdm]{1,6})$/i;
const UNIT =
  '(?:€|EUR|Euro|%|Prozent|Mio\\.?|Mrd\\.?|Tsd\\.?|T€|TEUR|kWh|km|kg|qm|m²|m³|m|cm|mm|t|l|ha|St\\.|Std\\.|v\\.\\s?H\\.)';
const NUMERIC = new RegExp(
  `^[\\p{N}\\p{P}\\p{S}\\s]*(?:${UNIT}(?:[\\s/]\\s?${UNIT}){0,2})?[\\p{P}\\s\\d²³]*$`,
  'u'
);
export const isNumeric = text => /\d|^[-–—x*.]$/i.test(text) && NUMERIC.test(text);

/** Lines beside each other, from the top; each knows its column. */
function levelsOf(columns) {
  const lines = columns.flatMap((items, column) => items.map(({ line }) => ({ line, column })));
  lines.sort((a, b) => b.line.base - a.line.base);
  const levels = [];
  for (const entry of lines) {
    const level = last(levels);
    if (level && level.base - entry.line.base < 0.4 * Math.max(level.size, entry.line.size)) {
      level.entries.push(entry);
    } else {
      levels.push({ base: entry.line.base, size: entry.line.size, entries: [entry] });
    }
  }
  for (const level of levels) level.columns = new Set(level.entries.map(({ column }) => column));
  return levels;
}

/**
 * Lines of a table, from the top, as rows: a name over several lines stands with its values
 * in the middle, at the top or at the end of it, and further away from the rows around it.
 *
 * @param {{ base: number, size: number }[]} levels
 * @param {Function} hasValues - Whether a line has the values of a row.
 * @returns {Object[][]} The lines of each row; a line that is no clear part of one is alone.
 */
export function wrappedRows(levels, hasValues) {
  const alone = levels.map(level => [level]);
  const steps = levels.slice(1).map((level, at) => levels[at].base - level.base);
  const inner = steps.filter((_, at) => !hasValues(levels[at]) || !hasValues(levels[at + 1]));
  if (!inner.length) return alone;
  const tight = leastOf(inner.filter((step, at) => step > 0.8 * levels[at].size));
  const blocks = [[levels[0]]];
  levels.slice(1).forEach((level, at) => {
    if (steps[at] < 1.12 * tight && steps[at] < 1.6 * level.size) last(blocks).push(level);
    else blocks.push([level]);
  });
  return blocks.flatMap(block =>
    block.filter(hasValues).length === 1 ? [block] : block.map(level => [level])
  );
}

/** Rows between the edges of coloured stripes, but for those that hold several. */
function stripedRows(rows, isNumber) {
  return rows.flatMap(row => {
    const counts = new Map();
    for (const { entries } of row) {
      for (const { column, line } of entries) {
        if (isNumber(line)) counts.set(column, (counts.get(column) || 0) + 1);
      }
    }
    return [...counts.values()].some(count => count > 1) ? row.map(level => [level]) : [row];
  });
}

/** Levels put together to rows: a cell can have several lines. */
function rowsOf(levels, rules, width, isStriped) {
  const cuts = rules.filter(({ from, to }) => to - from > 0.6 * width).map(({ at }) => at);
  const steps = levels.slice(1).map((level, index) => levels[index].base - level.base);
  const tight = median(steps.filter((step, index) => step < 1.6 * levels[index].size));
  const isRuled =
    cuts.length >= 3 &&
    levels.filter((level, index) => {
      const next = levels[index + 1];
      return next && cuts.some(at => at < level.base && at > next.base);
    }).length >= 2;
  const isNumber = ({ text }) => isNumeric(text);
  const hasValues = ({ entries }) =>
    entries.filter(({ column, line }) => column > 0 && isNumber(line)).length > 0;
  const wrapped = isRuled ? [] : wrappedRows(levels, hasValues);
  if (wrapped.filter(({ length }) => length > 1).length > 1) return wrapped;
  const rows = [];
  levels.forEach((level, index) => {
    const row = last(rows);
    const before = levels[index - 1];
    if (!row) {
      rows.push([level]);
      return;
    }
    const step = before.base - level.base;
    const isCut = cuts.some(at => at < before.base && at > level.base);
    let isNew = true;
    if (isRuled && (isStriped || cuts.some(at => at < level.base))) isNew = isCut;
    else if (isCut) isNew = true;
    else {
      const starts = level.entries.every(({ line }) => /^[\p{Ll}(]/u.test(line.text));
      const isPart = level.columns.size < row[0].columns.size && !level.columns.has(0);
      const isTight = step < 1.45 * level.size && (!tight || step < 1.2 * tight);
      const isWrapped =
        level.columns.size === 1 &&
        level.columns.has(0) &&
        isTight &&
        (starts || /-$/.test(last(row).entries[0]?.line.text || ''));
      isNew = !((isPart && isTight) || isWrapped || (starts && isTight));
    }
    if (isNew) rows.push([level]);
    else row.push(level);
  });
  return isStriped ? stripedRows(rows, isNumber) : rows;
}

const textOf = lines => lines.map(({ text }) => text).join(' ');

/**
 * @param {Object[]} items - Of a group with gutters.
 * @param {Object[][]} columns - The items by column.
 * @returns {Object|null} An item with a table as atom.
 */
export function textTableOf(
  items,
  columns,
  { level: rules = [], isSure = false, isStriped = false, fewest = 3 }
) {
  if (items.some(({ atom }) => atom) || columns.length > 30 || items.length < 6) return null;
  const box = around(items.map(item => item.box));
  const width = box[2] - box[0];
  const near = rules.filter(
    ({ at, from, to }) => at > box[1] && at < box[3] && from < box[2] && to > box[0]
  );
  const levels = levelsOf(columns);
  if (levels.length < fewest) return null;
  const rows = rowsOf(levels, near, width, isStriped);
  if (rows.length < fewest) return null;
  const grid = rows.map(row =>
    columns.map((_, column) =>
      row.flatMap(({ entries }) =>
        entries.filter(entry => entry.column === column).map(({ line }) => line)
      )
    )
  );
  const texts = grid.map(row => row.map(textOf));
  const filled = texts.filter(row => row.filter(Boolean).length >= 2).length;
  if (filled < 0.6 * rows.length && !isSure) return null;
  const table = () => {
    const cells = [];
    grid.forEach((row, at) =>
      row.forEach((lines, column) => cells.push({ row: at, column, rowSpan: 1, colSpan: 1, lines }))
    );
    return {
      box,
      order: leastOf(items.map(({ order }) => order)),
      atom: {
        kind: 'table',
        box,
        cells,
        rows: rows.length,
        columns: columns.length,
        isDrawn: false
      }
    };
  };
  if (isSure) return table();
  const first = texts.map(row => row[0]).filter(Boolean);
  if (first.length >= 2 && first.every(text => MARK.test(text))) return null;
  const isListed = columns.some((_, column) => {
    const own = texts.map(row => row[column]).filter(Boolean);
    return own.length >= 3 && own.filter(text => MARKED.test(text)).length >= 0.4 * own.length;
  });
  if (isListed) return null;
  // Two columns of running text, or a list of names and values.
  for (let column = 0; column < columns.length; column += 1) {
    const cells = texts
      .slice(1)
      .map(row => row[column])
      .filter(Boolean);
    if (cells.length < 3) continue;
    const small = cells.filter(text => /^\p{Ll}/u.test(text)).length;
    if (small >= 0.35 * cells.length && median(cells.map(text => text.length)) >= 22) return null;
  }
  // A word cut at the end of one row and finished in the next one is running text.
  const isCutText = columns.some((_, column) =>
    texts.some(
      (row, at) => /\p{Ll}-$/u.test(row[column]) && /^\p{Ll}/u.test(texts[at + 1]?.[column] || '')
    )
  );
  if (isCutText) return null;
  const numeric = columns.map((_, column) => {
    const cells = texts
      .slice(1)
      .map(row => row[column])
      .filter(Boolean);
    return cells.length > 0 && cells.filter(isNumeric).length >= 0.6 * cells.length;
  });
  const cuts = near.filter(({ from, to }) => to - from > 0.6 * width).length;
  const hasHead =
    grid[0].every(cell => !cell.length || cell.every(isBold)) &&
    !grid.slice(1).every(row => row.every(cell => !cell.length || cell.every(isBold)));
  if (columns.length === 2) {
    // Numbers that only grow beside words are the pages of a table of contents.
    const pages = texts
      .map(([, text]) => /^(\d{1,3})(?:\s?[-–]\s?\d{1,3})?$/.exec(text)?.[1])
      .filter(Boolean);
    const isGrowing = pages.every((page, at) => !at || Number(page) >= Number(pages[at - 1]));
    if (
      pages.length > 4 &&
      pages.length > 0.9 * texts.filter(([, text]) => text).length &&
      isGrowing
    )
      return null;
    // Lines as close as those of a text, without numbers: two addresses, not rows.
    const size = median(levels.map(level => level.size));
    const steps = levels.slice(1).map((level, at) => levels[at].base - level.base);
    if (!cuts && !numeric[1] && median(steps) < 1.5 * size) return null;
    if (texts.every(([, text]) => !text || PAGE_NUMBER.test(text)) && !cuts && !hasHead)
      return null;
    const labels = first.filter(text => /:$/.test(text)).length;
    if (labels > 0.5 * first.length) return null;
    if (!(
      cuts >= 2 ||
      (hasHead && filled >= 0.8 * rows.length) ||
      (numeric[1] && rows.length >= 4)
    ))
      return null;
  } else {
    const long = texts.flat().filter(text => text.length > 90).length;
    if (long > 0.3 * texts.flat().filter(Boolean).length && !cuts) return null;
    if (!cuts && !hasHead && !numeric.some(Boolean) && filled < 0.8 * rows.length) return null;
  }
  // Drawn column by column, it is a text in columns unless its numbers or lines say otherwise.
  const inColumns = columns
    .slice(1)
    .every((column, at) => (shareBefore(columns.slice(0, at + 1).flat(), column) ?? 0) > 0.95);
  if (inColumns && !cuts && !numeric.some(Boolean)) return null;
  return table();
}
