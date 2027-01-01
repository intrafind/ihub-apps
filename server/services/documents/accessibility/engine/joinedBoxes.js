// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds diagrams in the drawing of a page: boxes with words that lines or arrows join, as in an
 * organisation chart, or that stand in groups with a title each. What belongs together is measured:
 * the two ends of a line, the boxes right under each other, and the group around boxes.
 *
 * The cells of a table are no such boxes: its lines run along them, and it has more lines than cells.
 *
 * @module services/documents/accessibility/engine/joinedBoxes
 */
import { areaOf, common, gapsOf, heightOf, join, middleOf, shareIn, widthOf } from './boxes.js';
import { touchingIn } from './touching.js';

/** A page with more shapes or lines of text is a map or a large table. */
const MOST_SHAPES = 6000;
const MOST_LINES = 1200;
const FEWEST_BOXES = 3;
/** Points of the smallest box. */
const [LEAST_WIDE, LEAST_HIGH] = [8, 6];
/** Of the page. */
const LARGEST_BOX = 0.25;
/** Letters of a box. More is a text of the page on a ground of its own. */
const MOST_LETTERS = 260;
/** Of a box: so much of it can lie under the next one, as in a column of white boxes. */
const OVERLAP = 0.25;
/** So much larger than its head can a box be. */
const MOST_HEADS = 8;
/** Corners of a box, and with round ones, and of an arrow. */
const BOX_CORNERS = 5;
const ROUND_CORNERS = 24;
const ARROW_CORNERS = 40;
/** Points: how thick a line is, how far it may end from a box, and between two pieces of one line. */
const THIN = 2;
const TOUCH = 3;
const JOINED = 1.5;
/** Points of a line that can lie under the box it ends at. */
const HIDDEN_END = 14;
/** In heights of a letter: between two boxes that a line joins, and two that stand in one diagram. */
const APART = 0.2;
const NEXT = 2.5;
/** Of the boxes at a line: so many stand apart from each other. */
const MOSTLY_APART = 0.75;
/** Of a side: a line along so much of it is its frame. */
const ALONG = 0.6;
/** Of a side: a line that ends closer to the corner is the rule of a table. */
const CORNER = 0.06;
/** Lines of a diagram for each of its boxes and its joints, and filled ones, as tables have them. */
const MOST_PIECES = 3;
const MOST_FILLED = 0.3;
const FEW_FILLED = 3;
/** Of the lines of text in a diagram: so many stand in its boxes. */
const IN_BOXES = 0.75;
/** Of a letter: lines that differ by less are of one size. */
const SAME_SIZE = 0.2;
/** Groups of boxes with a title each. */
const FEWEST_GROUPS = 3;
const FEWEST_IN_GROUPS = 12;
/** Boxes at one line that runs through between them. */
const MOST_AT_LINE = 3;
const WORD = /\p{L}{2}/u;

const byReading = (a, b) => b.box[3] - a.box[3] || a.box[0] - b.box[0];
const wordsOf = ({ lines }) => [...lines].sort(byReading).map(({ text }) => text);

/** Boxes row by row, those of one row from the left. Their edges are not drawn at the same height. */
function inRows(boxes, size) {
  const rows = [];
  for (const box of [...boxes].sort(byReading)) {
    const row = rows.at(-1);
    if (row && row[0].box[3] - box.box[3] < size) row.push(box);
    else rows.push([box]);
  }
  return rows.flatMap(row => row.sort((a, b) => a.box[0] - b.box[0]));
}

/** `For-` and `schung` on two lines are one word; `E-Mail-` and `Adresse` keep the hyphen. */
export const joinedLines = lines =>
  lines
    .filter(text => !/^[\s_=–—-]+$/u.test(text))
    .reduce((text, line) => {
      if (!/\p{L}-$/u.test(text) || /^(?:und|oder|and|or)(?!\p{L})/u.test(line))
        return `${text} ${line}`;
      return (/^\p{Ll}/u.test(line) ? text.slice(0, -1) : text) + line;
    }, '')
    .trim();

const isThin = ({ box }) => Math.min(widthOf(box), heightOf(box)) < THIN;
const lettersIn = lines => lines.reduce((sum, { text }) => sum + text.replace(/\s/g, '').length, 0);
const sizeOf = ({ lines }) => Math.max(...lines.map(({ size }) => size));
const gapOf = (a, b) => Math.max(...gapsOf(a, b));

