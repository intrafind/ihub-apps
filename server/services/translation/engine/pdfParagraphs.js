// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The paragraphs of a PDF page, put together from its characters.
 *
 * Many files say which characters belong together (a tagged PDF, as Word and
 * LibreOffice write it). For the others the page is read like a person does:
 * lines below each other with the same size, the same edge and no room left at
 * the end of a line are one paragraph.
 *
 * Text can run in four directions. Every direction gets its own axes: `u`
 * along the line and `v` up, so the rest of the code knows only text that runs
 * to the right.
 *
 * @module services/translation/engine/pdfParagraphs
 */

import { CODE, familyFor } from './pdfFonts.js';

/** Quarter turns: how a point and a box of the page look along the text. */
const TURNS = [
  { of: ([l, b, r, t]) => [l, b, r, t], v: (x, y) => y },
  { of: ([l, b, r, t]) => [b, -r, t, -l], v: x => -x },
  { of: ([l, b, r, t]) => [-r, -t, -l, -b], v: (x, y) => -y },
  { of: ([l, b, r, t]) => [-t, l, -b, r], v: x => x }
];

/** A box of the page as `[u0, v0, u1, v1]` of a direction. */
export const boxAlong = (turn, box) => TURNS[turn].of(box);

/** Quarter turns of a matrix, or null for text that runs any other way or is mirrored. */
function turnOf([a, b, c, d]) {
  const turns = Math.atan2(b, a) / (Math.PI / 2);
  if (Math.abs(turns - Math.round(turns)) > 0.02 || a * d - b * c <= 0) return null;
  return (Math.round(turns) + 4) % 4;
}

