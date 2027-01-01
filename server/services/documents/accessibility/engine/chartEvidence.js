// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Proves that a place on a page is a chart, also where nobody took it for a picture: its words came
 * out as loose texts or as a small table of numbers and names. There are two proofs. Beside bars,
 * curves or points stands an axis whose numbers count evenly upwards. Or pieces of one width are as
 * long as the numbers that stand on them say.
 *
 * @module services/documents/accessibility/engine/chartEvidence
 */
import { areaOf, common, heightOf, join, middleOf, shareIn, widthOf } from './boxes.js';
import { evenNumbers, valueOf } from './chartFacts.js';
import { isSolid } from './drawnBars.js';
import { levelCharts, levelRows, NUMBER } from './levelCharts.js';
import { nearAlong, nearIn, touchingIn } from './touching.js';

/** Points an axis is high at least. */
const LOWEST = 40;
/** Points from an axis to its bars. */
const TO_AXIS = 45;
/** Points without anything drawn, as a share of the height: there the next drawing begins. */
const LARGEST_GAP = 0.6;
const SMALLEST_GAP = 40;
/** Points. */
const SAME = 1.5;
/** Bars, places they stand at, and lengths they have. */
const FEWEST_BARS = 3;
const FEWEST_ROWS = 6;
/** Pieces of a curve that is drawn from point to point, and points without a line. */
const FEWEST_PIECES = 5;
const FEWEST_POINTS = 8;
const LARGEST_POINT = 12;
/** Of the drawing. */
const LONG_CURVE = 0.3;
/** Of a piece: how far its length may be off what its number says. */
const OFF = 0.03;
/** Different lengths that fit their numbers, and the share of the pieces that must fit. */
const FEWEST_SIZED = 3;
/** A drawing with more is a map. */
const MOST_PIECES = 3000;
const MOST_FIT = 0.7;
/** On one piece: `32,6 (39,1 %)`, and the sum over it. */
const MOST_NUMBERS = 3;
/** Level bars with their numbers behind them: how many there are at least. */
const FEWEST_LEVEL = 4;
/** Of the largest: how different two numbers must be. */
const DIFFERENT = 0.15;

/** Pieces of a drawing with a number each, their colors, and how much larger the largest is. */
const FEWEST_NUMBERED = 5;
const FEWEST_COLORS = 4;
const MUCH_LARGER = 2;
/** Of their pairs: in so many the larger number stands in the larger piece. */
const MOSTLY_LARGER = 0.75;
/** So many times as wide as high is a band and no piece. */
const BAND = 8;
/** Points between two pieces of one drawing, and how many widths and heights they have. */
const BESIDE = 24;
const FEWEST_SIZES = 3;

const isWithin = (box, [left, bottom, right, top], room) =>
  box[0] >= left - room &&
  box[1] >= bottom - room &&
  box[2] <= right + room &&
  box[3] <= top + room;

const roundedBy = (values, step) => new Set(values.map(value => Math.round(value / step)));

/** Axes at the left of a drawing: numbers in one column that count evenly upwards. */
function axesIn(lines) {
  const numbers = lines.filter(({ text, isTurned }) => !isTurned && NUMBER.test(text));
  const near = nearAlong(numbers, 0);
  const taken = new Set();
  const axes = [];
  for (const first of numbers) {
    if (taken.has(first)) continue;
    const column = near(first, 0.2 * first.size)
      .filter(
        other =>
          !taken.has(other) &&
          [2, 0].some(side => Math.abs(other.box[side] - first.box[side]) < 0.2 * first.size)
      )
      .sort((a, b) => middleOf(a.box, 1) - middleOf(b.box, 1));
    const found = evenNumbers(column, 1);
    if (!found.includes(first)) continue;
    const [low, high] = [found[0], found.at(-1)];
    if (valueOf(high.text) <= valueOf(low.text)) continue;
    const [from, to] = [low, high].map(({ box }) => middleOf(box, 1));
    if (to - from < LOWEST) continue;
    found.forEach(label => taken.add(label));
    axes.push({
      box: found.map(({ box }) => box).reduce(join),
      places: found.map(({ box }) => middleOf(box, 1)),
      from,
      to,
      size: first.size
    });
  }
  return axes;
}

