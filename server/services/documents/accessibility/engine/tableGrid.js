// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Puts pieces of text into the rows and columns of a table. Whoever sees the
 * page names one piece of each column and the highest piece of each row; where
 * all others belong follows from their places.
 *
 * @module services/documents/accessibility/engine/tableGrid
 */
import { turned } from './reviewLines.js';

/** Of the width of a column: how far a head may stand from the middle of the columns it names. */
const OFF_MIDDLE = 0.2;
/** Letters of a line that are quoted, so whoever named it knows which one is meant. */
const QUOTED = 40;

/** Of its height: pieces of one line further apart than this stand in two columns. */
const APART = 3;
/** Share of a column that a head has to cover to stand over it. */
const COVERS = 0.5;

const middleOf = ([, bottom, , top]) => (bottom + top) / 2;
const heightOf = ([, bottom, , top]) => Math.max(top - bottom, 1);
const isNumber = Number.isInteger;
const quote = ({ text = '' }) => JSON.stringify(text.slice(0, QUOTED));

/** Which way most of the texts run. */
function mainTurn(pieces) {
  const counts = [0, 0, 0, 0];
  for (const { turn } of pieces) if (turn !== undefined) counts[turn] += 1;
  return counts.indexOf(Math.max(...counts));
}

/** Closer than this, two lines are in one row. */
function leastStep(pieces) {
  const heights = pieces.map(({ at }) => heightOf(at)).sort((a, b) => a - b);
  return 0.6 * heights[Math.floor(heights.length / 2)];
}

/** The top of each line of print. */
function linesOfPrint(pieces, step) {
  const rows = [];
  for (const { at } of [...pieces].sort((a, b) => middleOf(b.at) - middleOf(a.at))) {
    const row = rows.at(-1);
    if (row && row.middle - middleOf(at) < step) row.top = Math.max(row.top, at[3]);
    else rows.push({ middle: middleOf(at), top: at[3] });
  }
  return rows.map(({ top }) => top);
}

/** Where each column begins and ends: the named piece, and all values under or over it alone. */
function bandsOf(named, pieces, refuse) {
  const sorted = [...named].sort((a, b) => a.at[0] + a.at[2] - b.at[0] - b.at[2]);
  const bands = sorted.map(({ at }) => [at[0], at[2]]);
  bands.forEach((band, at) => {
    const next = bands[at + 1];
    if (!next || band[1] <= next[0]) return;
    if (band[1] - next[0] > COVERS * Math.min(band[1] - band[0], next[1] - next[0])) {
      refuse(
        'columns-overlap',
        `the lines ${quote(sorted[at])} and ${quote(sorted[at + 1])}, named for two columns, stand in the same one`
      );
    }
    band[1] = next[0] = (band[1] + next[0]) / 2;
  });
  const wide = ({ at }) => at[2] - at[0];
  for (const { at } of [...pieces].sort((a, b) => wide(a) - wide(b))) {
    const met = bands.filter(([left, right]) => Math.min(right, at[2]) > Math.max(left, at[0]));
    if (met.length !== 1) continue;
    const place = bands.indexOf(met[0]);
    met[0][0] = Math.max(Math.min(met[0][0], at[0]), bands[place - 1]?.[1] ?? -Infinity);
    met[0][1] = Math.min(Math.max(met[0][1], at[2]), bands[place + 1]?.[0] ?? Infinity);
  }
  return bands;
}

/** The columns a piece stands in, from the first to the last. */
function columnsOf([left, , right], bands) {
  const shares = bands.map(
    ([from, to]) => Math.max(0, Math.min(right, to) - Math.max(left, from)) / Math.max(to - from, 1)
  );
  const middle = (left + right) / 2;
  const met = shares.flatMap((share, at) =>
    share >= COVERS || (middle >= bands[at][0] && middle <= bands[at][1]) ? [at] : []
  );
  if (met.length) return [met[0], met.at(-1)];
  const best = shares.indexOf(Math.max(...shares));
  if (shares[best] > 0) return [best, best];
  const gaps = bands.map(([from, to]) => Math.max(from - right, left - to));
  const next = gaps.indexOf(Math.min(...gaps));
  return [next, next];
}

const rangeOf = (value, most, refuse) => {
  const [first, last = first] = Array.isArray(value) ? value : [];
  if (!isNumber(first) || !isNumber(last) || first < 1 || last < first || last > most) {
    refuse('wrong-count', `there is no row or column ${JSON.stringify(value)} in the new table`);
  }
  return [first - 1, last - 1];
};

/** Two pieces of one line in one cell with a column between them that nobody named. */
function gapIn(lines) {
  const sorted = lines.filter(({ kind }) => !kind).sort((a, b) => a.at[0] - b.at[0]);
  for (const [index, piece] of sorted.entries()) {
    const next = sorted
      .slice(index + 1)
      .find(other => Math.abs(middleOf(piece.at) - middleOf(other.at)) < 0.5 * heightOf(piece.at));
    if (next && next.at[0] - piece.at[2] > APART * heightOf(piece.at)) return [piece, next];
  }
  return null;
}

