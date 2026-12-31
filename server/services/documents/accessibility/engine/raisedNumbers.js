// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Raised numbers whose sense is lost when they are read as plain ones: `m²`
 * becomes "m2", and the year 2024 with the footnote 39 becomes "202439". The
 * drawing stays; the tags give the words `²` and `³⁹` for it.
 *
 * @module services/documents/accessibility/engine/raisedNumbers
 */
import { sayLetters } from './saidLetters.js';

const RAISED = '⁰¹²³⁴⁵⁶⁷⁸⁹';
/** A raised sign is smaller than the one before it, and starts this far above its line, in its size. */
const MOST_SIZE = 0.85;
const LEAST_RISE = 0.15;
const MOST_RISE = 0.8;
const MOST_GAP = 0.4;
/** Behind these a raised 2 or 3 makes an area or a volume. */
const LENGTHS = new Set(['m', 'km', 'dm', 'cm', 'mm', 'µm', 'μm']);
const LONGEST_UNIT = 2;

const isDigit = ({ code }) => code >= 48 && code <= 57;
const isLetter = ({ code }) => /\p{L}/u.test(String.fromCodePoint(code || 32));
const sizeOf = ({ text }) => text.fontSize * Math.hypot(text.matrix[2], text.matrix[3]);

/** How far a letter stands from another, along its text and up from it, and whether both run alike. */
function placeOf(letter, before) {
  const [a, b] = before.text.matrix;
  const length = Math.hypot(a, b) || 1;
  const [x, y] = [letter.x - before.x, letter.y - before.y];
  const [c, d] = letter.text.matrix;
  return {
    along: (x * a + y * b) / length,
    rise: (y * a - x * b) / length,
    isAlike: a * c + b * d > 0.99 * length * Math.hypot(c, d)
  };
}

/** Whether a letter follows another at once. The widest letter is about as wide as it is high. */
function isNext(letter, before, size) {
  const { along, isAlike } = placeOf(letter, before);
  const isLevel = Math.abs(before.text.matrix[1]) < 0.01 * Math.abs(before.text.matrix[0]);
  const width = isLevel ? before.box[2] - before.box[0] : 0.6 * size;
  return isAlike && along > 0 && along < width + MOST_GAP * size;
}

function isRaisedBehind(letter, before) {
  const size = sizeOf(before);
  const { rise } = placeOf(letter, before);
  return (
    sizeOf(letter) < MOST_SIZE * size &&
    rise > LEAST_RISE * size &&
    rise < MOST_RISE * size &&
    isNext(letter, before, size)
  );
}

/** The unit that ends with this letter, or null when it is the end of a word. */
function unitAt(letters, end) {
  let from = end;
  while (from > 0) {
    const before = letters[from - 1];
    const { rise } = placeOf(letters[from], before);
    if (!isLetter(before) || letters[from].isAfterGap || Math.abs(rise) > 0.1) break;
    from -= 1;
    if (end - from >= LONGEST_UNIT) return null;
  }
  return letters
    .slice(from, end + 1)
    .map(({ code }) => String.fromCodePoint(code))
    .join('');
}

/** @returns {Array<{ from: number, to: number }>} Runs of letters that are such numbers. */
function runsIn(letters) {
  const runs = [];
  for (let at = 1; at < letters.length; at += 1) {
    const before = letters[at - 1];
    if (!isDigit(letters[at]) || !isRaisedBehind(letters[at], before)) continue;
    let to = at + 1;
    while (
      to < letters.length &&
      isDigit(letters[to]) &&
      Math.abs(placeOf(letters[to], letters[at]).rise) < 0.1 * sizeOf(before) &&
      Math.abs(sizeOf(letters[to]) - sizeOf(letters[at])) < 0.1 * sizeOf(before) &&
      isNext(letters[to], letters[to - 1], sizeOf(letters[at]))
    )
      to += 1;
    const isPower =
      to === at + 1 && [50, 51].includes(letters[at].code) && LENGTHS.has(unitAt(letters, at - 1));
    if (isDigit(before) || isPower) runs.push({ from: at, to });
    at = to - 1;
  }
  return runs;
}

/**
 * @param {Object} plan - Is changed.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {number} How many numbers got their words.
 */
export function sayRaisedNumbers(plan, pages) {
  const wordsOf = letters => letters.map(({ code }) => RAISED[code - 48] ?? ' ').join('');
  return sayLetters(plan, pages, { runsIn, wordsOf });
}
