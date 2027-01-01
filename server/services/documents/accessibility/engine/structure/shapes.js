// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the lines, areas and pictures of a page are: rules of a table, a
 * background, or part of a figure.
 *
 * @module services/documents/accessibility/engine/structure/shapes
 */
import { cellsOf } from './grid.js';
import {
  areaOf,
  around,
  boxAlong,
  boxOnPage,
  heightOf,
  isInside,
  last,
  median,
  shareInside,
  widthOf,
  addTo,
  leastOf,
  mostOf
} from './glyphs.js';

const THIN = 2.6;
/** More areas than this are a drawing, not the grounds of texts. */
const MOST_AREAS = 600;
const isWhite = color => !color || color.every(value => value >= 250);

/** What is left of a shape in the area it may be drawn in. */
function clipped(box, clip) {
  if (!clip) return box;
  const left = [
    Math.max(box[0], clip[0]),
    Math.max(box[1], clip[1]),
    Math.min(box[2], clip[2]),
    Math.min(box[3], clip[3])
  ];
  return left[2] < left[0] || left[3] < left[1] ? null : left;
}

/** Shapes along the text, without what nobody sees. */
function seen(shapes, turn, pageBox) {
  const sheet = boxAlong(turn, pageBox);
  const kept = [];
  const patterns = patternsOf(shapes);
  // Rectangles drawn in one go, as the lines around a row, are looked at one by one.
  const single = shapes.flatMap((shape, index) =>
    patterns.has(shape)
      ? []
      : shape.rects?.length > 1 && shape.isFilled
        ? shape.rects.map(box => ({ ...shape, box, points: 5, order: shape.order ?? index }))
        : [{ ...shape, order: shape.order ?? index }]
  );
  single.forEach(shape => {
    const box = clipped(boxAlong(turn, shape.box), shape.clip && boxAlong(turn, shape.clip));
    if (!box || !box.every(Number.isFinite)) return;
    const isDrawn = shape.isPicture || shape.isShading || shape.isFilled !== false || shape.isLine;
    if (!isDrawn) return;
    if (box[2] < sheet[0] || box[0] > sheet[2] || box[3] < sheet[1] || box[1] > sheet[3]) return;
    kept.push({
      ...shape,
      box: [
        Math.max(box[0], sheet[0]),
        Math.max(box[1], sheet[1]),
        Math.min(box[2], sheet[2]),
        Math.min(box[3], sheet[3])
      ],
      pageBox: null
    });
    const own = last(kept);
    own.pageBox = boxOnPage(turn, own.box);
  });
  return { kept, sheet };
}

const isPath = shape => !shape.isPicture && !shape.isShading;

/** `rule`: a thin upright or level line, `area`: a rectangle, `drawing`: anything else. */
function kindOf(shape) {
  if (shape.isPicture) return 'picture';
  if (shape.isShading) return 'shading';
  const [width, height] = [widthOf(shape.box), heightOf(shape.box)];
  const isPlain = !shape.hasCurves && (shape.points === undefined || shape.points <= 6);
  if (Math.min(width, height) <= THIN && Math.max(width, height) > 3) {
    if (!shape.hasCurves) return 'rule';
  }
  if (width < 3 && height < 3) return 'dot';
  // A thick line.
  if (shape.points === 2 && Math.min(width, height) < 9 && Math.max(width, height) > 100) {
    if (Math.max(width, height) > 20 * Math.min(width, height)) return 'rule';
  }
  // A path of two points that is neither level nor upright.
  if (shape.points !== undefined && shape.points < 4) return 'drawing';
  // An open stroke, as the curve of a chart.
  if (shape.isFilled === false && shape.points > 6) return 'drawing';
  return isPlain ? 'area' : 'drawing';
}

/** Lines that go on where another ends, as one. `at`: where across, `from` and `to`: along. */
export function mergedRules(rules) {
  const sorted = [...rules].sort((a, b) => a.at - b.at || a.from - b.from);
  const merged = [];
  let start = 0;
  for (const rule of sorted) {
    while (start < merged.length && merged[start].at < rule.at - 1.6) start += 1;
    let host = null;
    for (let index = merged.length - 1; index >= start; index -= 1) {
      const other = merged[index];
      if (
        Math.abs(other.at - rule.at) <= 1.6 &&
        rule.from <= other.to + 3 &&
        rule.to >= other.from - 3
      ) {
        host = other;
        break;
      }
    }
    if (host) {
      host.from = Math.min(host.from, rule.from);
      host.to = Math.max(host.to, rule.to);
      if (!rule.isEdge) host.isEdge = false;
    } else merged.push({ ...rule });
  }
  return merged;
}

const FIELD = 24;

/**
 * Finds the glyphs in a box without a look at the whole page: `(box) => glyphs`, by the middle of
 * each glyph and in the order of the page. Spaces are left out.
 */
function finderOf(glyphs) {
  const columns = new Map();
  let [low, high] = [Infinity, -Infinity];
  glyphs.forEach((glyph, index) => {
    if (glyph.isSpace) return;
    const u = (glyph.u0 + glyph.u1) / 2;
    const v = glyph.base + 0.3 * glyph.size;
    if (!Number.isFinite(u) || !Number.isFinite(v)) return;
    const [column, row] = [Math.floor(u / FIELD), Math.floor(v / FIELD)];
    if (!columns.has(column)) columns.set(column, new Map());
    const rows = columns.get(column);
    if (!rows.has(row)) rows.set(row, []);
    rows.get(row).push({ glyph, index, u, v });
    low = Math.min(low, row);
    high = Math.max(high, row);
  });
  return box => {
    const found = [];
    const first = Math.max(low, Math.floor(box[1] / FIELD));
    const final = Math.min(high, Math.floor(box[3] / FIELD));
    for (const [column, rows] of columns) {
      if (column < Math.floor(box[0] / FIELD) || column > Math.floor(box[2] / FIELD)) continue;
      for (let row = first; row <= final; row += 1) {
        for (const each of rows.get(row) || []) {
          if (isInside(box, each.u, each.v)) found.push(each);
        }
      }
    }
    return found.sort((a, b) => a.index - b.index).map(({ glyph }) => glyph);
  };
}

const TOUCH = 3.2;

