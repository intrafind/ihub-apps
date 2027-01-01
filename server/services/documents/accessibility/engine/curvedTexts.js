// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Words whose letters stand along a circle, such as the names in the rings of a drawing or around a
 * seal. Each letter is turned a little further than the one before it, so no line of the page holds
 * them, and read line by line such a word falls into pieces.
 *
 * @module services/documents/accessibility/engine/curvedTexts
 */
import { join } from './boxes.js';

/** Letters of a word, and degrees from its first to its last one. */
const FEWEST_LETTERS = 4;
const LEAST_TURN = 12;
/** Degrees from one letter to the next. */
const MOST_STEP = 26;
/** In heights of a letter: between two letters, with a space. More parts two words of a drawing. */
const WIDEST_SPACE = 0.6;
const SPACE = 0.16;
const SAME_SIZE = 0.05;
/** In heights of a letter: how far one may stand off the circle. */
const OFF_CIRCLE = 0.16;
/** Degrees a letter may be off the line to the middle of the circle. */
const OFF_RADIUS = 9;
/** In heights of a letter: two middles that are one, and two rings, through the middle of the letters. */
const SAME_MIDDLE = 0.5;
const SAME_RING = 0.35;
/** Signs of a number with its unit, such as `1.234 %`. */
const LONGEST_NUMBER = 8;
const IN_NUMBER = /[\d.,%‰€]/;
/** Degrees between a number and the name of its part, and how much closer than the next one it is. */
const FARTHEST_NAME = 40;
const CLOSER = 0.6;

const DEGREES = 180 / Math.PI;
/** Between -180 and 180. */
const turnFrom = (from, to) => ((((to - from + 180) % 360) + 360) % 360) - 180;
const angleOf = ({ text: { matrix } }) => Math.atan2(matrix[1], matrix[0]) * DEGREES;
const sizeOf = ({ text: { fontSize, matrix } }) => fontSize * Math.hypot(matrix[2], matrix[3]) || 1;
const isDrawn = ({ code, text }) => code > 32 && !text.isHidden;

/** The middle of the circle that points lie on, or null for those on a straight line. */
function circleOf(points) {
  const count = points.length;
  const [mx, my] = [0, 1].map(axis => points.reduce((sum, own) => sum + own[axis], 0) / count);
  let [suu, suv, svv, su, sv] = [0, 0, 0, 0, 0];
  for (const [x, y] of points) {
    const [u, v] = [x - mx, y - my];
    const square = u * u + v * v;
    suu += u * u;
    suv += u * v;
    svv += v * v;
    su += (u * square) / 2;
    sv += (v * square) / 2;
  }
  const whole = suu * svv - suv * suv;
  if (Math.abs(whole) < 1e-6) return null;
  const [u, v] = [(su * svv - sv * suv) / whole, (sv * suu - su * suv) / whole];
  return [u + mx, v + my];
}

/** Degrees between the upright of a letter and the line through it from the middle. */
function offRadius(letter, middle) {
  const out = Math.atan2(letter.y - middle[1], letter.x - middle[0]) * DEGREES;
  const off = Math.abs(turnFrom(out, angleOf(letter) + 90));
  return Math.min(off, 180 - off);
}

/** One word along a circle, or null when the letters stand on none. */
function curveOf(letters) {
  const turned = Math.abs(
    letters.slice(1).reduce((sum, own, at) => sum + turnFrom(angleOf(letters[at]), angleOf(own)), 0)
  );
  if (letters.length < FEWEST_LETTERS || turned < LEAST_TURN) return null;
  const middle = circleOf(letters.map(({ x, y }) => [x, y]));
  if (!middle) return null;
  const size = sizeOf(letters[0]);
  const away = letters.map(({ x, y }) => Math.hypot(x - middle[0], y - middle[1]));
  const radius = away.reduce((sum, own) => sum + own) / away.length;
  const isOn =
    away.every(own => Math.abs(own - radius) < OFF_CIRCLE * size) &&
    letters.every(letter => offRadius(letter, middle) < OFF_RADIUS);
  return isOn ? { letters, middle, size } : null;
}

