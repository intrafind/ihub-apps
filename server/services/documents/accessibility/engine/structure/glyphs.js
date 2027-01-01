// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The characters of a page in the direction most of its text runs, without the
 * ones nobody sees, and put together into lines.
 *
 * Coordinates: `u` runs along the text and `v` up, so a page that is turned
 * looks like any other to the rest of the code. A box is `[u0, v0, u1, v1]`.
 *
 * @module services/documents/accessibility/engine/structure/glyphs
 */
import { curvedTextsIn } from '../curvedTexts.js';

const TURNS = [
  { of: ([l, b, r, t]) => [l, b, r, t], back: ([l, b, r, t]) => [l, b, r, t], v: (x, y) => y },
  { of: ([l, b, r, t]) => [b, -r, t, -l], back: ([l, b, r, t]) => [-t, l, -b, r], v: x => -x },
  {
    of: ([l, b, r, t]) => [-r, -t, -l, -b],
    back: ([l, b, r, t]) => [-r, -t, -l, -b],
    v: (x, y) => -y
  },
  { of: ([l, b, r, t]) => [-t, l, -b, r], back: ([l, b, r, t]) => [b, -r, t, -l], v: x => x }
];

/** A box of the page as seen along the text, and back. */
export const boxAlong = (turn, box) => TURNS[turn].of(box);
export const boxOnPage = (turn, box) => TURNS[turn].back(box);

export const widthOf = box => box[2] - box[0];
export const heightOf = box => box[3] - box[1];
export const areaOf = box => Math.max(0, widthOf(box)) * Math.max(0, heightOf(box));
export const last = list => list[list.length - 1];

/** `Math.min` of a list of any length: a page can have more shapes than a call takes values. */
export function leastOf(values) {
  let least = Infinity;
  for (const value of values) least = Math.min(least, value);
  return least;
}

/** `Math.max` of a list of any length. */
export function mostOf(values) {
  let most = -Infinity;
  for (const value of values) most = Math.max(most, value);
  return most;
}

/** `list.push(...more)` for lists of any length. */
export function addTo(list, more) {
  // A copy first: `more` can be the list itself.
  for (const value of [...more]) list.push(value);
}

/** The smallest box around boxes. */
export function around(boxes) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [l, b, r, t] of boxes) {
    if (l < box[0]) box[0] = l;
    if (b < box[1]) box[1] = b;
    if (r > box[2]) box[2] = r;
    if (t > box[3]) box[3] = t;
  }
  return box;
}

export const isInside = (box, u, v, room = 0) =>
  u >= box[0] - room && u <= box[2] + room && v >= box[1] - room && v <= box[3] + room;

/** How much of `inner` lies in `outer`, 0 to 1. */
export function shareInside(inner, outer) {
  const width = Math.min(inner[2], outer[2]) - Math.max(inner[0], outer[0]);
  const height = Math.min(inner[3], outer[3]) - Math.max(inner[1], outer[1]);
  if (width < 0 || height < 0) return 0;
  const area = areaOf(inner);
  return area > 0 ? (width * height) / area : 1;
}

export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

/** Quarter turns of a text, or null for text that runs any other way or is mirrored. */
function turnOf([a, b, c, d]) {
  const turns = Math.atan2(b, a) / (Math.PI / 2);
  if (Math.abs(turns - Math.round(turns)) > 0.03 || a * d - b * c <= 0) return null;
  return (Math.round(turns) + 4) % 4;
}

/**
 * The characters of a page. What text recognition put behind a picture is read,
 * other text that is not drawn is not.
 *
 * @param {Object} page - From `readPages`.
 * @param {number[]} pageBox
 * @returns {Object} `glyphs` run in one of the four directions (`turn` relative to the page's),
 *   `askew` any other way; `sizes`: characters of each text object.
 */