/** Bars of one width that stand beside each other and are not equally high, alone or in piles. */
function hasBars(parts, from) {
  const bars = parts.filter(({ box, isBar }) => isBar && heightOf(box) > SAME);
  return bars.some(({ box: first }) => {
    const alike = bars.filter(({ box }) => Math.abs(widthOf(box) - widthOf(first)) < SAME);
    const places = roundedBy(
      alike.map(({ box }) => box[0]),
      2 * SAME
    );
    const lengths = roundedBy(
      alike.map(({ box }) => heightOf(box)),
      2 * SAME
    );
    const isStanding = alike.filter(({ box }) => Math.abs(box[1] - from) < 2 * SAME).length;
    return places.size >= FEWEST_BARS && lengths.size >= FEWEST_BARS && isStanding >= 2;
  });
}

/** Thin bars that lie one over the other, such as the ages of a population. */
function hasRows(parts) {
  const bars = parts.filter(
    ({ box, shape }) =>
      shape.isFilled !== false && !shape.hasCurves && widthOf(box) > SAME && heightOf(box) > 0.5
  );
  return bars.some(({ box: first }) => {
    const alike = bars.filter(
      ({ box }) =>
        Math.abs(heightOf(box) - heightOf(first)) < 0.5 &&
        [0, 2].some(side => Math.abs(box[side] - first[side]) < 0.5)
    );
    const places = roundedBy(
      alike.map(({ box }) => box[1]),
      SAME
    );
    const lengths = roundedBy(
      alike.map(({ box }) => widthOf(box)),
      2 * SAME
    );
    return places.size >= FEWEST_ROWS && lengths.size >= FEWEST_ROWS;
  });
}

/** Curves in one piece, or in short ones from point to point. Lines of a grid are level or upright. */
function hasCurves(parts, width) {
  const slanted = parts.filter(
    ({ box, shape }) =>
      (shape.isLine || shape.hasCurves || shape.points > 5) &&
      widthOf(box) > SAME &&
      heightOf(box) > SAME
  );
  const isLong = ({ box, shape }) => shape.points > 3 && widthOf(box) > LONG_CURVE * width;
  const short = slanted.filter(({ shape }) => shape.points <= 3 && !shape.hasCurves);
  const places = roundedBy(
    short.map(({ box }) => box[0]),
    2 * SAME
  );
  return slanted.some(part => isLong(part) && !part.isBar) || places.size >= FEWEST_PIECES;
}

/** Equal signs at many places. */
function hasPoints(parts) {
  const points = parts.filter(
    ({ box }) =>
      Math.max(widthOf(box), heightOf(box)) < LARGEST_POINT &&
      Math.min(widthOf(box), heightOf(box)) > SAME
  );
  return points.some(({ box: first }) => {
    const alike = points.filter(
      ({ box }) =>
        Math.abs(widthOf(box) - widthOf(first)) < 0.5 &&
        Math.abs(heightOf(box) - heightOf(first)) < 0.5
    );
    return [0, 1].every(
      axis =>
        roundedBy(
          alike.map(({ box }) => middleOf(box, axis)),
          2 * SAME
        ).size >= FEWEST_POINTS
    );
  });
}

/**
 * A grid with bars that are small pictures, as programs store them when they shine through: a level
 * line begins at each number of the axis, and pictures stand between the lines.
 */
function hasGrid(parts, axis, pictures) {
  const lines = parts.filter(
    ({ box }) => heightOf(box) < SAME && widthOf(box) > 2 * (axis.to - axis.from)
  );
  const isRuled = axis.places.every(place =>
    lines.some(({ box }) => Math.abs(middleOf(box, 1) - place) < 0.6 * axis.size)
  );
  return isRuled && pictures.length >= FEWEST_BARS;
}

/**
 * A chart that is stored as pictures, often in tiles and on a photo: together they reach from the
 * lowest number of the axis to the highest.
 */
function tilesAt(axis, axes, shapes) {
  const isRightOf = ({ box }) =>
    box[0] > axis.box[2] - axis.size && box[1] < axis.to && box[3] > axis.from;
  const other = Math.min(...axes.filter(own => own !== axis && isRightOf(own)).map(a => a.box[0]));
  const field = [axis.box[2] - axis.size, axis.from, other, axis.to];
  const tiles = shapes.filter(({ isPicture, box }) => isPicture && isWithin(box, field, axis.size));
  if (!tiles.length) return null;
  const box = tiles.map(tile => tile.box).reduce(join);
  const isAtAxis =
    Math.abs(box[1] - axis.from) < axis.size &&
    Math.abs(box[3] - axis.to) < axis.size &&
    box[0] - axis.box[2] < 2 * axis.size;
  return isAtAxis && widthOf(box) > 0.5 * heightOf(box)
    ? { box, axis: axis.box, shapes: tiles }
    : null;
}

