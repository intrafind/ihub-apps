// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which curve of a chart a written number belongs to. Two things prove it: the number is written in
 * the color of its curve, or one single curve runs at the height of this number. The height comes
 * from the axis, or from all numbers together: there is only one scale on which they fit. The closest
 * curve is no proof, as a number often stands between two. A curve has its name from the legend, or
 * from a name that is written in its color.
 *
 * @module services/documents/accessibility/engine/curveNames
 */
import { middleOf } from './boxes.js';

/** In heights of a letter: from a number to the corner of its curve, along and up. */
const ALONG = 1.5;
const UP = 3;
/** Points: how well a corner stands at the height of its number. */
const OFF = 0.75;
/** Numbers of an axis that give a scale, and numbers at curves that do it without one. */
const FEWEST_ON_AXIS = 3;
const FEWEST_FITTING = 4;
const MOST_FITTING = 0.9;
const MOST_NUMBERS = 80;
/** Numbers in the colors of curves, and so many different colors, before a color says anything. */
const FEWEST_COLORED = 2;
const NAME = /\p{L}{2}/u;
const LONGEST_NAME = 60;

export const isGray = color =>
  !Array.isArray(color) || Math.max(...color) - Math.min(...color) < 0.05 * Math.max(...color, 1);

/** The corner of each curve that is closest to a number, when it is close enough. */
function cornersAt({ box, size }, curves) {
  const middle = middleOf(box, 0);
  const room = ALONG * size + (box[2] - box[0]) / 2;
  return curves.flatMap(({ color, courses }) => {
    const [corner] = courses
      .flat()
      .sort((a, b) => Math.abs(a[0] - middle) - Math.abs(b[0] - middle));
    if (!corner || Math.abs(corner[0] - middle) > room) return [];
    const up = Math.max(box[1] - corner[1], corner[1] - box[3], 0);
    return up > UP * size ? [] : [{ color, y: corner[1] }];
  });
}

/** What one point of height counts, and the height of zero. */
function scaleBetween(one, other) {
  const perPoint = (other.value - one.value) / (other.y - one.y);
  return Number.isFinite(perPoint) && perPoint
    ? { perPoint, zero: one.y - one.value / perPoint }
    : null;
}

/** Half of the last digit: `2,8` can be everything from 2.75 to 2.85. */
const halfStep = text => 0.5 * 10 ** -(/,(\d+)(?!.*\d)/.exec(text)?.[1].length ?? 0);

/** The color of the single curve at the height of each number. */
function fittingTo({ perPoint, zero }, places) {
  const found = new Map();
  for (const { number, value, corners } of places) {
    const room = OFF + halfStep(number.text) / Math.abs(perPoint);
    const own = corners.filter(({ y }) => Math.abs(zero + value / perPoint - y) < room);
    if (own.length) found.set(number, own.length === 1 ? own[0].color : null);
  }
  return found;
}

/** The scale of an axis of numbers that stand over each other. */
function scaleOfAxis(axis, valueIn) {
  const points = axis.map(({ text, box }) => ({ value: valueIn(text), y: middleOf(box, 1) }));
  points.sort((a, b) => a.y - b.y);
  const scale = points.length >= FEWEST_ON_AXIS && scaleBetween(points[0], points.at(-1));
  const isEven =
    scale && points.every(({ value, y }) => Math.abs(scale.zero + value / scale.perPoint - y) < 2);
  return isEven ? scale : null;
}

/** The curves of the numbers on the only scale on which nearly all of them fit. */
function byOwnScale(places) {
  const fits = [];
  const corners = places.flatMap(({ value, corners: own }, at) =>
    own.map(({ y }) => ({ at, value, y }))
  );
  const least = Math.max(FEWEST_FITTING, MOST_FITTING * places.length);
  for (const [index, one] of corners.entries()) {
    for (const other of corners.slice(index + 1)) {
      // Heights that are close to each other say little of the scale.
      if (one.at === other.at || Math.abs(one.y - other.y) < 4 * OFF) continue;
      const scale = scaleBetween(one, other);
      if (!scale || scale.perPoint < 0) continue;
      const found = fittingTo(scale, places);
      if (found.size >= least) fits.push(found);
    }
  }
  const [first, ...others] = fits;
  const sure = new Map();
  for (const [number, color] of first || [])
    if (color && others.every(own => !own.has(number) || own.get(number) === color))
      sure.set(number, color);
  return sure;
}

/** The lines of a drawing that can be curves, by their color. */
const curvesIn = shapes =>
  [
    ...Map.groupBy(
      shapes.filter(({ course, lineColor }) => course && lineColor),
      ({ lineColor }) => String(lineColor)
    )
  ].map(([color, own]) => ({ color, courses: own.map(({ course }) => course) }));

/** The names of the legend with those that are written in the color of their curve. */
function knownNames(curves, texts, names) {
  const known = new Map(names);
  const written = Map.groupBy(
    texts.filter(
      ({ text, color }) => !isGray(color) && NAME.test(text) && text.length <= LONGEST_NAME
    ),
    ({ color }) => String(color)
  );
  for (const [color, own] of written) {
    if (!known.has(color) && own.length === 1 && curves.some(curve => curve.color === color))
      known.set(color, own[0].text);
  }
  return known;
}

