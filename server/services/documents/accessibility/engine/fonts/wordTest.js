// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tells German and English text from letters in a senseless order, without a
 * list of words.
 *
 * About 150 pairs of letters make up more than 80 % of every German or English
 * text. In text whose letters were mixed up they make up 25 %, and never more
 * than half.
 *
 * @module services/documents/accessibility/engine/fonts/wordTest
 */

/** The letters that often come behind each letter, without accents. */
const PAIRS = Object.entries({
  a: 'bcdgilmnprstu',
  b: 'ei',
  c: 'aehkort',
  d: 'aeio',
  e: 'acdhilmnrstvx',
  f: 'eiou',
  g: 'er',
  h: 'aeilort',
  i: 'cdeglnost',
  k: 'eot',
  l: 'aeilost',
  m: 'aeiop',
  n: 'adeginostu',
  o: 'dflmnprtuvw',
  p: 'aelprt',
  r: 'adeinostuy',
  s: 'acehiopst',
  t: 'aehiorsz',
  u: 'cflmnprst',
  v: 'eo',
  w: 'aehi',
  y: 'o',
  z: 'eu'
});
const USUAL = new Set(PAIRS.flatMap(([first, others]) => [...others].map(each => first + each)));

const READS_WELL = 0.7;
const READS_BADLY = 0.55;

const withoutAccents = word =>
  word.normalize('NFKD').replace(/\p{M}/gu, '').replaceAll('ß', 'ss').toLowerCase();

/** @returns {{ pairs: number, share: number }} How many pairs of letters there are, and are usual. */
export function pairsOf(text) {
  let [pairs, usual] = [0, 0];
  for (const word of withoutAccents(text).match(/[a-z]{2,}/g) ?? []) {
    for (let at = 1; at < word.length; at += 1) {
      pairs += 1;
      if (USUAL.has(word[at - 1] + word[at])) usual += 1;
    }
  }
  return { pairs, share: pairs ? usual / pairs : 0 };
}

/** Text recognition leaves up to a fifth of odd words on a good scan with pictures and tables. */
const MOST_ODD = 0.25;
const FEWEST_WORDS = 30;

/** @returns {boolean} Whether a text is surely made of words. */
export function readsWell(text, fewest = 20) {
  const { pairs, share } = pairsOf(text);
  return pairs >= fewest && share >= READS_WELL;
}

/** @returns {boolean} Whether a text is surely not made of words. */
export function readsBadly(text, fewest = 20) {
  const { pairs, share } = pairsOf(text);
  return pairs >= fewest && share < READS_BADLY;
}

/** Short words, and short signs that stand alone in many texts. */
const SHORT = new Set(
  (
    'ab am an da du er es im in ja je ob so um wo zu ca nr st dr str abs art bzw ggf inkl mwst tel ' +
    'fax www ust kfz pkw lkw gmbh mbh ev as at be by do go he if is it me my no of on or to up us ' +
    'we vs de la le et en un du il au ce ne km cm mm kg qm ha mio mrd uhr eg ag kg ii iii iv vi vii viii'
  ).split(' ')
);
const VOWEL = /[aeiouyäöüáàâéèêëíîóôúû]/i;
/** A sign or a figure between two letters, or a capital behind a small letter in a longer word. */
const BROKEN =
  /\p{L}[^\p{L}\p{N}\s\-–/.'’&@_:()\u00ad\ufffe]+\p{L}|\p{Ll}\d+\p{L}|\p{Ll}\p{Lu}\p{Ll}/u;

/** @returns {boolean} Whether a word has letters or signs that no word has. */
export function isOddWord(token) {
  if (token.includes('\ufffd') || BROKEN.test(token)) return true;
  const letters = token.replace(/[^\p{L}]/gu, '');
  if (SHORT.has(letters.toLowerCase())) return false;
  if (letters.length < 3) return !/\d/.test(token);
  // Names of offices and laws are written in capitals, and some have no vowel.
  if (letters === letters.toUpperCase() && letters.length < 6) return false;
  if (!VOWEL.test(letters)) return true;
  const { pairs, share } = pairsOf(letters);
  return pairs >= 3 && share < 0.4;
}

/**
 * @param {string} text - With spaces between the words.
 * @returns {{ words: number, share: number }} How many words there are, and are none.
 */
export function oddWordsOf(text) {
  const words = text.split(/\s+/).filter(token => /\p{L}|\ufffd/u.test(token));
  const odd = words.filter(isOddWord).length;
  return { words: words.length, share: words.length ? odd / words.length : 0 };
}

/** @returns {boolean} Whether recognised text has so many odd words that a person has to look. */
export function isBadlyRecognised(text) {
  const { words, share } = oddWordsOf(text);
  return words >= FEWEST_WORDS && share >= MOST_ODD;
}
