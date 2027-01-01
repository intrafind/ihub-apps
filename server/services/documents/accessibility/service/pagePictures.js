// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Pictures of pages for the repair: the part a figure covers, for a model to
 * describe, and whether a page looks as it did before.
 *
 * @module services/documents/accessibility/service/pagePictures
 */
import { PNG } from 'pngjs';
import { factsOf } from '../engine/chartFacts.js';
import { usePdfium } from '../engine/readDocument.js';
import { classesAt } from './areaClasses.js';
import { valuesOn } from './mapValues.js';

/** Longest side of the picture of a figure, in pixels. */
const LONGEST_SIDE = 1200;
/** Of a page that is drawn to cut a figure out of it. */
const LONGEST_PAGE_SIDE = 4000;
/** Of a page that is compared. A page may be 200 inches wide; most are drawn as they are. */
const LONGEST_COMPARED_SIDE = 2000;
const MARGIN = 4;
/** Longest side of the picture of a page with numbers on it. */
const LONGEST_MARKED_SIDE = 1400;
/** Words around a figure that go with it. */
const NEAR_LENGTH = 800;

/** Points of the longest side from which on the small print of a map is lost in one picture. */
const LARGE_MAP = 480;
/** The same for a drawing without letters of its own, whose print nobody can compare, and its scale. */
const LARGE_DRAWING = 300;
const LARGEST_PRINT = 6;
const LIGHT = 235;
const MOSTLY_LIGHT = 0.5;
/** Of a part that shows a quarter of a map: how much larger it must be, and what it shares with the next. */
const LEAST_LARGER = 1.3;
const SHARED = 0.06;
/** `Karte 3`, `Lageplan`, `Bebauungsplan`: what the words around a picture call a map. */
const MAP =
  /(?<!\p{L})(?:\p{L}*karten?|\p{L}*(?:lage|bebauungs|flächennutzungs|übersichts|stadt|orts|strecken|linien|bau)pl(?:an|äne|ans)|maps?|site plan)(?!\p{L})/iu;

/** A channel that differs by less is the soft edge of a letter, not another drawing. */
const VISIBLE = 128;
/** Pixels of a page that may differ: thin edges of letters whose font program was replaced. */
const DIFFERENT_SHARE = 0.0001;
/** Of what is drawn on it: a title page with a few words has few pixels that could differ. */
const DIFFERENT_INK = 0.05;

async function withDocument(bytes, work) {
  const library = await usePdfium();
  const document = await library.loadDocument(new Uint8Array(bytes));
  try {
    return await work(document, library.module);
  } finally {
    document.destroy();
  }
}

/** @returns {Promise<number|null>} Null for a file pdfium does not open. */
export const pageCountOf = bytes =>
  withDocument(bytes, document => document.getPageCount()).catch(() => null);

/** A box of the page as pixels of its picture; the program knows about rotation and margins. */
function pixelsOf(module, page, { width, height }, [left, bottom, right, top], margin = MARGIN) {
  const at = module.wasmExports.malloc(8);
  try {
    const corner = (x, y) => {
      module._FPDF_PageToDevice(page.pageIdx, 0, 0, width, height, 0, x, y, at, at + 4);
      return [...new Int32Array(module.HEAPU8.buffer, at, 2)];
    };
    const [[x0, y0], [x1, y1]] = [corner(left, bottom), corner(right, top)];
    const clamp = (value, max) => Math.max(0, Math.min(max, Math.round(value)));
    return {
      x: clamp(Math.min(x0, x1) - margin, width),
      y: clamp(Math.min(y0, y1) - margin, height),
      right: clamp(Math.max(x0, x1) + margin, width),
      bottom: clamp(Math.max(y0, y1) + margin, height)
    };
  } finally {
    module.wasmExports.free(at);
  }
}

function cut(image, { x, y, right, bottom }) {
  const png = new PNG({ width: right - x, height: bottom - y });
  const source = Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength);
  for (let row = y; row < bottom; row += 1) {
    source.copy(
      png.data,
      (row - y) * png.width * 4,
      (row * image.width + x) * 4,
      (row * image.width + right) * 4
    );
  }
  return PNG.sync.write(png);
}

const pageOf = node => node.content?.[0]?.page ?? pageOfChildren(node);
function pageOfChildren(node) {
  for (const child of node.children || []) {
    const page = pageOf(child);
    if (page !== undefined) return page;
  }
  return undefined;
}

