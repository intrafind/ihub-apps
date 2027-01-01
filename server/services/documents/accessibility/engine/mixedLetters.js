// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Words whose letters a file draws in another order than they stand: the end first and then, with a
 * step back, the start. The eye puts them together, a screen reader says `merorerfP` for a turned
 * `Performer` in the head of a table. Nothing can be put between two letters of one text, so the tags
 * give the words as they stand.
 *
 * @module services/documents/accessibility/engine/mixedLetters
 */
import { sayLetters } from './saidLetters.js';

/** In the size of the letters: a step back, a letter in the same line, a gap between two words. */
const STEP_BACK = 0.6;
const SAME_LINE = 0.3;
const WORD_GAP = 0.18;
/** Longer texts are paragraphs that are drawn again from their start, and no mixed words. */
const MOST_LETTERS = 200;
const FEW_LETTERS = 60;
const FROM_THE_RIGHT = /[\u0590-\u08ff]/;
const HYPHEN = /[\u0002\u00ad-]$/;

const textOf = ({ code }) => String.fromCodePoint(code || 32);
const sizeOf = ({ text }) => text.fontSize * Math.hypot(text.matrix[2], text.matrix[3]) || 1;

/** Where the letters stand along and across the text of the first one, or null for a slanted mix. */
function placesOf(letters) {
  const [first] = letters;
  const [a, b] = first.text.matrix;
  const length = Math.hypot(a, b) || 1;
  const [cos, sin] = [a / length, b / length];
  const places = [];
  for (const letter of letters) {
    const [c, d] = letter.text.matrix;
    if (letter.page !== first.page || a * c + b * d < 0.99 * length * Math.hypot(c, d)) return null;
    const [l, low, r, t] = letter.box;
    const along = [l, r].flatMap(x => [low, t].map(y => x * cos + y * sin));
    places.push({
      letter,
      from: Math.min(...along),
      to: Math.max(...along),
      up: letter.y * cos - letter.x * sin
    });
  }
  return places;
}

/** Whether a text goes back in its own line to draw letters that stand before. */
function isMixed(places, size) {
  // Pieces of a few words, each in a text of its own, can be told from columns: nothing is apart.
  const isShort =
    places.length <= FEW_LETTERS &&
    linesOf(places, size).every(line =>
      line.every((place, at) => !at || place.from - line[at - 1].to < size)
    );
  const isBack = places.some((place, at) => {
    // A few words in two lines can be drawn in turns.
    const before = isShort
      ? places.slice(0, at).findLast(({ up }) => Math.abs(up - place.up) < 0.1 * size)
      : places[at - 1];
    return (
      before &&
      (isShort || before.letter.key === place.letter.key) &&
      Math.abs(before.up - place.up) < 0.1 * size &&
      before.from - place.from > STEP_BACK * size
    );
  });
  if (!isBack) return false;
  // The same letters once more at the same place are bold or a shadow.
  const sorted = [...places].sort((one, other) => one.from - other.from);
  return !sorted.some((place, at) =>
    sorted
      .slice(at + 1, at + 6)
      .some(
        other =>
          Math.abs(other.up - place.up) < SAME_LINE * size &&
          Math.min(place.to, other.to) - Math.max(place.from, other.from) >
            0.5 * Math.min(place.to - place.from, other.to - other.from)
      )
  );
}

function linesOf(places, size) {
  const lines = [];
  for (const place of [...places].sort((one, other) => other.up - one.up)) {
    const line = lines.at(-1);
    if (line && line[0].up - place.up < SAME_LINE * size) line.push(place);
    else lines.push([place]);
  }
  return lines.map(line => line.sort((one, other) => one.from - other.from));
}

function wordsIn(places, size) {
  return linesOf(places, size)
    .map(line =>
      line.reduce((words, { letter, from }, at) => {
        const isApart = at > 0 && from - line[at - 1].to > WORD_GAP * size;
        return words + (isApart ? ' ' : '') + textOf(letter);
      }, '')
    )
    .reduce((words, line) => {
      if (!words) return line;
      return HYPHEN.test(words) && /^\p{Ll}/u.test(line)
        ? words.slice(0, -1) + line
        : `${words} ${line}`;
    }, '')
    .replace(/[\u0002\u00ad]/g, '');
}

const isDrawn = ({ code }) => code > 32 || code === 2;

/**
 * @param {Object} plan - Is changed.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {number} How many texts got their words.
 */
export function sayMixedLetters(plan, pages) {
  const runsIn = letters => {
    const own = letters.filter(isDrawn);
    if (own.length < 3 || own.length > MOST_LETTERS) return [];
    if (FROM_THE_RIGHT.test(own.map(textOf).join(''))) return [];
    const places = placesOf(own);
    return places && isMixed(places, sizeOf(own[0])) ? [{ from: 0, to: letters.length }] : [];
  };
  const wordsOf = letters => {
    const own = letters.filter(isDrawn);
    return wordsIn(placesOf(own), sizeOf(own[0]));
  };
  return sayLetters(plan, pages, { runsIn, wordsOf });
}
