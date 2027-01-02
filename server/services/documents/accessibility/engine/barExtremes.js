// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which bar of a chart is the highest and which is the lowest, measured from the drawing. For
 * charts whose bars have no written numbers: nobody can read those off by eye without a mistake.
 *
 * @module services/documents/accessibility/engine/barExtremes
 */
import { middleOf, shareIn } from './boxes.js';
import { middleValue } from './letters.js';

const FEWEST_BARS = 3;
/** Points two bars of one chart may differ in their thickness. */
const SAME_THICKNESS = 1.5;
/** Points. Bars that differ less look the same. */
const SAME_LENGTH = 0.75;
/** Of the longest bar: how far two with the same number may be apart, as it is rounded. */
const ROUNDED = 0.1;
/** Share of the bars that may have a number of their own. */
const MOST_NUMBERED = 0.5;
/** Bars that are named together. More of the same length say nothing. */
const MOST_TOGETHER = 3;

/** The sign of a note, like `4)`, that came loose from its name. */
const NOTE_SIGN = /^[\s(*]*\d{0,2}[\s)*]*$/;

/** The first line of a name that goes on: `Wegzug -`, `Mieter in betreuten bzw.` */
const IS_CUT =
  /(?:[-–,/(&]|(?<!\p{L})(?:bzw\.|und|oder|and|or|in|im|mit|für|von|der|die|des))\s*$/iu;

/** A bar can be drawn several times: its ground, and its line on top. */
export const isCopy = ({ box }, other) =>
  box.every((side, way) => Math.abs(side - other.box[way]) <= 1);

/** Bars that stand on another one: what they are worth is not where they end. */
const isOnOther = (bar, bars, along) =>
  bars.some(
    other =>
      other !== bar &&
      Math.abs(middleOf(other.box, 1 - along) - middleOf(bar.box, 1 - along)) < 1 &&
      Math.min(
        Math.abs(other.box[along] - bar.box[along + 2]),
        Math.abs(other.box[along + 2] - bar.box[along])
      ) < 1.5
  );

/**
 * How far each bar goes from the line they all stand on; below it with a minus. `isShared` without
 * `lengths`: only many of them stand on one.
 */
function lengthsOf(bars, along) {
  const ends = bars.flatMap(({ box }) => [box[along], box[along + 2]]);
  const [base] = ends
    .map(end => ({ end, count: ends.filter(other => Math.abs(other - end) <= 1).length }))
    .sort((a, b) => b.count - a.count);
  if (base.count < bars.length) return { isShared: base.count >= 0.5 * bars.length };
  const lengths = bars.map(({ box }) => {
    const [low, high] = [box[along] - base.end, box[along + 2] - base.end];
    return Math.abs(low) > Math.abs(high) ? low : high;
  });
  return { isShared: true, lengths };
}

/**
 * Whether the longer of two bars has the larger number. Otherwise the numbers say something else,
 * such as the change since the last year, and two numbers at one bar are no size of it.
 */
function isAsWritten(group) {
  const own = group.filter(({ written }) => written.length);
  if (own.some(({ written }) => written.length > 1)) return false;
  const longest = Math.max(...group.map(({ length }) => Math.abs(length)));
  return own.every(one =>
    own.every(other => {
      const isSame = one.written[0] === other.written[0];
      const gap = other.length - one.length;
      if (isSame) return Math.abs(gap) < ROUNDED * longest;
      return one.written[0] < other.written[0] || gap < SAME_LENGTH;
    })
  );
}

/** The bars that end at `edge`. What is written decides: `101,2` twice is the same, `101,3` is more. */
function namesAt(group, edge, sign) {
  let found = group.filter(({ length }) => Math.abs(length - edge) < SAME_LENGTH);
  const own = found.flatMap(({ written }) => written);
  if (own.length) {
    const most = sign * Math.max(...own.map(value => sign * value));
    found = group.filter(bar =>
      bar.written.length ? bar.written[0] === most : found.includes(bar)
    );
  }
  return found.map(({ name }) => name);
}

/**
 * @param {Object[]} bars - `{ box, color }`, without the signs of the legend.
 * @param {Object} chart
 * @param {boolean} chart.isUpright
 * @param {string[]} chart.categories - All names of the row.
 * @param {(bar: Object) => string|undefined} chart.categoryOf - The name a bar stands at.
 * @param {(bar: Object) => boolean} [chart.isNamed] - Whether any name stands at a bar.
 * @param {(bar: Object) => string|undefined} chart.seriesOf - The name of its color.
 * @param {(bar: Object) => number[]} chart.writtenOf - The numbers written at it.
 * @param {number} chart.numbers - How many texts with a number there are, also in a table below it.
 * @param {(bar: Object) => boolean} chart.isFrame - Texts stand in it, as in that of a legend.
 * @returns {{ isUpright: boolean, rows?: Array<{ series: string, highest: string[],
 *   lowest: string[] }> }|undefined} Nothing for a drawing that is no chart of bars, or one with
 *   written numbers. An empty list: several bars are about the same there. Without `rows` it is one, but nobody can say for sure.
 */
export function extremesOf(bars, chart) {
  const { isUpright, categories, categoryOf, seriesOf, writtenOf, numbers, isFrame } = chart;
  const along = isUpright ? 1 : 0;
  const thickOf = ({ box }) => box[3 - along] - box[1 - along];
  const usual = middleValue(bars.map(thickOf));
  const isUsual = bar => Math.abs(thickOf(bar) - usual) <= SAME_THICKNESS;
  const own = bars.filter(isUsual);
  const isGround = ({ box }) => own.filter(bar => shareIn(bar.box, box) > 0.9).length > 1;
  const others = bars.filter(bar => !isUsual(bar) && !isGround(bar) && !isFrame(bar));
  if (own.length < FEWEST_BARS || numbers > MOST_NUMBERED * own.length) return undefined;
  // A name that stands twice is no category, but its bars are bars of a chart.
  const { isNamed = bar => categoryOf(bar) !== undefined } = chart;
  if (!own.some(isNamed)) return undefined;
  const unsure = { isUpright };
  const isPiled = own.some(bar => isOnOther(bar, own, along));
  const { isShared, lengths } = lengthsOf(own, along);
  // The grounds behind numbers at the end of curves are no bars.
  if (!isShared && !isPiled) return undefined;
  if (!lengths || isPiled || others.length) return unsure;
  // Bars that go to both sides are neither long nor short.
  if (!isUpright && Math.min(...lengths) < 0 && Math.max(...lengths) > 0) return unsure;
  const colors = Map.groupBy(
    own.map((bar, at) => ({
      name: categoryOf(bar),
      series: seriesOf(bar),
      color: String(bar.color),
      length: lengths[at],
      written: writtenOf(bar)
    })),
    ({ color }) => color
  );
  // One color for each bar is no series.
  const isOneEach = [...colors.values()].every(({ length }) => length === 1);
  const groups = isOneEach ? [[...colors.values()].flat()] : [...colors.values()];
  const rows = [];
  for (const group of groups) {
    const series = groups.length > 1 ? group[0].series : '';
    const names = group.map(({ name }) => name);
    if (series === undefined || names.includes(undefined)) return unsure;
    if (names.some(name => /[)*]/.test(name) && NOTE_SIGN.test(name))) return unsure;
    if ([series, ...names].some(name => IS_CUT.test(name))) return unsure;
    if (new Set(names).size < names.length || group.length < 2) return unsure;
    // A name without a bar: that one can be very short, or half of it is cut off.
    if (categories.some(name => !names.includes(name))) return unsure;
    if (!isAsWritten(group)) return unsure;
    const all = group.map(({ length }) => length);
    const at = (edge, side) => namesAt(group, edge, side ? -1 : 1);
    const edges = [Math.max(...all), Math.min(...all)];
    // To the left the longest bar has the smallest number.
    if (!isUpright && edges[1] < 0) edges.reverse();
    const [highest, lowest] = edges.map(at);
    // Many bars that look equally long: one edge is open, the other one can still be sure.
    const isMany = names => names.length > MOST_TOGETHER;
    if (isMany(highest) && isMany(lowest)) return unsure;
    if (highest.some(name => lowest.includes(name))) return unsure;
    rows.push({
      series,
      highest: isMany(highest) ? [] : highest,
      lowest: isMany(lowest) ? [] : lowest
    });
  }
  return { isUpright, rows };
}
