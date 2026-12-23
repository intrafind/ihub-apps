// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How much room a text needs, worked out from the file: no renderer, so the
 * check also runs on an installation without one.
 *
 * Widths come from a table for the usual Office fonts (`fontWidths.json`). For
 * other fonts and characters it is Liberation Sans, which is as wide as Arial,
 * times a factor. It is an estimate. Callers compare the original and the
 * translation with the same estimate and only look at what got worse.
 *
 * All lengths are in points.
 *
 * @module services/translation/engine/textMeasure
 */
import { readFileSync } from 'node:fs';
import fontkit from '@pdf-lib/fontkit';

const FONT_FILE = new URL('../../../assets/fonts/LiberationSans-Regular.ttf', import.meta.url);

const { ranges: RANGES, faces: FACES } = JSON.parse(
  readFileSync(new URL('./fontWidths.json', import.meta.url), 'utf8')
);

/** The table of a font, its width compared with Arial, and its line height for a size of 1. */
const ARIAL = { face: 'arial', width: 1, line: 1.15 };
const FONTS = [
  [/^(calibri|carlito)/i, { face: 'calibri', width: 0.917, line: 1.22 }],
  [/^aptos narrow/i, { width: 0.917, line: 1.22 }],
  [/^arial narrow/i, { width: 0.82, line: 1.15 }],
  [/^(cambria|caladea)/i, { face: 'cambria', width: 0.915, line: 1.17 }],
  [/^(times|liberation serif)/i, { face: 'times', width: 0.915, line: 1.15 }],
  [/^(garamond|georgia pro light)/i, { width: 0.915, line: 1.17 }],
  [/^(verdana|dejavu sans$)/i, { width: 1.143, line: 1.21 }],
  [/^(courier|consolas|.*\bmono\b)/i, { fixed: 0.6, width: 1.349, line: 1.13 }],
  [/^(arial|helvetica|liberation sans)$/i, ARIAL]
];
/** A font without a table counts as wide as Arial. */
const OTHER = { width: 1, line: 1.15 };
const BOLD_WIDTH = 1.077;

/** Scripts whose characters are as wide as the font size; a line may break between any two. */
const FULL_WIDTH =
  /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60]/u;

let font;
const advances = new Map();

/** Where the width of a character stands in the tables, or -1. */
function placeOf(code) {
  let start = 0;
  for (const [from, to] of RANGES) {
    if (code >= from && code <= to) return start + code - from;
    start += to - from + 1;
  }
  return -1;
}

/** The width in Liberation Sans, for every character it has. */
function arialAdvance(char) {
  let advance = advances.get(char);
  if (advance === undefined) {
    font ??= fontkit.create(readFileSync(FONT_FILE));
    advance = font.glyphForCodePoint(char.codePointAt(0)).advanceWidth / font.unitsPerEm;
    // Bounded by Unicode, but a document can hold a lot of it.
    if (advances.size < 5000) advances.set(char, advance);
  }
  return advance;
}

/** The width of a character for a font size of 1. */
function advanceOf(char, { face, fixed, width }, bold) {
  if (FULL_WIDTH.test(char)) return 1;
  if (fixed) return fixed;
  const known = face && FACES[face][bold ? 'bold' : 'regular'][placeOf(char.codePointAt(0))];
  if (known) return known / 1000;
  return arialAdvance(char) * width * (bold ? BOLD_WIDTH : 1);
}

function fontOf(family) {
  return FONTS.find(([name]) => name.test(family || ''))?.[1] || OTHER;
}

/**
 * @typedef {{ text: string, size: number, bold?: boolean, family?: string }} MeasuredRun
 * @typedef {Object} MeasuredParagraph
 * @property {Array<MeasuredRun | { isBreak: true, size: number }>} runs
 * @property {number} size - Size of an empty paragraph.
 * @property {string} [family]
 * @property {number} [indent] - Left margin.
 * @property {number} [linePercent] - 1 is single spacing.
 * @property {number} [linePoints] - Exact spacing instead.
 * @property {number} [before]
 * @property {number} [after]
 */

