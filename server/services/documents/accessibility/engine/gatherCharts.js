// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A drawn chart is one figure with its labels: the numbers at its axes, the
 * names of its bars, its legend. Without this a reader hears them as loose
 * words around a picture. The title, the caption and the source stay text.
 *
 * Works on the plan. The labels keep their letters in the file: they are moved
 * into the figure, and only short pieces are ever moved.
 *
 * @module services/documents/accessibility/engine/gatherCharts
 */

import { gathererOf } from './readingView.js';

const HEADING = /^H[1-6]?$/;
/** What names a drawing or says where it comes from. */
const ABOUT =
  /^\W*(?:Abb(?:ildung)?|Bild|Fig(?:ure)?|Grafik|Graphik|Karte|Diagramm|Tab(?:elle)?|Table|Chart|Schaubild|Übersicht|Quellen?|Source|Datenquelle|Datenbasis|Daten|Stand|Anmerkung(?:en)?|Hinweis|Note|Seite|Page|Kartengrundlage|Eigene|Entwurf)(?![\p{L}-])|©|https?:|www\./iu;
/** Numbers with what belongs to them: `12,5 %`, `2015/16`, `1.200 €`, `65+`. */
const NUMBER =
  /^[^\p{L}\d]{0,3}\d[\d\s.,:'’/%‰€$§°+<>=()\-–−*²³]*(?:\s?(?:%|‰|€|EUR|TEUR|Mio|Mrd|Tsd|km|ha|m|t|kg|h|Jahre|u|ä|bis|unter|und|mehr|älter|über|J)[.²³]?\)?){0,3}$/iu;
const SENTENCE_END = /\p{L}{2}\.$/u;
const SHORT_FORM =
  /(?:^|[\s(])(?:etc|usw|ggf|bzw|ca|inkl|zzgl|Nr|Mio|Mrd|Tsd|Str|EW|insg|sonst)\.$/iu;
const WORD = /\d[\d.,]*|\p{L}+/gu;
const LETTERS = /[\p{L}\p{N}]/gu;

/** Letters. */
const LONGEST_LABEL = 40;
/** A text beside a sign of the legend can be longer. */
const LONGEST_LEGEND = 90;
const MOST_WORDS = 6;
/** Points. What is smaller is a sign or a logo. */
const SMALLEST_SIDE = 45;
const SMALLEST_AREA = 5000;
/** Letters in a line of such names, and from one line to the next, in heights of its letters. */
const LONGEST_NAME = 25;
const LOOSE = 1.6;
const FEWEST_LABELS = 3;
/** Share of the cells of a table that is no table. */
const MOST_FILLED = 0.85;
/** Points between a chart and its legend. */
const LEGEND_GAP = 40;
/** Points between the pieces of one drawing. */
const PIECE_GAP = 8;
/** Points two pieces of the same height may differ. */
const SAME_EDGE = 10;
/** Of a figure beside a chart that is a piece of it. */
const PIECE_SHARE = 0.12;
/** How far labels may make a chart larger, as a share of its side. */
const GROWTH = 0.75;
/** Points it may always grow, and by its legend. */
const SMALLEST_ROOM = 60;
const LEGEND_ROOM = 220;

const widthOf = box => box[2] - box[0];
const heightOf = box => box[3] - box[1];
const areaOf = box => Math.max(0, widthOf(box)) * Math.max(0, heightOf(box));
const middleOf = (box, axis) => (box[axis] + box[axis + 2]) / 2;
const join = (a, b) => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[2], b[2]),
  Math.max(a[3], b[3])
];
const common = (a, b) =>
  areaOf([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
const within = (box, clip) => {
  const left = Math.min(Math.max(box[0], clip[0]), clip[2]);
  const bottom = Math.min(Math.max(box[1], clip[1]), clip[3]);
  return [
    left,
    bottom,
    Math.max(left, Math.min(box[2], clip[2])),
    Math.max(bottom, Math.min(box[3], clip[3]))
  ];
};
const shareIn = (inner, outer) => common(inner, outer) / Math.max(areaOf(inner), 0.01);
/** How far apart two boxes are, across and up. */
const gapsOf = (a, b) => [
  Math.max(0, a[0] - b[2], b[0] - a[2]),
  Math.max(0, a[1] - b[3], b[1] - a[3])
];
/** Whether the middle of a box is between the edges of the other one. */
const isBeside = (box, other, axis, room = 0) =>
  middleOf(box, axis) > other[axis] - room && middleOf(box, axis) < other[axis + 2] + room;

const contentOf = node => [...(node.content || []), ...(node.children || []).flatMap(contentOf)];
const cellsOf = node =>
  node.role === 'TD' || node.role === 'TH' ? [node] : (node.children || []).flatMap(cellsOf);

/**
 * The bars, curves and pieces among the shapes of a figure. Lines and grounds of a table are not:
 * its stripes are all equally wide, and as wide as the table.
 */
function drawnParts(shapes, core) {
  const solid = shapes.filter(
    ({ box, isPicture }) => !isPicture && Math.min(widthOf(box), heightOf(box)) >= 1.5
  );
  const isCurved = ({ hasCurves, points = 0, rects }) => hasCurves || (points > 6 && !rects);
  const curved = solid.filter(isCurved).map(({ box }) => box);
  const plain = solid
    .filter(shape => !isCurved(shape))
    .flatMap(({ rects, box }) => rects || [box])
    .filter(box => areaOf(box) < 0.8 * areaOf(core));
  const widths = new Set(plain.map(box => Math.round(widthOf(box) / 2)));
  const bars = plain.filter(
    box => widths.size >= FEWEST_LABELS || widthOf(box) < 0.8 * widthOf(core)
  );
  return { drawn: [...curved, ...bars], signs: curved.length * FEWEST_LABELS + bars.length };
}

/** The letters and the place of every node of a page. */
class Page {
  constructor({ characters, shapes, pageBox }, index, gather) {
    this.gather = gather;
    this.index = index;
    this.area = areaOf(pageBox);
    this.letters = new Map();
    for (const letter of characters) {
      if (!this.letters.has(letter.text.key)) this.letters.set(letter.text.key, []);
      this.letters.get(letter.text.key).push(letter);
    }
    this.shapes = shapes.map(shape => ({
      ...shape,
      box: shape.clip ? within(shape.box, shape.clip) : shape.box
    }));
    this.signs = this.shapes.filter(isSign);
  }

  textOf(node) {
    return node.text || this.gather(node).text;
  }

  lettersOf(node) {
    return contentOf(node).flatMap(({ keys = [], from = 0, to = Infinity }) =>
      keys.flatMap(key => (this.letters.get(key) || []).slice(from, to))
    );
  }

  /** How many shapes that are no lines of a table begin in a box. */
  drawnIn([left, bottom, right, top]) {
    return this.shapes.filter(({ box, isPicture }) => {
      const [x, y] = [middleOf(box, 0), middleOf(box, 1)];
      const isInside = x > left && x < right && y > bottom && y < top;
      return isInside && !isPicture && Math.min(widthOf(box), heightOf(box)) > 1.5;
    }).length;
  }

  /** What a figure draws, and what that covers: its own box can be wider. */
  drawnBy(node) {
    const keys = new Set(contentOf(node).flatMap(({ keys: own = [] }) => own));
    const shapes = this.shapes.filter(({ key }) => keys.has(key));
    const letters = this.lettersOf(node).map(({ box }) => box);
    const boxes = [...shapes.map(({ box }) => box), ...letters];
    const core = shapes.length ? boxes.reduce(join) : node.box;
    const { drawn, signs } = drawnParts(shapes, core);
    return { core, letters, drawn: node.isPicture ? [core] : drawn, signs };
  }

  /** A node as this module looks at it. */
  look(node) {
    const letters = this.lettersOf(node).filter(({ code }) => code > 32);
    if (!letters.length) return null;
    const box = letters.map(letter => letter.box).reduce(join);
    const [{ text }] = letters;
    const size = text.fontSize * Math.hypot(text.matrix[2], text.matrix[3]) || 1;
    return {
      node,
      box,
      size,
      letters,
      count: letters.length,
      isTurned: Math.abs(text.matrix[1]) > 0.2 * Math.abs(text.matrix[0])
    };
  }
}

function kindOf(text) {
  const count = (text.match(LETTERS) || []).length;
  if (!text || ABOUT.test(text)) return null;
  if (NUMBER.test(text)) return 'number';
  if (count <= 2) return 'code';
  const words = text.split(/\s+/);
  // Numbers of an axis that came out as one line.
  if (words.length > 1 && words.every(word => NUMBER.test(word))) return 'number';
  // The end of a sentence, and what says that something follows.
  if (/[:;!?]$|\p{L}{3}\.\s\p{Lu}/u.test(text)) return null;
  if (words.length > 3 && SENTENCE_END.test(text) && !SHORT_FORM.test(text)) return null;
  // An entry of a list, or the second half of a word.
  if (
    /^(?:[^\p{L}\p{N}\s]{1,3}\s|[-\u00AD]\p{Ll}|[.•▪■●:]+)/u.test(text) &&
    !/^[=+Ø<>]/u.test(text)
  )
    return null;
  if (count <= LONGEST_LABEL && words.length <= MOST_WORDS) return 'name';
  return count <= LONGEST_LEGEND ? 'long' : null;
}

/** Signs of a legend: small and of different looks. */
const isSign = ({ box, isPicture }) =>
  !isPicture && widthOf(box) <= 36 && heightOf(box) <= 16 && widthOf(box) + heightOf(box) > 3;

/** The sign of the legend right before a text. */
const signOf = ({ box, size }, signs) =>
  signs.find(
    sign =>
      sign.box[2] <= box[0] + 2 &&
      box[0] - sign.box[2] < 1.6 * size &&
      sign.box[3] > box[1] &&
      sign.box[1] < box[3] &&
      Math.abs(middleOf(sign.box, 1) - (box[3] - 0.5 * size)) < 0.8 * size
  );

/** The signs before a text or before the entries of a list. */
const signsAt = (node, seen, page) =>
  (node.role === 'L' ? (node.children || []).map(entry => page.look(entry)) : [seen])
    .map(part => part && signOf(part, page.signs))
    .filter(Boolean);

/** A sign belongs to a legend when others in its row or column look different. A bullet does not. */
const isLegend = (own, { signs }) =>
  own.some(({ box, ...look }) =>
    signs.some(
      other =>
        isDifferent(other, look) &&
        Math.abs(widthOf(other.box) - widthOf(box)) < 2 &&
        Math.abs(heightOf(other.box) - heightOf(box)) < 2 &&
        (Math.abs(other.box[0] - box[0]) < 3 || Math.abs(other.box[1] - box[1]) < 3) &&
        Math.max(...gapsOf(other.box, box)) < 5 * LEGEND_GAP
    )
  );

/** The entries of a legend stand beside several charts at times: each one is looked at alone. */
const partsOf = (node, page) =>
  node.role === 'L' && signsAt(node, null, page).length >= 0.5 * (node.children || []).length
    ? node.children
    : [node];

/** Nodes that can be labels of a chart, each with its text and its place. */
function candidatesOf(nodes, page) {
  const isOdd = ({ annotation, page: at }) => annotation !== undefined || at !== page.index;
  const found = [];
  for (const node of nodes.flatMap(each => partsOf(each, page))) {
    const { role } = node;
    const isHeading = HEADING.test(role);
    if (!isHeading && !['P', 'L', 'LI', 'Table'].includes(role)) continue;
    const seen = contentOf(node).some(isOdd) ? null : page.look(node);
    if (!seen) continue;
    const text = page.textOf(node);
    const isMany = role === 'L' || role === 'Table';
    const kind = isMany ? kindOfMany(node, page) : kindOfText(seen, text, role);
    if (!kind || (isHeading && kind !== 'number' && kind !== 'code')) continue;
    const signs = role === 'Table' ? [] : signsAt(node, seen, page);
    found.push({
      ...seen,
      text,
      kind,
      sign: signs[0],
      reach: [seen.box, ...signs.map(({ box }) => box)].reduce(join),
      isLegend: isLegend(signs, page),
      isDrawnOver: page.drawnIn(seen.box) >= FEWEST_LABELS
    });
  }
  return found;
}

/** Names of bars that came out as one text: short lines, further apart than those of a text. */
function isColumn({ letters, size, isTurned }) {
  if (isTurned) return false;
  const lines = [];
  for (const { y } of letters) {
    if (!lines.length || Math.abs(lines.at(-1) - y) > 0.5 * size) lines.push(y);
  }
  const steps = lines.slice(1).map((y, at) => lines[at] - y);
  return (
    steps.length > 1 &&
    steps.every(step => step > LOOSE * size) &&
    letters.length <= LONGEST_NAME * lines.length
  );
}

function kindOfText(seen, text, role) {
  const kind = kindOf(text);
  const isNames = kind === null || kind === 'name' || kind === 'long';
  return isNames && role === 'P' && !ABOUT.test(text) && isColumn(seen) ? 'column' : kind;
}

const rowsOf = node => (node.role === 'TR' ? [node] : (node.children || []).flatMap(rowsOf));

/** A real table has a value in most of its cells. Names of points in a chart leave most of them empty. */
function isFull(node, page) {
  const cells = cellsOf(node);
  const filled = cells.filter(cell => contentOf(cell).length && page.textOf(cell)).length;
  return rowsOf(node).length > 2 && filled > MOST_FILLED * cells.length;
}

/** A list or a table that is nothing but labels. */
function kindOfMany(node, page) {
  if (node.role === 'Table' && isFull(node, page)) return null;
  const parts = node.role === 'Table' ? cellsOf(node) : node.children || [];
  const texts = parts.map(part => page.textOf(part)).filter(Boolean);
  const kinds = texts.map(kindOf);
  if (!texts.length || kinds.includes(null) || kinds.includes('long')) return null;
  return node.role === 'Table' ? 'table' : 'name';
}

/** Whether bars, curves, pieces or other labels are close to a label that stands inside the box of a chart. */
const isAtDrawing = ({ box, size }, { drawn, letters, labels }) =>
  drawn.some(shape => Math.max(...gapsOf(box, shape)) < 4 * size) ||
  letters.some(letter => Math.max(...gapsOf(box, letter)) < 0.6 * size) ||
  labels.some(label => Math.max(...gapsOf(box, label.box)) < size);

/** Whether a label stands at the chart as only its labels do. */
function belongs(label, chart, labels) {
  const { box, reach, size, kind, sign } = label;
  if (kind === 'table') return shareIn(box, chart.box) > 0.6 && label.isDrawnOver;
  if (
    shareIn(box, chart.box) > 0.5 &&
    kind !== 'column' &&
    (kind !== 'long' || sign) &&
    isAtDrawing(label, chart)
  )
    return true;
  const [across, up] = gapsOf(reach, chart.box);
  const isAtSide = up === 0 || isBeside(box, chart.box, 1, size);
  const isBelow = across === 0 || isBeside(box, chart.box, 0, size);
  const isNear = Math.hypot(across, up) < 2.2 * size;
  if (kind === 'number' || kind === 'code' || label.isTurned) {
    if (isNear && (isAtSide || isBelow)) return true;
  }
  if (kind === 'column') {
    const isLevel = box[1] > chart.box[1] - size && box[3] < chart.box[3] + size;
    return isLevel && isNear && (across > 0 || isAtDrawing(label, chart));
  }
  if (label.isLegend && Math.max(across, up) < LEGEND_GAP && (isAtSide || isBelow)) return true;
  // Names of bars stand in a row or in a column with others.
  if (!isNear) return false;
  const inRow = labels.filter(
    other =>
      other !== label &&
      Math.abs(other.box[3] - box[3]) < 0.5 * size &&
      Math.abs(other.size - size) < 0.15 * size &&
      isBeside(other.box, chart.box, 0, size)
  );
  if (across === 0 && up > 0) return inRow.length >= 2;
  const inColumn = labels.filter(
    other =>
      other !== label &&
      Math.abs(other.size - size) < 0.15 * size &&
      (Math.abs(other.reach[0] - reach[0]) < size || Math.abs(other.box[2] - box[2]) < size) &&
      isBeside(other.box, chart.box, 1, size)
  );
  const isNext = inColumn.some(other => chart.labels.includes(other));
  if (across === 0 && !isNext && !isAtDrawing(label, chart)) return false;
  // Lines of a text go on with small letters.
  const flowing = [label, ...inColumn].filter(({ text }) => /^\p{Ll}/u.test(text)).length;
  return up === 0 && inColumn.length >= 3 && flowing < Math.max(2, 0.3 * inColumn.length);
}

const isDifferent = (a, b) =>
  String(a.color) !== String(b.color) ||
  String(a.lineColor) !== String(b.lineColor) ||
  a.points !== b.points;

/** A chart grows by its labels, but not over half the page. */
function grow(chart, { reach, isLegend: isWide }) {
  const next = join(chart.box, reach);
  const least = isWide ? LEGEND_ROOM : SMALLEST_ROOM;
  const room = axis => Math.max(least, GROWTH * (chart.core[axis + 2] - chart.core[axis]));
  for (const axis of [0, 1]) {
    if (chart.core[axis] - next[axis] > room(axis)) return false;
    if (next[axis + 2] - chart.core[axis + 2] > room(axis)) return false;
  }
  chart.box = next;
  return true;
}

function takeLabels(chart, labels, isFree) {
  let isMore = true;
  while (isMore) {
    isMore = false;
    for (const label of labels) {
      if (chart.labels.includes(label) || !isFree(label)) continue;
      if (!belongs(label, chart, labels) || !grow(chart, label)) continue;
      chart.labels.push(label);
      isMore = true;
    }
  }
}

const isPiece = (piece, chart) => {
  const [across, up] = gapsOf(piece.box, chart.box);
  if (shareIn(piece.box, chart.box) > 0.6)
    return !piece.node.isPicture || areaOf(piece.box) < 0.5 * areaOf(chart.box);
  // Two halves with one scale between them, such as men and women of all ages.
  const isHalf = [0, 1].some(
    axis =>
      gapsOf(piece.core, chart.core)[1 - axis] === 0 &&
      Math.max(across, up) === 0 &&
      Math.abs(piece.core[axis] - chart.core[axis]) < SAME_EDGE &&
      Math.abs(piece.core[axis + 2] - chart.core[axis + 2]) < SAME_EDGE
  );
  if (isHalf) return !piece.node.isPicture && !chart.node.isPicture;
  if (areaOf(piece.box) > PIECE_SHARE * areaOf(chart.core)) return false;
  return (
    !piece.node.isPicture &&
    Math.max(across, up) < PIECE_GAP &&
    (isBeside(piece.box, chart.box, 0) || isBeside(piece.box, chart.box, 1))
  );
};

function chartsOf(nodes, page) {
  const figures = nodes
    .filter(
      node =>
        node.role === 'Figure' &&
        node.box &&
        !node.children?.length &&
        contentOf(node).every(({ page: at }) => at === page.index)
    )
    .map(node => {
      const { core, ...rest } = page.drawnBy(node);
      return { node, box: core, core, ...rest, labels: [], pieces: [] };
    })
    .sort((a, b) => areaOf(b.box) - areaOf(a.box));
  const labels = candidatesOf(nodes, page);
  const known = new Set(labels.map(({ node }) => node));
  const running = nodes
    .flatMap(node => partsOf(node, page))
    .filter(node => node.role !== 'Figure' && !known.has(node))
    .map(node => page.look(node))
    .filter(Boolean);
  const taken = new Set();
  const isFree = ({ node }) => !taken.has(node);
  const charts = [];
  for (const figure of figures) {
    if (taken.has(figure.node)) continue;
    if (Math.min(widthOf(figure.box), heightOf(figure.box)) < SMALLEST_SIDE) continue;
    if (areaOf(figure.box) < SMALLEST_AREA) continue;
    // A ground or a frame behind the text of the page.
    const over = running.filter(({ box }) => shareIn(box, figure.box) > 0.5);
    const covered = over.reduce((sum, { count, size }) => sum + 0.5 * count * size ** 2, 0);
    const isWide = areaOf(figure.box) > 0.4 * page.area;
    if (covered > (isWide ? 0.01 : 0.12) * areaOf(figure.box)) continue;
    if (!figure.node.isPicture && figure.signs < FEWEST_LABELS) continue;
    const others = figures.filter(other => other !== figure && isFree(other));
    // A label goes to the chart it is closest to.
    const own = labels.filter(
      label =>
        isFree(label) &&
        !others.some(
          other =>
            areaOf(other.box) > SMALLEST_AREA &&
            Math.hypot(...gapsOf(label.reach, other.box)) <
              Math.hypot(...gapsOf(label.reach, figure.box)) - 0.5
        )
    );
    takeLabels(figure, own, isFree);
    const inside = (page.textOf(figure.node).match(WORD) || []).length;
    const numbers = figure.labels.filter(({ kind }) => kind === 'number').length;
    const isChart = figure.node.isPicture
      ? numbers >= FEWEST_LABELS
      : inside + figure.labels.length >= FEWEST_LABELS;
    if (!isChart) continue;
    for (const other of others) {
      if (!isPiece(other, figure)) continue;
      figure.pieces.push(other);
      figure.box = join(figure.box, other.box);
      taken.add(other.node);
    }
    takeLabels(figure, own, isFree);
    for (const { node } of figure.labels) taken.add(node);
    if (figure.labels.length || figure.pieces.length) charts.push(figure);
  }
  return charts;
}

/** Behind the picture of a scan the letters are not drawn, and their places are not exact. */
const isScan = ({ characters }) =>
  characters.filter(({ text }) => text.isInvisible).length > 0.5 * characters.length;

const round = value => Math.round(value * 100) / 100;

/** The figure takes the letters and shapes of what belongs to it. */
function merge({ node, box, labels, pieces }, page) {
  const parts = [...pieces.map(piece => piece.node), ...labels.map(label => label.node)];
  node.content = [node, ...parts].flatMap(contentOf);
  node.box = box.map(round);
  const alt = [node, ...pieces.map(piece => piece.node)].map(part => part.alt).filter(Boolean);
  if (alt.length) node.alt = alt.join(' ');
  const { text } = page.gather({ content: node.content });
  if (text) node.text = text;
  return parts;
}

/**
 * @param {Object} plan - Is changed: labels of charts move into their figures.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {{ charts: number, labels: number, pieces: number }}
 */
export function gatherCharts(plan, pages) {
  let gather = null;
  const gone = new Set();
  const stats = { charts: 0, labels: 0, pieces: 0 };
  const byPage = new Map();
  for (const node of plan.children) {
    const at = contentOf(node)[0]?.page;
    if (at === undefined) continue;
    if (!byPage.has(at)) byPage.set(at, []);
    byPage.get(at).push(node);
  }
  for (const [index, nodes] of byPage) {
    if (!pages[index] || isScan(pages[index])) continue;
    if (!nodes.some(({ role }) => role === 'Figure')) continue;
    gather ??= gathererOf(pages);
    const page = new Page(pages[index], index, gather);
    for (const chart of chartsOf(nodes, page)) {
      merge(chart, page).forEach(node => gone.add(node));
      stats.charts += 1;
      stats.labels += chart.labels.length;
      stats.pieces += chart.pieces.length;
    }
  }
  if (gone.size) {
    plan.children = plan.children.filter(node => {
      if (node.role === 'L') node.children = node.children.filter(entry => !gone.has(entry));
      return !gone.has(node) && (node.role !== 'L' || node.children.length);
    });
  }
  return stats;
}
