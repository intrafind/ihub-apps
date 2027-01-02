// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables of an author that went wrong when a program tagged them: where a table goes on to the next
 * page, its head stands in it once more, and the text that goes on from the page before hangs in
 * another cell, together with the names of the rows below. Every word is said, and nobody hears
 * what belongs together.
 *
 * @module services/documents/accessibility/engine/tornTables
 */

/** So often the head of a table comes back, and so many of its cells hold the text of others. */
const FEWEST_HEADS = 2;
const FEWEST_CELLS = 2;
/** Letters: a unit or a number can stand beside its column, a sentence cannot. */
const SENTENCE = 20;
/** Points between two columns, and between a text and the column it is in. */
const APART = 15;
const BESIDE = 4;

const isCell = ({ role }) => role === 'TD' || role === 'TH';
const median = values => values.toSorted((a, b) => a - b)[values.length >> 1];

/** Left, right, number of letters and words of each text of a page, by key. */
function textsOf({ characters }) {
  const texts = new Map();
  for (const { code, box, text } of characters) {
    if (code <= 32) continue;
    const own = texts.get(text.key);
    const sign = String.fromCodePoint(code);
    if (!own) texts.set(text.key, { left: box[0], right: box[2], words: sign });
    else {
      own.left = Math.min(own.left, box[0]);
      own.right = Math.max(own.right, box[2]);
      own.words += sign;
    }
  }
  return texts;
}

function rowsOf({ role, children = [] }) {
  if (role === 'TR') return [children.filter(isCell)];
  return children
    .filter(child => /^T(?:Head|Body|Foot|R)$/i.test(child.role || ''))
    .flatMap(rowsOf);
}

/** How many rows with nothing but heads say the same as one before them, on another page. */
function headsAgain(rows) {
  const first = new Map();
  let again = 0;
  for (const { cells, texts } of rows) {
    if (!cells.length || cells.some(({ role }) => role !== 'TH')) continue;
    const words = texts.map(own => own.map(text => text.words).join('')).join('|');
    const page = texts.flat()[0]?.page;
    if (!/\p{L}{3}/u.test(words)) continue;
    if (!first.has(words)) first.set(words, page);
    else if (first.get(words) !== page) again += 1;
  }
  return again;
}

/** How many cells hold a sentence that stands in the column of another cell. */
function cellsWithOthers(rows) {
  const columns = Math.max(...rows.map(({ cells }) => cells.length));
  const even = rows.filter(({ cells }) => cells.length === columns);
  const lefts = Array.from({ length: columns }, (_, at) => {
    const own = even.flatMap(({ texts }) =>
      texts[at].length ? [Math.min(...texts[at].map(({ left }) => left))] : []
    );
    return own.length > 1 ? median(own) : null;
  });
  return even.reduce((sum, { texts }) => {
    const wrong = texts.filter((own, at) => {
      const left = lefts[at];
      const before = lefts.slice(0, at).findLast(other => other !== null);
      const after = lefts.slice(at + 1).find(other => other !== undefined && other !== null);
      const isOutside = text =>
        (left !== null && before < left - APART && text.right < left - BESIDE) ||
        (after > (left ?? 0) + APART && text.left > after + BESIDE);
      const letters = own.filter(isOutside).reduce((count, { words }) => count + words.length, 0);
      return letters >= SENTENCE;
    });
    return sum + wrong.length;
  }, 0);
}

/**
 * @param {Object} old - From `readOldStructure`.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {boolean} Whether a table of the author has the texts of its rows in the wrong cells.
 */
export function hasTornTables(old, pages) {
  const known = new Map();
  const textAt = (page, key) => {
    if (!pages[page]) return undefined;
    if (!known.has(page)) known.set(page, textsOf(pages[page]));
    const text = known.get(page).get(key);
    return text && { page, ...text };
  };
  const textsIn = ({ content = [], children = [] }) => [
    ...content.flatMap(({ page, keys = [] }) => keys.map(key => textAt(page, key)).filter(Boolean)),
    ...children.flatMap(textsIn)
  ];
  const isTorn = node => {
    if (node.role === 'Table') {
      const rows = rowsOf(node).map(cells => ({ cells, texts: cells.map(textsIn) }));
      if (
        rows.length > 2 &&
        headsAgain(rows) >= FEWEST_HEADS &&
        cellsWithOthers(rows) >= FEWEST_CELLS
      )
        return true;
    }
    return Boolean(node.children?.some(isTorn));
  };
  return old.children.some(isTorn);
}
