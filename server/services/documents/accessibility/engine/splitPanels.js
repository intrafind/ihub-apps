// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A page can hold the same small drawing several times, one for each place or year. The pieces of
 * such drawings often came out in figures that end in the middle of one: a value was then said
 * without the name it belongs to. Here each of them becomes a figure of its own, with its own
 * heading as its name.
 *
 * @module services/documents/accessibility/engine/splitPanels
 */
import {
  areaOf,
  common,
  gapsOf,
  heightOf,
  isBeside,
  join,
  middleOf,
  shareIn,
  widthOf
} from './boxes.js';
import { isMapLike } from './gatherMaps.js';
import { linesOf } from './legends.js';
import { nearIn, touchingIn } from './touching.js';

/** Drawings that look the same. Two can be the halves of one. */
const FEWEST_PANELS = 3;
/** Of a frame or a ring. The areas of a map have more. */
const MOST_CORNERS = 24;
/** On one ground. Fewer are the cells of a table. */
const FEWEST_SHAPES = 3;
/** In the numbers of one chart. */
const FEWEST_DIGITS = 3;
/** Points between two shapes of one drawing. */
const TOUCH = 3;
/** Points. What is thinner is a line. */
const THIN = 1.5;
/** Points. What is smaller is a bar or a sign. */
const SMALLEST_SIDE = 40;
/** Of a channel of a color. */
const PAPER = 250;
/** Of the page. */
const LARGEST = 0.3;
/** How much two sides of the same drawing differ, as a share and in points. */
const SAME = 0.08;
const SAME_POINTS = 6;
/** Of a drawing: a shape that covers so much of it is its frame or its ground. */
const FRAME_SHARE = 0.7;
/** Points from a drawing to its heading, and its letters. */
const HEADING_GAP = 40;
const LONGEST_HEADING = 80;
/** Points the headings of two drawings may stand in different places, across and up. */
const SAME_PLACE = [8, 14];

const NUMBER_ONLY = /^[^\p{L}]*$/u;
const UNIT = /^\W*(?:in|je|pro)\s+\S{1,10}\s*$/iu;

const isLarge = ({ box }) => Math.min(widthOf(box), heightOf(box)) >= SMALLEST_SIDE;
const isSameSize = (one, other) =>
  [widthOf, heightOf].every(side => {
    const [a, b] = [side(one.box), side(other.box)];
    return Math.abs(a - b) <= Math.max(SAME_POINTS, SAME * Math.max(a, b));
  });

/** The drawings that are there several times, below the frames and grounds around them. */
function repeatedIn(shapes, pageArea) {
  const clusters = touchingIn(shapes, TOUCH).filter(isLarge);
  const single = [];
  const groups = [];
  for (const cluster of clusters) {
    if (single.includes(cluster) || groups.some(group => group.includes(cluster))) continue;
    const alike = clusters.filter(other => isSameSize(cluster, other));
    const isGroup =
      alike.length >= FEWEST_PANELS &&
      areaOf(cluster.box) < LARGEST * pageArea &&
      alike.every(({ shapes: own }) => own.length > 1);
    if (isGroup) groups.push(alike);
    else single.push(cluster);
  }
  for (const { box, shapes: own } of single) {
    const inner = own.filter(shape => areaOf(shape.box) < FRAME_SHARE * areaOf(box));
    if (inner.length < own.length && inner.length) groups.push(...repeatedIn(inner, pageArea));
  }
  return groups;
}

/**
 * Round pieces reach into the next drawing with the corners of their boxes. Then the grounds or the
 * circles under them tell the drawings apart: the same large shape several times, side by side.
 */
