// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Quotes: where a sentence stands in its document, and which numbers and dates
 * it holds. A quote counts only when it stands in the source word for word.
 *
 * @module shared/moneyFinder/quotes
 */
import { cmp, dec } from './decimal.js';

/**
 * Collapse white space, keeping for every character its place in the original.
 * Line breaks differ between a PDF and what a reader copies; nothing else may.
 */
function collapse(text) {
  let out = '';
  const at = [];
  let gap = false;
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) {
      gap = out.length > 0;
      continue;
    }
    if (gap) {
      out += ' ';
      at.push(i - 1);
      gap = false;
    }
    out += text[i];
    at.push(i);
  }
  return { out, at };
}

/**
 * `50.00` is no quote of `1,250.00`: the words next to it go on with the same
 * number. So does `250.00` in `1 250.00`, unless the gap is wider than one
 * space (`isWide`): then the two are columns of a table.
 */
const cutsNumber = (text, start, end, isWide) =>
  (!isWide(start) &&
    /^\d{3}(?!\d)/.test(text.slice(start, start + 4)) &&
    /(?<![\d.,])\d{1,3}(?: \d{3})* $/.test(text.slice(Math.max(0, start - 16), start))) ||
  (/(?<![\d.,])\d{1,3}(?: \d{3})*$/.test(text.slice(Math.max(0, end - 16), end)) &&
    /^ \d{3}(?!\d)/.test(text.slice(end, end + 5)) &&
    !isWide(end + 1)) ||
  (/^\d/.test(text.slice(start)) && /\d[.,'’]?$/.test(text.slice(0, start))) ||
  (/\d$/.test(text.slice(0, end)) && /^[.,'’]?\d/.test(text.slice(end)));

/**
 * Find a quote in a document.
 *
 * @param {{ pages: string[] }} document
 * @param {{ quote: string, page?: number }} fact `page` counts from 1 and is tried first
 * @returns {{ page: number, start: number, end: number } | null}
 */
export function locate(document, { quote, page }) {
  const wanted = collapse(String(quote ?? '')).out;
  if (!document || !wanted) return null;
  const order = document.pages.map((_, i) => i + 1);
  if (page) order.sort((a, b) => Number(b === page) - Number(a === page));
  for (const number of order) {
    const text = document.pages[number - 1] ?? '';
    const { out, at } = collapse(text);
    const isWide = start =>
      start > 1 && /^(?:.{2,}|[\t\n\r\f])$/s.test(text.slice(at[start - 2] + 1, at[start]));
    let index = out.indexOf(wanted);
    while (index >= 0 && cutsNumber(out, index, index + wanted.length, isWide))
      index = out.indexOf(wanted, index + 1);
    if (index >= 0) {
      return { page: number, start: at[index], end: at[index + wanted.length - 1] + 1 };
    }
  }
  return null;
}

const NUMBER = /\d+(?:[.,'\u00a0\u202f ]\d{3}(?!\d))*(?:[.,]\d+)?/g;

/** Every value a written number can mean: `1.234` is 1234 in German and 1.234 in English. */
function meanings(written) {
  const text = written.replace(/['\u00a0\u202f ]/g, '');
  const found = new Set();
  const german = /^\d{1,3}(?:\.\d{3})*(?:,\d+)?$|^\d+(?:,\d+)?$/;
  const english = /^\d{1,3}(?:,\d{3})*(?:\.\d+)?$|^\d+(?:\.\d+)?$/;
  if (german.test(text)) found.add(text.replace(/\./g, '').replace(',', '.'));
  if (english.test(text)) found.add(text.replace(/,/g, ''));
  return [...found];
}

const NUMBER_WORDS = {
  1: 'one|eins?|einen?|einem|einer',
  2: 'two|zwei',
  3: 'three|drei',
  4: 'four|vier',
  5: 'five|fünf',
  6: 'six|sechs',
  7: 'seven|sieben',
  8: 'eight|acht',
  9: 'nine|neun',
  10: 'ten|zehn',
  12: 'twelve|zwölf',
  14: 'fourteen|vierzehn',
  15: 'fifteen|fünfzehn',
  20: 'twenty|zwanzig',
  21: 'twenty-one|einundzwanzig',
  25: 'twenty-five|fünfundzwanzig',
  28: 'twenty-eight|achtundzwanzig',
  30: 'thirty|dreißig|dreissig',
  45: 'forty-five|fünfundvierzig',
  60: 'sixty|sechzig',
  90: 'ninety|neunzig',
  100: 'hundred|hundert'
};

/** "within thirty days" holds 30. */
function holdsWord(text, wanted) {
  const word = Object.keys(NUMBER_WORDS).find(number => cmp(number, wanted) === 0);
  return (
    word !== undefined &&
    new RegExp(`(?<![\\p{L}-])(?:${NUMBER_WORDS[word]})(?![\\p{L}-])`, 'iu').test(text)
  );
}

/** True when the text holds this number, in German or English notation or as a word. */
export function holdsNumber(text, value) {
  const wanted = dec(value);
  if (holdsWord(text, wanted)) return true;
  const absolute = wanted.n < 0n ? { n: -wanted.n, s: wanted.s } : wanted;
  return [...String(text).matchAll(NUMBER)].some(match => {
    // "2 340,00" can be one number or the columns "2" and "340,00".
    // A space that does not break is part of a number.
    const parts = [match[0], ...match[0].split(' ')];
    return parts.some(part => meanings(part).some(meaning => cmp(meaning, absolute) === 0));
  });
}

/** True when this number stands in the text with a minus: "-12.50", "− € 12,50", "12,50-". */
export function holdsNegative(text, value) {
  const t = String(text);
  const wanted = dec(value);
  const absolute = wanted.n < 0n ? { n: -wanted.n, s: wanted.s } : wanted;
  return [...t.matchAll(NUMBER)].some(match => {
    if (!meanings(match[0]).some(meaning => cmp(meaning, absolute) === 0)) return false;
    const before = t.slice(0, match.index);
    const after = t.slice(match.index + match[0].length);
    // The dash of "RE-100" or "2024-05" joins, and so does the one of "5 - 10".
    return (
      (/\(\s?(?:€|EUR)?\s?$/i.test(before) && /^\s?(?:€|EUR)?\s?\)/i.test(after)) ||
      /(?:(?:^|[^\p{L}\p{N}])[-−–](?:€|EUR)?|(?:^\s*|[^\p{N}\s]\s+)[-−–]\s?(?:€|EUR)?\s?)$/iu.test(
        before
      ) ||
      /^\s?(?:€|EUR)?\s?[-−–](?![\p{L}\p{N}])(?!\s*\p{N})/iu.test(after)
    );
  });
}

const MONTHS = {
  januar: 1,
  january: 1,
  jan: 1,
  februar: 2,
  february: 2,
  feb: 2,
  märz: 3,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  mai: 5,
  mrz: 3,
  may: 5,
  juni: 6,
  june: 6,
  jun: 6,
  juli: 7,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sep: 9,
  oktober: 10,
  october: 10,
  okt: 10,
  oct: 10,
  november: 11,
  nov: 11,
  dezember: 12,
  december: 12,
  dez: 12,
  dec: 12
};

/**
 * The numbers of the months a text names, with or without a year: "every
 * January", "01.10.", "10/2023", "2023-10".
 *
 * @returns {Set<number>}
 */
export function monthsIn(text) {
  // A scan reads the zero of "2025" as the letter O.
  const t = String(text).replace(/(?<=\d)O(?=[\dO])/g, '0');
  const found = new Set([...datesIn(t)].map(date => Number(date.slice(5, 7))));
  for (const [word] of t.matchAll(/\p{L}{3,}/gu)) {
    // "may" is a verb too. "Oktoberindex" and "Septembers" start with their month.
    if (word === 'may') continue;
    const lower = word.toLowerCase();
    const start = Object.keys(MONTHS).find(name => name.length > 4 && lower.startsWith(name));
    const month = MONTHS[lower] ?? MONTHS[start];
    if (month) found.add(month);
  }
  for (const [, month] of t.matchAll(/(?<!\d)\d{1,2}\.\s?(\d{1,2})\.(?!\d)/g))
    found.add(Number(month));
  for (const [, month] of t.matchAll(/(?<![\d./])(\d{1,2})[/.](?:19|20)\d{2}(?!\d)/g))
    found.add(Number(month));
  for (const [, month] of t.matchAll(/(?<!\d)(?:19|20)\d{2}-(\d{2})(?!\d)/g))
    found.add(Number(month));
  if (
    /jahres(?:beginn|anfang)|(?:beginning|start) of (?:the|each|every|a) (?:calendar )?year/i.test(
      t
    )
  )
    found.add(1);
  if (/jahresende|year[- ]end|end of (?:the|each|every|a) (?:calendar )?year/i.test(t))
    found.add(12);
  // "The middle month of the quarter before" means a month without naming it.
  if (/quartal|quarter|halbjahr|half[- ]year|monatlich|monthly|(?:each|every|jeden) mon/i.test(t))
    for (let month = 1; month <= 12; month++) found.add(month);
  return found;
}

const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

const lastOf = (y, m) => new Date(Date.UTC(Number(y), Number(m), 0)).getUTCDate();
const MONTH_WORD = '\\p{L}{3,9}';
const ORDINALS = {
  first: 1,
  erstes: 1,
  second: 2,
  zweites: 2,
  third: 3,
  drittes: 3,
  fourth: 4,
  viertes: 4
};

const MONTH_NAME = `(?:${Object.keys(MONTHS).join('|')})(?!\\p{L})`;
const DAY_OF_MONTH = new RegExp(
  `(?<!\\d)\\d{1,2}(?:\\.|st|nd|rd|th)?\\s*${MONTH_NAME}|(?<!\\p{L})${MONTH_NAME}\\s+\\d{1,2}(?!\\d)`,
  'gu'
);

/**
 * A text that names a month or a day without a year: "for May", "until 31 May".
 *
 * @returns {Set<string>} the dates it holds when it is about this year
 */
export function datesInYear(text, year) {
  const found = new Set(datesIn(text));
  if (/(?:19|20)\d{2}/.test(text)) return found;
  // "from 10 May to 20 May" names days, "for May" the whole month.
  const words =
    String(text)
      .toLowerCase()
      .replace(DAY_OF_MONTH, ' ')
      .match(/\p{L}{3,9}/gu) ?? [];
  const months = words.map(word => MONTHS[word]).filter(Boolean);
  if (months.length) {
    found.add(iso(year, months[0], 1));
    found.add(iso(year, months.at(-1), lastOf(year, months.at(-1))));
  }
  for (const [, d, m] of String(text).matchAll(/(?<!\d)(\d{1,2})\.\s?(\d{1,2})\.(?!\s?\d)/g))
    if (Number(m) <= 12) found.add(iso(year, m, d));
  // "10. bis 20. Mai": the first day takes the month of the second.
  for (const [, d, word] of String(text).matchAll(
    /(?<!\d)(\d{1,2})\.?\s*(?:-|–|bis|und|to|and|until)\s*(?:zum\s*)?\d{1,2}\.?\s+(\p{L}{3,9})/giu
  ))
    if (MONTHS[word.toLowerCase()]) found.add(iso(year, MONTHS[word.toLowerCase()], d));
  for (const [, word, d] of String(text).matchAll(/(\p{L}{3,9})\s+(\d{1,2})(?!\d)/gu))
    if (MONTHS[word.toLowerCase()]) found.add(iso(year, MONTHS[word.toLowerCase()], d));
  for (const [, d, word] of String(text).matchAll(/(?<!\d)(\d{1,2})\.?\s+(\p{L}{3,9})/gu))
    if (MONTHS[word.toLowerCase()]) found.add(iso(year, MONTHS[word.toLowerCase()], d));
  return found;
}

/**
 * Every date a text holds, as `YYYY-MM-DD`. A month, a quarter or a half-year
 * holds its first and its last day: "April 2024" is a service period too.
 */
export function datesIn(text) {
  const t = String(text);
  const found = new Set();
  const month = word => MONTHS[String(word).toLowerCase()];
  const span = (y, from, to) => {
    found.add(iso(y, from, 1));
    found.add(iso(y, to, lastOf(y, to)));
  };
  const each = (pattern, use) => {
    for (const match of t.matchAll(new RegExp(pattern, 'giu'))) use(match);
  };

  each('(\\d{4})-(\\d{2})-(\\d{2})', m => found.add(m[0]));
  each('(?<!\\d)(\\d{1,2})\\.\\s?(\\d{1,2})\\.\\s?(\\d{4})', m => found.add(iso(m[3], m[2], m[1])));
  each('(\\d{1,2})/(\\d{1,2})/(\\d{4})', m => {
    // Day first or month first: both readings are possible, a reader has chosen one.
    if (Number(m[2]) <= 12) found.add(iso(m[3], m[2], m[1]));
    if (Number(m[1]) <= 12) found.add(iso(m[3], m[1], m[2]));
  });
  each('(?<![\\d.])(\\d{1,2})\\.(\\d{1,2})\\.(\\d{2})(?![\\d.])', m =>
    found.add(iso(`20${m[3]}`, m[2], m[1]))
  );
  each(`(?<!\\d)(\\d{1,2})-(\\p{L}{3,9})-(\\d{4})`, m => {
    if (month(m[2])) found.add(iso(m[3], month(m[2]), m[1]));
  });
  // "18-01-2024", day first as in the Netherlands.
  each('(?<![\\d-])(\\d{1,2})-(\\d{1,2})-(\\d{4})(?!\\d)', m => {
    if (Number(m[2]) <= 12) found.add(iso(m[3], m[2], m[1]));
  });
  // "01.04. bis 30.04.2024": the first date takes the year of the second.
  each(
    '(?<!\\d)(\\d{1,2})\\.\\s?(\\d{1,2})\\.\\s*(?:-|–|bis|und|to)\\s*(?:zum\\s*)?\\d{1,2}\\.\\s?\\d{1,2}\\.\\s?(\\d{4})',
    m => found.add(iso(m[3], m[2], m[1]))
  );
  each(
    `(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\.?\\s+(?:of\\s+)?(${MONTH_WORD})\\.?,?\\s+(\\d{4})`,
    m => {
      if (month(m[2])) found.add(iso(m[3], month(m[2]), m[1]));
    }
  );
  each(`(${MONTH_WORD})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})`, m => {
    if (month(m[1])) found.add(iso(m[3], month(m[1]), m[2]));
  });
  // "17 to 18 September 2024" and "1. Juli bis 31. Dezember 2024".
  each(
    `(?<!\\d)(\\d{1,2})\\.?\\s*(${MONTH_WORD})?\\s*(?:-|–|bis|und|to|and|until)\\s*(?:zum\\s*)?\\d{1,2}\\.?\\s+(${MONTH_WORD})\\s+(\\d{4})`,
    m => {
      const from = month(m[2]) ?? month(m[3]);
      if (from) found.add(iso(m[4], from, m[1]));
    }
  );
  each(`(?<![\\d.]\\s?)(${MONTH_WORD})\\.?\\s+(\\d{4})`, m => {
    if (month(m[1])) span(m[2], month(m[1]), month(m[1]));
  });
  each(`(${MONTH_WORD})\\s*(?:-|–|/|bis|to|through|and|und)\\s*(${MONTH_WORD})\\s+(\\d{4})`, m => {
    if (month(m[1]) && month(m[2])) span(m[3], month(m[1]), month(m[2]));
  });
  each('(?<![\\d.])(0[1-9]|1[0-2])/(\\d{4})', m => span(m[2], m[1], m[1]));
  each(
    '(?:Q([1-4])|([1-4])\\.\\s*Quartal|(first|second|third|fourth) quarter(?: of)?)\\s*/?\\s*(\\d{4})',
    m => {
      const q = Number(m[1] ?? m[2] ?? ORDINALS[m[3]?.toLowerCase()]);
      span(m[4], q * 3 - 2, q * 3);
    }
  );
  each('(?:H([12])|([12])\\.\\s*Halbjahr|(first|second) half(?: of)?)\\s*/?\\s*(\\d{4})', m => {
    const h = Number(m[1] ?? m[2] ?? ORDINALS[m[3]?.toLowerCase()]);
    span(m[4], h * 6 - 5, h * 6);
  });
  each('(?<!\\p{L})(?:Kalenderjahr|Jahr|calendar year|year)\\s+(\\d{4})', m => span(m[1], 1, 12));
  // A price table with one column for each quarter, and the year in front of the row.
  const columns = [...t.matchAll(/(?<!\p{L})(IV|I{1,3}|[1-4])\.\s*Quartal|(?<!\p{L})Q([1-4])/gu)];
  if (columns.length > 1) {
    for (const [year] of t.matchAll(/(?<![\d.,])20\d{2}(?![\d.,])/g)) {
      for (const [, name, short] of columns) {
        const q = Number(short) || ['I', 'II', 'III', 'IV'].indexOf(name) + 1 || Number(name);
        span(year, q * 3 - 2, q * 3);
      }
    }
  }
  return [...found].sort();
}
