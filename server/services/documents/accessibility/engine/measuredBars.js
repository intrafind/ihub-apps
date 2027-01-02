// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the bars of a chart are worth where no number is written at them, measured from the drawing
 * and the numbers of its axis. For the bars somebody who describes the chart leaves out.
 *
 * @module services/documents/accessibility/engine/measuredBars
 */
import { middleOf } from './boxes.js';
import { middleValue } from './letters.js';

const FEWEST_BARS = 3;
const FEWEST_NUMBERS = 3;
/** Points two bars of one chart may differ in their thickness, and a bar and the line it stands on. */
const SAME_THICKNESS = 1.5;
const ON_LINE = 1.5;
/** Points a number of the axis may be off its place. */
const OFF = 1.5;
/** Points somebody can be wrong at the end of a bar. */
const BLUR = 0.5;
/** The mark of a footnote, which stands closer to a bar than its name: `1)`. */
const MARK = /^\d{1,2}\)$/;

/** The numbers of an axis as a line: the place of zero, and points for one unit. */
function scaleOf(numbers, along) {
  if (numbers.length < FEWEST_NUMBERS) return null;
  const points = numbers
    .map(({ box, value }) => ({ at: middleOf(box, along), value }))
    .sort((a, b) => a.value - b.value);
  const [first, last] = [points[0], points.at(-1)];
  const perUnit = (last.at - first.at) / (last.value - first.value);
  if (!(perUnit > 0)) return null;
  const zero = first.at - first.value * perUnit;
  const isLine = points.every(({ at, value }) => Math.abs(zero + value * perUnit - at) < OFF);
  return isLine ? { zero, perUnit } : null;
}

/** As exact as the drawing is: `31`, not `31,27`. */
function rounded(value, perUnit) {
  const step = 10 ** Math.ceil(Math.log10(BLUR / perUnit));
  const decimals = Math.max(0, -Math.round(Math.log10(step)));
  return Number((Math.round(value / step) * step).toFixed(decimals));
}

/**
 * @param {Object[]} bars - `{ box, color }`, without the signs of the legend.
 * @param {Object} chart
 * @param {boolean} chart.isUpright
 * @param {Array<{ box: number[], value: number }>} chart.numbers - Those of the axis.
 * @param {(bar: Object) => string|undefined} chart.categoryOf - The name a bar stands at.
 * @param {(bar: Object) => string|undefined} chart.seriesOf - The name of its color, empty when
 *   all bars have one color.
 * @returns {Array<{ series: string, category: string, value: number }>} Nothing when one bar has no
 *   name for sure, or does not stand on the zero of the axis. A bar with a footnote for a name is
 *   left out.
 */
export function measuredBars(bars, { isUpright, numbers, categoryOf, seriesOf }) {
  const along = isUpright ? 1 : 0;
  const scale = scaleOf(numbers, along);
  if (!scale) return [];
  const thickOf = ({ box }) => box[3 - along] - box[1 - along];
  const usual = middleValue(bars.map(thickOf));
  const own = bars.filter(bar => Math.abs(thickOf(bar) - usual) <= SAME_THICKNESS);
  if (own.length < FEWEST_BARS) return [];
  const found = own.map(bar => {
    const [low, high] = [bar.box[along] - scale.zero, bar.box[along + 2] - scale.zero];
    const isOnZero = Math.min(Math.abs(low), Math.abs(high)) < ON_LINE;
    // Its own ends are exact. A number of the axis can stand a little beside its line.
    const length = Math.abs(low) > Math.abs(high) ? low : high;
    return {
      series: seriesOf(bar),
      category: categoryOf(bar),
      value: isOnZero
        ? rounded((Math.sign(length) * (high - low)) / scale.perUnit, scale.perUnit)
        : NaN
    };
  });
  const names = found.map(({ series, category }) => `${series}|${category}`);
  const isSure =
    new Set(names).size === names.length &&
    found.every(
      ({ series, category, value }) =>
        series !== undefined && category !== undefined && Number.isFinite(value)
    );
  return isSure ? found.filter(({ category }) => !MARK.test(category)) : [];
}
