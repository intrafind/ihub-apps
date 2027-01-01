// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds pictures whose words are read once more as the text of the page, such as a page that is one
 * picture with its text drawn over it. Whoever listens would hear the page twice.
 *
 * @module services/documents/accessibility/engine/repeatedWords
 */

/** Words. A shorter description can say in passing what the text says. */
const LONG = 20;
/** Words in a row that are compared: single ones are in every text. */
const ROW = 3;
/** Share of the rows of a description that the page has too. */
const ALL = 0.9;
const MOST = 0.5;
/** Share of numbers from which on it is a list of values, which a table beside a chart has as well. */
const VALUES = 0.4;

const wordsIn = text =>
  text
    .normalize('NFKC')
    .toLowerCase()
    // A word that was divided at the end of a line.
    .replace(/(\p{L})[-\u00ad\u2010]\s+(?=\p{Ll})/gu, '$1')
    .match(/[\p{L}\p{N}]+/gu) || [];
const rowsOf = words => words.slice(ROW - 1).map((_, at) => words.slice(at, at + ROW).join(' '));

/**
 * @param {string} said - The words for a picture.
 * @param {string} text - What else is read on its page.
 * @returns {'all' | 'most' | null} `all`: nothing is lost without the words of the picture.
 */
export function repeatOf(said, text) {
  const own = wordsIn(said || '');
  const numbers = own.filter(word => /\d/.test(word));
  if (own.length < LONG || numbers.length > VALUES * own.length) return null;
  const others = wordsIn(text || '');
  const known = new Set(rowsOf(others));
  const rows = rowsOf(own);
  const share = rows.filter(row => known.has(row)).length / rows.length;
  if (share < MOST) return null;
  const heard = new Set(others);
  return share >= ALL && numbers.every(number => heard.has(number)) ? 'all' : 'most';
}

/** What is read on each page beside its pictures. `entries`: from `readingView`. */
export function wordsByPage(entries) {
  const pages = new Map();
  for (const { role, page, text, rows } of entries) {
    if (role === 'Figure') continue;
    const own = rows ? rows.flat().map(cell => cell.text) : [text];
    pages.set(page, `${pages.get(page) ?? ''} ${own.join(' ')}`);
  }
  return pages;
}

const pageOf = node =>
  node.content?.[0]?.page ?? node.children?.map(pageOf).find(page => page !== undefined);

/**
 * Takes away the words for pictures that only repeat their page: such a picture is not read, and one
 * that mostly does so goes to a person. Words of a person stay as they are.
 *
 * @param {Object[]} figures - Nodes of the plan.
 * @param {Map<number, Object>} words - `{ alt, decorative, confidence, by }` by the id of a figure;
 *   changed in place, so that whoever keeps them knows it.
 * @param {Map<number, string>} pages - From `wordsByPage`.
 */
export function dropRepeats(figures, words, pages) {
  for (const figure of figures) {
    const entry = words.get(figure.id);
    if (!entry?.alt || entry.by === 'person') continue;
    const repeat = repeatOf(entry.alt, pages.get(pageOf(figure)));
    const by = entry.by ? { by: entry.by } : {};
    // What the file says of a picture nobody could describe stays a case for a person.
    const isQuoted = entry.by === 'file' ? { confidence: entry.confidence } : {};
    if (repeat === 'all') words.set(figure.id, { decorative: true, ...by, ...isQuoted });
    else if (repeat) words.set(figure.id, { ...entry, confidence: 0 });
  }
}