function onSameGround(shapes, drawn, pageArea) {
  const large = shapes
    .filter(
      shape =>
        isLarge(shape) && shape.points <= MOST_CORNERS && areaOf(shape.box) < LARGEST * pageArea
    )
    .sort((a, b) => areaOf(b.box) - areaOf(a.box));
  const largeNear = nearIn(large);
  const isUnder = (other, box) => common(other.box, box) >= 0.05 * areaOf(box);
  const under = new Map();
  /** Whether a shape lies over none of a set of others. */
  const isApart = (shape, others) => {
    const { box } = shape;
    if (!under.has(shape))
      under.set(
        shape,
        largeNear(box).filter(other => isUnder(other, box))
      );
    const own = under.get(shape);
    if (own.length <= others.size) return !own.some(other => others.has(other));
    for (const other of others) if (isUnder(other, box)) return false;
    return true;
  };
  const sizeOf = ({ box }) => [widthOf(box), heightOf(box)];
  // Sizes as places: what has nearly the same one lies near it.
  const ofSize = nearIn(large, shape => [...sizeOf(shape), ...sizeOf(shape)]);
  // Drawings of one size have the same others.
  const sizes = new Set();
  const found = large
    .filter(({ box }) => {
      const size = `${widthOf(box)} ${heightOf(box)}`;
      return !sizes.has(size) && sizes.add(size);
    })
    .map(first => {
      const alike = new Set();
      const size = sizeOf(first);
      const nearly = [
        ...size.map(side => (1 - SAME) * side),
        ...size.map(side => side / (1 - SAME))
      ];
      for (const shape of ofSize(nearly, SAME_POINTS)) {
        if (isSameSize(first, shape) && isApart(shape, alike)) alike.add(shape);
      }
      return [...alike];
    })
    .filter(alike => alike.length >= FEWEST_PANELS)
    .sort((a, b) => b.length - a.length);
  const groups = [];
  const drawnNear = nearIn(drawn);
  const empty = new Set();
  const inGroups = new Set();
  for (const alike of found) {
    if (alike.some(shape => empty.has(shape))) continue;
    if (!alike.every(shape => isApart(shape, inGroups))) continue;
    // A shape belongs to the first drawing that holds it.
    const taken = new Set();
    const group = [];
    for (const ground of alike) {
      const { box } = ground;
      const isHeld = shape => areaOf(shape.box) < 0.9 * areaOf(box);
      const all = drawnNear(box).filter(shape => shareIn(shape.box, box) > 0.6);
      if (all.filter(isHeld).length < FEWEST_SHAPES) empty.add(ground);
      const held = all.filter(shape => !taken.has(shape));
      held.forEach(shape => taken.add(shape));
      const own = held.filter(isHeld);
      if (own.length < FEWEST_SHAPES) break;
      group.push({ box, shapes: own });
    }
    if (group.length < alike.length) continue;
    groups.push(group);
    alike.forEach(shape => inGroups.add(shape));
  }
  return groups;
}

/** Lines of one text start at the same place, end there, or have one middle. */
const isAligned = (one, other) =>
  [one[0] - other[0], one[2] - other[2], middleOf(one, 0) - middleOf(other, 0)].some(
    gap => Math.abs(gap) < SAME_PLACE[0]
  );

/** Lines of one text, one under the other. */
function blocksOf(lines) {
  const blocks = [];
  let open = [];
  for (const line of [...lines].sort((a, b) => b.box[3] - a.box[3])) {
    // The next lines begin further down: what is too far above this one is for them too.
    open = open.filter(({ box, size }) => gapsOf(box, line.box)[1] < 0.6 * size);
    const block = open.find(({ box, size }) => {
      const [across, up] = gapsOf(box, line.box);
      return (
        !across &&
        up < 0.6 * size &&
        Math.abs(size - line.size) < 0.05 * size &&
        isAligned(box, line.box)
      );
    });
    if (block) {
      const isSplit = /\p{Ll}-$/u.test(block.text) && /^\p{Ll}/u.test(line.text);
      const space = block.text.endsWith('-') ? '' : ' ';
      block.text = `${isSplit ? block.text.slice(0, -1) : block.text + space}${line.text}`;
      block.box = join(block.box, line.box);
    } else {
      blocks.push({ ...line });
      open.push(blocks.at(-1));
    }
  }
  return blocks;
}

