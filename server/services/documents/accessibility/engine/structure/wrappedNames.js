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
import { isBold, last, mostOf } from './glyphs.js';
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

/** Whether the lower name is the rest of the upper one. */
function goesOn(upper, lower, edge) {
  const [above, below] = [last(linesIn(upper)), linesIn(lower)[0]];
  const step = above.base - below.base;
  const isSame =
    Math.abs(above.size - below.size) < 0.06 * above.size && isBold(above) === isBold(below);
  if (!isSame || step < 0.8 * below.size || step > HIGHEST_STEP * below.size) return false;
  const [name, rest] = [textOf(linesIn(upper)).trim(), textOf(linesIn(lower)).trim()];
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

/**
 * @param {Object} table - Its rows are put together where they are one.
 * @param {Object[]} rules - The level lines of the page: a line between two rows parts them.
 */
export function joinNames(table, rules = []) {
  if (table.columns < 2 || table.rows < 3) return;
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
    const isOne = isPair && goesOn(upper, lower, edge) && !isParted(upper, lower, rules);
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
