// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Says how much a glyph looks like a letter, also in a font of another design.
 *
 * Both are stretched to the same box and laid over each other. Where the box
 * stands on the line, and how wide it is, counts as well: that tells `o` from
 * `O` and a comma from an apostrophe. Alone this is right for nine letters out
 * of ten, which is too little to read a text by. It is enough to test whether
 * the codes of a font mean what somebody thinks they mean.
 *
 * @module services/documents/accessibility/engine/fonts/likeness
 */
import { USUAL, cellsOf, linesOf } from './twinShapes.js';

const CELLS = 40;
/** What a difference in height costs, for each em, and one in width, for each factor e. */
const COSTS = { height: 1.5, width: 0.25 };
/** Pictures of different fonts have different sizes. */
export const PICTURE_COSTS = { height: 0.3, width: 0.1 };

/** Two letters in one glyph have a character of their own in a font. */
const JOINED = { ff: '\ufb00', fi: '\ufb01', fl: '\ufb02', ffi: '\ufb03', ffl: '\ufb04' };

/** A glyph as cells of its own box, or null when it draws nothing. */
export function boxedShape(font, glyph) {
  const lines = font.contoursOf(glyph).map(contour => linesOf(contour, font.unitsPerEm));
  let [left, right, bottom, top] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const line of lines) {
    for (const [x, y] of line) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      bottom = Math.min(bottom, y);
      top = Math.max(top, y);
    }
  }
  if (!(right > left && top > bottom)) return null;
  const [width, height] = [right - left, top - bottom];
  const grid = { size: CELLS, left, bottom, across: width / CELLS, up: height / CELLS };
  return { ...cellsOf(lines, grid), bottom, top, width };
}

/** 1 for the same shape in the same place, and less for everything else. */
function likeness(a, b, costs) {
  let both = 0;
  for (let index = 0; index < a.cells.length; index += 1) both += a.cells[index] & b.cells[index];
  return (
    both / (a.area + b.area - both || 1) -
    costs.height * (Math.abs(a.bottom - b.bottom) + Math.abs(a.top - b.top)) -
    costs.width * Math.abs(Math.log(a.width / b.width))
  );
}

export class Judge {
  /**
   * @param {import('./sfnt.js').Sfnt} font - Says how letters look.
   * @param {Iterable<string>} [letters] - What a glyph may be.
   * @param {{ height: number, width: number }} [costs]
   */
  constructor(font, letters = USUAL, costs = COSTS) {
    this.font = font;
    this.costs = costs;
    this.letters = [...letters];
    this.shapes = new Map();
  }

  #shapeOf(text) {
    if (!this.shapes.has(text)) {
      const letter = JOINED[text] ?? text;
      const glyph = [...letter].length === 1 ? this.font.unicode?.get(letter.codePointAt(0)) : 0;
      this.shapes.set(text, glyph ? boxedShape(this.font, glyph) : null);
    }
    return this.shapes.get(text);
  }

  /** @returns {Array<{ text: string, score: number }>} The letters a shape looks like, best first. */
  ranking(shape) {
    const found = [];
    for (const text of this.letters) {
      const own = this.#shapeOf(text);
      if (own) found.push({ text, score: likeness(shape, own, this.costs) });
    }
    return found.sort((a, b) => b.score - a.score);
  }

  /** @returns {number|null} How well a letter fits. Null when the font does not have it. */
  scoreOf(shape, text) {
    const own = this.#shapeOf(text);
    return own ? likeness(shape, own, this.costs) : null;
  }

  /** @returns {number} How alike two letters are in their own boxes, whatever their size. */
  between(text, other) {
    const [a, b] = [this.#shapeOf(text), this.#shapeOf(other)];
    return a && b ? likeness(a, b, { height: 0, width: 0 }) : 0;
  }
}
