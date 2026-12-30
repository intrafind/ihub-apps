// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Notes in the margin that stand so close to the text that a line of a note and
 * the line of the text beside it look like one line. What tells them apart is
 * the straight edge: the text starts at one place on every line, and no word
 * goes through the gap before it.
 */

import { last, leastOf, median, mostOf } from './glyphs.js';

/** Fewer lines of text or of notes are not enough to see an edge. */
const FEWEST_LINES = 8;
const FEWEST_NOTES = 3;

/** The places at which many words start or end, the most frequent first. */
function edgesOf(words, side) {
  const counts = new Map();
  for (const word of words) {
    const at = Math.round(word[side]);
    counts.set(at, (counts.get(at) || 0) + 1);
  }
  return [...counts]
    .filter(([, count]) => count >= FEWEST_LINES)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([at]) => at);
}

/** Words by the line they stand in. */
function rowsOf(words) {
  const rows = [];
  for (const word of [...words].sort((a, b) => b.base - a.base)) {
    const row = last(rows);
    if (row && row.base - word.base < 0.15 * word.size) row.words.push(word);
    else rows.push({ base: word.base, words: [word] });
  }
  for (const row of rows) row.words.sort((a, b) => a.u0 - b.u0);
  return rows;
}

/**
 * @param {Object[]} rows - From `rowsOf`.
 * @param {number} edge - Where the text starts (or ends, when the notes stand on the right).
 * @param {boolean} isRight - Whether the notes stand on the right.
 * @returns {Object|null} The gap as an upright line, with its sides.
 */
function gapAt(rows, edge, isRight) {
  const text = [];
  const notes = [];
  const crossing = [];
  for (const { base, words } of rows) {
    const { size } = words[0];
    const isInText = isRight ? ({ u1 }) => u1 < edge + 1.5 : ({ u0 }) => u0 > edge - 1.5;
    const own = words.filter(isInText);
    const others = words.filter(word => !isInText(word));
    const isApart = isRight
      ? ({ u0 }) => u0 > edge + 0.4 * size
      : ({ u1 }) => u1 < edge - 0.4 * size;
    if (!others.every(isApart)) {
      crossing.push(base);
      continue;
    }
    const span = part => ({ base, size: part[0].size, u0: part[0].u0, u1: last(part).u1, part });
    if (own.length) text.push(span(own));
    if (others.length) notes.push(span(others));
  }
  const isAtEdge = isRight
    ? ({ u1 }) => Math.abs(u1 - edge) < 1.5
    : ({ u0 }) => Math.abs(u0 - edge) < 1.5;
  if (text.filter(isAtEdge).length < FEWEST_LINES) return null;
  const size = median(text.map(line => line.size));
  const wide = median(text.map(({ u0, u1 }) => u1 - u0));
  const isWord = ({ glyphs }) => /\p{L}{3}/u.test(glyphs.map(({ char }) => char).join(''));
  const isNote = ({ u0, u1, part }) => u1 - u0 < 0.45 * wide && part.some(isWord);
  if (wide < 20 * size || notes.length < FEWEST_NOTES) return null;
  // Numbers and signs before the lines of a list are no notes, nor are names beside each line.
  if (notes.filter(isNote).length < 0.8 * notes.length || notes.length > 0.75 * text.length)
    return null;
  const near = isRight ? 'u0' : 'u1';
  const far = isRight ? 'u1' : 'u0';
  const isStraight = side => {
    const middle = median(notes.map(note => note[side]));
    return notes.filter(note => Math.abs(note[side] - middle) < 1.5).length > 0.8 * notes.length;
  };
  if (!isStraight(near) && !isStraight(far)) return null;
  const side = isRight ? leastOf(notes.map(({ u0 }) => u0)) : mostOf(notes.map(({ u1 }) => u1));
  // Farther away they are a column like any other.
  if (Math.abs(edge - side) > 1.2 * size + 1) return null;
  // The notes from one line that goes through the gap to the next.
  const top = notes[0].base + 2 * size;
  const low = last(notes).base - 2 * size;
  const ends = [top, ...crossing.filter(base => base < top && base > low), low];
  return ends.slice(1).flatMap((end, at) => {
    const v1 = at ? ends[at] - 0.3 * size : top;
    const v0 = at < ends.length - 2 ? end + size : low;
    const isHere = ({ base }) => base < v1 && base > v0;
    return notes.some(isHere)
      ? [{ u: (side + edge) / 2, v0, v1, gap: isRight ? [edge, side] : [side, edge], isRight }]
      : [];
  });
}

/**
 * @param {Object[]} words - `{ u0, u1, base, size, glyphs }`, all level.
 * @returns {Object[]} Upright lines between the text and the notes beside it.
 */
export function marginsOf(words) {
  if (words.length < 40) return [];
  const rows = rowsOf(words);
  for (const [isRight, side] of [
    [false, 'u0'],
    [true, 'u1']
  ]) {
    for (const edge of edgesOf(words, side)) {
      const found = gapAt(rows, edge, isRight);
      if (found?.length) return found;
    }
  }
  return [];
}
