// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables whose level lines or stripes are drawn cell by cell, without an upright line between the
 * columns. A reader sees one line from side to side, but where its pieces meet the file says where
 * the columns part. Where the pieces of several rows meet at the same place, an upright line
 * stands there.
 *
 * @module services/documents/accessibility/engine/structure/piecedRules
 */
import { heightOf } from '../boxes.js';
import { last, leastOf, median, mostOf, plain } from './glyphs.js';
import { isNumeric } from './textTable.js';

/** So many rows must part at the same places, and into so many columns. */
const FEWEST_ROWS = 3;
const FEWEST_PLACES = 2;
/** Shorter pieces are the dashes of a line. */
const SHORTEST = 9;
const HIGHEST_ROW = 110;
const HIGHEST_HEAD = 260;
const NARROWEST = 100;
const LETTER = /\p{L}/u;
/** More pieces than this are a drawing. */
const MOST = 6000;

/** Pieces that follow each other at one height, as `{ at, from, to, places }`. */
function linesInPieces(pieces) {
  const sorted = [...pieces].sort((a, b) => b.at - a.at || a.from - b.from);
  const levels = [];
  for (const piece of sorted) {
    const level = last(levels);
    if (level && level[0].at - piece.at < 1) level.push(piece);
    else levels.push([piece]);
  }
  const lines = [];
  for (const level of levels) {
    let line = null;
    for (const { at, from, to } of level.sort((a, b) => a.from - b.from)) {
      if (line && Math.abs(from - line.to) < 2.5) {
        line.places.push((from + line.to) / 2);
        line.to = to;
      } else if (!line || from > line.to) {
        line = { at, from, to, places: [] };
        lines.push(line);
      }
    }
  }
  return lines;
}

/** Words with their gaps to the next ones, as far as both are words of one text. */
function phrasesOf(words) {
  const phrases = [];
  for (const word of words) {
    const before = last(phrases);
    const isNext =
      before &&
      Math.abs(before.base - word.base) < 1 &&
      word.u0 >= before.u1 &&
      word.u0 - before.u1 < 0.35 * word.size &&
      LETTER.test(word.char) &&
      LETTER.test(before.char);
    if (isNext) before.u1 = word.u1;
    else phrases.push({ ...word });
  }
  return phrases;
}

/** The places with a text on both sides of them: a column without one is the gap of its neighbour. */
function withText(places, phrases, { from, to }) {
  const kept = [...places].sort((a, b) => a - b);
  const crossed = place => phrases.filter(({ u0, u1 }) => u0 < place - 1.5 && u1 > place + 1.5);
  for (let at = 0; at <= kept.length && kept.length;) {
    const [left, right] = [kept[at - 1] ?? from, kept[at] ?? to];
    const isUsed = phrases.some(({ u0, u1 }) => u0 > left - 1.5 && u1 < right + 1.5);
    if (isUsed) {
      at += 1;
      continue;
    }
    const isLeft = at > 0 && (at === kept.length || crossed(left).length >= crossed(right).length);
    kept.splice(isLeft ? at - 1 : at, 1);
    at = Math.max(0, at - 1);
  }
  return kept;
}

/** Where a last row ends that has no line below it: a name and a value in their columns. */
function belowLast(low, phrases, places, { from, to }) {
  const below = phrases
    .filter(({ u0, u1, base }) => base < low && base > low - 60 && u0 > from - 3 && u1 < to + 3)
    .sort((a, b) => b.base - a.base);
  if (!below.length || low - below[0].base > 1.9 * below[0].size) return low;
  let end = 0;
  const isNext = (one, next) =>
    one.base - next.base < 1.35 * one.size &&
    (one.base - next.base < 1 || Math.abs(one.size - next.size) < 0.06 * one.size);
  while (below[end + 1] && isNext(below[end], below[end + 1])) end += 1;
  const row = below.slice(0, end + 1);
  const isIn = ({ u0, u1 }) => !places.some(at => u0 < at - 1.5 && u1 > at + 1.5);
  const columns = new Set(row.map(({ u0 }) => places.filter(at => at < u0 + 1.5).length));
  const isRow = row.every(isIn) && columns.has(0) && columns.size > 0.7 * places.length;
  return isRow ? last(row).base - 0.4 * last(row).size : low;
}

/**
 * @param {{ level: Object[], upright: Object[], areas: Object[] }} drawn
 * @param {Object[]} words - `{ char, u0, u1, base, size }` of the page, with the first letter of
 *   each: no line goes through one of them or between two of a sentence.
 * @returns {Object[]} Upright lines `{ at, from, to, isBetween }`.
 */
