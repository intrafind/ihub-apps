// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which place of a map a printed number belongs to. Two things prove it: the number and one single
 * name stand on the same area of the map, which is measured in the picture. Or each of the two is
 * the closest one to the other, and they stand to each other as all the others on this map do.
 *
 * @module services/documents/accessibility/service/mapValues
 */
import { gapsOf, join, middleOf, widthOf } from '../engine/boxes.js';

/** Numbers of one look, and the share of them that must have a place. Else they are no values. */
const FEWEST = 4;
const MOST_PLACED = 0.6;
/** Of a channel: how far two pixels of one area may differ. */
const SAME = 3;
/** Of the picture. A larger area is the ground of all. */
const LARGEST_AREA = 0.45;
/** Of a text: the least that its area must have of its place. */
const LEAST_UNDER = 0.25;
/** In heights of a letter: between two lines of a name, and between a name and its number. */
const NEXT_LINE = 0.45;
const NEAR = 1.6;
/** Of the distance to the second closest one. */
const CLOSER = 0.6;
/** Share of the pairs of a map that stand to each other in this way. */
const USUAL = 0.25;
/** Names that go on in the next line. */
const GOES_ON = /(?:-|\p{L}\.|(?<!\p{L})(?:a|am|an|der|im|in|bei|ob|und|of|the|St))$/iu;
/** `feldbruck`, `Fürsten-`: the other half of this name stands elsewhere. */
const PIECE = /^\p{Ll}|\p{L}-$/u;
const LONGEST_NAME = 60;
const MOST_LINES = 3;

const numberIn = text =>
  Number(
    text
      .replace(/[^\d.,]/g, '')
      .replace(/\./g, '')
      .replace(',', '.')
  );

/** Numbers that count up from one are keys of a list. */
function areKeys(numbers) {
  const own = new Set(numbers.map(({ text }) => numberIn(text)));
  return [...own].every(Number.isInteger) && own.size >= 0.6 * Math.max(...own);
}

/** The areas of a picture, filled from the texts that stand on them. */
class Areas {
  constructor(image, whole) {
    this.image = image;
    this.whole = whole;
    this.known = new Int32Array(image.width * image.height);
    this.sizes = [0];
  }

  colorAt(at) {
    const { data } = this.image;
    return [data[4 * at], data[4 * at + 1], data[4 * at + 2]];
  }

  /** Takes all pixels of one color that hang together. */
  fill(start) {
    const { width } = this.image;
    const { x, y, right, bottom } = this.whole;
    const { data } = this.image;
    const color = this.colorAt(start);
    const id = this.sizes.length;
    const isSame = at =>
      color.every((value, part) => Math.abs(data[4 * at + part] - value) <= SAME);
    const open = [start];
    this.known[start] = id;
    let size = 0;
    while (open.length) {
      const at = open.pop();
      size += 1;
      const [column, row] = [at % width, Math.floor(at / width)];
      const next = [
        column > x ? at - 1 : -1,
        column < right - 1 ? at + 1 : -1,
        row > y ? at - width : -1,
        row < bottom - 1 ? at + width : -1
      ];
      for (const other of next) {
        if (other < 0 || this.known[other] || !isSame(other)) continue;
        this.known[other] = id;
        open.push(other);
      }
    }
    this.sizes.push(size);
  }

  /** The area a text stands on, or 0. */
  under({ x, y, right, bottom }) {
    const { width } = this.image;
    const counts = new Map();
    const pixels = Math.max(1, (right - x) * (bottom - y));
    for (let row = y; row < bottom; row += 1) {
      for (let at = row * width + x; at < row * width + right; at += 1) {
        if (!this.known[at]) this.fill(at);
        counts.set(this.known[at], (counts.get(this.known[at]) || 0) + 1);
      }
    }
    // A letter is a small area of its own.
    const large = [...counts].filter(([id]) => this.sizes[id] > pixels).sort((a, b) => b[1] - a[1]);
    const [[id, count] = [0, 0]] = large;
    const { x: left, y: top, right: end, bottom: low } = this.whole;
    const isGround = this.sizes[id] > LARGEST_AREA * (end - left) * (low - top);
    return count > LEAST_UNDER * pixels && !isGround ? id : 0;
  }
}

/** Lines of one name: right under each other, of one size, on the same area. */
function blocksOf(names) {
  const sorted = [...names].sort((a, b) => b.box[3] - a.box[3]);
  const blocks = [];
  for (const line of sorted) {
    const block = blocks.find(({ lines }) => {
      const last = lines.at(-1);
      const up = last.box[1] - line.box[3];
      const isUnder =
        Math.abs(last.size - line.size) < 0.06 * line.size &&
        up < NEXT_LINE * line.size &&
        up > -0.8 * line.size &&
        gapsOf(last.box, line.box)[0] === 0;
      if (!isUnder || lines.length >= MOST_LINES) return false;
      // `Fürsten-` and `feldbruck` can stand on two sides of a border.
      if (/\p{L}-$/u.test(last.text)) return true;
      if (last.area && line.area) return last.area === line.area;
      return GOES_ON.test(last.text);
    });
    if (block) {
      block.lines.push(line);
      block.box = join(block.box, line.box);
      if (block.area !== line.area) block.area = 0;
    } else blocks.push({ lines: [line], box: line.box, size: line.size, area: line.area });
  }
  return blocks.map(({ lines, ...block }) => ({
    ...block,
    lines: lines.map(({ text }) => text),
    text: lines
      .map(({ text }) => text)
      .reduce((text, line) =>
        /\p{L}-$/u.test(text)
          ? text.slice(0, /^\p{Ll}/u.test(line) ? -1 : undefined) + line
          : `${text} ${line}`
      )
  }));
}

