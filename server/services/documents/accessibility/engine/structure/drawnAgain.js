// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Letters that a file draws a second time over the first ones: bold letters and shadows, and the
 * pieces of a line that some programs write again, a little shifted or from the middle of a word
 * on. They are read once. Where other letters stand over each other nobody can tell what is right.
 *
 * @module services/documents/accessibility/engine/structure/drawnAgain
 */
import { last } from './glyphs.js';

/** A letter and its copy are as near as this, in parts of their size. */
const NEAR = 0.8;
/** The same for numbers. */
const BESIDE = 0.3;
/** So near they look like one letter in bold. */
const SAME = 0.15;
const LETTER = /[\p{L}\p{N}]/u;

/** Letters drawn one after the other on one line, with the spaces between them. */
function strokesOf(glyphs) {
  const strokes = [];
  let stroke = null;
  let spaces = [];
  for (const glyph of glyphs) {
    if (glyph.isExtra || glyph.form) continue;
    if (glyph.isSpace) {
      spaces.push(glyph);
      continue;
    }
    const before = stroke && last(stroke.drawn);
    const size = before ? Math.max(glyph.size, before.size) : 0;
    const gap = before ? glyph.u0 - before.u1 : 0;
    const goesOn =
      before &&
      glyph.turn === before.turn &&
      Math.abs(glyph.base - before.base) < 0.05 * size &&
      Math.min(glyph.size, before.size) > 0.74 * size &&
      gap < 0.9 * size;
    // Bold made letter by letter: each one is drawn twice before the next one comes.
    if (goesOn && isTwin(before, glyph)) {
      glyph.isExtra = glyph.isCopy = true;
      before.isDouble = true;
      continue;
    }
    if (!goesOn || gap < -0.4 * size) {
      if (stroke) stroke.tail = spaces;
      stroke = { drawn: [], starts: [], spaces: [], tail: [] };
      strokes.push(stroke);
    }
    const isWord = stroke.drawn.length > 0 && (spaces.length > 0 || gap > 0.17 * size);
    stroke.starts.push(isWord);
    stroke.spaces.push(stroke.drawn.length ? spaces : []);
    stroke.drawn.push(glyph);
    spaces = [];
  }
  if (stroke) stroke.tail = spaces;
  return strokes.map(own => {
    const [first] = own.drawn;
    const { base, size, turn, u0 } = first;
    return { ...own, base, size, turn, u0, u1: Math.max(...own.drawn.map(({ u1 }) => u1)) };
  });
}

function isTwin(a, b) {
  const near = Math.min(0.1 * a.size, 0.4 * (a.u1 - a.u0));
  return a.char === b.char && Math.abs(a.u0 - b.u0) < near && Math.abs(a.u1 - b.u1) < near;
}

/**
 * The longest row of letters that both have, near the same places. Of two equal letters side by
 * side one can be missing: the reader of the file takes it for one in bold.
 *
 * @returns {{ a: number[], b: number[], pairs: Object[][] }|null} From where to where in each.
 */
function sharedRow(a, b, size) {
  const [one, other] = [a.drawn, b.drawn];
  const seen = new Set();
  const isPair = (no, at) =>
    one[no]?.char === other[at]?.char && Math.abs(one[no].u0 - other[at].u0) < NEAR * size;
  const isAgain = (letters, at) => at > 0 && letters[at]?.char === letters[at - 1].char;
  let best = null;
  const walk = (no, at) => {
    const row = { a: [no, no], b: [at, at], pairs: [] };
    while (no < one.length && at < other.length) {
      if (isPair(no, at)) {
        seen.add(`${no}/${at}`);
        row.pairs.push([one[no], other[at]]);
        no += 1;
        at += 1;
      } else if (row.pairs.length > 1 && isAgain(one, no) && isPair(no + 1, at)) no += 1;
      else if (row.pairs.length > 1 && isAgain(other, at) && isPair(no, at + 1)) at += 1;
      else break;
    }
    row.a[1] = no;
    row.b[1] = at;
    if (row.pairs.length > (best?.pairs.length ?? 0)) best = row;
  };
  let from = 0;
  other.forEach((glyph, at) => {
    while (from < one.length && one[from].u0 < glyph.u0 - NEAR * size) from += 1;
    for (let no = from; no < one.length && one[no].u0 < glyph.u0 + NEAR * size; no += 1)
      if (isPair(no, at) && !seen.has(`${no}/${at}`)) walk(no, at);
  });
  return best;
}

/**
 * Takes out what one of two pieces says once more.
 *
 * @returns {{ gone: Object, rest: Object[] }|null} The piece, and what is left of it.
 */
