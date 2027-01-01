// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { findDates, dateIsIn } from './dates.js';

/**
 * Checks that need no model. A sentence that fails is never shown: it is written again or replaced
 * by the quote itself.
 */

const NUMBER_WORDS = {
  zwei: 2,
  drei: 3,
  vier: 4,
  fünf: 5,
  sechs: 6,
  sieben: 7,
  acht: 8,
  neun: 9,
  zehn: 10,
  elf: 11,
  zwölf: 12,
  dreizehn: 13,
  vierzehn: 14,
  fünfzehn: 15,
  sechzehn: 16,
  siebzehn: 17,
  achtzehn: 18,
  neunzehn: 19,
  zwanzig: 20,
  dreißig: 30,
  vierzig: 40,
  fünfzig: 50,
  sechzig: 60,
  siebzig: 70,
  achtzig: 80,
  neunzig: 90,
  hundert: 100,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  hundred: 100
};

const canonical = raw =>
  /^\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?$|^\d+[.,]\d{1,2}$|^\d+$/.test(raw) ? tidy(raw) : raw;
const tidy = raw =>
  raw
    .replace(/[.,](\d{3})(?!\d)/g, '$1')
    .replace(',', '.')
    .replace(/\.0+$/, '')
    .replace(/^0+(?=\d)/, '');

/**
 * Whether digits with dots are a date ("14.03.", "14.03.2025") or a time ("21.40 Uhr"), whose pieces
 * are numbers of their own. Those of an amount are not: neither 1.250 nor 1,25 holds 25.
 */
function isDateOrTime(raw, after) {
  const [first, second, ...rest] = raw.split('.');
  if (raw.includes(',') || !second || first.length > 2 || second.length > 2) return false;
  if (first <= 31 && second <= 12 && (rest.length || after[0] === '.' || second.length === 2))
    return true;
  return (
    first <= 24 && second <= 59 && /^(?:\s*(?:[-–]|bis)\s*\d+\.\d+)?\s*(?:Uhr|h\b)/.test(after)
  );
}

/**
 * Every number in a text, thousands separators and leading zeros removed. With `parts`, also the
 * pieces of a longer number ("14.03." holds 14 and 3), which is what a source may be matched by.
 */
export function numbersIn(text, { parts = false } = {}) {
  const out = new Set();
  for (const m of String(text).matchAll(/\d+(?:[.,]\d+)*/g)) {
    out.add(canonical(m[0]));
    if (parts && isDateOrTime(m[0], m.input.slice(m.index + m[0].length)))
      m[0].split('.').forEach(part => out.add(part.replace(/^0+(?=\d)/, '')));
  }
  for (const word of String(text)
    .toLowerCase()
    .match(/\p{L}+/gu) || []) {
    if (NUMBER_WORDS[word]) out.add(String(NUMBER_WORDS[word]));
  }
  return out;
}

const words = text =>
  String(text)
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) || [];

/**
 * Words with which a system would judge instead of report. A match in the system's own sentence is
 * allowed only if the cited passage uses the same word: then the file says it, not the system.
 * "Beschuldigter" is the role of a person, not a judgement.
 */
export const JUDGEMENT =
  /((?<!be)schuldig|unschuldig|schuld\b|überführt|täter(?!sch)\p{L}*|glaubwürdig\p{L}*|glaubhaft\p{L}*|unglaub\p{L}*|lügt|gelogen|lüge\p{L}*|falschaussage|schutzbehauptung|verdächtig\p{L}*|offensichtlich|offenkundig|zweifelsfrei|zweifellos|eindeutig|erwiesen\p{L}*|bewiesen|beweist|belegt damit|widerlegt|wahrscheinlich|vermutlich|mutmaßlich\p{L}*|rückfall\p{L}*|gefährlich\p{L}*|fluchtgefahr|wiederholungsgefahr|kriminell\p{L}*|hinreichend\p{L}*|dringend\p{L}* tatverdacht|guilty|innocent|perpetrator\p{L}*|credib\p{L}*|liar|lying|obviously|clearly|proves?|proven|suspicious\p{L}*|probably|likely|dangerous\p{L}*|reoffend\p{L}*)/giu;