/** What stands in the hole of a ring. */
const isInMiddle = (box, drawing) =>
  [widthOf, heightOf].every(
    (side, axis) => Math.abs(middleOf(box, axis) - middleOf(drawing, axis)) < 0.15 * side(drawing)
  );

/**
 * The heading of each drawing: a text that stands at the same place of most of them and says
 * something else at each. The names of bars are the same everywhere.
 *
 * @returns {Map<Object, string>}
 */
function headingsOf(panels, blocks) {
  const near = panels.map(panel =>
    blocks
      .filter(({ text, box }) => {
        const [across, up] = gapsOf(box, panel.box);
        const isOver = box[1] > middleOf(panel.box, 1);
        // Between two columns of drawings.
        const isAside = across > 0 && isBeside(box, panel.box, 1);
        return (
          text.length <= LONGEST_HEADING &&
          !NUMBER_ONLY.test(text) &&
          !UNIT.test(text) &&
          across < HEADING_GAP &&
          up < HEADING_GAP &&
          (isOver || isAside || isInMiddle(box, panel.box))
        );
      })
      .map(block => ({
        ...block,
        panel,
        places: [
          [
            middleOf(block.box, 0) - middleOf(panel.box, 0),
            middleOf(block.box, 1) - middleOf(panel.box, 1)
          ],
          [block.box[0] - panel.box[0], block.box[3] - panel.box[3]],
          [middleOf(block.box, 0) - middleOf(panel.box, 0), block.box[1] - panel.box[3]]
        ]
      }))
  );
  const all = near.flat();
  let best = [];
  for (const first of all) {
    for (let way = 0; way < first.places.length; way += 1) {
      const row = near.flatMap(own => {
        const found = own.find(
          ({ places, size }) =>
            Math.abs(size - first.size) < 0.1 * size &&
            places[way].every(
              (at, axis) => Math.abs(at - first.places[way][axis]) < SAME_PLACE[axis]
            )
        );
        return found ? [found] : [];
      });
      const isBetter =
        row.length > best.length || (row.length === best.length && first.size > best[0]?.size);
      if (new Set(row.map(({ text }) => text)).size === row.length && isBetter) best = row;
    }
  }
  if (best.length < Math.max(2, 0.6 * panels.length)) return new Map();
  return new Map(best.map(({ panel, text }) => [panel, text]));
}

/** White ground touches the next one, and nobody sees it. */
const isPaper = ({ color, isLine, isFilled }) =>
  isFilled !== false && !isLine && Array.isArray(color) && Math.min(...color) >= PAPER;

const round = value => Math.round(value * 100) / 100;

/** The drawings that stand in one column (0) or in one row (1). */
function linesIn(panels, axis) {
  const lines = [];
  for (const panel of panels) {
    const line = lines.find(
      ([first]) =>
        Math.abs(middleOf(first.box, axis) - middleOf(panel.box, axis)) < SMALLEST_SIDE / 2
    );
    if (line) line.push(panel);
    else lines.push([panel]);
  }
  return lines;
}

/** Drawings without a heading can have their name in the middle of a ring. */
function namesOf(panels, blocks) {
  const names = headedNames(panels, blocks);
  for (const panel of panels) {
    const inMiddle = blocks.find(
      ({ text, box }) => /\p{L}{3}/u.test(text) && isInMiddle(box, panel.box)
    );
    if (!names.has(panel) && inMiddle) names.set(panel, inMiddle.text);
  }
  return names;
}

/**
 * The name of each drawing. In a grid a heading can be there for a whole row, and the one of the
 * column stands over the first row only: then a drawing has both.
 */
