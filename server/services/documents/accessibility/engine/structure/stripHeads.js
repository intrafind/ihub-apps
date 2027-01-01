// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables whose column names stand in a strip of coloured shapes above them: arrows that point to
 * the next one, or steps that get higher. The shapes are no picture and no table of their own.
 * Each one names what stands below it.
 *
 * @module services/documents/accessibility/engine/structure/stripHeads
 */
import { around, last, leastOf, linesOf, median, mostOf } from './glyphs.js';
import { isNumeric } from './textTable.js';

const FEWEST = 3;
const MOST_SHAPES = 3000;
const LONGEST_NAME = 48;
/** The first row is so near below the strip, in heights of its letters. */
const NEAR = 3.5;
/** Points right of the strip: what begins there is a column without a name, and no table ends. */
const BESIDE = 30;

const isShown = ({ isBlank, isLine, isFilled, color }) =>
  !isBlank && !isLine && isFilled !== false && color && !color.every(value => value > 246);
const middleOf = ({ u0, u1 }) => (u0 + u1) / 2;
const boxOf = lines => around(lines.map(({ u0, v0, u1, v1 }) => [u0, v0, u1, v1]));
const isPlain = ({ turn, form }) => !turn && !form;

/** Shapes beside each other on one line, or all of one height: at least three. */
function chainsOf(shapes) {
  const chains = [];
  for (const shape of shapes) {
    const { box } = shape;
    const chain = chains.find(own => {
      const { box: before } = last(own);
      const gap = box[0] - before[2];
      const most = 0.35 * Math.min(box[2] - box[0], before[2] - before[0]);
      return Math.abs(box[1] - before[1]) < 1.5 && gap > -most && gap < most;
    });
    if (chain) chain.push(shape);
    else chains.push([shape]);
  }
  return chains.filter(chain => chain.length >= FEWEST);
}

/** The words in each shape of a strip, or null when they are no names of columns. */
function namesIn(chain, glyphs) {
  const names = chain.map(({ box }, at) => {
    // The point of an arrow reaches into the next one.
    const from = at ? (box[0] + Math.min(box[0], chain[at - 1].box[2])) / 2 : box[0];
    const to = chain[at + 1] ? Math.max(box[2] - 1, chain[at + 1].box[0]) : box[2];
    return glyphs.filter(
      glyph =>
        isPlain(glyph) &&
        glyph.u0 > from - 1 &&
        glyph.u1 < to + 1 &&
        glyph.base > box[1] &&
        glyph.base < box[3]
    );
  });
  const texts = names.map(own => own.map(({ char }) => char).join(''));
  const isName = text =>
    text.length < LONGEST_NAME && (/\p{L}{2}/u.test(text) || /^\s*(?:19|20)\d\d\s*$/.test(text));
  return texts.every(isName) ? names : null;
}

/** The levels of text below a strip, from the top, each parted into the columns of the strip. */
function rowsBelow(chain, glyphs, walls) {
  const low = chain[0].box[1];
  const first = chain[0].box[0];
  const end = last(chain).box[2];
  const edges = chain.slice(1).map(({ box }, at) => (chain[at].box[2] + box[0]) / 2);
  const bottom = low - 800;
  const own = glyphs.filter(
    glyph => isPlain(glyph) && glyph.base < low && glyph.base > bottom && glyph.u0 < end + BESIDE
  );
  const parted = edges.map(u => ({ u, v0: bottom, v1: low }));
  const { lines } = linesOf(own, [...walls, ...parted]);
  lines.sort((a, b) => b.base - a.base || a.u0 - b.u0);
  const columnOf = line => {
    const middle = middleOf(line);
    if (line.u1 < first + 4) return 0;
    const at = 1 + edges.findLastIndex(edge => middle > edge) + 1;
    const [from, to] = [edges[at - 2] ?? first, edges[at - 1] ?? end];
    return line.u0 > from - 5 && line.u1 < to + 5 ? at : -1;
  };
  const levels = [];
  for (const line of lines) {
    const level = last(levels);
    if (level && level.base - line.base < 0.4 * level.size) level.lines.push(line);
    else levels.push({ base: line.base, size: line.size, lines: [line] });
  }
  const rows = [];
  let above = low;
  for (const { base, size, lines: texts } of levels) {
    if (above - base > NEAR * size) break;
    const places = texts.map(columnOf);
    const values = texts.filter((_, at) => places[at] > 0);
    const numbers = values.filter(({ text }) => isNumeric(text)).length;
    const isName = !values.length && texts.length === 1 && texts[0].text.length < 80;
    const isRow =
      values.length >= Math.max(2, 0.6 * chain.length) &&
      numbers >= 0.5 * values.length &&
      new Set(places.filter(at => at > 0)).size === values.length;
    if (places.includes(-1) || !(isRow || isName)) break;
    rows.push({ base, size, isName, texts, places });
    above = base;
  }
  while (last(rows)?.isName) rows.pop();
  return rows;
}