/** Groups of boxes that touch or nearly touch each other. */
export function clustersOf(items, room, { limit = 6000, joins = () => true } = {}) {
  const parent = items.map((_, index) => index);
  const find = index => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  const order = items.map((_, index) => index).sort((a, b) => items[a].box[0] - items[b].box[0]);
  // What is still open to the right; a page full of tiny strokes is cut short, not looked at for minutes.
  const open = [];
  let work = 0;
  for (const index of order) {
    const { box } = items[index];
    let kept = 0;
    for (const other of open) {
      if (items[other].box[2] + room >= box[0]) open[kept++] = other;
    }
    open.length = kept;
    work += open.length;
    for (const other of open) {
      const low = items[other].box;
      if (low[3] + room >= box[1] && low[1] - room <= box[3] && joins(box, low)) {
        parent[find(index)] = find(other);
      }
    }
    open.push(index);
    if (work > limit * 1000) break;
  }
  const groups = new Map();
  items.forEach((item, index) => {
    const root = find(index);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(item);
  });
  return [...groups.values()];
}

/**
 * The parts a page is made of besides its text.
 *
 * @returns {Object} `sheet`: the page along the text; `level` and `upright`: rules `{ at, from, to }`;
 *   `areas`: rectangles with a colour or a border; `pictures`; `drawings`: groups of curves and strokes.
 */
export function shapesOf(page, turn) {
  const { kept, sheet } = seen(page.shapes, turn, page.pageBox);
  const level = [];
  const upright = [];
  const areas = [];
  const drawn = [];
  const pictures = [];
  for (const shape of kept) {
    const kind = kindOf(shape);
    const [l, b, r, t] = shape.box;
    if (kind === 'picture') pictures.push(shape);
    else if (kind === 'rule') {
      const isLevel = r - l >= t - b;
      // White lines on a coloured ground part cells as well as black ones.
      (isLevel ? level : upright).push(
        isLevel
          ? { at: (b + t) / 2, from: l, to: r, shape }
          : { at: (l + r) / 2, from: b, to: t, shape }
      );
    } else if (kind === 'area') {
      const isBlank = isPath(shape) && shape.isFilled !== false && isWhite(shape.color);
      if (isBlank && !shape.isLine) shape.isBlank = true;
      areas.push(shape);
    } else if (kind === 'drawing' || kind === 'shading') {
      drawn.push(shape);
    }
  }
  const hidden = hiddenPictures(pictures, kept);
  const grounds = [
    ...pictures,
    ...kept.filter(shape => isPath(shape) && shape.isFilled !== false && !isWhite(shape.color))
  ].filter(({ box }) => widthOf(box) > 12 && heightOf(box) > 12);
  return {
    sheet,
    level,
    upright,
    areas,
    drawn: grounds.length > 2000 ? drawn : withoutWhite(drawn, grounds),
    pictures: pictures.filter(picture => !hidden.has(picture)),
    // Filled by `markGrounds`: pictures behind the text of many pages.
    grounds: [],
    all: kept
  };
}

/**
 * Areas but for those nobody can see: on a ground of their own colour. Some programs draw the
 * ground of each line of text once more on the ground of its cell; that parts no rows.
 */
function withoutUnseen(areas) {
  if (areas.length > MOST_AREAS) return areas;
  const isPlain = ({ isLine, isShading }) => !isLine && !isShading;
  const holds = (a, b) =>
    a[0] <= b[0] + 1 && a[1] <= b[1] + 1 && a[2] >= b[2] - 1 && a[3] >= b[3] - 1;
  const touches = (a, b) =>
    a[0] < b[2] - 1 && a[2] > b[0] + 1 && a[1] < b[3] - 1 && a[3] > b[1] + 1;
  const colors = areas.map(({ color }) => String(color));
  return areas.filter((area, at) => {
    if (area.isBlank || !isPlain(area)) return true;
    // What was drawn last below it is what it is seen against.
    for (let below = at - 1; below >= 0; below -= 1) {
      const other = areas[below];
      if (!touches(other.box, area.box)) continue;
      const isSame = isPlain(other) && colors[below] === colors[at];
      if (isSame && holds(other.box, area.box)) return false;
      if (!isSame) return true;
    }
    return true;
  });
}

/** The rules of tables: drawn lines and the edges of areas that are no page background. */
export function gridRules({ sheet, level, upright, areas }) {
  const h = [...level];
  const v = [...upright];
  for (const { box, isBlank } of withoutUnseen(areas)) {
    const [l, b, r, t] = box;
    if (isBlank || areaOf(box) > 0.8 * areaOf(sheet)) continue;
    h.push({ at: b, from: l, to: r, isEdge: true }, { at: t, from: l, to: r, isEdge: true });
    v.push({ at: l, from: b, to: t, isEdge: true }, { at: r, from: b, to: t, isEdge: true });
  }
  const long = ({ from, to }) => to - from > 4;
  return { level: mergedRules(h).filter(long), upright: mergedRules(v).filter(long) };
}

/** Level lines a reader sees: not the edge between two areas of the same colour. */
export function visibleRules({ sheet, level, areas }) {
  const seenAreas = areas
    .filter(
      ({ box, isBlank }) => !isBlank && widthOf(box) > 30 && areaOf(box) < 0.8 * areaOf(sheet)
    )
    .slice(0, MOST_AREAS)
    .map(area => ({ box: area.box, isLine: area.isLine, color: String(area.color) }));
  const edges = [];
  for (const area of seenAreas) {
    const [l, b, r, t] = area.box;
    for (const at of [b, t]) {
      const isInner = seenAreas.some(
        other =>
          other.box[1] < at + 1.2 &&
          other.box[3] > at - 1.2 &&
          other.box[0] <= l + 3 &&
          other.box[2] >= r - 3 &&
          other !== area &&
          !other.isLine &&
          !area.isLine &&
          other.color === area.color
      );
      if (!isInner) edges.push({ at, from: l, to: r, isEdge: true });
    }
  }
  return [...level.map(rule => ({ ...rule })), ...edges];
}