/** The texts of the plan with their places. */
function textsOf(nodes, found = []) {
  for (const node of nodes) {
    // The labels of a drawing are no words around another one.
    if (node.role === 'Figure') continue;
    if (node.text && node.box) {
      found.push({ node, text: node.text, box: node.box, page: pageOf(node) });
    } else if (node.children) textsOf(node.children, found);
  }
  return found;
}

/** The words closest to a figure on its page, in reading order. */
function wordsNear(figure, page, texts, { foreign }) {
  const [left, bottom, right, top] = figure.box;
  const distance = ({ box }) =>
    Math.max(0, box[1] - top, bottom - box[3]) + Math.max(0, box[0] - right, left - box[2]);
  const chosen = new Set();
  let length = 0;
  for (const entry of texts
    .filter(candidate => candidate.page === page && !foreign.has(candidate.node))
    .sort((a, b) => distance(a) - distance(b))) {
    if (length >= NEAR_LENGTH) break;
    chosen.add(entry);
    length += entry.text.length;
  }
  return texts
    .filter(entry => chosen.has(entry))
    .map(({ text }) => text)
    .join('\n')
    .slice(0, NEAR_LENGTH * 2);
}

/** The four quarters of a box, from the top left to the bottom right, each a bit larger. */
function quartersOf([left, bottom, right, top]) {
  const [x, y] = [(left + right) / 2, (bottom + top) / 2];
  const [wide, high] = [SHARED * (right - left), SHARED * (top - bottom)];
  return [
    [left, y - high, x + wide, top],
    [x - wide, y - high, right, top],
    [left, bottom, x + wide, y + high],
    [x - wide, bottom, right, y + high]
  ];
}

/** Whether a picture is mostly white, as a drawing or a sheet is, and a photo is not. */
function isLight({ image, x, y, right, bottom }) {
  let light = 0;
  for (let row = y; row < bottom; row += 1) {
    for (let at = (row * image.width + x) * 4; at < (row * image.width + right) * 4; at += 4) {
      if (Math.min(image.data[at], image.data[at + 1], image.data[at + 2]) > LIGHT) light += 1;
    }
  }
  return light > MOSTLY_LIGHT * (right - x) * (bottom - y);
}

/** The quarters of a large map or diagram, larger than in the picture of the whole: its legend is small print. */
async function detailsOf(module, page, figure, { scale, longestPage, near, facts, whole }) {
  const { box } = figure;
  const longest = Math.max(box[2] - box[0], box[3] - box[1]);
  const isMap =
    Boolean(facts.diagram) ||
    facts.isMap ||
    figure.isMap ||
    (!facts.labels.length && MAP.test(near));
  const isPrint = !facts.labels.length && isLight(whole);
  if (longest < (isPrint ? LARGE_DRAWING : LARGE_MAP) || (!isMap && !isPrint)) return [];
  const larger = Math.min(
    isPrint ? LARGEST_PRINT : 3,
    LONGEST_SIDE / ((0.5 + SHARED) * longest),
    LONGEST_PAGE_SIDE / longestPage
  );
  if (larger < LEAST_LARGER * scale) return [];
  const image = await page.render({ scale: larger, render: 'bitmap' });
  return quartersOf(box)
    .map(quarter => pixelsOf(module, page, image, quarter))
    .filter(area => area.right > area.x && area.bottom > area.y)
    .map(area => cut(image, area));
}

/**
 * The pictures of figures, each with the words around it and what the file says about it.
 *
 * @param {Uint8Array} bytes
 * @param {Object[]} figures - Nodes of the plan.
 * @param {Object} plan
 * @param {Object[]} [pages] - From `readDocument`, for the labels in a drawing.
 * @returns {Promise<Array<{ id: number, page: number, png: Uint8Array, details?: Uint8Array[],
 *   near: string, facts: Object }>>} `details`: the four quarters of a large map. `facts`: see `engine/chartFacts.js`.
 */
