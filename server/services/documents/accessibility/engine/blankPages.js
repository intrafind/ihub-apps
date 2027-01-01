// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Scanned pages that show nothing, such as the empty back of a sheet. Nobody has anything to do
 * there, so they are not read and not put on the list of a person.
 *
 * Only what every scan brings along may be on such a page: the grain of the paper, single specks,
 * a shadow along the edge, and punch holes. In doubt a page is not blank. Faint writing, a light
 * stamp, a page number or a single line go to a person, and so does what shines through the paper,
 * which looks the same.
 *
 * @module services/documents/accessibility/engine/blankPages
 */
import { usePdfium } from './readDocument.js';

const PIXELS_PER_POINT = 2;
const MM = (72 / 25.4) * PIXELS_PER_POINT;
/** A larger page would have to be drawn too small to see a thin line on it. */
const LONGEST_SIDE = 3600;
/** The ground is measured in squares of this size, about five millimeters. */
const SQUARE = 30;
/** The ground of a blank page is light and the same all over, in steps of a color channel. */
const LIGHT = 200;
const LIGHT_CHANNEL = 150;
const EVEN = 24;
/** Half the side of the squares whose mean is compared with the ground: a stroke, a soft stain. */
const REACHES = [1, 3];
/** The least step that counts as seen, for each of them, and the grain that could hide one. */
const LEAST_STEP = [6, 3.5];
const MOST_GRAIN = [14, 8];
const TIMES_GRAIN = 7;
/** A single speck up to this size is dust. Many close together can be a faint line in pieces. */
const SPECK = 1.2 * MM;
const MOST_SPECKS = 150;
const CLOSE = 10 * MM;
const MOST_CLOSE = 6;
/** How far a shadow reaches in from the edge, and the step of a sign that stands in it. */
const SHADOW = Math.round(8 * MM);
const IN_SHADOW = 20;
const BESIDE = 15;
/** Where a shadow ends, the grain breaks it up: so far, and so light. */
const FRAYED = Math.round(2 * MM);
const FRAYED_STEP = 10;
/** Punch holes: their size, how far from the edge they are, and from each other. */
const HOLE = [4 * MM, 8.5 * MM];
const HOLE_FROM_EDGE = 20 * MM;
const HOLES_APART = [80, 70, 108].map(own => own * MM);

const middleOf = values => values.sort((a, b) => a - b)[values.length >> 1];

/** The color of the ground in squares, or null when it is dark or changes from place to place. */
function groundOf({ width, height, data }, channel) {
  const [columns, rows] = [Math.ceil(width / SQUARE), Math.ceil(height / SQUARE)];
  const squares = new Float32Array(columns * rows);
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const values = [];
      const [endX, endY] = [
        Math.min(width, (column + 1) * SQUARE),
        Math.min(height, (row + 1) * SQUARE)
      ];
      for (let y = row * SQUARE; y < endY; y += 2)
        for (let x = column * SQUARE; x < endX; x += 2)
          values.push(data[(y * width + x) * 4 + channel]);
      squares[row * columns + column] = middleOf(values);
    }
  }
  // What stands along the edge, such as a shadow, is measured against the paper beside it.
  const inside = (at, count, length) =>
    Math.min(Math.max(at, 1), Math.ceil((length - SQUARE) / SQUARE) - 2, count - 1);
  const paper = squares.slice();
  for (let row = 0; row < rows; row += 1)
    for (let column = 0; column < columns; column += 1)
      squares[row * columns + column] =
        paper[inside(row, rows, height) * columns + inside(column, columns, width)];
  const middle = middleOf([...squares]);
  const around = Math.ceil(SHADOW / SQUARE);
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const at = row * columns + column;
      if (Math.abs(squares[at] - middle) <= EVEN) continue;
      const isInside = Math.min(row, column, rows - 1 - row, columns - 1 - column) > around;
      if (isInside) return null;
      squares[at] = middle;
    }
  }
  return { squares, columns, rows, middle };
}

