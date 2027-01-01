// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Names of rows that go on in the next line: `Grants for the repair of` above `roads and bridges`,
 * with the values beside one of the two. Where all lines of a table stand in one step, each of
 * them was read as a row, and the values were told without a half of their name.
 *
 * Only what the name itself says counts, for the name of a group of rows has no values either.
 *
 * @module services/documents/accessibility/engine/structure/wrappedNames
 */
import { isBold, last, lineOf, median, mostOf } from './glyphs.js';
import { textOf } from './headings.js';
import { SOURCE_NOTE } from './piecedRules.js';
import { isNumeric } from './textTable.js';

/** The name of some of the rows below, or of one of them: never the rest of the name above it. */
const PART_OF =
  /^(?:dar(?:unter|in|\.)|davon|hiervon|dagegen|dazu|und zwar|zusammen|insgesamt|gesamt|nachrichtlich|including|of which|thereof|of these|total)(?![\p{L}])/iu;
/** `under 10`, `10 to 20`: a class of sizes is a name of its own. */
const CLASS =
  /^(?:unter|über|bis|ab|von|mehr als|weniger als|under|over|up to|from|more than)\s+\d/i;
const ENTRY = /^(?:\(?(?:\d{1,3}|[a-z]{1,2})[.)]|[•*–-])\s/;
/** A name does not end with one of these words. */
const OPEN_END =
  /(?:^|\s)(?:und|oder|sowie|bzw\.|der|die|das|des|dem|den|ein|eine|einer|eines|für|von|vom|zu|zum|zur|mit|ohne|aus|auf|an|am|bei|beim|bis|durch|gegen|im|in|ins|nach|über|um|unter|vor|wegen|als|and|or|the|of|for|from|to|with|without|by|at|on)$/iu;
/** The last word is no noun, and a German name ends with one. */
const NO_NOUN = /(?:^|\s)\p{Ll}{3,}(?:e|en|er|es|em)$/u;
/** And none begins like this. */
const OPEN_START = /^(?:und|oder|sowie|bzw\.|an der|am|and|or)\s/u;
const HIGHEST_STEP = 1.45;

const linesIn = ({ blocks }) => blocks.flatMap(({ lines = [] }) => lines);
const isPlain = cell =>
  cell.rowSpan === 1 &&
  cell.colSpan === 1 &&
  cell.blocks.length === 1 &&
  cell.blocks[0].kind === 'text' &&
  cell.blocks[0].lines?.length > 0 &&
  linesIn(cell).every(({ turn }) => !turn);
const firstWord = ({ drawn }) => {
  const end = drawn.findIndex(({ isWord }, at) => at && isWord);
  return (end < 0 ? last(drawn) : drawn[end - 1]).u1 - drawn[0].u0;
};

/** Whether a name cannot end like this. */
export const isOpenName = text => OPEN_END.test(text.trim());

/**
 * Whether the lower lines are the rest of the name above them.
 *
 * @param {Object[]} upper - Lines.
 * @param {Object[]} lower - Lines.
 * @param {number} edge - How far to the right a name can go.
 */
export function isRestOf(upper, lower, edge) {
  const [above, below] = [last(upper), lower[0]];
  const step = above.base - below.base;
  const isSame =
    Math.abs(above.size - below.size) < 0.06 * above.size && isBold(above) === isBold(below);
  if (!isSame || step < 0.8 * below.size || step > HIGHEST_STEP * below.size) return false;
  const [name, rest] = [textOf(upper).trim(), textOf(lower).trim()];
  if (!/\p{L}{2}/u.test(name) || !/\p{L}{2}|^\p{L}?[)\d]/u.test(rest)) return false;
  if (/[:.]$/.test(name) && !/\b\p{L}{1,4}\.$/u.test(name)) return false;
  if (/\p{L}-$/u.test(name)) return /^\p{L}/u.test(rest);
  if (PART_OF.test(name) && name.split(' ').length < 3) return false;
  if (OPEN_END.test(name) || /[,;/&+(]$/.test(name)) return !ENTRY.test(rest);
  if (SOURCE_NOTE.test(rest) || PART_OF.test(rest) || CLASS.test(rest) || ENTRY.test(rest))
    return false;
  const isOpen = (name.match(/\(/g) || []).length > (name.match(/\)/g) || []).length;
  if (isOpen && /\)/.test(rest)) return true;
  if (OPEN_START.test(rest)) return true;
  // The line was broken because the next word had no room in it.
  const isFull = above.u1 + 0.3 * above.size + firstWord(below) > edge;
  return isFull && (/^\p{Ll}/u.test(rest) || NO_NOUN.test(name));
}