/** The letters that begin a word: a space is drawn before them, or the gap there is wider. */
const startsIn = (letters, size, spaced) =>
  letters.filter((letter, at) => {
    const before = letters[at - 1];
    if (!before) return false;
    if (spaced.has(letter)) return true;
    const step = Math.hypot(letter.x - before.x, letter.y - before.y);
    return step - widthOfLetter(before) > SPACE * size;
  });

const charOf = ({ code }) => (code === 2 ? '-' : String.fromCodePoint(code));

/** How wide a turned letter is: its box holds its height too. */
function widthOfLetter(letter) {
  const [wide, high] = [letter.box[2] - letter.box[0], letter.box[3] - letter.box[1]];
  const turn = Math.abs(turnFrom(0, angleOf(letter))) / DEGREES;
  const [cos, sin] = [Math.abs(Math.cos(turn)), Math.abs(Math.sin(turn))];
  // Of a box turned by 45 degrees nobody can tell the two sides apart.
  const apart = cos * cos - sin * sin;
  return Math.abs(apart) > 0.3
    ? Math.max(0, (wide * cos - high * sin) / apart)
    : Math.max(0, (wide + high) / (cos + sin) - sizeOf(letter));
}

const middleOf = ({ box }) => [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];

/** Of the place between the first and the last letter, seen from the middle of the circle. */
function angleBetween(letters, middle) {
  const [[x0, y0], [x1, y1]] = [letters[0], letters.at(-1)].map(middleOf);
  return Math.atan2((y0 + y1) / 2 - middle[1], (x0 + x1) / 2 - middle[0]) * DEGREES;
}

const ringOf = (letters, middle) =>
  letters.map(middleOf).reduce((sum, [x, y]) => sum + Math.hypot(x - middle[0], y - middle[1]), 0) /
  letters.length;

function finished({ letters, middle, size }, spaced) {
  const starts = new Set(startsIn(letters, size, spaced));
  return {
    letters,
    starts,
    middle,
    size,
    text: letters.map(letter => `${starts.has(letter) ? ' ' : ''}${charOf(letter)}`).join(''),
    box: letters.map(({ box }) => box).reduce(join),
    radius: ringOf(letters, middle),
    angle: angleBetween(letters, middle)
  };
}

/**
 * @param {Object[]} characters - From `readDocument`, in the order they are drawn.
 * @returns {Array<{ text: string, letters: Object[], starts: Set<Object>, box: number[], size: number,
 *   middle: number[], radius: number, angle: number, isNumber?: boolean }>} `starts`:
 *   the letters with a space before them. `angle`: of its middle, in degrees around the circle. `isNumber`: a number that stands on the circle of a
 *   word, turned as the letters there are.
 */
