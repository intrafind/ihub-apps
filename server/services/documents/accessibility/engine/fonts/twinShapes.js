// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reads the letters of a font that does not say what its glyphs mean, by
 * laying them over a free font of the same design.
 *
 * Arial and Arimo have the same widths and nearly the same outlines, so the
 * right letter covers its twin almost completely. A glyph that fits no letter
 * well, or two letters equally well, stays unknown.
 *
 * @module services/documents/accessibility/engine/fonts/twinShapes
 */
import { charactersOf } from './trueTypeRepair.js';
import { Sfnt, isTrueType } from './sfnt.js';
import { Type1 } from './type1.js';
import { Cff } from './cff.js';
import { ENCODINGS, textOfName } from './glyphNames.js';

/** The grid covers the em square and what sticks out of it. */
const CELLS = 72;
const STEP = 1.5 / CELLS;
const LEFT = -0.2;
const BOTTOM = -0.35;
const CURVE_STEPS = 6;
const WIDTH_GAP = 6;
/** From here on a letter fits, when it fits this much better than the next one. */
const FITS = [
  [0.85, 0.015],
  [0.77, 0.03],
  [0.6, 0.1]
];
/** How much better a rare letter must fit to throw doubt on a usual one. */
const DOUBT = 0.03;
/** How far apart the width of a picture and that of its free version may be. */
const SYMBOL_GAP = 15;

/** A contour as short straight lines, in parts of the em. */
export function linesOf(contour, unitsPerEm) {
  const points = [];
  contour.forEach((point, index) => {
    const next = contour[(index + 1) % contour.length];
    points.push(point);
    if (!point.on && !next.on) {
      points.push({ x: (point.x + next.x) / 2, y: (point.y + next.y) / 2, on: true });
    }
  });
  const start = points.findIndex(({ on }) => on);
  if (start < 0) return [];
  const turned = [...points.slice(start), ...points.slice(0, start + 1)];
  const line = [];
  for (let index = 0; index < turned.length; index += 1) {
    const point = turned[index];
    if (point.on) {
      line.push([point.x / unitsPerEm, point.y / unitsPerEm]);
      continue;
    }
    const [from, to] = [turned[index - 1], turned[index + 1]];
    for (let step = 1; step < CURVE_STEPS; step += 1) {
      const part = step / CURVE_STEPS;
      const rest = 1 - part;
      const at = key =>
        (rest * rest * from[key] + 2 * rest * part * point[key] + part * part * to[key]) /
        unitsPerEm;
      line.push([at('x'), at('y')]);
    }
  }
  return line;
}

/**
 * Which cells of a grid an outline covers.
 *
 * @param {Array<Array<[number, number]>>} lines - Contours as straight lines.
 * @param {{ size: number, left: number, bottom: number, across: number, up: number }} grid - The
 *   number of cells on each side, where the grid begins, and how wide and high one cell is.
 * @returns {{ cells: Uint8Array, area: number }}
 */
export function cellsOf(lines, { size, left, bottom, across, up }) {
  const crossings = Array.from({ length: size }, () => []);
  for (const line of lines) {
    for (let index = 1; index < line.length; index += 1) {
      const [[x1, y1], [x2, y2]] = [line[index - 1], line[index]];
      if (y1 === y2) continue;
      const [low, high] = y1 < y2 ? [y1, y2] : [y2, y1];
      const last = Math.min(size - 1, Math.ceil((high - bottom) / up));
      for (let row = Math.max(0, Math.floor((low - bottom) / up) - 1); row <= last; row += 1) {
        const y = bottom + (row + 0.5) * up;
        if (y1 <= y === y2 <= y) continue;
        crossings[row].push([x1 + ((y - y1) / (y2 - y1)) * (x2 - x1), y1 <= y ? 1 : -1]);
      }
    }
  }
  const cells = new Uint8Array(size * size);
  let area = 0;
  crossings.forEach((found, row) => {
    if (!found.length) return;
    found.sort(([a], [b]) => a - b);
    let winding = 0;
    let at = 0;
    for (let column = 0; column < size; column += 1) {
      const x = left + (column + 0.5) * across;
      while (at < found.length && found[at][0] <= x) {
        winding += found[at][1];
        at += 1;
      }
      if (winding) {
        cells[row * size + column] = 1;
        area += 1;
      }
    }
  });
  return { cells, area };
}

/** Cells as bits, 32 in a number: every glyph is compared with every letter. */
export function bitsOf(cells) {
  const bits = new Int32Array(Math.ceil(cells.length / 32));
  for (let index = 0; index < cells.length; index += 1) {
    if (cells[index]) bits[index >> 5] |= 1 << (index & 31);
  }
  return bits;
}

/** The bits with the one before (`-1`) or behind (`1`) each at its place. */
export const besideOf = (bits, side) =>
  side < 0
    ? bits.map((own, at) => (own << 1) | (bits[at - 1] >>> 31))
    : bits.map((own, at) => (own >>> 1) | (bits[at + 1] << 31));