/** The columns a head stands over in the middle: of those that are free beside it. */
function middleOver([left, , right], [first, last], bands, isFree) {
  const middle = (left + right) / 2;
  const width = (bands.at(-1)[1] - bands[0][0]) / bands.length;
  let best = [first, last];
  for (let from = first; from >= 0 && (from === first || isFree(from)); from -= 1) {
    for (let to = last; to < bands.length && (to === last || isFree(to)); to += 1) {
      const off = Math.abs((bands[from][0] + bands[to][1]) / 2 - middle);
      if (to - from > best[1] - best[0] && off < OFF_MIDDLE * width) best = [from, to];
    }
  }
  return best;
}

/**
 * @param {Object[]} pieces - From `reviewLines.js`, of everything that goes into the table.
 * @param {Object} wanted - Pieces, not their numbers: `columns` one of each column; `rows` the
 *   highest of each row, or none when each line of print is a row; `headRows`; `headColumns`; `groupRows` numbers
 *   of rows that are one name for the rows below; `cells` `{ pieces, rows: [first, last],
 *   columns: [first, last] }` for what stands over more than one, or is hard to place; `out` a set
 *   of pieces that do not belong to the table.
 * @param {(code: string, detail?: string) => never} refuse - `detail`: what has to change, in words
 *   for whoever wanted it.
 * @returns {{ above: Object[], below: Object[], width: number, rows: Array<Array<{ column: number,
 *   colSpan: number, rowSpan: number, pieces: Object[] }>> }} `above`, `below`: what stays outside.
 */