/** Rules that touch each other, as `{ level, upright, box }`. */
export function gridsOf({ level, upright }) {
  const items = [
    ...level.map(rule => ({ rule, isLevel: true, box: [rule.from, rule.at, rule.to, rule.at] })),
    ...upright.map(rule => ({ rule, isLevel: false, box: [rule.at, rule.from, rule.at, rule.to] }))
  ];
  if (items.length > 20000) return [];
  // Only rules that cross or meet belong together, not two that run side by side.
  const parent = items.map((_, index) => index);
  const find = index => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  const across = items
    .map((item, index) => ({ ...item, index }))
    .filter(({ isLevel }) => isLevel)
    .sort((a, b) => a.rule.at - b.rule.at);
  items.forEach(({ isLevel, rule }, index) => {
    if (isLevel) return;
    let low = 0;
    let high = across.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (across[middle].rule.at < rule.from - TOUCH) low = middle + 1;
      else high = middle;
    }
    for (let at = low; at < across.length && across[at].rule.at <= rule.to + TOUCH; at += 1) {
      const other = across[at].rule;
      if (rule.at >= other.from - TOUCH && rule.at <= other.to + TOUCH) {
        parent[find(across[at].index)] = find(index);
      }
    }
  });
  const groups = new Map();
  items.forEach((item, index) => {
    const root = find(index);
    if (!groups.has(root)) groups.set(root, { level: [], upright: [], boxes: [] });
    const group = groups.get(root);
    group[item.isLevel ? 'level' : 'upright'].push(item.rule);
    group.boxes.push(item.box);
  });
  return [...groups.values()].map(({ boxes, ...group }) => ({ ...group, box: around(boxes) }));
}

const SMALLEST = 14;

/** Stripes and tiles of one picture have an edge in common; two photos that touch do not. */
function isOnePicture(a, b) {
  const isSame = (low, high) => near(a[low], b[low], 2.5) && near(a[high], b[high], 2.5);
  return isSame(0, 2) || isSame(1, 3) || shareInside(a, b) > 0.6 || shareInside(b, a) > 0.6;
}

/**
 * Pictures and drawings of a page as figures `{ box, keys, shapes, isPicture }`.
 *
 * @param {Object} parts - From `shapesOf`.
 * @param {Object[]} taken - Boxes of tables: their lines and grounds are no drawing.
 * @param {Object[]} glyphs
 */
export function figuresOf(parts, taken, glyphs) {
  const { sheet, areas, drawn, pictures, level, upright } = parts;
  const isTaken = box => taken.some(table => shareInside(box, table) > 0.9);
  const isSheet = box => shareInside(sheet, box) > 0.85;
  const figures = [];
  const glyphsIn = finderOf(glyphs);
  // Found while all the text is there, and known when the tables have taken theirs.
  const fieldLines = (parts.fieldLines ??= new Set());

  // One picture can be stored in stripes.
  const small = pictures.filter(({ box }) => !isSheet(box));
  for (const group of clustersOf(small, 1.2, { joins: isOnePicture })) {
    const box = around(group.map(shape => shape.box));
    const isTiny = widthOf(box) < SMALLEST || heightOf(box) < SMALLEST;
    const isBar = Math.min(widthOf(box), heightOf(box)) < 6;
    if (isBar || isTiny) continue;
    figures.push({ box, shapes: group, isPicture: true });
  }

  const pieces = [
    ...drawn.filter(
      shape => !isSheet(shape.box) && !(isBoxes(shape) && holdsWords(shape.box, glyphsIn))
    ),
    // A large plain rectangle is a frame or a ground; it would tie everything on it together.
    ...areas.filter(
      shape =>
        !shape.isBlank &&
        areaOf(shape.box) < 0.06 * areaOf(sheet) &&
        !isTaken(shape.box) &&
        !holdsText(shape.box, glyphsIn)
    ),
    ...[...level, ...upright].flatMap(({ shape }) => (shape && !isTaken(shape.box) ? [shape] : []))
  ];
  if (pieces.length) {
    for (const group of clustersOf(pieces, 4)
      .flatMap(own => withoutLongRules(own, glyphsIn))
      .flatMap(own => withoutFields(own, glyphsIn, fieldLines))) {
      const box = around(group.map(shape => shape.box));
      const [width, height] = [widthOf(box), heightOf(box)];
      if (width < SMALLEST || height < SMALLEST) continue;
      const inside = glyphsIn(box);
      if (!isDrawing(group, box, inside)) continue;
      const count = group.filter(shape => kindOf(shape) === 'drawing').length;
      figures.push({ box, shapes: group, isPicture: false, isRich: count >= 4 });
    }
  }
  addTo(figures, lineDrawingsOf(parts, isTaken, glyphsIn));
  addTo(figures, lineChartsOf(drawn, level, sheet));
  addTo(figures, denseOf(parts, taken, glyphs));
  const free = areas.filter(shape => !shape.isBlank && !isSheet(shape.box) && !isTaken(shape.box));
  for (const chart of barChartsOf(free, { glyphs, glyphsIn }, level)) figures.push(chart);
  const open = areas.filter(
    ({ box }) => !isSheet(box) && !isTaken(box) && !holdsWords(box, glyphsIn)
  );
  for (const figure of figures)
    if (!figure.isPicture && figure.isRich) withNeighbours(figure, open);
  return joinedFigures(figures);
}

/**
 * Drawings of level and upright lines alone, as a cupboard with its measurements. In a table the
 * lines reach from edge to edge, and words name its rows and columns; here the lines end where
 * the thing ends, and a few numbers stand at them.
 */
