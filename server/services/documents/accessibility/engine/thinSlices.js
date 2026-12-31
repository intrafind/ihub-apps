// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The thin slices of a pie or a ring. A small number beside two of them belongs to one, and only
 * their size says to which.
 *
 * @module services/documents/accessibility/engine/thinSlices
 */
import { heightOf, join, middleOf, widthOf } from './boxes.js';

const FEWEST_ROUND = 2;
/** A slice without curves is drawn with three or four corners. */
const MOST_CORNERS = 5;
/** Radians. */
const THIN = 0.3;
/** Radians between a number and the slice it can belong to. */
const BESIDE = 0.35;
/** How many times as large as the next one a slice must be. */
const CLEARLY = 1.3;
/** Of the radius: how far from the middle the numbers stand. */
const AROUND = 1.6;
/** Percent a written number may be off the measured one. */
const OFF = 1;

/**
 * @param {Object[]} shapes - The filled shapes of the drawing, without the signs of its legend.
 * @returns {{ isAt: (label: Object) => boolean,
 *   sliceOf: (label: Object, numbers: Object[]) => Object|null }|null}
 *   Null when it is no pie. `isAt`: whether a label stands beside two thin slices. `sliceOf`: the
 *   one it belongs to, or null when nobody can say so for sure.
 */
export function thinSlicesOf(shapes) {
  const round = shapes.filter(({ hasCurves, roundBox }) => hasCurves && roundBox);
  if (round.length < FEWEST_ROUND) return null;
  const all = round.map(({ roundBox }) => roundBox).reduce(join);
  const [width, height] = [widthOf(all) / 2, heightOf(all) / 2];
  if (!(Math.abs(width - height) < 0.1 * height)) return null;
  const center = [middleOf(all, 0), middleOf(all, 1)];
  const slices = shapes
    .filter(({ hasCurves, rects, points }) => !hasCurves && !rects && points <= MOST_CORNERS)
    .flatMap(shape => {
      const [left, bottom, right, top] = shape.box;
      const [x, y] = [
        [left - center[0], right - center[0]],
        [bottom - center[1], top - center[1]]
      ];
      // Its box says its angles only within a quarter of the circle.
      if (x[0] * x[1] < 0 || y[0] * y[1] < 0) return [];
      const far = ([a, b], radius) => Math.min(1, Math.max(Math.abs(a), Math.abs(b)) / radius);
      const [from, to] = [Math.acos(far(y, height)), Math.asin(far(x, width))];
      const middle = (from + to) / 2;
      const [right1, up] = [x[0] + x[1] > 0 ? 1 : -1, y[0] + y[1] > 0 ? 1 : -1];
      return to > from && to - from < THIN
        ? [
            {
              shape,
              percent: (100 * (to - from)) / (2 * Math.PI),
              angle: Math.atan2(right1 * Math.sin(middle), up * Math.cos(middle))
            }
          ]
        : [];
    });
  const isBeside = (label, { angle }) => {
    const own = Math.atan2(middleOf(label.box, 0) - center[0], middleOf(label.box, 1) - center[1]);
    const gap = Math.abs(own - angle);
    return Math.min(gap, 2 * Math.PI - gap) < BESIDE;
  };
  const isAt = label =>
    Math.hypot(middleOf(label.box, 0) - center[0], middleOf(label.box, 1) - center[1]) <
      AROUND * height && slices.filter(slice => isBeside(label, slice)).length > 1;
  const sliceOf = ({ box }, numbers) => {
    const label = numbers.find(other => other.box === box);
    const [first, second] = slices
      .filter(slice => isBeside(label, slice))
      .sort((a, b) => b.percent - a.percent);
    if (!first || Math.abs(first.percent - label.value) > OFF) return null;
    if (second && first.percent < CLEARLY * second.percent) return null;
    const isAlone = !numbers.some(
      other =>
        other !== label && Math.abs(other.value - first.percent) <= OFF && isBeside(other, first)
    );
    return isAlone ? first.shape : null;
  };
  return { isAt, sliceOf };
}
