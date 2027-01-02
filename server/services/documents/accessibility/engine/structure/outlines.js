// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds text that is drawn as shapes: rows of filled outlines, each as large as a letter, where the
 * file has no text. A reader sees a line, a screen reader has nothing to say.
 *
 * @module services/documents/accessibility/engine/structure/outlines
 */
import { areaOf, around, heightOf, isInside, shareInside, widthOf } from '../boxes.js';
import { addTo, last, leastOf, median, mostOf } from './glyphs.js';
import { clustersOf } from './shapes.js';

/** Letters of a text that somebody can read, in points. */
const [SMALLEST, LARGEST] = [2.5, 90];
/** Fewer shapes beside each other are signs or pictures. */
const FEWEST = 4;
/** More small shapes than this are a map or a pattern; it is not looked at for minutes. */
const MOST = 20000;

const nearly = (a, b, room) => Math.abs(a - b) <= room;
const sizeOf = box => Math.max(widthOf(box), heightOf(box));

/** The outer edges of the letters in a path, without the holes in them. */
function outerOf(boxes) {
  const sorted = [...boxes].sort((a, b) => a[0] - b[0] || b[2] - a[2]);
  const kept = [];
  for (const box of sorted) {
    const isHole = kept
      .slice(-4)
      .some(o => o[0] <= box[0] && o[2] >= box[2] && o[1] <= box[1] && o[3] >= box[3]);
    if (!isHole) kept.push(box);
  }
  return kept;
}

/** What can be a letter: `{ box, shape, points }`. */
function lettersIn(shapes) {
  return shapes.flatMap(shape => {
    const { isPicture, isShading, isFilled, points = 0, hasCurves, contours, rects } = shape;
    if (isShading || isFilled === false) return [];
    // One letter can be a picture as well.
    if (isPicture) return [{ box: shape.box, shape, isRound: true }];
    const parts = contours || (rects?.length > 3 && points > 7 * rects.length ? rects : null);
    if (parts && widthOf(shape.box) > 1.5 * heightOf(shape.box)) {
      return outerOf(parts).map(box => ({ box, shape, isPart: true, isRound: true }));
    }
    const isRound = hasCurves || points > 6;
    return [{ box: shape.box, shape, isRound, points }];
  });
}

const signOf = ({ box, points = 0 }, size) =>
  `${points}/${Math.round((10 * widthOf(box)) / size)}/${Math.round((10 * heightOf(box)) / size)}`;

/** Whether shapes beside each other stand and look like the letters of a line. */
function isLine(items) {
  if (items.length < FEWEST) return false;
  const heights = items.map(({ box }) => heightOf(box)).sort((a, b) => a - b);
  const size = heights[Math.floor(0.85 * (heights.length - 1))];
  if (size < SMALLEST) return false;
  const round = items.filter(({ isRound }) => isRound).length;
  if (round < 3 || round < 0.55 * items.length) return false;
  const width = median(items.map(({ box }) => widthOf(box)));
  if (width < 0.18 * size || width > 1.15 * size) return false;
  const large = items.filter(({ box }) => heightOf(box) > 0.4 * size);
  if (large.length < FEWEST) return false;
  const base = median(large.map(({ box }) => box[1]));
  const onBase = large.filter(({ box }) => nearly(box[1], base, 0.12 * size)).length;
  if (onBase < 0.6 * large.length) return false;
  // Letters stand beside each other. The parts of a drawing lie on and below each other.
  const across = [...large].sort((a, b) => a.box[0] - b.box[0]);
  const crossed = across.slice(1).filter(({ box }, at) => {
    const before = across[at].box;
    return before[2] - box[0] > 0.35 * Math.min(widthOf(box), widthOf(before));
  }).length;
  if (crossed > 0.15 * large.length) return false;
  if (large.some(({ box }) => widthOf(box) > 2.2 * size)) return false;
  // Icons, bullets and patterns are the same shape again and again.
  const isDrawn = large.every(({ isPart, shape }) => !isPart && !shape.isPicture);
  if (isDrawn && new Set(large.map(({ points }) => points)).size < 3) return false;
  const signs = new Set(large.map(item => signOf(item, size)));
  return signs.size >= Math.max(3, Math.min(6, 0.3 * large.length));
}