/** Boxes with words, each once, and the frames around several of them. */
function boxesOf(lines, shapes, area, pageBox) {
  const held = shapes
    .filter(
      ({ isPicture, points = 0, hasCurves, rects }) =>
        !isPicture && (rects || points <= (hasCurves ? ROUND_CORNERS : BOX_CORNERS))
    )
    .flatMap(shape => (shape.rects || [shape.box]).map(box => ({ box, shapes: [shape] })))
    .filter(
      ({ box }) =>
        widthOf(box) > LEAST_WIDE &&
        heightOf(box) > LEAST_HIGH &&
        areaOf(box) < LARGEST_BOX * area &&
        // The other half of a sheet, which this page does not show.
        shareIn(box, pageBox) > 0.5
    )
    .map(part => ({ ...part, lines: lines.filter(({ box }) => shareIn(box, part.box) > 0.9) }))
    .filter(part => part.lines.length)
    .sort((a, b) => areaOf(a.box) - areaOf(b.box));
  const boxes = [];
  const frames = [];
  for (const part of held) {
    const over = boxes.filter(({ box }) => common(box, part.box) > OVERLAP * areaOf(box));
    const [first] = over;
    if (!first) boxes.push(part);
    // Its shadow, its edge, or its ground.
    else if (
      over.length === 1 &&
      shareIn(first.box, part.box) > 0.9 &&
      part.lines.length <= first.lines.length
    )
      first.shapes.push(...part.shapes);
    // A box with a head that has a ground of its own.
    else if (
      over.length === 1 &&
      shareIn(first.box, part.box) > 0.9 &&
      areaOf(part.box) < MOST_HEADS * areaOf(first.box) &&
      lettersIn(part.lines) <= MOST_LETTERS
    ) {
      first.shapes.push(...part.shapes);
      first.box = part.box;
      first.lines = part.lines;
    } else frames.push(part);
  }
  return { boxes, frames };
}

/** Which side of a box a line or an arrow ends at, or none. */
function sideAt(shape, { box }) {
  const isIn = (value, axis) => {
    const room = Math.max(1.5, CORNER * (box[axis + 2] - box[axis]));
    return value > box[axis] + room && value < box[axis + 2] - room;
  };
  if (shape.ends) {
    // From how far outside of a side to how far under the box a line can end there.
    const isAt = (value, side, inwards) =>
      (value - side) * inwards > -TOUCH && (value - side) * inwards < HIDDEN_END;
    for (const [x, y] of shape.ends) {
      if (isIn(x, 0) && isAt(y, box[1], 1)) return 'bottom';
      if (isIn(x, 0) && isAt(y, box[3], -1)) return 'top';
      if (isIn(y, 1) && isAt(x, box[0], 1)) return 'left';
      if (isIn(y, 1) && isAt(x, box[2], -1)) return 'right';
    }
    return null;
  }
  const line = shape.box;
  if (gapOf(line, box) >= TOUCH) return null;
  const [wide, high] = [widthOf(line), heightOf(line)];
  const shared = axis => Math.min(line[axis + 2], box[axis + 2]) - Math.max(line[axis], box[axis]);
  // A line that only touches the box with its end.
  const most = isThin(shape) ? HIDDEN_END : TOUCH;
  const isAcross = wide > TOUCH && shared(0) < Math.min(most, 0.5 * wide);
  const isUp = high > TOUCH && shared(1) < Math.min(most, 0.5 * high);
  const at = axis =>
    isThin(shape) ? [middleOf(line, axis)] : [line[axis], line[axis + 2], middleOf(line, axis)];
  if (isUp && (!isThin(shape) || high > wide) && at(0).some(x => isIn(x, 0)))
    return middleOf(line, 1) < middleOf(box, 1) ? 'bottom' : 'top';
  if (isAcross && (!isThin(shape) || wide > high) && at(1).some(y => isIn(y, 1)))
    return middleOf(line, 0) < middleOf(box, 0) ? 'left' : 'right';
  return null;
}

/** Whether a line is the edge of a box. */
function isEdgeOf(shape, { box }) {
  if (!isThin(shape) || gapOf(shape.box, box) > THIN) return false;
  const axis = widthOf(shape.box) > heightOf(shape.box) ? 0 : 1;
  const shared =
    Math.min(shape.box[axis + 2], box[axis + 2]) - Math.max(shape.box[axis], box[axis]);
  return shared > ALONG * (box[axis + 2] - box[axis]);
}

