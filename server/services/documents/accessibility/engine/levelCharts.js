// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Proves a chart whose bars lie on their side. Its numbers and names stand in rows, so they came out
 * as a table or as loose texts. There are two proofs. All bars begin at one line, and under them
 * stands an axis that counts from there. Or the pieces of a bar are as long as the numbers on them
 * say, such as `22 %`, `24 %`, `27 %` and `27 %`.
 *
 * @module services/documents/accessibility/engine/levelCharts
 */
import { common, heightOf, join, middleOf, shareIn, widthOf } from './boxes.js';
import { evenNumbers, valueOf } from './chartFacts.js';

/** `40`, `1.200`, `-5,5`, `30 %`, `800 mm`. */
export const NUMBER =
  /^\(?[-−–+]?\s?\d[\d.,]*(?:\s\d{3})*\s?(?:[%‰€]|[mck]?m|ha|t|kg|°C|[kMG]Wh)?\)?$/u;
/** Points. */
const SAME = 1.5;
export const LOWEST_BAR = 3;
export const HIGHEST_BAR = 60;
const MOST_PIECES = 3000;
/** Bars at an axis, and lengths they have. */
const FEWEST_ROWS = 2;
/** Points, and of the height of a bar: between two bars, and from the last one to the axis. */
const APART = [40, 4];
/** Points of an axis. */
const SHORTEST_AXIS = 60;
/** Numbers on the pieces of one bar, and how much longer the longest is than the shortest. */
const FEWEST_NUMBERS = 3;
const DIFFERENT = 1.3;
/** Of a value: how far the length of its piece may be off, beside what was rounded. */
const OFF = 0.02;
/** Of a bar: so much of it can be without a number. */
const MOST_BARE = 0.25;
/** In heights of a letter: from the bars to their names, and lines of a name at one bar. */
const TO_NAME = 2.5;
const MOST_LINES = 3;
const LONGEST_NAME = 60;

/** Level pieces in any color, each alone or as a row of pieces that touch. */
export function levelRows(shapes) {
  const pieces = shapes
    .filter(
      ({ isPicture, isShading, isFilled, hasCurves, points = 0 }) =>
        !isPicture && !isShading && isFilled !== false && !hasCurves && points <= 8
    )
    .flatMap(shape => (shape.rects || [shape.box]).map(box => ({ shape, box })))
    .filter(({ box }) => heightOf(box) > LOWEST_BAR && heightOf(box) < HIGHEST_BAR)
    .sort((a, b) => a.box[0] - b.box[0]);
  if (pieces.length > MOST_PIECES) return [];
  const rows = [];
  for (const { shape, box } of pieces) {
    const row = rows.find(
      own =>
        Math.abs(own.box[1] - box[1]) < SAME &&
        Math.abs(own.box[3] - box[3]) < SAME &&
        Math.abs(own.box[2] - box[0]) < SAME
    );
    if (!row) rows.push({ box, shapes: [shape], pieces: [{ shape, box }] });
    else {
      row.box = join(row.box, box);
      row.shapes.push(shape);
      row.pieces.push({ shape, box });
    }
  }
  return rows;
}

/** Axes that count to the right: `[{ labels, base, end }]`. */
function axesIn(numbers) {
  const taken = new Set();
  return numbers.flatMap(first => {
    if (taken.has(first)) return [];
    const row = numbers
      .filter(
        other => !taken.has(other) && Math.abs(other.box[1] - first.box[1]) < 0.2 * first.size
      )
      .sort((a, b) => a.box[0] - b.box[0]);
    const labels = evenNumbers(row, 0);
    if (!labels.includes(first)) return [];
    const [low, high] = [labels[0], labels.at(-1)];
    const [base, end] = [low, high].map(({ box }) => middleOf(box, 0));
    if (valueOf(high.text) <= valueOf(low.text) || end - base < SHORTEST_AXIS) return [];
    labels.forEach(label => taken.add(label));
    return [{ labels, base, end }];
  });
}

/** The bars over an axis, from the lowest one up to the next empty place. */
function barsOver({ labels, base, end }, rows) {
  const top = Math.max(...labels.map(({ box }) => box[3]));
  const step = (end - base) / (labels.length - 1);
  const over = rows
    .filter(
      ({ box }) => Math.abs(box[0] - base) < SAME && box[1] > top - SAME && box[2] < end + step
    )
    .sort((a, b) => a.box[1] - b.box[1]);
  const own = [];
  let edge = top;
  for (const row of over) {
    if (row.box[1] - edge > Math.max(APART[0], APART[1] * heightOf(row.box))) break;
    own.push(row);
    edge = Math.max(edge, row.box[3]);
  }
  return own;
}

