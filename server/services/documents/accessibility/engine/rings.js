// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Pies and rings of shares. Their slices are shapes of their own, and their numbers and names stand
 * on them, around them or at the end of a line: all of it is one picture. The size of a slice says
 * which share is its own, and only its place, its color or its line says which name.
 *
 * @module services/documents/accessibility/engine/rings
 */
import { areaOf, gapsOf, heightOf, join, middleOf, shareIn, widthOf } from './boxes.js';
import { touchingIn } from './touching.js';

/** Points. A smaller ring is a sign. */
const SMALLEST = 50;
const SMALLEST_SLICE = 5;
/** Points between two slices. */
const APART = 4;
const MOST_SLICES = 40;
/** Of the width: how far a ring may be off a circle. */
const OFF_ROUND = 0.08;
/** Of the radius: where the outer edge of a slice lies, and how many slices must reach it. */
const RIM = 0.88;
const MOST_AT_RIM = 0.7;
/** Of the radius: how far from the middle the shares and the names of slices stand. */
const AROUND = 1.7;
const FAR = 2.6;
/** `74 %`, `692; 77%;`, `nein 18,5 %`. */
const SHARE = /(?<![\d.,])(\d{1,3}(?:[.,]\d+)?)\s?%/u;
/** Letters of a name at a slice. */
const LONGEST_NAME = 60;
const WORD = /\p{L}{2}/u;
/** `139 Mio. €` is no name. */
const UNITS = /(?<!\p{L})(?:Tsd|Mio|Mill|Mrd|EUR|Euro|ha|km|kg|MWh|kWh)(?!\p{L})/giu;
const isName = text => WORD.test(text.replace(SHARE, '').replace(UNITS, ''));
/** Steps of an angle that the points of an outline leave out within one curve. */
const STEP = 0.42;
const WHOLE = 2 * Math.PI;
/** Percent: how far a written share may be off the drawn one, and all drawn ones off the whole. */
const OFF = 1;
const OFF_WHOLE = 3;
/** Radians by which another turn of the shares must stand further from their slices. */
const OTHER_TURN = 0.3;
/** Radians a label may stand beside its slice. */
const BESIDE = 0.12;
/** Points from a line to the slice and to the word it ties together. */
const AT_END = 5;
/** Of the points of a slice: how many lie on the outer edge. */
const LEAST_AT_RIM = 0.35;
/** Percent. A thinner slice is the line between two others. */
const THINNEST = 0.5;
const FEWEST_SHARES = 2;
/** Points between the edges of a slice and of the line around it. */
const SAME_BOX = 3;
/** Of the radius: what stands closer to the middle is the title of a ring. */
const MIDDLE = 0.35;
const HOLE = 0.15;
/** Times as large as a label: a shape it stands on that is a bar, and no ground of its own. */
const BAR = 4;

const roundOf = shape => shape.roundBox || shape.box;
const isLight = color => Array.isArray(color) && Math.min(...color) >= 245;
const centerOf = box => [middleOf(box, 0), middleOf(box, 1)];
const radiusOf = box => (widthOf(box) + heightOf(box)) / 4;
const distanceTo = ([x, y], [a, b]) => Math.hypot(x - a, y - b);

/** Clockwise from the top, as a reader goes around a pie. */
const angleAt = ([x, y], [a, b]) => (Math.atan2(x - a, y - b) + WHOLE) % WHOLE;
const turned = angle => ((angle % WHOLE) + WHOLE) % WHOLE;

const isSlice = ({ box, hasCurves, isPicture, isFilled, color, ...shape }) =>
  hasCurves &&
  !isPicture &&
  isFilled !== false &&
  !isLight(color) &&
  Math.max(
    ...[0, 1].map(axis => roundOf({ box, ...shape })[axis + 2] - roundOf({ box, ...shape })[axis])
  ) > SMALLEST_SLICE;

/** Slices that touch and together are as wide as high, each of them at the outer edge. */
function circlesIn(shapes) {
  const round = shapes.filter(isSlice).map(shape => ({ shape, box: roundOf(shape) }));
  if (round.length < 2) return [];
  return touchingIn(round, APART).flatMap(({ box, shapes: own }) => {
    const width = widthOf(box);
    if (own.length < 2 || own.length > MOST_SLICES || width < SMALLEST) return [];
    if (Math.abs(width - heightOf(box)) > OFF_ROUND * width) return [];
    if (new Set(own.map(({ shape }) => String(shape.color))).size < 2) return [];
    const center = centerOf(box);
    const reach = ([left, bottom, right, top]) =>
      Math.max(...[left, right].flatMap(x => [bottom, top].map(y => distanceTo([x, y], center))));
    const atRim = own.filter(part => reach(part.box) > RIM * radiusOf(box));
    if (atRim.length < 2 || atRim.length < MOST_AT_RIM * own.length) return [];
    return [{ box, center, radius: radiusOf(box), shapes: own.map(({ shape }) => shape) }];
  });
}

