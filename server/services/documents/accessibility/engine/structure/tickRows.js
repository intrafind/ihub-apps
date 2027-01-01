// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables of ticks and crosses without lines: what each house has, which service is offered where.
 * Their columns hold one sign each, so their names reach over the gaps, and a row read as a line
 * of text says only how many ticks it has. The signs themselves tell the columns: they stand
 * below each other.
 *
 * @module services/documents/accessibility/engine/structure/tickRows
 */
import { around, last, leastOf, lineOf, median } from './glyphs.js';

const TICK = /^[xX×✓✔✗✘☑☒●○■□•]$/;
const NO_TICK = /^[-–—]$/;
const FEWEST_ROWS = 4;
const FEWEST_TICKS = 6;
const MOST_HEAD_LINES = 8;

const middleOf = ({ u0, u1 }) => (u0 + u1) / 2;

/** What stands on one line, from the top, in pieces with more than the gap of two words between. */
function levelsOf(glyphs) {
  const levels = [];
  const own = glyphs.filter(({ isSpace, turn, form }) => !isSpace && !turn && !form);
  for (const glyph of own.sort((a, b) => b.base - a.base)) {
    const level = last(levels);
    if (level && level.base - glyph.base < 0.35 * glyph.size) level.glyphs.push(glyph);
    else levels.push({ base: glyph.base, size: glyph.size, glyphs: [glyph] });
  }
  for (const level of levels) {
    level.pieces = [];
    for (const glyph of level.glyphs.sort((a, b) => a.u0 - b.u0)) {
      const piece = last(level.pieces);
      const isNext = piece && glyph.u0 - piece.u1 < 0.7 * glyph.size;
      const isSign = TICK.test(glyph.char) || NO_TICK.test(glyph.char);
      if (isNext && !(isSign && glyph.u0 - piece.u1 > 0.4 * glyph.size)) {
        piece.glyphs.push(glyph);
        piece.u1 = Math.max(piece.u1, glyph.u1);
        piece.text += glyph.char;
      } else level.pieces.push({ glyphs: [glyph], u0: glyph.u0, u1: glyph.u1, text: glyph.char });
    }
  }
  return levels;
}

/** A name and behind it nothing but signs. */
function tickRow({ pieces }) {
  const first = pieces.findIndex(({ text }) => TICK.test(text) || NO_TICK.test(text));
  if (first < 1 || !/\p{L}{2}/u.test(pieces[0].text)) return null;
  const signs = pieces.slice(first);
  if (!signs.every(({ text }) => TICK.test(text) || NO_TICK.test(text))) return null;
  // `Houses – x`: a dash in a name.
  if (!signs.some(({ text }) => TICK.test(text))) return null;
  return { names: pieces.slice(0, first), signs };
}

/** Places where signs stand below each other. */
function placesOf(rows, size) {
  const places = [];
  for (const sign of rows.flatMap(({ signs }) => signs).sort((a, b) => middleOf(a) - middleOf(b))) {
    const place = last(places);
    if (place && middleOf(sign) - last(place) < 0.5 * size) place.push(middleOf(sign));
    else places.push([middleOf(sign)]);
  }
  return places.map(own => ({ at: median(own), count: own.length }));
}

const lineIn = pieces => lineOf(pieces.flatMap(({ glyphs }) => glyphs));

/** The names above the signs: `{ rows, taken }`, each row with lines by column. */
function headOver(above, places, left, size) {
  const count = places.length + 1;
  const columnAt = piece => {
    if (piece.u1 < places[0] - 0.5 * size && piece.u0 < left + 3 * size) return 0;
    const away = places.map(at => Math.abs(at - middleOf(piece)));
    return 1 + away.indexOf(leastOf(away));
  };
  const rows = [];
  const taken = [];
  let low = above[0]?.low;
  for (const { base, pieces } of above.slice(0, MOST_HEAD_LINES)) {
    const placed = pieces.map(piece => ({ piece, column: columnAt(piece) }));
    const values = placed.filter(({ column }) => column > 0);
    const isFit =
      low - base > -3.2 * size &&
      pieces.every(({ text }) => text.length < 40 && !TICK.test(text)) &&
      new Set(placed.map(({ column }) => column)).size === placed.length &&
      (values.length > 0 || rows.length > 0);
    // A title stands over the names of the rows alone, and a text goes on over all columns.
    const isTitle = !values.length && rows.length > 0 && rows[0].isGroup;
    if (!isFit || isTitle) break;
    const isOnPlace = values.every(
      ({ piece, column }) => Math.abs(places[column - 1] - middleOf(piece)) < 0.9 * size
    );
    const isGroup = values.length > 0 && !isOnPlace;
    if (!rows.length || (isGroup && !rows[0].isGroup) || (!isGroup && rows[0].isGroup)) {
      if (rows.length > 1) break;
      rows.unshift({ isGroup, cells: Array.from({ length: count }, () => []) });
    }
    for (const { piece, column } of placed) {
      // The name of the first column stands beside one of the rows of the head.
      const row = column ? rows[0] : last(rows);
      row.cells[column].unshift(piece);
    }
    taken.push(...pieces);
    low = base;
  }
  return { rows, taken };
}

