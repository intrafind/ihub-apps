// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the file itself says about a drawing: its title, its legend, and each of
 * its labels with its place and, where that is certain, the name of the bar it
 * stands on. A model that describes a chart gets this, and its answer is
 * compared with it.
 *
 * @module services/documents/accessibility/engine/chartFacts
 */
import { isSolid } from './drawnBars.js';
import { isSign, signOf } from './gatherCharts.js';

/** `12,5 %`, `112,4 Mio. Euro`. */
const NUMBER =
  /^[^\p{L}\d]{0,3}\d[\d\s.,’']*\s?(?:(?:Tsd|Mio|Mill|Mrd)\.?)?\s?(?:%|‰|€|°|Euro|EUR|Prozent|km|ha|m²)?$/u;
const YEAR = /^(?:19|20)\d\d$/;
/** Names a bar and is no value. */
const DATE = /^\d{1,2}\.\s?\d{1,2}\.\s?(?:\d{2}|\d{4})?$/;
const HEADING = /^(?:H[1-6]?|Caption)$/;
const NAMES_FIGURE =
  /^\W*(?:Abb|Bild|Fig|Grafik|Graphik|Karte|Diagramm|Chart|Schaubild|Übersicht)\p{L}*\.?\s*\d/iu;
const NAMES_SOURCE = /^\W*(?:Quelle|Source|Grafik|Foto|Stand|©|Daten|Karten)/iu;
/** Letters of a text that is about more than one picture. */
const LONG_TEXT = 200;
/** Points between a title and its picture. */
const TITLE_GAP = 90;
const SMALLEST_AREA = 5000;
/** Heights of a letter between a number and its bar. */
const AT_BAR = 1.3;
/** Points. */
const LARGEST_POINT = 14;
/** Numbers on one axis. More in one line are those of a map. */
const FEWEST_ON_AXIS = 4;
const MOST_ON_AXIS = 60;
/** Labels a model gets of a drawing. A map can have thousands. */
const MOST_LABELS = 250;

const widthOf = box => box[2] - box[0];
const heightOf = box => box[3] - box[1];
const middleOf = (box, axis) => (box[axis] + box[axis + 2]) / 2;
const join = (a, b) => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[2], b[2]),
  Math.max(a[3], b[3])
];
const gapOf = (a, b) =>
  Math.hypot(Math.max(0, a[0] - b[2], b[0] - a[2]), Math.max(0, a[1] - b[3], b[1] - a[3]));

const contentOf = node => [...(node.content || []), ...(node.children || []).flatMap(contentOf)];
const pageOf = node => contentOf(node)[0]?.page;

const charOf = ({ code, says }) =>
  says ?? (code === 2 ? '-' : code >= 32 ? String.fromCodePoint(code) : ' ');

/** The letters of a drawing as the labels a reader sees: words on one line, close to each other. */
function labelsOf(letters) {
  const labels = [];
  let last = null;
  for (const letter of letters) {
    const char = charOf(letter);
    if (!char.trim()) {
      if (last) last.isSpaced = true;
      continue;
    }
    const { fontSize, matrix } = letter.text;
    const size = fontSize * Math.hypot(matrix[2], matrix[3]) || 1;
    const length = Math.hypot(matrix[0], matrix[1]) || 1;
    const [cos, sin] = [matrix[0] / length, matrix[1] / length];
    let gap = Infinity;
    if (last) {
      const { box } = last.letter;
      const [dx, dy] = [letter.x - last.letter.x, letter.y - last.letter.y];
      const width = Math.abs(cos) * widthOf(box) + Math.abs(sin) * heightOf(box);
      const isOnLine = Math.abs(dy * cos - dx * sin) < 0.4 * size;
      const along = dx * cos + dy * sin;
      if (isOnLine && along > -0.2 * size) gap = along - width;
    }
    if (gap < 0.8 * size) {
      last.text += (last.isSpaced || gap > 0.2 * size ? ' ' : '') + char;
      last.box = join(last.box, letter.box);
      last.letter = letter;
      last.isSpaced = false;
    } else {
      last = { text: char, box: [...letter.box], size, letter, isSpaced: false };
      labels.push(last);
    }
  }
  return labels.map(({ text, box, size }) => ({
    text,
    box,
    size,
    isNumber: NUMBER.test(text) && !DATE.test(text)
  }));
}

/** Letters with a shadow are there twice. Equal numbers of two bars stand further apart. */
const withoutShadows = labels =>
  labels.filter(
    ({ text, box, size }, at) =>
      !labels
        .slice(0, at)
        .some(
          other =>
            other.text === text &&
            Math.abs(other.box[0] - box[0]) < 0.5 * size &&
            Math.abs(other.box[1] - box[1]) < 0.5 * size
        )
  );