const gapTo = (line, box) => Math.max(...gapsOf(line.box, box));

/** The next line of one text: of its size, right over or under it. */
const isNextTo = (one, other) => {
  const [across, up] = gapsOf(one.box, other.box);
  return across === 0 && up < 0.7 * Math.min(one.size, other.size);
};

/** What ties a slice to a name: a thin shape that begins at the edge and ends outside. */
function tiesOf({ box, center, radius }, shapes) {
  return shapes.flatMap(shape => {
    const { box: own, isPicture, hasCurves, points = 0, rects } = shape;
    if (isPicture || hasCurves || rects || points > 6) return [];
    const isStraight = Math.min(widthOf(own), heightOf(own)) < 2;
    if (!isStraight && !shape.isLine) return [];
    if (areaOf(own) > 4 * areaOf(box) || Math.max(widthOf(own), heightOf(own)) < 4) return [];
    const corners = [0, 2].flatMap(x => [1, 3].map(y => [own[x], own[y]]));
    const ends = corners
      .map(point => ({ point, far: distanceTo(point, center) }))
      .sort((a, b) => a.far - b.far);
    const [near, far] = [ends[0], ends.at(-1)];
    const isAtEdge = near.far < radius + AT_END && near.far > 0.3 * radius;
    return isAtEdge && far.far > 1.05 * radius ? [{ shape, near: near.point, far: far.point }] : [];
  });
}

/**
 * @param {Object[]} lines - All of a page, from `linesOf`.
 * @param {Object[]} shapes - All of the page.
 * @returns {Array<{ box: number[], shapes: Object[], words: number[][] }>} `words`: the places of
 *   the shares and names that belong to the ring.
 */
export function ringsIn(lines, shapes) {
  const circles = circlesIn(shapes);
  return circles.flatMap(circle => {
    const { box, center, radius } = circle;
    const isCloser = line =>
      circles.some(other => other !== circle && gapTo(line, other.box) < gapTo(line, box));
    const own = lines.filter(line => !line.isTurned && !isCloser(line));
    const within = reach => line => distanceTo(centerOf(line.box), center) < reach * radius;
    const shares = own.filter(line => SHARE.test(line.text) && within(AROUND)(line));
    if (shares.length < FEWEST_SHARES) return [];
    const ties = tiesOf(circle, shapes);
    const isTied = line =>
      ties.some(({ far, shape }) => {
        const [across, up] = gapsOf(line.box, [...far, ...far]);
        // The name can also stand on the line.
        const isOn =
          heightOf(shape.box) < 2 &&
          shareIn([line.box[0], 0, line.box[2], 1], [shape.box[0], 0, shape.box[2], 1]) > 0.8 &&
          line.box[1] - shape.box[3] > -0.4 * line.size &&
          line.box[1] - shape.box[3] < line.size;
        return Math.max(across, up) < Math.max(AT_END, 0.8 * line.size) || isOn;
      });
    const isShort = ({ text }) => text.length <= LONGEST_NAME;
    const words = new Set([
      ...shares,
      ...own.filter(line => isShort(line) && within(FAR)(line) && isTied(line)),
      ...own.filter(line => isShort(line) && shareIn(line.box, box) > 0.9)
    ]);
    for (const line of words) {
      for (const other of own) {
        if (!words.has(other) && isShort(other) && within(FAR)(other) && isNextTo(line, other))
          words.add(other);
      }
    }
    return [
      {
        box,
        isRing: true,
        shapes: [...circle.shapes, ...ties.map(({ shape }) => shape)],
        words: [...words].map(line => line.box)
      }
    ];
  });
}

/** From where to where a slice goes around, or null for a whole circle or one that is not clear. */
function arcOf({ outline }, center, radius) {
  const angles = (outline || [])
    .filter(point => distanceTo(point, center) > RIM * radius)
    .map(point => angleAt(point, center))
    .sort((a, b) => a - b);
  // The ground of a label touches the edge with a corner.
  if (angles.length < 2 || angles.length < LEAST_AT_RIM * outline.length) return null;
  const gaps = angles.map((angle, at) => turned(angles[(at + 1) % angles.length] - angle));
  const widest = Math.max(...gaps);
  if (widest < STEP) return null;
  const at = gaps.indexOf(widest);
  return { from: angles[(at + 1) % angles.length], size: WHOLE - widest };
}

