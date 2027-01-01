// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where an arrow points, from the corners it is drawn with: a small triangle at the end of a line,
 * two short strokes, or a wide arrow in one piece. And which words stand at which line.
 *
 * @module services/documents/accessibility/engine/arrows
 */
import { common, gapsOf, middleOf, shareIn } from './boxes.js';

/** Corners of a tip, and of a wide arrow. */
const [FEWEST_CORNERS, MOST_CORNERS] = [3, 8];
/** Of its height or width: corners that lie on one side, and how far from the middle a tip can be. */
const ON_SIDE = 0.06;
const OFF_MIDDLE = 0.2;
/** Points: how far a tip may end from its box, or reach under it. */
export const TO_BOX = 10;
const UNDER_BOX = 14;
/** The same for a tip that points straight at a box, with nothing on its way. */
const FAR = 20;
/** In heights of a letter: between a line and the words at it, and how much closer than to others. */
const AT_LINE = 1.1;
const CLOSER = 0.6;
/** Letters of the words at a line. */
const LONGEST_LABEL = 60;

const distinct = corners =>
  corners.filter(
    ([x, y], at) =>
      !corners.slice(0, at).some(([a, b]) => Math.abs(a - x) < 0.1 && Math.abs(b - y) < 0.1)
  );

/**
 * @param {{ box: number[], corners?: number[][] }} shape
 * @returns {'left'|'right'|'up'|'down'|null} Null for everything that is no arrow along an axis.
 */
export function pointsTo({ corners }) {
  const own = distinct(corners || []);
  if (own.length < FEWEST_CORNERS || own.length > MOST_CORNERS) return null;
  const found = [0, 1].flatMap(axis => {
    const along = own.map(corner => corner[axis]);
    const across = own.map(corner => corner[1 - axis]);
    const [low, high] = [Math.min(...along), Math.max(...along)];
    const [from, to] = [Math.min(...across), Math.max(...across)];
    const room = ON_SIDE * (high - low);
    const middle = (from + to) / 2;
    const at = side => own.filter(corner => Math.abs(corner[axis] - side) <= room);
    const [first, last] = [at(low), at(high)];
    const isTip = corner =>
      corner.length === 1 && Math.abs(corner[0][1 - axis] - middle) < OFF_MIDDLE * (to - from);
    // The other end is as wide as the arrow, or has the two corners of its shaft.
    const isBack = back =>
      back.length === 2 &&
      Math.abs((back[0][1 - axis] + back[1][1 - axis]) / 2 - middle) < OFF_MIDDLE * (to - from);
    if (isTip(last) && isBack(first)) return [axis ? 'up' : 'right'];
    if (isTip(first) && isBack(last)) return [axis ? 'down' : 'left'];
    return [];
  });
  return found.length === 1 ? found[0] : null;
}

const INTO = { top: 'down', bottom: 'up', left: 'right', right: 'left' };

/** How far a tip ends from the side of a box it points to; less than nothing under the box. */
function restTo(tip, { box }, side) {
  const along = side === 'top' || side === 'bottom' ? 1 : 0;
  const isAtSide =
    middleOf(tip.box, 1 - along) > box[1 - along] - 1 &&
    middleOf(tip.box, 1 - along) < box[3 - along] + 1;
  if (!isAtSide) return Infinity;
  if (side === 'top') return tip.box[1] - box[3];
  if (side === 'bottom') return box[1] - tip.box[3];
  return side === 'left' ? box[0] - tip.box[2] : tip.box[0] - box[2];
}

/**
 * The box a tip points at from further away: the first one on its way, with no words before it.
 *
 * @param {{ box: number[], corners?: number[][] }} tip
 * @param {Array<{ box: number[] }>} boxes
 * @param {Array<{ box: number[] }>} lines - Of text.
 * @returns {{ box: Object, side: string }|null}
 */
export function aimedAt(tip, boxes, lines) {
  const to = pointsTo(tip);
  if (!to) return null;
  const side = Object.keys(INTO).find(own => INTO[own] === to);
  const [next] = boxes
    .map(box => ({ box, side, rest: restTo(tip, box, side) }))
    .filter(({ rest }) => rest > -1 && rest < FAR)
    .sort((a, b) => a.rest - b.rest);
  if (!next) return null;
  const along = to === 'up' || to === 'down' ? 1 : 0;
  const way = [...tip.box];
  if (to === 'up' || to === 'right') way[along + 2] += next.rest;
  else way[along] -= next.rest;
  const isBetween = ({ box }) => common(box, way) > 0 && shareIn(box, next.box.box) < 0.5;
  return lines.some(isBetween) ? null : { box: next.box, side };
}

/**
 * The ends of a line that an arrow points to.
 *
 * @param {{ shapes: Object[], ends: Array<{ box: Object, side: string, isAimedAt?: boolean }> }} joint - Of `joinedBoxes`.
 * @returns {Object[]} The boxes, or none when nothing shows a direction.
 */
export function targetsOf({ shapes, ends }) {
  const tips = shapes.map(shape => ({ ...shape, to: pointsTo(shape) })).filter(({ to }) => to);
  return ends
    .filter(
      ({ box, side, isAimedAt }) =>
        isAimedAt ||
        tips.some(tip => {
          const rest = tip.to === INTO[side] ? restTo(tip, box, side) : Infinity;
          return rest < TO_BOX && rest > -UNDER_BOX;
        })
    )
    .map(({ box }) => box);
}

/**
 * The words that stand at a line between two boxes, such as `yes` and `no`. Words that are as close
 * to two lines are given to none.
 *
 * @param {Array<{ text: string, box: number[], size: number }>} texts - Outside of the boxes.
 * @param {Object[][]} lines - The shapes of each line.
 * @returns {Map<Object, number>} Text → the place of its line.
 */
export function labelsAt(texts, lines) {
  const found = new Map();
  for (const text of texts) {
    if (text.text.length > LONGEST_LABEL || !/[\p{L}\p{N}]/u.test(text.text)) continue;
    const far = lines
      .map((shapes, at) => ({
        at,
        gap: Math.min(...shapes.map(({ box }) => Math.max(0, ...gapsOf(box, text.box))))
      }))
      .sort((a, b) => a.gap - b.gap);
    const [first, second] = far;
    if (!first || first.gap > AT_LINE * text.size) continue;
    if (second && second.gap - first.gap < CLOSER * text.size) continue;
    found.set(text, first.at);
  }
  return found;
}
