// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A plan of a cemetery prints a number on each grave, and a map of trees the same sign at each tree.
 * Such numbers and signs came out as the rows of a table or as a long stream of texts. They belong to
 * the drawing. Two things prove it: each number has a field of its own, and the fields do not stand in
 * rows and columns. Where they do, the numbers count on from field to field, nothing else stands
 * with them, and paths and trees are drawn around them. Or one letter of a font of signs stands all
 * over a drawn map.
 *
 * Called by `gatherCharts` for each page, before anything else is gathered.
 *
 * @module services/documents/accessibility/engine/planNumbers
 */
import { areaOf, common, heightOf, isBeside, join, middleOf, shareIn, widthOf } from './boxes.js';
import { isMapLike } from './gatherMaps.js';
import { linesOf } from './legends.js';
import { cellsOf, textsOf } from './openTables.js';
import { nearIn } from './touching.js';

/** `119`, `120A`, `31-32`. */
const NUMBER = /^\d{1,4}\s?[A-Za-z]?(?:\s?[-–]\s?\d{1,4}\s?[A-Za-z]?)?$/;
/** One letter, but no cross or circle of a form. */
const SIGN = /^[^\d\sXxOo]$/u;
const FEWEST_NUMBERS = 20;
const FEWEST_SIGNS = 12;
/** Of the page: a field, and the map that signs stand on. */
const LARGEST_FIELD = 0.02;
const SMALLEST_MAP = 0.08;
/** Points. What is thinner is a line. */
const THIN = 2;
/** Of a field: where turned ones stand side by side, the boxes around them reach into each other. */
const REACH = 0.03;
/** Of the numbers: in a field of their own, in a field that is turned, and in line with two others. */
const MOST_IN_FIELDS = 0.6;
const MOST_TURNED = 0.5;
const MOST_IN_LINE = 0.5;
/** Of the lines of a table: then it is none. */
const MOST_OF_TABLE = 0.6;
/** In straight rows: more than the days of a month, numbers that count on, and odd shapes around. */
const FEWEST_IN_ROWS = 40;
const MOST_RUNNING = 0.8;
const MOST_ALONE = 0.95;
const FEWEST_ODD = 12;
const MANY_CORNERS = 8;
/** Points two numbers of one row or one column may differ. */
const SAME = 0.7;

const contentOf = node => [...(node.content || []), ...(node.children || []).flatMap(contentOf)];
const isOwn = (node, page) =>
  contentOf(node).every(
    ({ page: at, keys, annotation }) => keys && at === page.index && !annotation
  );

/** Whether the numbers go on by one or two from each field to the next, along the rows or the columns. */
function isRunning(found) {
  const alongs = [0, 1].map(axis => {
    const across = 1 - axis;
    const sorted = [...found].sort(
      (a, b) => a.field[across] - b.field[across] || a.field[axis] - b.field[axis]
    );
    let [pairs, runs] = [0, 0];
    sorted.slice(1).forEach((next, at) => {
      const before = sorted[at];
      if (Math.abs(next.line.box[across] - before.line.box[across]) > SAME) return;
      const step = Math.abs(parseInt(next.line.text, 10) - parseInt(before.line.text, 10));
      pairs += 1;
      if (step === 1 || step === 2) runs += 1;
    });
    return pairs > 0.5 * found.length ? runs / pairs : 0;
  });
  return Math.max(...alongs) > MOST_RUNNING;
}

/** Whether numbers that stand in straight rows are those of a plan and not of a table. */
function isUprightPlan(found, lines, page) {
  if (found.length < FEWEST_IN_ROWS || !isRunning(found)) return false;
  const values = new Set(found.map(({ line }) => parseInt(line.text, 10)));
  if (values.size < MOST_ALONE * found.length) return false;
  const place = found.map(({ field }) => field).reduce(join);
  const inside = lines.filter(({ box }) => shareIn(box, place) > 0.9);
  if (inside.filter(({ text }) => NUMBER.test(text.trim())).length < MOST_ALONE * inside.length)
    return false;
  const odd = page.shapes.filter(
    ({ box, points = 0, hasCurves, isPicture }) =>
      !isPicture &&
      (hasCurves || points >= MANY_CORNERS) &&
      Math.min(widthOf(box), heightOf(box)) > THIN &&
      common(box, place) > 0
  );
  return odd.length >= FEWEST_ODD;
}

