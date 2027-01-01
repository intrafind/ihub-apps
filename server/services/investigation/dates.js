// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Finds date expressions in German and English text. Relative dates are found, not resolved. */

const MONTHS = {
  januar: 1,
  jan: 1,
  january: 1,
  februar: 2,
  feb: 2,
  february: 2,
  märz: 3,
  maerz: 3,
  mrz: 3,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  mai: 5,
  may: 5,
  juni: 6,
  jun: 6,
  june: 6,
  juli: 7,
  jul: 7,
  july: 7,
  august: 8,
  aug: 8,
  september: 9,
  sept: 9,
  sep: 9,
  oktober: 10,
  okt: 10,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  dezember: 12,
  dez: 12,
  december: 12,
  dec: 12
};
const NAMES = Object.keys(MONTHS)
  .sort((a, b) => b.length - a.length)
  .join('|');
const pad = n => String(n).padStart(2, '0');
/** How far ahead a year of two digits may lie, as in the end of a contract. Later ones are past. */
const YEARS_AHEAD = 5;
const year4 = y => {
  if (y?.length !== 2) return y;
  return (+y > (new Date().getFullYear() % 100) + YEARS_AHEAD ? '19' : '20') + y;
};
const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const valid = (d, m, y) =>
  m >= 1 && m <= 12 && d >= 1 && d <= DAYS[m - 1] && !(y && m === 2 && d === 29 && !isLeap(+y));
const isLeap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** Whether an ISO date of day, month or year precision exists in the calendar. */
export function isRealDate(iso) {
  const [, y, m = 1, d = 1] = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(iso) || [];
  return Boolean(y) && valid(+d, +m, y);
}

const RELATIVE =
  /\b(?:am (?:folge|vor|nächsten |selben |gleichen |darauffolgenden )tag|am (?:nächsten|selben|gleichen|darauffolgenden|folgenden) (?:tag|morgen|abend)|tags (?:darauf|zuvor)|einen tag (?:später|zuvor|davor)|(?:zwei|drei|vier|fünf|sechs|\d+) tage (?:später|danach|zuvor|davor)|am tag (?:nach|vor|danach|darauf|davor)|vorgestern|gestern|heute|eine woche (?:später|zuvor|danach)|(?:two|three|four|five|six|\d+) days (?:later|after|before|earlier)|(?:a|one) week (?:later|after|before|earlier)|(?:the )?(?:next|following|previous|same) day|yesterday|today|tomorrow)\b/giu;

/**
 * @param {string} text
 * @returns {Array<{ text: string, index: number, day?: number, month?: number, year?: string, iso?: string, relative?: boolean }>}
 */
export function findDates(text) {
  const found = [];
  const push = (match, day, month, year) => {
    const y = year4(year);
    if (month !== undefined && !valid(day ?? 1, month, y)) return;
    const iso = y && month ? [y, pad(month), day && pad(day)].filter(Boolean).join('-') : undefined;
    found.push({ text: match[0].trim(), index: match.index, day, month, year: y, iso });
  };
  let m;
  // "21.03. 14:30", "21.03. 10 Uhr" and "21.03. 10 Personen" name no year.
  const numeric =
    /(?<![\d.,])(\d{1,2})\.\s?(\d{1,2})\.(?:(?:\s?(\d{4})|(\d{2}))(?!\d|[.,:]\d|\s*(?:Uhr|h)\b))?/g;
  while ((m = numeric.exec(text))) push(m, +m[1], +m[2], m[3] || m[4]);
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
  while ((m = iso.exec(text))) push(m, +m[3], +m[2], m[1]);
  const slash = /\b(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/g;
  while ((m = slash.exec(text))) push(m, +m[2], +m[1], m[3]);
  const named = new RegExp(
    '(?<!\\p{L})(?:(\\d{1,2})\\.?\\s+)?(' +
      NAMES +
      ')\\.?(?!\\p{L})(?:\\s+(\\d{1,2})(?!\\d|:)(?:st|nd|rd|th)?)?(?:,?\\s+(\\d{4}))?',
    'giu'
  );
  while ((m = named.exec(text))) {
    if (!m[1] && !m[3] && !m[4]) {
      if (
        !/^(januar|februar|märz|april|juni|juli|august|september|oktober|november|dezember)/i.test(
          m[2]
        )
      )
        continue;
    }
    push(m, m[1] ? +m[1] : m[3] ? +m[3] : undefined, MONTHS[m[2].toLowerCase()], m[4]);
  }
  while ((m = RELATIVE.exec(text))) found.push({ text: m[0], index: m.index, relative: true });
  RELATIVE.lastIndex = 0;
  return found.sort((a, b) => a.index - b.index);
}

const WEEKDAYS = [
  /\b(?:sonntag|sunday)/i,
  /\b(?:montag|monday)/i,
  /\b(?:dienstag|tuesday)/i,
  /\b(?:mittwoch|wednesday)/i,
  /\b(?:donnerstag|thursday)/i,
  /\b(?:freitag|friday)/i,
  /\b(?:samstag|sonnabend|saturday)/i
];
/** Weekdays a text names, 0 is Sunday. */
export const weekdaysIn = text => WEEKDAYS.flatMap((w, i) => (w.test(text) ? [i] : []));
export const weekdayOf = iso =>
  /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(iso + 'T12:00:00Z').getUTCDay() : undefined;

/** Whether an ISO date (day, month or year precision) is said by the text itself. */
export function dateIsIn(isoDate, text) {
  const [y, mo, d] = String(isoDate).split('-');
  return (
    findDates(text).some(f => {
      if (f.relative) return false;
      if (f.year && f.year !== y) return false;
      if (mo && f.month !== +mo) return false;
      if (d && f.day !== +d) return false;
      return true;
    }) ||
    (!mo && new RegExp('\\b' + y + '\\b').test(text))
  );
}

const REFERS = /\b(?:vom|bis|auf den|zum|of|dated|until|to)\s+(?:\p{L}+,?\s+den\s+)?$/iu;
const OPENS_RANGE = /^\s*(?:bis|[-–]|to|until)\s+\d/;

/**
 * Whether a text names the day as such: not as the day of another document ("die Angaben vom
 * 11.04.") and not as an end of a period.
 */
export function namesDay(isoDate, text) {
  const [year, month, day] = String(isoDate).split('-');
  return findDates(text).some(
    f =>
      f.month === Number(month) &&
      f.day === (day ? Number(day) : undefined) &&
      (!f.year || f.year === year) &&
      !REFERS.test(text.slice(0, f.index)) &&
      !OPENS_RANGE.test(text.slice(f.index + f.text.length))
  );
}

export const hasDate = text => findDates(text).length > 0 || weekdaysIn(text).length > 0;