export function picturesOf(bytes, figures, plan, pages) {
  const texts = textsOf(plan.children);
  const known = factsOf(figures, plan, pages);
  return withDocument(bytes, async (document, module) => {
    const pictures = [];
    for (const figure of figures) {
      const index = pageOf(figure);
      if (index === undefined || !figure.box) continue;
      const page = document.getPage(index);
      const { originalWidth, originalHeight } = page.getOriginalSize();
      const [left, bottom, right, top] = figure.box;
      const scale = Math.min(
        3,
        LONGEST_SIDE / Math.max(right - left, top - bottom, 1),
        LONGEST_PAGE_SIDE / Math.max(originalWidth, originalHeight, 1)
      );
      const image = await page.render({ scale, render: 'bitmap' });
      const area = pixelsOf(module, page, image, figure.box);
      if (area.right - area.x < 1 || area.bottom - area.y < 1) continue;
      const { foreign, spots, ...facts } = known.get(figure.id);
      if (spots?.signs.length) {
        facts.classes = classesAt(image, spots, box => pixelsOf(module, page, image, box, 0));
      }
      if (spots?.places && (spots.places.numbers.length || facts.legend?.length)) {
        const pixels = box => pixelsOf(module, page, image, box, 0);
        const { values, open, places } = valuesOn(image, spots.places, area, pixels);
        if (values.length) facts.values = values;
        if (open.length) facts.openValues = open;
        if (places.length) facts.places = places;
      }
      const near = wordsNear(figure, index, texts, { foreign });
      const longestPage = Math.max(originalWidth, originalHeight, 1);
      const whole = { ...area, image };
      const details = await detailsOf(module, page, figure, {
        scale,
        longestPage,
        near,
        facts,
        whole
      });
      pictures.push({
        id: figure.id,
        page: index + 1,
        png: cut(image, area),
        ...(details.length ? { details } : {}),
        near,
        facts
      });
    }
    return pictures;
  });
}

const COLORS = {
  text: [0, 70, 200],
  table: [0, 125, 50],
  figure: [190, 0, 150],
  hidden: [205, 60, 0]
};
/** Digits as five columns by seven rows, a row as a number of five bits. */
const DIGITS = [
  [14, 17, 19, 21, 25, 17, 14],
  [4, 12, 4, 4, 4, 4, 14],
  [14, 17, 1, 2, 4, 8, 31],
  [31, 2, 4, 2, 1, 17, 14],
  [2, 6, 10, 18, 31, 2, 2],
  [31, 16, 30, 1, 1, 17, 14],
  [6, 8, 16, 30, 17, 17, 14],
  [31, 1, 2, 4, 8, 8, 8],
  [14, 17, 17, 14, 17, 17, 14],
  [14, 17, 17, 15, 1, 2, 12]
];
const DIGIT_SCALE = 2;
/** Of a pixel that belongs to a letter, and how many of them a number may cover. */
const DARK = 150;
const FEW_DARK = 6;

/** Draws onto a picture of four bytes for each pixel. */
function painterOf({ width, height, data }) {
  const numbers = [];
  // As it was before anything is drawn on it.
  const dark = new Uint8Array(width * height);
  for (let at = 0; at < dark.length; at += 1) {
    dark[at] = Math.min(data[at * 4], data[at * 4 + 1], data[at * 4 + 2]) < DARK ? 1 : 0;
  }
  const darkIn = (left, top, right, bottom) => {
    let count = 0;
    for (let row = top; row < bottom; row += 1) {
      for (let at = left; at < right; at += 1) count += dark[row * width + at];
    }
    return count;
  };
  const fill = (x, y, right, bottom, color) => {
    for (let row = Math.max(0, y); row < Math.min(height, bottom); row += 1) {
      for (let at = Math.max(0, x); at < Math.min(width, right); at += 1) {
        const place = (row * width + at) * 4;
        [data[place], data[place + 1], data[place + 2]] = color;
        data[place + 3] = 255;
      }
    }
  };
  return {
    frame({ x, y, right, bottom }, color, thick) {
      fill(x, y, right, y + thick, color);
      fill(x, bottom - thick, right, bottom, color);
      fill(x, y, x + thick, bottom, color);
      fill(right - thick, y, right, bottom, color);
    },
    /** The number on a ground of its color, at the corner of the box where it covers no letters. */
    number(value, box, color) {
      const digits = [...String(value)].map(Number);
      const wide = digits.length * 6 * DIGIT_SCALE + DIGIT_SCALE;
      const high = 9 * DIGIT_SCALE;
      const cost = ({ left, top }) =>
        // Never on another number.
        numbers.some(
          other =>
            left < other.left + other.wide &&
            other.left < left + wide &&
            Math.abs(top - other.top) < high
        )
          ? Infinity
          : darkIn(left, top, left + wide, top + high);
      const places = [
        [box.x - wide, box.y],
        [box.x - wide, box.y - high],
        [box.x, box.y - high],
        [box.right, box.y],
        [box.x - wide, box.bottom],
        [box.x, box.bottom],
        [box.right, box.y - high],
        // Blocks that begin at the same place have their numbers below each other.
        ...[1, 2, 3, 4, 5].map(step => [box.x - wide, box.y + step * high])
      ].map(([x, y]) => ({
        left: Math.max(0, Math.min(x, width - wide)),
        top: Math.max(0, Math.min(y, height - high))
      }));
      let best = { cost: Infinity, ...places[0] };
      for (const place of places) {
        const own = cost(place);
        if (own < best.cost) best = { cost: own, ...place };
        if (own <= FEW_DARK) break;
      }
      const { left, top } = best;
      numbers.push({ left, wide, top });
      fill(left, top, left + wide, top + high, color);
      digits.forEach((digit, at) => {
        DIGITS[digit].forEach((bits, row) => {
          for (let column = 0; column < 5; column += 1) {
            if (!((bits >> (4 - column)) & 1)) continue;
            const from = left + DIGIT_SCALE * (1 + at * 6 + column);
            const over = top + DIGIT_SCALE * (1 + row);
            fill(from, over, from + DIGIT_SCALE, over + DIGIT_SCALE, [255, 255, 255]);
          }
        });
      });
    }
  };
}

