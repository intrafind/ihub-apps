// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A map is one figure with the names on it, its scale and its legend. Its
 * title, its source and the texts of the page stay text.
 *
 * Called by `gatherCharts` for each page, after the charts.
 *
 * @module services/documents/accessibility/engine/gatherMaps
 */
import { areaOf, gapsOf, heightOf, join, shareIn, widthOf } from './boxes.js';
import { isLegendHeading, legendsIn, linesOf } from './legends.js';
import { titleBlocksOf } from './titleBlock.js';

const HEADING = /^H\d?$/;
/** Areas, streets and rivers: shapes with many corners. */
const FEWEST_AREAS = 100;
const MANY_CORNERS = 8;
/** Of the page. */
const SMALLEST_MAP = 0.08;
const LARGEST_GROUND = 0.9;
/** Points between a map and its legend. */
const LEGEND_GAP = 45;
/** The same, when the legend explains the colors of the map. */
const LEGEND_REACH = 150;
const FEWEST_COLORS = 2;
/** Entries of a legend that lies loose on a page, and how many such legends show a plan without a heading. */
const FEWEST_ENTRIES = 3;
const MANY_LEGENDS = 3;
/** Of the page: a picture that is its ground. */
const MOSTLY = 0.5;
/** Points between a map and its scale. */
const SCALE_GAP = 20;
/** Letters of a text in a legend, and of one that is only names on a map. */
const LONGEST_ENTRY = 150;
const LONGEST_NAMES = 120;
const LONGEST_TITLE = 60;
/** Of a remark. */
const FEWEST_WORDS = 6;
/** Digits of one size on a map: its values. */
const MANY_DIGITS = 20;
/** How much of the place it covers a text fills. Names all over a map fill little. */
const THIN = 0.12;
/** Areas close to a name on a map, and how large they are at most. */
const FEWEST_NEAR = 3;
const NEAR = 4;
const LARGEST_NEAR = 0.25;
/** Of a number: the largest pin it stands on. Of its sides: how alike two pins are. */
const LARGEST_PIN = 16;
const SAME_PIN = 0.05;
const FEWEST_PINS = 4;
/** Points between a heading and what stands under it. */
const TEXT_GAP = 60;
/** `1 : 750`, `Maßstab 1:10.000` */
export const SCALE =
  /(?<![\d:])1\s?:\s?\d{1,3}(?:[.\s]?\d{3})+(?!\d)|(?<![\d:])1\s?:\s?\d{3,6}(?!\d)/u;
/** `0 100 200 300 m` */
export const SCALE_BAR = /^0(?:\s+\d[\d.,]*)+\s*(?:m|km|Meter|Kilometer)$/u;

const isArea = ({ points = 0, hasCurves, isPicture, rects }) =>
  !isPicture && !rects && (points > MANY_CORNERS || hasCurves);

/** Whether shapes are the areas, streets and rivers of a map. */
export const isMapLike = shapes => {
  let count = 0;
  return shapes.some(shape => isArea(shape) && (count += 1) >= FEWEST_AREAS);
};

/** Large pictures. One can be stored in several strips, each as wide as the others. */
function groundsOf(shapes, least) {
  const grounds = [];
  for (const shape of shapes.filter(({ isPicture }) => isPicture)) {
    const { box } = shape;
    const isNext = ({ box: other }) =>
      gapsOf(box, other)[1] < 1 &&
      Math.abs(box[0] - other[0]) < 1.5 &&
      Math.abs(box[2] - other[2]) < 1.5;
    const ground = grounds.find(isNext);
    if (!ground) grounds.push({ box, strips: [shape] });
    else {
      ground.box = join(ground.box, box);
      ground.strips.push(shape);
    }
  }
  return grounds.filter(({ box }) => areaOf(box) > least);
}