function lineDrawingsOf({ level, upright }, isTaken, glyphsIn) {
  const rules = [
    ...level.map(rule => ({ ...rule, isLevel: true })),
    ...upright.map(rule => ({ ...rule, isLevel: false }))
  ].filter(({ shape }) => shape && !shape.isBlank && !isTaken(shape.box));
  const items = rules.map(rule => ({ rule, box: rule.shape.box }));
  return clustersOf(items, 4).flatMap(group => {
    const box = around(group.map(item => item.box));
    const [l, b, r, t] = box;
    if (Math.min(r - l, t - b) < 40) return [];
    // The help lines of a measurement start a little off the edge they go on from.
    const across = isLevel =>
      mergedRules(
        group
          .filter(({ rule }) => rule.isLevel === isLevel)
          .map(({ rule: { at, from, to } }) => ({ at, from: from + 1, to: to - 1 }))
      );
    const [lying, standing] = [across(true), across(false)];
    if (Math.min(lying.length, standing.length) < 3) return [];
    const isFull = (own, low, high) =>
      own.filter(({ from, to }) => from < low + 3 && to > high - 3).length > 0.7 * own.length;
    if (isFull(lying, l, r) || isFull(standing, b, t)) return [];
    const chars = glyphsIn([l - 12, b - 12, r + 12, t + 12]).filter(({ turn }) => !turn);
    const count = test => chars.filter(({ char }) => test.test(char)).length;
    const digits = count(/\d/);
    if (digits < 4 || digits > 90 || count(/\p{L}/u) > 0.8 * digits) return [];
    const shapes = group.map(({ rule }) => rule.shape);
    return [{ box, shapes, isPicture: false, isRich: true, isPlain: true }];
  });
}

/** Level and upright strokes of one length, about as many of each: boxes to tick, not a picture. */
function areTickBoxes(shapes) {
  const strokes = shapes.filter(({ box }) => Math.min(widthOf(box), heightOf(box)) < 1.6);
  const long = median(strokes.map(({ box }) => Math.max(widthOf(box), heightOf(box))));
  const alike = strokes.filter(
    ({ box }) => long > 5 && near(Math.max(widthOf(box), heightOf(box)), long, 0.25 * long)
  );
  const level = alike.filter(({ box }) => widthOf(box) > heightOf(box)).length;
  return (
    alike.length > 0.7 * shapes.length && Math.min(level, alike.length - level) > 0.3 * alike.length
  );
}

/** Fields of many small marks: the points of a chart, the squares of a code to scan. */
function denseOf({ all }, taken, glyphs) {
  const STEP = 12;
  const small = all.filter(
    ({ box, isPicture, isFilled, color }) =>
      !isPicture &&
      Math.min(widthOf(box), heightOf(box)) < 8 &&
      Math.max(widthOf(box), heightOf(box)) < 45 &&
      !(isFilled !== false && color?.every(value => value > 246))
  );
  if (small.length < 80) return [];
  const fields = new Map();
  for (const shape of small) {
    const [column, row] = [Math.floor(shape.box[0] / STEP), Math.floor(shape.box[1] / STEP)];
    const key = `${column}/${row}`;
    if (!fields.has(key)) {
      const corner = [column * STEP, row * STEP];
      fields.set(key, { box: [...corner, corner[0] + STEP, corner[1] + STEP], shapes: [] });
    }
    fields.get(key).shapes.push(shape);
  }
  return clustersOf([...fields.values()], 1).flatMap(group => {
    const shapes = group.flatMap(field => field.shapes);
    const box = around(shapes.map(shape => shape.box));
    const count = (widthOf(box) / STEP) * (heightOf(box) / STEP);
    const isField = Math.min(widthOf(box), heightOf(box)) > 25 && group.length > 0.4 * count;
    if (shapes.length < 80 || !isField || areTickBoxes(shapes)) return [];
    if (taken.some(table => shareInside(box, table) > 0.5)) return [];
    const letters = glyphs.filter(({ isSpace, u0, base }) => !isSpace && isInside(box, u0, base));
    return letters.length > 30
      ? []
      : [{ box, shapes, isPicture: false, isRich: true, isDense: true }];
  });
}

const near = (a, b, room = 1.2) => Math.abs(a - b) <= room;

/** Curves that run beside each other over the same width: the lines of a chart. */
function lineChartsOf(drawn, level, sheet) {
  const curves = drawn.filter(
    ({ box, isLine, isFilled }) =>
      isLine && isFilled !== true && widthOf(box) > 80 && widthOf(box) < 0.95 * widthOf(sheet)
  );
  const charts = [];
  const used = new Set();
  if (curves.length > 400) return charts;
  for (const first of curves) {
    if (used.has(first)) continue;
    const own = curves.filter(
      ({ box }) => near(box[0], first.box[0], 15) && near(box[2], first.box[2], 15)
    );
    if (own.length < 2) continue;
    for (const curve of own) used.add(curve);
    const box = around(own.map(curve => curve.box));
    const lines = level.filter(
      ({ at, from, to, shape }) =>
        shape &&
        at > box[1] - 0.6 * widthOf(box) &&
        at < box[3] + 0.6 * widthOf(box) &&
        from < box[0] + 15 &&
        to > box[2] - 15 &&
        to - from < 1.3 * widthOf(box)
    );
    // Two outlines below each other are no chart.
    if (own.length === 2 && lines.length < 2 && own.every(({ points }) => points < 9)) continue;
    const shapes = [...own, ...lines.map(({ shape }) => shape)];
    if (heightOf(around(shapes.map(shape => shape.box))) < 30) continue;
    charts.push({
      box: around(shapes.map(shape => shape.box)),
      shapes,
      isPicture: false,
      isChart: true
    });
  }
  return charts;
}

/** Areas of the same width that stand on each other, as one bar. */
function stacksOf(areas, [side, end, from, to]) {
  const stacks = [];
  const byPlace = new Map();
  for (const shape of [...areas].sort((a, b) => a.box[side] - b.box[side])) {
    const place = Math.round(shape.box[from]);
    const own = [place - 1, place, place + 1].flatMap(at => byPlace.get(at) || []);
    const below = own.find(
      ({ box }) =>
        near(box[to], shape.box[to]) &&
        near(box[from], shape.box[from]) &&
        near(box[end], shape.box[side], 1.6)
    );
    if (below) {
      below.shapes.push(shape);
      below.box = around([below.box, shape.box]);
      continue;
    }
    const stack = { box: shape.box, shapes: [shape] };
    stacks.push(stack);
    byPlace.set(place, [...(byPlace.get(place) || []), stack]);
  }
  return stacks;
}

