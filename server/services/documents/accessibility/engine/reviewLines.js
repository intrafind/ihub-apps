// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The pieces of a block: every line of print in it, cut where a wide gap is.
 * Whoever looks at a page names them by number to say where the rows and the
 * columns of a table are.
 *
 * @module services/documents/accessibility/engine/reviewLines
 */

/** Of the size of the letters: a wider gap is one between two columns. */
const GAP = 1.5;
/** A narrower one is one too, when it is so much wider than the others of its line. */
const NARROW_GAP = 0.7;
const WIDER = 2.2;
/** Between two words, when a line has no other gaps to compare with. */
const USUAL_GAP = 0.3;
const LEAST_GAP = 0.12;
/** The line between two cells, which a text recognition took for a letter: `9,00) 1 5,00`, `7,001 6,00`. */
const BORDER = /(?:\d[,.]\d\d\)? [|1Il!]|\d[,.]\d\d[|1Il!])$/;
/** Letters of heads and values that stand each in a column of their own when they are drawn far apart. */
const SHORT = 4;
/** More words than this are a text and no heads. */
const MOST_WORDS = 40;
const AMOUNT = /^\d+[,.]\d\d(?!\d)/;

const around = (box, other) =>
  box
    ? [
        Math.min(box[0], other[0]),
        Math.min(box[1], other[1]),
        Math.max(box[2], other[2]),
        Math.max(box[3], other[3])
      ]
    : [...other];

/** Which way a text runs, as quarter turns against the clock. */
const turnOf = ([a, b]) => (Math.round(Math.atan2(b, a) / (Math.PI / 2)) + 4) % 4;

/**
 * A box as somebody sees it who turned the page so that its text runs from left to right:
 * `[left, bottom, right, top]`.
 */
export const turned = ([left, bottom, right, top], turn) =>
  [
    [left, bottom, right, top],
    [bottom, -right, top, -left],
    [-right, -top, -left, -bottom],
    [-top, left, -bottom, right]
  ][turn];

const isSameLine = (line, { box }, turn, size) => {
  if (!line || line.turn !== turn) return false;
  const [before, own] = [turned(line.last, turn), turned(box, turn)];
  const height = Math.max(size, line.size);
  const isLevel = Math.abs(before[1] + before[3] - own[1] - own[3]) < height;
  return isLevel && own[0] - before[2] < GAP * height && own[0] > before[0] - 0.5 * height;
};

/** Where the words of a line begin, and its end. */
const startsOf = gaps => [
  ...gaps.flatMap((gap, at) => (!at || gap > LEAST_GAP ? [at] : [])),
  gaps.length
];
const isShortWords = (letters, gaps) => {
  const starts = startsOf(gaps);
  return starts.every((start, at) => !at || start - starts[at - 1] <= SHORT);
};

/** The letters as they stand in a plan: `{ page, keys, from, to }`. */
function contentOf(letters) {
  const content = [];
  for (const { page, key, at } of letters) {
    const item = content.at(-1);
    if (item?.keys[0] === key && item.to <= at) item.to = at + 1;
    else content.push({ page, keys: [key], from: at, to: at + 1 });
  }
  return content;
}

/**
 * The words of a piece, each a piece of its own: heads that stand close together, such as three years,
 * can be one line for the reader and three columns for the eye.
 */
function wordsOf(letters, gaps, turn) {
  const starts = startsOf(gaps);
  if (starts.length < 3 || starts.length > MOST_WORDS) return [];
  return starts.slice(0, -1).map((start, at) => {
    const own = letters.slice(start, starts[at + 1]);
    return {
      turn,
      box: own.map(({ box }) => box).reduce(around, null),
      text: own.map(({ code }) => String.fromCodePoint(code)).join(''),
      gap: gaps[start],
      content: contentOf(own)
    };
  });
}