export function glyphsOf({ characters, shapes }, pageBox) {
  const pictures = shapes.filter(shape => shape.isPicture).map(({ box }) => box);
  const placed = new Map();
  const counts = [0, 0, 0, 0];
  for (const { text, box } of characters) {
    if (!placed.has(text)) placed.set(text, { turn: turnOf(text.matrix), next: 0, widest: 0 });
    const place = placed.get(text);
    const { turn } = place;
    if (turn !== null) counts[turn] += 1;
    place.widest = Math.max(place.widest, widthOf(TURNS[turn ?? 0].of(box)));
  }
  const turn = counts.indexOf(mostOf(counts));
  const onCurve = new Map(
    curvedTextsIn(characters).flatMap((curve, at) =>
      curve.letters.map(letter => [letter, { at, isStart: curve.starts.has(letter) }])
    )
  );
  const glyphs = [];
  const askew = [];
  let hidden = 0;
  let recognised = 0;
  characters.forEach((character, order) => {
    const { text, box, code, hasNoText } = character;
    const place = placed.get(text);
    const at = place.next;
    place.next += 1;
    const [x, y] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    const isRecognised = text.isInvisible && pictures.some(picture => isInside(picture, x, y));
    const isUnseen = text.isHidden || (text.isInvisible && !isRecognised) || text.alpha < 0.02;
    if (isUnseen || !isInside(pageBox, x, y, 2)) {
      hidden += 1;
      return;
    }
    if (isRecognised) recognised += 1;
    const isHyphen = [2, 0xad, 0x2010, 0x2011].includes(code);
    const char = isHyphen ? '-' : hasNoText || !code ? '\uFFFD' : String.fromCodePoint(code);
    const own = place.turn ?? 0;
    const along = TURNS[own].of(box);
    let size = text.fontSize * Math.hypot(text.matrix[2], text.matrix[3]);
    const high = heightOf(along);
    // Fonts made of drawings give sizes that say nothing. Where the letters are as wide as the size
    // tells, it is the height that is wrong: some fonts give one that is six times too large.
    const isFit = place.widest > 0.2 * size && place.widest < 1.3 * size;
    if (!(size > 0) || (size > 4 * high && size > 40) || (size < 0.35 * high && !isFit))
      size = 0.85 * high || 1;
    const glyph = {
      char,
      isSpace: !isHyphen && /[\s\u0000-\u001F\u200B\uFEFF]/.test(char),
      isBreak: isHyphen,
      u0: along[0],
      u1: Math.max(along[2], along[0]),
      base: TURNS[own].v(character.x, character.y),
      size,
      box,
      text,
      at,
      order,
      isAfterGap: character.isAfterGap,
      turn: place.turn === null ? null : (place.turn - turn + 4) % 4
    };
    const curve = onCurve.get(character);
    if (curve) Object.assign(glyph, { curve: curve.at, isCurveWord: curve.isStart, turn: null });
    if (glyph.turn === null) askew.push(glyph);
    else glyphs.push(glyph);
  });
  const sizes = new Map([...placed].map(([text, { next }]) => [text.key, next]));
  return { turn, glyphs, askew, hidden, recognised, sizes };
}

/** The text of glyphs in a line, with spaces between the words. */
export const plain = glyphs =>
  glyphs.map(({ char, isSpace, isWord }) => (isSpace ? '' : isWord ? ` ${char}` : char)).join('');

/** Measures of glyphs that stand on one line; they are sorted from left to right. */
export function lineOf(glyphs) {
  const drawn = glyphs.filter(({ isSpace }) => !isSpace);
  const lengths = new Map();
  let order = Infinity;
  let u1 = -Infinity;
  let v0 = Infinity;
  for (const glyph of drawn) {
    if (!glyph.isRaised) {
      lengths.set(glyph.size, (lengths.get(glyph.size) || 0) + (glyph.form ? 0.1 : 1));
    }
    if (glyph.order < order) order = glyph.order;
    if (glyph.u1 > u1) u1 = glyph.u1;
    if (glyph.form && glyph.low < v0) v0 = glyph.low;
  }
  let { size } = drawn[0];
  let most = -1;
  for (const [value, count] of lengths) {
    if (count > most) {
      most = count;
      size = value;
    }
  }
  const main = drawn.find(glyph => glyph.size === size && !glyph.isRaised) || drawn[0];
  return {
    glyphs,
    drawn,
    size,
    turn: main.turn,
    base: main.base,
    u0: drawn[0].u0,
    u1,
    v0: Math.min(main.base - 0.22 * size, v0),
    v1: main.base + 0.75 * size,
    order,
    text: plain(drawn)
  };
}