/** The figures of a page that are maps, each with its place. */
function mapsAmong(figures, page) {
  const grounds = groundsOf(page.free, SMALLEST_MAP * page.area);
  const hasGround = core =>
    grounds.some(({ box }) => shareIn(core, box) > 0.9 && shareIn(box, core) > 0.5);
  return figures
    .filter(({ box, children }) => box && !children?.length)
    .map(node => ({ node, core: page.drawnBy(node).core, shapes: page.shapesOf(node) }))
    .filter(({ core }) => areaOf(core) > SMALLEST_MAP * page.area)
    .map(map => ({
      ...map,
      isDrawn: Boolean(map.node.isPlan) || isMapLike(map.shapes),
      isPicture:
        map.node.isPicture ||
        groundsOf(map.shapes, 0.5 * areaOf(map.core)).length > 0 ||
        hasGround(map.core)
    }))
    .filter(({ isPicture, isDrawn }) => isPicture || isDrawn);
}

/** A map whose ground nobody took: only some of its areas are figures. */
function lostMaps(figures, legends, page) {
  const grounds = groundsOf(page.free, SMALLEST_MAP * page.area)
    .filter(
      ({ box }) =>
        areaOf(box) < LARGEST_GROUND * page.area &&
        legends.some(legend => shareIn(legend.box, box) > 0.9)
    )
    .sort((a, b) => areaOf(b.box) - areaOf(a.box));
  const [ground] = grounds;
  if (!ground) return [];
  const own = figures.filter(
    ({ box, children }) => box && !children?.length && shareIn(box, ground.box) > 0.9
  );
  const isCovered = own.some(({ box }) => areaOf(box) > 0.5 * areaOf(ground.box));
  if (!own.length || isCovered) return [];
  const shapes = page.free.filter(
    shape =>
      ground.strips.includes(shape) || (isArea(shape) && shareIn(shape.box, ground.box) > 0.9)
  );
  return [{ node: own[0], core: ground.box, shapes, isDrawn: true, ground, added: shapes }];
}

/** A legend belongs to the map it stands in or beside. */
function isLegendOf({ box, heading, entries, isKeys }, { core, isPicture, isDrawn }, page) {
  if (shareIn(box, core) > 0.6) return !isKeys || isDrawn;
  const [across, up] = gapsOf(box, core);
  if (Math.max(across, up) > LEGEND_GAP) return false;
  const isInFrame = page.frameOf(join(core, box), []) !== undefined;
  // Names with signs beside a photo can be anything, and those with numbers are often a list.
  return Boolean(heading) || (!isKeys && !isPicture && (isInFrame || entries.length > 2));
}

/**
 * A legend that stands further away: its colors are those of the areas of the map, and no other map
 * is closer.
 */
function isKeyTo({ box, colors = [] }, map, maps) {
  const gapTo = ({ core }) => Math.max(...gapsOf(box, core));
  if (!map.isDrawn || gapTo(map) > LEGEND_REACH) return false;
  if (maps.some(other => other !== map && gapTo(other) < gapTo(map))) return false;
  map.colors ??= new Set(
    map.shapes.filter(({ isFilled }) => isFilled !== false).map(({ color }) => String(color))
  );
  const known = colors.filter(color => color !== '0,0,0' && map.colors.has(color)).length;
  return known >= FEWEST_COLORS && known >= 0.5 * colors.length;
}

/** Texts under headings that begin beside the edge of a map are no legend. */
const hasHeadings = ({ box, heading }, nodes) =>
  !heading &&
  nodes.some(node => HEADING.test(node.role) && node.box && shareIn(node.box, box) > 0.85);

/** `Einwohner je km²` right over the first entry: what the colors say. */
const isTitleOf = ({ role }, { box, size, count }, legend) =>
  role === 'P' &&
  count <= LONGEST_TITLE &&
  box[3] > legend.box[3] &&
  Math.abs(box[0] - legend.box[0]) < 1.5 * size &&
  box[1] > legend.box[3] - 1.5 * size &&
  box[1] - legend.box[3] < 0.8 * size;

/** How many signs of legends stand beside a text: so many entries came out as one. */
const signsBeside = ({ box }, legends) =>
  legends
    .flatMap(({ signs = [] }) => signs)
    .filter(sign => gapsOf(sign, box)[1] === 0 && sign[2] <= box[0] + 2).length;