/** What a label says as a number, or NaN. A point or a space can stand between thousands. */
export function valueOf(text) {
  const plain = text.replace(/[−–—]\s?(?=\d)/g, '-').replace(/(?<=\d)[\s’'](?=\d{3}(?!\d))/g, '');
  const [found] = plain.match(/-?\d[\d.,]*\d|-?\d/) || [];
  if (!found) return NaN;
  const isThousands = /^-?\d{1,3}(?:[.,]\d{3})+$/.test(found) && !/^-?0[.,]/.test(found);
  if (isThousands) return Number(found.replace(/[.,]/g, ''));
  const last = Math.max(found.lastIndexOf(','), found.lastIndexOf('.'));
  if (last < 0) return Number(found);
  return Number(`${found.slice(0, last).replace(/[.,]/g, '')}.${found.slice(last + 1)}`);
}

/**
 * The numbers of a line that count evenly at even distances. A value can stand among them, and an
 * axis can begin with a break: `0`, `92`, `94`, `96`.
 */
function evenNumbers(line, axis) {
  const points = line.map(label => ({
    label,
    at: middleOf(label.box, axis),
    value: valueOf(label.text)
  }));
  let best = [];
  points.forEach((first, index) => {
    for (const second of points.slice(index + 1, index + 4)) {
      const [room, step] = [second.at - first.at, second.value - first.value];
      if (!step || room < 0.5 * first.label.size) continue;
      const found = points.filter(({ label, at, value }) => {
        const count = Math.round((at - first.at) / room);
        return (
          Math.abs(at - first.at - count * room) < 0.3 * label.size &&
          Math.abs(value - first.value - count * step) < 1e-6 * Math.abs(step)
        );
      });
      if (found.length > best.length) best = found;
    }
  });
  const isAxis =
    best.length >= FEWEST_ON_AXIS || (best.length === 3 && best.some(({ value }) => value === 0));
  return isAxis ? best.map(({ label }) => label) : [];
}

/** Marks the numbers of an axis: in one column or row, at the same distance, and counting evenly. */
function markAxes(labels) {
  const numbers = labels.filter(({ isNumber }) => isNumber);
  for (const axis of [0, 1]) {
    const across = 1 - axis;
    const placesOf = ({ box }) => [box[across], box[across + 2], middleOf(box, across)];
    for (const first of numbers) {
      if (first.isAxis) continue;
      const places = placesOf(first);
      const line = numbers
        .filter(label =>
          placesOf(label).some((place, at) => Math.abs(place - places[at]) < 0.15 * label.size)
        )
        .sort((a, b) => middleOf(a.box, axis) - middleOf(b.box, axis));
      if (line.length > MOST_ON_AXIS) continue;
      for (const label of evenNumbers(line, axis)) label.isAxis = true;
    }
  }
}

/** The names of the legend by the color of their sign. A color with two names says nothing. */
function legendOf(labels, shapes) {
  const signs = shapes.filter(isSign);
  const names = new Map();
  const used = new Set();
  for (const label of labels) {
    if (label.isNumber) continue;
    const sign = signOf(label, signs);
    if (!sign) continue;
    const color = String(sign.isFilled === false ? sign.lineColor : sign.color);
    names.set(color, names.has(color) ? null : { label, color });
    used.add(sign);
  }
  const legend = [...names.values()].filter(Boolean);
  if (legend.length < 2) return { names: new Map(), used: new Set() };
  for (const { label } of legend) label.isLegend = true;
  return { names: new Map(legend.map(({ label, color }) => [color, label.text])), used };
}

/** The points on a curve are small and all alike; bars are not. */
function withoutPoints(bars) {
  const sizeOf = ({ box }) => `${Math.round(widthOf(box))}/${Math.round(heightOf(box))}`;
  const counts = new Map();
  for (const bar of bars) counts.set(sizeOf(bar), (counts.get(sizeOf(bar)) || 0) + 1);
  return bars.filter(
    bar =>
      Math.max(widthOf(bar.box), heightOf(bar.box)) > LARGEST_POINT || counts.get(sizeOf(bar)) < 3
  );
}

/** Bars are equally wide. Upright ones differ in height; those that lie, in width. */
function isUprightIn(bars) {
  const sizes = side => new Set(bars.map(({ box }) => Math.round(side(box)))).size;
  return sizes(widthOf) <= sizes(heightOf);
}

/** The bar a number stands in, or at the end of. */
function barAt({ box, size }, bars, isUpright) {
  const [x, y] = [middleOf(box, 0), middleOf(box, 1)];
  const isIn = bar => x > bar[0] && x < bar[2] && y > bar[1] && y < bar[3];
  // What is drawn last lies on top.
  const inside = bars.findLast(bar => isIn(bar.box));
  if (inside) return { bar: inside };
  const [along, across] = isUpright ? [1, 0] : [0, 1];
  const beside = bars
    .filter(
      bar =>
        middleOf(box, across) > bar.box[across] - 1 &&
        middleOf(box, across) < bar.box[across + 2] + 1
    )
    .map(bar => ({
      bar,
      gap: Math.max(box[along] - bar.box[along + 2], bar.box[along] - box[along + 2])
    }))
    .filter(({ gap }) => gap > -0.5 * size && gap < AT_BAR * size)
    .sort((a, b) => a.gap - b.gap);
  if (!beside.length || (beside[1] && beside[1].gap - beside[0].gap < 0.2 * size)) return null;
  const [{ bar }] = beside;
  // Over a pile of bars stands their sum.
  const isPiled = bars.some(
    other =>
      other !== bar &&
      Math.abs(middleOf(other.box, across) - middleOf(bar.box, across)) < 1 &&
      Math.min(
        Math.abs(other.box[along] - bar.box[along + 2]),
        Math.abs(other.box[along + 2] - bar.box[along])
      ) < 1.5
  );
  return { bar, isSum: isPiled };
}

/** Names that stand in one row below or above the bars, or in one column beside them. */
function categoriesOf(labels, bars, isUpright) {
  if (bars.length < 3) return null;
  const area = bars.map(({ box }) => box).reduce(join);
  const axis = isUpright ? 0 : 1;
  const isName = ({ text, isNumber, isLegend }) => !isLegend && (!isNumber || YEAR.test(text));
  const outside = labels.filter(
    label =>
      isName(label) &&
      (isUpright
        ? label.box[3] < area[1] + label.size
        : label.box[2] < area[0] + label.size || label.box[0] > area[2] - label.size)
  );
  const rows = outside
    .map(label =>
      outside.filter(other =>
        isUpright
          ? Math.abs(other.box[3] - label.box[3]) < 0.4 * label.size
          : Math.abs(other.box[2] - label.box[2]) < 0.6 * label.size
      )
    )
    .filter(row => row.length > 1);
  if (!rows.length) return null;
  // Names lie across all bars; those of a legend rarely do, and stand further away.
  const spread = row =>
    Math.max(...row.map(({ box }) => middleOf(box, axis))) -
    Math.min(...row.map(({ box }) => middleOf(box, axis)));
  const wide = rows.filter(row => spread(row) > 0.5 * (area[axis + 2] - area[axis]));
  const distance = row => gapOf(row[0].box, area);
  const [row] = wide.sort((a, b) => distance(a) - distance(b));
  if (!row) return null;
  // `...9` stands among the names `10-19` and `20-29`. The name of the axis stands before the first bar.
  const isInRow = ({ box, size, isLegend }) =>
    !isLegend &&
    middleOf(box, axis) > area[axis] &&
    middleOf(box, axis) < area[axis + 2] &&
    (isUpright ? Math.abs(box[3] - row[0].box[3]) : Math.abs(box[2] - row[0].box[2])) < 0.4 * size;
  return { axis, row: [...new Set([...row, ...labels])].filter(isInRow) };
}

function categoryAt(bar, { axis, row }) {
  const at = middleOf(bar, axis);
  const [first, second] = row
    .map(label => ({ label, gap: Math.abs(middleOf(label.box, axis) - at) }))
    .sort((a, b) => a.gap - b.gap);
  return second && first.gap < 0.6 * second.gap ? first.label : null;
}

/** Percent of the picture, from its left and its top. */
const placeIn = (box, [left, bottom, right, top]) => [
  Math.round((100 * (middleOf(box, 0) - left)) / Math.max(1, right - left)),
  Math.round((100 * (top - middleOf(box, 1))) / Math.max(1, top - bottom))
];

function factsOfOne(figure, { characters, shapes }) {
  const keys = new Set(contentOf(figure).flatMap(({ keys: own = [] }) => own));
  const byKey = new Map();
  for (const letter of characters) {
    const { key } = letter.text;
    if (!keys.has(key)) continue;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(letter);
  }
  // Only a part of a text can belong to a figure.
  const letters = contentOf(figure).flatMap(({ keys: own = [], from = 0, to = Infinity }) =>
    own.flatMap(key => (byKey.get(key) || []).slice(from, to))
  );
  const labels = withoutShadows(labelsOf(letters));
  if (!labels.length) return { labels };
  const near = shapes.filter(({ box }) => gapOf(box, figure.box) < 1);
  const { names, used } = legendOf(labels, near);
  const largest = 0.6 * widthOf(figure.box) * heightOf(figure.box);
  const drawn = shapes
    .filter(
      shape =>
        keys.has(shape.key) && isSolid(shape, Infinity) && !shape.hasCurves && !used.has(shape)
    )
    .flatMap(({ box, rects, color }) => (rects || [box]).map(own => ({ box: own, color })))
    .filter(({ box }) => widthOf(box) * heightOf(box) < largest);
  const bars = withoutPoints(drawn);
  const isUpright = isUprightIn(bars);
  const categories = categoriesOf(labels, bars, isUpright);
  markAxes(labels.filter(label => !categories?.row.includes(label)));
  for (const label of labels) {
    // A year on a bar is its name.
    if (!label.isNumber || label.isAxis || YEAR.test(label.text)) continue;
    if (categories?.row.includes(label)) continue;
    const found = barAt(label, bars, isUpright);
    if (!found) continue;
    const series = names.get(String(found.bar.color));
    if (series && !found.isSum) label.series = series;
    if (found.isSum) label.isSum = true;
    const category = categories && categoryAt(found.bar.box, categories);
    if (category) label.category = category.text;
  }
  return {
    labels: labels.map(({ text, box, isNumber, series, category, isAxis, isSum }) => ({
      text,
      place: placeIn(box, figure.box),
      isNumber,
      ...(isAxis ? { isAxis } : {}),
      ...(isSum ? { isSum } : {}),
      ...(series ? { series } : {}),
      ...(category ? { category } : {})
    })),
    legend: [...names.values()]
  };
}

/** The texts of the plan outside of figures, with their places. */
function textsOf(nodes, found = []) {
  for (const node of nodes) {
    if (node.role === 'Figure') continue;
    if (node.text && node.box) {
      found.push({ node, text: node.text, box: node.box, page: pageOf(node), role: node.role });
    } else if (node.children) textsOf(node.children, found);
  }
  return found;
}

function figuresOf(nodes, found = []) {
  for (const node of nodes) {
    if (node.role === 'Figure') found.push(node);
    else if (node.children) figuresOf(node.children, found);
  }
  return found;
}

/**
 * @param {Object[]} figures - Nodes of the plan.
 * @param {Object} plan
 * @param {Object[]} [pages] - From `readDocument`. Without them only titles are found.
 * @returns {Map<number, { title?: string, foreign: Set<Object>, legend?: string[],
 *   labels: Array<{ text: string, place: number[], isNumber: boolean, isAxis?: boolean,
 *   isSum?: boolean, series?: string, category?: string }> }>}
 *   `foreign`: nodes with a short text that belongs to another picture of the page.
 */
export function factsOf(figures, plan, pages = []) {
  const texts = textsOf(plan.children);
  const all = figuresOf(plan.children).filter(
    ({ box }) => box && widthOf(box) * heightOf(box) > SMALLEST_AREA
  );
  const facts = new Map();
  for (const figure of figures) {
    const page = pageOf(figure);
    if (page === undefined || !figure.box) continue;
    const own = texts.filter(text => text.page === page);
    const others = all.filter(other => other !== figure && pageOf(other) === page);
    const isTitleLike = ({ text, role }) =>
      NAMES_FIGURE.test(text) || (HEADING.test(role) && !NAMES_SOURCE.test(text));
    const distanceTo = ({ box }, { box: place }) => gapOf(box, place);
    const foreign = new Set(
      own
        .filter(
          text =>
            text.text.length < LONG_TEXT &&
            others.some(other => distanceTo(text, other) < distanceTo(text, figure) - 1)
        )
        .map(({ node }) => node)
    );
    const [title] = own
      .filter(
        text =>
          !foreign.has(text.node) &&
          text.text.length < LONG_TEXT &&
          isTitleLike(text) &&
          distanceTo(text, figure) < TITLE_GAP
      )
      .sort(
        (a, b) =>
          Number(NAMES_FIGURE.test(b.text)) - Number(NAMES_FIGURE.test(a.text)) ||
          distanceTo(a, figure) - distanceTo(b, figure)
      );
    facts.set(figure.id, {
      ...(title ? { title: title.text } : {}),
      foreign,
      ...(pages[page] ? factsOfOne(figure, pages[page]) : { labels: [] })
    });
  }
  return facts;
}

/** One label in one line: `29.623 (14, 16) bar of "Households", at "2008"`. */
function lineOf({ text, place, series, category, isAxis, isSum }) {
  const more = [
    isAxis ? 'number of the axis' : '',
    isSum ? 'sum above a pile of bars' : '',
    series ? `bar of "${series}"` : '',
    category ? `at "${category}"` : ''
  ].filter(Boolean);
  return `${text} (${place.join(', ')})${more.length ? ` ${more.join(', ')}` : ''}`;
}

/** What the file says about a drawing, or nothing when it has no letters. */
export function labelsText({ title, legend = [], labels = [] } = {}) {
  if (!labels.length) return '';
  return [
    ...(title ? [`Title: ${title}`] : []),
    ...(legend.length ? [`Legend: ${legend.join('; ')}`] : []),
    ...labels.slice(0, MOST_LABELS).map(lineOf)
  ].join('\n');
}