/** Letters set apart have a gap of this much of their size between nearly all of them. */
const TRACKED = 0.07;

/** `M E R K B L A T T`: a gap between letters set apart is no gap between words, a wider one is. */
function markTracked(line) {
  const { drawn, size } = line;
  if (drawn.length < 5 || drawn.some(({ form }) => form)) return line;
  const letters = drawn.filter(({ char }) => /\p{L}/u.test(char)).map(({ char }) => char);
  if (letters.length < 0.7 * drawn.length || new Set(letters).size < 3) return line;
  // `A B C D` names columns.
  const isAlphabet = letters.every(
    (char, at) => !at || char.charCodeAt(0) === letters[at - 1].charCodeAt(0) + 1
  );
  if (isAlphabet) return line;
  const gaps = drawn.slice(1).map(({ u0 }, at) => (u0 - drawn[at].u1) / size);
  if (gaps.filter(gap => gap > TRACKED).length < 0.85 * gaps.length) return line;
  const usual = median(gaps);
  drawn.forEach((glyph, at) => {
    glyph.isTracked = true;
    if (at) glyph.isWord = gaps[at - 1] > usual + 0.15;
  });
  return { ...line, text: plain(drawn) };
}

const SAME_BASE = 0.12;
/** Wider than this many times the letter height, and it is another column or cell. */
const GAP = 1.05;
/** The same for text drawn at another time than what stands before it. */
const GAP_BETWEEN = 0.62;
const LEADERS = /^[.·…_\s]+$/;

/** Accents that some programs draw as signs of their own, over the letter before them. */
const ACCENTS = new Map([
  ['¨', '\u0308'],
  ['´', '\u0301'],
  ['`', '\u0300'],
  ['ˆ', '\u0302'],
  ['˜', '\u0303'],
  ['ˇ', '\u030C']
]);

/** Puts an accent drawn over a letter into it: `true` when it belongs to `letter`. */
function joinsAccent(letter, accent) {
  if (!letter || !ACCENTS.has(accent.char) || letter.turn !== accent.turn) return false;
  const middle = (accent.u0 + accent.u1) / 2;
  if (middle < letter.u0 || middle > letter.u1) return false;
  if (Math.abs(accent.base - letter.base) > 0.5 * letter.size) return false;
  const whole = `${letter.char}${ACCENTS.get(accent.char)}`.normalize('NFC');
  if (whole.length > 1) return false;
  letter.char = whole;
  accent.char = '';
  accent.isAccent = true;
  return true;
}

/** Letters drawn one after the other on one line. */
function runsOf(glyphs, isParted) {
  const runs = [];
  let run = null;
  let spaces = [];
  for (const glyph of glyphs) {
    glyph.isRaised = 0;
    glyph.isTracked = false;
    if (glyph.isSpace) {
      spaces.push(glyph);
      continue;
    }
    const before = run?.end;
    if (run && (glyph.isAccent || joinsAccent(before, glyph))) {
      glyph.isWord = false;
      run.glyphs.push(glyph);
      run.last = glyph.order;
      continue;
    }
    const gap = before ? glyph.u0 - before.u1 : 0;
    const size = before ? Math.max(glyph.size, before.size) : glyph.size;
    const goesOn =
      before &&
      glyph.turn === before.turn &&
      !glyph.form &&
      !before.form &&
      Math.abs(glyph.base - before.base) < 0.05 * size &&
      glyph.size / before.size < 1.35 &&
      glyph.size / before.size > 0.74 &&
      gap > -0.4 * size &&
      gap < 0.9 * size &&
      !isParted(before, glyph);
    if (!goesOn) {
      run = { glyphs: [], first: glyph.order };
      runs.push(run);
    }
    const isNear =
      spaces.length > 0 &&
      Math.abs(spaces[0].base - glyph.base) < 0.3 * size &&
      spaces.some(space => space.u1 > (before?.u1 ?? -Infinity) - 0.1 * size);
    glyph.isWord = goesOn
      ? (isNear && gap > -0.1 * size) || gap > (glyph.isAfterGap ? 0.06 : 0.17) * glyph.size
      : false;
    if (goesOn && glyph.startsWord !== undefined) glyph.isWord = glyph.startsWord;
    if (goesOn) addTo(run.glyphs, spaces);
    spaces = [];
    run.glyphs.push(glyph);
    run.end = !goesOn || glyph.u1 >= before.u1 ? glyph : before;
    run.last = glyph.order;
  }
  return runs.map(({ glyphs: own, first, last: end }) => ({ ...lineOf(own), first, last: end }));
}

