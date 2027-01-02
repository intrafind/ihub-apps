// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Text recognition measures every word by its own ink: "Jahr" with its J gets another size and
 * another base than "das" beside it, and a page that was scanned askew drops along each line. Lines
 * fall apart then, and their parts look like headings. The words of one line get one base and size.
 *
 * @module services/documents/accessibility/engine/structure/levelWords
 */
import { centerOf, isInside } from '../boxes.js';
import { nearIn } from '../touching.js';
import { median } from './glyphs.js';

/** In sizes of the letters. */
const DROP = 0.3;
const NEXT = 1.3;
/** Of the larger size. A raised sign is smaller, and a large initial larger. */
const LEAST_RATIO = 0.62;
/** With a few words nothing can be told. */
const FEWEST_WORDS = 20;
/** So many lines must hold words of two shapes before one tells the size of the other. */
const FEWEST_PAIRS = 5;
const DESCENDS = /[gjpqyQß§()[\]{},;]/;
const RISES = /[\p{Lu}\p{N}bdfhklßäöüt§()[\]{}!?/]/u;
/** Words of equal height: a text that somebody set, and no recognised one. */
const EVEN = 0.9;

/** Recognised words lie unseen on the picture of the page, or under it. */
function isRecognised({ text, box, turn }, picturesNear) {
  if (turn !== 0) return false;
  const [x, y] = centerOf(box);
  return picturesNear([x, y, x, y]).some(
    picture => (text.isInvisible || text.order < picture.order) && isInside(picture.box, x, y)
  );
}

function wordsOf(glyphs) {
  const words = [];
  let word = null;
  for (const glyph of glyphs) {
    if (glyph.isSpace) {
      word = null;
      continue;
    }
    const goesOn =
      word &&
      word.text === glyph.text &&
      word.size === glyph.size &&
      Math.abs(word.base - glyph.base) < 0.02 * glyph.size &&
      glyph.u0 - word.u1 < glyph.size &&
      glyph.u0 > word.u0;
    if (!goesOn) {
      const { text, size, base, u0 } = glyph;
      word = { text, size, base, u0, u1: u0, glyphs: [] };
      words.push(word);
    }
    word.glyphs.push(glyph);
    word.u1 = Math.max(word.u1, glyph.u1);
  }
  return words;
}

/** Which parts of a letter a word has: its ink is higher with each of them. */
const shapeOf = ({ glyphs }) => {
  const text = glyphs.map(({ char }) => char).join('');
  return `${RISES.test(text) ? 'r' : ''}${DESCENDS.test(text) ? 'd' : ''}`;
};
const USUAL = 'r';