/** A table or a list that is the legend with one more column, such as how many areas have a color. */
const holdsLegend = ({ role }, seen, legend) =>
  (role === 'Table' || role === 'L') &&
  legend.signs?.length > 2 &&
  signsBeside(seen, [legend]) > 0.7 * legend.signs.length &&
  heightOf(seen.box) < heightOf(legend.box) + 3 * seen.size &&
  widthOf(seen.box) < 2 * widthOf(legend.box);

/** Names of streets that came out as one text stand far from each other. */
const isScattered = ({ box, count, size }) =>
  count <= LONGEST_NAMES && 0.5 * count * size ** 2 < THIN * areaOf(box);

/** The title blocks of the sheet a map is drawn on. */
export const titleBlocksIn = (nodes, page) =>
  titleBlocksOf(nodes, node => {
    const seen = page.look(node);
    return seen && { ...seen, text: page.textOf(node) };
  });

/**
 * Each node that is a map gets `isMap`.
 *
 * @param {Object[]} nodes - Of one page.
 * @param {Object} page - The `Page` of `gatherCharts`.
 * @param {(text: string) => string|null} kindOf - What a text can be in a chart.
 * @param {number[][]} [titleBlocks] - Of the sheet: their words are no names on the map.
 * @returns {Array<{ node: Object, box: number[], parts: Object[], keys: string[] }>} `keys`: shapes
 *   that belonged to nobody.
 */
export function gatherMaps(nodes, page, kindOf, titleBlocks = []) {
  const figures = nodes.filter(
    node =>
      node.role === 'Figure' &&
      !node.isDiagram &&
      (node.content || []).every(({ page: at }) => at === page.index)
  );
  if (!figures.length) return [];
  const isWorthIt =
    figures.some(({ box }) => box && areaOf(box) > SMALLEST_MAP * page.area) ||
    groundsOf(page.free, SMALLEST_MAP * page.area).length > 0;
  if (!isWorthIt) return [];
  const legends = legendsIn(linesOf([...page.letters.values()].flat()), page.shapes, {
    hasKeys: true
  });
  const maps = mapsAmong(figures, page);
  if (!maps.length) maps.push(...lostMaps(figures, legends, page));
  const taken = new Set(maps.map(({ node }) => node));
  const found = [];
  const looks = new Map();
  const look = node => {
    if (!looks.has(node)) looks.set(node, page.look(node));
    return looks.get(node);
  };
  for (const map of maps) {
    const own = legends.filter(
      legend =>
        isKeyTo(legend, map, maps) || (isLegendOf(legend, map, page) && !hasHeadings(legend, nodes))
    );
    if (!own.length && !map.isDrawn) continue;
    map.node.isMap = true;
    // A list beside the map stays whole, also where it begins on the map.
    const others = legends.filter(legend => !own.includes(legend));
    const parts = [];
    map.texts = nodes
      .filter(node => node.role !== 'Figure' && !taken.has(node))
      .filter(node => HEADING.test(node.role) || kindOf(page.textOf(node)) === null)
      .map(look)
      .filter(Boolean);
    let box = map.ground ? join(map.core, map.node.box) : map.node.box;
    // `Riegel 10` over the lines of its box is no number of the map.
    const isOverText = seen =>
      nodes.some(
        node => node.role === 'P' && look(node) && isUnder(seen, look(node), 2 * seen.size)
      );
    const take = (node, place) => {
      taken.add(node);
      parts.push(node);
      box = join(box, place);
    };
    for (const node of nodes) {
      if (taken.has(node) || node.content?.some(({ annotation }) => annotation !== undefined))
        continue;
      if (node.role === 'Figure') {
        const isEntry = own.some(legend => shareIn(node.box, legend.box) > 0.6);
        const size = areaOf(node.box) / areaOf(map.core);
        // A small piece, or a second layer: the picture of the hills under the same map.
        const isPiece = shareIn(node.box, map.core) > 0.9 && (size < 0.3 || size > 0.9);
        if (!node.children?.length && (isEntry || isPiece)) take(node, node.box);
        continue;
      }
      const seen = look(node);
      if (!seen) continue;
      const isTitle = HEADING.test(node.role) && !isLegendHeading(page.textOf(node));
      const isWhole = own.some(legend => holdsLegend(node, seen, legend));
      const isEntry =
        !isTitle &&
        seen.count <=
          LONGEST_ENTRY * Math.max(node.children?.length || 1, signsBeside(seen, own)) &&
        (isWhole ||
          own.some(
            legend => shareIn(seen.box, legend.box) > 0.85 || isTitleOf(node, seen, legend)
          ));
      const isOther = others.some(({ box: other }) => shareIn(seen.box, other) > 0.85);
      const isOnMap = () =>
        (node.role === 'P' && isOnPin(seen, page.textOf(node), map, page)) ||
        isNameOn(node, seen, map, page, kindOf) ||
        (isValueOn(node, seen, map, page) && !isOverText(seen));
      const isInTitleBlock = titleBlocks.some(block => shareIn(seen.box, block) > 0.9);
      if (isEntry || (!isOther && !isInTitleBlock && isOnMap())) take(node, seen.box);
    }
    const keys = (map.added || []).map(shape => page.hold(shape));
    if (parts.length || keys.length) found.push({ node: map.node, box, parts, keys });
  }
  return found;
}

