// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Two people who sign side by side, each with an office below the name. Read line by line the
 * offices run into each other: `Chairman of the Managing director` above `assembly`.
 *
 * @module services/documents/accessibility/engine/structure/signatures
 */
import { linesOf } from './glyphs.js';

/** In the size of the letters: the room between both, and the step to the next line. */
const APART = 4;
const GAP = 1.5;
const STEP = 1.9;
const LONGEST = 45;
const MOST_LINES = 4;
/** `Ann Miller`, `gez. Dr. Hans-Peter Maier`, `(Ann Miller)`. */
const NAME =
  /^\(?(?:(?:gez|Dr|Prof|Dipl|Ing|med|jur|rer|nat|h|c)\.[\s-]?)*\p{Lu}[\p{L}'-]+(?:\s(?:von|van|de|der|zu))*(?:\s\p{Lu}(?:\.|[\p{L}'-]+)){1,3}\)?$/u;

const isText = block =>
  block?.kind === 'text' &&
  !block.mark &&
  !block.isTurned &&
  !block.isAskew &&
  block.lines?.every(({ turn }) => !turn);

function partsOf({ glyphs, size }) {
  const parts = [];
  for (const glyph of glyphs) {
    const part = parts.at(-1);
    if (part && (glyph.isSpace || glyph.u0 - part.u1 < GAP * size)) {
      part.glyphs.push(glyph);
      if (!glyph.isSpace) part.u1 = glyph.u1;
    } else if (!glyph.isSpace) parts.push({ u0: glyph.u0, u1: glyph.u1, glyphs: [glyph] });
  }
  for (const part of parts) part.text = linesOf(part.glyphs).lines[0]?.text.trim() || '';
  return parts;
}

const isOver = (one, other) => one.u0 < other.u1 && one.u1 > other.u0;

/** The lines of a block by person, or null when they do not fit below both. */
function sidesOf(lines, people) {
  const sides = [[], []];
  for (const line of lines) {
    const parts = partsOf(line);
    if (parts.length > 2) return null;
    for (const part of parts) {
      const under = people.map(person => isOver(part, person));
      if (under[0] === under[1] || part.text.length > LONGEST || /\d/.test(part.text)) return null;
      sides[under[0] ? 0 : 1].push(...part.glyphs);
    }
  }
  return sides;
}

/**
 * @param {Object[]} blocks - Those of a page, in reading order.
 * @returns {Object[]} The same with one person after the other.
 */
export function partSignatures(blocks) {
  const result = [];
  for (let at = 0; at < blocks.length; at += 1) {
    const block = blocks[at];
    const people = isText(block) ? partsOf(block.lines[0]) : [];
    const { size } = people.length ? block.lines[0] : {};
    const isPair =
      people.length === 2 &&
      people[1].u0 - people[0].u1 > APART * size &&
      people.every(({ text }) => text.length < LONGEST && NAME.test(text));
    if (!isPair) {
      result.push(block);
      continue;
    }
    const sides = people.map(({ glyphs }) => [...glyphs]);
    let [end, count] = [at, 0];
    let { base } = block.lines[0];
    while (end < blocks.length && isText(blocks[end])) {
      const lines = end === at ? block.lines.slice(1) : blocks[end].lines;
      const isNear = lines.every(line => {
        const step = base - line.base;
        if (step <= 0 || step > STEP * size) return false;
        base = line.base;
        return true;
      });
      const more = isNear && count + lines.length < MOST_LINES ? sidesOf(lines, people) : null;
      if (!more) break;
      more.forEach((glyphs, side) => sides[side].push(...glyphs));
      count += lines.length;
      end += 1;
    }
    if (!count || end === at) {
      result.push(block);
      continue;
    }
    for (const glyphs of sides)
      result.push({ ...block, lines: linesOf(glyphs).lines, isSignature: true });
    at = end - 1;
  }
  return result;
}
