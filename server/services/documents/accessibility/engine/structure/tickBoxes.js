// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Boxes to tick that are drawn with lines, with or without a cross in them. The eye sees which
 * answer somebody gave, and a screen reader says `yes no`.
 *
 * @module services/documents/accessibility/engine/structure/tickBoxes
 */
import { heightOf, widthOf } from './glyphs.js';

/** Points. */
const SMALLEST = 5.5;
const LARGEST = 18;
/** With so many shapes a page is a drawing, and no form. */
const MOST_SHAPES = 5000;
/** In the size of the letters: so near stands the word a box belongs to. */
const NEAR = 2.2;
const ROOM = 1.5;
const WIDEST_GAP = 8;
/** Letters. */
const LONGEST_ANSWER = 25;

const isPaper = color => !color || color.every(part => part > 250);
const middleOf = ([l, b, r, t]) => [(l + r) / 2, (b + t) / 2];
const contains = (box, other, room) =>
  other[0] >= box[0] - room &&
  other[1] >= box[1] - room &&
  other[2] <= box[2] + room &&
  other[3] <= box[3] + room;

/** An empty square with a border. */
const isSquare = ({ box, points, hasCurves, isPicture, isLine, isFilled, color, lineColor }) =>
  !isPicture &&
  !hasCurves &&
  points >= 4 &&
  points <= 5 &&
  isLine &&
  !isPaper(lineColor) &&
  (isFilled === false || isPaper(color)) &&
  Math.min(widthOf(box), heightOf(box)) >= SMALLEST &&
  Math.max(widthOf(box), heightOf(box)) <= LARGEST &&
  Math.abs(widthOf(box) - heightOf(box)) < 0.15 * LARGEST;

/**
 * A white square without a border on a coloured ground, as high as the letters beside it: a smaller one
 * is the sign of a list.
 */
const isBareSquare = ({ box, points, hasCurves, isPicture, isLine, isFilled, color }) =>
  !isPicture &&
  !hasCurves &&
  points >= 4 &&
  points <= 5 &&
  !isLine &&
  isFilled !== false &&
  Boolean(color) &&
  isPaper(color) &&
  Math.min(widthOf(box), heightOf(box)) >= SMALLEST &&
  Math.max(widthOf(box), heightOf(box)) <= LARGEST &&
  Math.abs(widthOf(box) - heightOf(box)) < 0.15 * LARGEST;

/** What is drawn in a square: nothing, a cross or a tick, or something that is none of both. */
function signIn(square, inside) {
  const { box } = square;
  const drawn = inside.filter(
    ({ isPicture, isFilled, isLine, color, lineColor }) =>
      isPicture || (isFilled !== false && !isPaper(color)) || (isLine && !isPaper(lineColor))
  );
  // The border once more.
  const others = drawn.filter(shape => !isSquare(shape) || widthOf(shape.box) < 0.7 * widthOf(box));
  if (!others.length) return 'empty';
  const isStroke = ({ box: own, points, isPicture, isLine }) =>
    !isPicture &&
    isLine &&
    points <= 3 &&
    widthOf(own) > 0.4 * widthOf(box) &&
    heightOf(own) > 0.4 * heightOf(box);
  return others.length <= 3 && others.every(isStroke) ? 'ticked' : 'other';
}

/**
 * The boxes of a page that have a word beside them. Squares alone could be the signs of a list, so
 * one of them has to be ticked, or two of them stand in one line.
 *
 * @param {Object[]} shapes - Of the page, as they are drawn.
 * @param {Object[]} glyphs - Those of the page.
 * @returns {{ box: number[], isTicked: boolean, isBefore: boolean, shapes: Object[], order: number }[]}
 */
export function tickBoxesOf(shapes, glyphs) {
  if (!shapes.length || shapes.length > MOST_SHAPES) return [];
  const isOnColor = ({ box }, at) => {
    const ground = shapes.slice(0, at).findLast(other => contains(other.box, box, 0));
    return Boolean(ground && !ground.isPicture && ground.color && !isPaper(ground.color));
  };
  const bare = new Set(shapes.filter((shape, at) => isBareSquare(shape) && isOnColor(shape, at)));
  const squares = shapes.filter(shape => isSquare(shape) || bare.has(shape));
  if (squares.length < 2) return [];
  const small = shapes.filter(
    ({ box }) => Math.max(widthOf(box), heightOf(box)) <= LARGEST + 2 * ROOM
  );
  const letters = glyphs.filter(({ isSpace, turn, form }) => !isSpace && !turn && !form);
  const found = [];
  for (const square of squares) {
    const { box } = square;
    if (found.some(other => contains(other.box, box, ROOM))) continue;
    const inside = small.filter(other => other !== square && contains(box, other.box, ROOM));
    const sign = signIn(square, inside);
    if (sign === 'other') continue;
    const [u, v] = middleOf(box);
    const isFull = letters.some(
      ({ u0, u1, base, size }) =>
        u1 > box[0] + 1 && u0 < box[2] - 1 && base < v && base + 0.7 * size > v
    );
    if (isFull) continue;
    const near = letters.filter(
      ({ u0, u1, base, size }) =>
        base < v + 0.1 * size &&
        base + size > v &&
        (u0 > u ? u0 - box[2] < NEAR * size : box[0] - u1 < NEAR * size)
    );
    const beside = near.find(({ u0 }) => u0 > u) || near[0];
    if (!beside) continue;
    const { order } = beside;
    const isBefore = beside.u0 > u;
    if (bare.has(square) && (!isBefore || heightOf(box) < beside.size)) continue;
    found.push({
      box,
      isTicked: sign === 'ticked',
      isBefore,
      shapes: [square, ...inside],
      order,
      ...(bare.has(square) ? { isBare: true } : {})
    });
  }
  // In two columns of a list the signs stand in one line, too, with the gap between the columns.
  const isPair = found.some(({ box: one }) =>
    found.some(({ box: other }) => {
      const [u, v] = middleOf(one);
      const [next, level] = middleOf(other);
      if (next <= u || Math.abs(v - level) >= 3) return false;
      const between = letters.filter(
        ({ u0, base, size }) => u0 > u && u0 < next && base < v && base + size > v
      );
      const end = Math.max(...between.map(({ u1 }) => u1));
      return (
        between.length > 0 &&
        between.length <= LONGEST_ANSWER &&
        other[0] - end < WIDEST_GAP * between[0].size
      );
    })
  );
  const isForm = found.some(({ isTicked, isBare }) => isTicked || isBare);
  if (found.length < 2 || !(isPair || isForm)) return [];
  // Squares that touch each other are the fields of a grid.
  return found.filter(
    ({ box }) =>
      !found.some(
        ({ box: other }) =>
          other !== box &&
          other[0] < box[2] + 1 &&
          other[2] > box[0] - 1 &&
          other[1] < box[3] + 1 &&
          other[3] > box[1] - 1
      )
  );
}

const WORDS = {
  de: ['angekreuzt', 'nicht angekreuzt', 'geschwärzt'],
  en: ['ticked', 'not ticked', 'blacked out']
};

/** What a box says to the answer behind it, or the bar over a name. */
export function wordsOfTick({ isTicked, isBlackened, isBefore }, language) {
  const words = (WORDS[language] || WORDS.en)[isBlackened ? 2 : isTicked ? 0 : 1];
  return isBefore ? `${words}:` : words;
}