/**
 * @param {Object[]} shapes - Of the page, with their boxes along the text.
 * @param {Object[]} glyphs - The letters the page has as text.
 * @returns {Object[]} Lines `{ box, size, shapes, letters }`: where text stands that nothing says.
 */
export function outlinedLines(shapes, glyphs) {
  const items = lettersIn(shapes).filter(({ box }) => sizeOf(box) <= LARGEST && sizeOf(box) > 0.4);
  if (items.length < FEWEST || items.length > MOST) return [];
  const large = items.filter(({ box }) => heightOf(box) >= SMALLEST);
  const isBeside = (a, b) => {
    const [low, high] = [Math.min(heightOf(a), heightOf(b)), Math.max(heightOf(a), heightOf(b))];
    const shared = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
    const gap = Math.max(a[0], b[0]) - Math.min(a[2], b[2]);
    return shared > 0.6 * low && gap < 0.9 * high && gap > -0.5 * high && high < 2.8 * low;
  };
  const groups = clustersOf(large, 0.9 * LARGEST, { joins: isBeside });
  const rows = groups.filter(isLine);
  if (!rows.length) return [];
  // Words of one to three letters further along the line.
  const short = groups.filter(
    group => group.length < FEWEST && group.some(({ isRound }) => isRound)
  );
  for (const row of rows) {
    const size = mostOf(row.map(({ box }) => heightOf(box)));
    for (let at = short.length - 1; at >= 0; at -= 1) {
      const [own, box] = [
        around(short[at].map(item => item.box)),
        around(row.map(item => item.box))
      ];
      const gap = Math.max(own[0], box[0]) - Math.min(own[2], box[2]);
      const isLevel = own[1] > box[1] - 0.15 * size && own[3] < box[3] + 0.15 * size;
      if (isLevel && gap < 1.3 * size && widthOf(own) < 3 * size)
        addTo(row, short.splice(at, 1)[0]);
    }
  }
  return rows.flatMap(row => {
    const box = around(row.map(item => item.box));
    const size = mostOf(row.map(item => heightOf(item.box)));
    const covered = glyphs.filter(
      ({ isSpace, u0, u1, base, size: own }) =>
        !isSpace && isInside(box, (u0 + u1) / 2, base + 0.3 * own)
    ).length;
    if (covered > 0.3 * row.length) return [];
    // Dots, accents and signs between the letters, and the edges of letters drawn once more.
    const [l, b, r, t] = box;
    const room = [l - 0.4 * size, b - 0.3 * size, r + 0.4 * size, t + 0.4 * size];
    const more = shapes.filter(
      ({ box: [x, y, u, v], isPicture }) =>
        !isPicture &&
        v - y < 1.15 * size &&
        u - x < 1.5 * size &&
        isInside(room, (x + u) / 2, (y + v) / 2)
    );
    const own = new Set([...row.map(({ shape }) => shape), ...more]);
    return [{ box, size, letters: row.length, shapes: [...own] }];
  });
}

const sharedOf = (a, b, at) => Math.min(a[at + 2], b[at + 2]) - Math.max(a[at], b[at]);

/** Lines right below each other as one: `{ box, lines, shapes }`. */
export function outlinedBlocks(lines) {
  const blocks = [];
  for (const line of [...lines].sort((a, b) => b.box[3] - a.box[3])) {
    const host = blocks.find(({ box, lines: own }) => {
      const before = last(own);
      const [low, high] = [before.size, line.size].sort((a, b) => a - b);
      const isLevel = sharedOf(box, line.box, 1) > 0.5 * line.size;
      const gap = isLevel
        ? -sharedOf(box, line.box, 0)
        : Math.max(-sharedOf(box, line.box, 1), sharedOf(box, line.box, 0) > 0 ? 0 : Infinity);
      return high < 1.7 * low && gap < 1.3 * high;
    });
    if (host) {
      host.lines.push(line);
      host.box = around([host.box, line.box]);
    } else blocks.push({ box: line.box, lines: [line] });
  }
  return blocks.map(block => ({
    ...block,
    shapes: [...new Set(block.lines.flatMap(({ shapes }) => shapes))]
  }));
}