/** `1.2.1 Stalls`, `3. Fees`: an entry with its number, as it stands in the first column. */
const NUMBERED = /^\d{1,2}(?:\.\d{1,3})*\.?$/;
/** The lines of one entry stand this much closer than two entries. */
const CLOSER = 1.25;

/** The number of an entry and where its text begins, or null. */
function numberedLine(cell) {
  const line = linesIn(cell)[0];
  if (!line || line.turn) return null;
  const at = line.drawn.findIndex(({ isWord }, index) => index > 0 && isWord);
  if (at < 1) return null;
  const isGap = line.drawn[at].u0 - line.drawn[at - 1].u1 > 0.5 * line.size;
  return isGap && NUMBERED.test(textOf([lineOf(line.drawn.slice(0, at))]).trim())
    ? { line, from: line.drawn[at].u0 }
    : null;
}

/** Where the second part of a line begins behind a gap: `Stalls for   per year and metre`. */
function partsAt(line) {
  return line.drawn.flatMap(({ u0 }, at) =>
    at > 1 && u0 - line.drawn[at - 1].u1 > 0.8 * line.size ? [u0] : []
  );
}

/** The pieces of one line as one, or null for several lines. */
function wholeLine(lines) {
  const [first] = lines;
  if (lines.length === 1) return first;
  return lines.every(({ base }) => Math.abs(base - first.base) < 0.2 * first.size)
    ? { ...first, ...lineOf(lines.flatMap(({ glyphs }) => glyphs)) }
    : null;
}

/** A part of a line, from one place to another. */
const lineFrom = (line, start, end) => ({
  ...line,
  ...lineOf(line.glyphs.filter(({ u0 }) => u0 >= start && u0 < end))
});

/** Which rows go on with the numbered entry above them, by where they begin and how close they stand. */
function restsOf(names) {
  const entries = names.map(numberedLine);
  const numbered = entries.filter(Boolean);
  if (numbered.length < 3) return [];
  const from = median(numbered.map(entry => entry.from));
  const size = median(numbered.map(({ line }) => line.size));
  if (numbered.some(entry => Math.abs(entry.from - from) > 0.5 * size)) return [];
  const isRest = names.map((cell, at) => {
    const line = linesIn(cell)[0];
    return !entries[at] && Boolean(line) && Math.abs(line.u0 - from) < 0.3 * line.size;
  });
  const [inside, between] = [[], []];
  names.forEach((cell, at) => {
    const [above, own] = [at ? last(linesIn(names[at - 1])) : null, linesIn(cell)[0]];
    if (above && own && (isRest[at] || entries[at]))
      (isRest[at] ? inside : between).push(above.base - own.base);
  });
  if (!inside.length || !between.length) return [];
  return mostOf(inside) * CLOSER < Math.min(...between) ? isRest : [];
}

/**
 * Entries with a number whose text goes on below it: `1.2.1 Stalls for / two days a week`, each line
 * with a price of its own behind. The numbers stand out to the left, and the lines of one entry closer
 * than two entries, so nothing has to be guessed from the words.
 */
