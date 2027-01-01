// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Lines whose letters all stand apart, and how wide a gap between two of their words is.
 *
 * @module services/documents/accessibility/engine/letterGaps
 */

/** In the size of the letters: a usual gap between two words is smaller than this one. */
const APART = 0.35;
/** So much wider than between two letters is the gap between two words. */
const WIDER = 1.5;
const LEAST_MORE = 0.25;
/** So much may the gaps between the letters of a word differ. */
const ALIKE = 0.15;
const LEAST_LETTERS = 6;
/** The share of letters among the signs of such a line; the others are its numbers. */
const LEAST_WORDS = 0.4;

const sizeOf = ({ text }) => text.fontSize * Math.hypot(text.matrix[2], text.matrix[3]) || 1;
const isLevel = ({ text }) => text.matrix[0] > 0 && Math.abs(text.matrix[1]) < 0.01;

/**
 * @param {Object[]} letters - Of one text, in their order.
 * @returns {{ from: number, to: number, room: number }[]} Lines with letters that stand apart; a gap
 *   wider than `room`, in points, parts two words.
 */
export function spacedRuns(letters) {
  const runs = [];
  const check = (from, to) => {
    if (to - from < LEAST_LETTERS) return;
    const own = letters.slice(from, to);
    // Numbers that stand apart are the values of a row.
    const words = own.filter(({ code }) => /\p{L}/u.test(String.fromCodePoint(code || 32)));
    if (words.length < LEAST_WORDS * own.length) return;
    const gaps = own.slice(1).map((letter, at) => letter.box[0] - own[at].box[2]);
    const size = sizeOf(own[0]);
    const sorted = [...gaps].sort((a, b) => a - b);
    const usual = sorted[Math.floor(sorted.length / 3)];
    if (usual < APART * size) return;
    const room = Math.max(WIDER * usual, usual + LEAST_MORE * size);
    const inWords = gaps.filter(gap => gap <= room);
    // Heads of narrow columns stand apart in all ways.
    const isEven = inWords.every(gap => Math.abs(gap - usual) < ALIKE * size);
    if (isEven && inWords.length > gaps.length / 2) runs.push({ from, to, room });
  };
  let from = 0;
  for (let at = 1; at <= letters.length; at += 1) {
    const [before, letter] = [letters[at - 1], letters[at]];
    const isSame =
      letter?.box &&
      before.box &&
      letter.code > 32 &&
      before.code > 32 &&
      isLevel(letter) &&
      isLevel(before) &&
      Math.abs(letter.y - before.y) < 0.2 * sizeOf(before) &&
      letter.box[0] > before.box[0] &&
      Math.abs(sizeOf(letter) - sizeOf(before)) < 0.1 * sizeOf(before);
    if (isSame) continue;
    check(from, at);
    from = at;
  }
  return runs;
}