/** The words of one run; the first may continue the last word of the run before. */
function addWords(words, run) {
  const face = fontOf(run.family);
  const start = () => words.push({ width: 0, space: 0, size: run.size, family: run.family });
  for (const char of run.text) {
    const advance = advanceOf(char, face, run.bold) * run.size;
    const last = words.at(-1);
    const canContinue = last && !last.isBreak;
    if (/\s/u.test(char) && char !== '\u00A0') {
      if (!canContinue) start();
      words.at(-1).space += advance;
      continue;
    }
    const isFullWidth = FULL_WIDTH.test(char);
    if (!canContinue || last.space > 0 || last.closed || isFullWidth) start();
    const word = words.at(-1);
    word.width += advance;
    word.size = Math.max(word.size, run.size);
    word.closed = char === '-' || isFullWidth;
  }
}

/** The text of a paragraph as pieces that must stay on one line, and its breaks. */
function wordsOf(runs) {
  const words = [];
  for (const run of runs) {
    if (run.isBreak) words.push({ isBreak: true, size: run.size, family: run.family });
    else addWords(words, run);
  }
  return words;
}

/**
 * Lay a paragraph out in lines.
 *
 * @param {MeasuredParagraph} paragraph
 * @param {number} width - `Infinity` for a text that does not wrap.
 * @returns {{ height: number, width: number, lines: number, brokenWords: number }}
 */
function layOut(paragraph, width) {
  const room = Math.max(1, width - (paragraph.indent || 0));
  const lines = [];
  let line = { width: 0, space: 0, size: 0, family: paragraph.family };
  let brokenWords = 0;
  const endLine = () => {
    lines.push(line);
    line = { width: 0, space: 0, size: 0, family: paragraph.family };
  };
  for (const word of wordsOf(paragraph.runs)) {
    if (word.isBreak) {
      if (!line.size) line.size = word.size;
      endLine();
      continue;
    }
    // Two percent of tolerance: a wrong extra line is a false alarm.
    if (line.width > 0 && line.width + line.space + word.width > room * 1.02) endLine();
    let rest = word.width;
    if (rest > room * 1.02) {
      brokenWords += 1;
      while (rest > room) {
        line.size = Math.max(line.size, word.size);
        line.family = word.family;
        line.width = room;
        rest -= room;
        endLine();
      }
    }
    line.width += line.space + rest;
    line.space = word.space;
    line.size = Math.max(line.size, word.size);
    line.family = word.family;
  }
  // Also when it is empty: a break at the end starts a line of its own.
  line.size ||= paragraph.size;
  lines.push(line);
  const height = lines.reduce(
    (sum, { size, family }) =>
      sum + (paragraph.linePoints || size * fontOf(family).line * (paragraph.linePercent ?? 1)),
    0
  );
  return {
    height,
    lines: lines.length,
    brokenWords,
    width: (paragraph.indent || 0) + Math.max(...lines.map(item => item.width))
  };
}

/**
 * The room the paragraphs of one box need.
 *
 * @param {MeasuredParagraph[]} paragraphs
 * @param {number} width
 * @returns {{ height: number, width: number, lines: number, brokenWords: number }}
 */
export function measureParagraphs(paragraphs, width) {
  const total = { height: 0, width: 0, lines: 0, brokenWords: 0 };
  paragraphs.forEach((paragraph, index) => {
    const one = layOut(paragraph, width);
    // The space above the first and below the last paragraph is not used.
    if (index > 0) total.height += (paragraph.before || 0) + (paragraphs[index - 1].after || 0);
    total.height += one.height;
    total.lines += one.lines;
    total.brokenWords += one.brokenWords;
    total.width = Math.max(total.width, one.width);
  });
  return total;
}
