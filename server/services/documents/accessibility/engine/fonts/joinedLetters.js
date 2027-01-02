// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reads glyphs that are two or three letters in one, such as `fi` and `fl`.
 *
 * Programs often write every letter into the list of texts and "unknown" for
 * these. The font has the single letters too, so their outlines side by side
 * show what the glyph can be. `fi` and `fl` look nearly the same, and there the
 * words decide: no word has `fl` before a consonant, or `fi` before `ä`.
 *
 * @module services/documents/accessibility/engine/fonts/joinedLetters
 */
import { cellsOf, linesOf } from './twinShapes.js';

const CELLS = 48;
/** What may be joined. Only those with `isRead` are ever the answer, the others speak against it. */
const JOINED = [
  { text: 'fi', isRead: true },
  { text: 'fl', isRead: true },
  { text: 'ff', isRead: true },
  { text: 'ffi', isRead: true },
  { text: 'ffl', isRead: true },
  ...[
    'ti',
    'tt',
    'tf',
    'ft',
    'fj',
    'fh',
    'fb',
    'fk',
    'th',
    'tl',
    'ch',
    'ck',
    'll',
    'li',
    'il',
    'ri',
    'rt',
    'tz',
    'st',
    'ct',
    'rn',
    'IJ',
    'ij'
  ].map(text => ({ text }))
];
/** Outlines side by side cover the glyph this well, and better than all others by this much. */
const FITS = 0.75;
const AHEAD = 0.06;
/** The very letters of the font. Then the words only must not speak against it. */
const SAME = 0.9;
/** How much the glyph may be narrower or wider than its letters. */
const WIDTH_GAP = 0.15;

/** Letters behind the glyph that say which of two it is. */
const BEHIND = {
  i: /^[bcdfghklmnpqrstvwxzß]/,
  l: /^[iäöüyu]/
};

function boxOf(lines) {
  let [left, right, bottom, top] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [x, y] of lines.flat()) {
    [left, right] = [Math.min(left, x), Math.max(right, x)];
    [bottom, top] = [Math.min(bottom, y), Math.max(top, y)];
  }
  return { left, right, bottom, top };
}

/** How much of two outlines is the same, in the box around both. */
function likeness(one, other) {
  const { left, right, bottom, top } = boxOf([...one, ...other]);
  if (!(right > left && top > bottom)) return 0;
  const grid = {
    size: CELLS,
    left,
    bottom,
    across: (right - left) / CELLS,
    up: (top - bottom) / CELLS
  };
  const [a, b] = [cellsOf(one, grid), cellsOf(other, grid)];
  let both = 0;
  for (let at = 0; at < a.cells.length; at += 1) both += a.cells[at] & b.cells[at];
  return both / (a.area + b.area - both || 1);
}

/**
 * @param {Object} work
 * @param {Object} work.program - The font: `contoursOf`, `widthOf`, `unitsPerEm`.
 * @param {Map<string, number>} work.glyphs - The glyphs of the single letters that are known.
 * @param {number} work.glyph - The one nobody knows.
 * @param {string[]} work.behind - What stands behind it each time.
 * @returns {string|null} Its letters, or null when that is not sure.
 */
function readJoined({ program, glyphs, glyph, behind }) {
  const linesIn = (each, shift = 0) =>
    program
      .contoursOf(each)
      .map(contour => linesOf(contour, program.unitsPerEm).map(([x, y]) => [x + shift, y]));
  const own = linesIn(glyph);
  const width = program.widthOf(glyph) / 1000;
  const found = [];
  for (const { text, isRead } of JOINED) {
    const parts = [...text].map(letter => glyphs.get(letter));
    if (parts.includes(undefined)) continue;
    let shift = 0;
    const lines = [];
    for (const part of parts) {
      lines.push(...linesIn(part, shift));
      shift += program.widthOf(part) / 1000;
    }
    if (Math.abs(shift - width) > WIDTH_GAP * shift) continue;
    found.push({ text, isRead, score: likeness(own, lines) });
  }
  found.sort((a, b) => b.score - a.score);
  const [best] = found;
  if (!best?.isRead || best.score < FITS) return null;
  const twin = /[il]$/.test(best.text)
    ? best.text.slice(0, -1) + (best.text.endsWith('i') ? 'l' : 'i')
    : null;
  const next = found.find(({ text }) => text !== best.text && text !== twin);
  if (next && next.score > best.score - AHEAD) return null;
  if (!twin) return best.text;
  const says = letter => behind.filter(text => BEHIND[letter].test(text)).length;
  const [i, l] = [says('i'), says('l')];
  // One word that cannot be is enough to say nothing.
  if (i && l) return null;
  if (!i && !l) {
    const second = found.find(({ text }) => text === twin);
    return best.score >= SAME && second?.score <= best.score - AHEAD ? best.text : null;
  }
  const word = best.text.slice(0, -1) + (i ? 'i' : 'l');
  const other = found.find(({ text }) => text === (word === best.text ? twin : word));
  return word === best.text || (other && other.score > best.score - AHEAD) ? word : null;
}

/**
 * @param {Object} work
 * @param {Map<number, string>} work.texts - What the codes of the font mean.
 * @param {(code: number) => { program?: Object, glyph?: number }} work.about
 * @param {number[][]} work.runs - Codes as they stand on the pages.
 * @returns {(code: number) => string|null}
 */
export function joinedReader({ texts, about, runs = [] }) {
  const glyphs = new Map();
  for (const [code, text] of texts) {
    if (!/^\p{L}$/u.test(text)) continue;
    // Of two glyphs that say `f` the narrow one is the letter alone.
    const { glyph, width = 0 } = about(code);
    if (!(glyphs.get(text)?.width <= width)) glyphs.set(text, { glyph, width });
  }
  return code => {
    const { program, glyph } = about(code);
    if (!program?.contoursOf || glyph === undefined) return null;
    const behind = runs.flatMap(run =>
      run.flatMap((each, at) => (each === code ? [texts.get(run[at + 1]) ?? ''] : []))
    );
    return readJoined({
      program,
      glyphs: new Map([...glyphs].map(([text, own]) => [text, own.glyph])),
      glyph,
      behind
    });
  };
}