function headedNames(panels, blocks) {
  const own = headingsOf(panels, blocks);
  if (own.size) return own;
  const columns = linesIn(panels, 0);
  const names = new Map(columns.flatMap(column => [...headingsOf(column, blocks)]));
  if (columns.length < 2 || !names.size) return names;
  for (const row of linesIn(panels, 1)) {
    const said = new Set(row.map(panel => names.get(panel)).filter(Boolean));
    if (said.size === 1) row.forEach(panel => names.set(panel, [...said][0]));
  }
  const rowNames = new Set(names.values());
  const top = columns.map(column =>
    column.reduce((one, other) => (other.box[3] > one.box[3] ? other : one))
  );
  const heads = headingsOf(
    top,
    blocks.filter(({ text }) => !rowNames.has(text))
  );
  columns.forEach((column, at) => {
    const head = heads.get(top[at]);
    for (const panel of head ? column : []) {
      if (names.has(panel)) names.set(panel, `${head}, ${names.get(panel)}`);
    }
  });
  return names;
}

const isPlain = ({ children, content = [] }, index) =>
  !children?.length && content.every(({ page, keys }) => keys && page === index);

const isWhole = ({ from, to }) => (from ?? to) === undefined;

/** Items with one key each. Only a part of a text can belong to a figure: `from`, `to`. */
const singly = item => item.keys.map(key => ({ ...item, keys: [key] }));

/** The other way round: whole texts and shapes that follow each other are one item. */
function together(items) {
  const content = [];
  for (const item of items) {
    const last = content.at(-1);
    if (last && isWhole(last) && isWhole(item)) last.keys.push(...item.keys);
    else content.push({ ...item, keys: [...item.keys] });
  }
  return content;
}

/** Drawings from the top to the bottom, and in a row from the left to the right. */
const inOrder = panels =>
  linesIn(
    [...panels].sort((a, b) => b.box[3] - a.box[3]),
    1
  ).flatMap(row => row.sort((a, b) => a.box[0] - b.box[0]));

/**
 * @param {Object[]} figures - Of one page.
 * @param {Object} page - The `Page` of `gatherCharts`.
 * @param {Function} nextId
 * @param {number[][]} [tables] - The boxes of the tables. They are read cell by cell and stay so.
 * @returns {Array<{ node: Object, name?: string }>} All drawings that are there several times, in
 *   the order they are read, or nothing when each was a figure of its own already. The figures
 *   lose what they had of them; one that has nothing left has no `content`.
 */
