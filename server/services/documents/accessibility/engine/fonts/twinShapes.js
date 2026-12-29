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
function linesOf(contour, unitsPerEm) {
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

/** Which cells of the grid the glyph covers. */
function coverOf(font, glyph) {
  const cells = new Uint8Array(CELLS * CELLS);
  const lines = font.contoursOf(glyph).map(contour => linesOf(contour, font.unitsPerEm));
  let area = 0;
  for (let row = 0; row < CELLS; row += 1) {
    const y = BOTTOM + (row + 0.5) * STEP;
    const crossings = [];
    for (const line of lines) {
      for (let index = 1; index < line.length; index += 1) {
        const [[x1, y1], [x2, y2]] = [line[index - 1], line[index]];
        if (y1 <= y === y2 <= y) continue;
        crossings.push([x1 + ((y - y1) / (y2 - y1)) * (x2 - x1), y1 <= y ? 1 : -1]);
      }
    }
    crossings.sort(([a], [b]) => a - b);
    let winding = 0;
    let at = 0;
    for (let column = 0; column < CELLS; column += 1) {
      const x = LEFT + (column + 0.5) * STEP;
      while (at < crossings.length && crossings[at][0] <= x) {
        winding += crossings[at][1];
        at += 1;
      }
      if (winding) {
        cells[row * CELLS + column] = 1;
        area += 1;
      }
    }
  }
  return { cells, area };
}

function overlapAt(a, b, shift) {
  let both = 0;
  const last = a.cells.length - 2;
  for (let index = 2; index < last; index += 1) both += a.cells[index] & b.cells[index + shift];
  return both / (a.area + b.area - both || 1);
}

/** The part of both glyphs together that both cover. A stem may stand one cell beside its twin. */
const overlap = (a, b) => Math.max(...[0, -1, 1].map(shift => overlapAt(a, b, shift)));

/** What German and English texts are made of. Other letters only look like these. */
const USUAL = new Set([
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
    return FITS.some(([score, needed]) => best.score >= score && lead >= needed) ? best.text : null;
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