/** What is drawn at an axis, up to the next empty place or the next axis. */
function drawingAt(axis, axes, shapes, pageArea) {
  const next = Math.min(
    ...axes
      .filter(
        other =>
          other !== axis &&
          other.box[0] > axis.box[2] &&
          other.from < axis.to &&
          other.to > axis.from
      )
      .map(({ box }) => box[0])
  );
  const height = axis.to - axis.from;
  const field = [axis.box[2] - axis.size, axis.from, next, axis.to + axis.size];
  const parts = shapes
    .filter(({ isPicture, box }) => !isPicture && areaOf(box) < 0.6 * pageArea)
    .flatMap(shape =>
      (shape.rects || [shape.box]).map(box => ({
        shape,
        box,
        isBar: isSolid({ ...shape, box }, pageArea) && !shape.hasCurves && widthOf(box) > SAME
      }))
    )
    .filter(({ box }) => isWithin(box, field, 2 * SAME))
    .sort((a, b) => a.box[0] - b.box[0]);
  const own = [];
  let end = axis.box[2] + TO_AXIS;
  // The lines of the chart start at its axis. Lines that start where those have ended are the rules
  // of a table beside it.
  const isRule = ({ box }) => heightOf(box) < SAME && widthOf(box) > 0.5 * height;
  const isLines = part => isRule(part) || (part.shape.isFilled === false && !part.shape.hasCurves);
  const lines = parts.filter(
    part => isLines(part) && part.box[0] < end && widthOf(part.box) > 0.5 * height
  );
  const edge = lines.length > 1 ? Math.max(...lines.map(({ box }) => box[2])) : Infinity;
  for (const part of parts) {
    if (part.box[0] > end) break;
    if (isRule(part) && part.box[0] > edge + SAME) break;
    own.push(part);
    end = Math.max(end, part.box[2] + Math.max(SMALLEST_GAP, LARGEST_GAP * height));
  }
  return own;
}

function chartsAtAxes(lines, shapes, pageArea) {
  const axes = axesIn(lines);
  return axes.flatMap(axis => {
    const stored = tilesAt(axis, axes, shapes);
    if (stored) return [stored];
    const parts = drawingAt(axis, axes, shapes, pageArea);
    if (parts.length < FEWEST_BARS) return [];
    const box = parts.map(part => part.box).reduce(join);
    const pictures = shapes.filter(shape => shape.isPicture && isWithin(shape.box, box, axis.size));
    const isDrawn =
      hasBars(parts, axis.from) ||
      hasRows(parts) ||
      hasCurves(parts, widthOf(box)) ||
      hasPoints(parts);
    if (!isDrawn && !hasGrid(parts, axis, pictures)) return [];
    const own = [...parts.map(({ shape }) => shape), ...(isDrawn ? [] : pictures)];
    return [{ box, axis: axis.box, shapes: [...new Set(own)] }];
  });
}

/** Pieces that stand on each other, and each pile as one piece: the number over it is their sum. */
function withPiles(pieces) {
  const piles = [];
  for (const piece of [...pieces].sort((a, b) => a.box[1] - b.box[1])) {
    const { box } = piece;
    const pile = piles.find(({ parts }) => {
      const below = parts.at(-1).box;
      return [box[0] - below[0], box[2] - below[2], box[1] - below[3]].every(
        gap => Math.abs(gap) < SAME
      );
    });
    if (pile) pile.parts.push(piece);
    else piles.push({ parts: [piece] });
  }
  return piles.flatMap(({ parts }) =>
    parts.length < 2
      ? parts
      : [
          ...parts.map(part => ({ ...part, isPiled: true })),
          { shape: parts[0].shape, box: parts.map(({ box }) => box).reduce(join), isPile: true }
        ]
  );
}

const valueIn = ({ text }) => Math.abs(valueOf(text));