/** How far each pixel is from the ground beside it. */
function stepsOf({ width, height, data }, { squares, columns, rows }, channel) {
  const steps = new Float32Array(width * height);
  const split = (at, count) => {
    const place = Math.min(count - 1, Math.max(0, at / SQUARE - 0.5));
    const low = Math.min(Math.floor(place), Math.max(0, count - 2));
    return [low, Math.min(count - 1, low + 1), place - low];
  };
  const across = Array.from({ length: width }, (_, x) => split(x, columns));
  for (let y = 0; y < height; y += 1) {
    const [up, down, v] = split(y, rows);
    for (let x = 0; x < width; x += 1) {
      const [left, right, h] = across[x];
      const upper = squares[up * columns + left] * (1 - h) + squares[up * columns + right] * h;
      const lower = squares[down * columns + left] * (1 - h) + squares[down * columns + right] * h;
      const at = y * width + x;
      steps[at] = data[at * 4 + channel] - upper * (1 - v) - lower * v;
    }
  }
  return steps;
}

/** The mean of the square around each pixel. */
function meansOf(steps, width, height, reach) {
  const sums = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1) {
      row += steps[y * width + x];
      sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row;
    }
  }
  const means = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const [y0, y1] = [Math.max(0, y - reach), Math.min(height, y + reach + 1)];
    for (let x = 0; x < width; x += 1) {
      const [x0, x1] = [Math.max(0, x - reach), Math.min(width, x + reach + 1)];
      const sum =
        sums[y1 * (width + 1) + x1] -
        sums[y0 * (width + 1) + x1] -
        sums[y1 * (width + 1) + x0] +
        sums[y0 * (width + 1) + x0];
      means[y * width + x] = sum / ((x1 - x0) * (y1 - y0));
    }
  }
  return means;
}

/** Marks what stands out of the grain. False when the grain is so strong that it can hide a line. */
function markSeen(seen, means, size) {
  const sample = [];
  for (let at = 0; at < means.length; at += 37) sample.push(Math.abs(means[at]));
  const grain = TIMES_GRAIN * middleOf(sample);
  if (grain > MOST_GRAIN[size]) return false;
  const least = Math.max(LEAST_STEP[size], grain);
  for (let at = 0; at < means.length; at += 1) if (Math.abs(means[at]) > least) seen[at] = 1;
  return true;
}

/**
 * Takes the shadow along the four edges away: what is dark from the edge on without a gap. What
 * stands out of the shadow itself stays.
 */
function withoutShadow(seen, steps, width, height) {
  const sides = [
    [height, width, (along, depth) => along * width + depth],
    [height, width, (along, depth) => along * width + width - 1 - depth],
    [width, height, (along, depth) => depth * width + along],
    [width, height, (along, depth) => (height - 1 - depth) * width + along]
  ];
  const gone = new Uint8Array(seen.length);
  for (const [length, deep, at] of sides) {
    const most = Math.min(SHADOW, deep);
    for (let along = 0; along < length; along += 1) {
      const reach = Math.min(BESIDE, along, length - 1 - along);
      let end = 0;
      while (end < most && seen[at(along, end)]) end += 1;
      for (let depth = 0; depth < end; depth += 1) {
        const beside = [];
        for (let off = -reach; off <= reach; off += 5) beside.push(steps[at(along + off, depth)]);
        const isSign =
          depth > 3 &&
          depth < end - 3 &&
          Math.abs(steps[at(along, depth)] - middleOf(beside)) > IN_SHADOW;
        if (!isSign) gone[at(along, depth)] = 1;
      }
      for (let depth = end; end > 3 && depth < Math.min(deep, end + FRAYED); depth += 1)
        if (Math.abs(steps[at(along, depth)]) < FRAYED_STEP) gone[at(along, depth)] = 1;
    }
  }
  return seen.map((own, at) => (gone[at] ? 0 : own));
}

