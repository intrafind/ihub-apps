// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What shows that a scan was not read right, though nothing says so: numbers of sections that leave
 * their row, words of a line that were left out, and a heading of letters nobody was sure of. Nothing
 * is corrected here. The page tells a person where to look.
 *
 * @module services/documents/accessibility/scanDoubts
 */

/** `3`, `3.`, `3.12`, `(3)`, and what stands behind `§`. */
const SECTION = /^\(?((?:\d{1,2}\.){0,3})(\d{1,3})[.)]?$/;
const PARAGRAPH = /^§+$/;
const NUMBER = /\d{2}/;
const WORD = /\p{L}{3}/u;
/** Steps of one that make a row of numbers. */
const FEWEST_STEPS = 2;
/** Of the usual height of a line. */
const LARGER = 1.3;
/** Of the recognition. Below it, a word in large letters is mostly wrong. */
const SURE_HEADING = 75;
/** Words of a heading. More is a text in large letters. */
const LONGEST_HEADING = 25;

const heightOf = ({ y0, y1 }) => y1 - y0;
const middleOf = values => [...values].sort((a, b) => a - b)[values.length >> 1];

/**
 * How many numbers of sections do not go on by one, in rows that otherwise do. A row may begin again.
 *
 * @param {Array<{ words: Array<{ text: string }> }>} lines
 */
export function brokenNumbers(lines) {
  const rows = new Map();
  for (const { words } of lines) {
    const isParagraph = PARAGRAPH.test(words[0]?.text || '');
    const text = words[isParagraph ? 1 : 0]?.text || '';
    const found = SECTION.exec(text);
    // A number alone is one of a table or of the page, and `12 Euro` begins a line of a text.
    const isMarked = isParagraph || /[.)]/.test(text);
    if (!found || !isMarked || words.length < 2) continue;
    const row = `${isParagraph ? '§' : ''}${text.startsWith('(') ? '(' : ''}${found[1]}`;
    if (!rows.has(row)) rows.set(row, []);
    rows.get(row).push(Number(found[2]));
  }
  let broken = 0;
  for (const numbers of rows.values()) {
    const steps = numbers.slice(1).map((number, at) => ({ number, step: number - numbers[at] }));
    const even = steps.filter(({ step }) => step === 1).length;
    const odd = steps.filter(({ number, step }) => step !== 1 && number !== 1).length;
    if (even >= FEWEST_STEPS && even > odd) broken += odd;
  }
  return broken;
}

/**
 * Words that were left out of lines that were kept: a year, a name under a signature.
 *
 * @param {Object[]} words - All words of a line.
 * @param {Object[]} kept - Those of them that stay.
 * @returns {{ numbers: Object[], words: Object[] }}
 */
export function leftOut(words, kept) {
  const gone = words.filter(word => !kept.includes(word));
  return {
    numbers: gone.filter(({ text }) => NUMBER.test(text)),
    words: gone.filter(({ text }) => !NUMBER.test(text) && WORD.test(text))
  };
}

/** The words in the largest letters of a page that recognition was not sure of. */
export function unsureInHeadings(lines) {
  const tall = lines.flatMap(({ words }) => {
    const own = words.filter(({ text }) => WORD.test(text));
    return own.length ? [{ words: own, height: middleOf(own.map(w => heightOf(w.bbox))) }] : [];
  });
  if (tall.length < 3) return [];
  const usual = middleOf(tall.map(({ height }) => height));
  const most = Math.max(...tall.map(({ height }) => height));
  if (most < LARGER * usual) return [];
  const words = tall.filter(({ height }) => height > 0.8 * most).flatMap(line => line.words);
  return words.length <= LONGEST_HEADING
    ? words.filter(word => word.confidence < SURE_HEADING)
    : [];
}