const isSameBox = (one, other) => one.every((side, at) => Math.abs(side - other[at]) < SAME_BOX);

/** The slices of a ring with their drawn shares, or nothing when they are not the whole. */
function slicesOf({ shapes, center, radius }) {
  // A slice can be drawn twice: its ground, and its line on top.
  const plain = [...shapes].sort((a, b) => a.points - b.points);
  const once = plain.filter(
    (shape, at) => !plain.slice(0, at).some(other => isSameBox(roundOf(shape), roundOf(other)))
  );
  const slices = once.flatMap(shape => {
    const arc = arcOf(shape, center, radius);
    const percent = (100 * (arc?.size ?? 0)) / WHOLE;
    return percent > THINNEST ? [{ color: String(shape.color), ...arc, percent }] : [];
  });
  const sum = slices.reduce((all, { percent }) => all + percent, 0);
  return slices.length > 1 && Math.abs(sum - 100) < OFF_WHOLE ? slices : [];
}

/**
 * The slice of each share, as both follow each other around the ring. It counts only when each slice
 * has one share of its size, and no other turn of the ring fits as well.
 */
function inOrder(shares, slices, angleOf) {
  if (!slices.length || shares.length !== slices.length) return new Map();
  const around = shares
    .map(share => ({ share, angle: angleOf(share), value: valueOfShare(share.text) }))
    .sort((a, b) => a.angle - b.angle);
  const sorted = [...slices].sort((a, b) => a.from - b.from);
  const turns = sorted.flatMap((_, turn) => {
    const pairs = around.map((own, at) => [own, sorted[(at + turn) % sorted.length]]);
    if (!pairs.every(([{ value }, { percent }]) => Math.abs(value - percent) <= OFF)) return [];
    const off = pairs.map(([{ angle }, { from, size }]) => {
      const gap = turned(angle - from - size / 2);
      return Math.min(gap, WHOLE - gap);
    });
    return [{ pairs, off: Math.max(...off) }];
  });
  const [best, next] = turns.sort((a, b) => a.off - b.off);
  if (!best || (next && next.off < best.off + OTHER_TURN)) return new Map();
  return new Map(best.pairs.map(([{ share }, slice]) => [share, slice]));
}

const valueOfShare = text => Number(text.match(SHARE)?.[1].replace(',', '.'));
const onlyOne = list => (list.length === 1 ? list[0] : undefined);

/**
 * The name of each share of a drawn pie or ring, where the drawing proves it: by the color of its
 * slice, by a line, or as it stands with its number, alone at its slice.
 *
 * @param {Object[]} labels - Of one figure, with `text`, `box` and `size`.
 * @param {Object[]} drawn - The shapes of the figure.
 * @param {Map<string, string>} names - Of the legend, by the colors of its signs.
 * @returns {{ names: Map<Object, string>, open: Object[] }|null} Null when it is no such drawing.
 *   `open`: the shares whose name nobody can tell for sure.
 */
