// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which bar of a chart is the highest and which is the lowest, measured from the drawing. For
 * charts whose bars have no written numbers: nobody can read those off by eye without a mistake.
 *
 * @module services/documents/accessibility/engine/barExtremes
 */
import { middleOf } from './boxes.js';

const FEWEST_BARS = 3;
/** Points two bars of one chart may differ in their thickness. */
const SAME_THICKNESS = 1.5;
/** Points. Bars that differ less look the same. */
const SAME_LENGTH = 0.75;
/** Share of the bars that may have a number of their own. */
const MOST_NUMBERED = 0.5;
/** Bars that are named together. More of the same length say nothing. */
const MOST_TOGETHER = 3;

/** The sign of a note, like `4)`, that came loose from its name. */
const NOTE_SIGN = /^[\s(*]*\d{0,2}[\s)*]*$/;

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
 * @param {Object[]} bars - `{ box, color }`, without the signs of the legend.
 * @param {Object} chart
 * @param {boolean} chart.isUpright
 * @param {string[]} chart.categories - All names of the row.
 * @param {(bar: Object) => string|undefined} chart.categoryOf - The name a bar stands at.
 * @param {(bar: Object) => string|undefined} chart.seriesOf - The name of its color.
 * @param {number} chart.numbered - How many bars have a written number.
 * @returns {{ isUpright: boolean, rows?: Array<{ series: string, highest: string[],
 *   lowest: string[] }> }|undefined} Nothing for a drawing that is no chart of bars, or one with
 *   written numbers. Without `rows` it is one, but nobody can say for sure.
 */
export function extremesOf(bars, { isUpright, categories, categoryOf, seriesOf, numbered }) {
  const along = isUpright ? 1 : 0;
  const thickOf = ({ box }) => box[3 - along] - box[1 - along];
  const usual = bars.map(thickOf).sort((a, b) => a - b)[bars.length >> 1];
  const own = bars.filter(bar => Math.abs(thickOf(bar) - usual) <= SAME_THICKNESS);
  if (own.length < FEWEST_BARS || numbered > MOST_NUMBERED * own.length) return undefined;
  if (!own.some(bar => categoryOf(bar) !== undefined)) return undefined;
  const unsure = { isUpright };
  const isPiled = own.some(bar => isOnOther(bar, own, along));
  const { isShared, lengths } = lengthsOf(own, along);
  // The grounds behind numbers at the end of curves are no bars.
  if (!isShared && !isPiled) return undefined;
  if (!lengths || isPiled || own.length < bars.length) return unsure;
  // Bars that go to both sides are neither long nor short.
  if (!isUpright && Math.min(...lengths) < 0 && Math.max(...lengths) > 0) return unsure;
  const colors = Map.groupBy(
    own.map((bar, at) => ({
      name: categoryOf(bar),
      series: seriesOf(bar),
      color: String(bar.color),
      length: lengths[at]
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
    if (new Set(names).size < names.length || group.length < 2) return unsure;
    // A name without a bar: that one can be very short, or half of it is cut off.
    if (categories.some(name => !names.includes(name))) return unsure;
    const all = group.map(({ length }) => length);
    const at = edge =>
      group.filter(({ length }) => Math.abs(length - edge) < SAME_LENGTH).map(({ name }) => name);
    const edges = [Math.max(...all), Math.min(...all)];
    // To the left the longest bar has the smallest number.
    if (!isUpright && edges[1] < 0) edges.reverse();
    const [highest, lowest] = edges.map(at);
    if (highest.length > MOST_TOGETHER || lowest.length > MOST_TOGETHER) return unsure;
    if (highest.some(name => lowest.includes(name))) return unsure;
    rows.push({ series, highest, lowest });
  }
  return { isUpright, rows };
}
