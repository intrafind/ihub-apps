// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A scanned page or a photo is often stored as many small pictures that lie edge to edge: strips of
 * any length, or tiles. They are one picture. A strip alone can show a single word, or half a line.
 *
 * @module services/documents/accessibility/engine/joinStrips
 */
import { areaOf, common, gapsOf, heightOf, join, shareIn, widthOf } from './boxes.js';

/** Fewer can be photos that somebody put side by side. */
const FEWEST_PIECES = 3;
/** Pieces of any size. A program cuts a picture so where something clear lies on it. */
const MANY_PIECES = 6;
/** Points of the whole along each side. A row of signs is less high. */
const LARGE = 100;
/** Points between two pieces of one picture. */
const EDGE = 1.5;
/** Of the smaller one: how much two pieces may lie on each other, and how much of their edge they share. */
const MOST_COMMON = 0.2;
const SHARED = 0.6;
/** Points two pieces with the same edges may differ. */
const SAME = 2.5;
/** Points a strip is thick at most, and how many times as long most of them are. */
const THICKEST = 60;
const LONG = 3;

const sideOf = (box, axis) => box[axis + 2] - box[axis];

/** The axis along which two pieces follow each other edge to edge, when they do. */
function followsAt(one, other) {
  if (gapsOf(one, other).some(gap => gap > EDGE)) return undefined;
  if (common(one, other) > MOST_COMMON * Math.min(areaOf(one), areaOf(other))) return undefined;
  return [1, 0].find(along => {
    const across = 1 - along;
    const shared =
      Math.min(one[across + 2], other[across + 2]) - Math.max(one[across], other[across]);
    return shared > SHARED * Math.min(sideOf(one, across), sideOf(other, across));
  });
}

/** Tiles have the edges of their row or column. Strips can be of any length, but they are thin. */
function isNext(one, other) {
  const along = followsAt(one, other);
  if (along === undefined) return false;
  const across = 1 - along;
  const isTile = [across, across + 2].every(side => Math.abs(one[side] - other[side]) < SAME);
  return isTile || [one, other].every(box => sideOf(box, along) <= THICKEST);
}

const isStrip = box =>
  Math.max(widthOf(box), heightOf(box)) >= LONG * Math.min(widthOf(box), heightOf(box));

/** Several rows of tiles, or strips of which most are long. A row of small signs is neither. */
function isOnePicture(boxes) {
  if (boxes.length < FEWEST_PIECES) return false;
  const isGrid = [0, 1].every(axis => {
    const starts = new Set(boxes.map(box => Math.round(box[axis] / SAME)));
    return starts.size > 1;
  });
  const area = areaOf(boxes.reduce(join));
  const isFull = boxes.reduce((sum, box) => sum + areaOf(box), 0) > 0.9 * area;
  return (isGrid && isFull) || boxes.filter(isStrip).length >= 0.5 * boxes.length;
}

/** Many pieces of different sizes. Photos in a grid are all of one size. */
function isCutUp(boxes) {
  const whole = boxes.reduce(join);
  const sizes = new Set(
    boxes.map(box => [widthOf(box), heightOf(box)].map(side => Math.round(side / SAME)).join())
  );
  return (
    boxes.length >= MANY_PIECES &&
    Math.min(widthOf(whole), heightOf(whole)) > LARGE &&
    sizes.size >= 0.5 * boxes.length
  );
}

/** Figures in groups, each beside another one of its group. */
function groupsOf(figures, isBeside) {
  const left = new Set(figures);
  const groups = [];
  for (const first of figures) {
    if (!left.delete(first)) continue;
    const own = [first];
    for (const piece of own) {
      for (const other of left) {
        if (!isBeside(piece.box, other.box)) continue;
        left.delete(other);
        own.push(other);
      }
    }
    groups.push(own);
  }
  return groups;
}

/**
 * @param {Object[]} figures - Of one page, each only a picture and without words of its own.
 * @param {Object[]} free - Pictures of the page that no figure holds.
 * @returns {Array<{ figures: Object[], added: Object[] }>} Figures that are one picture, in the
 *   order they are read, and the free pictures that lie between them.
 */
export function stripsIn(figures, free) {
  const boxesOf = group => group.map(({ box }) => box);
  const isAtEdge = (one, other) => followsAt(one, other) !== undefined;
  return groupsOf(figures, isAtEdge)
    .flatMap(group =>
      isCutUp(boxesOf(group))
        ? [group]
        : groupsOf(group, isNext).filter(own => isOnePicture(boxesOf(own)))
    )
    .map(own => {
      const box = boxesOf(own).reduce(join);
      const isBetween = shape =>
        shareIn(shape.box, box) > 0.9 &&
        areaOf(shape.box) < 0.5 * areaOf(box) &&
        own.some(piece => isAtEdge(piece.box, shape.box));
      return {
        figures: figures.filter(figure => own.includes(figure)),
        added: free.filter(isBetween)
      };
    });
}