/** Whether two texts begin at one edge, one under the other. On a turned plan that is one height. */
const isUnder = (one, other, gap) => {
  const start = one.isTurned ? 1 : 0;
  return (
    one !== other &&
    one.isTurned === other.isTurned &&
    Math.abs(other.box[start] - one.box[start]) < 1.5 &&
    gapsOf(other.box, one.box)[1 - start] < gap
  );
};

/**
 * A number on a pin that is drawn on the map again and again, each with a number: also where two of
 * them stand right over each other, as the lines of a text do.
 */
function isOnPin({ box }, text, map, page) {
  if (!/^\d[\d.,]*$/.test(text)) return false;
  const isPin = shape =>
    !shape.isPicture &&
    shape.hasCurves &&
    shape.isFilled &&
    areaOf(shape.box) < LARGEST_PIN * areaOf(box) &&
    shareIn(box, shape.box) > 0.9;
  const pins = page.shapes.filter(isPin);
  if (!pins.length) return false;
  map.numbers ??= page
    .lettersOf(map.node)
    .filter(isDigit)
    .map(letter => letter.box);
  return pins.some(
    ({ points, box: pin }) =>
      page.shapes.filter(
        other =>
          other.points === points &&
          other.hasCurves &&
          Math.abs(widthOf(other.box) - widthOf(pin)) < SAME_PIN * widthOf(pin) &&
          Math.abs(heightOf(other.box) - heightOf(pin)) < SAME_PIN * heightOf(pin) &&
          map.numbers.some(number => shareIn(number, other.box) > 0.9)
      ).length >= FEWEST_PINS
  );
}

/** A short text on a map, not above or below it and no text of the page. */
function isNameOn(node, seen, map, page, kindOf) {
  const { core, isDrawn } = map;
  if (!isDrawn || map.node.isPicture || node.role !== 'P') return false;
  const text = page.textOf(node);
  const share = shareIn(seen.box, join(core, map.node.box));
  if (SCALE_BAR.test(text)) return Math.max(...gapsOf(seen.box, core)) < SCALE_GAP;
  if (share < 0.9) return false;
  if (SCALE.test(text) && seen.count <= LONGEST_NAMES) return true;
  // A remark in a box on a plan is no name.
  if (text.split(/\s+/).length >= FEWEST_WORDS && !isScattered(seen)) return false;
  // A page of information can lie on the same ground as its map: its texts begin at one edge.
  if (map.texts.some(other => isUnder(seen, other, TEXT_GAP))) {
    // The next one can be too far from the first.
    if (seen.isTurned && page.isTurned) map.texts.push(seen);
    return false;
  }
  const { box, size } = seen;
  const near = shape =>
    isArea(shape) &&
    areaOf(shape.box) < LARGEST_NEAR * areaOf(core) &&
    Math.max(...gapsOf(shape.box, box)) < NEAR * size;
  let count = 0;
  const isOver = page.shapes.some(shape => near(shape) && (count += 1) >= FEWEST_NEAR);
  const kind = kindOf(text);
  const isOnShape = () => page.shapes.some(shape => near({ ...shape, hasCurves: true }));
  if (kind === 'number' && seen.count < 6) return isOver || isOnShape();
  return (
    isOver &&
    (['name', 'number', 'code'].includes(kind) ||
      seen.isTurned !== page.isTurned ||
      (kind !== null && isScattered(seen)))
  );
}

