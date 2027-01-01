// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables whose rows are coloured bands with several lines of text in each column: a place with its
 * address, what it takes and when it is open. Nothing is drawn between the columns, so they look
 * like the columns of a text, and read one after the other the hours lose their place. The bands
 * tell the rows, and where the text begins in all of them the columns.
 *
 * @module services/documents/accessibility/engine/structure/bandRows
 */
import { around, heightOf, last, leastOf, lineOf, median } from './glyphs.js';

const FEWEST_BANDS = 3;
const FEWEST_COLUMNS = 3;
const LOWEST = 20;
const HIGHEST = 300;
const NARROWEST = 200;
/** In so many bands a column must have a text. */
const MOST_BANDS = 0.6;
const MOST_HEAD_LINES = 3;

/** What stands at one height, in pieces with more than the gap of a few words between them. */
function levelsOf(glyphs) {
  const levels = [];
  for (const glyph of [...glyphs].sort((a, b) => b.base - a.base)) {
    const level = last(levels);
    if (level && level.base - glyph.base < 0.35 * glyph.size) level.glyphs.push(glyph);
    else levels.push({ base: glyph.base, size: glyph.size, glyphs: [glyph] });
  }
  for (const level of levels) {
    level.pieces = [];
    for (const glyph of level.glyphs.sort((a, b) => a.u0 - b.u0)) {
      const piece = last(level.pieces);
      if (piece && glyph.u0 - piece.u1 < 0.8 * glyph.size) {
        piece.glyphs.push(glyph);
        piece.u1 = Math.max(piece.u1, glyph.u1);
      } else level.pieces.push({ glyphs: [glyph], u0: glyph.u0, u1: glyph.u1 });
    }
  }
  return levels;
}

/** Filled areas from side to side; a band can be drawn cell by cell. */
function bandsOf(areas) {
  const boxes = areas
    .filter(
      ({ box, isBlank, isLine }) =>
        !isBlank && !isLine && heightOf(box) > LOWEST && heightOf(box) < HIGHEST
    )
    .map(({ box }) => box)
    .sort((a, b) => b[3] - a[3] || a[0] - b[0]);
  const bands = [];
  for (const box of boxes) {
    const before = bands.find(
      other =>
        Math.abs(other[3] - box[3]) < 1 &&
        Math.abs(other[1] - box[1]) < 1 &&
        box[0] - other[2] > -2 &&
        box[0] - other[2] < 2.5
    );
    if (before) before[2] = box[2];
    else bands.push([...box]);
  }
  return bands.filter(box => box[2] - box[0] > NARROWEST).sort((a, b) => b[3] - a[3]);
}

/** Bands of one width under each other. */
function stacksOf(areas) {
  const bands = bandsOf(areas);
  const stacks = [];
  for (const box of bands) {
    const stack = stacks.find(own => {
      const before = last(own);
      const gap = before[1] - box[3];
      return (
        Math.abs(before[0] - box[0]) < 2 && Math.abs(before[2] - box[2]) < 2 && gap > -1 && gap < 25
      );
    });
    // The same area drawn twice is one band.
    const isTwin = stacks.some(own =>
      own.some(other => box.every((at, i) => Math.abs(at - other[i]) < 1))
    );
    if (stack) stack.push(box);
    else if (!isTwin) stacks.push([box]);
  }
  return stacks.filter(({ length }) => length >= FEWEST_BANDS);
}

/** Where the text of a column begins in nearly all bands, and no line goes over it. */
function startsIn(rows) {
  const pieces = rows.flatMap((levels, row) =>
    levels.flatMap(level => level.pieces.map(({ u0, u1 }) => ({ u0, u1, row })))
  );
  const places = [];
  for (const { u0, row } of [...pieces].sort((a, b) => a.u0 - b.u0)) {
    const place = last(places);
    if (place && u0 - place.at < 4) place.rows.add(row);
    else places.push({ at: u0, rows: new Set([row]) });
  }
  return places
    .filter(({ rows: own }) => own.size >= Math.max(2, MOST_BANDS * rows.length))
    .map(({ at }) => at)
    .filter((at, index) => !index || !pieces.some(({ u0, u1 }) => u0 < at - 1 && u1 > at + 1));
}

/**
 * @param {Object[]} glyphs - What stands in no table yet.
 * @param {{ areas: Object[] }} parts
 * @returns {Object[]} Tables, each with the `glyphs` in it.
 */
export function bandTablesOf(glyphs, { areas }) {
  const found = [];
  const readable = glyphs.filter(({ isSpace, turn, form }) => !isSpace && !turn && !form);
  for (const stack of stacksOf(areas)) {
    const [left, , right] = stack[0];
    const isIn = ({ u0, u1 }) => u0 > left - 1 && u1 < right + 1;
    const wide = readable.filter(isIn);
    const rows = stack
      .map(([, low, , high]) => levelsOf(wide.filter(({ base }) => base > low && base < high)))
      .filter(({ length }) => length);
    if (rows.length < FEWEST_BANDS || median(rows.map(({ length }) => length)) < 2) continue;
    const starts = startsIn(rows);
    if (starts.length < FEWEST_COLUMNS) continue;
    const columnOf = ({ u0 }) => Math.max(0, starts.filter(at => at < u0 + 1.5).length - 1);
    const size = median(rows.flat().map(level => level.size));
    const top = rows[0][0].base;
    // The names of the columns stand above the first band, or are in it.
    const head = [];
    const above = levelsOf(wide.filter(({ base }) => base > stack[0][3] - 1)).reverse();
    for (const level of above.slice(0, MOST_HEAD_LINES)) {
      const before = last(head);
      const step = level.base - (before?.base ?? top);
      const isFit = level.pieces.every(
        piece =>
          Math.abs(piece.u0 - starts[columnOf(piece)]) < 4 &&
          piece.u1 < (starts[columnOf(piece) + 1] ?? right + 1)
      );
      if (!isFit || step > (before ? 1.5 : 4) * level.size || level.size > 1.4 * size) break;
      head.push(level);
    }
    const named = new Set(head.flatMap(({ pieces }) => pieces.map(columnOf)));
    const hasHead = named.size >= 0.7 * starts.length;
    const all = hasHead ? [head.reverse(), ...rows] : rows;
    const cells = all.flatMap((levels, row) =>
      starts.map((_, column) => ({
        row,
        column,
        rowSpan: 1,
        colSpan: 1,
        lines: levels.flatMap(({ pieces }) => {
          const own = pieces.filter(piece => columnOf(piece) === column);
          return own.length ? [lineOf(own.flatMap(piece => piece.glyphs))] : [];
        })
      }))
    );
    // Each band has its name, and something in most of the other columns.
    const filled = column =>
      cells
        .filter(cell => cell.column === column && cell.row >= all.length - rows.length)
        .filter(({ lines }) => lines.length).length;
    if (filled(0) < rows.length) continue;
    if (!starts.every((_, column) => filled(column) >= MOST_BANDS * rows.length)) continue;
    const own = all.flat().flatMap(level => level.glyphs);
    found.push({
      kind: 'table',
      box: around([
        ...stack,
        ...cells.flatMap(({ lines }) => lines).map(({ u0, v0, u1, v1 }) => [u0, v0, u1, v1])
      ]),
      cells,
      rows: all.length,
      columns: starts.length,
      ...(hasHead ? { headRows: 1 } : {}),
      isDrawn: false,
      order: leastOf(own.map(({ order }) => order)),
      glyphs: own
    });
  }
  return found;
}