export function splitPanels(figures, page, nextId, tables = []) {
  const from = figures.filter(
    node => !node.isPicture && !node.alt && node.box && isPlain(node, page.index)
  );
  const homes = new Map(
    from.flatMap(node => node.content.flatMap(({ keys }) => keys.map(key => [key, node])))
  );
  if (!homes.size) return [];
  const drawn = page.shapes
    .filter(
      shape => !shape.isPicture && !isPaper(shape) && areaOf(shape.box) < 2 * LARGEST * page.area
    )
    .map(shape => (shape.roundBox ? { ...shape, box: shape.roundBox } : shape));
  const paper = new Set(page.shapes.filter(isPaper).map(({ key }) => key));
  const isIn = ({ box }, group) => group.some(panel => common(panel.box, box) > 0);
  const groups = repeatedIn(drawn, page.area);
  for (const group of onSameGround(
    page.shapes.filter(({ isPicture }) => !isPicture),
    drawn,
    page.area
  )) {
    if (!groups.some(other => group.some(panel => isIn(panel, other)))) groups.push(group);
  }
  const blocks = blocksOf(linesOf([...page.letters.values()].flat()));
  const made = [];
  for (const group of groups) {
    const ownersOf = panel =>
      new Set(panel.shapes.map(({ key }) => homes.get(key)).filter(Boolean));
    if (group.some(({ box }) => tables.some(table => shareIn(box, table) > 0.5))) continue;
    const owners = group.map(ownersOf);
    if (owners.filter(own => own.size).length < 0.5 * group.length) continue;
    const isCut =
      owners.some(own => own.size > 1) ||
      new Set(owners.flatMap(own => [...own])).size < group.length;
    if (!isCut) continue;
    const nodes = new Set(owners.flatMap(own => [...own]));
    const isOver = (one, at) =>
      group.slice(0, at).some(other => common(one.box, other.box) > 0.05 * areaOf(one.box));
    // The areas of a map can be equally large, and two maps have the same ones.
    if (group.some(isOver) || [...nodes].some(node => isMapLike(page.shapesOf(node)))) continue;
    // Nobody can tell drawings without a name apart: then they stay together.
    const names = namesOf(group, blocks);
    if (!names.size) continue;
    const distance = (box, panel) => Math.hypot(...gapsOf(box, panel.box));
    const parts = new Map(group.map(panel => [panel, []]));
    const inside = new Set(group.flatMap(panel => panel.shapes.map(({ key }) => key)));
    const others = drawn.filter(
      ({ key, box }) =>
        !inside.has(key) &&
        Math.min(widthOf(box), heightOf(box)) > THIN &&
        !group.some(panel => shareIn(panel.box, box) > 0.9 || distance(box, panel) < TOUCH)
    );
    const isUnit = key =>
      UNIT.test(
        page.letters
          .get(key)
          .map(({ code }) => String.fromCodePoint(code || 32))
          .join('')
      );
    /** The drawing a letter or a shape belongs to, when nothing else is closer to it. */
    const homeOf = item => {
      const [key] = item.keys;
      const letters = page.lettersOf({ content: [item] }).map(letter => letter.box);
      const box = letters.length ? letters.reduce(join) : page.boxOf(key);
      if (!box) return null;
      const [home, gap] = group
        .map(panel => [panel, distance(box, panel)])
        .sort(
          (one, other) => one[1] - other[1] || shareIn(box, other[0].box) - shareIn(box, one[0].box)
        )[0];
      if (!page.letters.has(key)) {
        const isGround = paper.has(key) && common(box, home.box) > 0;
        return inside.has(key) || isGround || shareIn(box, home.box) > 0.6 ? home : null;
      }
      const isCloser = isUnit(key) || !others.some(other => distance(box, other) < gap);
      return gap < HEADING_GAP && isCloser ? home : null;
    };
    const rests = new Map();
    for (const node of nodes) {
      const left = [];
      for (const item of node.content.flatMap(singly)) {
        const home = homeOf(item);
        if (home) parts.get(home).push(item);
        else left.push(item);
      }
      rests.set(node, together(left));
    }
    // Logos and codes to scan are equally large too, and the text beside them is no name of theirs.
    const isChart = items => {
      const digits = items.flatMap(({ keys: [key] }) => page.letters.get(key) || []);
      return digits.filter(({ code }) => code >= 48 && code <= 57).length >= FEWEST_DIGITS;
    };
    if ([...parts.values()].filter(isChart).length < 0.6 * group.length) continue;
    for (const [node, content] of rests) {
      node.content = content;
      if (!content.length) continue;
      node.text = page.gather({ content }).text;
      if (page.shapesOf(node).length) node.box = page.drawnBy(node).core.map(round);
      else {
        // Nothing drawn is left: these are words again.
        node.role = 'P';
        delete node.isPicture;
        node.box = page
          .lettersOf(node)
          .map(({ box }) => box)
          .reduce(join)
          .map(round);
      }
    }
    for (const panel of inOrder(group)) {
      const items = parts.get(panel);
      // What came out in no figure.
      for (const { key } of panel.shapes) {
        const shape = page.free.find(own => own.key === key);
        if (shape) items.push({ page: page.index, keys: [page.hold(shape)] });
      }
      const content = [true, false].flatMap(isText =>
        together(items.filter(({ keys: [key] }) => page.letters.has(key) === isText))
      );
      if (!content.length) continue;
      const node = { id: nextId(), role: 'Figure', isPicture: false, content };
      node.text = page.gather({ content }).text;
      node.box = page.drawnBy(node).core.map(round);
      const name = names.get(panel);
      if (name) node.name = name;
      made.push({ node, name });
    }
  }
  return made;
}
