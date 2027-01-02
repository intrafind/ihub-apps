// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Coloured dots as the only content of a column: the state of a task, or how good a value is. A
 * reader hears an empty cell unless each of them says what it stands for.
 *
 * @module services/documents/accessibility/engine/structure/cellMarks
 */
import { addTo, around, heightOf, isInside, widthOf } from './glyphs.js';

/** Points. */
const SMALLEST = 3;
const LARGEST = 16;
/** So far beside its dot a word of the legend begins, in widths of the dot. */
const BESIDE = 3;
/** So many cells with nothing but a dot make a column of dots. */
const FEWEST = 3;
/** With so many shapes a page is a drawing, and no table. */
const MOST_SHAPES = 5000;

const isPaper = color => !color || color.every(part => part > 250);
const paintOf = ({ isFilled, isLine, color, lineColor }) => {
  if (isFilled !== false && !isPaper(color)) return color;
  return isLine && !isPaper(lineColor) ? lineColor : null;
};

/** The dots of a page, each with all it is drawn of: a white one with a border has two parts. */
function dotsOf(shapes) {
  const dots = [];
  const places = new Map();
  const ofPictures = new Map();
  for (const shape of shapes) {
    if (!shape.dot) continue;
    if (!ofPictures.has(shape.dot)) ofPictures.set(shape.dot, []);
    ofPictures.get(shape.dot).push(shape);
  }
  for (const [{ color }, own] of ofPictures) {
    const box = around(own.map(shape => shape.box));
    const [u, v] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    const colors = [{ color, isFull: true }];
    dots.push({ u, v, box, shapes: own, colors, width: widthOf(box) });
  }
  for (const shape of shapes) {
    const { box, hasCurves, isPicture, isShading } = shape;
    const [width, height] = [widthOf(box), heightOf(box)];
    if (!hasCurves || isPicture || isShading) continue;
    if (Math.min(width, height) < SMALLEST || Math.max(width, height) > LARGEST) continue;
    if (Math.abs(width - height) > 0.15 * Math.max(width, height)) continue;
    const [u, v] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    const key = `${Math.round(u / 2)}/${Math.round(v / 2)}`;
    let dot = places.get(key);
    if (!dot) {
      dot = { u, v, box, shapes: [], colors: [], width };
      places.set(key, dot);
      dots.push(dot);
    }
    dot.shapes.push(shape);
    const isFull = shape.isFilled !== false && !isPaper(shape.color);
    const color = paintOf(shape);
    if (color) dot.colors.push({ color, isFull });
  }
  return dots
    .filter(({ colors }) => colors.length)
    .map(({ colors, ...dot }) => {
      const { color, isFull } = colors.find(one => one.isFull) || colors[0];
      return { ...dot, color, isFull, key: `${color.map(Math.round).join()}/${isFull}` };
    });
}

/** What the dots outside the tables stand for: the words right beside each of them. */
function legendOf(dots, lines) {
  const names = new Map();
  for (const { u, v, width, key } of dots) {
    const beside = lines
      .filter(
        ({ u0, base, size }) =>
          u0 > u && u0 - u < BESIDE * width && v > base - 0.3 * size && v < base + size
      )
      .sort((a, b) => a.u0 - b.u0)[0];
    const name = beside?.text.trim();
    if (!name || name.length > 60 || !/\p{L}{2}/u.test(name)) continue;
    // One colour with two names tells nothing.
    names.set(key, names.has(key) && names.get(key) !== name ? null : name);
  }
  return names;
}

/**
 * Whether the signs of a column beside its values are those of a traffic light: one in each cell, and
 * not all the same, as the marks of a list are.
 */
function isTrafficLight(filled) {
  if (filled.length < FEWEST || filled.some(({ own }) => own.length > 1)) return false;
  const hues = new Set(filled.map(({ own: [{ color }] }) => (isGrey(color) ? -1 : hueAt(color))));
  return hues.size > 1 && [...hues].every(hue => TRAFFIC.has(hue));
}

/**
 * @param {Object[]} tables - Atoms of the kind `table`.
 * @param {{ shapes: Object[], lines: Object[] }} page - `lines`: those outside the tables.
 * @returns {{ figures: Object[], isUnsure: boolean }} A figure for each dot, to be put into its
 *   cell, with the `name` the legend gives it. `isUnsure`: a dot has no name.
 */
export function marksInCells(tables, { shapes, lines }) {
  const figures = [];
  let isUnsure = false;
  if (!tables.length || shapes.length > MOST_SHAPES) return { figures, isUnsure: false };
  const dots = dotsOf(shapes);
  const isIn = (box, { u, v }) => isInside(box, u, v);
  const outside = dots.filter(dot => !tables.some(({ box }) => isIn(box, dot)));
  const names = legendOf(outside, lines);
  for (const { cells } of tables) {
    const columns = new Map();
    for (const cell of cells) {
      const { box, blocks, glyphs = [], column } = cell;
      if (!box) continue;
      const own = dots.filter(dot => isIn(box, dot)).sort((a, b) => a.u - b.u);
      if (!own.length) continue;
      const isBare = !blocks?.length && !glyphs.some(({ isSpace }) => !isSpace);
      columns.set(column, [...(columns.get(column) || []), { own, isBare }]);
    }
    for (const filled of columns.values()) {
      const isTraffic = isTrafficLight(filled);
      if (filled.filter(({ isBare }) => isBare).length < FEWEST && !isTraffic) continue;
      // What green and red stand for, those who see them are not told either.
      isUnsure ||= !isTraffic && filled.some(({ own }) => own.some(({ key }) => !names.get(key)));
      addTo(
        figures,
        filled
          .flatMap(({ own }) => own)
          .map(dot => ({
            kind: 'figure',
            box: dot.box,
            shapes: dot.shapes,
            mark: { color: dot.color, isFull: dot.isFull, name: names.get(dot.key) || null }
          }))
      );
    }
  }
  return { figures, isUnsure };
}

const WORDS = {
  de: {
    dot: 'Punkt',
    ring: 'Kreis',
    colors: 'rot,orange,gelb,grün,türkis,blau,violett,schwarz,grau,weiß'.split(',')
  },
  en: {
    dot: 'dot',
    ring: 'circle',
    colors: 'red,orange,yellow,green,teal,blue,purple,black,grey,white'.split(',')
  }
};
/** Where each hue ends, in degrees. */
const HUES = [15, 42, 70, 160, 195, 255, 330];
/** Red, orange, yellow and green by their place in `HUES`. */
const TRAFFIC = new Set([0, 1, 2, 3]);

export const isGrey = color =>
  color.length < 3 || Math.max(...color.slice(0, 3)) - Math.min(...color.slice(0, 3)) < 30;

/** The place of the hue of a colour in `HUES`. */
export function hueAt([r, g, b]) {
  const [high, low] = [Math.max(r, g, b), Math.min(r, g, b)];
  const span = high - low;
  const sector =
    high === r ? ((g - b) / span + 6) % 6 : high === g ? (b - r) / span + 2 : (r - g) / span + 4;
  const at = HUES.findIndex(end => sector * 60 < end);
  return at < 0 ? 0 : at;
}

function colorAt(color) {
  if (!isGrey(color)) return hueAt(color);
  const high = Math.max(...color.slice(0, 3));
  return high < 70 ? 7 : high < 235 ? 8 : 9;
}

/** What a dot says: its name in the legend, or how it looks. */
export function wordsOfMark({ name, color, isFull }, language) {
  if (name) return name;
  const words = WORDS[language] || WORDS.en;
  return `${isFull ? words.dot : words.ring}, ${words.colors[colorAt(color)]}`;
}