/** Where lines with many numbers side by side stand: the rows of a table. */
function numberRowsOf(glyphs) {
  const rows = [];
  let row = null;
  const drawn = glyphs.filter(({ isSpace, turn }) => !isSpace && !turn);
  for (const glyph of [...drawn].sort((a, b) => b.base - a.base)) {
    if (!row || row.base - glyph.base > 0.25 * glyph.size) {
      row = { base: glyph.base, glyphs: [] };
      rows.push(row);
    }
    row.glyphs.push(glyph);
  }
  for (const each of rows) {
    each.glyphs.sort((a, b) => a.u0 - b.u0);
    each.words = [];
    each.glyphs.forEach((glyph, index) => {
      const before = each.glyphs[index - 1];
      if (!before || glyph.u0 - before.u1 > 0.6 * glyph.size) each.words.push([]);
      last(each.words).push(glyph);
    });
    each.numbers = each.words.filter(word =>
      /^[-–+]?\d[\d.,]*%?$/.test(word.map(({ char }) => char).join(''))
    );
  }
  return rows.filter(({ numbers }) => numbers.length >= 5);
}

/** Whether the bars are the grounds or the bars in the cells of a table. */
function standsInTable(box, bars, rows) {
  const beside = rows.filter(({ base, numbers }) => {
    if (base < box[1] || base > box[3]) return false;
    const outside = numbers.filter(
      ([{ u0, size }]) => !bars.some(bar => isInside(bar.box, u0, base + 0.3 * size, 2))
    );
    return outside.length >= 5;
  });
  return beside.length >= 4;
}

/** Whether a line is drawn between each two bars: words somebody has blacked out in their rows. */
function standInRows(bars, box, level) {
  const sorted = bars.map(bar => bar.box).sort((a, b) => a[1] - b[1]);
  const rules = level.filter(({ from, to }) => from < box[0] + 3 && to > box[2] - 3);
  const parted = sorted
    .slice(1)
    .filter((own, no) => rules.some(({ at }) => at > sorted[no][3] - 1 && at < own[1] + 1));
  // Two lines of one cell can be blacked out, and nobody draws the bars of a chart like that.
  const isBlack = bars.every(({ shapes }) =>
    shapes.every(({ color }) => color && mostOf(color) < 110 && mostOf(color) - leastOf(color) < 12)
  );
  return parted.length > (isBlack ? 0.4 : 0.7) * (sorted.length - 1);
}

/** Whether the parts of the bars end where those of all the others do: the rows of a table. */
function endAlike(bars, end) {
  const ends = bars.map(({ shapes }) => new Set(shapes.map(({ box }) => Math.round(box[end]))));
  const all = ends.flatMap(own => [...own]);
  const shared = all.filter(at =>
    ends.every(own => own.has(at) || own.has(at - 1) || own.has(at + 1))
  );
  return shared.length > 0.7 * all.length;
}

/** Bars that touch in groups of two and more, one colour for each: the years of each kind. */
function standInGroups(bars, from, to, room) {
  const groups = [];
  for (const bar of [...bars].sort((a, b) => a.box[from] - b.box[from])) {
    const group = last(groups);
    if (group && bar.box[from] - last(group).box[to] <= room) group.push(bar);
    else groups.push([bar]);
  }
  const colours = group => group.map(({ shapes: [{ color }] }) => String(color)).join('|');
  const [first] = groups;
  return (
    groups.length > 2 &&
    first.length > 1 &&
    new Set(colours(first).split('|')).size === first.length &&
    groups.every(group => colours(group) === colours(first))
  );
}

/** Bars that stand on one line, equally wide and not equally long. */
function barChartsOf(parts, { glyphs, glyphsIn }, level) {
  const charts = [];
  const used = new Set();
  // Some producers draw everything twice.
  const seenAt = new Set();
  const single = parts.filter(({ box }) => {
    const key = box.map(Math.round).join();
    return !seenAt.has(key) && seenAt.add(key);
  });
  const rows = parts.length > 2 ? numberRowsOf(glyphs) : [];
  // `side`: where the bars start, `from` and `to`: across them.
  for (const [side, end, from, to] of [
    [1, 3, 0, 2],
    [0, 2, 1, 3]
  ]) {
    const areas = stacksOf(single, [side, end, from, to]);
    const sorted = areas
      .filter(shape => !shape.shapes.some(part => used.has(part)))
      .sort((a, b) => a.box[side] - b.box[side] || a.box[from] - b.box[from]);
    for (let at = 0; at < sorted.length; at += 1) {
      const [first] = [sorted[at]];
      if (used.has(first)) continue;
      const wide = first.box[to] - first.box[from];
      const bars = [];
      for (
        let next = at;
        next < sorted.length && near(sorted[next].box[side], first.box[side]);
        next += 1
      ) {
        const bar = sorted[next];
        if (!used.has(bar) && near(bar.box[to] - bar.box[from], wide, 0.08 * wide + 0.5))
          bars.push(bar);
      }
      const places = new Set(bars.map(({ box }) => Math.round(box[from] / 2)));
      // Where the parts of each bar end; parts that all end alike are cells.
      const lengths = new Set(
        bars.flatMap(({ shapes }) =>
          shapes.map(({ box }) => Math.round((box[end] - first.box[side]) / 2))
        )
      );
      const sides = bars.map(({ box }) => [box[from], box[to]]).sort((a, b) => a[0] - b[0]);
      const between = sides.slice(1).map(([start], index) => start - sides[index][1]);
      // Specks in the drawings of a whole page stand on one line by chance.
      if (mostOf(between) > Math.max(40 * wide, 60)) continue;
      const gaps = between.filter(gap => gap > 0.08 * wide);
      const isApart = gaps.length >= 0.6 * (sides.length - 1);
      if (!isApart && !standInGroups(bars, from, to, 0.08 * wide)) continue;
      if (places.size < 3 || lengths.size < 3 || wide < 3) continue;
      if (endAlike(bars, end)) continue;
      const box = around(bars.map(bar => bar.box));
      const isOn = ({ u0, u1, base, size }, area) =>
        isInside(area, (u0 + u1) / 2, base + 0.3 * size);
      const inside = glyphsIn(box);
      const words = inside.filter(glyph => bars.some(bar => isOn(glyph, bar.box))).length;
      const own = bars.flatMap(({ shapes }) => shapes);
      const pieces = own.length;
      if (words > 10 * pieces || inside.length > 25 * pieces) continue;
      if (standsInTable(box, bars, rows)) continue;
      if (side === 0 && standInRows(bars, box, level)) continue;
      // In and between the bars of a chart stand numbers, hardly any words.
      const named = inside.filter(glyph => !glyph.turn && /\p{L}/u.test(glyph.char));
      const loose = named.filter(glyph => !own.some(shape => isOn(glyph, shape.box)));
      if (loose.length > 45 || named.length > 60) continue;
      // Stacked parts and lighter bars behind belong to it.
      const known = new Set(own);
      const rest = parts.filter(shape => !known.has(shape) && shareInside(shape.box, box) > 0.7);
      for (const shape of [...bars, ...own, ...rest]) used.add(shape);
      // The lines behind the bars reach as far as the chart does.
      const lines = level.filter(
        ({ at, from: start, to: finish, shape }) =>
          shape &&
          at > box[1] - 0.05 * heightOf(box) &&
          at < box[3] + 0.6 * heightOf(box) &&
          start < box[0] + 3 &&
          finish > box[2] - 3 &&
          finish - start < 1.6 * widthOf(box)
      );
      // The next chart above has lines as well, but not in the same steps.
      lines.sort((a, b) => a.at - b.at);
      const step = mostOf([0, ...lines.slice(1, 4).map(({ at }, index) => at - lines[index].at)]);
      const stop = lines.findIndex(
        ({ at }, index) => index > 2 && at > box[3] && at - lines[index - 1].at > 1.4 * step
      );
      const shown = stop < 0 ? lines : lines.slice(0, stop);
      const behind = shown.length > 2 ? shown.map(({ shape }) => shape) : [];
      charts.push({
        box: around([...own, ...rest, ...behind].map(shape => shape.box)),
        shapes: [...own, ...rest, ...behind],
        isPicture: false,
        isChart: true
      });
    }
  }
  return charts;
}

