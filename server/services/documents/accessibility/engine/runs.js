// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Rows and pieces: letters, lines and boxes that belong together by where they stand.
 *
 * @module services/documents/accessibility/engine/runs
 */

/** Items in runs: each joins the last run where `goesOn(run, item)` says so, or begins the next. */
export function inRuns(items, goesOn) {
  const runs = [];
  for (const item of items) {
    const run = runs.at(-1);
    if (run && goesOn(run, item)) run.push(item);
    else runs.push([item]);
  }
  return runs;
}

/** Items in groups: each joins the first group where `belongs(group, item)` says so, or begins one. */
export function inGroups(items, belongs) {
  const groups = [];
  for (const item of items) {
    const group = groups.find(own => belongs(own, item));
    if (group) group.push(item);
    else groups.push([item]);
  }
  return groups;
}

/**
 * Items that stand level, from the top.
 *
 * @param {Object[]} items
 * @param {number} room - How far down from the first of a level, in its own size.
 * @param {Function} [textOf] - The `{ base, size }` of an item.
 */
export const levelsOf = (items, room, textOf = item => item) =>
  inRuns(
    [...items].sort((a, b) => textOf(b).base - textOf(a).base),
    ([first], item) => textOf(first).base - textOf(item).base < room * textOf(item).size
  );

export const fromLeft = items => [...items].sort((a, b) => a.u0 - b.u0);

/**
 * The letters of a line from left to right, cut where a gap is wider than this share of their size,
 * or of the size of the line.
 */
export const piecesOf = (glyphs, gap, line = null) =>
  inRuns(
    fromLeft(glyphs),
    (piece, glyph) => glyph.u0 - piece.at(-1).u1 < gap * (line || glyph).size
  );

/** Stretches `[from, to]` as one where they touch or leave less than `room` between them. */
export function joinedSpans(spans, room = 0) {
  const joined = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const span = joined.at(-1);
    if (span && from <= span[1] + room) span[1] = Math.max(span[1], to);
    else joined.push([from, to]);
  }
  return joined;
}