/** A line of print cut where two columns meet closely. In a justified text all gaps are wide. */
function cutLine({ turn, size, letters }) {
  const places = letters.map(({ box }) => turned(box, turn));
  const gaps = places.map((place, at) => (at ? (place[0] - places[at - 1][2]) / size : 0));
  const words = gaps.filter(gap => gap > LEAST_GAP).sort((a, b) => a - b);
  const usual = words.length > 2 ? words[Math.floor((words.length - 1) / 2)] : USUAL_GAP;
  const parts = [];
  // Letters or numbers with the same wide gap between them are heads of narrow columns, no sentence.
  const isRow = isShortWords(letters, gaps);
  const widest = isRow ? NARROW_GAP : Math.max(NARROW_GAP, WIDER * usual);
  const textOf = (from, to) =>
    letters
      .slice(from, to)
      .map(
        ({ code }, at) =>
          (at && gaps[from + at] > LEAST_GAP ? ' ' : '') + String.fromCodePoint(code)
      )
      .join('');
  const isBorder = index =>
    gaps[index] > LEAST_GAP &&
    BORDER.test(textOf(0, index)) &&
    AMOUNT.test(textOf(index, index + 12));
  const starts = letters.flatMap((_, index) =>
    !index || gaps[index] > widest || isBorder(index) ? [index] : []
  );
  starts.forEach((start, index) => {
    const end = starts[index + 1];
    const own = letters.slice(start, end);
    const words = wordsOf(own, [0, ...gaps.slice(start + 1, end)], turn);
    parts.push({
      box: own.map(({ box }) => box).reduce(around, null),
      turn,
      content: contentOf(own),
      ...(words.length ? { words } : {})
    });
  });
  return parts;
}

/**
 * @param {Object[]} pages - From `readDocument`.
 * @returns {(node: Object, page: number) => Array<{ box: number[], turn?: number, kind?: string,
 *   content: Object[] }>} The pieces of a node on a page, in its own order. `kind`: `field`, or
 *   `picture` for what has no letters or must not be divided. `words`: pieces for each word, if more, with the
 *   `gap` before it as a share of the size of the letters.
 */
export function linerOf(pages) {
  const indexes = new Map();
  const indexOf = page => {
    if (!indexes.has(page)) {
      const letters = new Map();
      for (const letter of pages[page]?.characters || []) {
        const { key } = letter.text;
        if (!letters.has(key)) letters.set(key, []);
        letters.get(key).push(letter);
      }
      const boxes = new Map();
      for (const { key, box, clip } of pages[page]?.shapes || []) {
        if (key) boxes.set(key, clip || box);
      }
      indexes.set(page, { letters, boxes });
    }
    return indexes.get(page);
  };
  /** A picture is one piece with all of its labels. */
  const pictureOf = (node, page) => {
    const { letters, boxes } = indexOf(page);
    let box = null;
    const content = [];
    const visit = ({ content: own = [], children = [] }) => {
      for (const item of own) {
        if (item.page !== page || item.annotation !== undefined) continue;
        content.push(item);
        for (const key of item.keys || []) {
          if (boxes.has(key)) box = around(box, boxes.get(key));
          for (const letter of letters.get(key) || []) box = around(box, letter.box);
        }
      }
      children.forEach(visit);
    };
    visit(node);
    return box && { box, kind: 'picture', content };
  };
  return (node, page) => {
    const lines = [];
    let line = null;
    let shape = null;
    const { letters, boxes } = indexOf(page);
    const add = (letter, key, at) => {
      if (letter.code <= 32) return;
      const { fontSize, matrix } = letter.text;
      const turn = turnOf(matrix);
      const size = fontSize * Math.hypot(matrix[2], matrix[3]) || 1;
      if (!isSameLine(line, letter, turn, size)) {
        lines.push((line = { turn, size, letters: [] }));
      }
      line.last = letter.box;
      line.size = Math.max(line.size, size);
      line.letters.push({ box: letter.box, code: letter.code, page, key, at });
    };
    const visit = part => {
      if (part.role === 'Figure') {
        const picture = pictureOf(part, page);
        if (picture) lines.push(picture);
        line = null;
        return;
      }
      for (const item of part.content || []) {
        if (item.page !== page) continue;
        if (item.annotation !== undefined) {
          const place = pages[page]?.annotations?.find(({ index }) => index === item.annotation);
          if (part.role === 'Link' || !place) continue;
          lines.push({ box: [...place.box], kind: 'field', content: [item] });
          line = null;
          continue;
        }
        for (const key of item.keys || []) {
          const own = letters.get(key);
          if (own)
            own
              .slice(item.from || 0, item.to)
              .forEach((letter, at) => add(letter, key, (item.from || 0) + at));
          else if (boxes.has(key)) {
            shape ??= { box: null, kind: 'picture', content: [] };
            shape.box = around(shape.box, boxes.get(key));
            shape.content.push({ page, keys: [key] });
          }
        }
      }
      part.children?.forEach(visit);
    };
    visit(node);
    // A shape behind letters goes with them.
    if (!lines.length && shape) lines.push(shape);
    return lines.flatMap(own => (own.letters ? cutLine(own) : [own]));
  };
}
