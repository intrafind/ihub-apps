// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A zero that the text recognition of an old scan took for the letter O: `auf O Euro`, or an O
 * alone among the amounts of a column. What stands around it proves the zero, and the tags say it.
 * Another round letter alone among amounts can be a zero, too, but nothing proves it: a person has
 * to look at it.
 *
 * @module services/documents/accessibility/engine/misreadZeros
 */
import { sayLetters } from './saidLetters.js';

/** Amounts of a column that prove what the one letter among them is, and their share. */
const FEWEST = 3;
const SHARE = 0.7;
const AMOUNT = /^[-–+]?\s?\d[\d.,\s]*(?:\s?(?:€|%|Euro|EUR))?$/;
/** `O`, `O,OO`, `1.O00`: with an O for at least one digit. */
const WITH_LETTER = /^(?!o$)[-–+]?(?=[\d.,]*[Oo])[\dOo](?:[\dOo.,]*[\dOo])?$/;
const ROUND = /^[CDQo]$/;
const BEFORE_UNIT =
  /(?<![\p{L}\p{N}.,-])(?=[\d.,]*[Oo])[\dOo](?:[\dOo.,]*[\dOo])?(?=\s?(?:€|(?:Euro|EUR)(?!\p{L})|v\.\s?H\.))/gu;

/** On more pages than these such a letter is no slip: it stands for something. */
const MOST_PAGES = 3;

const signOf = ({ code }) => String.fromCodePoint(code || 32);
const placeOf = ({ page, key, at }) => `${page}/${key}/${at}`;
const nodesIn = node => [node, ...(node.children || []).flatMap(nodesIn)];

/** The cells of a table by the column they stand in. */
function columnsOf(table) {
  const columns = new Map();
  const taken = new Set();
  nodesIn(table)
    .filter(({ role }) => role === 'TR')
    .forEach(({ children = [] }, row) => {
      let column = 0;
      for (const cell of children) {
        while (taken.has(`${row}/${column}`)) column += 1;
        const { rowSpan = 1, colSpan = 1 } = cell;
        for (let y = 0; y < rowSpan; y += 1)
          for (let x = 0; x < colSpan; x += 1) taken.add(`${row + y}/${column + x}`);
        if (colSpan === 1 && cell.role === 'TD') {
          if (!columns.has(column)) columns.set(column, []);
          columns.get(column).push(cell);
        }
        column += colSpan;
      }
    });
  return [...columns.values()];
}

/**
 * @param {Object} plan - Is changed.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {number} How many zeros are said.
 */
export function sayMisreadZeros(plan, pages) {
  const keyed = new Map();
  const lettersAt = (page, key) => {
    const id = `${page}/${key}`;
    if (!keyed.has(page)) {
      keyed.set(page, true);
      for (const letter of pages[page].characters || []) {
        const own = `${page}/${letter.text.key}`;
        if (!keyed.has(own)) keyed.set(own, []);
        const letters = keyed.get(own);
        letters.push({ ...letter, page, key: letter.text.key, at: letters.length });
      }
    }
    return keyed.get(id) || [];
  };
  const lettersIn = node =>
    nodesIn(node)
      .flatMap(({ content = [] }) => content)
      .flatMap(({ page, keys = [], from = 0, to = Infinity }) =>
        keys.flatMap(key => lettersAt(page, key).slice(from, to))
      );
  const among = new Set();
  const doubtful = new Set();
  const tables = plan.children.flatMap(nodesIn).filter(({ role }) => role === 'Table');
  for (const column of tables.flatMap(columnsOf)) {
    const cells = column
      .map(cell => {
        const letters = lettersIn(cell).filter(({ code }) => code > 32);
        return { letters, text: letters.map(signOf).join('') };
      })
      .filter(({ text }) => text);
    const amounts = cells.filter(({ text }) => AMOUNT.test(text));
    const odd = cells.filter(({ text }) => WITH_LETTER.test(text) || ROUND.test(text));
    if (!odd.length || amounts.length < FEWEST || amounts.length < SHARE * cells.length) continue;
    // `A`, `B`, `C` in some of the cells are classes, and so can be an `O`.
    if (cells.some(cell => !odd.includes(cell) && /^\p{L}{1,3}$/u.test(cell.text))) continue;
    for (const { letters, text } of odd) {
      if (ROUND.test(text)) doubtful.add(letters[0].page);
      else for (const letter of letters) among.add(placeOf(letter));
    }
  }
  if (doubtful.size <= MOST_PAGES)
    for (const page of doubtful) plan.pages?.[page]?.reasons.push('unsure-numbers');

  const runsIn = letters => {
    const runs = [];
    for (let at = 0; at < letters.length; at += 1) {
      if (!among.has(placeOf(letters[at]))) continue;
      const from = at;
      while (at + 1 < letters.length && among.has(placeOf(letters[at + 1]))) at += 1;
      runs.push({ from, to: at + 1 });
    }
    if (runs.length) return runs;
    // The signs with the gaps between them, and for each the letter it comes from.
    let text = '';
    const from = [];
    letters.forEach((letter, at) => {
      const signs = `${letter.isAfterGap ? ' ' : ''}${signOf(letter)}`;
      for (let no = 0; no < signs.length; no += 1) from.push(at);
      text += signs;
    });
    return [...text.matchAll(BEFORE_UNIT)].map(({ 0: found, index }) => ({
      from: from[index],
      to: from[index + found.length - 1] + 1
    }));
  };
  const wordsOf = letters => letters.map(signOf).join('').replace(/[Oo]/g, '0');
  return sayLetters(plan, pages, { runsIn, wordsOf });
}