/** Numbers of one size, and those in brackets for themselves. */
function looksOf(numbers) {
  const looks = [];
  for (const number of numbers) {
    const isInBrackets = /^\(/.test(number.text);
    const look = looks.find(
      own => own.isInBrackets === isInBrackets && Math.abs(own.size - number.size) < 0.08 * own.size
    );
    if (look) look.numbers.push(number);
    else looks.push({ isInBrackets, size: number.size, numbers: [number] });
  }
  return looks.filter(({ numbers: own }) => own.length >= FEWEST && !areKeys(own));
}

/** How a number stands to its name: over, under, left or right of it. */
function sideOf(number, name) {
  const [across, up] = gapsOf(number.ground || number.box, name.box);
  if (across > up) return middleOf(number.box, 0) < middleOf(name.box, 0) ? 'left' : 'right';
  return middleOf(number.box, 1) > middleOf(name.box, 1) ? 'over' : 'under';
}

function distanceOf(number, name) {
  const box = number.ground || number.box;
  const off = Math.abs(middleOf(box, 0) - middleOf(name.box, 0));
  // Of two names as close as each other, the one in the middle over the number is its own.
  return Math.hypot(...gapsOf(box, name.box)) + 0.1 * Math.max(0, off - widthOf(name.box) / 4);
}

const closest = (from, all, distance) => {
  const [first, second] = all
    .map(other => ({ other, gap: distance(from, other) }))
    .sort((a, b) => a.gap - b.gap);
  return first && { ...first, next: second?.gap ?? Infinity };
};

/** The pairs of one look that stand on one area, with no other name and no other such number there. */
function byArea(numbers, blocks) {
  const pairs = new Map();
  for (const number of numbers) {
    if (!number.area) continue;
    const names = blocks.filter(({ area }) => area === number.area);
    const others = numbers.filter(({ area }) => area === number.area);
    if (names.length === 1 && others.length === 1) pairs.set(number, names[0]);
  }
  return pairs;
}

/** The pairs that are closest to each other, and stand to each other as others do. */
function byDistance(numbers, blocks, known) {
  const taken = new Set(known.values());
  // A number on an area with one name is never that of a name on another area.
  const free = blocks.filter(block => !taken.has(block));
  const open = numbers.filter(number => !known.has(number));
  const found = [];
  for (const number of open) {
    const own = closest(number, blocks, distanceOf);
    if (!own || !free.includes(own.other) || own.gap > NEAR * number.size) continue;
    if (own.gap > CLOSER * own.next) continue;
    const back = closest(own.other, numbers, (name, other) => distanceOf(other, name));
    if (back.other !== number || back.gap > CLOSER * back.next) continue;
    if (number.area && own.other.area && number.area !== own.other.area) continue;
    found.push({ number, name: own.other, side: sideOf(number, own.other) });
  }
  const all = [...known].map(([number, name]) => sideOf(number, name));
  const sides = [...all, ...found.map(({ side }) => side)];
  return new Map(
    found
      .filter(({ side }) => sides.filter(other => other === side).length >= USUAL * sides.length)
      .map(({ number, name }) => [number, name])
  );
}

/** The names a number can belong to: on its area, or close to it. */
const namesNear = (number, blocks) =>
  blocks
    .filter(
      block =>
        (number.area && block.area === number.area) ||
        distanceOf(number, block) < 1.5 * NEAR * number.size
    )
    .map(({ text }) => text)
    .filter(text => !PIECE.test(text));

/**
 * @param {{ data: Uint8Array, width: number, height: number }} image - Of the page.
 * @param {{ names: Object[], numbers: Object[] }} places - From `engine/mapTexts.js`.
 * @param {{ x: number, y: number, right: number, bottom: number }} whole - The pixels of the map.
 * @param {(box: number[]) => Object} pixelsOf - The pixels of a box.
 * @returns {{ values: Array<{ name: string, lines: string[], numbers: string[] }>,
 *   open: Array<{ text: string, near: string[] }> }} `open`: numbers of the same kind whose place
 *   nobody can tell for sure, each with the names it can belong to.
 */
export function valuesOn(image, { names, numbers }, whole, pixelsOf) {
  const nothing = { values: [], open: [] };
  const looks = looksOf(numbers);
  if (!looks.length || names.length < FEWEST) return nothing;
  const areas = new Areas(image, whole);
  const placed = text => {
    const { x, y, right, bottom } = pixelsOf(text.box);
    const side = Math.floor((right - x) / 5);
    return {
      ...text,
      area: areas.under({
        x: Math.max(whole.x, x + side),
        y: Math.max(whole.y, y),
        right: Math.min(whole.right, right - side),
        bottom: Math.min(whole.bottom, bottom)
      })
    };
  };
  const blocks = blocksOf(names.map(placed)).filter(({ text }) => text.length <= LONGEST_NAME);
  const byName = new Map();
  const open = [];
  for (const { numbers: own } of looks) {
    const seen = own.map(placed);
    const inArea = byArea(seen, blocks);
    const pairs = new Map([...inArea, ...byDistance(seen, blocks, inArea)]);
    if (pairs.size < Math.max(FEWEST, MOST_PLACED * own.length)) continue;
    for (const number of seen) {
      const name = pairs.get(number);
      if (!name || PIECE.test(name.text))
        open.push({ text: number.text, near: namesNear(number, blocks) });
      else byName.set(name, [...(byName.get(name) || []), number.text]);
    }
  }
  return {
    values: [...byName].map(([{ text, lines }, texts]) => ({ name: text, lines, numbers: texts })),
    open
  };
}