export function namesOfShares(labels, drawn, names) {
  const [circle, ...others] = circlesIn(drawn);
  if (!circle || others.length) return null;
  const { center, radius } = circle;
  const isOnBar = box =>
    drawn.some(
      shape =>
        !circle.shapes.includes(shape) &&
        !shape.hasCurves &&
        shape.isFilled !== false &&
        areaOf(shape.box) > BAR * areaOf(box) &&
        shareIn(box, shape.box) > 0.9 &&
        shareIn(shape.box, circle.box) < 0.5 &&
        shareIn(circle.box, shape.box) < 0.5
    );
  // `privatrechtliche Entgelte` in the legend, and `(0,15 %)` in the next line of it.
  const isOfLegend = label =>
    labels.some(other => other.isLegend && other.box[3] > label.box[3] && isNextTo(other, label));
  const shares = labels.filter(
    ({ text, box, size, isLegend, isAxis }) =>
      !isAxis &&
      !isLegend &&
      !isOfLegend({ box, size }) &&
      SHARE.test(text) &&
      text.length <= LONGEST_NAME &&
      distanceTo(centerOf(box), center) < FAR * radius &&
      !isOnBar(box)
  );
  if (shares.length < FEWEST_SHARES) return null;
  const isGround = ({ box }) =>
    shares.some(share => areaOf(box) < BAR * areaOf(share.box) && shareIn(share.box, box) > 0.9);
  const slices = slicesOf({ ...circle, shapes: circle.shapes.filter(shape => !isGround(shape)) });
  const isColored = slices.filter(({ color }) => names.has(color)).length > 0.5 * slices.length;
  const ties = tiesOf(circle, drawn);
  const isIn = ({ from, size }, angle, room = 0) => turned(angle - from + room) < size + 2 * room;
  const sliceAt = (angle, room) => slices.filter(slice => isIn(slice, angle, room));
  // In the hole of a ring stands its title, and in the middle of a pie a name as elsewhere.
  const hasHole = circle.shapes.every(({ outline = [] }) =>
    outline.every(point => distanceTo(point, center) > HOLE * radius)
  );
  const words = labels.filter(
    label =>
      !label.isLegend &&
      !label.isAxis &&
      isName(label.text) &&
      label.text.length <= LONGEST_NAME &&
      !shares.includes(label) &&
      (!hasHole || distanceTo(centerOf(label.box), center) > MIDDLE * radius)
  );
  /** The slice a line leads to, or the one a label stands on or beside. */
  const slicesAt = ({ box, size }) => {
    const tie = ties.find(
      ({ far }) => Math.max(...gapsOf(box, [...far, ...far])) < Math.max(AT_END, 0.8 * size)
    );
    return sliceAt(angleAt(tie ? tie.near : centerOf(box), center), tie ? 0 : BESIDE);
  };
  const ordered = inOrder(shares, slices, ({ box }) => angleAt(centerOf(box), center));
  const sliceOf = share => {
    if (ordered.has(share)) return ordered.get(share);
    const value = valueOfShare(share.text);
    const sized = slices.filter(({ percent }) => Math.abs(percent - value) <= OFF);
    return onlyOne(sized) || onlyOne(slicesAt(share).filter(slice => sized.includes(slice)));
  };
  /** The lines of one name, each right under the other. */
  const blockAt = start => {
    const block = [start];
    for (const line of block) {
      for (const other of words)
        if (!block.includes(other) && isNextTo(line, other)) block.push(other);
    }
    return block.sort((a, b) => b.box[3] - a.box[3]);
  };
  const blocks = [];
  for (const word of words) {
    if (!blocks.some(block => block.includes(word))) blocks.push(blockAt(word));
  }
  const textOf = block => block.map(({ text }) => text).join(' ');
  const besideOf = share => blocks.filter(block => block.some(line => isNextTo(line, share)));
  const isOver = (block, share) =>
    middleOf(block.map(({ box }) => box).reduce(join), 1) > middleOf(share.box, 1);
  // Of two shares at one name nobody knows whose it is.
  const isShared = (block, others) =>
    others.filter(other => block.some(line => isNextTo(line, other))).length > 1;
  // `8 %` stands under its name and over the next one: it goes with the one all others go with.
  const ways = shares.flatMap(share => {
    const beside = besideOf(share);
    return beside.length === 1 && !isShared(beside[0], shares) ? [isOver(beside[0], share)] : [];
  });
  const usual = ways.length >= FEWEST_SHARES && new Set(ways).size === 1 ? ways[0] : null;
  const isUsual = (block, share) => usual === null || isOver(block, share) === usual;
  const found = new Map();
  const open = [];
  for (const share of shares) {
    const slice = sliceOf(share);
    const own = share.text.replace(SHARE, '').replace(/^[\s:;,(]+|[\s:;,()]+$/gu, '');
    const beside = besideOf(share).filter(block => isUsual(block, share));
    const isTaken = block =>
      isShared(
        block,
        shares.filter(other => isUsual(block, other))
      );
    const atSlice = slice
      ? blocks.filter(block => {
          const all = slicesAt({
            box: block.map(({ box }) => box).reduce(join),
            size: block[0].size
          });
          return all.includes(slice);
        })
      : [];
    const isAlone = block =>
      onlyOne(slicesAt({ box: block.map(({ box }) => box).reduce(join), size: block[0].size })) ===
      slice;
    const isOnlyOfColor = slice && slices.filter(({ color }) => color === slice.color).length === 1;
    // The legend has most colors, and not this one.
    const isMissing = slice && !names.has(slice.color);
    const name =
      (isOnlyOfColor && names.get(slice.color)) ||
      (isName(own) && own) ||
      (isColored && !isMissing && ' ') ||
      (beside.length === 1 && !isTaken(beside[0]) && textOf(beside[0])) ||
      (atSlice.length === 1 && isAlone(atSlice[0]) && textOf(atSlice[0])) ||
      '';
    if (name.trim()) found.set(share, name);
    else open.push(share);
  }
  // One name cannot have two shares.
  const counts = Map.groupBy(found.keys(), share => found.get(share));
  for (const own of counts.values()) {
    if (own.length > 1)
      for (const share of own) {
        found.delete(share);
        open.push(share);
      }
  }
  return { names: found, open };
}
