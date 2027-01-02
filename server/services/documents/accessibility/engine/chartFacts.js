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
import { extremesOf, isCopy } from './barExtremes.js';
import {
  areaOf,
  heightOf,
  join,
  middleOf,
  padded,
  shareIn as insideOf,
  widthOf,
  within
} from './boxes.js';
import { curveFacts, namesAtCurves } from './curveNames.js';
import { curvedTextsIn, ringsOf, roundTable } from './curvedTexts.js';
import { isSolid } from './drawnBars.js';
import { isSign, signOf } from './gatherCharts.js';
import { isMapLike, SCALE, SCALE_BAR } from './gatherMaps.js';
import { labelsAt } from './arrows.js';
import { blocksIn, diagramsIn, looseBoxesIn, partedBy } from './joinedBoxes.js';
import { isLegendHeading, legendsIn, linesOf } from './legends.js';
import { hasMoreAreas, pinsIn, placesIn } from './mapTexts.js';
import { measuredBars } from './measuredBars.js';
import { namedRows } from './namedRows.js';
import { pyramidOf } from './pyramid.js';
import { namesOfShares } from './rings.js';
import { thinSlicesOf } from './thinSlices.js';
import { nearAlong, nearIn } from './touching.js';

/** `12,5 %`, `(0,1%)`, `112,4 Mio. Euro`, `670 €/ha`. */
const NUMBER =
  /^[^\p{L}\d]{0,3}\d[\d\s.,’']*\s?(?:(?:Tsd|Mio|Mill|Mrd)\.?)?\s?(?:%|‰|°|(?:€|Euro|EUR|Prozent|[mck]?m|ha|m²|m³|t|kg|Mg|[kMGT]?Wh?|Kfz|Pkw)(?:\/(?:\p{L}+|m²|24\s?h))?)?[)*¹²³]{0,2}$/u;
const YEAR = /^(?:19|20)\d\d$/;
/** A number that is no year: `749 (10,60 EUR/m²)`, `Raps (22 %)`. The one within a name is none. */
const VALUE = /^[^\p{L}\d]{0,3}(?!(?:19|20)\d\d(?![\d.,]*\d))\d|\p{L}.*[\s(][\d.,]+[^\p{L}\d]*$/u;
/** Names a bar and is no value. */
const DATE = /^\d{1,2}\.\s?\d{1,2}\.\s?(?:\d{2}|\d{4})?$/;
const HEADING = /^(?:H[1-6]?|Caption)$/;
const NAMES_FIGURE =
  /^\W*(?:Abb|Bild|Fig|Grafik|Graphik|Karte|Diagramm|Chart|Schaubild|Übersicht)\p{L}*\.?\s*\d/iu;
const NAMES_SOURCE = /^\W*(?:Quelle|Source|Grafik|Foto|Stand|©|Daten|Karten)/iu;
/** Letters of a text that is about more than one picture. */
const LONG_TEXT = 200;
/** Share of a text that lies on the picture when it is a text box on it, and its fewest words. */
const ON_PICTURE = 0.4;
const FEWEST_IN_BOX = 5;
/** Points between a title and its picture. */
const TITLE_GAP = 90;
/** The same for a line with a year, and its most letters. */
const DATED_GAP = 60;
const LONGEST_DATED = 90;
const SMALLEST_AREA = 5000;
/** Heights of a letter between a number and its bar. */
const AT_BAR = 1.3;
/** Points. */
const LARGEST_POINT = 14;
/** Of the distance to the next name. Where each name has one bar of each color, less is enough. */
const CLOSER = 0.6;
const CLOSER_IN_ROW = 0.9;
/** Of a bar, also one with a point or a shadow. */
const MOST_CORNERS = 12;
/** Points. */
const THINNEST = 1;
/** A drawing with more is a map. */
const MOST_BARS = 1000;
/** Heights of a letter between two lines of one name. */
const NEXT_LINE = 0.6;
/** Heights of a letter from the names of the bars to those of their groups. */
const GROUP_GAP = 2.5;
/** Written years that show a regular axis. */
const FEWEST_YEARS = 3;
/** Of the step from year to year: how far a year or a bar may be off its place. */
const OFF_ITS_YEAR = 0.25;
const BESIDE_ITS_YEAR = 0.4;
/** Numbers on one axis. More in one line are those of a map. */
const FEWEST_ON_AXIS = 4;
const MOST_ON_AXIS = 60;
/** Of the distance between two numbers of an axis. */
const ROW_STEP = 0.1;
/** Share of the steps between the first and the last number of an axis that have a number. */
const LEAST_ON_AXIS = 0.5;
/** Labels a model gets of a drawing. A map can have thousands. */
const MOST_LABELS = 250;
/** Between two letters of one word, in heights of a letter. */
const WORD_GAP = 0.18;
/** Points. */
const MOST_SIGN_WIDTH = 36;
const SCALE_END = /(?<![\d.,])\d[\d.,]*\s?(?:m|km|Meter|Kilometer)$/u;
/** Labels a drawing needs besides its title, and how much larger the title is. */
const FEWEST_BESIDE_TITLE = 5;
const LARGER = 1.25;
/** Of a map: how wide its scale is. The axis of a chart is as wide as the chart. */
const SHORT_SCALE = 0.4;

const gapOf = (a, b) =>
  Math.hypot(Math.max(0, a[0] - b[2], b[0] - a[2]), Math.max(0, a[1] - b[3], b[1] - a[3]));

/** Share of the first box that lies in the second. */
function shareIn(own, other) {
  const [width, height] = [0, 1].map(axis =>
    Math.max(0, Math.min(own[axis + 2], other[axis + 2]) - Math.max(own[axis], other[axis]))
  );
  return (width * height) / Math.max(1, widthOf(own) * heightOf(own));
}

/** Words, and not only the numbers and names at the points of a map. */
function isSentence(text) {
  const parts = text.split(/\s+/);
  const words = parts.filter(part => /\p{L}{2}/u.test(part));
  return words.length >= FEWEST_IN_BOX && words.length > (2 / 3) * parts.length;
}

const contentOf = node => [...(node.content || []), ...(node.children || []).flatMap(contentOf)];
const pageOf = node => contentOf(node)[0]?.page;

const labelsOf = letters =>
  linesOf(letters.filter(({ text }) => !text?.isHidden)).map(line => ({
    ...line,
    isNumber: NUMBER.test(line.text) && !DATE.test(line.text)
  }));

/** Letters with a shadow are there twice. Equal numbers of two bars stand further apart. */
function withoutShadows(labels) {
  const places = labels.map((label, at) => ({ ...label, at }));
  const nearOf = new Map(
    [...Map.groupBy(places, ({ text }) => text)].map(([text, own]) => [text, nearIn(own)])
  );
  return labels.filter(
    ({ text, box, size }, at) =>
      !nearOf
        .get(text)(box, 0.5 * size)
        .some(
          other =>
            other.at < at &&
            Math.abs(other.box[0] - box[0]) < 0.5 * size &&
            Math.abs(other.box[1] - box[1]) < 0.5 * size
        )
  );
}

function readValue(text) {
  const plain = text
    .replace(/[−–—]\s?(?=\d)|^\s*-\s+(?=\d)/g, '-')
    .replace(/(?<=\d)[\s’'](?=\d{3}(?!\d))/g, '');
  const [found] = plain.match(/-?\d[\d.,]*\d|-?\d/) || [];
  if (!found) return NaN;
  const isThousands = /^-?\d{1,3}(?:[.,]\d{3})+$/.test(found) && !/^-?0[.,]/.test(found);
  if (isThousands) return Number(found.replace(/[.,]/g, ''));
  const last = Math.max(found.lastIndexOf(','), found.lastIndexOf('.'));
  if (last < 0) return Number(found);
  return Number(`${found.slice(0, last).replace(/[.,]/g, '')}.${found.slice(last + 1)}`);
}

/** The numbers of a plan are compared with each other, and each of them is asked for many times. */
const values = new Map();
const MOST_VALUES = 20000;

/** What a label says as a number, or NaN. A point or a space can stand between thousands. */
export function valueOf(text) {
  let value = values.get(text);
  if (value === undefined) {
    value = readValue(text);
    if (values.size >= MOST_VALUES) values.clear();
    values.set(text, value);
  }
  return value;
}

/**
 * Without the numbers at an end that only happen to fit into the count: one of another axis in the
 * same line, or values of a few bars, such as `5,2` and ten rows below `2,2`, `1,9`.
 */
function withoutFar(points) {
  const found = [...points].sort((a, b) => a.at - b.at);
  while (found.length > 1) {
    const rooms = found.slice(1).map(({ at }, index) => at - found[index].at);
    const span = Math.round((found.at(-1).at - found[0].at) / Math.min(...rooms));
    if (found.length >= LEAST_ON_AXIS * (span + 1)) break;
    if (rooms[0] > rooms.at(-1)) found.shift();
    else found.pop();
  }
  return points.filter(point => found.includes(point));
}

/**
 * The numbers of a line that count evenly at even distances. A value can stand among them, and an
 * axis can begin with a break: `0`, `92`, `94`, `96`.
 */
export function evenNumbers(line, axis) {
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
  best = withoutFar(best);
  // `2 %`, `1 %`, `0 %` on the last bars go down: an axis of three goes up from zero.
  const isRising = best.every(({ value }, at) => !at || value > best[at - 1].value);
  const isAxis =
    best.length >= FEWEST_ON_AXIS ||
    (best.length === 3 && isRising && best.some(({ value }) => value === 0));
  return isAxis ? best.map(({ label }) => label) : [];
}

/**
 * `186`, `186`, `189`, `191`, `193`, `195`, `197`, `200`: some values in a row of bars count evenly by
 * chance. Around the numbers of an axis no others stand, and none go on at the same distance but those
 * of its other half, `10`, `5`, `0`, `5`, `10`.
 */
function isInRowOfValues(found, line, axis, labels) {
  if (found.length < 2 || found.some(({ text }) => valueOf(text) === 0)) return false;
  const place = label => middleOf(label.box, axis);
  const open = line.filter(label => found.includes(label) || !label.isAxis);
  const [first, final] = [open.indexOf(found[0]), open.indexOf(found.at(-1))];
  const [from, to] = [Math.min(first, final), Math.max(first, final)];
  const step = (place(open[to]) - place(open[from])) / (found.length - 1);
  const goOn = own => {
    const end = own.findIndex(
      (label, at) =>
        at && Math.abs(Math.abs(place(label) - place(own[at - 1])) - step) > ROW_STEP * step
    );
    return (end < 0 ? own.length : end) - 1;
  };
  const others =
    to - from + 1 - found.length + goOn(open.slice(to)) + goOn(open.slice(0, from + 1).reverse());
  if (others < 0.5 * found.length) return false;
  // The names of the bars stand outside of their values, and nothing outside of an axis.
  const across = 1 - axis;
  const [low, high] = [place(open[from]) - step, place(open[to]) + step];
  const outside = labels.filter(
    label =>
      place(label) > low &&
      place(label) < high &&
      label.box[across + 2] < found[0].box[across] &&
      !label.isLegend
  );
  return outside.length >= 0.5 * found.length;
}

/**
 * Marks the numbers of an axis: in one column or row, at the same distance, and counting evenly.
 * `all` are the labels of the whole chart, the names of its bars among them.
 */
function markAxes(labels, all) {
  const numbers = labels.filter(({ isNumber }) => isNumber);
  const room = 0.15 * numbers.reduce((most, { size }) => Math.max(most, size), 0);
  for (const axis of [0, 1]) {
    const across = 1 - axis;
    const near = nearAlong(numbers, across);
    const placesOf = ({ box }) => [box[across], box[across + 2], middleOf(box, across)];
    for (const first of numbers) {
      if (first.isAxis) continue;
      const places = placesOf(first);
      const line = near(first, room)
        .filter(label =>
          placesOf(label).some((place, at) => Math.abs(place - places[at]) < 0.15 * label.size)
        )
        .sort((a, b) => middleOf(a.box, axis) - middleOf(b.box, axis));
      if (line.length > MOST_ON_AXIS) continue;
      let found = evenNumbers(line, axis);
      // The axes of two charts, one over the other, stand in one line.
      if (found.every(({ isAxis }) => isAxis)) {
        found = evenNumbers(
          line.filter(({ isAxis }) => !isAxis),
          axis
        );
      }
      if (isInRowOfValues(found, line, axis, all)) continue;
      for (const label of found) label.isAxis = true;
      // `800`, `400`, `0`, `400`, `800`: the other half of an axis that counts to both sides.
      const zero = found.find(({ text }) => valueOf(text) === 0);
      const at = label => middleOf(label.box, axis) - middleOf(zero.box, axis);
      for (const label of zero ? line : []) {
        const isMirrored = found.some(
          other =>
            other !== zero &&
            valueOf(other.text) === valueOf(label.text) &&
            Math.abs(at(other) + at(label)) < 0.5 * label.size
        );
        if (isMirrored) label.isAxis = true;
      }
    }
  }
}

/** Grounds and shadows are gray, and so are some bars: a legend outside need not name it. */
const isGray = color =>
  !Array.isArray(color) || Math.max(...color) - Math.min(...color) < 0.05 * Math.max(...color, 1);

/** The names of the legend by the color of their sign. A color with two names says nothing. */
function legendOf(labels, shapes, years = []) {
  const signsNear = nearIn(shapes.filter(isSign));
  const names = new Map();
  const used = new Set();
  for (const label of labels) {
    if ((label.isNumber && !years.includes(label)) || isLegendHeading(label.text)) continue;
    const [left, low, , high] = label.box;
    const sign = signOf(label, signsNear([left - 2 * label.size, low, left + 2, high]));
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

/** Years that are the names of a legend, and not those of an axis. */
const yearsIn = (labels, legends) =>
  labels.filter(
    ({ text, box }) =>
      YEAR.test(text) &&
      legends.some(
        legend => legend.entries.every(entry => YEAR.test(entry)) && gapOf(legend.box, box) === 0
      )
  );

/** All letters of a page. */
const textsOfPages = new WeakMap();
function textOfPage(page) {
  if (!textsOfPages.has(page)) {
    const text = labelsOf(page.characters)
      .map(label => label.text)
      .join(' ');
    textsOfPages.set(page, text);
  }
  return textsOfPages.get(page);
}

/** The legends of a page, each as its names by the colors of their signs. */
const legendsOfPages = new WeakMap();
function legendOfPage(page) {
  if (!legendsOfPages.has(page)) {
    const labels = labelsOf(page.characters);
    const found = legendsIn(labels, page.shapes, { widest: MOST_SIGN_WIDTH });
    const legends = found.map(({ box, entries }) => {
      const isIn = ({ box: own }) => gapOf(own, box) === 0;
      const { names } = legendOf(
        labels.filter(isIn),
        page.shapes.filter(isIn),
        yearsIn(labels, found)
      );
      // An entry can have two lines.
      const whole = text => entries.find(entry => entry.startsWith(text)) || text;
      return new Map([...names].map(([color, text]) => [color, whole(text)]));
    });
    legendsOfPages.set(page, legends);
  }
  return legendsOfPages.get(page);
}

/**
 * The names of the colors of a drawing, from a legend that stands elsewhere on its page. It must
 * name them all, and no other legend of the page may name one of them in another way.
 */
function outerLegend(drawn, legends) {
  const colors = [
    ...new Set(
      drawn
        .filter(shape => isSolid(shape, Infinity) && !isGray(shape.color))
        .map(({ color }) => String(color))
    )
  ];
  if (colors.length < 2) return [];
  const namesOf = color => new Set(legends.map(names => names.get(color)).filter(Boolean));
  const found = colors.map(color => ({ color, names: [...namesOf(color)] }));
  if (found.some(({ names }) => names.length !== 1)) return [];
  if (!legends.some(names => colors.every(color => names.has(color)))) return [];
  return found.map(({ color, names: [name] }) => ({ color, name }));
}

/** The legend of the page that has these names, with those that stand in another drawing. */
const wholeLegend = (names, page) =>
  (names.size &&
    legendOfPage(page).find(legend =>
      [...names].every(([color, name]) => legend.get(color) === name)
    )) ||
  [];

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

/** The frame around all bars or their grid is none itself: each number in it would stand on it. */
function withoutGrounds(bars) {
  if (bars.length < 3 || bars.length > MOST_BARS) return bars;
  const isGround = bar => {
    const held = bars.filter(
      other =>
        other !== bar &&
        areaOf(other.box) < 0.6 * areaOf(bar.box) &&
        insideOf(other.box, padded(bar.box)) > 0.3
    );
    return held.some(one => held.some(other => !isCopy(one, other)));
  };
  return bars.filter(bar => !isGround(bar));
}

/** A bar can be drawn several times: its ground, and its line on top. The one with a color stays. */
function withoutCopies(bars) {
  if (bars.length > MOST_BARS) return bars;
  const own = [];
  for (const bar of bars) {
    const at = own.findIndex(other => isCopy(bar, other));
    if (at < 0) own.push(bar);
    else if (isGray(own[at].color) && !isGray(bar.color)) own[at] = bar;
  }
  return own;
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

/** One text on another one. */
const isOver = (one, other) => one.text !== other.text && shareIn(one.box, other.box) > 0.35;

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
  const found = [...new Set([...row, ...labels])].filter(isInRow);
  // Two drawings on one place, of which only the upper one is seen: nobody knows whose name it is.
  const isTwice = found.some(one =>
    found.some(
      other => other !== one && other.text === one.text && found.some(third => isOver(third, one))
    )
  );
  return isTwice ? null : { axis, row: found };
}

function categoryAt(bar, { axis, row }, closer = CLOSER) {
  const at = middleOf(bar, axis);
  const [first, second] = row
    .map(label => ({ label, gap: Math.abs(middleOf(label.box, axis) - at) }))
    .sort((a, b) => a.gap - b.gap);
  return second && first.gap < closer * second.gap ? first.label : null;
}

/** Text under or over another one, as the next line of it. */
const isNextLine = (one, other) =>
  Math.abs(one.size - other.size) < 0.1 * one.size &&
  Math.min(one.box[2], other.box[2]) > Math.max(one.box[0], other.box[0]) &&
  Math.max(one.box[1] - other.box[3], other.box[1] - one.box[3]) < NEXT_LINE * one.size;

const spelled = lines =>
  lines
    .map(({ text }) => text)
    .reduce((text, line) =>
      /\p{Ll}-$/u.test(text) && /^\p{Ll}(?!nd\s)/u.test(line)
        ? text.slice(0, -1) + line
        : `${text} ${line}`
    );

/**
 * The years of all bars, where only each fifth one or so is written. They must be regular: the same
 * step from year to year, and each bar in the middle of its own.
 *
 * @returns {{ categories: string[], categoryOf: (bar: Object) => string|undefined }|null}
 */
function yearsBetween(bars, names) {
  if (names.length < FEWEST_YEARS || !names.every(({ text }) => YEAR.test(text))) return null;
  const own = names
    .map(({ text, box }) => ({ year: Number(text), at: middleOf(box, 0) }))
    .sort((a, b) => a.at - b.at);
  const [first, last] = [own[0], own.at(-1)];
  const step = (last.at - first.at) / (last.year - first.year);
  const rows = [...Map.groupBy(bars, ({ color }) => String(color)).values()];
  if (!(step > 0) || rows.every(({ length }) => length <= names.length)) return null;
  const yearAt = at => first.year + (at - first.at) / step;
  if (own.some(({ year, at }) => Math.abs(yearAt(at) - year) > OFF_ITS_YEAR)) return null;
  // Of several series each has its own place beside the middle.
  for (const row of rows) {
    const offsets = row.map(({ box }) => {
      const at = yearAt(middleOf(box, 0));
      return at - Math.round(at);
    });
    const [low, high] = [Math.min(...offsets), Math.max(...offsets)];
    if (high - low > OFF_ITS_YEAR || Math.max(-low, high) > BESIDE_ITS_YEAR) return null;
  }
  const categoryOf = ({ box }) => String(Math.round(yearAt(middleOf(box, 0))));
  const all = bars.map(bar => Number(categoryOf(bar))).concat(own.map(({ year }) => year));
  const start = Math.min(...all);
  const count = Math.max(...all) - start + 1;
  // A year without a bar is one of these, and then nobody knows for sure.
  return { categories: Array.from({ length: count }, (_, at) => String(start + at)), categoryOf };
}

/**
 * `Stadt`, `Land`, `Stadt`, `Land` over `niedriger Status` and `hoher Status`: the group each name
 * of the upper row belongs to. Null when the names are no such groups of one size.
 */
function groupsUnder(row, labels) {
  const size = Math.max(...row.map(label => label.size));
  const low = Math.min(...row.map(({ box }) => box[1]));
  const under = labels.filter(
    label =>
      !row.includes(label) &&
      !label.isLegend &&
      !label.isNumber &&
      label.box[3] < low + 0.3 * size &&
      label.box[3] > low - GROUP_GAP * size
  );
  const [first] = [...under].sort((a, b) => b.box[3] - a.box[3]);
  const own = under.filter(({ box }) => first.box[3] - box[3] < 0.4 * size);
  const isRepeated = new Set(row.map(({ text }) => text)).size < row.length;
  if (!isRepeated || own.length < 2 || row.length % own.length) return null;
  const sorted = [...row].sort((a, b) => a.box[0] - b.box[0]);
  const count = row.length / own.length;
  const groups = new Map();
  for (const [at, group] of own.sort((a, b) => a.box[0] - b.box[0]).entries()) {
    const members = sorted.slice(at * count, (at + 1) * count);
    const { box } = members
      .map(label => ({ box: label.box }))
      .reduce((a, b) => ({ box: join(a.box, b.box) }));
    // The name of a group stands in the middle under its own names.
    const isInMiddle =
      Math.abs(middleOf(box, 0) - middleOf(group.box, 0)) < OFF_ITS_YEAR * widthOf(box);
    if (!isInMiddle || new Set(members.map(({ text }) => text)).size < count) return null;
    for (const member of members) groups.set(member, group.text);
  }
  return groups;
}

/**
 * The whole name each bar stands at, also one of two lines.
 *
 * @returns {{ categories: string[], categoryOf: (bar: Object) => string|undefined }}
 */
function wholeNames(bars, categories, labels) {
  const { axis, row } = categories;
  let blocks = row.map(label => [label]);
  if (axis === 1) {
    // Names of two lines are as many as there are bars of one color. A close list has more.
    const joined = [];
    for (const label of [...row].sort((a, b) => b.box[3] - a.box[3])) {
      const last = joined.at(-1);
      if (last && isNextLine(last.at(-1), label)) last.push(label);
      else joined.push([label]);
    }
    const counts = [...Map.groupBy(bars, ({ color }) => String(color)).values()];
    if (joined.length === Math.max(...counts.map(({ length }) => length))) blocks = joined;
  } else {
    const under = labels.filter(
      label => !row.includes(label) && !label.isLegend && !label.isNumber
    );
    blocks = row.map(label => {
      const lines = [label];
      for (let next = label; next;) {
        next = under.find(other => middleOf(other.box, 1) < next.box[1] && isNextLine(next, other));
        if (next) lines.push(next);
      }
      return lines;
    });
  }
  const groups = axis === 0 ? groupsUnder(row, labels) : null;
  const names = blocks.map((lines, at) => ({
    text: groups ? `${row[at].text}, ${groups.get(row[at])}` : spelled(lines),
    box: groups ? row[at].box : lines.map(({ box }) => box).reduce(join)
  }));
  const isTwice = name => names.filter(({ text }) => text === name).length > 1;
  const between = axis === 0 && yearsBetween(bars, names);
  if (between) return between;
  // A year before the first bar has one that is too small to be found.
  const isAlone = label =>
    axis === 0 &&
    YEAR.test(label.text) &&
    !row.includes(label) &&
    Math.abs(label.box[3] - row[0].box[3]) < 0.4 * label.size;
  return {
    categories: [...names, ...labels.filter(isAlone)].map(({ text }) => text),
    isNamed: ({ box }) => Boolean(categoryAt(box, { axis, row: names }, CLOSER_IN_ROW)),
    categoryOf: ({ box }) => {
      const name = categoryAt(box, { axis, row: names }, CLOSER_IN_ROW)?.text;
      // `Stadt` twice, and nobody knows of which group.
      return isTwice(name) ? undefined : name;
    }
  };
}

/** The legends of a drawing. In a chart a wide shape before a name is its bar. */
const legendsOf = (labels, near, isMap) =>
  legendsIn(labels, near, { hasKeys: isMap, widest: isMap ? undefined : MOST_SIGN_WIDTH });

/** `1 : 750`, or the end of a bar that begins with `0`. */
function scaleOf(labels) {
  const written = labels.map(({ text }) => text.match(SCALE)?.[0]).find(Boolean);
  if (written) return written.replace(/\s?:\s?/, ':');
  const isLevel = (a, b) => Math.abs(a.box[1] - b.box[1]) < 0.5 * a.size;
  const end = labels.find(
    label =>
      SCALE_END.test(label.text) &&
      labels.some(other => /^0(?!\d)/.test(other.text) && isLevel(other, label))
  );
  const bar = labels.find(({ text }) => SCALE_BAR.test(text));
  return (end || bar)?.text.match(SCALE_END)?.[0];
}

/** The labels of a map, and the words of those that hold several: two names can stand on one line. */
function namesOf(labels, letters) {
  const lines = new Set(labels.map(({ text }) => text));
  const words = linesOf(letters, WORD_GAP).filter(({ text }) => !lines.has(text));
  return [...labels, ...words].map(({ text, box, size }) => ({ text, box, size }));
}

/** `0`, `100`, `200` in a short row: the scale of a map counts evenly like an axis. */
function isScaleOf({ box }, labels) {
  const axis = labels.filter(({ isAxis }) => isAxis);
  const row = axis.map(label => label.box).reduce(join);
  return heightOf(row) < 2 * axis[0].size && widthOf(row) < SHORT_SCALE * widthOf(box);
}

/** The lines in the largest letters, when they are much larger than the others: the title. */
function titleInside(labels, box) {
  const isWord = ({ text }) => /\p{L}{3}/u.test(text);
  const sizes = labels.map(({ size }) => size).sort((a, b) => a - b);
  const usual = sizes[sizes.length >> 1];
  const largest = Math.max(...labels.filter(isWord).map(({ size }) => size));
  if (labels.length < FEWEST_BESIDE_TITLE || !(largest > LARGER * usual)) return undefined;
  const lines = labels.filter(({ size }) => Math.abs(size - largest) < 0.5);
  const text = lines.map(line => line.text).join(' ');
  const isOnTop = lines.every(line => middleOf(line.box, 1) > middleOf(box, 1));
  const isTogether = lines.every(
    (line, at) => !at || gapOf(lines[at - 1].box, line.box) < 1.2 * largest
  );
  const isTitle = isOnTop && isTogether && lines.every(isWord) && text.split(/\s+/).length > 1;
  return isTitle && text.length < LONG_TEXT ? text : undefined;
}

/** Percent of the picture, from its left and its top. */
const placeIn = (box, [left, bottom, right, top]) => [
  Math.round((100 * (middleOf(box, 0) - left)) / Math.max(1, right - left)),
  Math.round((100 * (top - middleOf(box, 1))) / Math.max(1, top - bottom))
];

const withPlaces = (labels, { box }) => ({
  labels: labels.map(({ text, box: own, isNumber }) => ({
    text,
    place: placeIn(own, box),
    isNumber
  })),
  legend: []
});

const letterSigns = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** A shape without what its window cuts off. */
const asSeen = shape => ({
  ...shape,
  box: shape.clip ? within(shape.box, shape.clip) : shape.box
});

/** The boxes of a diagram and what was measured between them, from `diagramsIn`. */
function diagramOf({ box }, { characters, shapes, pageBox }) {
  const letters = characters.filter(({ text }) => !text.isHidden && !text.isInvisible);
  const placed = shapes.map(asSeen);
  return (
    diagramsIn(linesOf(letters), placed, pageBox).find(
      ({ box: own }) => insideOf(own, box) > 0.9
    ) || looseBoxesIn(linesOf(letters, undefined, partedBy(placed)), placed, pageBox, box)
  );
}

function factsOfOne(figure, page) {
  const { characters, shapes } = page;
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
  const curves = curvedTextsIn(letters);
  const onCurves = new Set(curves.flatMap(({ letters: of }) => of));
  const labels = withoutShadows([
    ...labelsOf(letters.filter(letter => !onCurves.has(letter))),
    ...curves.map(({ text, box, size, isNumber = false }) => ({ text, box, size, isNumber }))
  ]);
  if (!labels.length) return { labels };
  if (figure.isDiagram) {
    const diagram = diagramOf(figure, page);
    if (diagram) {
      const titles = letterSigns(diagram.groups.map(({ title }) => title).join(' '));
      const outside = labelsOf(
        letters.filter(letter => !diagram.boxes.some(({ box }) => insideOf(letter.box, box) > 0.5))
      );
      const isOther = text => letterSigns(text) && !titles.includes(letterSigns(text));
      const atLines = labelsAt(
        outside.filter(({ text }) => isOther(text)),
        diagram.joints.map(({ pieces = [] }) => pieces)
      );
      // Words at a line that leads to several boxes do not say which one they are meant for.
      for (const [label, at] of atLines) {
        const { over, under, isCrossed } = diagram.joints[at];
        if (isCrossed || over.length + under.length !== 2) atLines.delete(label);
      }
      const joints = diagram.joints.map(({ pieces: _pieces, ...joint }, at) => {
        const own = blocksIn(outside.filter(label => atLines.get(label) === at));
        return { ...joint, ...(own.length ? { labels: own } : {}) };
      });
      const others = blocksIn(outside.filter(label => !atLines.has(label))).filter(isOther);
      return {
        ...withPlaces(labels, figure),
        diagram: { ...diagram, joints, others },
        onPage: textOfPage(page)
      };
    }
  }
  const near = shapes.filter(({ box }) => gapOf(box, figure.box) < 1);
  const drawnOn = shapes.filter(shape => keys.has(shape.key));
  const inner = legendOf(labels, near, yearsIn(labels, legendsOf(labels, near, false)));
  const found = inner.names.size ? [] : outerLegend(drawnOn, legendOfPage(page));
  // Signs with other words beside this drawing are its own legend.
  const isNamed = ({ color, name }) => {
    const signs = near.filter(shape => isSign(shape) && String(shape.color) === color);
    const words = signs.length ? labelsOf(characters) : [];
    return words.every(label => !signOf(label, signs) || name.startsWith(label.text));
  };
  const outer = found.every(isNamed) ? found : [];
  // An entry can have two lines.
  const entriesOfOne = inner.names.size ? legendsOf(labels, near, false) : [];
  const whole = text => {
    const own = entriesOfOne.flatMap(({ entries: all }) => all.filter(one => one.startsWith(text)));
    return own.length === 1 ? own[0] : text;
  };
  const names = new Map(
    outer.length
      ? outer.map(({ color, name }) => [color, name])
      : [...inner.names].map(([color, text]) => [color, whole(text)])
  );
  const { used } = inner;
  const largest = 0.6 * widthOf(figure.box) * heightOf(figure.box);
  const drawn = shapes
    .filter(
      shape =>
        keys.has(shape.key) &&
        isSolid(shape, Infinity) &&
        !shape.hasCurves &&
        !used.has(shape) &&
        // An area of a map has more corners than a bar.
        (shape.rects || shape.points <= MOST_CORNERS)
    )
    .flatMap(({ box, rects, points, color }) =>
      (rects || [box]).map(own => ({ box: own, color, isRect: Boolean(rects) || points <= 5 }))
    )
    .filter(({ box }) => widthOf(box) * heightOf(box) < largest);
  const bars = withoutCopies(withoutGrounds(withoutPoints(drawn)));
  const isUpright = isUprightIn(bars);
  const categories = categoriesOf(labels, bars, isUpright);
  // `1`, `2`, `3` before the names of a map are no axis.
  const keyed = figure.isMap ? legendsOf(labels, near, true).filter(({ isKeys }) => isKeys) : [];
  const isKey = ({ box }) => keyed.some(legend => gapOf(legend.box, box) === 0);
  markAxes(
    labels.filter(label => !label.isLegend && !categories?.row.includes(label) && !isKey(label)),
    labels
  );
  // `810`, `815`, `820` in three bars beside each other count evenly too, and are values.
  const isOnBar = ({ box }) =>
    bars.some(
      ({ box: bar, isRect }) =>
        isRect &&
        [0, 1].every(axis => middleOf(box, axis) > bar[axis] && middleOf(box, axis) < bar[axis + 2])
    );
  for (const label of labels)
    if (label.isAxis && !YEAR.test(label.text) && isOnBar(label)) delete label.isAxis;
  const written = new Map();
  const pie = thinSlicesOf(
    drawnOn.filter(
      shape => isSolid(shape, Infinity) && !used.has(shape) && names.has(String(shape.color))
    )
  );
  const valued = labels.map(label => ({ ...label, value: valueOf(label.text) }));
  for (const label of labels) {
    // A year on a bar is its name.
    if (!label.isNumber || label.isAxis || YEAR.test(label.text)) continue;
    if (categories?.row.includes(label)) continue;
    if (pie?.isAt(label)) {
      const slice = pie.sliceOf(
        label,
        valued.filter(({ isNumber, isAxis }) => isNumber && !isAxis)
      );
      const series = slice && names.get(String(slice.color));
      if (series) label.series = series;
      continue;
    }
    const found = barAt(label, bars, isUpright);
    if (!found) continue;
    written.set(found.bar, [...(written.get(found.bar) || []), valueOf(label.text)]);
    const series = names.get(String(found.bar.color));
    if (series && !found.isSum) label.series = series;
    if (found.isSum) label.isSum = true;
    const category = categories && categoryAt(found.bar.box, categories);
    if (category) label.category = category.text;
  }
  let drawnCurves = null;
  if (!figure.isMap) {
    const isValue = label =>
      label.isNumber &&
      !label.isAxis &&
      !label.isLegend &&
      !YEAR.test(label.text) &&
      !categories?.row.includes(label);
    const open = labels.filter(label => isValue(label) && !label.series && !label.category);
    const others = labels.filter(label => !label.isNumber);
    // An axis of the years below has all its numbers at one height.
    const columns = [
      ...Map.groupBy(
        labels.filter(label => label.isAxis && !YEAR.test(label.text)),
        ({ box }) => Math.round(middleOf(box, 0) / 30)
      ).values()
    ].sort((a, b) => b.length - a.length);
    const found = namesAtCurves(open, others, drawnOn, names, columns[0] || [], valueOf);
    for (const [label, name] of found) Object.assign(label, { series: name, isAtCurve: true });
    drawnCurves = curveFacts(labels, drawnOn, names, columns, valueOf);
  }
  const ring = figure.isMap
    ? null
    : namesOfShares(labels, drawnOn, new Map([...wholeLegend(names, page), ...names]));
  for (const [label, name] of ring?.names || []) {
    if (!label.series && !label.category) label.category = name;
  }
  const hasAxis = labels.some(({ isAxis }) => isAxis);
  const own = shapes.filter(({ key }) => keys.has(key));
  const openShares = (ring?.open || [])
    .filter(({ series, category }) => !series && !category)
    .map(({ text }) => text);
  const isMap =
    (!hasAxis && (Boolean(figure.isMap) || isMapLike(own))) ||
    (Boolean(figure.isMap) && isScaleOf(figure, labels));
  // `bis unter` in each line of the legend of a map is no name of a bar.
  const rowNames = new Set(categories?.row.map(({ text }) => text));
  const isLegendOnly = categories && rowNames.size < 3 && isMapLike(own);
  for (const label of isMap || isLegendOnly ? labels : []) {
    delete label.series;
    delete label.category;
    delete label.isSum;
  }
  for (const { number, ring: series, part } of ringsOf(curves).flatMap(
    own => roundTable(own) || []
  )) {
    const label = labels.find(({ box }) => box === number.box);
    if (!label) continue;
    delete label.isAxis;
    Object.assign(label, { series, category: part, isInField: true });
  }
  if (!isMap && !figure.isPicture && labels.every(({ isInField }) => !isInField)) {
    const { rows: named, raised } = namedRows(labels, text => YEAR.test(text));
    for (const { label, ...own } of named)
      Object.assign(label, own, { isAxis: false, isInField: true });
    for (const label of raised) labels.splice(labels.indexOf(label), 1);
  }
  const single = bars.filter(({ isRect }) => isRect);
  // One year of a pyramid is thinner than any other bar.
  const rows = drawnOn.filter(
    shape =>
      shape.isFilled !== false &&
      !shape.isPicture &&
      !shape.hasCurves &&
      !shape.rects &&
      shape.points <= 5 &&
      !used.has(shape) &&
      Math.min(widthOf(shape.box), heightOf(shape.box)) > THINNEST
  );
  const pyramid = !figure.isMap && pyramidOf(rows, valued, ({ color }) => names.get(String(color)));
  const extremes =
    !pyramid &&
    categories &&
    !figure.isMap &&
    extremesOf(single, {
      isUpright,
      ...wholeNames(single, categories, labels),
      seriesOf: ({ color }) => names.get(String(color)),
      writtenOf: bar => [...written].flatMap(([other, sizes]) => (isCopy(bar, other) ? sizes : [])),
      numbers: labels.filter(
        label =>
          VALUE.test(label.text) &&
          !label.isAxis &&
          !label.isLegend &&
          !categories.row.includes(label)
      ).length,
      isFrame: ({ box }) => labels.filter(label => gapOf(label.box, box) === 0).length > 1
    });
  const colors = new Set(single.map(({ color }) => String(color)));
  const measured =
    !pyramid && categories && !figure.isMap
      ? measuredBars(single, {
          isUpright,
          numbers: valued.filter(({ isAxis }) => isAxis),
          categoryOf: wholeNames(single, categories, labels).categoryOf,
          seriesOf: ({ color }) => (colors.size > 1 ? names.get(String(color)) : '')
        })
      : [];
  // A line without a name among bars can be a border or an average.
  const hasCurves =
    drawnCurves && (single.length < 3 || drawnCurves.curves.every(({ series }) => series));
  const ownLegends = legendsOf(labels, near.map(asSeen), isMap || figure.isPicture);
  const entries = [...new Set(ownLegends.flatMap(own => own.entries))];
  const signColors = new Map(
    ownLegends.flatMap(({ entries: own, colorsOfEntries = [] }) =>
      own.map((text, at) => [text, colorsOfEntries[at]]).filter(([, color]) => color)
    )
  );
  const spots = {
    signs: ownLegends.flatMap(({ entries: own, signs = [] }) =>
      signs.map((box, at) => ({ entry: own[at], box }))
    ),
    names: namesOf(labels, letters),
    ...(isMap
      ? {
          places: placesIn(
            letters,
            drawnOn,
            ownLegends.map(({ box }) => box)
          )
        }
      : {})
  };
  const notes = isMap || figure.isPicture ? [] : notesIn(labels);
  const pins = isMap
    ? pinsIn(
        spots.places.numbers,
        shapes,
        ownLegends.flatMap(({ entries: own, colorsOfEntries = [], signs = [] }) =>
          signs.map((box, at) => ({ entry: own[at], box, color: colorsOfEntries[at] }))
        )
      )
    : [];
  const isDivided =
    isMap && hasMoreAreas(spots.places.names, drawnOn, [...new Set(signColors.values())]);
  const scale = hasAxis ? undefined : scaleOf(labels);
  const title = titleInside(labels, figure.box);
  // The names of the legend can be the largest letters.
  const inside = entries.some(entry => title?.includes(entry)) ? undefined : title;
  return {
    ...(isMap ? { isMap } : {}),
    ...(isMap && signColors.size ? { signColors } : {}),
    ...(isMap ? { spots } : {}),
    ...(pins.length ? { pins } : {}),
    ...(notes.length ? { notes } : {}),
    ...(isDivided ? { isDivided } : {}),
    ...(isMap || figure.isPicture ? { onPage: textOfPage(page) } : {}),
    ...(scale ? { scale } : {}),
    ...(inside ? { inside } : {}),
    ...(extremes && !isMap ? { bars: extremes } : {}),
    ...(pyramid ? { pyramid } : {}),
    ...(openShares.length ? { openShares } : {}),
    ...(measured.length && !isMap ? { measured } : {}),
    ...(hasCurves && !isMap ? { curves: drawnCurves } : {}),
    labels: labels.map(
      ({ text, box, isNumber, series, category, isAxis, isSum, isAtCurve, isInField }) => ({
        text,
        place: placeIn(box, figure.box),
        isNumber,
        ...(isAxis ? { isAxis } : {}),
        ...(isSum ? { isSum } : {}),
        ...(isAtCurve ? { isAtCurve } : {}),
        ...(isInField ? { isInField } : {}),
        ...(series ? { series } : {}),
        ...(category ? { category } : {})
      })
    ),
    legend: entries.length > 1 || isMap ? entries : [...names.values()],
    ...(outer.length && !isMap && entries.length < 2 ? { colors: outer } : {})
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

const isTitle = ({ text, role }) =>
  NAMES_FIGURE.test(text) || (HEADING.test(role) && !NAMES_SOURCE.test(text));
const isAcross = (one, other) => one[0] < other[2] && one[2] > other[0];
/** Whether a text stands above a picture, or below it, and near it. */
const standsAbove = ({ box }, place, room = TITLE_GAP) =>
  isAcross(box, place) && box[1] > place[3] - 2 && box[1] - place[3] < room;
const standsBelow = ({ box }, place) =>
  isAcross(box, place) && box[3] < place[1] + 2 && place[1] - box[3] < TITLE_GAP;

/** Letters of a paragraph that is no remark on a picture. */
const LONG_PARAGRAPH = 120;

/** A heading below a picture is that of the next part of the page, when a paragraph follows it. */
function isNextHeading(text, { box }, texts) {
  if (!/^H/.test(text.role) || NAMES_FIGURE.test(text.text) || !standsBelow(text, box))
    return false;
  const [next] = texts
    .filter(other => other !== text && standsBelow(other, text.box))
    .sort((one, other) => other.box[3] - one.box[3]);
  return next?.role === 'P' && next.text.length > LONG_PARAGRAPH && !NAMES_SOURCE.test(next.text);
}

/** `Einwohner 2021` right above one of several charts, in the letters of the text. */
const isDatedLine = (text, { box }) =>
  /(?<!\d)(?:19|20)\d\d(?!\d)/.test(text.text) &&
  text.text.length < LONGEST_DATED &&
  !/[.;,:]$/.test(text.text) &&
  !NAMES_SOURCE.test(text.text) &&
  standsAbove(text, box, DATED_GAP);

/**
 * Whose title a text between two pictures is. Where the upper one has a title above it, the text
 * below it is that of the next one, also when it stands closer to the upper one.
 *
 * @returns {Map<Object, Object>} Node of the text → figure, for these texts only.
 */
function ownersOf(texts, figures) {
  const owners = new Map();
  if (figures.length < 2) return owners;
  const titles = texts.filter(
    text =>
      text.text.length < LONG_TEXT &&
      (isTitle(text) || figures.some(figure => isDatedLine(text, figure)))
  );
  for (const title of titles) {
    const upper = figures.find(({ box }) => standsBelow(title, box));
    const [lower] = figures
      .filter(({ box }) => standsAbove(title, box))
      .sort((a, b) => b.box[3] - a.box[3]);
    if (!upper || !lower || upper === lower) continue;
    const isNumbered = NAMES_FIGURE.test(title.text);
    const hasOwn = titles.some(
      other =>
        other !== title &&
        NAMES_FIGURE.test(other.text) === isNumbered &&
        standsAbove(other, upper.box)
    );
    if (hasOwn) owners.set(title.node, lower);
  }
  return owners;
}

/**
 * @param {Object[]} figures - Nodes of the plan.
 * @param {Object} plan
 * @param {Object[]} [pages] - From `readDocument`. Without them only titles are found.
 * @returns {Map<number, { title?: string, foreign: Set<Object>, legend?: string[], isMap?: boolean,
 *   scale?: string, inside?: string, boxes?: string[],
 *   labels: Array<{ text: string, place: number[], isNumber: boolean, isAxis?: boolean,
 *   isSum?: boolean, isInField?: boolean, series?: string, category?: string }> }>}
 *   `notes`: from `notesIn`. `isDivided`: a map with more areas than names. `pins`: of a map, the numbers on pins that look like the signs of the legend, by its entries.
 *   `isInField`: a number in a field of a round table, or in the row of a name, with both names.
 *   `isOneOfSeveral`: another picture stands on the page, and `title` is that of this one alone.
 *   `diagram`: of boxes, from `diagramsIn`, with the texts outside of its boxes as `others`.
 *   `measured`: from `measuredBars`. `signColors`: of a map, the colors of the signs by their entries. `spots`: of a map, the places of its
 *   signs and names. `onPage`: of a map or a picture, all letters of its page. `bars`: which bars are the highest and the lowest, from `extremesOf`. `pyramid`: from `pyramidOf`. `colors`: the legend, when it stands outside of the drawing. `inside`: the title that stands in the drawing. `boxes`: the texts of the page that
 *   lie on the picture. `foreign`: nodes with a short text that belongs to another picture of the page.
 */
export function factsOf(figures, plan, pages = []) {
  const texts = textsOf(plan.children);
  const all = figuresOf(plan.children).filter(
    ({ box }) => box && widthOf(box) * heightOf(box) > SMALLEST_AREA
  );
  const facts = new Map();
  const ownersOn = new Map();
  for (const figure of figures) {
    const page = pageOf(figure);
    if (page === undefined || !figure.box) continue;
    const own = texts.filter(text => text.page === page);
    const others = all.filter(other => other !== figure && pageOf(other) === page);
    const isDated = text => others.length > 0 && isDatedLine(text, figure);
    const isTitleLike = text => isTitle(text) || isDated(text);
    if (!ownersOn.has(page)) {
      ownersOn.set(
        page,
        ownersOf(
          own,
          all.filter(other => pageOf(other) === page)
        )
      );
    }
    const owners = ownersOn.get(page);
    const distanceTo = (text, other) => {
      const owner = owners.get(text.node);
      if (owner) return owner === other ? 0 : Infinity;
      return gapOf(text.box, other.box);
    };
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
          !isNextHeading(text, figure, own) &&
          distanceTo(text, figure) < TITLE_GAP
      )
      .sort(
        (a, b) =>
          Number(NAMES_FIGURE.test(b.text)) - Number(NAMES_FIGURE.test(a.text)) ||
          distanceTo(a, figure) - distanceTo(b, figure)
      );
    const boxes = own
      .filter(
        ({ text, box, role }) =>
          !HEADING.test(role) &&
          !NAMES_SOURCE.test(text) &&
          isSentence(text) &&
          shareIn(box, figure.box) > ON_PICTURE
      )
      .map(({ text }) => text);
    facts.set(figure.id, {
      ...(figure.name || title ? { title: figure.name || title.text } : {}),
      ...(boxes.length ? { boxes } : {}),
      foreign,
      ...(others.length ? { isOneOfSeveral: true } : {}),
      ...(pages[page] ? factsOfOne(figure, pages[page]) : { labels: [] })
    });
  }
  // One heading over several pictures tells none of them from the others.
  for (const [id, own] of facts) {
    if (!own.isOneOfSeveral) continue;
    const isShared = [...facts].some(([other, { title }]) => other !== id && title === own.title);
    if (!own.title || isShared) delete own.isOneOfSeveral;
  }
  return facts;
}

/** One label in one line: `29.623 (14, 16) bar of "Households", at "2008"`. */
function lineOf({ text, place, series, category, isAxis, isSum, isAtCurve }) {
  const more = [
    isAxis ? 'number of the axis' : '',
    isSum ? 'sum above a pile of bars' : '',
    series ? `${isAtCurve ? 'curve' : 'bar'} of "${series}"` : '',
    category ? `at "${category}"` : ''
  ].filter(Boolean);
  return `${text} (${place.join(', ')})${more.length ? ` ${more.join(', ')}` : ''}`;
}

/** `224,0,26` as `#e0001a`. */
const hexOf = color =>
  `#${color
    .split(',')
    .map(value => Math.round(Number(value)).toString(16).padStart(2, '0'))
    .join('')}`;

const quoted = names =>
  names.length ? `"${names.join('" and "')}"` : 'several bars that are about the same';

/** Texts of several words that explain the parts of a drawing, and words of each. */
const FEWEST_NOTES = 3;
const WORDS_OF_NOTE = 3;
/** Share of them in one column. */
const IN_COLUMN = 0.6;

/**
 * The texts in one column of a drawing that each explain a part of it, such as the groups of an age
 * pyramid. Who leaves one of them out leaves out a part.
 */
function notesIn(labels) {
  const own = labels.filter(
    ({ text, isNumber, isAxis, isLegend, isTurned, series, category }) =>
      /\p{L}{3}/u.test(text) &&
      !isNumber &&
      !isAxis &&
      !isLegend &&
      !isTurned &&
      !series &&
      !category
  );
  const columns = own.map(({ box, size }) =>
    own.filter(
      other =>
        Math.abs(other.size - size) < 0.1 * size &&
        Math.abs(middleOf(other.box, 0) - middleOf(box, 0)) < size
    )
  );
  const [column = []] = columns.sort((a, b) => b.length - a.length);
  const notes = blocksIn(column).filter(
    text =>
      (text.match(/\p{L}{3,}/gu) || []).length >= WORDS_OF_NOTE &&
      // `Frankreich Italien Spanien` are only names.
      /(?<!\p{L})\p{Ll}{2,}/u.test(text)
  );
  return notes.length >= FEWEST_NOTES && column.length >= IN_COLUMN * own.length ? notes : [];
}

/** What the file says about a drawing, or nothing when it has no letters. */
export function labelsText(facts = {}) {
  const {
    title,
    inside,
    scale,
    legend = [],
    colors,
    signColors,
    bars,
    pyramid,
    measured,
    values = [],
    pins = [],
    isDivided,
    labels = []
  } = facts;
  if (!labels.length) return '';
  return [
    ...(title ? [`Title: ${title}`] : []),
    ...(inside && inside !== title ? [`Title in the picture: ${inside}`] : []),
    ...(scale ? [`Scale: ${scale}`] : []),
    ...(legend.length && !colors
      ? [
          `Legend: ${legend.map(name => (signColors?.has(name) ? `${name} = ${hexOf(signColors.get(name))}` : name)).join('; ')}`
        ]
      : []),
    ...(colors
      ? [
          `Legend, outside of the picture: ${colors.map(({ color, name }) => `${hexOf(color)} = ${name}`).join('; ')}`
        ]
      : []),
    ...(bars?.rows || []).map(
      ({ series, highest, lowest }) =>
        `Measured in the drawing${series ? `, bars of "${series}"` : ''}: ${bars.isUpright ? 'highest' : 'longest'} at ${quoted(highest)}, ${bars.isUpright ? 'lowest' : 'shortest'} at ${quoted(lowest)}`
    ),
    ...(bars && !bars.rows
      ? [
          'Not proven by the drawing: which bar is the highest or the lowest. Do not say it, not even in other words'
        ]
      : []),
    ...(pyramid
      ? [
          `Age pyramid, measured in the drawing: ${pyramid.sides.map(({ name, peak, dips }) => `"${name}" longest at the age of ${peak.age}, clearly shorter at ${dips.map(({ age }) => age).join(', ') || 'no age'}`).join('; ')}. Give no values`
        ]
      : []),
    ...(measured
      ? [
          `Bars, measured in the drawing against its axis: ${[...Map.groupBy(measured, ({ series }) => series)].map(([series, own]) => `${series ? `"${series}" ` : ''}${own.map(({ category, value }) => `at "${category}" about ${value}`).join(', ')}`).join('; ')}. Give these values as estimates. A bar that is missing here is in the picture all the same: read it off the axis`
        ]
      : []),
    ...(values.length
      ? [
          `Numbers at the places, measured in the drawing: ${values.map(({ name, numbers }) => `${numbers.join(' ')} printed for "${name}"`).join('; ')}`
        ]
      : []),
    ...(pins.length
      ? [
          `Numbers on the pins, by the color of each pin, read from the file: ${pins.map(({ entry, numbers }) => `"${entry}": ${numbers.join(', ')}`).join('; ')}. They are said already: do not list them`
        ]
      : []),
    ...(isDivided
      ? [
          'The map has more colored areas than names: a name can stand for several areas with different colors'
        ]
      : []),
    ...labels.slice(0, MOST_LABELS).map(lineOf)
  ].join('\n');
}
