// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A chart of level bars with a name for each row and the number of each bar written beside it: one
 * column of names, and on one side of it, or on both, one number in each row. Then the file itself
 * says which number belongs to which name, whatever the bars look like.
 *
 * Called by `chartFacts` for the labels of a figure.
 *
 * @module services/documents/accessibility/engine/namedRows
 */
import { heightOf, middleOf, widthOf } from './boxes.js';

const FEWEST_ROWS = 4;
/** Of the rows: so many have a number on a side that has any. */
const MOSTLY_FULL = 0.9;
/** In heights of a letter: how far the names of one column may be off, and a number off its name. */
const SAME_COLUMN = 0.8;
const SAME_ROW = 0.45;
/** In heights of a letter: how far over the first row the name of a side stands. */
const OVER = 4;
/** Of its height: a raised `2` behind `km`. */
const RAISED = 0.85;

const LEFT = -1;
const RIGHT = 1;
const NONE = Object.freeze({ rows: [], raised: [] });
const SQUARED = { 2: '²', 3: '³' };

/** The names that stand in one column: their left ends, their middles or their right ends are one. */
function columnOf(names) {
  const ends = [({ box }) => box[0], ({ box }) => middleOf(box, 0), ({ box }) => box[2]];
  return ends
    .flatMap(end =>
      names.map(({ size, ...one }) =>
        names.filter(other => Math.abs(end(other) - end(one)) < SAME_COLUMN * size)
      )
    )
    .reduce((best, own) => (own.length > best.length ? own : best), []);
}

/** `Area in 1,000 km²` over the numbers of a side, or null when none or several texts stand there. */
function headOver(labels, side, column, top) {
  const [left, right] = [
    Math.min(...column.map(({ box }) => box[0])),
    Math.max(...column.map(({ box }) => box[2]))
  ];
  const middle = (left + right) / 2;
  const isOver = ({ box, size }) => box[1] >= top && box[1] - top < OVER * size;
  const heads = labels.filter(
    label => !label.isNumber && isOver(label) && Math.sign(middleOf(label.box, 0) - middle) === side
  );
  if (heads.length !== 1) return null;
  const [head] = heads;
  const raised = labels.find(
    ({ text, box, size }) =>
      SQUARED[text] &&
      size < RAISED * head.size &&
      Math.abs(box[0] - head.box[2]) < 0.3 * head.size &&
      box[1] > head.box[1]
  );
  return { text: `${head.text}${raised ? SQUARED[raised.text] : ''}`, raised };
}

/**
 * @param {Array<{ text: string, box: number[], size: number, isNumber: boolean, isAxis?: boolean }>}
 *   labels - Of a chart.
 * @param {(text: string) => boolean} isYear
 * @returns {{ rows: Array<{ label: Object, category: string, series?: string }>, raised: Object[] }}
 *   `rows`: the numbers with the name of their row and, with numbers on both sides, that of their side.
 *   Empty when one number or one row does not fit. `raised`: labels that are a part of such a name.
 */
export function namedRows(labels, isYear) {
  const level = labels.filter(({ box, text }) => text.length < 3 || widthOf(box) > heightOf(box));
  const names = level.filter(
    ({ text, isNumber, isAxis }) => !isNumber && !isAxis && /\p{L}{2}/u.test(text)
  );
  const column = columnOf(names);
  if (column.length < FEWEST_ROWS) return NONE;
  const [low, high] = [
    Math.min(...column.map(({ box }) => box[1])),
    Math.max(...column.map(({ box }) => box[3]))
  ];
  const isBeside = ({ box }) => middleOf(box, 1) > low && middleOf(box, 1) < high;
  // Other words between the rows are names, too, and nobody knows of what.
  if (labels.some(label => !label.isNumber && isBeside(label) && !column.includes(label)))
    return NONE;
  const numbers = labels.filter(label => label.isNumber && isBeside(label));
  if (numbers.some(({ isSum }) => isSum) || numbers.every(({ isAxis }) => isAxis)) return NONE;
  if (numbers.every(({ text }) => isYear(text))) return NONE;
  const found = [];
  const rows = new Map(column.map(name => [name, new Map()]));
  for (const label of numbers) {
    const own = column.filter(
      ({ box, size }) => Math.abs(middleOf(box, 1) - middleOf(label.box, 1)) < SAME_ROW * size
    );
    if (own.length !== 1) return NONE;
    const [name] = own;
    const side = label.box[0] >= name.box[2] ? RIGHT : label.box[2] <= name.box[0] ? LEFT : 0;
    if (!side || rows.get(name).has(side)) return NONE;
    rows.get(name).set(side, label);
    found.push({ label, category: name.text, side });
  }
  const sides = [LEFT, RIGHT].filter(side => found.some(own => own.side === side));
  // `71.4`, `71.3`, `71.2` under each other look like an axis. They are none when every name has one.
  const fewest = numbers.some(({ isAxis }) => isAxis) ? 1 : MOSTLY_FULL;
  const isFull = side => found.filter(own => own.side === side).length >= fewest * column.length;
  if (!sides.length || !sides.every(isFull)) return NONE;
  if (new Set(column.map(({ text }) => text)).size < column.length) return NONE;
  if (sides.length === 1)
    return { rows: found.map(({ label, category }) => ({ label, category })), raised: [] };
  const heads = new Map(sides.map(side => [side, headOver(labels, side, column, high)]));
  // Two numbers for one name say nothing when nobody knows what each of them counts.
  if ([...heads.values()].some(head => !head)) return NONE;
  return {
    rows: found.map(({ label, category, side }) => ({
      label,
      category,
      series: heads.get(side).text
    })),
    raised: [...heads.values()].flatMap(({ raised }) => raised || [])
  };
}
