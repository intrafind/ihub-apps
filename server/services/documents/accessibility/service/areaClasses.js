// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which entry of the legend the area under a name of a map has, measured in the picture: the color
 * between and around the letters of the name against the colors of the signs.
 *
 * @module services/documents/accessibility/service/areaClasses
 */

/** Of a channel: how far a pixel may be off the color of a sign, and how far two signs must be apart. */
const SAME = 4;
const APART = 10;
const FEWEST_SIGNS = 2;
/** Points of a patch of color, and how much longer than high it can be. A line is none. */
const SMALLEST_PATCH = 4;
const LONGEST_PATCH = 5;
/** Of the pixels inside of a sign, when it is a plain patch of one color. */
const PLAIN = 0.7;
/**
 * The middle of a name: the area of a town is often hardly larger than its name, which then lies on
 * the next areas with its ends. Share of its width, and heights of a letter over and under it.
 */
const MIDDLE = 0.5;
const AROUND = 0.1;
/** Of the pixels there that have the color of a sign, and of all of them. */
const CLEAR = 0.78;
const SEEN = 0.1;
const FEWEST_PIXELS = 0.12;
/** Letters are dark. A sign as dark as they are says nothing. */
const DARK = 60;

const isNear = (one, other, room) => one.every((value, at) => Math.abs(value - other[at]) <= room);

function isPatch([left, bottom, right, top]) {
  const [low, high] = [right - left, top - bottom].sort((a, b) => a - b);
  return low >= SMALLEST_PATCH && high <= LONGEST_PATCH * low;
}

/** Calls `visit` with the color of each pixel of an area. */
function eachPixel({ data, width }, { x, y, right, bottom }, visit) {
  for (let row = y; row < bottom; row += 1) {
    for (let at = (row * width + x) * 4; at < (row * width + right) * 4; at += 4) {
      visit([data[at], data[at + 1], data[at + 2]]);
    }
  }
}

/** The color of a sign without its frame, or null when it is no plain patch. */
function colorOf(image, { x, y, right, bottom }) {
  const [wide, high] = [(right - x) / 4, (bottom - y) / 4].map(Math.floor);
  const inner = { x: x + wide, y: y + high, right: right - wide, bottom: bottom - high };
  const counts = new Map();
  let all = 0;
  eachPixel(image, inner, color => {
    const key = color.join(',');
    counts.set(key, (counts.get(key) || 0) + 1);
    all += 1;
  });
  const [color, count] = [...counts].sort((a, b) => b[1] - a[1])[0] || [];
  return count >= PLAIN * all ? color.split(',').map(Number) : null;
}

/**
 * @param {{ data: Uint8Array, width: number }} image - Of the page, four bytes for each pixel.
 * @param {{ signs: Array<{ entry: string, box: number[] }>,
 *   names: Array<{ text: string, box: number[], size: number }> }} spots - In points of the page.
 * @param {(box: number[]) => { x: number, y: number, right: number, bottom: number }} areaOf - The
 *   pixels of a box.
 * @returns {Map<string, { entry?: string, seen: string[] }>} For each name the entry whose color
 *   is clear, and all whose color stands there. Nothing for a name that stands on the map twice.
 */
export function classesAt(image, { signs, names }, areaOf) {
  const classes = signs
    .filter(({ box }) => isPatch(box))
    .map(({ entry, box }) => ({ entry, color: colorOf(image, areaOf(box)) }))
    .filter(({ color }) => color && Math.max(...color) > DARK);
  const areApart = classes.every((one, at) =>
    classes.slice(at + 1).every(other => !isNear(one.color, other.color, APART))
  );
  const found = new Map();
  if (classes.length < FEWEST_SIGNS || !areApart) return found;
  const all = names.map(({ text }) => text);
  for (const { text, box, size } of names) {
    if (all.indexOf(text) !== all.lastIndexOf(text)) continue;
    const side = ((1 - MIDDLE) * (box[2] - box[0])) / 2;
    const room = AROUND * size;
    const area = areaOf([box[0] + side, box[1] - room, box[2] - side, box[3] + room]);
    const counts = classes.map(() => 0);
    let pixels = 0;
    eachPixel(image, area, color => {
      pixels += 1;
      const at = classes.findIndex(own => isNear(own.color, color, SAME));
      if (at >= 0) counts[at] += 1;
    });
    const sum = counts.reduce((one, other) => one + other, 0);
    if (!sum || sum < FEWEST_PIXELS * pixels) continue;
    const most = Math.max(...counts);
    found.set(text, {
      ...(most >= CLEAR * sum ? { entry: classes[counts.indexOf(most)].entry } : {}),
      seen: classes.filter((_, at) => counts[at] >= SEEN * sum).map(({ entry }) => entry)
    });
  }
  return found;
}
