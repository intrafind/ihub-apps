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

/** Of its height: pieces of one line further apart than this stand in two columns. */
const APART = 3;
/** Share of a column that a head has to cover to stand over it. */
const COVERS = 0.5;

const middleOf = ([, bottom, , top]) => (bottom + top) / 2;
const heightOf = ([, bottom, , top]) => Math.max(top - bottom, 1);
const isNumber = Number.isInteger;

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
  const bands = named.map(({ at }) => [at[0], at[2]]).sort((a, b) => a[0] + a[1] - b[0] - b[1]);
  bands.forEach((band, at) => {
    const next = bands[at + 1];
    if (!next || band[1] <= next[0]) return;
    if (band[1] - next[0] > COVERS * Math.min(band[1] - band[0], next[1] - next[0])) {
      refuse('columns-overlap');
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
    refuse('wrong-count');
  }
  return [first - 1, last - 1];
};

/** Pieces of one line in one cell with a column between them that nobody named. */
function hasGap(lines) {
  const sorted = lines.filter(({ kind }) => !kind).sort((a, b) => a.at[0] - b.at[0]);
  return sorted.some((piece, index) =>
    sorted
      .slice(index + 1)
      .some(
        other =>
          Math.abs(middleOf(piece.at) - middleOf(other.at)) < 0.5 * heightOf(piece.at) &&
          other.at[0] - piece.at[2] > APART * heightOf(piece.at) &&
          !sorted.some(
            between =>
              between !== piece &&
              between !== other &&
              between.at[0] >= piece.at[0] &&
              between.at[0] < other.at[0] &&
              Math.abs(middleOf(piece.at) - middleOf(between.at)) < 0.5 * heightOf(piece.at)
          )
      )
  );
}

/**
 * @param {Object[]} pieces - From `reviewLines.js`, of everything that goes into the table.
 * @param {Object} wanted - Pieces, not their numbers: `columns` one of each column; `rows` the
 *   highest of each row, or none when each line of print is a row; `headRows`; `headColumns`; `groupRows` numbers
 *   of rows that are one name for the rows below; `cells` `{ pieces, rows: [first, last],
 *   columns: [first, last] }` for what stands over more than one, or is hard to place; `out` a set
 *   of pieces that do not belong to the table.
 * @param {(code: string) => never} refuse
 * @returns {{ above: Object[], below: Object[], width: number, rows: Array<Array<{ column: number,
 *   colSpan: number, rowSpan: number, pieces: Object[] }>> }} `above`, `below`: what stays outside.
 */
export function layTable(pieces, wanted, refuse) {
  const turn = mainTurn(pieces);
  for (const piece of pieces) piece.at = turned(piece.box, turn);
  const isIn = piece => !wanted.out.has(piece);
  if (wanted.columns.length < 2 || new Set(wanted.columns).size !== wanted.columns.length) {
    refuse('wrong-count');
  }
  if ([...wanted.columns, ...wanted.rows].some(piece => !isIn(piece))) refuse('wrong-count');
  const own = pieces.filter(isIn);
  const step = leastStep(own);
  const tops = wanted.rows.length
    ? wanted.rows.map(({ at }) => at[3]).sort((a, b) => b - a)
    : linesOfPrint(own, step);
  if (wanted.rows.length && tops.some((top, at) => at && tops[at - 1] - top < step)) {
    refuse('row-twice');
  }
  const placed = new Map();
  for (const cell of wanted.cells) {
    const area = {
      rows: rangeOf(cell.rows, tops.length, refuse),
      columns: rangeOf(cell.columns, wanted.columns.length, refuse)
    };
    for (const piece of cell.pieces) {
      if (!isIn(piece) || placed.has(piece)) refuse('changed-twice');
      placed.set(piece, area);
    }
  }
  const rowOf = ({ at }) => tops.findLastIndex(top => middleOf(at) < top);
  const inside = own.filter(piece => placed.has(piece) || rowOf(piece) >= 0);
  const free = inside.filter(piece => !placed.has(piece));
  const groups = new Set(wanted.groupRows.map(row => rangeOf([row], tops.length, refuse)[0]));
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
        if (taken[row][column]) refuse('cells-overlap');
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
  const withGap = new Set(
    cells.filter(cell => !groups.has(cell.row) && hasGap(cell.pieces)).map(({ row }) => row)
  );
  if (withGap.size > 1 && withGap.size > 0.25 * tops.length) refuse('column-missing');
  if (tops.some((_, row) => !taken[row].some(cell => cell?.pieces.length))) refuse('row-empty');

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
