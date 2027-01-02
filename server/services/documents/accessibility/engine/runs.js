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

/** Joins things by their number; `groups` are the items of each, in their order. */
export function joiner(count) {
  const parent = Array.from({ length: count }, (_, at) => at);
  const find = at => {
    while (parent[at] !== at) at = parent[at] = parent[parent[at]];
    return at;
  };
  return {
    find,
    join: (one, other) => (parent[find(one)] = find(other)),
    groups: items => [...Map.groupBy(items, (_, at) => find(at)).values()]
  };
}

/** Groups of boxes that touch or nearly touch each other. */
export function clustersOf(items, room, { limit = 6000, joins = () => true } = {}) {
  const { join, groups } = joiner(items.length);
  const order = items.map((_, index) => index).sort((a, b) => items[a].box[0] - items[b].box[0]);
  // What is still open to the right; a page full of tiny strokes is cut short, not looked at for minutes.
  const open = [];
  let work = 0;
  for (const index of order) {
    const { box } = items[index];
    let kept = 0;
    for (const other of open) {
      if (items[other].box[2] + room >= box[0]) open[kept++] = other;
    }
    open.length = kept;
    work += open.length;
    for (const other of open) {
      const low = items[other].box;
      if (low[3] + room >= box[1] && low[1] - room <= box[3] && joins(box, low)) {
        join(index, other);
      }
    }
    open.push(index);
    if (work > limit * 1000) break;
  }
  return groups(items);
}