/** Wider than this many times the letter height, and it is another column or cell. */
const GAP = 1.2;
const SPACE = 0.18;
const LEADERS = /[.·…_]{4,}/g;
/** What stands before the text of a list entry and is no language. */
const MARKER = /^[^\p{L}\p{N}\s"'“”„‚‘’«»‹›([{¿¡<@#$€£%&+]$/u;
const NUMBERED = /^(\(?(\d{1,3}|[a-zA-Z]|[ivx]{1,5})[.)]|\d+(\.\d+)+\.?|§+\s?\d+)\s/;
const HAS_WORD =
  /\p{L}[\p{L}\p{M}]|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** A line that is a mail address or a link and nothing else. */
const ADDRESS = /^([^\s@]+\s?@[^\s@]+|(https?:\/\/|www\.)\S+)$/i;
/** Hyphens; `\u0002` is pdfium's sign for one at the end of a line. */
const HYPHENS = new Set(['-', '\u00AD', '\u0002', '\u2010']);
const endsWithHyphen = text => HYPHENS.has(text.at(-1));

const last = list => list[list.length - 1];
const widest = lines => Math.max(...lines.map(({ u1 }) => u1));

/** The characters along their text, without those nobody can read or move. */
function lettersOf(characters, blockOf) {
  const letters = [];
  const kept = new Set();
  characters.forEach(({ code, hasNoText, box, x, y, isAfterGap, text }, order) => {
    const turn = turnOf(text.matrix);
    if (turn === null || text.isClipping || text.isInvisible || hasNoText || !text.fontSize) {
      kept.add(text.key);
      return;
    }
    const char = String.fromCodePoint(code || 0xfffd);
    const [u0, , u1] = TURNS[turn].of(box);
    letters.push({
      char: code === 2 ? '-' : char,
      isSpace: /[\s\u0000-\u001F]/.test(char) && code !== 2,
      u0,
      u1,
      v: TURNS[turn].v(x, y),
      turn,
      size: text.fontSize * Math.hypot(text.matrix[2], text.matrix[3]),
      isAfterGap,
      text,
      block: blockOf(text),
      order
    });
  });
  return { letters, kept };
}

/** Letters on one base line, from left to right, split at wide gaps and where a tag ends. */
function fragmentsOf(letters) {
  const lines = [];
  const byLine = [...letters].sort((a, b) => a.turn - b.turn || b.v - a.v);
  for (const letter of byLine) {
    const line = last(lines);
    if (
      line &&
      line[0].turn === letter.turn &&
      Math.abs(line[0].v - letter.v) < 0.12 * Math.max(letter.size, line[0].size)
    ) {
      line.push(letter);
    } else {
      lines.push([letter]);
    }
  }
  return lines.flatMap(line => {
    line.sort((a, b) => a.u0 - b.u0 || a.order - b.order);
    const fragments = [];
    let current = null;
    for (const letter of line) {
      const before = current && last(current.letters);
      // Bold made by drawing twice: one letter for the reader, two texts in the file.
      if (
        before?.char === letter.char &&
        letter.u0 - before.u0 < 0.12 * letter.size &&
        letter.text !== before.text
      ) {
        current.keys.add(letter.text.key);
        continue;
      }
      if (letter.isSpace) {
        // Some files put a space under a joined `fl`; nobody sees it.
        if (before && letter.u0 > before.u1 - 0.12 * letter.size) current.hasSpace = true;
        continue;
      }
      const gap = before ? letter.u0 - before.u1 : 0;
      const ratio = before ? letter.size / before.size : 1;
      if (
        !current ||
        gap > GAP * Math.min(letter.size, before.size) ||
        letter.block !== before.block ||
        gap < -letter.size ||
        // A big first letter, or a sign that is a drawing.
        ratio > 2.5 ||
        ratio < 0.4
      ) {
        current = { letters: [], keys: new Set() };
        fragments.push(current);
      } else if (current.hasSpace || gap > (letter.isAfterGap ? 0.06 : SPACE) * letter.size) {
        letter.isAfterSpace = true;
      }
      current.hasSpace = false;
      current.letters.push(letter);
      current.keys.add(letter.text.key);
    }
    return fragments.flatMap(splitAtLeaders).flatMap(splitAtMarker).map(measured);
  });
}

/** Dots, dashes and signs are no line of a text. */
const isText = ({ letters }) => letters.some(({ char }) => /[\p{L}\p{N}]/u.test(char));
const isNumber = fragment =>
  Boolean(fragment) && fragment.letters.every(({ char }) => /[^\p{L}]/u.test(char));

const plain = letters =>
  letters.map(letter => (letter.isAfterSpace ? ` ${letter.char}` : letter.char)).join('');

const piece = letters => ({ letters, keys: new Set(letters.map(({ text }) => text.key)) });

/** `Costs ........ 3` are three things. */
function splitAtLeaders(fragment) {
  const text = fragment.letters.map(({ char }) => char).join('');
  // Characters outside the basic plane take two places; such a line is left whole.
  if (text.length !== fragment.letters.length) return [fragment];
  const found = [...text.matchAll(LEADERS)];
  if (!found.length) return [fragment];
  const cuts = found.flatMap(({ index, 0: dots }) => [index, index + dots.length]);
  return [0, ...cuts]
    .map((from, at) => fragment.letters.slice(from, cuts[at]))
    .filter(letters => letters.length)
    .map(piece);
}

/** The sign or the number of a list entry stays where it is, when it stands on its own. */
function splitAtMarker(fragment) {
  const [first, second] = fragment.letters;
  const end = fragment.letters.findIndex((letter, index) => index > 0 && letter.isAfterSpace);
  if (end > 0 && end < 8) {
    const gap = fragment.letters[end].u0 - fragment.letters[end - 1].u1;
    const mark = fragment.letters
      .slice(0, end)
      .map(({ char }) => char)
      .join('');
    const isNumber = gap > 0.8 * first.size && /^\d{1,3}$/.test(mark);
    if (isNumber || (gap > 0.45 * first.size && NUMBERED.test(`${mark} `))) {
      return [
        piece(fragment.letters.slice(0, end)),
        { ...piece(fragment.letters.slice(end)), isAfterMarker: true }
      ];
    }
  }
  if (!second?.isAfterSpace || !MARKER.test(first.char)) return [fragment];
  return [piece([first]), { ...piece(fragment.letters.slice(1)), isAfterMarker: true }];
}

function measured(fragment) {
  const { letters } = fragment;
  const lengths = new Map();
  for (const { size } of letters) lengths.set(size, (lengths.get(size) || 0) + 1);
  const size = [...lengths].reduce(
    (best, entry) => (entry[1] > best[1] ? entry : best),
    [undefined, 0]
  )[0];
  return {
    ...fragment,
    size,
    turn: letters[0].turn,
    block: letters[0].block,
    v: letters[0].v,
    u0: letters[0].u0,
    u1: Math.max(...letters.map(({ u1 }) => u1)),
    order: Math.min(...letters.map(({ order }) => order))
  };
}

/** Put a small raised or lowered piece (a footnote sign, H₂O) into the line beside it. */
function joinRaised(fragments) {
  const joined = new Set();
  for (const small of fragments) {
    const host = fragments.find(
      other =>
        other !== small &&
        other.turn === small.turn &&
        !joined.has(other) &&
        small.size < 0.85 * other.size &&
        Math.abs(small.v - other.v) < 0.6 * other.size &&
        small.letters.length <= 16 &&
        small.u0 > other.u0 &&
        small.u0 - other.u1 < 0.4 * other.size &&
        // In a gap or at the end, not above or below other letters.
        !other.letters.some(({ u0, u1 }) => u0 < small.u1 - 0.5 && u1 > small.u0 + 0.5)
    );
    if (!host) continue;
    joined.add(small);
    for (const letter of small.letters) letter.isRaised = small.v > host.v ? 1 : -1;
    host.letters = [...host.letters, ...small.letters].sort((a, b) => a.u0 - b.u0);
    for (const key of small.keys) host.keys.add(key);
    host.u1 = Math.max(host.u1, small.u1);
    // Text goes on behind the sign: `H₂` and `O` are one word.
    const goesOnAfter = () =>
      fragments.find(
        other =>
          other !== host &&
          !joined.has(other) &&
          isText(other) &&
          other.turn === host.turn &&
          Math.abs(other.v - host.v) < 0.12 * host.size &&
          other.u0 >= small.u0 &&
          other.u0 - host.u1 < 0.6 * host.size
      );
    for (let rest = goesOnAfter(); rest; rest = goesOnAfter()) {
      joined.add(rest);
      const isPunctuation = /[.,;:)]/.test(rest.letters[0].char);
      if (rest.u0 - host.u1 > SPACE * host.size && !isPunctuation)
        rest.letters[0].isAfterSpace = true;
      host.letters.push(...rest.letters);
      for (const key of rest.keys) host.keys.add(key);
      host.u1 = Math.max(host.u1, rest.u1);
    }
  }
  return fragments.filter(fragment => !joined.has(fragment));
}