/** What is seen, in groups: pieces that are less than about a millimeter apart belong together. */
function groupsOf(seen, width, height) {
  const cell = Math.round(MM);
  const [columns, rows] = [Math.ceil(width / cell), Math.ceil(height / cell)];
  const cells = new Map();
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!seen[y * width + x]) continue;
      const key = Math.floor(y / cell) * columns + Math.floor(x / cell);
      const box = cells.get(key);
      if (!box) cells.set(key, [x, y, x + 1, y + 1]);
      else {
        box[0] = Math.min(box[0], x);
        box[2] = Math.max(box[2], x + 1);
        box[3] = y + 1;
      }
    }
  }
  const groups = [];
  for (const start of [...cells.keys()]) {
    if (!cells.has(start)) continue;
    const group = [...cells.get(start)];
    cells.delete(start);
    const open = [start];
    while (open.length) {
      const key = open.pop();
      const [row, column] = [Math.floor(key / columns), key % columns];
      for (let y = Math.max(0, row - 1); y <= Math.min(rows - 1, row + 1); y += 1) {
        for (let x = Math.max(0, column - 1); x <= Math.min(columns - 1, column + 1); x += 1) {
          const other = y * columns + x;
          const box = cells.get(other);
          if (!box) continue;
          group[0] = Math.min(group[0], box[0]);
          group[1] = Math.min(group[1], box[1]);
          group[2] = Math.max(group[2], box[2]);
          group[3] = Math.max(group[3], box[3]);
          cells.delete(other);
          open.push(other);
        }
      }
    }
    groups.push(group);
  }
  return groups;
}

/** Groups without the holes of a punch: two or more of one size, in line along one edge. */
function withoutHoles(groups, width, height) {
  const round = groups
    .map(([l, t, r, b]) => ({ w: r - l, h: b - t, x: (l + r) / 2, y: (t + b) / 2 }))
    .map(own => ({
      ...own,
      isHole:
        Math.min(own.w, own.h) >= HOLE[0] &&
        Math.max(own.w, own.h) <= HOLE[1] &&
        Math.abs(own.w - own.h) < 0.25 * own.w
    }));
  const isPair = (one, other, along, across, length) => {
    const apart = Math.abs(one[along] - other[along]);
    const [near, far] = [one[across], length - one[across]];
    return (
      Math.min(near, far) < HOLE_FROM_EDGE &&
      Math.abs(one[across] - other[across]) < 2 * MM &&
      HOLES_APART.some(own => Math.abs(own - apart) < 2 * MM)
    );
  };
  return groups.filter((_, at) => {
    const own = round[at];
    return !(
      own.isHole &&
      round.some(
        other =>
          other !== own &&
          other.isHole &&
          (isPair(own, other, 'y', 'x', width) || isPair(own, other, 'x', 'y', height))
      )
    );
  });
}

/** A quick look: more ink away from the edges than punch holes have. Most pages end here. */
function isFull({ width, height, data }) {
  const edge = Math.round(10 * MM);
  const values = [];
  for (let y = edge; y < height - edge; y += 3)
    for (let x = edge; x < width - edge; x += 3) values.push(data[(y * width + x) * 4 + 1]);
  const light = middleOf(Uint8Array.from(values));
  return values.filter(value => Math.abs(value - light) > 60).length > 0.005 * values.length;
}

/**
 * Whether a drawn page shows nothing.
 *
 * @param {{ width: number, height: number, data: Uint8Array }} picture - Two pixels a point, four
 *   bytes a pixel, the last one unused.
 */