const joined = (a, b) => ({
  ...lineOf([...a.glyphs, ...b.glyphs].sort((x, y) => x.u0 - y.u0 || x.order - y.order)),
  first: Math.min(a.first, b.first),
  last: Math.max(a.last, b.last)
});

/** Put a small raised or lowered piece (a footnote sign, H₂O) into the line beside it. */
function joinRaised(runs) {
  const usual = median(runs.map(({ size }) => size));
  const gone = new Set();
  const byBase = [...runs].sort((a, b) => b.base - a.base);
  byBase.forEach((run, index) => {
    if (run.drawn.length > 16 || run.size > 1.2 * usual) return;
    let best = null;
    let nearest = Infinity;
    const look = host => {
      if (gone.has(host) || host.turn !== run.turn || host.size > 3.5 * run.size) return;
      const gap = Math.max(run.u0 - host.u1, host.u0 - run.u1);
      if (gap > 0.45 * host.size) return;
      const lift = (run.base - host.base) / host.size;
      if (lift < -0.35 || lift > 0.85) return;
      // The digit of m² stands right behind its letter; a scan gives its size and height roughly.
      const isPower =
        /^[23]$/.test(run.text) &&
        /\p{L}$/u.test(host.text) &&
        Math.abs(run.u0 - host.u1) < 0.2 * host.size &&
        lift > 0.2;
      if (run.size > (isPower ? 1.05 : 0.86) * host.size) return;
      if (lift < -0.35 || lift > (isPower ? 0.85 : 0.62)) return;
      // Between two words of a line, not above or below its letters.
      if (host.drawn.some(({ u0, u1 }) => u0 < run.u1 - 0.8 && u1 > run.u0 + 0.8)) return;
      if (Math.abs(gap) < nearest) {
        best = host;
        nearest = Math.abs(gap);
      }
    };
    const reach = 2 * run.size + 20;
    for (let at = index - 1; at >= 0 && byBase[at].base < run.base + reach; at -= 1)
      look(byBase[at]);
    for (let at = index + 1; at < byBase.length && byBase[at].base > run.base - reach; at += 1)
      look(byBase[at]);
    if (!best) return;
    gone.add(run);
    const isRaised = run.base > best.base + 0.05 * best.size ? 1 : -1;
    for (const glyph of run.drawn) glyph.isRaised = isRaised;
    if (best.u0 >= run.u1 - 0.3 * run.size) best.drawn[0].isWord = true;
    Object.assign(best, joined(best, run));
  });
  return runs.filter(run => !gone.has(run));
}

/** Side of the squares that `placesOf` sorts runs into, in points. */
const SQUARE = 8;

/**
 * The runs of one text by their place. A map draws the same sign ten thousand times, and looking
 * through all of them for each new one took minutes.
 */
function placesOf() {
  const squares = new Map();
  const at = value => Math.floor(value / SQUARE);
  return {
    add(run) {
      const key = `${at(run.u0)} ${at(run.base)}`;
      if (!squares.has(key)) squares.set(key, []);
      squares.get(key).push(run);
    },
    /** All runs not further than `reach` in both directions, and some more. */
    near({ u0, base }, reach) {
      // Very large letters reach over more squares than there are runs.
      if (!(reach < 16 * SQUARE)) return [...squares.values()].flat();
      const found = [];
      for (let x = at(u0 - reach); x <= at(u0 + reach); x += 1)
        for (let y = at(base - reach); y <= at(base + reach); y += 1)
          found.push(...(squares.get(`${x} ${y}`) || []));
      return found;
    }
  };
}