function dropShared(a, b) {
  const size = Math.max(a.size, b.size);
  const shared = sharedRow(a, b, size);
  if (!shared) return null;
  const { pairs } = shared;
  const isWithin = room => pairs.every(([one, other]) => Math.abs(one.u0 - other.u0) < room * size);
  const isExact = isWithin(SAME);
  // `.....` and `111` are like themselves one letter further on, and two values of a chart that
  // stand half over each other can be equal.
  const isText = pairs.filter(([{ char }]) => /\p{L}/u.test(char)).length > 2;
  const isTold =
    pairs.length > 2 &&
    new Set(pairs.map(([{ char }]) => char)).size > 1 &&
    (isText || isWithin(BESIDE));
  if (!isExact && !isTold) return null;
  const isAll = ({ drawn }, [from, to]) => from === 0 && to === drawn.length;
  const isFirst = isAll(a, shared.a);
  const isSecond = isAll(b, shared.b);
  if (!isFirst && !isSecond && pairs.length < 3) return null;
  // Where both go on, one of them says something else there.
  const isOpenBefore = shared.a[0] > 0 && shared.b[0] > 0;
  const isOpenAfter = shared.a[1] < a.drawn.length && shared.b[1] < b.drawn.length;
  if (isOpenBefore || isOpenAfter) return null;
  // Of a letter and its shadow, which stands a little beside it, the one on top is read.
  const away = ([one, other]) => Math.hypot(one.u0 - other.u0, one.base - other.base);
  const isShadow =
    String(a.drawn[0].text.color) !== String(b.drawn[0].text.color) &&
    pairs.every(pair => away(pair) > 0.03 * size);
  const more = shared.b[1] - shared.b[0] - (shared.a[1] - shared.a[0]);
  const isFirstGone = more > 0 || (more === 0 && isFirst && (!isSecond || isShadow));
  const [gone, [at, end], kept] = isFirstGone ? [a, shared.a, b] : [b, shared.b, a];
  if (isExact && Math.abs(a.base - b.base) < SAME * size && !isShadow)
    for (const pair of pairs) pair[isFirstGone ? 1 : 0].isDouble = true;
  for (const glyph of gone.drawn.slice(at, end)) glyph.isExtra = glyph.isCopy = true;
  const spaces = gone.spaces.slice(at + 1, end);
  if (end === gone.drawn.length) spaces.push(gone.tail);
  for (const glyph of spaces.flat()) glyph.isExtra = true;
  joinRest(gone, at, end, kept);
  const rest = [partOf(gone, 0, at), partOf(gone, end, gone.drawn.length)].filter(Boolean);
  return { gone, rest };
}

/** What is left of a piece goes on with a new word only where the piece itself had one. */
function joinRest(gone, at, end, kept) {
  const { u0: start } = kept.drawn[0];
  const { u0: stop } = last(kept.drawn);
  if (end < gone.drawn.length) {
    gone.drawn[end].startsWord = gone.starts[end];
    // A shifted rest still comes behind the letters it goes on from.
    gone.drawn.slice(end).forEach((glyph, no) => {
      glyph.u0 = Math.max(glyph.u0, stop + 0.01 * (no + 1));
      glyph.u1 = Math.max(glyph.u1, glyph.u0);
    });
  }
  if (at > 0) {
    kept.drawn[0].startsWord = gone.starts[at];
    for (let no = at - 1; no >= 0; no -= 1)
      gone.drawn[no].u0 = Math.min(gone.drawn[no].u0, start - 0.01 * (at - no));
  }
}

function partOf(stroke, from, to) {
  if (from >= to) return null;
  const drawn = stroke.drawn.slice(from, to);
  return {
    ...stroke,
    drawn,
    starts: stroke.starts.slice(from, to),
    spaces: stroke.spaces.slice(from, to),
    u0: drawn[0].u0,
    u1: Math.max(...drawn.map(({ u1 }) => u1))
  };
}

/** Marks letters that stand over other ones of the same line. */
function markClash(a, b) {
  const over = b.drawn.filter(
    glyph =>
      LETTER.test(glyph.char) &&
      a.drawn.some(
        other =>
          LETTER.test(other.char) &&
          (glyph.u0 + glyph.u1) / 2 > other.u0 &&
          (glyph.u0 + glyph.u1) / 2 < other.u1
      )
  );
  if (over.length > 2) for (const glyph of over) glyph.isClash = true;
}

/**
 * Leaves out the letters of a page that are drawn again over the same ones (`isExtra`, `isCopy`), and
 * marks those that stand over others (`isClash`).
 *
 * @param {Object[]} glyphs - In drawing order.
 */
export function dropDrawnAgain(glyphs) {
  // The next one stands at the end.
  const open = strokesOf(glyphs).reverse();
  const byBase = new Map();
  const levelOf = ({ base, turn }, step = 0) => `${turn}/${Math.round(base / 4) + step}`;
  while (open.length) {
    let stroke = open.pop();
    const { size } = stroke;
    const near = [-1, 0, 1]
      .flatMap(step => byBase.get(levelOf(stroke, step)) || [])
      .filter(
        other =>
          Math.abs(other.base - stroke.base) < 0.25 * size &&
          Math.abs(other.size - stroke.size) < 0.2 * size
      );
    for (const other of near) {
      if (Math.min(other.u1, stroke.u1) - Math.max(other.u0, stroke.u0) < 0.1 * size) continue;
      const found = dropShared(other, stroke);
      if (!found) {
        markClash(other, stroke);
        continue;
      }
      if (found.gone === other) {
        const level = byBase.get(levelOf(other));
        level.splice(level.indexOf(other), 1, ...found.rest);
        continue;
      }
      // Two pieces are left where the other one stood in the middle.
      stroke = found.rest.pop();
      open.push(...found.rest.reverse());
      if (!stroke) break;
    }
    if (!stroke) continue;
    const key = levelOf(stroke);
    if (!byBase.has(key)) byBase.set(key, []);
    byBase.get(key).push(stroke);
  }
}