export function isBlank(picture) {
  const { width, height } = picture;
  if (isFull(picture)) return false;
  const grounds = [0, 1, 2].map(channel => groundOf(picture, channel));
  if (grounds.some(ground => !ground || ground.middle < LIGHT_CHANNEL)) return false;
  if (grounds.reduce((sum, { middle }) => sum + middle, 0) < 3 * LIGHT) return false;
  let seen = new Uint8Array(width * height);
  const all = [];
  for (const channel of [0, 1, 2]) {
    const steps = stepsOf(picture, grounds[channel], channel);
    all.push(steps);
    for (const [size, reach] of REACHES.entries())
      if (!markSeen(seen, meansOf(steps, width, height, reach), size)) return false;
  }
  seen = withoutShadow(seen, meansOf(all[1], width, height, 1), width, height);
  const groups = withoutHoles(groupsOf(seen, width, height), width, height);
  // The mean of a square makes a speck wider by its reach on both sides.
  const most = SPECK + 2 * REACHES.at(-1);
  return (
    groups.length <= MOST_SPECKS &&
    groups.every(
      ([l, t, r, b]) =>
        r - l <= most &&
        b - t <= most &&
        groups.filter(own => Math.hypot(own[0] - l, own[1] - t) < CLOSE).length <= MOST_CLOSE
    )
  );
}

/** A page as it is seen, or null when it is too large for a close look. */
function drawn(module, document, index) {
  const page = module._FPDF_LoadPage(document, index);
  if (!page) return null;
  try {
    const width = Math.round(module._FPDF_GetPageWidthF(page) * PIXELS_PER_POINT);
    const height = Math.round(module._FPDF_GetPageHeightF(page) * PIXELS_PER_POINT);
    if (Math.max(width, height) > LONGEST_SIDE || Math.min(width, height) < 2 * SHADOW) return null;
    const bitmap = module._FPDFBitmap_Create(width, height, 0);
    if (!bitmap) return null;
    module._FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
    module._FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 0);
    const at = module._FPDFBitmap_GetBuffer(bitmap);
    const data = module.HEAPU8.slice(at, at + width * height * 4);
    module._FPDFBitmap_Destroy(bitmap);
    return { width, height, data };
  } finally {
    module._FPDF_ClosePage(page);
  }
}

/** Text, a link, a field or a note is a thing to be told, whatever the page looks like. */
const hasContent = ({ characters, annotations }) =>
  annotations.length > 0 || characters.some(({ code }) => code > 32 && code !== 160);

/**
 * @param {Uint8Array} bytes
 * @param {Object[]} pages - The scanned ones, from `readDocument`.
 * @returns {Promise<Set<number>>} The pages on which nothing can be seen.
 */
export async function findBlankPages(bytes, pages) {
  const blank = new Set();
  const wanted = pages.filter(page => !hasContent(page));
  if (!wanted.length) return blank;
  const { module } = await usePdfium();
  const at = module.wasmExports.malloc(bytes.length);
  module.HEAPU8.set(bytes, at);
  const document = module._FPDF_LoadMemDocument(at, bytes.length, 0);
  try {
    for (const { index } of document ? wanted : []) {
      const picture = drawn(module, document, index);
      if (picture && isBlank(picture)) blank.add(index);
    }
  } finally {
    if (document) module._FPDF_CloseDocument(document);
    module.wasmExports.free(at);
  }
  return blank;
}

const pagesOf = ({ content = [], children = [] }) => [
  ...content.map(({ page }) => page),
  ...children.flatMap(pagesOf)
];

/** Whether a node stands on blank pages alone. */
function isOn(node, blank) {
  const pages = pagesOf(node);
  return pages.length > 0 && pages.every(page => blank.has(page));
}

/** Takes the pictures of blank pages out of what is read. What an author said of one stays. */
export function leaveBlank(plan, blank, reason) {
  if (!blank.size) return;
  const without = nodes =>
    nodes
      .filter(node => node.role !== 'Figure' || node.alt?.trim() || !isOn(node, blank))
      .map(node => (node.children ? { ...node, children: without(node.children) } : node));
  plan.children = without(plan.children);
  for (const page of blank) {
    const own = plan.pages[page];
    if (own) own.reasons = own.reasons.filter(other => other !== reason);
  }
}
