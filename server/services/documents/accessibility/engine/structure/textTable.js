// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables without drawn cells: columns of short texts whose lines stand beside
 * each other. Wrong is worse than missing: columns of a running text, lists and
 * tables of contents are no tables.
 *
 * @module services/documents/accessibility/engine/structure/textTable
 */
import { around } from '../boxes.js';
import { textIn } from '../letters.js';
import { inRuns } from '../runs.js';
import { isBold, last, median, shareBefore, leastOf, mostOf } from './glyphs.js';

/** The name of a table, with its number. */
export const TABLE_NAME = /^(?:tab(?:elle|\.)?|table)\s?\d/i;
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
function levelsIn(columns) {
  const lines = columns.flatMap((items, column) => items.map(({ line }) => ({ line, column })));
  lines.sort((a, b) => b.line.base - a.line.base);
  const isLevel = ([{ line: first }], { line }) =>
    first.base - line.base < 0.4 * Math.max(first.size, line.size);
  return inRuns(lines, isLevel).map(entries => ({
    base: entries[0].line.base,
    size: entries[0].line.size,
    entries,
    columns: new Set(entries.map(({ column }) => column))
  }));
}

const LEADERS = /(?:[.…·]\s?){4,}$/;

/**
 * Lines of a table, from the top, as rows: a name over several lines stands with its values
 * in the middle, at the top or at the end of it, and further away from the rows around it.
 *
 * @param {{ base: number, size: number }[]} levels
 * @param {Function} hasValues - Whether a line has the values of a row.
 * @returns {Object[][]} The lines of each row; a line that is no clear part of one is alone.
 */
export function wrappedRows(levels, hasValues) {
  // The values stand between two lines of their name, half a line away from each.
  const isHalf = (above, below) => below && above.base - below.base < 0.75 * above.size;
  const middle = levels.findIndex(
    (level, at) =>
      at > 0 &&
      hasValues(level) &&
      isHalf(levels[at - 1], level) &&
      isHalf(level, levels[at + 1]) &&
      ![levels[at - 1], levels[at + 1]].some(hasValues)
  );
  if (middle > 0) {
    // As many lines above the values as below them.
    const [high, low] = [levels[middle - 1], levels[middle + 1]];
    const step = high.base - low.base;
    const isLine = (upper, lower) =>
      upper && lower && Math.abs(upper.base - lower.base - step) < 0.1 * step;
    let count = 1;
    const isMore = () => {
      const [above, below] = [levels[middle - count - 1], levels[middle + count + 1]];
      return (
        isLine(above, levels[middle - count]) &&
        isLine(levels[middle + count], below) &&
        !hasValues(above) &&
        !hasValues(below)
      );
    };
    while (isMore()) count += 1;
    const [before, after] = [levels.slice(0, middle - count), levels.slice(middle + count + 1)];
    return [
      ...(before.length ? wrappedRows(before, hasValues) : []),
      levels.slice(middle - count, middle + count + 1),
      ...(after.length ? wrappedRows(after, hasValues) : [])
    ];
  }
  const alone = levels.map(level => [level]);
  const steps = levels.slice(1).map((level, at) => levels[at].base - level.base);
  const inner = steps.filter((_, at) => !hasValues(levels[at]) || !hasValues(levels[at + 1]));
  if (!inner.length) return alone;
  const tight = leastOf(inner.filter((step, at) => step > 0.8 * levels[at].size));
  const blocks = [[levels[0]]];
  // Dots lead from the end of a name to its values: the next line is another name.
  const isEnded = ({ entries = [] }) =>
    entries.some(({ line }) => LEADERS.test(line?.text) && /\p{L}/u.test(line.text));
  levels.slice(1).forEach((level, at) => {
    if (!isEnded(levels[at]) && steps[at] < 1.12 * tight && steps[at] < 1.6 * level.size)
      last(blocks).push(level);
    else blocks.push([level]);
  });
  return blocks.flatMap(block =>
    block.filter(hasValues).length === 1 ? [block] : block.map(level => [level])
  );
}

/**
 * The rows that stand in one row of a drawn table without lines between them.
 *
 * @param {Object[][]} columns - The lines of text of each cell.
 * @returns {Object[][]|null} The lines of each row, each with its `column`, from the top.
 */