/** Strokes and shapes of one size, side by side many times: a hatching or a pattern, not a picture. */
function patternsOf(shapes) {
  const patterns = new Set();
  let run = [];
  let step = null;
  const finish = () => {
    if (run.length >= 10) for (const shape of run) patterns.add(shape);
  };
  for (const shape of shapes) {
    const [width, height] = [widthOf(shape.box), heightOf(shape.box)];
    if (!isPath(shape) || width < 12 || height < 12) continue;
    const before = last(run);
    const next = before && [shape.box[0] - before.box[0], shape.box[1] - before.box[1]];
    const isAlike =
      before &&
      near(width, widthOf(before.box), 1) &&
      near(height, heightOf(before.box), 1) &&
      // Steps shorter than the strokes: they run beside each other.
      Math.abs(next[0]) < 0.7 * width &&
      Math.abs(next[1]) < 0.7 * height &&
      Math.abs(next[0]) + Math.abs(next[1]) > 0.5;
    if (isAlike && (!step || (near(next[0], step[0], 0.6) && near(next[1], step[1], 0.6)))) {
      run.push(shape);
      step = next;
      continue;
    }
    finish();
    run = [shape];
    step = null;
  }
  finish();
  return patterns;
}

/** Shapes a reader can see: nothing white on the white page. */
function withoutWhite(shapes, grounds) {
  return shapes.filter(shape => {
    if (shape.isShading || shape.isLine || shape.isFilled === false || !isWhite(shape.color)) {
      return true;
    }
    return grounds.some(
      ({ box, order }) => order < shape.order && shareInside(shape.box, box) > 0.6
    );
  });
}

/** Parts of a drawing left when what lies behind text is taken away; `lines`: boxes of the text. */
export function besideText(figure, lines) {
  const shapes = figure.shapes.filter(
    ({ box }) => !lines.some(line => shareInside(line, box) > 0.5)
  );
  // A drawing of many strokes can reach up to the last line above it, or down to the first below.
  const isSketch = (group, [l, b, r, t]) => {
    const on = lines.filter(line => shareInside(line, [l, b, r, t]) > 0.5);
    const room = 0.2 * (t - b);
    return (
      on.length === 1 &&
      on.every(line => line[1] > t - room || line[3] < b + room) &&
      group.filter(shape => !['rule', 'area'].includes(kindOf(shape))).length > 200
    );
  };
  const parts = clustersOf(shapes, 2)
    .map(group => ({ ...figure, shapes: group, box: around(group.map(({ box }) => box)) }))
    .filter(
      ({ box, shapes: group }) =>
        widthOf(box) > 30 &&
        heightOf(box) > 30 &&
        group.length > 3 &&
        (isSketch(group, box) || !lines.some(line => shareInside(line, box) > 0.5))
    );
  // A map with its title beside it on the same ground stays one drawing.
  const curves = figure.shapes.filter(
    shape => kindOf(shape) === 'drawing' && Math.max(widthOf(shape.box), heightOf(shape.box)) > 15
  );
  if (curves.length < 12) return parts;
  const box = around(curves.map(shape => shape.box));
  const kept = parts.reduce((sum, part) => sum + areaOf(part.box), 0);
  const own = figure.shapes.filter(shape => shareInside(shape.box, box) > 0.9);
  return kept > 0.3 * areaOf(box) ? parts : [{ ...figure, shapes: own, box }];
}

/** Whether an area is the ground of a text, not a box with a name in it. */
function holdsText(box, glyphsIn) {
  if (widthOf(box) < 60 || heightOf(box) < 20) return false;
  return glyphsIn(box).length > 60;
}

/** Rectangles, or several of them drawn at once. */
const isBoxes = ({ hasCurves, points, isLine, isPicture, isShading }) =>
  !hasCurves &&
  !isPicture &&
  !isShading &&
  (points === undefined || points <= 12 || (points % 5 === 0 && !isLine));

/** Whether words, and not only numbers as on the bars of a chart, stand in a box. */
function holdsWords(box, glyphsIn) {
  if (widthOf(box) < 20 || heightOf(box) < 5) return false;
  return glyphsIn(box).filter(({ char }) => /\p{L}/u.test(char)).length > 12;
}

/** Whether coloured rectangles and lines are the rows and columns below words. */
function isGroundOf(group, inside) {
  if (!group.every(isBoxes)) return false;
  // One short text in a small frame: a field somebody has printed.
  if (
    heightOf(around(group.map(({ box }) => box))) < 40 &&
    inside.length > 0 &&
    inside.length < 60
  ) {
    const [first] = inside;
    if (inside.every(({ base, size }) => Math.abs(base - first.base) < 0.3 * size)) return true;
  }
  return inside.filter(({ char }) => /\p{L}/u.test(char)).length > 40;
}

