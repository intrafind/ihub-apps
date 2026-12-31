// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What an age pyramid shows, measured from its bars: the age with most people on each side, and the
 * ages with clearly fewer than before and after. Nobody can read a hundred thin bars by eye.
 *
 * @module services/documents/accessibility/engine/pyramid
 */
import { middleOf } from './boxes.js';

/** Bars on one side, and written ages. */
const FEWEST_ROWS = 10;
const FEWEST_AGES = 4;
/** `7`, `7-8`, `28.29`. */
const AGE = /^(\d{1,3})(?:\s?[-–.]\s?\d{1,3})?$/;
/** Of the step from age to age: how far a written age or a bar may be off its place. */
const WRITTEN_OFF = 0.35;
const OFF_ITS_ROW = 0.2;
const MOST_OFFSET = 0.4;
/** Points between the line where both sides meet and the bars that begin there. */
const AT_BASE = 1.5;
/** Of the lower one of the two tops around it: a dip has less than this. */
const DIP = 0.65;
/** Of the longest bar: a top that counts for a dip, and a bar that may be too short to be drawn. */
const TOP = 0.3;
const TINY = 0.05;
/** Share of the bars that may begin at the middle without being of the first part. */
const FEW = 0.2;
const MOST_DIPS = 3;
/** Values are said in steps of this part of the step of the axis. */
const FINE = 20;

/** Whether a place is a whole number of rows away, when all are off by `offset`. */
const isNear = (place, offset) =>
  Math.abs(place - offset - Math.round(place - offset)) < OFF_ITS_ROW;

/** `800 … 0 … 800` in one row: the place of its zero, and the points and the step of a number. */
function axisOf(labels) {
  const numbers = labels
    .filter(({ isAxis }) => isAxis)
    .map(({ box, size, value }) => ({ x: middleOf(box, 0), y: middleOf(box, 1), size, value }));
  for (const zero of numbers.filter(({ value }) => value === 0)) {
    const row = numbers.filter(({ y }) => Math.abs(y - zero.y) < 0.3 * zero.size);
    const own = side => row.filter(({ x, value }) => value && Math.sign(x - zero.x) === side);
    const [left, right] = [own(-1), own(1)];
    if (left.length < 2 || right.length < 2) continue;
    const scales = [...left, ...right].map(({ x, value }) => Math.abs((x - zero.x) / value));
    if (Math.min(...scales) < 0.95 * Math.max(...scales)) continue;
    const scale = scales.reduce((sum, one) => sum + one) / scales.length;
    const step = Math.min(...row.map(({ value }) => Math.abs(value) || Infinity));
    return { zero: zero.x, scale, step };
  }
  return null;
}

/** The age at each height, from the written ones. They must stand at even distances. */
function agesOf(labels) {
  const found = labels
    .filter(({ isAxis, text }) => !isAxis && AGE.test(text))
    .map(({ text, box }) => ({ age: Number(text.match(AGE)[1]), at: middleOf(box, 1), box }));
  const columns = found.map(one =>
    found.filter(({ box }) =>
      [box[0] - one.box[0], box[2] - one.box[2]].some(gap => Math.abs(gap) < 3)
    )
  );
  const own = columns.sort((a, b) => b.length - a.length)[0]?.sort((a, b) => a.age - b.age) || [];
  if (own.length < FEWEST_AGES) return null;
  const [first, last] = [own[0], own.at(-1)];
  const step = (last.at - first.at) / (last.age - first.age);
  const ageAt = at => first.age + (at - first.at) / step;
  return step && Number.isFinite(step) ? { ageAt, written: own } : null;
}

/** The places in a row of values that are clearly lower than the tops before and after them. */
function dipsIn(values, peak, from = 0, to = values.length - 1) {
  let best = null;
  for (let at = from + 1; at < to; at += 1) {
    const top = Math.min(
      Math.max(...values.slice(from, at)),
      Math.max(...values.slice(at + 1, to + 1))
    );
    const share = values[at] / top;
    if (top >= TOP * peak && share <= DIP && !(best?.share <= share)) best = { at, share };
  }
  if (!best) return [];
  return [...dipsIn(values, peak, from, best.at), best, ...dipsIn(values, peak, best.at, to)];
}

/**
 * @param {Object[]} bars - `{ box, color }`
 * @param {Object[]} labels - `{ text, box, size, isAxis, value }`
 * @param {(bar: Object) => string|undefined} nameOf - The name of its color in the legend.
 * @returns {{ years: number, sides: Array<{ name: string, isLeft: boolean, peak: Object,
 *   dips: Object[], more?: { name: string, age: number } }> }|null} `years`: how many ages one bar
 *   stands for. `peak` and each of `dips` have an `age` and a `value`, with everything that is drawn
 *   on this side. `more`: a second part of the bars, and the age where it is longest. Null for any
 *   other drawing, and for a pyramid that cannot be measured for sure.
 */