/** The numbers of a drawn plan, each with its field, or nothing. */
function numbersIn(lines, page) {
  const numbers = lines.filter(({ text }) => NUMBER.test(text.trim()));
  if (numbers.length < FEWEST_NUMBERS) return [];
  const fieldsNear = nearIn(
    page.shapes.filter(
      ({ box, points = 0, isPicture, isLine, isFilled }) =>
        !isPicture &&
        points > 3 &&
        (!isLine || isFilled !== false || points > 4) &&
        Math.min(widthOf(box), heightOf(box)) > THIN &&
        areaOf(box) < LARGEST_FIELD * page.area
    )
  );
  const taken = new Set();
  const found = numbers.flatMap(line => {
    const fields = fieldsNear(line.box).filter(
      ({ box }) => isBeside(line.box, box, 0) && isBeside(line.box, box, 1)
    );
    if (!fields.length) return [];
    const field = fields.reduce((one, other) =>
      areaOf(other.box) < areaOf(one.box) ? other : one
    );
    if (taken.has(String(field.box))) return [];
    taken.add(String(field.box));
    return [{ line, field: field.box }];
  });
  if (found.length < Math.max(FEWEST_NUMBERS, MOST_IN_FIELDS * numbers.length)) return [];
  if (isUprightPlan(found, lines, page)) return found;
  const othersNear = nearIn(found, ({ field }) => field);
  const isTurned = ({ field }) =>
    othersNear(field).some(
      other => other.field !== field && common(other.field, field) > REACH * areaOf(field)
    );
  if (found.filter(isTurned).length < MOST_TURNED * found.length) return [];
  const isInLine = ({ line: { box } }) => {
    const others = found.filter(({ line }) => line.box !== box).map(({ line }) => line.box);
    return (
      others.some(other => Math.abs(other[1] - box[1]) < SAME) &&
      others.some(other =>
        [other[0] - box[0], other[2] - box[2], middleOf(other, 0) - middleOf(box, 0)].some(
          gap => Math.abs(gap) < SAME
        )
      )
    );
  };
  return found.filter(isInLine).length < MOST_IN_LINE * found.length ? found : [];
}

/** Of many equal signs: on which map they stand. */
function signsOn(lines, maps) {
  const counts = new Map();
  for (const { text } of lines) counts.set(text, (counts.get(text) || 0) + 1);
  const signs = lines.filter(({ text }) => SIGN.test(text) && counts.get(text) >= FEWEST_SIGNS);
  return maps
    .map(map => ({ map, own: signs.filter(({ box }) => shareIn(box, map.box) > 0.9) }))
    .filter(({ own }) => own.length >= FEWEST_SIGNS);
}

/**
 * Puts the numbers and signs of a plan into its figure.
 *
 * @param {Object[]} nodes - Of one page.
 * @param {Object} page - The `Page` of `gatherCharts`.
 * @param {Function} nextId
 * @returns {Array<{ figure: Object, tables: Array<{ table: Object, texts: Object[] }>,
 *   parts: Object[] }>} `tables`: with the texts that stand in their place. `parts`: texts that are in
 *   the figure now.
 */
export function gatherPlanNumbers(nodes, page, nextId) {
  const loose = nodes.filter(node => ['P', 'Table'].includes(node.role) && isOwn(node, page));
  if (!loose.length) return [];
  const linesOfNode = new Map(loose.map(node => [node, linesOf(page.lettersOf(node))]));
  const lines = [...linesOfNode.values()].flat();
  if (lines.length < FEWEST_SIGNS) return [];
  const figures = nodes.filter(
    node => node.role === 'Figure' && node.box && !node.children?.length && isOwn(node, page)
  );
  const found = [];
  const gone = new Set();
  const gather = (figure, place, isPart) => {
    const tables = [];
    const parts = [];
    for (const [node, own] of linesOfNode) {
      if (gone.has(node) || !own.length) continue;
      const inside = own.filter(line => isPart(line.text.trim()) && shareIn(line.box, place) > 0.9);
      if (node.role === 'P') {
        if (inside.length === own.length) parts.push(node);
      } else if (inside.length > MOST_OF_TABLE * own.length) {
        const cells = cellsOf(node).flatMap(cell => textsOf(cell, page, nextId));
        const isIn = text =>
          linesOf(page.lettersOf(text)).every(
            line => isPart(line.text.trim()) && shareIn(line.box, place) > 0.9
          );
        tables.push({ table: node, texts: cells.filter(text => !isIn(text)) });
        parts.push(...cells.filter(isIn));
      }
    }
    for (const node of [...parts, ...tables.map(({ table }) => table)]) gone.add(node);
    const content = [...contentOf(figure), ...parts.flatMap(contentOf)];
    figure.content = content;
    figure.text = page.spelled({ content });
    figure.box = [
      figure.box,
      ...parts.flatMap(part => page.lettersOf(part).map(({ box }) => box))
    ].reduce(join);
    found.push({ figure, tables, parts });
  };
  const numbers = numbersIn(lines, page);
  if (numbers.length) {
    const place = numbers.map(({ field }) => field).reduce(join);
    const [figure] = figures
      .filter(({ box }) => common(box, place) > 0.3 * areaOf(place))
      .sort((a, b) => common(b.box, place) - common(a.box, place));
    if (figure) {
      figure.isPlan = true;
      gather(figure, place, text => NUMBER.test(text));
    }
  }
  const maps = figures.filter(
    figure => areaOf(figure.box) > SMALLEST_MAP * page.area && isMapLike(page.shapesOf(figure))
  );
  for (const { map, own } of maps.length ? signsOn(lines, maps) : []) {
    const signs = new Set(own.map(({ text }) => text.trim()));
    gather(map, map.box, text => signs.has(text));
  }
  return found;
}
