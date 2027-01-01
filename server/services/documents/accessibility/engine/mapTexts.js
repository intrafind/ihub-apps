// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The names and numbers that stand at the places of a map, each as one text with its place. The
 * letters of a map often come in no order: a number and the name beside it are mixed, letter by
 * letter. So they are put together by their size and their place alone.
 *
 * @module services/documents/accessibility/engine/mapTexts
 */
import { areaOf, gapsOf, join, shareIn } from './boxes.js';

/** Between two letters of one text and two words, in heights of a letter. */
const LETTER_GAP = 0.45;
const WORD_GAP = 0.14;
/** In heights of a letter: how far two letters of one line may be off it. */
const OFF_LINE = 0.12;
const SAME_SIZE = 0.06;
/** `12,3`, `(1.164,7)`, `-0,5 %`, `+ 3`. */
export const VALUE =
  /^\(?\s?[-−–+±]?\s?\d{1,3}(?:(?:[.\s]\d{3})+|\d*)(?:[.,]\d{1,2})?\s?(?:%|‰|€)?\s?\)?$/u;
const YEAR = /^(?:19|20)\d\d$/;
/** `(1905)` counts something when the other numbers in brackets do. */
const IN_BRACKETS = /^\((?:19|20)\d\d\)$/;
const NAME = /\p{L}{2}/u;
/** `Wunsiedeli.F.`, `Neustadta.d.Aisch`: small print leaves no gap before the river or the region. */
const GLUED = /\p{Ll}{3}(?=[aiov]\.\s?(?:d\.\s?)?\p{Lu})/gu;
/** Of the size of a number: the largest sign it stands in. */
const LARGEST_SIGN = 16;
/** In heights of a letter, from the end of a legend to the numbers that count its areas. */
const BESIDE_LEGEND = 14;

const charOf = ({ code, says }) =>
  says ?? (code === 2 ? '-' : code > 32 ? String.fromCodePoint(code) : ' ');

/** The letters of a drawing as texts. Turned ones are names of streets and rivers. */
export function textsOfMap(letters) {
  const upright = letters.flatMap((letter, at) => {
    const { fontSize, matrix, isHidden } = letter.text;
    const char = charOf(letter);
    if (isHidden || !char.trim() || Math.abs(matrix[1]) > 0.05 * Math.abs(matrix[0])) return [];
    const size = fontSize * Math.abs(matrix[3]) || 1;
    const before = letters[at - 1];
    const isSpaced = before?.text === letter.text && !charOf(before).trim();
    return [{ char, box: letter.box, y: letter.y, size, isSpaced }];
  });
  const rows = [];
  for (const letter of upright.sort((a, b) => b.size - a.size || b.y - a.y)) {
    // Only the last rows can have this size.
    const row = rows.findLast(
      own =>
        Math.abs(own.size - letter.size) <= SAME_SIZE * letter.size &&
        Math.abs(own.y - letter.y) < OFF_LINE * letter.size
    );
    if (row) row.letters.push(letter);
    else rows.push({ size: letter.size, y: letter.y, letters: [letter] });
  }
  return rows.flatMap(({ size, letters: own }) => {
    const texts = [];
    for (const { char, box, isSpaced } of own.sort((a, b) => a.box[0] - b.box[0])) {
      const last = texts.at(-1);
      const gap = last ? box[0] - last.box[2] : Infinity;
      // Drawn twice, as a shadow.
      if (last && last.text.endsWith(char) && box[0] - last.start < 0.15 * size) continue;
      if (gap < LETTER_GAP * size) {
        last.text += (isSpaced || gap > WORD_GAP * size ? ' ' : '') + char;
        last.box = join(last.box, box);
        last.start = box[0];
      } else texts.push({ text: char, box: [...box], size, start: box[0] });
    }
    return texts.map(({ text, box }) => ({ text: text.replace(GLUED, '$& '), box, size }));
  });
}

/**
 * @param {Object[]} letters - Of the map.
 * @param {Object[]} shapes - Of the map.
 * @param {number[][]} legends - The places of its legends, and of all else that is not the map.
 * @returns {{ names: Object[], numbers: Object[] }} `numbers`: with `ground`, the sign one stands in.
 */
export function placesIn(letters, shapes, legends) {
  const texts = textsOfMap(letters);
  const isOfLegend = ({ box, size }) =>
    legends.some(legend => {
      const [across, up] = gapsOf(box, legend);
      // `unter 2 %   12`: how many areas have this color.
      return up === 0 && (across === 0 || (box[0] > legend[2] && across < BESIDE_LEGEND * size));
    });
  const own = texts.filter(text => !isOfLegend(text));
  const names = own.filter(({ text }) => NAME.test(text));
  const values = own
    .filter(({ text }) => VALUE.test(text) && !YEAR.test(text))
    .map(number => ({ ...number, isYear: IN_BRACKETS.test(number.text) }));
  const numbers = values.map(number => {
    const room = LARGEST_SIGN * areaOf(number.box);
    const [sign] = shapes
      .filter(({ box }) => areaOf(box) < room && shareIn(number.box, box) > 0.9)
      .map(({ box }) => box)
      .sort((a, b) => areaOf(a) - areaOf(b))
      .filter(box => !names.some(name => shareIn(name.box, box) > 0.5));
    return sign ? { ...number, ground: sign } : number;
  });
  return { names, numbers };
}