/** The names left of the bars, as one place, or none. */
function namesOf(rows, lines) {
  const [left, bottom, , top] = rows.map(({ box }) => box).reduce(join);
  const names = [];
  const beside = lines.filter(
    ({ box, size, isTurned }) =>
      !isTurned &&
      box[2] < left + SAME &&
      middleOf(box, 1) > bottom - size &&
      middleOf(box, 1) < top + size
  );
  for (let reach = left, isMore = true; isMore;) {
    const next = beside.filter(
      line => !names.includes(line) && reach - line.box[2] < TO_NAME * line.size
    );
    isMore = next.length > 0;
    names.push(...next);
    reach = Math.min(reach, ...next.map(({ box }) => box[0]));
  }
  const isShort = names.every(({ text }) => text.length <= LONGEST_NAME);
  if (!names.length || !isShort || names.length > MOST_LINES * rows.length) return [];
  return [names.map(({ box }) => box).reduce(join)];
}

const chartOf = (rows, box, words, lines) => ({
  box,
  shapes: [...new Set(rows.flatMap(row => row.shapes))],
  words: [...words, ...namesOf(rows, lines)],
  isLevel: true
});

function chartsOverAxes(lines, numbers, rows) {
  const taken = new Set();
  // From the top of the page: the bars over the next axis belong to another chart.
  const axes = axesIn(numbers).sort((a, b) => b.labels[0].box[1] - a.labels[0].box[1]);
  return axes.flatMap(axis => {
    const own = barsOver(
      axis,
      rows.filter(row => !taken.has(row))
    );
    const lengths = new Set(own.map(({ box }) => Math.round(widthOf(box) / (2 * SAME))));
    if (own.length < FEWEST_ROWS || lengths.size < FEWEST_ROWS) return [];
    own.forEach(row => taken.add(row));
    const bars = own.map(({ box }) => box).reduce(join);
    const words = axis.labels.map(({ box }) => box);
    const row = words.reduce(join);
    const box = [bars[0], bars[1], Math.max(bars[2], axis.end), bars[3]];
    return [chartOf(own, box, [...words, row], lines)];
  });
}

/** What was rounded: half of the last digit. */
const roundedIn = text => 0.5 * 10 ** -(/\d[,.](\d{1,2})(?!\d)/.exec(text)?.[1].length || 0);

/** Whether the pieces of a bar are as long as the numbers on them say. */
function isSaidBy({ box, pieces }, numbers) {
  const own = numbers.filter(label => shareIn(label.box, box) > 0.9);
  if (own.length < 2) return false;
  const said = pieces.map(piece => ({
    wide: widthOf(piece.box),
    color: String(piece.shape.color),
    labels: own.filter(label => shareIn(label.box, piece.box) > 0.9)
  }));
  if (said.some(({ labels }) => labels.length > 1)) return false;
  if (said.some(({ color }, at) => color === said[at - 1]?.color)) return false;
  const full = said.filter(({ labels }) => labels.length);
  const wide = full.reduce((sum, piece) => sum + piece.wide, 0);
  if (full.length !== own.length || wide < (1 - MOST_BARE) * widthOf(box)) return false;
  const values = full.map(({ labels: [{ text }] }) => valueOf(text));
  if (values.some(value => !(value > 0))) return false;
  const sum = values.reduce((all, value) => all + value, 0);
  const isWhole =
    Math.abs(sum - 100) <= 0.5 * values.length &&
    full.every(({ labels }) => /%/.test(labels[0].text));
  if (full.length < FEWEST_NUMBERS && !isWhole) return false;
  if (Math.max(...values) < DIFFERENT * Math.min(...values) && !(isWhole && full.length > 2))
    return false;
  return full.every(({ wide: length, labels: [{ text }] }, at) => {
    const off = Math.abs((length / wide) * sum - values[at]);
    return off < OFF * sum + roundedIn(text);
  });
}

function chartsOfShares(lines, numbers, rows) {
  const proven = rows.filter(row => row.pieces.length > 1 && isSaidBy(row, numbers));
  const charts = [];
  for (const row of proven.sort((a, b) => a.box[1] - b.box[1])) {
    const chart = charts.find(own => {
      const last = own.at(-1).box;
      const room = Math.max(APART[0], APART[1] * heightOf(row.box));
      return Math.abs(last[0] - row.box[0]) < SAME && row.box[1] - last[3] < room;
    });
    if (chart) chart.push(row);
    else charts.push([row]);
  }
  return charts.map(own => chartOf(own, own.map(({ box }) => box).reduce(join), [], lines));
}

/**
 * @param {Object[]} lines - All of a page, from `linesOf`.
 * @param {Object[]} shapes - Of the page, those no other chart holds.
 * @returns {Array<{ box: number[], shapes: Object[], words: number[][], isLevel: boolean }>} As from
 *   `provenCharts`. `words`: the places of its names and of the numbers of its axis.
 */
export function levelCharts(lines, shapes) {
  const numbers = lines.filter(({ text, isTurned }) => !isTurned && NUMBER.test(text));
  if (numbers.length < 2) return [];
  const rows = levelRows(shapes);
  if (!rows.length) return [];
  const atAxes = chartsOverAxes(lines, numbers, rows);
  const isFree = ({ box }) => !atAxes.some(other => common(box, other.box) > 0);
  return [...atAxes, ...chartsOfShares(lines, numbers, rows.filter(isFree))];
}