/** What a letter looks like. Of its font only whether it is one for code: the others are replaced. */
const lookOf = ({ text, isRaised, isOdd, size, line }) =>
  [
    text.isBold ? 'b' : '',
    text.font.isItalic ? 'i' : '',
    isRaised || '',
    isOdd ? Math.round(size) : '',
    line ? 'u' : '',
    familyFor(text.font) === CODE ? 'c' : '',
    text.color.join()
  ].join('|');
const isBold = ({ letters }) => letters.every(({ text }) => text.isBold);
const colorsOf = ({ letters }) => new Set(letters.map(({ text }) => text.color.join()));
/** A link inside a text has a colour of its own; a line all in another colour is another text. */
const sharesColor = (a, b) => {
  const colors = colorsOf(b);
  return [...colorsOf(a)].some(color => colors.has(color));
};

/** The room to the right of each line, up to the next text beside it, and the sign before it. */
function addNeighbours(fragments) {
  for (const fragment of fragments) {
    fragment.limit = Infinity;
    for (const other of fragments) {
      if (other.turn !== fragment.turn) continue;
      if (Math.abs(other.v - fragment.v) > 0.6 * fragment.size) continue;
      if (other.u0 > fragment.u1) {
        fragment.limit = Math.min(fragment.limit, other.u0);
        if (isText(other) && other.u0 < (fragment.beside?.u0 ?? Infinity)) fragment.beside = other;
      }
      const isSign = other.letters.length === 1 && MARKER.test(other.letters[0].char);
      if (isSign && other.u0 < fragment.u0 && fragment.u0 - other.u1 < 5 * fragment.size) {
        fragment.isAfterMarker = true;
      }
    }
  }
}