export function layTable(pieces, wanted, refuse) {
  const turn = mainTurn(pieces);
  for (const piece of pieces) piece.at = turned(piece.box, turn);
  const isIn = piece => !wanted.out.has(piece);
  if (wanted.columns.length < 2 || new Set(wanted.columns).size !== wanted.columns.length) {
    refuse('wrong-count', '"columns" needs one line for each column, at least two different ones');
  }
  if ([...wanted.columns, ...wanted.rows].some(piece => !isIn(piece))) {
    refuse('wrong-count', 'a line in "out" is also named for a row or a column');
  }
  const own = pieces.filter(isIn);
  const step = leastStep(own);
  const named = [...wanted.rows].sort((a, b) => b.at[3] - a.at[3]);
  const tops = named.length ? named.map(({ at }) => at[3]) : linesOfPrint(own, step);
  const same = named.findIndex((_, at) => at && tops[at - 1] - tops[at] < step);
  if (same > 0) {
    refuse(
      'row-twice',
      `${quote(named[same - 1])} and ${quote(named[same])}, named for two rows, stand in the same one`
    );
  }
  const placed = new Map();
  for (const cell of wanted.cells) {
    const area = {
      rows: rangeOf(cell.rows, tops.length, refuse),
      columns: rangeOf(cell.columns, wanted.columns.length, refuse)
    };
    for (const piece of cell.pieces) {
      if (!isIn(piece) || placed.has(piece)) {
        refuse('changed-twice', `${quote(piece)} is named twice in "cells", or also in "out"`);
      }
      placed.set(piece, area);
    }
  }
  const rowOf = ({ at }) => tops.findLastIndex(top => middleOf(at) < top);
  const inside = own.filter(piece => placed.has(piece) || rowOf(piece) >= 0);
  const groups = new Set(wanted.groupRows.map(row => rangeOf([row], tops.length, refuse)[0]));
  // The name of a group goes over the full width anyway.
  for (const [piece, { rows: area }] of placed) if (groups.has(area[0])) placed.delete(piece);
  const free = inside.filter(piece => !placed.has(piece));
  // A head can be wider than its column and reach into the next one.
  const values = free.filter(piece => !groups.has(rowOf(piece)) && rowOf(piece) >= wanted.headRows);
  const bands = bandsOf(wanted.columns, values, refuse);
  const width = bands.length;

  /** Which cell has a place: `rows[row][column]`. */
  const taken = tops.map(() => []);
  const cells = [];
  const open = ({ rows: [top, bottom], columns: [left, right] }) => {
    const cell = {
      row: top,
      column: left,
      rowSpan: bottom - top + 1,
      colSpan: right - left + 1,
      pieces: []
    };
    for (let row = top; row <= bottom; row += 1) {
      for (let column = left; column <= right; column += 1) {
        if (taken[row][column]) {
          const [other] = taken[row][column].pieces;
          const place = `row ${row + 1}, column ${column + 1}`;
          refuse(
            'cells-overlap',
            `two of the "cells" cover ${place}${other ? `; one is ${quote(other)}` : ''}`
          );
        }
        taken[row][column] = cell;
      }
    }
    cells.push(cell);
    return cell;
  };
  for (const row of groups) open({ rows: [row, row], columns: [0, width - 1] });
  const areas = new Map();
  for (const [piece, area] of placed) {
    const key = [area.rows, area.columns].join();
    if (!areas.has(key)) areas.set(key, open(area));
    areas.get(key).pieces.push(piece);
  }
  const spans = [];
  for (const piece of free) {
    const row = rowOf(piece);
    let [first, last] = columnsOf(piece.at, bands);
    if (groups.has(row)) first = last = 0;
    // Only heads stand over several columns; a long text runs over the empty cell beside it.
    else if (row >= wanted.headRows) last = first;
    if (last > first) spans.push({ piece, row, first, last });
    else
      (taken[row][first] || open({ rows: [row, row], columns: [first, first] })).pieces.push(piece);
  }
  const names = Math.max(1, wanted.headColumns);
  const lowest = wanted.headRows - 1;
  // A head over heads stands over the middle of them.
  for (const cell of cells) {
    const { row, column, rowSpan, colSpan, pieces: own } = cell;
    const isPlaced = own.some(piece => placed.has(piece));
    if (isPlaced || column < names || row + rowSpan > lowest || rowSpan > 1 || colSpan > 1)
      continue;
    const isFree = at =>
      at >= names &&
      !taken[row][at] &&
      !spans.some(span => span.row === row && span.first <= at && span.last >= at) &&
      taken.slice(row + 1, lowest + 1).some(line => line[at]);
    const box = own
      .map(({ at }) => at)
      .reduce((a, b) => [Math.min(a[0], b[0]), 0, Math.max(a[2], b[2]), 0]);
    const [from, to] = middleOver(box, [column, column], bands, isFree);
    for (let at = from; at <= to; at += 1) taken[row][at] = cell;
    Object.assign(cell, { column: from, colSpan: to - from + 1 });
  }
  for (const { piece, row, first, last } of spans) {
    let end = first;
    while (end < last && !taken[row][end + 1]) end += 1;
    (taken[row][first] || open({ rows: [row, row], columns: [first, end] })).pieces.push(piece);
  }
  // The name of the first columns stands in the middle of several rows of heads: it is one of all.
  for (const cell of cells) {
    const isFirst = cell.column + cell.colSpan <= Math.max(1, wanted.headColumns);
    if (!isFirst || cell.row + cell.rowSpan > wanted.headRows) continue;
    const columns = Array.from({ length: cell.colSpan }, (_, at) => cell.column + at);
    const isFree = row => columns.every(column => !taken[row][column]);
    const cover = row => columns.forEach(column => (taken[row][column] = cell));
    while (cell.row > 0 && isFree(cell.row - 1)) {
      cell.row -= 1;
      cell.rowSpan += 1;
      cover(cell.row);
    }
    while (cell.row + cell.rowSpan < wanted.headRows && isFree(cell.row + cell.rowSpan)) {
      cover(cell.row + cell.rowSpan);
      cell.rowSpan += 1;
    }
  }
  const gaps = new Map();
  for (const { row, pieces: own } of cells) {
    const gap = !groups.has(row) && gapIn(own);
    if (gap) gaps.set(row, gap);
  }
  if (gaps.size > 1 && gaps.size > 0.25 * tops.length) {
    const [first, second] = gaps.values().next().value;
    refuse(
      'column-missing',
      `${quote(first)} and ${quote(second)} would stand in one cell, but far apart: name one more column between or beside them`
    );
  }
  const empty = tops.findIndex((_, row) => !taken[row].some(cell => cell?.pieces.length));
  if (empty >= 0) refuse('row-empty', `nothing would stand in row ${empty + 1}`);

  const rows = tops.map((_, row) => {
    const line = [];
    for (let column = 0; column < width; column += 1) {
      const cell = taken[row][column];
      if (!cell) line.push({ column, colSpan: 1, rowSpan: 1, pieces: [] });
      else if (cell.row === row && cell.column === column) line.push(cell);
    }
    return line;
  });
  for (const { pieces: found } of cells) {
    found.sort((a, b) =>
      Math.abs(middleOf(a.at) - middleOf(b.at)) < 0.5 * Math.min(heightOf(a.at), heightOf(b.at))
        ? a.at[0] - b.at[0]
        : middleOf(b.at) - middleOf(a.at)
    );
  }
  const [top, bottom] = [tops[0], Math.min(...inside.map(({ at }) => at[1]))];
  const outside = pieces.filter(piece => !inside.includes(piece));
  const isAbove = piece => middleOf(piece.at) > (top + bottom) / 2;
  return {
    above: outside.filter(isAbove),
    below: outside.filter(piece => !isAbove(piece)),
    width,
    rows
  };
}