export function curvedTextsIn(characters) {
  const drawn = characters.filter(isDrawn);
  const spaced = new Set(characters.filter((_, at) => characters[at - 1]?.code === 32));
  const curves = [];
  let run = [];
  let way = 0;
  const close = () => {
    const curve = curveOf(run);
    if (curve) curves.push(curve);
    run = [];
    way = 0;
  };
  for (const letter of drawn) {
    const before = run.at(-1);
    if (before) {
      const size = sizeOf(before);
      const step = turnFrom(angleOf(before), angleOf(letter));
      const [dx, dy] = [letter.x - before.x, letter.y - before.y];
      const gap = Math.hypot(dx, dy);
      const isNext =
        Math.abs(sizeOf(letter) - size) < SAME_SIZE * size &&
        gap > 0.05 * size &&
        gap - widthOfLetter(before) < WIDEST_SPACE * size &&
        Math.abs(step) < MOST_STEP &&
        Math.abs(step) > 0.2 &&
        (!way || Math.sign(step) === way) &&
        Math.abs(turnFrom(angleOf(before) + step / 2, Math.atan2(dy, dx) * DEGREES)) < 20;
      if (isNext) way = Math.sign(step);
      else close();
    }
    run.push(letter);
  }
  close();
  if (!curves.length) return [];
  const words = curves.map(curve => finished(curve, spaced));
  const taken = new Set(curves.flatMap(({ letters }) => letters));
  const numbers = [];
  let last = null;
  drawn.forEach((letter, at) => {
    const before = last?.letters.at(-1);
    const isNext =
      before === drawn[at - 1] &&
      IN_NUMBER.test(charOf(letter)) &&
      last?.letters.length < LONGEST_NUMBER &&
      Math.hypot(letter.x - before.x, letter.y - before.y) - widthOfLetter(before) <
        WIDEST_SPACE * sizeOf(letter);
    if (taken.has(letter) || (!isNext && !/\d/.test(charOf(letter)))) {
      last = null;
      return;
    }
    const isOn = ({ middle, radius, size }) =>
      Math.abs(ringOf([letter], middle) - radius) < SAME_RING * size &&
      offRadius(letter, middle) < OFF_RADIUS;
    const ring = isNext && isOn(last.ring) ? last.ring : words.find(isOn);
    if (ring && isNext && last.ring === ring) last.letters.push(letter);
    else if (ring && /\d/.test(charOf(letter))) numbers.push((last = { ring, letters: [letter] }));
    else last = null;
  });
  return [
    ...words,
    ...numbers.map(({ ring, letters }) => ({
      ...finished({ letters, middle: ring.middle, size: sizeOf(letters[0]) }, spaced),
      isNumber: true
    }))
  ];
}

const isSameMiddle = (one, other) =>
  Math.hypot(one.middle[0] - other.middle[0], one.middle[1] - other.middle[1]) <
  SAME_MIDDLE * Math.min(one.size, other.size);

/** Curved texts around one middle. */
export function ringsOf(curves) {
  const rings = [];
  for (const curve of curves) {
    const own = rings.find(([first]) => isSameMiddle(first, curve));
    if (own) own.push(curve);
    else rings.push([curve]);
  }
  return rings;
}

/**
 * Rings with a name each, cut into parts with a name each, and one number in every field: a table that
 * is drawn round.
 *
 * @param {Object[]} curves - From `curvedTextsIn`, around one middle.
 * @returns {Array<{ number: Object, ring: string, part: string }>|null} Null when a field has no number, or
 *   a number has no clear place.
 */
export function roundTable(curves) {
  const names = curves.filter(({ isNumber, text }) => !isNumber && /\p{L}{2}/u.test(text));
  const numbers = curves.filter(({ isNumber }) => isNumber);
  const circles = [];
  for (const curve of names) {
    const own = circles.find(
      ([first]) => Math.abs(first.radius - curve.radius) < SAME_RING * curve.size
    );
    if (own) own.push(curve);
    else circles.push([curve]);
  }
  const parts = circles.filter(own => own.length > 1);
  const rings = circles.filter(own => own.length === 1).map(([own]) => own);
  if (parts.length !== 1 || !rings.length) return null;
  const [fields] = parts;
  if (numbers.length !== fields.length * rings.length) return null;
  const found = numbers.map(number => {
    const ring = rings.find(
      ({ radius, size }) => Math.abs(radius - number.radius) < SAME_RING * size
    );
    const [part, next] = fields
      .map(own => ({ own, off: Math.abs(turnFrom(own.angle, number.angle)) }))
      .sort((a, b) => a.off - b.off);
    const isClear = part.off < FARTHEST_NAME && part.off < CLOSER * next.off;
    return ring && isClear ? { number, ring: ring.text, part: part.own.text } : null;
  });
  if (found.includes(null)) return null;
  const places = new Set(found.map(({ ring, part }) => `${ring}\n${part}`));
  return places.size === numbers.length ? found : null;
}