/**
 * Pictures of whole pages with the numbers of their blocks.
 *
 * @param {Uint8Array} bytes
 * @param {Array<{ page: number, marks: Object[] }>} wanted - `page` from 0; `marks` as
 *   `engine/reviewBlocks.js` makes them.
 * @returns {Promise<Uint8Array[]>} In the order of `wanted`.
 */
export function markedPagesOf(bytes, wanted) {
  return withDocument(bytes, async (document, module) => {
    const pictures = [];
    for (const { page: index, marks } of wanted) {
      const page = document.getPage(index);
      const { originalWidth, originalHeight } = page.getOriginalSize();
      const scale = LONGEST_MARKED_SIDE / Math.max(originalWidth, originalHeight, 1);
      const image = await page.render({ scale, render: 'bitmap' });
      const painter = painterOf(image);
      const placed = marks.map(mark => ({
        ...mark,
        color: COLORS[mark.kind],
        places: (mark.areas || [mark.box]).map(box => pixelsOf(module, page, image, box, 2))
      }));
      for (const { places, color, cells = [] } of placed) {
        for (const cell of cells) painter.frame(pixelsOf(module, page, image, cell, 1), color, 1);
        for (const place of places) painter.frame(place, color, 2);
      }
      for (const { places, color, number } of placed) painter.number(number, places[0], color);
      pictures.push(cut(image, { x: 0, y: 0, right: image.width, bottom: image.height }));
    }
    return pictures;
  });
}

function isSame(before, after) {
  if (before.width !== after.width || before.height !== after.height) return false;
  const most = Math.max(8, before.width * before.height * DIFFERENT_SHARE);
  const isDark = ({ data }, at) => Math.min(data[at], data[at + 1], data[at + 2]) < VISIBLE;
  let different = 0;
  let ink = 0;
  for (let at = 0; at < before.data.length; at += 4) {
    if (isDark(before, at) || isDark(after, at)) ink += 1;
    if (
      Math.abs(before.data[at] - after.data[at]) > VISIBLE ||
      Math.abs(before.data[at + 1] - after.data[at + 1]) > VISIBLE ||
      Math.abs(before.data[at + 2] - after.data[at + 2]) > VISIBLE
    ) {
      different += 1;
      if (different > most) return false;
    }
  }
  return different <= Math.max(8, ink * DIFFERENT_INK);
}

/** Closes the page: an open one keeps its pictures unpacked, and a long scan would fill the memory. */
async function pictureToCompare(document, index) {
  const page = document.getPage(index);
  const { originalWidth, originalHeight } = page.getOriginalSize();
  const scale = Math.min(1, LONGEST_COMPARED_SIDE / Math.max(originalWidth, originalHeight, 1));
  try {
    return await page.render({ scale, render: 'bitmap' });
  } finally {
    page.close();
  }
}

/** The numbers of the pages, from 1, that do not look the same in both files. */
export function changedPages(before, after) {
  return withDocument(before, one =>
    withDocument(after, async other => {
      const changed = [];
      for (let index = 0; index < one.getPageCount(); index += 1) {
        if (
          index >= other.getPageCount() ||
          !isSame(await pictureToCompare(one, index), await pictureToCompare(other, index))
        ) {
          changed.push(index + 1);
        }
      }
      return changed;
    })
  );
}