/** How many bits are set in both. */
export function inBoth(a, b) {
  let both = 0;
  for (let index = 0; index < a.length; index += 1) {
    let bits = a[index] & b[index];
    bits -= (bits >>> 1) & 0x55555555;
    bits = (bits & 0x33333333) + ((bits >>> 2) & 0x33333333);
    both += Math.imul((bits + (bits >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
  }
  return both;
}

/** Which cells of the em square the glyph covers. */
function coverOf(font, glyph) {
  const lines = font.contoursOf(glyph).map(contour => linesOf(contour, font.unitsPerEm));
  const grid = { size: CELLS, left: LEFT, bottom: BOTTOM, across: STEP, up: STEP };
  const { cells, area } = cellsOf(lines, grid);
  const bits = bitsOf(cells);
  // The first and the last two cells have no neighbor to be shifted to.
  const inner = bits.slice();
  inner[0] &= ~3;
  inner[inner.length - 1] &= 0x3fffffff;
  return { area, bits: inner, shifted: [bits, besideOf(bits, -1), besideOf(bits, 1)] };
}

/** The part of both glyphs together that both cover. A stem may stand one cell beside its twin. */
const overlap = (a, b) =>
  Math.max(
    ...b.shifted.map(bits => {
      const both = inBoth(a.bits, bits);
      return both / (a.area + b.area - both || 1);
    })
  );

/** Letters that differ in one small stroke, and how much better one must fit. */
const ALIKE = { I: 'l', l: 'I', O: 'Q', Q: 'O', '\ufb01': '\ufb02', '\ufb02': '\ufb01' };
const ALIKE_LEAD = 0.15;

/** What German and English texts are made of. Other letters only look like these. */
export const USUAL = new Set([
  ...Array.from({ length: 94 }, (_, index) => String.fromCodePoint(33 + index)),
  ...'\u00c4\u00d6\u00dc\u00e4\u00f6\u00fc\u00df\u00a7\u00b0\u00b2\u00b3\u00a9\u00b7\u00e9\u00e8',
  ...'\u2013\u2014\u2018\u2019\u201c\u201d\u201e\u2022\u2026\u20ac\ufb01\ufb02'
]);

export class Twin {
  constructor(bytes) {
    this.font = isTrueType(bytes) ? new Sfnt(bytes) : null;
    this.covers = new Map();
    if (this.font) {
      this.letters = [...charactersOf(this.font)].map(([glyph, text]) => ({
        glyph,
        text,
        width: this.font.widthOf(glyph)
      }));
    } else this.pictures = bytes[0] === 1 ? new Cff(bytes) : new Type1(bytes);
  }

  #coverOf(glyph) {
    if (!this.covers.has(glyph)) this.covers.set(glyph, coverOf(this.font, glyph));
    return this.covers.get(glyph);
  }

  /** @returns {string|null} The letter whose twin covers the glyph, when only one does. */
  textOf(program, glyph, width) {
    if (!this.font) return null;
    const cover = coverOf(program, glyph);
    if (!cover.area) return null;
    let rare = 0;
    const found = [];
    for (const letter of this.letters) {
      if (Math.abs(letter.width - width) > WIDTH_GAP) continue;
      const score = overlap(cover, this.#coverOf(letter.glyph));
      if (USUAL.has(letter.text)) found.push({ text: letter.text, score });
      else rare = Math.max(rare, score);
    }
    const [best, next] = found.sort((a, b) => b.score - a.score);
    if (!best || rare > best.score + DOUBT) return null;
    const lead = best.score - (next?.score ?? 0);
    // One stroke more or less is all that tells these two apart, and versions of a font differ there.
    const other = found.find(({ text }) => text === ALIKE[best.text]);
    if (other && best.score - other.score < ALIKE_LEAD) return null;
    return FITS.some(([score, needed]) => best.score >= score && lead >= needed) ? best.text : null;
  }

  /** @returns {boolean} Whether a letter of this design has the width. */
  isAsWide(text, width) {
    return this.letters.some(
      letter => letter.text === text && Math.abs(letter.width - width) <= WIDTH_GAP
    );
  }

  /** @returns {number} How much better one letter covers the glyph than another one. */
  leadOf(program, glyph, text, other) {
    const cover = coverOf(program, glyph);
    const scoreOf = wanted => {
      const letter = this.letters.find(each => each.text === wanted);
      return letter ? overlap(cover, this.#coverOf(letter.glyph)) : 0;
    };
    return scoreOf(text) - scoreOf(other);
  }

  /**
   * The Symbol font of Windows has its glyphs in the order of their codes. A
   * file that keeps their numbers tells the character that way.
   */
  pictureOf(glyph, width) {
    if (!this.pictures) return null;
    const code = glyph <= 97 ? glyph + 29 : glyph - 98 + 0xa1;
    const glyphName = ENCODINGS.SymbolEncoding[code];
    const place = glyphName ? this.pictures.glyphOfName(glyphName) : -1;
    if (place <= 0 || Math.abs(this.pictures.widthOf(place) - width) > SYMBOL_GAP) return null;
    return textOfName(glyphName);
  }
}