export function rowsWithin(columns) {
  const filled = columns.flatMap((lines, column) => (lines.length ? [column] : []));
  if (filled.length < 2) return null;
  const levels = levelsIn(columns.map(lines => lines.map(line => ({ line }))));
  if (levels.length < 2) return null;
  const isNumber = ({ line }) => isNumeric(line.text);
  const [first, ...others] = filled;
  const linesOf = row => row.flatMap(({ entries }) => entries);
  const isNamed = row => linesOf(row).some(({ column }) => column === first);
  // Columns of numbers: what stands level in most of them is a row.
  const numeric = others.filter(column => {
    const own = columns[column];
    return own.length > 1 && own.filter(line => isNumeric(line.text)).length >= 0.7 * own.length;
  });
  const countOf = ({ entries }) =>
    entries.filter(entry => numeric.includes(entry.column) && isNumber(entry)).length;
  const hasValues = level => countOf(level) >= Math.max(1, 0.5 * numeric.length);
  const values = levels.filter(hasValues).length;
  if (numeric.length && values > 1) {
    // Lines without a value and without a name go on in the row above them.
    const rows = [];
    // `(in square metres)` below a name, level with the values of both.
    const isRest = row => {
      const [above, own] = [last(rows).at(-1), row[0]];
      const [name] = own.entries.filter(({ column }) => column === first);
      return (
        !last(rows).some(hasValues) &&
        /^\(/.test(name?.line.text) &&
        above.base - own.base < 1.45 * own.size
      );
    };
    for (const row of wrappedRows(levels, hasValues)) {
      if (rows.length && ((!isNamed(row) && !row.some(hasValues)) || isRest(row)))
        last(rows).push(...row);
      else rows.push(row);
    }
    const own = rows.filter(row => row.some(hasValues));
    // The sums can stand below the last row without a name.
    const isSum = !isNamed(last(own)) && linesOf(last(own)).every(isNumber);
    const named = isSum ? own.slice(0, -1) : own;
    // Two halves side by side, each with names and values: a row can have a name in one of them.
    const nameOf = column => filled.findLast(own => own < column && !numeric.includes(own));
    const isTwofold = new Set(numeric.map(nameOf)).size > 1;
    const isHalfNamed = row => {
      const entries = linesOf(row);
      const valued = entries.filter(entry => numeric.includes(entry.column));
      return valued.some(({ column }) =>
        entries.some(({ column: other }) => other === nameOf(column))
      );
    };
    const hasName = row => isNamed(row) || (isTwofold && isHalfNamed(row));
    if (own.length === values && named.filter(hasName).length >= 0.75 * named.length) return rows;
  }
  if (levels.length < 3) return null;
  // Wider gaps through all columns, with a name below each of them.
  const steps = levels.slice(1).map((level, at) => levels[at].base - level.base);
  const tight = leastOf(steps.filter((step, at) => step > 0.9 * levels[at].size));
  const isWide = step => step > 1.35 * tight;
  const starts = levels.filter((_, at) => !at || isWide(steps[at - 1]));
  const isText = ({ entries }) =>
    entries.some(({ column, line }) => column === first && !/^\p{Ll}/u.test(line.text));
  const split = isStart => {
    const rows = [];
    for (const level of levels) {
      if (isStart(level) || !rows.length) rows.push([level]);
      else last(rows).push(level);
    }
    return rows;
  };
  const fits = rows =>
    rows.length > 2 &&
    rows.every(row => isNamed(row) && new Set(linesOf(row).map(({ column }) => column)).size > 1);
  if (steps.some(step => !isWide(step))) {
    const rows = split(level => starts.includes(level));
    if (fits(rows)) return rows;
  }
  // Names at the first line of their rows, with more room below some of them than a text has.
  const names = levels.filter(isText);
  const between = names.slice(1).map((level, at) => names[at].base - level.base);
  const isTold =
    columns[first].length === names.length &&
    names[0] === levels[0] &&
    between.some(step => step > 1.8 * tight) &&
    names.every(({ columns: own }) => filled.every(column => own.has(column)));
  if (isTold) {
    const rows = split(level => names.includes(level));
    if (fits(rows)) return rows;
  }
  return null;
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
  if (isStriped) return stripedRows(rows, isNumber);
  if (!isRuled) return rows;
  // Lines between groups of rows: what stands between two of them can be more than one row.
  return rows.flatMap(row => {
    if (row.length < 2) return [row];
    const columns = [];
    for (const { entries } of row)
      for (const { column, line } of entries) (columns[column] ??= []).push(line);
    return rowsWithin(Array.from(columns, lines => lines || [])) || [row];
  });
}

/**
 * A name of a column over two lines beside names of one line gives the head a line with fewer
 * names: it is a part of the row that its other line stands in.
 */
function joinHeadLines(rows) {
  const isSame = ({ line: a }, { line: b }) =>
    isBold(a) === isBold(b) &&
    Math.abs(a.size - b.size) < 0.1 * a.size &&
    (Math.abs(a.u0 - b.u0) < 0.3 * a.size ||
      Math.abs(a.u1 - b.u1) < 0.3 * a.size ||
      Math.abs(a.u0 + a.u1 - b.u0 - b.u1) < 0.6 * a.size);
  const isPart = (few, many) => {
    const others = many.flatMap(({ entries }) => entries);
    return (
      few.length === 1 &&
      few[0].columns.size < new Set(others.map(({ column }) => column)).size &&
      few[0].entries.every(
        entry =>
          !isNumeric(entry.line.text) &&
          others.some(
            other =>
              other.column === entry.column &&
              Math.abs(entry.line.base - other.line.base) < 1.45 * entry.line.size &&
              isSame(entry, other)
          )
      )
    );
  };
  const isHead = row =>
    row.every(({ entries }) => entries.every(({ line }) => isBold(line) && !isNumeric(line.text)));
  // Names of one, two and three lines in the middle of the head stand on many different levels.
  const levels = rows.flat();
  const isClose = (level, at) => levels[at].base - level.base < 0.95 * level.size;
  const end = 1 + levels.slice(1).findIndex((level, at) => !isClose(level, at));
  const top = levels.slice(0, end);
  const count = rows.findIndex(([first]) => first === levels[end]);
  const isOne =
    end > 2 &&
    count > 1 &&
    rows.length > count + 1 &&
    top.at(-1).base - levels[end].base > 1.2 * levels[end].size &&
    top.every(({ entries }) => entries.every(({ line }) => !isNumeric(line.text)));
  if (isOne) return [top, ...rows.slice(count)];
  if (rows.length < 4 || !isHead(rows[0]) || !isHead(rows[1]) || isHead(rows[3])) return rows;
  const [first, second, ...others] = rows;
  if (isPart(first, second) || isPart(second, first)) return [[...first, ...second], ...others];
  return rows;
}

/**
 * Whether a column holds nothing but a name in the head, above the gap between the names of its
 * neighbours: `2031` over `Plan` and `Actual`. It is the name of both, not one more column.
 */
function isNameOnly(grid, column) {
  const at = grid.findIndex(row => row[column].length > 0);
  if (column < 1 || at < 0 || at > 2 || at > grid.length - 3) return false;
  if (grid.slice(at + 1).some(row => row[column].length > 0)) return false;
  const isBeside = row => row[column - 1]?.length > 0 && row[column + 1]?.length > 0;
  return !grid[at][column - 1].length && !grid[at][column + 1]?.length && isBeside(grid[at + 1]);
}

/**
 * Whether a column holds the second words of the names in the one before it: `A 10`, `A 12`. All
 * gaps are those between two words, though they stand below each other as between two columns.
 */
function isNameCut(grid, column) {
  if (column < 1) return false;
  const pairs = grid.filter(row => row[column].length === 1 && row[column - 1].length === 1);
  const isWord = row => {
    const [[before], [line]] = [row[column - 1], row[column]];
    const gap = line.u0 - before.u1;
    return /\p{L}/u.test(before.text) && gap < 0.4 * line.size && before.base === line.base;
  };
  const alone = grid.filter(row => row[column].length && !row[column - 1].length).length;
  return pairs.length > 2 && !alone && pairs.every(isWord);
}

/** The lines of each row by column, from `{ line, column }`. */
export const gridOf = (rows, count) =>
  rows.map(row =>
    Array.from({ length: count }, (_, column) =>
      row
        .filter(entry => entry.column === column)
        .map(({ line }) => line)
        .sort((a, b) => b.base - a.base || a.u0 - b.u0)
    )
  );

/** A table nobody drew, as an item of a group: `grid` holds the lines of each cell, row by row. */
export function tableOf(items, grid) {
  const box = around(items.map(item => item.box));
  const cells = grid.flatMap((row, at) =>
    row.map((lines, column) => ({ row: at, column, rowSpan: 1, colSpan: 1, lines }))
  );
  return {
    box,
    order: leastOf(items.map(({ order }) => order)),
    atom: {
      kind: 'table',
      box,
      cells,
      rows: grid.length,
      columns: grid[0].length,
      isDrawn: false
    }
  };
}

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
  const levels = levelsIn(columns);
  if (levels.length < fewest) return null;
  // The line below the last row ends it, though it stands outside of the text.
  const end = box[1] - 1.5 * last(levels).size;
  const bounds = rules.filter(
    ({ at, from, to }) => at > end && at < box[3] && from < box[2] && to > box[0]
  );
  const rows = joinHeadLines(rowsOf(levels, bounds, width, isStriped));
  if (rows.length < fewest) return null;
  const grid = gridOf(
    rows.map(row => row.flatMap(({ entries }) => entries)),
    columns.length
  );
  const over = columns.findIndex(
    (_, column) => isNameOnly(grid, column) || isNameCut(grid, column)
  );
  if (over > 0) {
    const fewer = columns.toSpliced(over - 1, 2, [...columns[over - 1], ...columns[over]]);
    return textTableOf(items, fewer, { level: rules, isSure, isStriped, fewest });
  }
  const texts = grid.map(row => row.map(own => textIn(own)));
  const filled = texts.filter(row => row.filter(Boolean).length >= 2).length;
  if (filled < 0.6 * rows.length && !isSure) return null;
  if (isSure) return tableOf(items, grid);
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
  return tableOf(items, grid);
}