/** A name on two lines: the line without values belongs to the row it stands closer to. */
function joinNames(rows) {
  const joined = [];
  for (const [at, row] of rows.entries()) {
    const before = last(joined);
    const up = at ? rows[at - 1].base - row.base : Infinity;
    const down = rows[at + 1] ? row.base - rows[at + 1].base : Infinity;
    if (row.isName && before?.places.includes(0) && up < 1.45 * row.size && up < 0.9 * down) {
      before.texts.push(...row.texts);
      before.places.push(...row.places);
    } else joined.push({ ...row, texts: [...row.texts], places: [...row.places] });
  }
  return joined;
}

/**
 * Strips of shapes that name the columns of what stands below them.
 *
 * @param {Object[]} glyphs
 * @param {{ areas: Object[], drawn: Object[] }} parts - The shapes of the page.
 * @param {Object[]} walls
 * @returns {{ box: number[], shapes: Object[], names: Object[][], rows: Object[] }[]}
 */
export function stripsOverTables(glyphs, { areas, drawn }, walls) {
  const shapes = [...areas, ...drawn].filter(shape => {
    const [u0, v0, u1, v1] = shape.box;
    const [wide, high] = [u1 - u0, v1 - v0];
    return isShown(shape) && wide > 24 && wide < 220 && high > 9 && high < 130;
  });
  if (shapes.length < FEWEST || shapes.length > MOST_SHAPES) return [];
  shapes.sort((a, b) => a.box[0] - b.box[0]);
  return chainsOf(shapes).flatMap(chain => {
    const names = namesIn(chain, glyphs);
    if (!names) return [];
    const rows = joinNames(rowsBelow(chain, glyphs, walls));
    if (rows.filter(({ isName }) => !isName).length < 2) return [];
    return [{ box: around(chain.map(({ box }) => box)), shapes: chain, names, rows }];
  });
}

/** Whether all shapes end on one level, as arrows do and steps do not. */
const isLevel = ({ shapes }) => {
  const tops = shapes.map(({ box }) => box[3]);
  return mostOf(tops) - leastOf(tops) < 2;
};

/** Whether names of the rows stand left of the strip, where none of its shapes is. */
const hasRowNames = ({ rows }) => rows.some(({ places }) => places.includes(0));

/**
 * Whether a grid is made of nothing but the shapes of a strip. What lines make of steps are
 * columns that nobody sees, and what they make of bars leaves the names of the rows outside.
 */
export const isOnlyStrip = (box, strips) =>
  strips.some(
    strip =>
      (!isLevel(strip) || hasRowNames(strip)) &&
      box[1] > strip.box[1] - 3 &&
      box[0] > strip.box[0] - 3 &&
      box[2] < strip.box[2] + 3
  );

/**
 * Put the names of a strip over a table that lines have made.
 *
 * @returns {Object[]} The glyphs that are in the table now.
 */
export function addStrip(table, { box, shapes, names }) {
  const top = table.cells.filter(({ row }) => !row);
  const size = median(names.flat().map(glyph => glyph.size)) || 10;
  const gap = box[1] - table.box[3];
  if (gap < -3 || gap > 2.5 * size || top.some(({ colSpan, box: own }) => colSpan > 1 || !own))
    return [];
  const columns = shapes.map(({ box: [from, , to] }) => {
    const over = top.filter(({ box: own }) => {
      const shared = Math.min(own[2], to) - Math.max(own[0], from);
      return shared > 0.6 * Math.min(own[2] - own[0], to - from);
    });
    return over.length === 1 ? over[0].column : -1;
  });
  if (columns.includes(-1) || new Set(columns).size < columns.length) return [];
  if (columns.length < table.columns - 1) return [];
  const added = Array.from({ length: table.columns }, (_, column) => {
    const at = columns.indexOf(column);
    const { box: own } = top.find(cell => cell.column === column) || { box: table.box };
    return {
      row: 0,
      column,
      rowSpan: 1,
      colSpan: 1,
      box: at < 0 ? [own[0], box[1], own[2], box[3]] : shapes[at].box,
      glyphs: names[at] || []
    };
  });
  for (const cell of table.cells) cell.row += 1;
  table.cells.unshift(...added);
  table.rows += 1;
  table.headRows = 1;
  table.box = around([table.box, box]);
  return names.flat();
}

/** The table a strip makes with the rows below it. */
export function tableOfStrip({ names, rows, shapes }, walls) {
  const heads = names.map(own => linesOf(own, walls).lines);
  const body = rows.map(({ texts, places }) =>
    Array.from({ length: shapes.length + 1 }, (_, column) =>
      texts.filter((_line, at) => places[at] === column)
    )
  );
  const hasNames = body.some(([own]) => own.length);
  const all = [[[], ...heads], ...body].map(row => (hasNames ? row : row.slice(1)));
  const lines = all.flat(2);
  const own = lines.flatMap(line => line.glyphs);
  return {
    kind: 'table',
    box: boxOf(lines),
    cells: all.flatMap((row, at) =>
      row.map((texts, column) => ({ row: at, column, rowSpan: 1, colSpan: 1, lines: texts }))
    ),
    rows: all.length,
    columns: all[0].length,
    headRows: 1,
    isDrawn: false,
    order: leastOf(own.map(({ order }) => order)),
    glyphs: own
  };
}
