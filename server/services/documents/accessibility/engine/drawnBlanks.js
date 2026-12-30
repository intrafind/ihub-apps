// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds the places of a printed form where somebody writes or ticks, when they are only drawn. No
 * reader says them: "The help is registered already" sounds like a fact, and is a box to tick.
 *
 * @module services/documents/accessibility/engine/drawnBlanks
 */

/** A box to tick is at least so wide and high, in points, and a box for a signature at most so high. */
const LEAST = 6;
const MOST_HEIGHT = 60;
/** A single empty box can be anything. */
const FEW = 3;
/** With so many shapes a page is a drawing, and no form. */
const MOST_SHAPES = 3000;
/** So near stands the text that says what to write, in points. */
const NEAR = 24;

const isWhite = color => !color || color.every(part => part > 250);
const areaOf = ([l, b, r, t]) => (r - l) * (t - b);
const isWithin = (inner, outer) =>
  inner[0] >= outer[0] - 1 &&
  inner[1] >= outer[1] - 1 &&
  inner[2] <= outer[2] + 1 &&
  inner[3] <= outer[3] + 1;
/** Boxes that have more than an edge of their own in common, or lie so near. */
const isNear = (a, b, room) =>
  a[0] < b[2] + room && a[2] > b[0] - room && a[1] < b[3] + room && a[3] > b[1] - room;

/** An empty rectangle that can be seen: with a border, or white on a colour. */
function isEmptyBox(shape, at, shapes) {
  const { box, isPicture, hasCurves, points, isFilled, isLine, color, lineColor } = shape;
  const [width, height] = [box[2] - box[0], box[3] - box[1]];
  if (isPicture || hasCurves || points < 4 || points > 5) return false;
  if (width < LEAST || height < LEAST || height > MOST_HEIGHT) return false;
  if (isFilled !== false && !isWhite(color)) return false;
  if (isLine && !isWhite(lineColor)) return true;
  if (isFilled === false) return false;
  const ground = shapes.slice(0, at).findLast(below => !below.isLine && isWithin(box, below.box));
  return Boolean(ground && !ground.isPicture && !isWhite(ground.color));
}

/**
 * Whether a page has places to write on that are only drawn.
 *
 * @param {Object} page - From `readDocument`.
 */
export function hasDrawnBlanks({ shapes = [], characters = [], annotations = [] }) {
  if (shapes.length > MOST_SHAPES) return false;
  const letters = characters.filter(({ code, box }) => code > 32 && box).map(({ box }) => box);
  const fields = annotations.filter(({ subtype }) => subtype === 'Widget').map(({ box }) => box);
  // With a colour, a picture or a line in it, a box is a sign of a legend, a frame or a part of a map.
  const isBare = ({ box }, at) =>
    !shapes.some(
      (other, own) =>
        own !== at &&
        isNear(box, other.box, -1) &&
        !(isWithin(box, other.box) && areaOf(other.box) > 1.5 * areaOf(box)) &&
        (other.isPicture || !isWithin(other.box, box) || !isWhite(other.color) || other.isLine)
    );
  const empty = shapes.filter(isEmptyBox);
  if (empty.length < FEW) return false;
  const boxes = empty.filter(shape => isBare(shape, shapes.indexOf(shape))).map(({ box }) => box);
  // Boxes that touch each other are the cells of a table.
  const blanks = boxes.filter(
    (box, at) =>
      !boxes.some((other, own) => own !== at && isNear(box, other, 1)) &&
      ![...letters, ...fields].some(other => other && isNear(box, other, -1)) &&
      letters.some(other => isNear(box, other, NEAR))
  );
  return blanks.length >= FEW;
}