export function uprightsBetween({ level, upright, areas }, words) {
  const stripes = areas.filter(
    ({ isBlank, isLine, box }) => !isBlank && !isLine && heightOf(box) > 6 && heightOf(box) < 80
  );
  if (level.length + stripes.length > MOST) return [];
  const pieces = [
    ...level,
    ...stripes.flatMap(({ box: [l, b, r, t] }) => [b, t].map(at => ({ at, from: l, to: r })))
  ].filter(({ from, to }) => to - from > SHORTEST);
  const lines = linesInPieces(pieces);
  const parted = lines.filter(({ places }) => places.length > 0);
  const phrases = phrasesOf(words);
  const found = [];
  const isNear = (a, b) => Math.abs(a - b) < 2.5;
  // The rows of one table begin and end together, and part at the same places.
  const groups = [];
  for (const line of parted) {
    const group = groups.findLast(
      ([first]) => Math.abs(line.from - first.from) < 3 && Math.abs(line.to - first.to) < 3
    );
    const isSame = group?.some(({ places }) => {
      const shared = line.places.filter(place => places.some(at => isNear(at, place))).length;
      return shared >= 0.5 * Math.max(line.places.length, places.length);
    });
    if (isSame) group.push(line);
    else groups.push([line]);
  }
  for (const own of groups) {
    const [top] = own;
    if (top.to - top.from < NARROWEST) continue;
    const isWhole = line => Math.abs(line.from - top.from) < 3 && Math.abs(line.to - top.to) < 3;
    const places = [];
    for (const { at, places: parts } of own) {
      for (const place of parts) {
        const known = places.find(each => isNear(each.place, place));
        if (known) known.rows.push(at);
        else places.push({ place, rows: [at] });
      }
    }
    const ats = own.map(({ at }) => at);
    const [lowest, highest] = [leastOf(ats), mostOf(ats)];
    const isIn = ({ at, from, to }) =>
      at > top.from + 3 && at < top.to - 3 && to > lowest + 3 && from < highest - 3;
    // Where upright lines are drawn as well, they tell the columns.
    if (upright.some(isIn)) continue;
    const near = phrases.filter(
      ({ u0, u1, base }) => base > lowest && base < highest && u0 > top.from - 3 && u1 < top.to + 3
    );
    const kept = withText(
      places.filter(({ rows }) => new Set(rows).size >= FEWEST_ROWS).map(({ place }) => place),
      near,
      top
    );
    if (kept.length < FEWEST_PLACES) continue;
    const inside = lines.filter(
      ({ at, from, to }) =>
        at > lowest - 1 && at < highest + 1 && from > top.from - 3 && to < top.to + 3
    );
    // A last row whose lower line goes on from side to side.
    const [next] = lines.filter(line => isWhole(line) && line.at < lowest - 3);
    const end = next?.places.length ? null : next;
    const isOver = ({ u0, u1 }, place) => u0 < place - 1.5 && u1 > place + 1.5;
    const isOn = ({ base }, high, low) => base < high && base > low;
    // Two names can nearly touch; the words of a title go on over several columns.
    const isCut = (place, high, low) =>
      words.some(word => isOn(word, high, low) && isOver(word, place)) ||
      near.some(
        phrase =>
          isOn(phrase, high, low) &&
          isOver(phrase, place) &&
          kept.filter(other => isOver(phrase, other)).length > 1
      );
    const isRow = (high, low) => {
      const own = near.filter(phrase => isOn(phrase, high, low));
      const columns = own.map(({ u0, u1 }) => kept.filter(at => at < (u0 + u1) / 2).length);
      return new Set(columns).size > 1;
    };
    const bottom =
      end && lowest - end.at < HIGHEST_ROW ? end.at : belowLast(lowest, phrases, kept, top);
    const levels = [...new Set([...ats, bottom])].sort((a, b) => b - a);
    const heights = levels.slice(1).map((at, index) => levels[index] - at);
    const usual = median(heights);
    // Two tables of the same columns under each other: the text between them goes over all places.
    const runs = [[levels[0]]];
    levels.slice(1).forEach((at, index) => {
      const isApart =
        heights[index] > 1.5 * usual &&
        index > 1 &&
        index < levels.length - 3 &&
        (heights[index] > HIGHEST_ROW || !isRow(levels[index], at));
      if (isApart) runs.push([at]);
      else last(runs).push(at);
    });
    for (const run of runs) {
      const [high, low] = [run[0], last(run)];
      for (const at of [top.from, top.to]) found.push({ at, from: low, to: high, isBetween: true });
      for (const place of kept) {
        // Also lines over some of the columns, as below a name of several of them.
        const meets = ({ from, to, places: parts }) =>
          (from < place && to > place) || [from, to, ...parts].some(at => isNear(at, place));
        const rows = [...inside.filter(meets).map(({ at }) => at), bottom]
          .filter(at => at < high + 1 && at > low - 1)
          .sort((a, b) => b - a);
        rows.slice(1).forEach((lower, index) => {
          const upper = rows[index];
          const height = upper - lower;
          const most = index > 2 ? HIGHEST_ROW : HIGHEST_HEAD;
          if (height < 3 || height > most || isCut(place, upper, lower)) return;
          found.push({ at: place, from: lower, to: upper, isBetween: true });
        });
      }
    }
  }
  return found;
}