/** Whether two boxes stand beside or below each other with little between them. */
function isNear(a, b, room) {
  const [across, up] = [-sharedOf(a, b, 0), -sharedOf(a, b, 1)];
  return Math.max(across, 0) + Math.max(up, 0) < room && Math.min(across, up) < 0;
}

/** An emblem is no larger than this share of a page. */
const EMBLEM = 0.04;

/** Whether a small drawing stands right beside the letters: together they are a logo. */
function isEmblemOf(figure, { box, lines }, sheet) {
  if (figure.isChart || areaOf(figure.box) > EMBLEM * areaOf(sheet) || lines.length > 5)
    return false;
  const { size } = lines[0];
  const isLarge = figure.isPicture || figure.shapes.some(own => heightOf(own.box) > 1.4 * size);
  return isLarge && isNear(figure.box, box, 2 * size);
}

/** Whether what lies beside or below a line is a word too short to be found as a line. */
const isWordOf = (figure, { box, lines: [{ size }] }) =>
  !figure.isChart &&
  !figure.isPicture &&
  heightOf(figure.box) < 4 * size &&
  figure.shapes.every(own => heightOf(own.box) < 1.4 * size && widthOf(own.box) < 8 * size) &&
  isNear(figure.box, box, 1.3 * size);

/**
 * Puts the letters that are drawn as shapes where they belong: into the chart or logo they are part
 * of, or into a figure of their own, a line or a block each. Scraps of a line are no figures.
 *
 * @param {Object[]} figures - From `figuresOf`.
 * @param {Object[]} blocks - From `outlinedBlocks`.
 * @param {number[]} sheet
 * @returns {Object[]} The figures; those with `outlined` lines are text nobody hears.
 */
export function withOutlined(figures, blocks, sheet) {
  if (!blocks.length) return figures;
  const letters = new Set(blocks.flatMap(({ shapes }) => shapes));
  const isScrap = ({ shapes, isChart }) =>
    !isChart &&
    shapes.filter(shape => letters.has(shape) || areaOf(shape.box) < 4).length >=
      0.95 * shapes.length;
  const kept = figures.filter(figure => !isScrap(figure));
  for (const block of blocks) {
    // A title on a photo is a text of its own, the names in a drawing are not.
    const host = kept.find(
      ({ box, isPicture, outlined }) => !outlined && !isPicture && shareInside(block.box, box) > 0.6
    );
    const emblems = host
      ? []
      : kept.filter(figure => !figure.outlined && isEmblemOf(figure, block, sheet));
    if (host)
      addTo(
        host.shapes,
        block.shapes.filter(shape => !host.shapes.includes(shape))
      );
    else if (emblems.length) {
      const [first, ...others] = emblems;
      first.shapes = [...new Set([...emblems.flatMap(({ shapes }) => shapes), ...block.shapes])];
      first.box = around([block.box, ...emblems.map(({ box }) => box)]);
      for (const other of others) kept.splice(kept.indexOf(other), 1);
    } else {
      const words = kept.filter(figure => !figure.outlined && isWordOf(figure, block));
      for (const word of words) kept.splice(kept.indexOf(word), 1);
      kept.push({
        box: around([block, ...words].map(({ box }) => box)),
        shapes: [...new Set([block, ...words].flatMap(({ shapes }) => shapes))],
        isPicture: false,
        outlined: [
          ...block.lines,
          ...words.map(({ box, shapes }) => ({ box, shapes, letters: shapes.length }))
        ]
      });
    }
  }
  return kept;
}

/** A title in pieces is no higher than this, in points. */
const PIECE = 72;