const overlaps = (a, b) => Math.min(a.u1, b.u1) - Math.max(a.u0, b.u0) > 0;

/** A drawn line between two lines of text, as between the rows of a table. */
const isCut = (rules, upper, lower) =>
  rules[upper.turn].some(
    ({ u0, u1, v }) =>
      v < upper.v - 0.02 * upper.size &&
      v > lower.v + 0.6 * lower.size &&
      Math.min(u1, upper.u1) - Math.max(u0, upper.u0) > 0.5 * (upper.u1 - upper.u0)
  );

/** How wide the first word of a line is. */
function firstWord({ letters }) {
  const end = letters.findIndex((letter, index) => index > 0 && letter.isAfterSpace);
  return (end === -1 ? last(letters) : letters[end - 1]).u1 - letters[0].u0;
}

/**
 * Whether a line goes on with a paragraph. `right` is how far the lines around
 * it go: where a word more would have fitted, somebody ended the paragraph.
 */
function goesOn({ lines, leading }, next, right, rules) {
  const line = last(lines);
  const { size } = line;
  const step = line.v - next.v;
  const hasTag = line.block !== null && line.block === next.block;
  if (next.turn !== line.turn || !overlaps(line, next)) return false;
  if (!isText(line) || !isText(next)) return false;
  if (step < 0.6 * size || step > (hasTag ? 3 : 2.1) * size) return false;
  const ratio = next.size / size;
  if (ratio > (hasTag ? 1.4 : 1.12) || ratio < (hasTag ? 0.7 : 0.9)) return false;
  if (hasTag) return true;
  if (line.block !== next.block || next.isAfterMarker) return false;
  if (leading && Math.abs(step - leading) > 0.2 * size) return false;
  if (isCut(rules, line, next)) return false;
  if (isBold(line) !== isBold(next) && isBold(lines[0]) !== isBold(next)) return false;
  if (!lines.some(own => sharesColor(own, next))) return false;
  const text = plain(next.letters);
  if (NUMBERED.test(`${text} `)) return false;
  // Rows of a table that each have a number of their own.
  if (isNumber(line.beside) && isNumber(next.beside)) return false;
  // Names of fields below each other: `Phone:`.
  const isLabel = plain(line.letters).endsWith(':') || (text.endsWith(':') && text.length < 30);
  if (isLabel && lines.length === 1 && /^\p{Lu}/u.test(text)) return false;
  // An address of its own on each line, not one that is broken in two.
  if (ADDRESS.test(text) && ADDRESS.test(plain(line.letters))) return false;

  const near = 0.6 * size;
  const isLeft = Math.abs(next.u0 - line.u0) < near;
  const isIndented = lines.length === 1 && Math.abs(next.u0 - line.u0) < 4 * size;
  const isCentred = Math.abs(next.u0 + next.u1 - line.u0 - line.u1) < near;
  const isRight = Math.abs(next.u1 - line.u1) < near;
  if (!isLeft && !isCentred && !isRight && !isIndented) return false;
  const goesOnSmall = /^\p{Ll}/u.test(text);
  if (step > 1.75 * size && !goesOnSmall) return false;
  if (isLeft || isIndented) {
    // Short lines that each start like a new one: an address, a signature.
    const isShort = right - line.u0 < 14 * size && line.column.length < 8;
    if (
      isShort &&
      !isCentred &&
      /^[\p{Lu}\p{N}+]/u.test(text) &&
      !endsWithHyphen(last(line.letters).char)
    ) {
      const isOpen = /[,;&/(]$/.test(last(line.letters).char);
      if (!isOpen && !rules.isBoxed(line)) return false;
    }
    const limit = Math.min(line.limit, next.limit);
    // In a table the lines above and below can all be short; there the next column tells.
    const isRow = Number.isFinite(limit) && !goesOnSmall && lines.length === 1;
    const edge = isRow ? Math.max(right, limit - 2 * size) : right;
    // Ragged text leaves room, but never for the whole next word.
    const room = edge - line.u1 - firstWord(next) - 0.3 * size;
    if (room > (goesOnSmall ? 3 : 0.3) * size) return false;
  }
  return true;
}

/** How far the lines above and below with the same edge go. */
function addColumns(fragments) {
  const sorted = [...fragments].sort((a, b) => a.turn - b.turn || b.v - a.v);
  sorted.forEach((fragment, index) => {
    fragment.column ??= [fragment];
    const below = sorted
      .slice(index + 1)
      .find(
        next =>
          next.turn === fragment.turn &&
          fragment.v - next.v > 0.6 * fragment.size &&
          Math.abs(next.u0 - fragment.u0) < 0.6 * fragment.size
      );
    if (!below || below.column || fragment.v - below.v > 2.1 * fragment.size) return;
    if (Math.abs(below.size / fragment.size - 1) > 0.12) return;
    fragment.column.push(below);
    below.column = fragment.column;
  });
  for (const fragment of sorted) fragment.right = widest(fragment.column);
  return sorted;
}

const spread = values => Math.max(...values) - Math.min(...values);
const middle = ({ u0, u1 }) => (u0 + u1) / 2;

/** How the lines of a paragraph stand. */
function alignmentOf(lines) {
  const near = 0.35 * lines[0].size;
  if (lines.length === 1) return { align: 'left' };
  if (spread(lines.map(middle)) < near && spread(lines.map(({ u0 }) => u0)) > near) {
    return { align: 'center' };
  }
  const ends = spread(lines.map(({ u1 }) => u1));
  if (
    lines.length === 2 &&
    ends < 0.1 * lines[0].size &&
    Math.abs(lines[0].u0 - lines[1].u0) > near
  )
    return { align: 'right' };
  const isLeft = spread(lines.slice(1).map(({ u0 }) => u0)) < near;
  // Lines are made to end at the same place, or do so by chance only nearly.
  const isEven = spread(lines.slice(0, -1).map(({ u1 }) => u1)) < 0.06 * lines[0].size;
  if (isLeft && Math.abs(lines[0].u0 - lines[1].u0) < 4 * lines[0].size) {
    return { align: isEven && lines.length > 2 ? 'justify' : 'left' };
  }
  return { align: spread(lines.map(({ u1 }) => u1)) < near ? 'right' : 'left' };
}

/** Whether a line ends at an edge of the page's text or pictures, and starts where nothing else does. */
function endsWithOthers(line, paragraphs, boxes) {
  const near = 0.2 * line.size;
  const starts = paragraphs.filter(({ align }) => align !== 'center').map(({ lines }) => lines[0]);
  if (starts.some(other => other !== line && Math.abs(other.u0 - line.u0) < near)) return false;
  const others = paragraphs.flatMap(({ lines }) => lines).filter(other => other !== line);
  return (
    others.every(other => other.u1 < line.u1 + near) ||
    others.some(other => Math.abs(other.u1 - line.u1) < near) ||
    boxes.some(([, , right]) => Math.abs(right - line.u1) < near)
  );
}

/**
 * One line alone does not show how it stands. It stands in the middle when that
 * is the middle of its box, of the page, or of a text of several lines; on the
 * right when it ends where the text of the page ends and starts far from its left edge.
 */
function alignSingles(paragraphs, shapes, pageBox) {
  for (let turn = 0; turn < 4; turn += 1) {
    const own = paragraphs.filter(paragraph => paragraph.turn === turn);
    if (!own.length) continue;
    const lines = own.flatMap(paragraph => paragraph.lines);
    const u0 = Math.min(...lines.map(line => line.u0));
    const [left, , right] = boxAlong(turn, pageBox);
    const middles = own
      .filter(({ align }) => align === 'center')
      .map(paragraph => middle(paragraph.lines[0]));
    const boxes = shapes.map(({ box }) => boxAlong(turn, box));
    for (const paragraph of own) {
      if (paragraph.lines.length > 1) continue;
      const [line] = paragraph.lines;
      const at = middle(line);
      const near = 0.2 * line.size;
      const box = boxes
        .filter(
          ([l, b, r, t]) => l < line.u0 && r > line.u1 && b < line.v && t > line.v + 0.5 * line.size
        )
        .sort((a, b) => a[2] - a[0] - (b[2] - b[0]))[0];
      const isFree = line.u0 - u0 > 2 * line.size;
      const inBox = box && box[2] - box[0] < 0.9 * (right - left);
      if (inBox) {
        const isInset = line.u0 - box[0] > 1.5 * line.size;
        if (isInset && Math.abs(at - (box[0] + box[2]) / 2) < near) paragraph.align = 'center';
      } else if (isFree && [...middles, (left + right) / 2].some(m => Math.abs(at - m) < near)) {
        paragraph.align = 'center';
      } else if (line.u0 - left > 0.33 * (right - left) && endsWithOthers(line, own, boxes)) {
        paragraph.align = 'right';
      }
    }
  }
}

/** Lines drawn under or through words belong to these words. */
function addUnderlines(letters, shapes) {
  for (const shape of shapes) {
    if (!shape.key || !/(^|\/)p\d+$/.test(shape.key)) continue;
    for (let turn = 0; turn < 4; turn += 1) {
      const [u0, v0, u1, v1] = boxAlong(turn, shape.box);
      if (u1 - u0 < 3 || v1 - v0 > 12 || u1 - u0 < 2 * (v1 - v0)) continue;
      const v = (v0 + v1) / 2;
      const over = letters.filter(
        letter =>
          letter.turn === turn &&
          !letter.isSpace &&
          v < letter.v + 0.45 * letter.size &&
          v > letter.v - 0.28 * letter.size &&
          (letter.u0 + letter.u1) / 2 > u0 &&
          (letter.u0 + letter.u1) / 2 < u1
      );
      if (!over.length) continue;
      const { size } = over[0];
      const isTight =
        Math.abs(Math.min(...over.map(letter => letter.u0)) - u0) < 0.35 * size &&
        Math.abs(widest(over) - u1) < 0.35 * size;
      // The line of a table or below a heading goes further than the words.
      if (!isTight || v1 - v0 > 0.15 * size) continue;
      const color = (shape.isLine ? shape.lineColor : shape.color) || [0, 0, 0];
      const line = {
        key: shape.key,
        rise: (v - over[0].v) / size,
        height: Math.max(v1 - v0, 0.04 * size) / size,
        color
      };
      for (const letter of over) letter.line = line;
      shape.isUnderline = true;
      break;
    }
  }
}

/** The dots between an entry of a table of contents and its page, however many texts they are. */
function leadersAfter({ turn, lines }, paragraphs) {
  const line = last(lines);
  const beside = paragraphs
    .filter(
      other =>
        other.turn === turn &&
        Math.abs(other.lines[0].v - line.v) < 0.2 * line.size &&
        other.lines[0].u0 >= line.u1 - 1
    )
    .sort((a, b) => a.lines[0].u0 - b.lines[0].u0);
  const end = beside.findIndex(
    ({ lines: [own] }) => !own.letters.every(({ char }) => /[.·…_]/.test(char))
  );
  const leaders = end === -1 ? beside : beside.slice(0, end);
  const dots = leaders.reduce((sum, { lines: [own] }) => sum + own.letters.length, 0);
  return dots >= 4 && leaders[0].lines[0].u0 - line.u1 < 2.5 * line.size ? leaders : [];
}

/** The look most letters have. */
function usualLook(lines) {
  const counts = new Map();
  for (const { letters } of lines) {
    for (const letter of letters) {
      const look = lookOf(letter);
      counts.set(look, (counts.get(look) || 0) + 1);
    }
  }
  return [...counts].reduce(
    (best, entry) => (entry[1] > best[1] ? entry : best),
    [undefined, 0]
  )[0];
}

/** Pieces with a look, for `markText`; a line end is a space, a split word is one again. */
function piecesOf(lines) {
  const usual = usualLook(lines);
  const pieces = [];
  const add = (letter, text) => {
    const look = lookOf(letter);
    const before = last(pieces);
    if (before?.look === look) before.text += text;
    else pieces.push({ look, text, letter });
  };
  lines.forEach(({ letters }, index) => {
    const before = last(pieces);
    if (index > 0) {
      const isSplit =
        endsWithHyphen(before.text) &&
        /\p{L}.$/u.test(before.text) &&
        /^\p{Ll}/u.test(letters[0].char);
      if (isSplit) before.text = before.text.slice(0, -1);
      else before.text += ' ';
    }
    for (const letter of letters) {
      const hasSpace = letter.isAfterSpace && letter !== letters[0];
      // Bold starts and ends with a word: a space beside it belongs to the plain text.
      if (hasSpace && lookOf(letter) !== usual) {
        last(pieces).text += ' ';
        add(letter, letter.char);
      } else {
        add(letter, hasSpace ? ` ${letter.char}` : letter.char);
      }
    }
  });
  return pieces;
}

/**
 * @typedef {Object} Paragraph
 * @property {number} turn - Quarter turns of its text; `u` and `v` run along it.
 * @property {Object[]} lines - `u0`, `u1`, `v`, `size`, `letters`.
 * @property {Object[]} pieces - For `markText`.
 * @property {string} align - `left`, `center`, `right`, `justify`.
 * @property {Set<string>} keys - The text objects it is made of.
 */

/**
 * @param {Object} page - From `readPages`.
 * @param {number[]} pageBox - left, bottom, right, top.
 * @param {(text: Object) => string|null} [blockOf] - The tag a text stands in.
 * @returns {{ paragraphs: Paragraph[], others: Object[], kept: Set<string> }} `others`: lines without
 *   a word, `kept`: text objects that cannot be moved.
 */
export function paragraphsOf({ characters, shapes }, pageBox, blockOf = () => null) {
  const { letters, kept } = lettersOf(characters, blockOf);
  addUnderlines(letters, shapes);
  const fragments = joinRaised(fragmentsOf(letters));
  for (const { letters: own, size } of fragments) {
    for (const letter of own) letter.isOdd = Math.abs(letter.size / size - 1) > 0.08;
  }
  addNeighbours(fragments);
  const sorted = addColumns(fragments);
  const rules = TURNS.map(({ of }) =>
    shapes
      .filter(({ isPicture, isUnderline }) => !isPicture && !isUnderline)
      .flatMap(({ box }) => {
        const [u0, v0, u1, v1] = of(box);
        // The edges of a box cut as well as a line does.
        return v1 - v0 < 2 ? [{ u0, u1, v: v0 }] : [v0, v1].map(v => ({ u0, u1, v }));
      })
  );
  rules.isBoxed = ({ turn, u0, u1, v }) =>
    shapes.some(({ box, isPicture, isUnderline }) => {
      if (isPicture || isUnderline) return false;
      const [left, low, right, high] = boxAlong(turn, box);
      const isSheet = right - left > 0.9 * (pageBox[2] - pageBox[0]);
      return !isSheet && left < u0 && right > u1 && low < v && high > v;
    });
  const open = [];
  for (const fragment of sorted) {
    const above = open
      .filter(paragraph => goesOn(paragraph, fragment, fragment.right, rules))
      .sort((a, b) => last(a.lines).v - last(b.lines).v)[0];
    if (above) {
      above.leading ||= last(above.lines).v - fragment.v;
      above.lines.push(fragment);
    } else {
      open.push({ lines: [fragment], leading: 0 });
    }
  }
  const paragraphs = open.map(({ lines, leading }) => ({
    turn: lines[0].turn,
    lines,
    leading,
    pieces: piecesOf(lines),
    ...alignmentOf(lines),
    size: lines[0].size,
    order: Math.min(...lines.map(({ order }) => order)),
    keys: new Set(lines.flatMap(({ keys }) => [...keys]))
  }));
  alignSingles(paragraphs, shapes, pageBox);
  for (const paragraph of paragraphs) paragraph.leaders = leadersAfter(paragraph, paragraphs);
  const hasWord = ({ pieces }) => HAS_WORD.test(pieces.map(({ text }) => text).join(''));
  return {
    paragraphs: paragraphs.filter(hasWord).sort((a, b) => a.order - b.order),
    others: paragraphs.filter(paragraph => !hasWord(paragraph)),
    kept
  };
}