/** What a note right below a table begins with. */
export const SOURCE_NOTE =
  /^\W*(?:Quellen?|Sources?|Datenquelle|Anmerkung(?:en)?|Hinweise?|Notes?)\s?:/iu;

/**
 * Two tables of the same columns under each other, with the note of the upper one between their
 * lines: the note is a row of none of them.
 *
 * @returns {{ parts: Object[], notes: Object[] }} `notes` are the glyphs of the notes.
 */
export function partedAtNotes(table) {
  const parts = [];
  const notes = [];
  let from = 0;
  const addPart = to => {
    if (to - from < 2) return false;
    const cells = table.cells.filter(({ row }) => row >= from && row < to);
    for (const cell of cells) cell.row -= from;
    parts.push({ ...table, cells, rows: to - from });
    return true;
  };
  for (let at = 0; at < table.rows; at += 1) {
    const own = table.cells.filter(({ row }) => row === at);
    const filled = own.filter(({ glyphs }) => glyphs.some(({ isSpace }) => !isSpace));
    const isNote =
      filled.length === 1 &&
      SOURCE_NOTE.test(plain(filled[0].glyphs).trim()) &&
      !table.cells.some(({ row, rowSpan }) => row <= at && row + rowSpan > at && rowSpan > 1);
    // A single row beside a note stays where it is.
    if (!isNote || (at > 0 && at - from < 2) || table.rows - at < 3) continue;
    if (at > from) addPart(at);
    notes.push(...filled[0].glyphs);
    from = at + 1;
  }
  if (!from) return { parts: [table], notes };
  addPart(table.rows);
  return { parts, notes };
}

const YEAR = /^(?:19|20)\d\d(?:\/\d\d(?:\d\d)?)?$/;
const HIGHEST_NAMES = 3;

/**
 * Whether every column behind the first has a name above its values. Where one has none, the
 * pieces of the lines part more than the columns, or the names stand above the lines.
 */
export function hasNamedColumns({ cells, columns }) {
  const textOf = ({ glyphs }) => plain(glyphs).trim();
  const isValue = text => isNumeric(text) && !YEAR.test(text);
  const values = cells.filter(cell => cell.column > 0 && isValue(textOf(cell)));
  const end = Math.min(HIGHEST_NAMES, leastOf(values.map(({ row }) => row)));
  const named = new Set();
  for (const cell of cells) {
    if (cell.row >= end || !textOf(cell)) continue;
    for (let at = 0; at < (cell.colSpan || 1); at += 1) named.add(cell.column + at);
  }
  return Array.from({ length: columns - 1 }, (_, at) => at + 1).every(at => named.has(at));
}

/** Whether no row stands right above the table, with words in more than one of its columns. */
export function isWhole({ box: [left, , right, top], upright }, words) {
  const near = words
    .filter(({ u0, base }) => u0 > left - 3 && u0 < right && base > top - 1)
    .sort((a, b) => a.base - b.base);
  if (!near.length || near[0].base - top > 1.5 * near[0].size) return true;
  const places = upright.map(({ at }) => at).filter(at => at > left + 3 && at < right - 3);
  const row = near.filter(({ base, size }) => base - near[0].base < 0.5 * size);
  if (row.some(({ u0, u1 }) => places.some(at => u0 < at - 1.5 && u1 > at + 1.5))) return true;
  const columnOf = ({ u0 }) => places.filter(at => at < u0 + 1.5).length;
  const isStart = (word, index) => !index || word.u0 - row[index - 1].u1 > word.size;
  row.sort((a, b) => a.u0 - b.u0);
  return new Set(row.filter(isStart).map(columnOf)).size < 2;
}