/**
 * @param {Object[]} glyphs - What stands in no table yet.
 * @returns {Object[]} Tables, each with the `glyphs` in it.
 */
export function tickTablesOf(glyphs) {
  if (glyphs.filter(({ char }) => TICK.test(char)).length < FEWEST_TICKS) return [];
  const levels = levelsOf(glyphs);
  const found = [];
  for (let at = 0; at < levels.length; at += 1) {
    const rows = [];
    let end = at;
    for (let next = at; next < levels.length; next += 1) {
      const level = levels[next];
      const before = last(rows);
      if (before && before.base - level.base > 3.5 * level.size) break;
      const row = tickRow(level);
      if (!row) {
        // The rest of a long name, or a row without any sign.
        const [name, ...more] = level.pieces;
        const isName = before && !more.length && Math.abs(name.u0 - before.names[0].u0) < 25;
        if (!isName || name.u1 > before.reach) break;
        rows.push({ ...level, names: [name], signs: [], reach: before.reach });
        continue;
      }
      rows.push({ ...level, ...row, reach: Math.min(row.signs[0].u0, before?.reach ?? Infinity) });
      end = next;
    }
    while (rows.length && !last(rows).signs.length) rows.pop();
    const valued = rows.filter(({ signs }) => signs.length);
    const ticks = valued.flatMap(({ signs }) => signs).filter(({ text }) => TICK.test(text));
    if (valued.length < FEWEST_ROWS || ticks.length < FEWEST_TICKS) continue;
    const size = median(valued.map(own => own.size));
    const places = placesOf(valued, size);
    const isSame = places.length > 1 && places.length < 30 && places.some(({ count }) => count > 2);
    // More than one column of words before the signs is a table that others read.
    const isOneName = valued.filter(({ names }) => names.length > 1).length < 0.3 * valued.length;
    const isOften = ticks.length > 1.3 * valued.length || places.length > 2;
    if (!isSame || !isOneName || !isOften) continue;
    const ats = places.map(place => place.at);
    const left = leastOf(valued.map(({ names }) => names[0].u0));
    const above = levels
      .slice(Math.max(0, at - MOST_HEAD_LINES), at)
      .reverse()
      .filter(({ pieces }) => pieces.every(({ u0 }) => u0 > left - 2 * size));
    if (above[0]) above[0].low = rows[0].base;
    const head = headOver(above, ats, left, size);
    const body = [];
    for (const { base, names, signs } of rows) {
      const before = last(body);
      const goesOn =
        before &&
        !signs.length &&
        before.base - base < 1.45 * size &&
        (/^\p{Ll}/u.test(names[0].text) || /-$/.test(before.end));
      const cells = goesOn ? before.cells : Array.from({ length: ats.length + 1 }, () => []);
      cells[0].push(...names);
      for (const sign of signs) {
        const away = ats.map(place => Math.abs(place - middleOf(sign)));
        cells[1 + away.indexOf(leastOf(away))].push(sign);
      }
      if (goesOn) Object.assign(before, { base, end: last(names).text });
      else body.push({ base, cells, end: last(names).text });
    }
    const all = [...head.rows, ...body];
    const own = all.flatMap(({ cells }) => cells.flat()).flatMap(piece => piece.glyphs);
    const lines = pieces => {
      const byBase = Map.groupBy(pieces, piece => Math.round(piece.glyphs[0].base));
      return [...byBase.values()].map(lineIn).sort((a, b) => b.base - a.base);
    };
    const cells = all.flatMap((row, no) =>
      row.cells.map((pieces, column) => ({
        row: no,
        column,
        rowSpan: 1,
        colSpan: 1,
        lines: lines(pieces)
      }))
    );
    found.push({
      kind: 'table',
      box: around(cells.flatMap(cell => cell.lines).map(({ u0, v0, u1, v1 }) => [u0, v0, u1, v1])),
      cells,
      rows: all.length,
      columns: ats.length + 1,
      ...(head.rows.length ? { headRows: head.rows.length } : { isHeadless: true }),
      isDrawn: false,
      order: leastOf(own.map(({ order }) => order)),
      glyphs: own
    });
    at = end;
  }
  return found;
}