function joinEntries(table, rules) {
  const rowOf = at => table.cells.filter(cell => cell.row === at);
  const names = Array.from({ length: table.rows }, (_, at) =>
    rowOf(at).find(({ column }) => !column)
  );
  const isText = cell => cell?.rowSpan === 1 && cell.blocks.every(({ kind }) => kind === 'text');
  if (!names.every(isText)) return;
  const isRest = restsOf(names);
  for (let row = table.rows - 1; row > 0; row -= 1) {
    const [upper, lower] = [names[row - 1], names[row]];
    const [above, below] = [linesIn(upper), linesIn(lower)];
    if (!isRest[row] || !above.length || isParted(upper, lower, rules)) continue;
    if (!rowOf(row).some(cell => cell !== lower && cell.blocks.length)) {
      below[0].drawn[0].isWord = true;
      upper.blocks = [{ ...upper.blocks[0], lines: [...above, ...below] }];
      table.cells = table.cells.filter(cell => cell.row !== row);
      for (const cell of table.cells) if (cell.row > row) cell.row -= 1;
      table.rows -= 1;
      continue;
    }
    // Both lines have a price: the first part goes on, and the second says what the price is for.
    const [one, two] = [above, below].map(wholeLine);
    if (!one || !two || isRest[row - 1]) continue;
    const pairs = partsAt(one).flatMap(left =>
      partsAt(two).flatMap(right =>
        Math.abs(left - right) < 0.3 * one.size ? [[left, right]] : []
      )
    );
    if (pairs.length !== 1) continue;
    const [[left, right]] = pairs;
    const lines = [
      lineFrom(one, -Infinity, left),
      lineFrom(two, -Infinity, right),
      lineFrom(one, left, Infinity)
    ];
    for (const line of lines.slice(1)) line.drawn[0].isWord = true;
    upper.blocks = [{ ...upper.blocks[0], lines }];
    lower.blocks = [{ ...lower.blocks[0], lines: [lineFrom(two, right, Infinity)] }];
  }
}

/**
 * @param {Object} table - Its rows are put together where they are one.
 * @param {Object[]} rules - The level lines of the page: a line between two rows parts them.
 */
export function joinNames(table, rules = []) {
  if (table.columns < 2 || table.rows < 3) return;
  joinEntries(table, rules);
  const rowOf = at => table.cells.filter(cell => cell.row === at);
  const nameOf = own => own.find(({ column }) => !column);
  const filled = own => own.filter(cell => cell.column > 0 && cell.blocks.length);
  const names = table.cells.filter(({ column, colSpan }) => !column && colSpan === 1);
  const edge = mostOf(names.flatMap(linesIn).map(({ u1 }) => u1));
  for (let row = table.rows - 2; row >= 0;) {
    const [above, below] = [rowOf(row), rowOf(row + 1)];
    const [upper, lower] = [nameOf(above), nameOf(below)];
    const isWhole = own => own.every(cell => cell.rowSpan === 1 && cell.colSpan === 1);
    const values = [filled(above), filled(below)];
    const isPair =
      upper &&
      lower &&
      isPlain(upper) &&
      isPlain(lower) &&
      isWhole(above) &&
      isWhole(below) &&
      above.length === below.length &&
      values.filter(({ length }) => length).length === 1 &&
      values.flat().some(cell => isNumeric(textOf(linesIn(cell))));
    const isOne =
      isPair && isRestOf(linesIn(upper), linesIn(lower), edge) && !isParted(upper, lower, rules);
    if (!isOne) {
      row -= 1;
      continue;
    }
    const rest = linesIn(lower);
    rest[0].drawn[0].isWord = true;
    upper.blocks = [{ ...upper.blocks[0], lines: [...linesIn(upper), ...rest] }];
    for (const cell of values[1]) {
      const other = above.find(({ column }) => column === cell.column);
      Object.assign(other, { blocks: cell.blocks, box: cell.box, glyphs: cell.glyphs });
    }
    const crossing = table.cells.filter(
      cell => cell.row <= row && cell.row + cell.rowSpan > row + 1
    );
    for (const cell of crossing) cell.rowSpan -= 1;
    table.cells = table.cells.filter(cell => cell.row !== row + 1);
    for (const cell of table.cells) if (cell.row > row) cell.row -= 1;
    table.rows -= 1;
    // The name can go on in one line more.
    row = Math.min(row, table.rows - 2);
  }
}

/** Whether a line over the name stands between both. */
function isParted(upper, lower, rules) {
  const [above, below] = [last(linesIn(upper)), linesIn(lower)[0]];
  return rules.some(
    ({ at, from, to }) =>
      at < above.base &&
      at > below.base &&
      from < above.u0 + above.size &&
      to > Math.min(above.u1, below.u1)
  );
}
