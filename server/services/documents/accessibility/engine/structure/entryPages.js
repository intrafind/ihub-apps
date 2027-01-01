// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Contents whose numbers of pages stand beside the first line of an entry. Where the entry has more
 * lines, the number was read in the middle of its title: `Notice on the election of the 813 state
 * parliament`. It comes last, as in the entries with one line.
 *
 * @module services/documents/accessibility/engine/structure/entryPages
 */
import { last, lineOf } from './glyphs.js';

const FEWEST = 3;
/** In the size of the letters: the gap before the number, and the step to the rest of the entry. */
const GAP = 2;
const STEP = 1.35;
const NEAR = 0.3;

const isText = ({ kind, isTurned, isAskew, lines }) =>
  kind === 'text' && !isTurned && !isAskew && lines?.length > 0;

const isClose = (above, line) => {
  const step = above.base - line.base;
  return step > 0.8 * line.size && step < STEP * line.size;
};

/** The number at the end of a line, apart from its words, or null. */
function numberOf({ drawn, size, turn }) {
  if (turn) return null;
  let at = drawn.length;
  while (at > 0 && /\d/.test(drawn[at - 1].char)) at -= 1;
  const count = drawn.length - at;
  if (!at || !count || count > 4 || drawn[at].u0 - drawn[at - 1].u1 < GAP * size) return null;
  const glyphs = drawn.slice(at);
  return { glyphs, value: Number(glyphs.map(({ char }) => char).join('')), u1: last(glyphs).u1 };
}

/**
 * @param {Object[]} blocks - Those of a page, in reading order. Their lines are changed.
 * @returns {Object[]}
 */
export function pagesBehindEntries(blocks) {
  const numbers = new Map();
  for (const { lines } of blocks.filter(isText)) {
    for (const line of lines) {
      const number = numberOf(line);
      if (number) numbers.set(line, number);
    }
  }
  const all = [...numbers.values()];
  const isContents =
    all.length >= FEWEST &&
    all.every(
      ({ value, u1 }, at) => !at || (value >= all[at - 1].value && Math.abs(u1 - all[0].u1) < 1.5)
    );
  if (!isContents) return blocks;
  const isRest = (above, line, number) => {
    return (
      !line.turn &&
      !numbers.has(line) &&
      isClose(above, line) &&
      Math.abs(line.size - above.size) < 0.05 * line.size &&
      Math.abs(line.u0 - above.u0) < NEAR * line.size &&
      line.u1 < number.glyphs[0].u0
    );
  };
  // Where the next number follows as close, the lines between are the start of its own entry.
  const placed = blocks.filter(isText).flatMap(({ lines }) => lines);
  const endsBefore = line => {
    let at = placed.indexOf(line);
    while (placed[at + 1] && !numbers.has(placed[at + 1]) && isClose(placed[at], placed[at + 1]))
      at += 1;
    return !(placed[at + 1] && numbers.has(placed[at + 1]) && isClose(placed[at], placed[at + 1]));
  };
  const result = [];
  for (const block of blocks) {
    const before = last(result);
    const open = before && isText(before) && isText(block) && openIn(before, numbers);
    if (open && isRest(last(before.lines), block.lines[0], open) && endsBefore(block.lines[0])) {
      before.lines = [...before.lines, ...block.lines];
    } else result.push(block);
  }
  for (const block of result.filter(isText)) {
    for (const [line, number] of numbers) {
      const at = block.lines.indexOf(line);
      if (at < 0) continue;
      let end = at;
      while (block.lines[end + 1] && isRest(block.lines[end], block.lines[end + 1], number))
        end += 1;
      if (end === at || !endsBefore(block.lines[end])) continue;
      const own = new Set(number.glyphs);
      number.glyphs[0].isWord = true;
      block.lines[at] = lineOf(line.glyphs.filter(glyph => !own.has(glyph)));
      block.lines[end] = lineOf([...block.lines[end].glyphs, ...number.glyphs]);
    }
  }
  return result;
}

/** The number of the last entry of a block, when there is one. */
function openIn({ lines }, numbers) {
  const line = lines.findLast(own => numbers.has(own));
  return line ? numbers.get(line) : null;
}