/** Whether shapes show something, or only stand behind or between text. */
function isDrawing(group, box, inside) {
  const odd = group.filter(shape => ['drawing', 'shading'].includes(kindOf(shape)));
  const bars = group.filter(shape => kindOf(shape) === 'area');
  const letters = inside.length;
  if (isGroundOf(group, inside)) return false;
  const text = inside.reduce((sum, { u0, u1, size }) => sum + (u1 - u0) * size, 0) / areaOf(box);
  if (odd.length) {
    // One round corner box around text is a box.
    const covering = odd.filter(shape => shareInside(box, shape.box) > 0.7).length;
    const rest = odd.length - covering;
    if (letters > 25 && rest < 3) return false;
    if (letters === 0 && group.length === 1 && Math.min(widthOf(box), heightOf(box)) < 20)
      return false;
    if (text > 0.3 && letters > 150) return false;
    return letters < 500 || rest > 30;
  }
  // Bars of a chart: many areas of different lengths that hold no text.
  const empty = bars.filter(
    ({ box: own }) =>
      !inside.some(({ u0, u1, base, size }) => isInside(own, (u0 + u1) / 2, base + 0.3 * size))
  );
  const lengths = new Set(
    empty.flatMap(({ box: own }) => [
      `w${Math.round(widthOf(own))}`,
      `h${Math.round(heightOf(own))}`
    ])
  );
  return empty.length >= 4 && lengths.size > empty.length * 0.8 && text < 0.25 && letters < 400;
}

const overlap = (a, b) =>
  Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
  Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

const join = (host, figure) => {
  host.hasDrawing ||= figure.hasDrawing || host.isPicture !== figure.isPicture;
  addTo(host.shapes, figure.shapes);
  host.box = around([host.box, figure.box]);
  host.isChart ||= figure.isChart;
  host.isRich ||= figure.isRich;
};

/**
 * The drawings in a group without the lines that run on far beyond them: one below the head of a
 * page that touches a coat of arms, one from a photo to the margin. With such a line the drawing
 * would reach over all the text beside it.
 */
function withoutLongRules(group, glyphsIn) {
  const isRule = shape => kindOf(shape) === 'rule';
  const rest = group.filter(shape => !isRule(shape));
  if (!rest.length || rest.length === group.length) return [group];
  const parts = clustersOf(rest, 4).map(own => around(own.map(({ box }) => box)));
  // Axes and help lines have many marks at them, or something as wide as they are. The coloured box
  // with the date of an event belongs to the lines beside it.
  const hasWords = shape => kindOf(shape) === 'area' && glyphsIn(shape.box).length > 3;
  if (parts.length > 3 || rest.some(hasWords)) return [group];
  const isLong = at => shape => {
    const [from, to] = [shape.box[at], shape.box[at + 2]];
    const covered = parts.reduce(
      (sum, box) => sum + Math.max(0, Math.min(to, box[at + 2]) - Math.max(from, box[at])),
      0
    );
    return isRule(shape) && to - from > 60 && covered < 0.35 * (to - from);
  };
  const [lying, standing] = [group.filter(isLong(0)), group.filter(isLong(1))];
  if (!lying.length === !standing.length) return [group];
  const places = [...lying, ...standing].map(({ box }) => box[lying.length ? 1 : 0]);
  if (new Set(places.map(Math.round)).size > 4) return [group];
  // Bars that each go from one help line to the next.
  const [first, end] = [leastOf(places), mostOf(places)];
  const isBar = box => {
    const [from, to] = lying.length ? [box[1], box[3]] : [box[0], box[2]];
    return end - first > 4 && from < first + 2 && to > end - 2;
  };
  if (parts.filter(isBar).length > 1) return [group];
  const long = new Set([...lying, ...standing]);
  return clustersOf(
    group.filter(shape => !long.has(shape)),
    4
  );
}

/** Letters that make a field one with text. */
const FEWEST_WRITTEN = 6;

/**
 * The drawings in a group without the lines of the fields around them, as the coat of arms in the
 * title block of a plan. Most fields hold text and no drawing.
 */
function withoutFields(all, glyphsIn, known) {
  const group = all.filter(shape => !known.has(shape));
  if (group.length < all.length)
    return clustersOf(group, 4).flatMap(own => withoutFields(own, glyphsIn, known));
  const isRule = shape => kindOf(shape) === 'rule';
  const box = around(group.map(shape => shape.box));
  const sides = [widthOf(box), heightOf(box)];
  const isLong = ({ box: own }) => widthOf(own) > 0.3 * sides[0] || heightOf(own) > 0.3 * sides[1];
  const lines = group.filter(shape => isRule(shape) && isLong(shape));
  if (lines.length < 4 || lines.length === group.length) return [group];
  const asRule = ({ box: [l, b, r, t] }) =>
    r - l > t - b
      ? { isLevel: true, at: (b + t) / 2, from: l, to: r }
      : { isLevel: false, at: (l + r) / 2, from: b, to: t };
  const [level, upright] = [true, false].map(isLevel =>
    mergedRules(lines.map(asRule).filter(rule => rule.isLevel === isLevel))
  );
  const cells = cellsOf({ level, upright, box })?.cells || [];
  const rest = group.filter(shape => !isRule(shape));
  const odd = rest.filter(shape => kindOf(shape) === 'drawing');
  if (odd.length < 4) return [group];
  const middles = rest.map(({ box: [l, b, r, t] }) => [(l + r) / 2, (b + t) / 2]);
  const isDrawnIn = cell => middles.some(([x, y]) => isInside(cell, x, y));
  const isWritten = cell =>
    glyphsIn(cell).filter(({ char }) => /\p{L}/u.test(char)).length >= FEWEST_WRITTEN;
  const written = cells.filter(cell => isWritten(cell.box));
  const free = written.filter(cell => !isDrawnIn(cell.box));
  if (free.length < 5 || free.length < 0.6 * written.length) return [group];
  for (const line of lines) known.add(line);
  return withoutFields(group, glyphsIn, known);
}

