// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Traffic lights and other round signs of one colour that are small pictures: some programs store them
 * as a picture each, others as a dozen strips of half a point. Nothing in the file says their colour,
 * so the page is drawn where they stand.
 *
 * @module services/documents/accessibility/engine/colouredPictures
 */
import { heightOf, join, widthOf } from './boxes.js';
import { cornersOn, drawn, drawPages } from './hiddenText.js';
import { hueAt, isGrey } from './structure/cellMarks.js';

/** Points. */
const SMALLEST = 3;
const LARGEST = 16;
/** Between two strips of one sign. */
const TOUCHING = 0.3;
/** Fewer on a page are no column of a table. */
const FEWEST = 3;
/** With so many small pictures a page is a drawing. */
const MOST = 20_000;
const PIXELS_PER_POINT = 3;
const LONGEST_SIDE = 4000;
/** Shares of the pixels of a round sign that have its colour, and of those in the corners around it. */
const FULL = 0.7;
const CORNER = 0.3;

/** Small pictures that touch and make a round sign: `{ box, shapes }`. */
function signsOf({ shapes }) {
  const small = shapes.filter(
    ({ isPicture, box }) => isPicture && Math.max(widthOf(box), heightOf(box)) <= LARGEST
  );
  if (small.length < FEWEST || small.length > MOST) return [];
  const signs = [];
  for (const shape of small) {
    const { box } = shape;
    // The strips of a sign are drawn one after the other.
    const last = signs.at(-1);
    const isPart =
      last &&
      box[0] <= last.box[2] + TOUCHING &&
      box[2] >= last.box[0] - TOUCHING &&
      box[1] <= last.box[3] + TOUCHING &&
      box[3] >= last.box[1] - TOUCHING;
    const whole = isPart && join(last.box, box);
    if (whole && Math.max(widthOf(whole), heightOf(whole)) <= LARGEST) {
      last.box = whole;
      last.shapes.push(shape);
    } else signs.push({ box: [...box], shapes: [shape] });
  }
  const round = signs.filter(({ box }) => {
    const [wide, tall] = [widthOf(box), heightOf(box)];
    return Math.min(wide, tall) >= SMALLEST && Math.abs(wide - tall) < 0.25 * Math.max(wide, tall);
  });
  return round.length < FEWEST ? [] : round;
}

/** The colour of a round sign, or null when it is none, or has several colours. */
function colourIn(data, width, [left, top, right, bottom]) {
  const [middleX, middleY] = [(left + right) / 2, (top + bottom) / 2];
  const [radiusX, radiusY] = [(right - left) / 2, (bottom - top) / 2];
  const hues = new Map();
  let inside = 0;
  let outside = 0;
  let painted = 0;
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const at = 4 * (y * width + x);
      // pdfium writes blue first.
      const color = [data[at + 2], data[at + 1], data[at]];
      const away = Math.hypot((x + 0.5 - middleX) / radiusX, (y + 0.5 - middleY) / radiusY);
      if (away < 0.8) {
        inside += 1;
        if (isGrey(color)) continue;
        const hue = hueAt(color);
        const own = hues.get(hue) || { count: 0, sum: [0, 0, 0] };
        hues.set(hue, own);
        own.count += 1;
        color.forEach((part, channel) => (own.sum[channel] += part));
      } else if (away > 1.2) {
        outside += 1;
        if (!isGrey(color)) painted += 1;
      }
    }
  }
  const [most] = [...hues.values()].sort((a, b) => b.count - a.count);
  if (!most || most.count < FULL * inside || painted > CORNER * outside) return null;
  return most.sum.map(part => Math.round(part / most.count));
}

function lookAt(module, page, signs) {
  const [wide, tall] = [module._FPDF_GetPageWidthF(page), module._FPDF_GetPageHeightF(page)];
  const scale = Math.min(PIXELS_PER_POINT, LONGEST_SIDE / Math.max(wide, tall));
  const size = { width: Math.ceil(wide * scale), height: Math.ceil(tall * scale) };
  const places = cornersOn(
    module,
    page,
    size,
    signs.map(({ box }) => box)
  );
  const [left, top, right, bottom] = places.reduce(join);
  const window = [
    Math.max(0, left),
    Math.max(0, top),
    Math.min(size.width, right),
    Math.min(size.height, bottom)
  ];
  if (window[2] <= window[0] || window[3] <= window[1]) return;
  const data = drawn(module, page, size, window);
  signs.forEach((sign, no) => {
    const [x0, y0, x1, y1] = places[no];
    if (x0 < window[0] || y0 < window[1] || x1 > window[2] || y1 > window[3]) return;
    const box = [x0 - window[0], y0 - window[1], x1 - window[0], y1 - window[1]];
    const color = colourIn(data, window[2] - window[0], box);
    if (!color) return;
    const dot = { color };
    for (const shape of sign.shapes) shape.dot = dot;
  });
}

/**
 * Gives the pictures of each round sign the same `dot`, `{ color }`.
 *
 * @param {Object} module - pdfium.
 * @param {Uint8Array} bytes - Of the file.
 * @param {Object[]} pages - From `readDocument`. Their shapes are changed.
 */
export function markColouredPictures(module, bytes, pages) {
  const wanted = pages.flatMap(page => {
    const signs = signsOf(page);
    return signs.length ? [{ page, signs }] : [];
  });
  drawPages(module, bytes, wanted, (own, { signs }) => lookAt(module, own, signs));
}
