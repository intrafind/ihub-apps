// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds pictures whose words are read once more as the text of the page, such as a page that is one
 * picture with its text drawn over it. Whoever listens would hear the page twice.
 *
 * @module services/documents/accessibility/engine/repeatedWords
 */
import { centerOf } from './boxes.js';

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
    const given = words.get(figure.id);
    if (!given?.alt || given.by === 'person') continue;
    const beside = pages.get(pageOf(figure));
    const entry = { ...given, alt: withShortQuotes(given.alt, beside) };
    if (entry.alt !== given.alt) words.set(figure.id, entry);
    const repeat = repeatOf(entry.alt, beside);
    const by = entry.by ? { by: entry.by } : {};
    // What the file says of a picture nobody could describe stays a case for a person.
    const isQuoted = entry.by === 'file' ? { confidence: entry.confidence } : {};
    if (repeat === 'all') words.set(figure.id, { decorative: true, ...by, ...isQuoted });
    else if (repeat) words.set(figure.id, { ...entry, confidence: 0 });
  }
}

/** Words of a quotation that is cut when the page says it too, and how many of them stay. */
const LONG_QUOTE = 8;
const FIRST_WORDS = 4;
const QUOTES = { '„': '“', '“': '”', '«': '»' };

/** The quotations of a text, the outer ones only: `[from, to]` of what stands between the signs. */
function quotesIn(text) {
  const found = [];
  let open = null;
  for (let at = 0; at < text.length; at += 1) {
    const sign = text[at];
    if (!open) {
      if (QUOTES[sign]) open = { sign, from: at + 1, depth: 1 };
    } else if (sign === open.sign) open.depth += 1;
    else if (sign === QUOTES[open.sign]) {
      open.depth -= 1;
      if (open.depth) continue;
      found.push([open.from, at]);
      open = null;
    }
  }
  return found;
}

/**
 * Words for a picture in which a long quotation that the page reads as its own text has only its
 * first words: `the words “All work of the …”`.
 *
 * @param {string} said
 * @param {string} text - What else is read on its page.
 */
export function withShortQuotes(said, text) {
  const others = wordsIn(text || '');
  const known = new Set(rowsOf(others));
  const heard = new Set(others);
  let short = said;
  for (const [from, to] of quotesIn(said).reverse()) {
    const quote = said.slice(from, to);
    const own = wordsIn(quote);
    const rows = rowsOf(own);
    if (own.length < LONG_QUOTE || !own.every(word => !/\d/.test(word) || heard.has(word)))
      continue;
    if (rows.filter(row => known.has(row)).length < ALL * rows.length) continue;
    const first = quote.trim().split(/\s+/).slice(0, FIRST_WORDS).join(' ');
    // A quotation in it that begins in these words would stay open.
    const plain = first.replace(/[„“”«»]/g, '').replace(/[.,;:!?]$/, '');
    short = `${short.slice(0, from)}${plain} …${short.slice(to)}`;
  }
  return short;
}

const lettersOf = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const numbersIn = text => text.match(/\d[\d.,]*\d|\d/g) || [];

/** Whether words say a short text as it is. */
function says(alt, text) {
  const numbers = new Set(numbersIn(alt));
  return (
    lettersOf(text).length > 0 &&
    lettersOf(alt).includes(lettersOf(text)) &&
    numbersIn(text).every(number => numbers.has(number))
  );
}

const LONGEST_LABEL = 120;
/** `Foto: Erika Muster` on a photo: it belongs to the picture, whatever else lies on it. */
const CREDIT =
  /^(?:(?:foto|photo|bild|picture|image|grafik|illustration)s?(?:nachweis|quelle| credit)?\s*:|©)/iu;

/**
 * The loose labels that lie on a picture whose words say every one of them, such as the names and the
 * values of two bars on a photo. They go into the picture, or they would be heard twice. Where a text
 * lies on it that its words do not say, or a heading, only the name of the photographer is moved.
 *
 * @param {Object[]} figures - Nodes of the plan that have words now.
 * @param {Object} plan - Changed in place.
 * @param {(node: Object) => string} textOf
 */
export function takeSaidLabels(figures, plan, textOf) {
  for (const figure of figures) {
    if (!figure.alt || !figure.box || !plan.children.includes(figure)) continue;
    const page = pageOf(figure);
    const isOn = ({ box }) => {
      const [x, y] = centerOf(box);
      const [left, low, right, high] = figure.box;
      return x > left && x < right && y > low && y < high;
    };
    const own = plan.children.filter(
      node => node !== figure && node.box && pageOf(node) === page && isOn(node)
    );
    const isLabel = node => {
      if (node.role !== 'P' || node.children?.length || !node.content?.length) return false;
      const text = textOf(node);
      return text.length <= LONGEST_LABEL && says(figure.alt, text);
    };
    const isAll = own.length > 1 && own.every(isLabel);
    const taken = isAll ? own : own.filter(node => CREDIT.test(textOf(node)) && isLabel(node));
    if (!taken.length) continue;
    figure.content = [...(figure.content || []), ...taken.flatMap(({ content }) => content)];
    figure.text = [figure.text, ...taken.map(textOf)].filter(Boolean).join(' ');
    plan.children = plan.children.filter(node => !taken.includes(node));
  }
}