/** Whether a number stands on a piece, or right over it. */
const isAt = piece => label => {
  const { box, size } = label;
  if (!valueIn(label)) return false;
  if (shareIn(box, piece.box) > 0.9) return !piece.isPile;
  if (piece.isPiled) return false;
  const gap = box[1] - piece.box[3];
  return (
    gap > -0.3 * size &&
    gap < 2 * size &&
    middleOf(box, 0) > piece.box[0] &&
    middleOf(box, 0) < piece.box[2]
  );
};

/** The pieces that are as long as their numbers say, when hardly another one stands among them. */
function fittingTo(perPoint, pieces) {
  const fitting = [];
  const sizes = [];
  for (const piece of pieces) {
    const height = heightOf(piece.box);
    const size = piece.values.find(value => Math.abs(value / height / perPoint - 1) < OFF);
    if (size === undefined) continue;
    fitting.push(piece);
    sizes.push(size);
  }
  const heights = roundedBy(
    fitting.map(({ box }) => heightOf(box)),
    2 * SAME
  );
  const isVaried = roundedBy(sizes, DIFFERENT * Math.max(...sizes)).size >= FEWEST_SIZED;
  if (!isVaried || heights.size < FEWEST_SIZED) return null;
  const whole = fitting.map(({ box }) => box).reduce(join);
  if (heightOf(whole) < LOWEST) return null;
  const among = pieces.filter(({ box }) => shareIn(box, whole) > 0.9);
  return fitting.length >= MOST_FIT * among.length ? fitting : null;
}

/** Upright pieces, each as long as the number on it says. */
function sizedPieces(lines, shapes, pageArea) {
  const numbers = lines.filter(({ text, isTurned }) => !isTurned && NUMBER.test(text));
  if (numbers.length < FEWEST_SIZED) return [];
  const solid = shapes
    .filter(shape => isSolid(shape, pageArea) && !shape.hasCurves)
    .flatMap(shape => (shape.rects || [shape.box]).map(box => ({ shape, box })));
  if (solid.length < FEWEST_SIZED || solid.length > MOST_PIECES) return [];
  const numbersNear = nearIn(numbers);
  const room = 2 * numbers.reduce((most, { size }) => Math.max(most, size), 0);
  const pieces = withPiles(solid)
    .map(piece => {
      const own = numbersNear(piece.box, room).filter(isAt(piece));
      return { ...piece, values: own.map(valueIn) };
    })
    .filter(({ values }) => values.length && values.length <= MOST_NUMBERS);
  const found = [];
  const seen = new Set();
  for (const first of pieces) {
    if (seen.has(first)) continue;
    const fitting = first.values
      .map(value => fittingTo(value / heightOf(first.box), pieces))
      .find(Boolean);
    if (!fitting) continue;
    const box = fitting.map(piece => piece.box).reduce(join);
    for (const piece of pieces) if (shareIn(piece.box, box) > 0.9) seen.add(piece);
    const own = solid.filter(piece => shareIn(piece.box, box) > 0.9);
    found.push({ box, shapes: [...new Set(own.map(({ shape }) => shape))] });
  }
  return found;
}

/**
 * Level bars in any color, each alone or in pieces that touch, as long as the numbers behind them
 * say. White bars on a photo are bars as well.
 */
function levelBars(lines, shapes) {
  const bars = levelRows(shapes);
  if (bars.length < FEWEST_LEVEL) return [];
  const numbers = lines.filter(({ text, isTurned }) => !isTurned && NUMBER.test(text));
  for (const bar of bars) {
    // The numbers can stand in one column, away from the short bars.
    const [label] = numbers
      .filter(
        ({ box, size }) =>
          Math.abs(middleOf(box, 1) - middleOf(bar.box, 1)) < 0.5 * size &&
          box[0] > bar.box[2] - SAME &&
          box[0] - bar.box[2] < widthOf(bar.box)
      )
      .sort((a, b) => a.box[0] - b.box[0]);
    bar.label = label;
    bar.value = label ? valueIn(label) : 0;
  }
  const found = [];
  const left = new Set(bars.filter(({ value }) => value));
  for (const first of left) {
    const alike = [...left].filter(
      ({ box }) =>
        Math.abs(box[0] - first.box[0]) < SAME &&
        Math.abs(heightOf(box) - heightOf(first.box)) < SAME
    );
    const perPoint = first.value / widthOf(first.box);
    const fitting = alike.filter(
      ({ box, value }) => Math.abs(value / widthOf(box) / perPoint - 1) < OFF
    );
    const lengths = roundedBy(
      fitting.map(({ box }) => widthOf(box)),
      SAME
    );
    if (fitting.length < FEWEST_LEVEL || lengths.size < FEWEST_SIZED) continue;
    if (fitting.length < MOST_FIT * alike.length) continue;
    alike.forEach(bar => left.delete(bar));
    const box = alike.map(own => own.box).reduce(join);
    // The axis under the bars: each number stands where a bar of its length would end.
    const axis = numbers.filter(
      label =>
        label.box[3] < box[1] &&
        box[1] - label.box[1] < 2 * heightOf(first.box) &&
        Math.abs(middleOf(label.box, 0) - box[0] - valueIn(label) / perPoint) < label.size
    );
    const words = alike.map(({ label }) => label.box);
    if (axis.length >= FEWEST_SIZED) {
      const row = axis.map(label => label.box);
      words.push(...row, row.reduce(join));
    }
    found.push({
      box,
      shapes: [...new Set(alike.flatMap(bar => bar.shapes))],
      words,
      isLevel: true
    });
  }
  return found;
}