/** Bold made by drawing twice: the second one is not read. */
function withoutDoubles(runs) {
  const kept = [];
  const byText = new Map();
  const doubles = [];
  for (const run of runs) {
    if (!byText.has(run.text)) byText.set(run.text, placesOf());
    const places = byText.get(run.text);
    const twin = places
      .near(run, 0.15 * run.size)
      .find(
        other =>
          Math.abs(other.u0 - run.u0) < 0.15 * run.size &&
          Math.abs(other.base - run.base) < 0.15 * run.size &&
          Math.abs(other.size - run.size) < 0.1 * run.size
      );
    if (twin && !run.drawn[0].form) {
      doubles.push(run);
      for (const glyph of twin.drawn) glyph.isDouble = true;
      continue;
    }
    kept.push(run);
    places.add(run);
  }
  return { kept, doubles };
}

/** What stands before the text of a list entry. `\uE000` and up are the signs of Symbol and Wingdings. */
export const BULLET = /^[•◦▪▫‣●○■□◾◽▶►▸▹➢➤➔→⇒❖◆◇♦✓✔✗✘☐☑☒★☆·∙⁃»›\-–—*o§\uE000-\uF8FF\uFFFD]$/u;
export const NUMBER = /^(?:\(?(\d{1,3}|[a-zA-Z]|[ivx]{1,5}|[IVX]{1,5})[.)]|\[\d{1,3}\])$/;
/**
 * Pieces of a row that are the words of one line, pulled apart to fill its
 * column: evenly spread, drawn one after the other, and as wide as a line
 * above or below. They come out as one.
 */
function joinSpread(row, rows, at) {
  const result = [];
  let chain = [row[0]];
  const close = () => {
    result.push(
      chain.length > 1 && isJustified(chain, rows, at) ? chain.reduce(spreadJoined) : chain
    );
  };
  for (const run of row.slice(1)) {
    const before = last(chain);
    const isNext = run.first > before.last && run.first - before.last < 6;
    if (isNext && run.u0 - before.u1 < 9 * run.size) chain.push(run);
    else {
      close();
      chain = [run];
    }
  }
  close();
  return result.flat();
}

function spreadJoined(a, b) {
  b.drawn[0].isWord = true;
  return joined(a, b);
}

function isJustified(row, rows, at) {
  const { size } = row[0];
  const gaps = row.slice(1).map((run, index) => run.u0 - row[index].u1);
  // The number before a text stands apart from it.
  const isNumbered = /^(\d+(\.\d+)*\.?|\S{1,3})$/.test(row[0].text);
  const own = isNumbered && gaps.length > 1 ? gaps.slice(1) : gaps;
  const widest = mostOf(own);
  if (own.length === 1 && widest > 2.5 * size) return false;
  if (own.length > 1 && widest > 1.5 * leastOf(own) + 0.3 * size) return false;
  const starts = isNumbered ? [row[0].u0, row[1].u0] : [row[0].u0];
  const { u1 } = last(row);
  const words = row.filter(({ text }) => /\p{L}/u.test(text)).length;
  if (words < 0.6 * row.length) return false;
  for (const step of [-1, 1]) {
    for (let other = at + step; rows[other]; other += step) {
      if (Math.abs(rows[other][0].base - row[0].base) > 9 * size) break;
      const isSame = rows[other].some(
        run =>
          run.drawn.length > 20 &&
          Math.abs(run.u1 - u1) < 0.5 * size &&
          starts.some(start => Math.abs(run.u0 - start) < 0.6 * size)
      );
      if (isSame) return true;
    }
  }
  return false;
}