/** Whether two pictures stand on one line and are about as high. */
function isLevelWith(a, b) {
  const [low, high] = [heightOf(a.box), heightOf(b.box)].sort((one, other) => one - other);
  return low > 8 && Math.abs(a.box[1] - b.box[1]) < 0.12 * high && high < 1.2 * low;
}

/** Whether two pictures of a line of letters follow each other: the gap is one between two words. */
function isNextPiece(a, b) {
  const high = Math.max(heightOf(a.box), heightOf(b.box));
  const gap = b.box[0] - a.box[2];
  return isLevelWith(a, b) && gap > -0.1 * high && gap < 0.35 * high;
}

/**
 * One line of large letters that is cut into pictures is one figure, with the lines below it.
 * Icons and photos in a row are equally wide or stand further apart; they stay figures of their
 * own. A picture that goes on as a line of large text is a part of a title nobody hears.
 *
 * @param {Object[]} figures
 * @param {Object[]} lines - Of text.
 * @param {number} body - Usual size of the text.
 * @returns {Object[]}
 */
export function joinPieces(figures, lines, body) {
  const pictures = figures.filter(
    ({ isPicture, box }) => isPicture && heightOf(box) < PIECE && widthOf(box) > 0.4 * heightOf(box)
  );
  if (!pictures.length || pictures.length > 60) return figures;
  const rows = [];
  for (const picture of [...pictures].sort((a, b) => a.box[0] - b.box[0])) {
    const row = rows.find(own => isNextPiece(last(own), picture));
    if (row) row.push(picture);
    else rows.push([picture]);
  }
  const isTitle = row => {
    const widths = row.map(({ box }) => widthOf(box));
    const box = around(row.map(own => own.box));
    const isTouching = row.every((own, at) => !at || own.box[0] - row[at - 1].box[2] < 0.5);
    return (
      row.length > 1 &&
      widthOf(box) > 3 * heightOf(box) &&
      // Two in a longer row of logos stand closer by chance.
      !pictures.some(own => !row.includes(own) && isLevelWith(own, row[0])) &&
      (isTouching || mostOf(widths) > 1.15 * leastOf(widths))
    );
  };
  const joined = [];
  for (const row of rows.filter(isTitle).sort((a, b) => b[0].box[3] - a[0].box[3])) {
    const box = around(row.map(own => own.box));
    const above = joined.find(
      ({ box: own, high }) =>
        Math.abs(heightOf(box) - high) < 0.15 * high &&
        own[1] - box[3] < 0.6 * high &&
        own[1] - box[3] > -0.1 * high &&
        sharedOf(own, box, 0) > 0
    );
    const pieces = row.flatMap(({ shapes }) => shapes);
    if (above) {
      above.box = around([above.box, box]);
      above.shapes.push(...pieces);
      for (const own of row) above.parts.add(own);
    } else joined.push({ box, high: heightOf(box), shapes: pieces, parts: new Set(row) });
  }
  const gone = new Set(joined.flatMap(({ parts }) => [...parts]));
  const kept = figures
    .filter(figure => !gone.has(figure))
    .concat(joined.map(({ box, shapes }) => ({ box, shapes, isPicture: true })));
  const large = lines.filter(
    ({ turn, size, text }) => !turn && size > 1.5 * body && text.length > 2
  );
  for (const figure of large.length ? kept : []) {
    const { box, shapes, isPicture } = figure;
    const high = heightOf(box);
    const isPart = large.some(({ u0, u1, base, size }) => {
      const gap = Math.max(u0 - box[2], box[0] - u1);
      const isLevel = box[1] > base - 0.5 * size && box[1] < base + 0.3 * size;
      return isLevel && high > 0.6 * size && high < 1.5 * size && gap > -1 && gap < 0.6 * size;
    });
    // Letters for a word: a sign before a title is as wide as it is high.
    if (isPicture && isPart && widthOf(box) > 1.6 * high)
      figure.outlined = [{ box, shapes, letters: 0 }];
  }
  return kept;
}