/** Pieces of many sizes and colors close together, each with a number: no table, and no cards either. */
function numberedPieces(lines, shapes, pageArea) {
  const numbers = lines.filter(({ text }) => NUMBER.test(text));
  const pieces = shapes
    .filter(shape => isSolid(shape, pageArea))
    .flatMap(shape => (shape.rects || [shape.box]).map(box => ({ box, shape })))
    // The band at the foot of a page with its number in it.
    .filter(({ box }) => widthOf(box) < BAND * heightOf(box))
    .flatMap(piece => {
      const own = numbers.filter(line => shareIn(line.box, piece.box) > 0.9);
      return own.length === 1 ? [{ ...piece, size: valueIn(own[0]) }] : [];
    });
  return touchingIn(pieces, BESIDE).flatMap(({ shapes: own }) => {
    const areas = own.map(({ box }) => areaOf(box));
    const colors = new Set(own.map(({ shape }) => String(shape.color)));
    if (own.length < FEWEST_NUMBERED || colors.size < FEWEST_COLORS) return [];
    // The boxes of a list or of a row are equally wide or equally high.
    const isUneven = [widthOf, heightOf].every(
      sideOf =>
        roundedBy(
          own.map(({ box }) => sideOf(box)),
          2 * SAME
        ).size >= FEWEST_SIZES
    );
    if (!isUneven || Math.max(...areas) < MUCH_LARGER * Math.min(...areas)) return [];
    // The number of a page on each of some pictures says nothing about their sizes.
    const pairs = own.flatMap(({ box, size }, at) =>
      own
        .slice(at + 1)
        .filter(other => other.size !== size)
        .map(other => other.size > size === areaOf(other.box) > areaOf(box))
    );
    if (pairs.filter(Boolean).length < MOSTLY_LARGER * pairs.length) return [];
    const box = own.map(piece => piece.box).reduce(join);
    return [{ box, shapes: [...new Set(own.map(({ shape }) => shape))] }];
  });
}

/**
 * @param {Object[]} lines - All of a page, from `linesOf`.
 * @param {Object[]} shapes - All of the page.
 * @param {number} pageArea
 * @returns {Array<{ box: number[], axis?: number[], shapes: Object[] }>} The place of each chart
 *   without its words, and what is drawn there.
 */
export function provenCharts(lines, shapes, pageArea) {
  if (lines.length < FEWEST_BARS || shapes.length < FEWEST_BARS) return [];
  const atAxes = chartsAtAxes(lines, shapes, pageArea);
  const isFree = ({ box }) => !atAxes.some(other => shareIn(box, other.box) > 0.5);
  const sized = sizedPieces(lines, shapes.filter(isFree), pageArea).filter(isFree);
  const level = levelBars(lines, shapes.filter(isFree)).filter(
    ({ box }) => ![...atAxes, ...sized].some(other => common(box, other.box) > 0)
  );
  const known = [...atAxes, ...sized, ...level];
  for (const find of [levelCharts, numberedPieces]) {
    const isLeft = ({ box }) => !known.some(other => common(box, other.box) > 0);
    known.push(...find(lines, shapes.filter(isLeft), pageArea).filter(isLeft));
  }
  return known;
}