/**
 * Names over several columns, one for each group of as many: `2031` over `Plan` and `Actual`,
 * and `2032` over the next two. Without lines such a name was put into the one column it stands
 * above; the groups show in the names below that come again, or in where the names stand.
 */
export function spreadNames(table) {
  const linesIn = cell => cell.lines || [];
  const text = cell => textIn(linesIn(cell));
  const at = row => table.cells.filter(cell => cell.row === row && cell.column > 0);
  const count = table.columns - 1;
  for (let row = 0; row < Math.min(3, table.rows - 2); row += 1) {
    const [names, below, next] = [at(row), at(row + 1), at(row + 2)];
    if (names.length !== count || below.length !== count) return;
    const isOne = cell => cell.colSpan === 1 && cell.rowSpan === 1;
    if (!names.every(isOne) || !below.every(isOne) || !below.every(text)) return;
    if (below.some(cell => isNumeric(text(cell)))) return;
    if (!next.some(cell => isNumeric(text(cell)))) continue;
    const filled = names.filter(text);
    const wide = count / filled.length;
    if (filled.length < 1 || wide < 2 || !Number.isInteger(wide)) return;
    const blockOf = ({ column }) => Math.floor((column - 1) / wide);
    if (filled.some((cell, index) => blockOf(cell) !== index)) return;
    const lower = [...below].sort((a, b) => a.column - b.column);
    const isAgain =
      filled.length > 1 && lower.every((cell, index) => text(cell) === text(lower[index % wide]));
    const middle = cells => {
      const lines = cells.flatMap(linesIn);
      return (leastOf(lines.map(({ u0 }) => u0)) + mostOf(lines.map(({ u1 }) => u1))) / 2;
    };
    const isCentred = filled.every((cell, index) => {
      const own = lower.slice(index * wide, (index + 1) * wide);
      const { size } = linesIn(cell)[0];
      return Math.abs(middle([cell]) - middle(own)) < size;
    });
    if (!isAgain && !isCentred) return;
    for (const cell of filled) {
      cell.column = blockOf(cell) * wide + 1;
      cell.colSpan = wide;
    }
    table.cells = table.cells.filter(cell => !names.includes(cell) || filled.includes(cell));
    return;
  }
}