/** A big first letter that reaches over several lines belongs to the first of them. */
function withInitials(lines) {
  const gone = new Set();
  for (const cap of lines) {
    if (cap.drawn.length > 2 || !/^["„“»]?\p{Lu}$/u.test(cap.text)) continue;
    const host = lines.find(
      line =>
        line !== cap &&
        line.turn === cap.turn &&
        cap.size > 1.7 * line.size &&
        line.u0 - cap.u1 > -0.4 * line.size &&
        line.u0 - cap.u1 < 1.2 * line.size &&
        Math.abs(line.base + 0.7 * line.size - (cap.base + 0.7 * cap.size)) < 0.7 * line.size &&
        /^\p{L}/u.test(line.text)
    );
    if (!host) continue;
    gone.add(cap);
    const { u0, size, base, v0, v1 } = host;
    Object.assign(host, lineOf([...cap.glyphs, ...host.glyphs]), { u0, size, base, v0, v1 });
    host.hasInitial = true;
  }
  return gone.size ? lines.filter(line => !gone.has(line)) : lines;
}

/** The number of a chapter: `3.1.2`. */
const SECTION = /^\d{1,2}(\.\d{1,2}){1,4}\.?$/;

const sortedWalls = new WeakMap();

/** The walls from left to right; a page asks for the same ones for every cell. */
function wallsBySide(walls) {
  if (!walls.length) return walls;
  const known = sortedWalls.get(walls);
  if (known?.length === walls.length) return known;
  const sorted = [...walls].sort((a, b) => a.u - b.u);
  sortedWalls.set(walls, sorted);
  return sorted;
}

/**
 * Lines of text. What stands on one line but far apart (columns, cells) comes
 * as several.
 *
 * @param {Object[]} glyphs - In drawing order.
 * @param {Object[]} [walls] - Upright lines `{ u, v0, v1 }`: no line of text goes through one.
 */
export function linesOf(glyphs, walls = []) {
  const sorted = wallsBySide(walls);
  const isParted = (a, b) => {
    const [from, to] = [a.u1 - 0.3 * a.size, b.u0 + 0.3 * b.size];
    let [at, end] = [0, sorted.length];
    while (at < end) {
      const middle = (at + end) >> 1;
      if (sorted[middle].u > from) end = middle;
      else at = middle + 1;
    }
    for (; at < sorted.length && sorted[at].u < to; at += 1) {
      const { v0, v1 } = sorted[at];
      if (v0 < a.base + 0.2 * a.size && v1 > a.base + 0.4 * a.size) return true;
    }
    return false;
  };
  const { kept, doubles } = withoutDoubles(runsOf(glyphs, isParted));
  const runs = joinRaised(kept).sort((a, b) => a.turn - b.turn || b.base - a.base || a.u0 - b.u0);
  const rows = [];
  for (const run of runs) {
    const row = last(rows);
    if (
      row &&
      row[0].turn === run.turn &&
      Math.abs(row[0].base - run.base) < SAME_BASE * Math.max(run.size, row[0].size)
    ) {
      row.push(run);
    } else rows.push([run]);
  }
  for (const row of rows) row.sort((a, b) => a.u0 - b.u0 || a.first - b.first);
  const lines = [];
  rows.forEach((row, at) => {
    let line = null;
    for (const run of row.length > 1 ? joinSpread(row, rows, at) : row) {
      if (!line) {
        line = run;
        continue;
      }
      const gap = run.u0 - line.u1;
      const size = Math.min(run.size, line.size);
      const isNext = run.first - line.last < 6 && run.first > line.last;
      // A value beside a number or a dash is the one of the next column, not what the sign counts.
      const isSaid = gap < 1.2 * size || /[^\d\s.,%€+–-]/u.test(run.text);
      const isMark =
        line.drawn.length < 10 &&
        isSaid &&
        ((BULLET.test(line.text) && gap < 6 * size) ||
          (NUMBER.test(line.text) && gap < 4 * size) ||
          (SECTION.test(line.text) && gap < 6 * size) ||
          (/^\d{1,2}$/.test(line.text) && gap < 5 * size && isBold(run)));
      const isLeader = LEADERS.test(run.text) || /[.·…_]{3,}\s*$/.test(line.text);
      const isForm = Boolean(last(line.drawn).form || run.drawn[0].form);
      let room = (isNext ? GAP : GAP_BETWEEN) * size;
      if (isMark) room = Infinity;
      else if (isLeader) room = 3 * size;
      else if (isForm || run.drawn[0].startsWord !== undefined) room = 1.5 * size;
      const ratio = run.size / line.size;
      const fits = isMark || (ratio < 1.7 && ratio > 0.58);
      if (gap < room && gap > -1.5 * size && fits && !isParted(last(line.drawn), run.drawn[0])) {
        run.drawn[0].isWord = run.drawn[0].startsWord ?? (gap > 0.12 * size || isForm);
        line = joined(line, run);
      } else {
        lines.push(line);
        line = run;
      }
    }
    if (line) lines.push(line);
  });
  return { lines: withInitials(lines.map(markTracked)), doubles };
}

export const isBold = ({ drawn }) => {
  const letters = drawn.filter(({ char, form }) => !form && /[\p{L}\p{N}]/u.test(char));
  return (
    letters.length > 0 &&
    letters.every(
      ({ text, isDouble }) => (text.isBold && !text.isPlain) || text.isStrong || isDouble
    )
  );
};
/** The colours of a line; a link inside a text has one of its own. */
const colorsOf = line =>
  (line.colors ??= new Set(
    line.drawn.filter(({ form }) => !form).map(({ text }) => text.color.join())
  ));
export const colorOf = line => [...colorsOf(line)][0] || '';
export const sharesColor = (a, b) => {
  const colors = colorsOf(b);
  return !colors.size || !colorsOf(a).size || [...colorsOf(a)].some(color => colors.has(color));
};

/** What has no place in the drawing order, such as a form field. */
export const NO_ORDER = 1e9;

const byPlace = (a, b) => a - b;

/** Share of the pairs in which `before` is drawn before `after`; null when there is nothing to compare. */
export function shareBefore(before, after) {
  const a = before.map(({ order }) => order).filter(order => order < NO_ORDER);
  const b = after.map(({ order }) => order).filter(order => order < NO_ORDER);
  if (!a.length || !b.length) return null;
  a.sort(byPlace);
  b.sort(byPlace);
  let at = 0;
  let pairs = 0;
  for (const order of b) {
    while (at < a.length && a[at] < order) at += 1;
    pairs += at;
  }
  return pairs / (a.length * b.length);
}

const WEIGHTS = [
  [/ultra-?light|extra-?light|thin|hairline/i, 200],
  [/light|leicht/i, 300],
  [/semi-?bold|demi/i, 600],
  [/bold|heavy|black|-(bd|blk|hv)/i, 700],
  [/medium|-medi/i, 500]
];
const weightOf = ({ name }) => WEIGHTS.find(([pattern]) => pattern.test(name))?.[1] ?? 400;

/**
 * Files without the names of their fonts can call every letter bold. The font of
 * most letters is the plain one then, and only another font of the same text is bold.
 */
function dropFalseBold(pages) {
  const fonts = new Map();
  let [all, bold] = [0, 0];
  for (const { characters } of pages) {
    for (const { text } of characters) {
      all += 1;
      if (text.isBold) bold += 1;
      fonts.set(text.font.name, (fonts.get(text.font.name) || 0) + 1);
    }
  }
  if (!all || bold < 0.97 * all) return;
  const [[plainFont]] = [...fonts].sort((a, b) => b[1] - a[1]);
  if (/bold|black|heavy|semib|fett/i.test(plainFont)) return;
  for (const { texts } of pages) {
    for (const text of texts) text.isPlain = text.font.name === plainFont;
  }
}

/** In a text set in light letters the regular ones are the strong ones: `text.isStrong`. */
export function markStrong(pages) {
  const counts = new Map();
  const weights = new Map();
  for (const { characters } of pages) {
    for (const { text } of characters) {
      if (!weights.has(text.font)) weights.set(text.font, weightOf(text.font));
      const weight = weights.get(text.font);
      counts.set(weight, (counts.get(weight) || 0) + 1);
    }
  }
  dropFalseBold(pages);
  const [usual] = [...counts].reduce(
    (best, entry) => (entry[1] > best[1] ? entry : best),
    [400, 0]
  );
  if (usual > 500) return;
  for (const { texts } of pages) {
    for (const text of texts) if (weightOf(text.font) >= usual + 100) text.isStrong = true;
  }
}