/** Lines and arrows with the boxes they end at: `{ shapes, ends: [{ box, side }] }`. */
function jointsOf({ boxes, frames }, lines, shapes) {
  const used = new Set([...boxes, ...frames].flatMap(part => part.shapes));
  const free = shapes.filter(shape => {
    const { box, isPicture, points = 0, rects } = shape;
    if (isPicture || rects || used.has(shape)) return false;
    if (isThin(shape)) return Math.max(widthOf(box), heightOf(box)) > TOUCH;
    return (
      points <= ARROW_CORNERS && !lines.some(line => common(line.box, box) > 0.5 * areaOf(line.box))
    );
  });
  return touchingIn(free, JOINED).flatMap(({ shapes: pieces }) => {
    const ends = boxes.flatMap(box => {
      const side = pieces.map(piece => sideAt(piece, box)).find(Boolean);
      return side ? [{ box, side }] : [];
    });
    if (ends.length < 2) return [];
    // A line down from the corner of a box, with the others at its side.
    const [, , , top] = pieces.map(({ box }) => box).reduce(join);
    const upper = pieces.filter(({ box }) => Math.abs(box[3] - top) < 1);
    const starts = boxes.filter(
      box =>
        !ends.some(end => end.box === box) &&
        top - box.box[1] > -TOUCH &&
        top - box.box[1] < HIDDEN_END &&
        upper.some(piece => gapOf(piece.box, box.box) < TOUCH)
    );
    if (starts.length === 1 && !ends.some(({ side }) => side === 'bottom'))
      ends.push({ box: starts[0], side: 'bottom' });
    const filled = pieces.filter(({ isFilled }) => isFilled);
    if (filled.filter(isThin).length > MOST_FILLED * pieces.length) return [];
    if (filled.length === pieces.length && filled.length > FEW_FILLED) return [];
    const isApart = ({ box }) =>
      ends.every(
        ({ box: other }) =>
          other === box || gapOf(other.box, box.box) > APART * Math.min(sizeOf(other), sizeOf(box))
      );
    // One box above and a line to each of the others: they can touch each other.
    const isTree =
      ends.filter(({ side }) => side === 'top').length === ends.length - 1 &&
      ends.some(({ side }) => side === 'bottom') &&
      !filled.length &&
      ends.length >= FEWEST_BOXES &&
      pieces.length >= ends.length;
    if (!isTree && ends.filter(isApart).length < MOSTLY_APART * ends.length) return [];
    if (pieces.some(piece => boxes.some(box => isEdgeOf(piece, box)))) return [];
    return [{ shapes: pieces, ends }];
  });
}

/** Boxes that joints tie together, with these joints. */
function tiedIn(joints) {
  const groups = [];
  for (const joint of joints) {
    const own = joint.ends.map(({ box }) => box);
    const others = groups.filter(({ boxes }) => own.some(box => boxes.has(box)));
    const group = { boxes: new Set(own), joints: [joint] };
    for (const other of others) {
      other.boxes.forEach(box => group.boxes.add(box));
      group.joints.push(...other.joints);
      groups.splice(groups.indexOf(other), 1);
    }
    groups.push(group);
  }
  return groups.filter(({ boxes, joints: own }) => {
    const pieces = own.reduce((sum, { shapes }) => sum + shapes.length, 0);
    return boxes.size >= FEWEST_BOXES && pieces <= MOST_PIECES * (boxes.size + own.length);
  });
}

const inside = (lines, box) => lines.filter(line => shareIn(line.box, box) > 0.9);
const isHeldBy = boxes => line => boxes.some(({ box }) => shareIn(line.box, box) > 0.9);

/** The first lines, without those that stand further down or are of another size. */
function headOf(lines) {
  const [first] = [...lines].sort(byReading);
  const sorted = lines
    .filter(({ size }) => Math.abs(size - first.size) < SAME_SIZE * first.size)
    .sort(byReading);
  const end = sorted.findIndex(
    ({ box, size }, at) => at > 0 && sorted[at - 1].box[1] - box[3] > NEXT * size
  );
  return end < 0 ? sorted : sorted.slice(0, end);
}

