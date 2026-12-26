// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where the texts of a document stand on its pages. A Word file does not say
 * it: only the program that lays the text out knows. So the texts are looked
 * for in the finished pages, in the order in which they stand in the file.
 */

/** Only letters and digits count: hyphens, spaces and quotes differ between file and page. */
const NOT_COMPARED = /[^\p{L}\p{N}]/gu;
const comparable = text => text.normalize('NFKC').replace(NOT_COMPARED, '').toLowerCase();

/** A short text this far away is likely another one with the same words. */
const NEAR_CHARS = 3000;
const SHORT_CHARS = 15;
/** Enough to know a text again whose end is not next to it: in columns, or on the next page. */
const START_CHARS = 24;

const MARKER = /<x\d+\/>/;
const FORMATTING = /<\/?g\d+>/g;

/** The longest piece of a text between its breaks and fields: those look different on a page. */
function longestPiece(text) {
  return text
    .replace(FORMATTING, '')
    .split(MARKER)
    .map(comparable)
    .reduce((longest, piece) => (piece.length > longest.length ? piece : longest), '');
}

/**
 * The characters of all pages as one text, and for each run of them the page
 * and the frame.
 *
 * @param {Array<{ width: number, height: number, items: Object[] }>} pages - `items`: text
 *   items of pdf.js.
 */
function joinPages(pages) {
  const runs = [];
  let text = '';
  pages.forEach(({ width, height, items }, index) => {
    for (const { str, transform, width: length, height: size } of items) {
      const characters = comparable(str || '');
      if (!characters) continue;
      const [, , , , x, y] = transform;
      // The line stands on `y`; letters such as g reach a little below it.
      const top = 1 - (y + size * 0.9) / height;
      const box = [x / width, top, length / width, (size * 1.15) / height];
      runs.push({ start: text.length, end: text.length + characters.length, page: index + 1, box });
      text += characters;
    }
  });
  return { text, runs };
}

/** The frame around runs of the first page they stand on. */
function placeOf(runs, start, end) {
  // The first run that ends after `start`.
  let low = 0;
  let high = runs.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (runs[middle].end > start) high = middle;
    else low = middle + 1;
  }
  const { page } = runs[low];
  let [left, top, right, bottom] = [1, 1, 0, 0];
  for (let at = low; runs[at]?.start < end && runs[at].page === page; at += 1) {
    const [x, y, width, height] = runs[at].box;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + width);
    bottom = Math.max(bottom, y + height);
  }
  return { page, box: [left, top, right - left, bottom - top] };
}

/**
 * @param {Object[]} pages - See `joinPages`.
 * @param {Array<{ id: number, text: string }>} texts - In the order of the file.
 * @returns {Map<number, { page: number, box: number[] }>} By id; `box` is left, top, width and
 *   height as parts of the page. A text that is not found has no entry.
 */
export function findTexts(pages, texts) {
  const { text: all, runs } = joinPages(pages);
  const places = new Map();
  let from = 0;
  for (const { id, text } of texts) {
    const whole = longestPiece(text);
    if (!whole) continue;
    const wanted = all.includes(whole) ? whole : whole.slice(0, START_CHARS);
    const next = all.indexOf(wanted, from);
    const isNear = next >= 0 && (wanted.length > SHORT_CHARS || next - from < NEAR_CHARS);
    // Headers, notes and what a program moved stand elsewhere.
    const start = isNear ? next : all.indexOf(wanted);
    if (start < 0) continue;
    if (isNear) from = next + wanted.length;
    places.set(id, placeOf(runs, start, start + wanted.length));
  }
  return places;
}