/** Of the height of the axes: a flat line that goes through is one of the grid. */
const FLAT = 0.01;
const FEWEST_STEPS = 3;

/**
 * The curves of a chart as they are drawn, with what is needed to compare a value with them.
 *
 * @param {Object[]} labels - All of the chart.
 * @param {Object[]} shapes - Of the drawing.
 * @param {Map<string, string>} names - Of the legend, by their colors.
 * @param {Object[][]} columns - The numbers of each axis that stands upright.
 * @param {(text: string) => number} valueIn
 * @returns {{ curves: Array<{ series: string, course: number[][] }>, scales: Array<{
 *   perPoint: number, zero: number, low: number, high: number }>, marks: Array<{ text: string,
 *   x: number, y: number }> }|null} `marks`: what stands below the curves. Null when a curve has no name, or
 *   there is no axis.
 */
export function curveFacts(labels, shapes, names, columns, valueIn) {
  const scales = columns.flatMap(axis => {
    const scale = scaleOfAxis(axis, valueIn);
    const values = axis.map(({ text }) => valueIn(text));
    return scale ? [{ ...scale, low: Math.min(...values), high: Math.max(...values) }] : [];
  });
  if (!scales.length) return null;
  const heights = columns.flat().map(({ box }) => middleOf(box, 1));
  const [bottom, top] = [Math.min(...heights), Math.max(...heights)];
  const isCurve = course => {
    const ys = course.map(([, y]) => y);
    const [low, high] = [Math.min(...ys), Math.max(...ys)];
    const steps = course.slice(1).map(([x], at) => x - course[at][0]);
    // A curve goes on to the right. A frame, an arrow and the edge of an area come back.
    const isOnward = [1, -1].some(way => steps.every(step => step * way > -0.1));
    return (
      isOnward &&
      steps.filter(step => Math.abs(step) > 1).length >= FEWEST_STEPS &&
      high - low > FLAT * (top - bottom) &&
      low > bottom - 20 &&
      high < top + 20
    );
  };
  const found = curvesIn(shapes)
    .map(({ color, courses }) => ({ color, courses: courses.filter(isCurve) }))
    .filter(({ courses }) => courses.length);
  const known = knownNames(
    found,
    labels.filter(({ isNumber }) => !isNumber),
    names
  );
  const isOne = found.length === 1;
  if (!found.length || found.some(({ color }) => !isOne && !known.has(color))) return null;
  // A curve with a gap is several lines. Two lines over each other are two curves with one color.
  const curves = found.map(({ color, courses }) => ({
    series: known.get(color) || '',
    course: courses.flat().sort((a, b) => a[0] - b[0]),
    isSingle: courses.every(one =>
      courses.every(
        other =>
          one === other || one.at(-1)[0] <= other[0][0] + 1 || other.at(-1)[0] <= one[0][0] + 1
      )
    )
  }));
  if (curves.some(({ isSingle }) => !isSingle)) return null;
  const marks = labels
    .filter(({ box }) => box[3] < bottom + 8)
    .map(({ text, box }) => ({ text, x: middleOf(box, 0), y: middleOf(box, 1) }));
  return { curves: curves.map(({ series, course }) => ({ series, course })), scales, marks };
}

/**
 * @param {Object[]} numbers - Labels that are values, with their `box`, `size` and `color`.
 * @param {Object[]} texts - The other labels.
 * @param {Object[]} shapes - Of the drawing.
 * @param {Map<string, string>} names - Of the legend, by their colors.
 * @param {Object[]} axis - Numbers at the left or right of the drawing.
 * @param {(text: string) => number} valueIn
 * @returns {Map<Object, string>} The name of its curve for each number that has a proven one.
 */
export function namesAtCurves(numbers, texts, shapes, names, axis, valueIn) {
  const curves = curvesIn(shapes);
  if (!curves.length || !numbers.length) return new Map();
  const known = knownNames(curves, texts, names);
  if (known.size < 2) return new Map();
  const colored = numbers.filter(({ color }) => !isGray(color) && known.has(String(color)));
  const isColored =
    new Set(colored.map(({ color }) => String(color))).size >= FEWEST_COLORED &&
    colored.length > 0.5 * numbers.length;
  if (isColored) return new Map(colored.map(number => [number, known.get(String(number.color))]));
  const places = numbers.slice(0, MOST_NUMBERS).flatMap(number => {
    const value = valueIn(number.text);
    const corners = cornersAt(number, curves);
    return Number.isFinite(value) && corners.length ? [{ number, value, corners }] : [];
  });
  const scale = scaleOfAxis(axis, valueIn);
  const byAxis = scale ? fittingTo(scale, places) : new Map();
  const isOnAxis = byAxis.size >= 0.5 * places.length && byAxis.size > 0;
  const found = isOnAxis ? byAxis : byOwnScale(places);
  return new Map(
    [...found]
      .filter(([, color]) => color && known.has(color))
      .map(([number, color]) => [number, known.get(color)])
  );
}