/** Groups of boxes with a title each, in one large frame or close to each other. */
function groupsIn({ boxes, frames }, lines) {
  const groups = [];
  for (const { box, lines: held, shapes } of frames) {
    const own = boxes.filter(other => shareIn(other.box, box) > 0.95);
    const isCut = boxes.some(other => {
      const share = shareIn(other.box, box);
      return share > 0.05 && share < 0.95;
    });
    const isTwin = groups.some(
      other => common(other.box, box) > 0.95 * Math.max(areaOf(other.box), areaOf(box))
    );
    if (own.length < 2 || isCut || isTwin) continue;
    groups.push({ box, boxes: own, held, shapes });
  }
  for (const group of groups) {
    const inner = groups.filter(other => shareIn(other.box, group.box) > 0.95 && other !== group);
    const loose = group.held.filter(line => !isHeldBy([...group.boxes, ...inner])(line));
    group.title = headOf(loose);
  }
  const titled = groups.filter(
    ({ title }) => title.some(({ text }) => WORD.test(text)) && lettersIn(title) < MOST_LETTERS
  );
  const held = new Set(titled.flatMap(group => group.boxes));
  if (titled.length < FEWEST_GROUPS || held.size < FEWEST_IN_GROUPS) return null;
  const box = groups.map(group => group.box).reduce(join);
  const own = inside(lines, box);
  const all = boxes.filter(other => shareIn(other.box, box) > 0.9);
  if (own.filter(isHeldBy(all)).length < IN_BOXES * own.length) return null;
  return { box, boxes: all, joints: [], groups: titled };
}

/** Boxes close to those of a diagram belong to it too: the lists under the boxes of a chart. */
function grown(diagram, boxes, size) {
  const own = new Set(diagram.boxes);
  let { box } = diagram;
  for (let count = -1; count !== own.size;) {
    count = own.size;
    for (const other of boxes) {
      if (own.has(other)) continue;
      if (![...own].some(near => gapOf(near.box, other.box) < NEXT * size)) continue;
      own.add(other);
      box = join(box, other.box);
    }
  }
  return { ...diagram, boxes: [...own], box };
}

/**
 * Which box stands right under which: `[upper, lower]`, for boxes no line ends at. Where a column has
 * a larger gap, something else begins.
 */
function columnsIn(boxes, joints, pieces, size) {
  const tied = new Set(joints.flatMap(({ ends }) => ends.map(({ box }) => box)));
  const isLed = box => pieces.some(piece => sideAt(piece, box) && !isEdgeOf(piece, box));
  const gap = (upper, lower) => upper.box[1] - lower.box[3];
  const upperOf = new Map();
  for (const lower of boxes) {
    if (tied.has(lower) || isLed(lower)) continue;
    const [over] = boxes
      .filter(
        ({ box }) =>
          box[1] > lower.box[3] - OVERLAP * heightOf(lower.box) - 0.5 * size &&
          box[3] > lower.box[3] &&
          box[1] - lower.box[3] < NEXT * size &&
          Math.abs(middleOf(box, 0) - middleOf(lower.box, 0)) < size &&
          Math.abs(widthOf(box) - widthOf(lower.box)) < 3 * size
      )
      .sort((a, b) => a.box[1] - b.box[1]);
    if (over) upperOf.set(lower, over);
  }
  return [...upperOf]
    .filter(([lower, over]) => {
      const first = upperOf.get(over);
      return !first || gap(over, lower) < Math.max(gap(first, over), 0) + 0.5 * size;
    })
    .map(([lower, over]) => [over, lower]);
}

/** The box whose lower side a line leaves, when all others at this line stand below it. */
function upperOf({ shapes, ends }) {
  const [, , , top] = shapes.map(({ box }) => box).reduce(join);
  const [first, ...others] = ends.map(({ box }) => box).sort((a, b) => b.box[1] - a.box[1]);
  const isLeft = top < first.box[1] + HIDDEN_END;
  return isLeft && others.every(({ box }) => box[3] < first.box[1] + TOUCH) ? first : null;
}

/** The boxes of a page with the height of its letters, or null when it has too few or too many shapes. */
function partsOf(lines, shapes, pageBox) {
  if (shapes.length > MOST_SHAPES || lines.length > MOST_LINES || lines.length < FEWEST_BOXES)
    return null;
  const sizes = lines.map(({ size }) => size).sort((a, b) => a - b);
  const parts = boxesOf(lines, shapes, areaOf(pageBox), pageBox);
  const boxes = parts.boxes.filter(
    ({ lines: own }) => lettersIn(own) <= MOST_LETTERS && own.some(({ text }) => WORD.test(text))
  );
  if (boxes.length < FEWEST_BOXES) return null;
  return { ...parts, boxes, all: parts.boxes, size: sizes[sizes.length >> 1] || LEAST_WIDE };
}

const saidOf = ({ box, lines }) => ({ box, lines: wordsOf({ lines }) });

/**
 * @param {Object[]} lines - From `linesOf`.
 * @param {Object[]} shapes - Of the page.
 * @param {number[]} pageBox
 * @returns {Array<{ box: number[], shapes: Object[], boxes: Array<{ box: number[], lines: string[] }>,
 *   joints: Array<{ over: number[], under: number[], isCrossed?: boolean }>,
 *   columns: number[][],
 *   groups: Array<{ title: string, boxes: number[] }> }>} The numbers are places in `boxes`.
 *   `joints`: `over` are the boxes whose lower side a line leaves, `under` all others at this line;
 *   without one single box above, `over` is empty. `columns`: `[upper, lower]`.
 */
