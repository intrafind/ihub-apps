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
const isBeside = (a, b) =>
  Math.abs(middleOf(a.at) - middleOf(b.at)) < 0.5 * Math.min(heightOf(a.at), heightOf(b.at));
const isNumber = Number.isInteger;
const quote = ({ text = '' }) => JSON.stringify(text.slice(0, QUOTED));

/** Of its height: heads side by side that are further apart stand in two columns. */
const HEADS_APART = 0.7;
/** Letters of a word that can be a head of its own also above other heads: `m`, `w`, `2024`. */
const SHORT = 4;
/** Of the size of the letters: a wider gap is none between the words of one head. */
const WORDS_APART = 0.4;
/** Of the usual width of a column: a head further from its column than this can belong to the next. */
const MOST_OFF = 0.6;
const DOUBTFUL_OFF = 0.15;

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

/**
 * Where each column begins and ends: the named piece, and all values under or over it alone.
 * `sorted`: the named pieces from left to right.
 */
function bandsOf(sorted, pieces, refuse) {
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

/** Pieces of one row as the lines of print they stand in, each from left to right. */
function printLines(pieces) {
  const lines = [];
  for (const piece of [...pieces].sort((a, b) => middleOf(b.at) - middleOf(a.at))) {
    const line = lines.find(([first]) => isBeside(first, piece));
    if (line) line.push(piece);
    else lines.push([piece]);
  }
  return lines.map(line => line.sort((a, b) => a.at[0] - b.at[0]));
}

/** How far a head stands from a column: heads and values can have the same left, middle or right. */
const offOf = ([left, , right], [from, to]) =>
  Math.min(Math.abs(left - from), Math.abs(right - to), Math.abs(left + right - from - to) / 2);

const pitchOf = bands => (bands.at(-1)[1] - bands[0][0]) / bands.length;

/**
 * The columns of the heads in one line of print. None shares its column with the one beside it, and
 * they keep their order: a short head that stands a little nearer to the next column does not push
 * all heads after it. Of all ways to do so it is the one with the shortest distances.
 *
 * @param {Object} known - `isTaken(column)`: a named cell stands there; `columnOf(piece)`: the column
 *   it was named for, or -1.
 * @returns {Array<[number, number]> | null} First and last column of each; null when there are more
 *   heads than columns.
 */
function headColumnsOf(line, bands, { isTaken = () => false, columnOf = () => -1 } = {}) {
  const width = bands.length;
  const pitch = pitchOf(bands);
  const choices = line.map(piece => {
    const { at } = piece;
    const own = columnOf(piece);
    if (own >= 0) return [{ first: own, last: own, cost: 0 }];
    const [first, last] = columnsOf(at, bands);
    const single = bands.map((band, column) => ({
      first: column,
      last: column,
      cost: offOf(at, band) + (column < first || column > last ? 0.25 * pitch : 0)
    }));
    if (first === last) return single;
    const wide = [];
    for (let from = first; from <= last; from += 1) {
      for (let to = from + 1; to <= last; to += 1) {
        wide.push({ first: from, last: to, cost: 0.5 * pitch * (last - first - to + from) });
      }
    }
    return [...wide, ...single.map(one => ({ ...one, cost: one.cost + 0.5 * pitch }))];
  });
  // `best[column]`: the cheapest way so far that uses no column from this one on.
  let best = Array.from({ length: width + 1 }, () => ({ cost: 0, areas: [] }));
  for (const own of choices) {
    const next = Array(width + 1).fill(null);
    for (const { first, last, cost } of own) {
      if (bands.some((_, at) => at >= first && at <= last && isTaken(at))) continue;
      const before = best[first];
      if (!before) continue;
      const total = before.cost + cost;
      if (!next[last + 1] || total < next[last + 1].cost)
        next[last + 1] = { cost: total, areas: [...before.areas, [first, last]] };
    }
    for (let end = 1; end <= width; end += 1) {
      if (next[end - 1] && (!next[end] || next[end - 1].cost < next[end].cost))
        next[end] = next[end - 1];
    }
    best = next;
  }
  return best[width]?.areas || null;
}

/**
 * The words of a piece when each stands in a named column of its own: the reader made one line of
 * heads or values that stand close together.
 */
function wordsInColumns(piece, bands, { isHead, isLowest }) {
  const words = piece.words || [];
  const [first, last] = columnsOf(piece.at, bands);
  const count = last - first + 1;
  if (last === first || words.length < count || words.length > count + 1) return null;
  const isValue = ({ text }) => /^[-–—]$|\d/.test(text);
  const isShort = ({ text }) => text.length <= SHORT;
  // The words of one head stand as close as those of a sentence.
  const isWide = words.slice(1).every(({ gap }) => gap > WORDS_APART);
  const isHeads = (isLowest && isWide) || (words.every(isShort) && (isWide || count > 2));
  if (!(isHead ? isHeads : words.every(isValue))) return null;
  const areas = headColumnsOf(words, bands);
  const isNear = (word, at) => offOf(word.at, bands[areas[at][0]]) < MOST_OFF * pitchOf(bands);
  if (!areas?.every(([from, to]) => from === to)) return null;
  // One word for each of many columns: their order is enough.
  const isRow = isHead && isLowest && count > 2 && words.length === count;
  return isRow || words.every(isNear) ? words : null;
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

/** Share of a head that another one has to cover to stand over it, with others beside it. */
const REACHES = 0.3;

/** The heads that `head` stands over: wide above them, or in the middle between two of them. */
function headsUnder({ at: [left, , right], text = '' }, lower) {
  // The next line goes on with this word.
  if (/\p{L}[-\u00ad]$/u.test(text)) return [];
  const middleIn = ({ at: [from, , to] }) => (from + to) / 2;
  const own = lower.filter(
    ({ at: [from, , to] }) => Math.min(right, to) - Math.max(left, from) > REACHES * (to - from)
  );
  if (own.length > 1) return own;
  const middle = (left + right) / 2;
  const next = lower.findIndex(piece => middleIn(piece) > middle);
  if (next < 1) return [];
  const [before, after] = [lower[next - 1], lower[next]];
  const [from, to] = [before.at[0], after.at[2]];
  const isBetween = before.at[2] < middle && after.at[0] > middle;
  return isBetween && Math.abs((from + to) / 2 - middle) < OFF_MIDDLE * (to - from)
    ? [before, after]
    : [];
}

/** The highest of some pieces. */
const topOf = pieces => pieces.reduce((best, piece) => (piece.at[3] > best.at[3] ? piece : best));

/** The heads of each column as one, from left to right. */
function headsByColumn(pieces, columnOf) {
  const heads = [];
  for (const piece of pieces) {
    const column = columnOf(piece);
    const [left, bottom, right, top] = piece.at;
    const own = heads[column]?.at || piece.at;
    heads[column] = {
      column,
      at: [
        Math.min(own[0], left),
        Math.min(own[1], bottom),
        Math.max(own[2], right),
        Math.max(own[3], top)
      ]
    };
  }
  return heads.filter(Boolean);
}

/**
 * The heads of one line that each stand over, or under, several heads of the other lines. Only when
 * no other head stands on their side of these: otherwise all are names of two lines.
 *
 * @param {Object[]} own - Of the one side; `others` of the other one, from `headsByColumn`.
 * @returns {{ spans: Object[], rest: Object[] } | null} `rest`: what else there is in `own`.
 */
function spansIn(own, others, bands, columnOf) {
  const isIn = ({ first, last }, column) => first <= column && last >= column;
  const isTwo = (a, b) => isIn(a, b.first) || isIn(b, a.first);
  const spans = own.flatMap(head => {
    const columns = headsUnder(head, others).map(({ column }) => column);
    return columns.length > 1 ? [{ head, first: columns[0], last: columns.at(-1) }] : [];
  });
  // Lines of one head in two columns: nothing is sure there.
  const isMixed = span =>
    others.some(({ at, column }, place) => {
      const next = others[place + 1];
      if (!next || !(isIn(span, column) || isIn(span, next.column))) return false;
      const [width, beside] = [at[2] - at[0], next.at[2] - next.at[0]];
      return at[2] - next.at[0] > COVERS * Math.min(width, beside);
    });
  const rest = own.filter(piece => !spans.some(({ head }) => head === piece));
  if (!spans.length || spans.some(isMixed) || rest.some(piece => columnOf(piece) < 0)) return null;
  if (spans.some((span, at) => spans.slice(at + 1).some(other => isTwo(span, other)))) return null;
  if (rest.some(piece => spans.some(span => isIn(span, columnOf(piece))))) return null;
  // Now it is known that there are two rows: a narrow head can stand over the middle of three others.
  const areas = [
    ...spans,
    ...rest.map(head => ({ head, first: columnOf(head), last: columnOf(head) }))
  ];
  const awayFrom = ({ head }, { at }) => {
    const middle = (at[0] + at[2]) / 2;
    return Math.max(head.at[0] - middle, middle - head.at[2], 0);
  };
  const found = areas.map(area => {
    const beside = areas.filter(other => other !== area);
    const isFree = at => {
      const other = others.find(({ column }) => column === at);
      const isNext = own => awayFrom(own, other) <= awayFrom(area, other);
      return Boolean(other) && !beside.some(own => isIn(own, at) || isNext(own));
    };
    const [first, last] = isFree(area.first)
      ? middleOver(area.head.at, [area.first, area.last], bands, isFree)
      : [area.first, area.last];
    return { head: area.head, first, last };
  });
  return {
    spans: found.filter(({ first, last }) => last > first),
    rest: found.filter(({ first, last }) => last === first).map(({ head }) => head)
  };
}

/**
 * Two rows of heads that were named as one: `Costs` stands over `Plan` and `Real`, and all three
 * would be one cell, or `Costs` the name of `Plan` alone. So can a unit stand under them.
 *
 * @param {number} names - How many columns at the left only hold names.
 * @returns {{ lower: Object, cells: Array<{ pieces: Object[], rows: [number, number],
 *   columns: [number, number] }> } | null} `lower`: the highest head of the second row. `cells`:
 *   what stands over several columns, and the heads that take both rows; the rows count from 0.
 */
function twoHeadRows(pieces, bands, step, names) {
  if (pieces.some(({ isHeading }) => isHeading)) return null;
  const lines = printLines(pieces.filter(({ kind }) => !kind));
  /** The one column a head stands in, or -1. */
  const columnOf = piece => {
    const [first, last] = columnsOf(piece.at, bands);
    return first === last ? first : -1;
  };
  const isValue = piece => columnOf(piece) >= names;
  for (let cut = 1; cut < lines.length; cut += 1) {
    if (middleOf(lines[cut - 1][0].at) - middleOf(lines[cut][0].at) < step) continue;
    const [upper, lower] = [lines.slice(0, cut).flat(), lines.slice(cut).flat()];
    const isLast = cut === lines.length - 1;
    const above = spansIn(upper, headsByColumn(lower.filter(isValue), columnOf), bands, columnOf);
    const below =
      !above &&
      isLast &&
      spansIn(lower, headsByColumn(upper.filter(isValue), columnOf), bands, columnOf);
    const { spans, rest } = above || below || {};
    if (!spans) continue;
    const row = above ? 0 : 1;
    const isOpen = piece =>
      columnOf(piece) >= 0 &&
      !spans.some(({ first, last }) => first <= columnOf(piece) && last >= columnOf(piece));
    const both = new Map();
    for (const piece of [...rest, ...(above ? lower : upper).filter(isOpen)]) {
      const column = columnOf(piece);
      both.set(column, [...(both.get(column) || []), piece]);
    }
    return {
      lower: above
        ? topOf(lower.filter(piece => isValue(piece) && !isOpen(piece)))
        : topOf(spans.map(({ head }) => head)),
      cells: [
        ...spans.map(span => ({
          pieces: [span.head],
          rows: [row, row],
          columns: [span.first, span.last]
        })),
        ...[...both].map(([column, own]) => ({
          pieces: own,
          rows: [0, 1],
          columns: [column, column]
        }))
      ]
    };
  }
  return null;
}

/**
 * @param {Object[]} pieces - From `reviewLines.js`, of everything that goes into the table;
 *   `isHeading`: from a heading of the page.
 * @param {Object} wanted - Pieces, not their numbers: `columns` one of each column; `rows` the
 *   highest of each row, or none when each line of print is a row; `headRows`; `headColumns`; `groupRows` numbers
 *   of rows that are one name for the rows below; `cells` `{ pieces, rows: [first, last],
 *   columns: [first, last] }` for what stands over more than one, or is hard to place; `out` a set
 *   of pieces that do not belong to the table.
 * @param {(code: string, detail?: string) => never} refuse - `detail`: what has to change, in words
 *   for whoever wanted it.
 * @returns {{ above: Object[], below: Object[], width: number, rows: Array<Array<{ column: number,
 *   colSpan: number, rowSpan: number, pieces: Object[] }>>, wanted: Object }} `above`, `below`: what stays outside.
 *   A piece that became several has them in `dividedInto`; the cells have those instead.
 *   `wanted`: as it was laid, when one row of heads turned out to be two.
 */
export function layTable(pieces, wanted, refuse) {
  const turn = mainTurn(pieces);
  for (const piece of pieces.flatMap(own => [own, ...(own.words || [])]))
    piece.at = turned(piece.box, turn);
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
  if (wanted.headRows > tops.length) {
    refuse(
      'wrong-count',
      `"headRows" is ${wanted.headRows}, but the table has ${tops.length} rows`
    );
  }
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
  let free = inside.filter(piece => !placed.has(piece));
  // A head can be wider than its column and reach into the next one.
  const values = free.filter(piece => !groups.has(rowOf(piece)) && rowOf(piece) >= wanted.headRows);
  const columns = [...wanted.columns].sort((a, b) => a.at[0] + a.at[2] - b.at[0] - b.at[2]);
  const bands = bandsOf(columns, values, refuse);
  const width = bands.length;
  for (let row = 0; row < wanted.headRows && named.length; row += 1) {
    const isGiven = [...placed.values()].some(({ rows: [from, to] }) => from <= row && to >= row);
    const found =
      !isGiven &&
      !groups.has(row) &&
      twoHeadRows(
        free.filter(piece => rowOf(piece) === row),
        bands,
        step,
        Math.max(1, wanted.headColumns)
      );
    const top = found && found.lower.at[3];
    if (!found || tops[row] - top < step || top - (tops[row + 1] ?? -Infinity) < step) continue;
    const later = at => (at > row + 1 ? at + 1 : at);
    const cells = wanted.cells.map(cell => ({ ...cell, rows: cell.rows.map(later) }));
    for (const {
      pieces: own,
      rows: [from, to],
      columns: area
    } of found.cells) {
      cells.push({
        pieces: own,
        rows: [row + 1 + from, row + 1 + to],
        columns: area.map(at => at + 1)
      });
    }
    const divided = {
      ...wanted,
      rows: [...wanted.rows, found.lower],
      headRows: wanted.headRows + 1,
      groupRows: wanted.groupRows.map(later),
      cells
    };
    return layTable(pieces, divided, refuse);
  }
  free = free.flatMap(piece => {
    const row = rowOf(piece);
    const place = { isHead: row < wanted.headRows, isLowest: row === wanted.headRows - 1 };
    const words = !groups.has(row) && wordsInColumns(piece, bands, place);
    if (!words) return [piece];
    piece.dividedInto = words;
    return words;
  });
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
  /** The columns of the free pieces, found line by line. */
  const columnsFor = new Map();
  /** With the lowest heads, which show better than the values how wide the columns are. */
  const wideBands = bands.map(band => [...band]);
  const widen = (piece, [first, last]) => {
    if (first !== last) return;
    const [left, , right] = piece.at;
    const [before, own, after] = [first - 1, first, first + 1].map(at => wideBands[at]);
    own[0] = Math.max(Math.min(own[0], left), before?.[1] ?? -Infinity);
    own[1] = Math.min(Math.max(own[1], right), after?.[0] ?? Infinity);
  };
  const upwards = tops.map((_, row) => row).reverse();
  for (const row of upwards) {
    if (groups.has(row)) continue;
    const isLowest = row === wanted.headRows - 1;
    const headBands = isLowest ? bands : wideBands;
    for (const line of printLines(free.filter(piece => rowOf(piece) === row))) {
      if (row < wanted.headRows) {
        const heads = line.filter(({ kind }) => !kind);
        const areas = headColumnsOf(heads, headBands, {
          isTaken: column => taken[row][column],
          columnOf: piece => columns.indexOf(piece)
        });
        // Off its column, and not much further from the one beside it.
        const isOff = ({ at }, own) => {
          const [column, last] = areas[own];
          const off = offOf(at, bands[column]);
          const beside = [column - 1, column + 1].filter(other => bands[other]);
          return (
            column === last &&
            off > DOUBTFUL_OFF * pitchOf(bands) &&
            beside.some(other => offOf(at, bands[other]) < 2 * off)
          );
        };
        const count = areas?.reduce((sum, [from, to]) => sum + to - from + 1, 0);
        // With a head for each column their order says which is which; otherwise only their place does.
        // Above others they stand over the middle of several, see below.
        const isOpen = isLowest && areas && count < width - taken[row].filter(Boolean).length;
        if (isOpen && heads.length > 2 && heads.filter(isOff).length * 2 > heads.length) {
          refuse(
            'heads-unsure',
            `the heads in row ${row + 1} stand between the columns, and one column has none: say in "cells" which head belongs to which column, such as ${quote(heads.find(isOff))}`
          );
        }
        heads.forEach((piece, at) => {
          const next = heads[at + 1];
          if (!areas && next && next.at[0] - piece.at[2] > HEADS_APART * heightOf(piece.at)) {
            refuse(
              'column-missing',
              `row ${row + 1} has more heads side by side than there are "columns", such as ${quote(piece)} and ${quote(next)}: name a line for each column, or say in "cells" where they stand`
            );
          }
          columnsFor.set(piece, areas?.[at] || columnsOf(piece.at, headBands));
        });
        if (isLowest) for (const piece of heads) widen(piece, columnsFor.get(piece));
        for (const piece of line) {
          if (!columnsFor.has(piece)) columnsFor.set(piece, columnsOf(piece.at, bands));
        }
        continue;
      }
      // A long text runs over the empty cell beside it, but two values side by side are in two cells.
      const used = new Set();
      for (const piece of line) {
        const [first, last] = columnsOf(piece.at, bands);
        let column = first;
        while (column < last && used.has(column)) column += 1;
        used.add(column);
        columnsFor.set(piece, [column, column]);
      }
    }
  }

  const spans = [];
  for (const piece of free) {
    const row = rowOf(piece);
    // Only heads stand over several columns.
    const [first, last] = columnsFor.get(piece) || [0, 0];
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
    const [from, to] = middleOver(box, [column, column], wideBands, isFree);
    for (let at = from; at <= to; at += 1) taken[row][at] = cell;
    Object.assign(cell, { column: from, colSpan: to - from + 1 });
  }
  for (const { piece, row, first, last } of spans) {
    let end = first;
    while (end < last && !taken[row][end + 1]) end += 1;
    (taken[row][first] || open({ rows: [row, row], columns: [first, end] })).pieces.push(piece);
  }
  // The title of the table, or of another part of the page, is no head of a column.
  const heads = cells.filter(({ row, pieces: own }) => row < wanted.headRows && own.length);
  const isTitle =
    width > 2 && heads.length === 1 && heads[0].column > 0 && heads[0].colSpan < width - names;
  const isNamed = ({ pieces: own }) => own.some(piece => placed.has(piece));
  const title = isTitle
    ? heads[0]
    : heads.find(
        head =>
          head.pieces.every(({ isHeading }) => isHeading) &&
          !heads.some(other => other !== head && other.row === head.row)
      );
  if (title && !isNamed(title)) {
    refuse(
      'title-as-head',
      `${quote(title.pieces[0])} would be the only head in its row: leave a title out of "blocks", or say in "cells" which columns it names`
    );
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
  const parted = wanted.columns.find((piece, at) =>
    cells.some(
      ({ pieces: found }) =>
        found.includes(piece) &&
        wanted.columns.some((other, own) => own > at && found.includes(other))
    )
  );
  if (parted) {
    refuse(
      'columns-overlap',
      `${quote(parted)} and another line of "columns" would stand in one cell`
    );
  }
  const [top, bottom] = [tops[0], Math.min(...inside.map(({ at }) => at[1]))];
  const outside = pieces.filter(piece => !inside.includes(piece));
  const isAbove = piece => middleOf(piece.at) > (top + bottom) / 2;
  // A title or a note is one text; several side by side are a row that nobody named.
  const forgotten = printLines(outside.filter(piece => isIn(piece) && isAbove(piece))).find(
    line => new Set(line.map(({ at }) => columnsOf(at, bands)[0])).size > 1
  );
  if (forgotten) {
    refuse(
      'row-missing',
      `${quote(forgotten[0])} and ${quote(forgotten[1])} stand side by side above the first of "rows": name that row, too, or put them in "out"`
    );
  }
  return {
    above: outside.filter(isAbove),
    below: outside.filter(piece => !isAbove(piece)),
    width,
    rows,
    wanted
  };
}
