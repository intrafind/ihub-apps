// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Seeded random numbers, dates and text checks the tasks of the harness comparison share. */

/** A random generator that gives the same numbers for the same seed. */
export function rng(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (low, high) => low + Math.floor(next() * (high - low + 1));
  const pick = list => list[int(0, list.length - 1)];
  const shuffle = list => {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = int(0, i);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };
  return { next, int, pick, shuffle };
}

/** Every way the amount may be written: 1234.5, 1,234.50, 1.234,50, 1 234,50, rounded to euros. */
export function amountPattern(value, { rounded = true } = {}) {
  const cents = Math.round(value * 100);
  const euros = String(Math.trunc(cents / 100));
  const rest = String(cents % 100).padStart(2, '0');
  const grouped = euros.replace(/\B(?=(\d{3})+(?!\d))/g, String.raw`[.,'\s\u00a0\u202f]?`);
  const tail = rest.endsWith('0') ? `${rest[0]}0?` : rest;
  const exact = rest === '00' ? `${grouped}(?:[.,]00?)?` : `${grouped}[.,]${tail}`;
  const whole = String(Math.round(value)).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    String.raw`[.,'\s\u00a0\u202f]?`
  );
  // "1 857.20" is not 857.20: three digits after a space may be the end of a longer number.
  const before = /^\d{3}(?!\d)/.test(euros)
    ? String.raw`(?<![\d.,]|(?<![\d.,])\d{1,3}[ \u00a0\u202f])`
    : String.raw`(?<![\d.,])`;
  return String.raw`${before}(?:${exact}${rounded ? `|${whole}` : ''})(?![\d]|[.,]\d)`;
}

const MONTHS = [
  ['january', 'januar', 'jan'],
  ['february', 'februar', 'feb'],
  ['march', 'märz', 'mar'],
  ['april', 'april', 'apr'],
  ['may', 'mai', 'may'],
  ['june', 'juni', 'jun'],
  ['july', 'juli', 'jul'],
  ['august', 'august', 'aug'],
  ['september', 'september', 'sep'],
  ['october', 'oktober', 'oct'],
  ['november', 'november', 'nov'],
  ['december', 'dezember', 'dec']
];

/** Every way an ISO date may be written in an English or German text, without a year or with the right one. */
export function datePattern(iso) {
  const [year, month, day] = iso.split('-').map(Number);
  const names = `(?:${MONTHS[month - 1].join('|')})\\.?`;
  const d = `0?${day}`;
  const m = `0?${month}`;
  const noOtherYear = String.raw`(?!,?\s+(?!${year}\b)\d{4}\b)`;
  return [
    iso,
    String.raw`\b${d}(?:st|nd|rd|th)?\.?\s+(?:of\s+)?${names}(?![a-zä.])${noOtherYear}`,
    String.raw`${names}\s+${d}(?:st|nd|rd|th)?\b${noOtherYear}`,
    String.raw`\b${d}\.\s?${m}\.(?:\s?(?:${year}|${year % 100})\b)?(?!\d|\s?\d{4}\b)`,
    String.raw`\b${d}/${m}/${year}\b`,
    String.raw`\b${m}/${d}/${year}\b`
  ].join('|');
}

const has = (text, pattern) => new RegExp(pattern, 'iu').test(text);

/** Passes when the answer matches the pattern. */
export const says = (name, pattern, weight = 1) => ({
  name,
  weight,
  test: ({ answer }) => has(answer, pattern)
});

/** Passes when the answer does not match the pattern and is not empty. */
export const silent = (name, pattern, weight = 1) => ({
  name,
  weight,
  test: ({ answer }) => answer.trim() !== '' && !has(answer, pattern)
});

/** Passes when the label and the value stand in one line, or within a few characters. */
export const pairs = (name, label, value, weight = 1) => ({
  name,
  weight,
  test: ({ answer }) =>
    answer.split('\n').some(line => has(line, label) && has(line, value)) ||
    has(answer, `(?:${label})[^]{0,80}?(?:${value})`)
});

/** The number of words in a text, without Markdown marks. */
export const wordCount = text => (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’.,-]*/gu) || []).length;

/** The ids after the last `RESULT:` of the answer, or null without such a line. */
export function resultIds(answer) {
  const lines = answer.split('\n').filter(line => /RESULT\s*:/i.test(line));
  if (lines.length === 0) return null;
  const list = lines.at(-1).replace(/^.*?RESULT\s*:/i, '');
  return new Set(
    list
      .split(/[,;]/)
      .map(id => id.replace(/[*`_\s]/g, '').replace(/\.$/, ''))
      .filter(Boolean)
  );
}

/** One check per expected id, and one that no other id is named. */
export function idSet(expected, { extraWeight = 2 } = {}) {
  return [
    ...expected.map(id => ({
      name: `finds ${id}`,
      weight: 1,
      test: ({ answer }) => resultIds(answer)?.has(id) === true
    })),
    {
      name: 'names nothing else',
      weight: extraWeight,
      test: ({ answer }) => {
        const ids = resultIds(answer);
        return Boolean(ids) && ids.size > 0 && [...ids].every(id => expected.includes(id));
      }
    }
  ];
}

/** The last JSON value in an answer: a fenced block, or the outermost brackets. */
export function jsonOf(answer) {
  const fences = [...answer.matchAll(/```(?:json)?\s*\n([^]*?)```/g)].map(match => match[1]);
  const open = answer.search(/[[{]/);
  const close = Math.max(answer.lastIndexOf(']'), answer.lastIndexOf('}'));
  const candidates = [...fences.reverse(), open >= 0 ? answer.slice(open, close + 1) : ''];
  for (const text of candidates) {
    try {
      return JSON.parse(text);
    } catch {
      // The next candidate.
    }
  }
  return null;
}

/** ISO date of a UTC time. */
export const iso = date => date.toISOString().slice(0, 10);