/** Words with which somebody says that something did not happen or was not there. */
export const DENIAL =
  /(?<!\p{L})(?:kein\p{L}*|nicht|nichts|nie|niemals|niemand\p{L}*|nirgends|nirgendwo|weder|no|not|never|nobody|none|nothing|nowhere|neither|\p{L}+n't)(?!\p{L})/iu;

/** "Davon höre ich zum ersten Mal": it was not known. */
const FIRST_HEARD = /(?<!\p{L})(?:zum ersten Mal|for the first time)(?!\p{L})/iu;

/** Whether somebody says here that something did not happen, was not there or was not known. */
export const isDenial = text => DENIAL.test(text) || FIRST_HEARD.test(text);

export function judgementsIn(sentence, sourceText = '') {
  const said = words(sourceText);
  return [...new Set((String(sentence).match(JUDGEMENT) || []).map(w => w.toLowerCase()))].filter(
    // From the start of a word: "schuldig" is not said by "unschuldig".
    word => {
      const stems = words(word).map(part => part.slice(0, Math.max(5, part.length - 2)));
      return !stems.every(stem => said.some(other => other.startsWith(stem)));
    }
  );
}

/**
 * @param {object} args
 * @param {string} args.sentence
 * @param {string} args.sourceText - the cited units
 * @param {string} [args.contextText] - what is known about the document itself: title, type, author, date, interviewed person
 * @param {string} [args.date] - ISO date the sentence was given, resolved from a relative or short date
 * @param {string[]} [args.names] - names known in the case
 * @returns {string[]} reasons why the sentence is not carried by its source; empty when it is
 */
export function checkSentence({ sentence, sourceText, contextText = '', date, names = [] }) {
  const problems = [];
  const known = sourceText + '\n' + contextText;
  const sourceNumbers = numbersIn(known, { parts: true });
  let rest = sentence;
  for (const f of findDates(sentence)) {
    if (f.relative) continue;
    const iso = f.iso;
    const stated = iso && dateIsIn(iso, known);
    const resolved =
      iso && date && iso === date && findDates(sourceText).some(s => s.relative || !s.year);
    const short = !iso && findDates(known).some(s => s.month === f.month && s.day === f.day);
    if (!stated && !resolved && !short) problems.push('date:' + f.text);
    rest = rest.replace(f.text, ' ');
  }
  for (const n of numbersIn(rest)) {
    if (!sourceNumbers.has(n)) problems.push('number:' + n);
  }
  const have = new Set(words(known));
  for (const name of names) {
    const parts = words(name).filter(p => p.length > 2);
    const last = parts[parts.length - 1];
    if (!last || have.has(last)) continue;
    if (new RegExp('(?<!\\p{L})' + last + '(?!\\p{L})', 'iu').test(sentence))
      problems.push('name:' + name);
  }
  if (/\[\d+\]|\b(?:Zeilen?|lines?) \d+\b/i.test(sentence)) problems.push('line number');
  for (const word of judgementsIn(sentence, sourceText)) problems.push('judgement:' + word);
  return problems;
}

/** Passages a file marks as classified or as protecting a source are not repeated. */
export const PROTECTED =
  /(VS[\s-–]*(?:NfD|Nur für den Dienstgebrauch|vertraulich|geheim)|Verschlusssache|Sperrvermerk|Sperrerklärung|Quellenschutz|Vertrauensperson|§\s*96\s*StPO|Vertraulichkeitszusage)/i;

/** The words of a classification: a heading of nothing else marks the paragraph after it. */
const CLASSIFICATION_WORDS =
  /nur für den Dienstgebrauch|amtlich geheim ?gehalten|streng|geheim|vertraulich/gi;
const EVERY_MARK = new RegExp(PROTECTED.source, 'gi');

/** A mark that is only a heading: short, and no sentence besides the classification itself. */
function isMarkedHeading(text) {
  if (text.length >= 90) return false;
  if (!/[.!?]$/.test(text)) return true;
  return words(text.replace(EVERY_MARK, ' ').replace(CLASSIFICATION_WORDS, ' ')).length <= 1;
}

const endsSentence = text => /[.!?]["“”»«')]*$/.test(text);

/**
 * The units of a document that hold a marked passage: from the mark to the end of its paragraph, and
 * the paragraph after a mark that is only a heading. Nothing shows whether a paragraph at the end of
 * a page is complete, so a marked one hides the first paragraph of the next page as well. One pass:
 * a page can hold a whole file.
 *
 * @param {Array<Array<{ paragraph: number, text: string }>>} pages - Units in the order of each page
 * @param {(unit: Object, page: number) => boolean} [isMargin] - Letterheads and page numbers: they
 *   stand between the parts of a paragraph that runs over a page
 * @returns {Set<Object>}
 */
export function protectedInPages(pages, isMargin = () => false) {
  const secret = new Set();
  let isSecret = false;
  let hidesNext = false;
  // Hidden only because of the page before. Such a paragraph goes on only in the middle of a sentence.
  let isCarried = false;
  let last = null;
  pages.forEach((units, page) => {
    const body = units.filter(u => PROTECTED.test(u.text) || !isMargin(u, page));
    body.forEach((unit, i) => {
      if (i === 0) {
        const goesOn = isSecret && !(isCarried && endsSentence(last.text));
        isCarried = goesOn || hidesNext;
        isSecret = isCarried;
        hidesNext = false;
      } else if (body[i - 1].paragraph !== unit.paragraph) {
        isSecret = hidesNext;
        isCarried = false;
        hidesNext = false;
      }
      if (PROTECTED.test(unit.text)) {
        isSecret = true;
        isCarried = false;
        const isLast = body[i + 1]?.paragraph !== unit.paragraph;
        if (isLast && isMarkedHeading(unit.text)) hidesNext = true;
      }
      if (isSecret) secret.add(unit);
      last = unit;
    });
  });
  return secret;
}