/** A drawing on a picture, a picture in a drawing, or pictures that lap over are one figure. */
function joinedFigures(figures) {
  let open = figures.sort((a, b) => areaOf(b.box) - areaOf(a.box));
  for (let round = 0; round < 4; round += 1) {
    const result = [];
    for (const figure of open) {
      const host = result.find(({ box, isPicture }) => {
        const shared = overlap(figure.box, box) / Math.max(1, areaOf(figure.box));
        if (shared < 0.05) return false;
        // A chart on a photo is a chart.
        return !(isPicture && figure.isChart);
      });
      if (host) join(host, figure);
      else result.push(figure);
    }
    if (result.length === open.length) break;
    open = result;
  }
  return open;
}

/** Coloured areas that touch a drawing belong to it: the second bar of a pie chart. */
function withNeighbours(figure, areas) {
  let isMore = true;
  const own = new Set(figure.shapes);
  const orders = figure.shapes.map(({ order }) => order);
  const [first, final] = [leastOf(orders), mostOf(orders)];
  while (isMore) {
    isMore = false;
    for (const shape of areas) {
      if (own.has(shape) || areaOf(shape.box) > 0.4 * areaOf(figure.box)) continue;
      // A pattern has no colour we know; drawn between the others it is a part.
      if (shape.isBlank && (shape.order < first || shape.order > final + 2)) continue;
      const [l, b, r, t] = figure.box;
      const { box } = shape;
      if (box[0] > r + 2 || box[2] < l - 2 || box[1] > t + 2 || box[3] < b - 2) continue;
      own.add(shape);
      figure.shapes.push(shape);
      figure.box = around([figure.box, box]);
      isMore = true;
    }
  }
}

/** Many small drawings on one map are one figure; the map itself lies behind the text. */
export function onOneGround(figures, grounds, glyphs) {
  let open = figures;
  for (const { box } of grounds) {
    const own = open.filter(
      figure =>
        !figure.isPicture &&
        !figure.isChart &&
        !figure.isDense &&
        shareInside(figure.box, box) > 0.8
    );
    if (own.length < 3) continue;
    // Arrows in the cells of a table have words between them.
    const whole = around(own.map(figure => figure.box));
    const between = glyphs.filter(
      ({ char, u0, base }) => /\p{L}/u.test(char) && isInside(whole, u0, base)
    ).length;
    const count = own.reduce((sum, { shapes }) => sum + shapes.length, 0);
    // So do the icons beside the entries of a programme, whatever they are drawn with.
    const covered = own.reduce((sum, { box: at }) => sum + areaOf(at), 0) / areaOf(whole);
    if (between > 40 && (count < 200 || covered < 0.05)) continue;
    const [host, ...rest] = own;
    for (const figure of rest) join(host, figure);
    host.isRich = true;
    open = open.filter(figure => !rest.includes(figure));
  }
  return open;
}

/** Pictures below something drawn later that hides them. */
function hiddenPictures(pictures, kept) {
  const hidden = new Set();
  if (!pictures.length || pictures.length * kept.length > 400000) return hidden;
  for (const picture of pictures) {
    const size = areaOf(picture.box);
    const isHidden = kept.some(shape => {
      if (shape.order <= picture.order || shape === picture) return false;
      if (shape.isPicture) {
        // The same place again: the later copy is the one that shows.
        return shape.box.every((value, at) => near(value, picture.box[at], 1));
      }
      // An area of the size of the picture can be a tint, a far larger one is a ground.
      return (
        shape.isFilled &&
        shape.color &&
        areaOf(shape.box) > 2 * size &&
        shareInside(picture.box, shape.box) > 0.97
      );
    });
    if (isHidden) hidden.add(picture);
  }
  return hidden;
}

/** Pictures on many pages at one place, too large for a logo, are the paper they are printed on. */
export function markGrounds(states) {
  const groups = [];
  for (const { parts, letters, glyphs } of states) {
    const { sheet, pictures } = parts;
    // A picture can be stored in stripes.
    for (const shapes of clustersOf(pictures, 1.2, { joins: isOnePicture })) {
      const box = around(shapes.map(shape => shape.box));
      const [width, height] = [widthOf(box), heightOf(box)];
      const isLarge =
        width * height > 0.2 * areaOf(sheet) ||
        width > 0.9 * widthOf(sheet) ||
        height > 0.9 * heightOf(sheet);
      const isSmall = Math.max(width, height) < 50;
      if (!isLarge && !isSmall) continue;
      // Without text on it, a picture over the page is what the page shows.
      if (width * height > 0.2 * areaOf(sheet) && letters < 100) continue;
      // Small ornaments come back at any place, but always in one size.
      const measure = isLarge ? box : [width, height];
      let group = groups.find(
        other =>
          other.isLarge === isLarge &&
          other.measure.every((value, at) => near(value, measure[at], isLarge ? 6 : 1.2))
      );
      if (!group) {
        group = { measure, isLarge, pages: new Set(), entries: [], written: 0 };
        groups.push(group);
      }
      group.pages.add(parts);
      const isOn = ({ isSpace, isRunning, turn, u0, base }) =>
        !isSpace && !isRunning && !turn && isInside(box, u0, base);
      const isBand = Math.min(width / widthOf(sheet), height / heightOf(sheet)) < 0.1;
      const usual = glyphs.filter(({ isSpace, isRunning }) => !isSpace && !isRunning).length;
      if (isBand || glyphs.filter(isOn).length > 0.5 * usual) group.written += 1;
      // A picture that lies on a larger one is no part of the ground.
      const isOnTop = own =>
        shapes.some(
          other => areaOf(other.box) > 2 * areaOf(own.box) && shareInside(own.box, other.box) > 0.9
        );
      addTo(
        group.entries,
        shapes.filter(shape => !isLarge || !isOnTop(shape)).map(shape => ({ parts, shape }))
      );
    }
  }
  for (const { pages, entries, isLarge, written } of groups) {
    if (pages.size < 3) continue;
    // Paper is written on. Photos and charts can stand at one place of many pages as well.
    if (isLarge && written < 0.5 * pages.size) continue;
    for (const { parts, shape } of entries) {
      parts.pictures = parts.pictures.filter(other => other !== shape);
      if (isLarge) parts.grounds.push(shape);
    }
  }
}