const sizeOf = ({ text: { fontSize, matrix } }) => Math.round(10 * fontSize * Math.abs(matrix[3]));
const isDigit = ({ code }) => code >= 48 && code <= 57;

/**
 * `1,3 Fürth`, in the large letters of a heading: its numbers are as large as the many others that
 * are printed on the areas of the map, so it is one of them and no heading.
 */
function isValueOn(node, { box, count }, { core, isDrawn }, page) {
  if (!isDrawn || !HEADING.test(node.role) || count > LONGEST_TITLE) return false;
  if (shareIn(box, core) < 0.95) return false;
  const own = page.lettersOf(node).filter(isDigit);
  const [size] = own.map(sizeOf);
  if (!own.length || own.some(letter => sizeOf(letter) !== size)) return false;
  const all = [...page.letters.values()]
    .flat()
    .filter(
      letter => isDigit(letter) && sizeOf(letter) === size && shareIn(letter.box, core) > 0.9
    );
  return all.length - own.length >= MANY_DIGITS && all.length > 3 * own.length;
}

const contentOf = node => [...(node.content || []), ...(node.children || []).flatMap(contentOf)];
const isGray = color => {
  const parts = color.split(',').map(Number);
  return Math.max(...parts) - Math.min(...parts) < 10;
};

/**
 * Whether the legend of a map is read as loose text, without its map and without the look of its
 * signs: `Wohnbauflächen` says nothing when nobody hears that it is the red one.
 *
 * @param {Object[]} nodes - Of one page, after the maps are gathered.
 * @param {Object} page - The `Page` of `gatherCharts`.
 */
export function hasLooseLegend(nodes, page) {
  // The legend of a chart is known by its colors, also outside of its picture.
  if (page.proven.length) return false;
  const isMap = nodes.some(node => node.isMap);
  const isGround = () => groundsOf(page.shapes, MOSTLY * page.area).length > 0;
  if (!isMap && !isMapLike(page.shapes) && !isGround()) return false;
  const inFigures = new Set(
    nodes
      .filter(({ role }) => role === 'Figure')
      .flatMap(contentOf)
      .flatMap(({ keys = [] }) => keys)
  );
  const letters = [...page.letters].flatMap(([key, own]) =>
    own.map(letter => ({ letter, isLoose: !inFigures.has(key) }))
  );
  const loose = legendsIn(linesOf([...page.letters.values()].flat()), page.shapes).filter(
    ({ box, entries }) => {
      if (entries.length < 2) return false;
      const own = letters.filter(
        ({ letter }) => letter.code > 32 && shareIn(letter.box, box) > 0.9
      );
      return own.filter(({ isLoose }) => isLoose).length > 0.5 * own.length;
    }
  );
  const colors = new Set(loose.flatMap(({ colors: own = [] }) => own).filter(own => !isGray(own)));
  if (colors.size < FEWEST_COLORS) return false;
  const long = loose.filter(({ entries }) => entries.length >= FEWEST_ENTRIES).length;
  const isNamed = loose.some(({ heading }) => heading);
  return isMap ? isNamed || long > 0 : isNamed || long >= MANY_LEGENDS;
}
