// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Words with a line through the middle of their letters: `90.000 €` that was
 * struck out for the amount below it. Somebody who hears the page takes it for
 * valid, so the tags say `gestrichen: 90.000 €`.
 *
 * @module services/documents/accessibility/engine/struckText
 */
import { spell } from './readingView.js';
import { sayLetters } from './saidLetters.js';
import { nearIn } from './touching.js';

const SAYS = {
  de: 'gestrichen',
  en: 'struck out',
  fr: 'barré',
  it: 'barrato',
  es: 'tachado',
  nl: 'doorgehaald'
};
const IN_PICTURES = new Set(['Figure', 'Formula', 'Artifact']);
/** Where the line runs, and how thick it is, in the size of the letters. */
const LOWEST = 0.14;
const HIGHEST = 0.5;
const THICKEST = 0.16;
/** How far it may go on beside the words. Longer lines part rows, or are to be written on. */
const LONGEST_END = 1.6;

const isWhite = color => !color || color.every(value => value >= 250);
const isSign = ({ code }) => /[\p{L}\p{N}\p{S}]/u.test(String.fromCodePoint(code || 32));

/** Thin boxes of a page: `rects` are drawn in one go. */
function linesOf({ shapes }) {
  return shapes.flatMap(shape => {
    const { box, rects, isPicture, isShading, isFilled, isLine, hasCurves, color, lineColor } =
      shape;
    if (isPicture || isShading || hasCurves || (isFilled === false && !isLine)) return [];
    if (isWhite(isFilled === false ? lineColor : color)) return [];
    return (rects?.length > 1 ? rects : [box]).filter(
      ([l, b, r, t]) => Math.min(r - l, t - b) < 3 && Math.max(r - l, t - b) > 4
    );
  });
}

/** A letter or a box along the text of the letter: `[from, to]`, and how far up from its line. */
function along({ x, y, text: { matrix, fontSize } }) {
  const length = Math.hypot(matrix[0], matrix[1]) || 1;
  const [cos, sin] = [Math.round(matrix[0] / length), Math.round(matrix[1] / length)];
  const isStraight = Math.abs(matrix[0] / length - cos) + Math.abs(matrix[1] / length - sin) < 0.02;
  const size = fontSize * Math.hypot(matrix[2], matrix[3]) || 1;
  const place = ([l, b, r, t]) => {
    const across = [l, r].flatMap(u => [b, t].map(v => (u - x) * cos + (v - y) * sin));
    const up = [l, r].flatMap(u => [b, t].map(v => (v - y) * cos - (u - x) * sin));
    return {
      from: Math.min(...across),
      to: Math.max(...across),
      low: Math.min(...up),
      high: Math.max(...up)
    };
  };
  return isStraight ? { size, place } : null;
}

/** The letters each line goes through, when it is made for them. */
function struckOn(page) {
  const struck = new Set();
  const letters = page.characters.filter(({ code }) => code > 32);
  const lines = linesOf(page);
  if (!lines.length || lines.length > 5000) return struck;
  const lettersNear = nearIn(letters);
  for (const line of lines) {
    const near = lettersNear(line, 2).filter(
      ({ box }) =>
        box[0] < line[2] + 2 && box[2] > line[0] - 2 && box[1] < line[3] + 2 && box[3] > line[1] - 2
    );
    const own = near.filter(letter => {
      const way = along(letter);
      if (!way) return false;
      const { low, high, from, to } = way.place(line);
      const { from: start, to: end } = way.place(letter.box);
      const middle = (low + high) / 2;
      return (
        to - from > high - low &&
        high - low < Math.max(1, THICKEST * way.size) &&
        middle > LOWEST * way.size &&
        middle < HIGHEST * way.size &&
        (start + end) / 2 > from &&
        (start + end) / 2 < to
      );
    });
    if (own.filter(isSign).length < 2) continue;
    const [first] = own;
    const { size, place } = along(first);
    const range = place(line);
    const places = own.map(({ box }) => place(box));
    const [start, end] = [
      Math.min(...places.map(({ from }) => from)),
      Math.max(...places.map(({ to }) => to))
    ];
    const covered = places.reduce((sum, { from, to }) => sum + to - from, 0);
    const isFull = covered > 0.6 * (end - start);
    const isTight = start - range.from < LONGEST_END * size && range.to - end < LONGEST_END * size;
    // Nobody strikes out half a word: such a line crosses it by chance, as on a map.
    const isCut = near.some(letter => {
      if (own.includes(letter) || !/[\p{L}\p{N}]/u.test(String.fromCodePoint(letter.code)))
        return false;
      const { low, high, from, to } = place(letter.box);
      const isLevel = low < 0.5 * size && high > 0.2 * size;
      return isLevel && from < end + 0.12 * size && to > start - 0.12 * size;
    });
    if (isFull && isTight && !isCut) for (const letter of own) struck.add(letter);
  }
  return struck;
}

/**
 * @param {Object} plan - Is changed.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {number[]} The pages with struck words that could not be given a word.
 */
export function sayStruckText(plan, pages) {
  const struck = new Map(pages.map(page => [page.index, struckOn(page)]));
  if ([...struck.values()].every(({ size }) => !size)) return [];
  const idOf = ({ page, text: { key }, at }) => `${page} ${key} ${at}`;
  const marked = new Set();
  for (const page of pages) {
    const counts = new Map();
    for (const letter of page.characters) {
      const at = counts.get(letter.text.key) || 0;
      counts.set(letter.text.key, at + 1);
      if (struck.get(page.index).has(letter))
        marked.add(idOf({ page: page.index, text: letter.text, at }));
    }
  }
  const said = new Set();
  const runsIn = letters => {
    const runs = [];
    letters.forEach((letter, at) => {
      if (!marked.has(idOf(letter))) return;
      const run = runs.at(-1);
      const isNext = run && letters.slice(run.to, at).every(({ code }) => code <= 32);
      if (isNext) run.to = at + 1;
      else runs.push({ from: at, to: at + 1 });
    });
    return runs;
  };
  const word = SAYS[String(plan.language || '').slice(0, 2)] || SAYS.en;
  const wordsOf = letters => {
    for (const letter of letters) said.add(idOf(letter));
    return `${word}: ${spell(letters).replace(/\s+/g, ' ').trim()} `;
  };
  sayLetters(plan, pages, { runsIn, wordsOf });
  // What is drawn in a picture is told by its description.
  const left = new Set();
  const visit = ({ role, alt, content, children }) => {
    if (alt || IN_PICTURES.has(role)) return;
    for (const { page, keys = [], from = 0, to = Infinity } of content || []) {
      const isLeft = id => {
        const [on, key, at] = id.split(' ');
        return Number(on) === page && keys.includes(key) && at >= from && at < to;
      };
      if (keys.length && unsaid.some(isLeft)) left.add(page);
    }
    children?.forEach(visit);
  };
  const unsaid = [...marked].filter(id => !said.has(id));
  if (unsaid.length) plan.children.forEach(visit);
  return [...left];
}