export function pyramidOf(bars, labels, nameOf) {
  const axis = axisOf(labels);
  const ages = axis && agesOf(labels);
  if (!ages) return null;
  const { zero, scale, step } = axis;
  const isLeft = ({ box }) => middleOf(box, 0) < zero;
  const isAtBase = ({ box }) =>
    Math.min(Math.abs(box[0] - zero), Math.abs(box[2] - zero)) < AT_BASE;
  const thick = bars.map(({ box }) => box[3] - box[1]).sort((a, b) => a - b)[bars.length >> 1];
  const own = bars.filter(({ box }) => Math.abs(box[3] - box[1] - thick) <= 1.5);
  const places = own.map(({ box }) => middleOf(box, 1)).sort((a, b) => a - b);
  const gaps = places
    .slice(1)
    .map((at, index) => at - places[index])
    .filter(gap => gap > 0.5 * thick)
    .sort((a, b) => a - b);
  if (gaps.length < FEWEST_ROWS) return null;
  const rowOf = Math.abs(ages.ageAt(gaps[gaps.length >> 1]) - ages.ageAt(0));
  const years = Math.round(rowOf);
  if (!years || Math.abs(rowOf - years) > 0.2 * years) return null;
  const start = ages.written[0].age;
  const placeOf = at => (ages.ageAt(at) - start) / years;
  const isWritten = ({ at, age }) =>
    Number.isInteger((age - start) / years) && Math.abs(ages.ageAt(at) - age) < WRITTEN_OFF * years;
  if (!ages.written.every(isWritten)) return null;
  // Digits do not stand in the middle of their line: all bars are off by the same bit.
  const offsets = own
    .map(({ box }) => placeOf(middleOf(box, 1)))
    .map(place => place - Math.round(place))
    .sort((a, b) => a - b);
  const offset = offsets[offsets.length >> 1];
  if (Math.abs(offset) > MOST_OFFSET) return null;
  if (!own.every(({ box }) => isNear(placeOf(middleOf(box, 1)), offset))) return null;
  const ageOf = ({ box }) => start + years * Math.round(placeOf(middleOf(box, 1)) - offset);
  const rounded = points => (Math.round((points / scale / step) * FINE) * step) / FINE;
  const sides = [];
  for (const side of [true, false]) {
    const all = own.filter(bar => isLeft(bar) === side);
    // Where nobody is left of the one part, the other one begins at the middle.
    const inner = [...Map.groupBy(all.filter(isAtBase), nameOf)].sort(
      ([, a], [, b]) => b.length - a.length
    );
    const name = inner[0]?.[0];
    const others = all.filter(bar => nameOf(bar) !== name);
    const more = new Set(others.map(nameOf));
    if (!name || more.size > 1 || more.has(undefined)) return null;
    if (inner[1]?.[1].length > FEW * all.length) return null;
    const lengths = new Map();
    for (const bar of all) {
      const length = Math.max(...[bar.box[0], bar.box[2]].map(x => Math.abs(x - zero)));
      lengths.set(ageOf(bar), Math.max(length, lengths.get(ageOf(bar)) || 0));
    }
    if (lengths.size < FEWEST_ROWS) return null;
    const known = [...lengths.keys()].sort((a, b) => a - b);
    const longest = Math.max(...lengths.values());
    const rows = [];
    for (let age = known[0]; age <= known.at(-1); age += years) {
      // A bar that was not found: only among the shortest ones it says nothing.
      if (!lengths.has(age) && !(lengths.get(age - years) < TINY * longest)) return null;
      rows.push({ age, length: lengths.get(age) || 0 });
    }
    const said = ({ age, length }) => ({ age, value: rounded(length) });
    const dips = dipsIn(
      rows.map(({ length }) => length),
      longest
    )
      .sort((a, b) => a.share - b.share)
      .slice(0, MOST_DIPS)
      .sort((a, b) => a.at - b.at);
    const widest = others.reduce(
      (best, bar) => (!best || bar.box[2] - bar.box[0] > best.box[2] - best.box[0] ? bar : best),
      null
    );
    sides.push({
      name,
      isLeft: side,
      peak: said(rows.find(({ length }) => length === longest)),
      dips: dips.map(({ at }) => said(rows[at])),
      ...(widest ? { more: { name: nameOf(widest), age: ageOf(widest) } } : {})
    });
  }
  return sides[0].name === sides[1].name ? null : { years, sides };
}