/** About how wide a letter is beside an `n`. */
const widthOfLetter = ({ char }) => {
  if (/[ijl.,:;!|'’I()[\]]/.test(char)) return 0.5;
  if (/[ftr\s-]/.test(char)) return 0.65;
  return /[mwMW]/.test(char) ? 1.5 : /\p{Lu}/u.test(char) ? 1.25 : 1;
};
/** The width of an `n`, in sizes, over all the words. */
const spreadOf = words => {
  let [width, letters] = [0, 0];
  for (const { u0, u1, size, glyphs } of words) {
    width += (u1 - u0) / size;
    for (const glyph of glyphs) letters += widthOfLetter(glyph);
  }
  return width / letters;
};
/** Long enough to tell it, and not in capitals alone. */
const isLong = ({ glyphs }) =>
  glyphs.length > 5 && glyphs.filter(({ char }) => /\p{Ll}/u.test(char)).length > 4;
/** Sizes that differ by less than a tenth are the same one. */
const inSteps = (size, body) => body * 1.1 ** Math.round(Math.log(size / body) / Math.log(1.1));
/** In widths of the letters of most words. */
const WIDE = 1.25;
const WIDEST = 1.5;

/** What to make of the words of each shape, so that they measure as those with capitals do. */
function measuresOf(lines) {
  const pairs = new Map();
  for (const line of lines) {
    const usual = line.filter(word => shapeOf(word) === USUAL);
    if (!usual.length) continue;
    const [size, base] = [middleOf(usual, 'size'), middleOf(usual, 'base')];
    for (const shape of new Set(line.map(shapeOf))) {
      if (shape === USUAL) continue;
      const own = line.filter(word => shapeOf(word) === shape);
      const [ownSize, ownBase] = [middleOf(own, 'size'), middleOf(own, 'base')];
      if (!pairs.has(shape)) pairs.set(shape, []);
      pairs.get(shape).push({ times: size / ownSize, lift: (base - ownBase) / ownSize });
    }
  }
  const measures = new Map();
  for (const [shape, own] of pairs) {
    if (own.length < FEWEST_PAIRS) continue;
    measures.set(shape, {
      times: median(own.map(({ times }) => times)),
      lift: median(own.map(({ lift }) => lift))
    });
  }
  return measures;
}

const middleOf = (words, key) => median(words.flatMap(word => word.glyphs.map(() => word[key])));

/**
 * @param {Object[]} glyphs - From `glyphsOf`, in drawing order; `base` and `size` are changed.
 * @param {Object[]} pictures - Shapes of the page that are pictures, with `order`.
 * @returns {boolean} Whether the words were levelled.
 */
export function levelWords(glyphs, pictures) {
  if (!pictures.length) return false;
  const picturesNear = nearIn(pictures);
  const isWord = glyph => glyph.isSpace || isRecognised(glyph, picturesNear);
  const words = wordsOf(glyphs.filter(isWord));
  if (words.length < FEWEST_WORDS) return false;
  const usual = middleOf(words, 'size');
  const even = words.filter(({ size }) => Math.abs(size - usual) < 0.005 * usual).length;
  if (even > EVEN * words.length) return false;
  words.sort((a, b) => a.u0 - b.u0);
  const lines = [];
  // By the height they stand at: a word looks only at the lines next to it.
  const rows = new Map();
  const step = Math.max(usual, 1);
  for (const word of words) {
    const at = Math.round(word.base / step);
    const near = [at - 1, at, at + 1].flatMap(row => rows.get(row) || []);
    let best = null;
    for (const line of near) {
      const { base, size, u1 } = line.at(-1);
      const larger = Math.max(size, word.size);
      const gap = word.u0 - u1;
      const away = Math.abs(base - word.base);
      if (away > DROP * Math.min(size, word.size) || gap > NEXT * larger || gap < -0.3 * larger)
        continue;
      if (Math.min(size, word.size) < LEAST_RATIO * larger) continue;
      if (!best || away < best.away) best = { line, away };
    }
    const line = best?.line || [];
    if (!best) lines.push(line);
    line.push(word);
    if (!rows.has(at)) rows.set(at, []);
    if (!rows.get(at).includes(line)) rows.get(at).push(line);
  }
  const measures = measuresOf(lines);
  const body = middleOf(words, 'size');
  const wide = spreadOf(words.filter(isLong)) || 1;
  for (const line of lines) {
    for (const word of line) {
      const { times = 1, lift = 0 } = measures.get(shapeOf(word)) || {};
      word.base += lift * word.size;
      word.size *= times;
    }
    const base = middleOf(line, 'base');
    // Ink tells the size of large letters badly; the width of them tells it, too.
    const own = spreadOf(line.filter(isLong)) / wide || 1;
    const size = inSteps(middleOf(line, 'size') * (own > WIDE ? Math.min(own, WIDEST) : 1), body);
    for (const word of line) for (const glyph of word.glyphs) Object.assign(glyph, { base, size });
  }
  return true;
}

/** `1.007,700`: a point and a comma that cannot both be right. */
const MIXED = /(?<![\d.,])\d{1,3}(?:\.\d{3},\d{3}|,\d{3}\.\d{3})(?![\d.,]*\d)/;
const START = /^(\d{1,3}(?:\.\d{1,2}){0,4})\.?(?=\s|$)/;

/**
 * Whether recognised lines have numbers that cannot be right: with a point where a comma stands, or
 * an entry that has lost a point of its number, `1.1.7` above `11.8`, or `2.1` above `22`.
 *
 * @param {string[]} texts - The lines of a page, from top to bottom.
 */
export function hasOddNumbers(texts) {
  if (texts.some(text => MIXED.test(text))) return true;
  const expected = new Map();
  for (const text of texts) {
    const number = START.exec(text.trim())?.[1];
    if (!number) continue;
    const parts = number.split('.');
    const whole = expected.get(parts.join(''));
    if (whole && whole.split('.').length > parts.length) return true;
    if (parts.length < 2) continue;
    const next = [...parts.slice(0, -1), String(Number(parts.at(-1)) + 1)];
    expected.set(next.join(''), next.join('.'));
  }
  return false;
}