export function diagramsIn(lines, shapes, pageBox) {
  const parts = partsOf(lines, shapes, pageBox);
  if (!parts) return [];
  const { boxes, size } = parts;
  const found = [];
  for (const { boxes: tied, joints } of tiedIn(jointsOf(parts, lines, shapes))) {
    const pieces = joints.flatMap(joint => joint.shapes);
    const box = [...tied, ...pieces].map(part => part.box).reduce(join);
    const whole = grown({ box, boxes: [...tied], joints, groups: [] }, boxes, size);
    const own = inside(lines, whole.box);
    if (own.filter(isHeldBy(parts.all)).length < IN_BOXES * own.length) continue;
    found.push(whole);
  }
  const grouped = groupsIn(parts, lines);
  if (grouped) found.push(grouped);
  const diagrams = [];
  for (const one of found) {
    const others = diagrams.filter(other => gapOf(other.box, one.box) < NEXT * size);
    const all = [one, ...others];
    others.forEach(other => diagrams.splice(diagrams.indexOf(other), 1));
    diagrams.push({
      box: all.map(({ box }) => box).reduce(join),
      boxes: [...new Set(all.flatMap(own => own.boxes))],
      joints: [...new Set(all.flatMap(own => own.joints))],
      groups: all.flatMap(own => own.groups)
    });
  }
  return diagrams.map(({ box, boxes: own, joints, groups }) => {
    const sorted = inRows(own, size);
    const at = part => sorted.indexOf(part);
    const used = new Set([
      ...[...parts.all, ...parts.frames].flatMap(part => part.shapes),
      ...joints.flatMap(joint => joint.shapes)
    ]);
    // Lines that end at a box and could not be followed.
    const loose = shapes.filter(
      shape => isThin(shape) && !shape.isPicture && !shape.rects && !used.has(shape)
    );
    const pieces = [
      ...sorted.flatMap(part => part.shapes),
      ...joints.flatMap(joint => joint.shapes),
      ...parts.frames.filter(frame => shareIn(frame.box, box) > 0.9).flatMap(part => part.shapes)
    ];
    return {
      box,
      shapes: [...new Set(pieces)],
      boxes: sorted.map(saidOf),
      joints: joints.map(joint => {
        const first = upperOf(joint);
        const isRow = new Set(joint.ends.map(({ side }) => side)).size === 1;
        // A line that jumps over another one in a small arc.
        const hasArc = joint.shapes.some(({ hasCurves, isFilled }) => hasCurves && !isFilled);
        const isCrossed = hasArc
          ? joint.ends.length > 2
          : !isRow && joint.ends.length > MOST_AT_LINE;
        return {
          over: first ? [at(first)] : [],
          under: joint.ends
            .filter(end => end.box !== first)
            .map(end => at(end.box))
            .sort((a, b) => a - b),
          // Lines that cross do not say which two of these belong together.
          ...(!first && isCrossed ? { isCrossed } : {})
        };
      }),
      columns: columnsIn(sorted, joints, loose, size).map(pair => pair.map(at)),
      groups: groups.map(group => ({
        title: joinedLines(wordsOf({ lines: group.title })),
        boxes: group.boxes.map(at).filter(own => own >= 0)
      }))
    };
  });
}

/**
 * The boxes of a drawing whose lines cannot be told apart, as those of a dense network: many boxes
 * that stand apart and hold nearly all of its words.
 *
 * @param {number[]} place - Of the drawing.
 * @returns {Object|null} As one of `diagramsIn`, without joints.
 */
export function looseBoxesIn(lines, shapes, pageBox, place) {
  const own = inside(lines, place);
  const near = shapes.filter(({ box }) => common(box, place) > 0);
  const parts = own.length < FEWEST_IN_GROUPS ? null : partsOf(own, near, pageBox);
  if (!parts) return null;
  const { boxes, all, size } = parts;
  const isApart = box =>
    boxes.every(other => other === box || gapOf(other.box, box.box) > APART * size);
  if (boxes.filter(isApart).length < FEWEST_IN_GROUPS) return null;
  if (own.filter(isHeldBy(all)).length < IN_BOXES * own.length) return null;
  const sorted = inRows(boxes, size).map(saidOf);
  return { box: place, shapes: [], boxes: sorted, joints: [], columns: [], groups: [] };
}
