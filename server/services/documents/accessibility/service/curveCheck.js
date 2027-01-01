// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Compares the values that a model read off an axis with the curves as they are drawn in the file.
 * What the drawing confirms is no guess any more.
 *
 * @module services/documents/accessibility/service/curveCheck
 */
import { valueOf } from '../engine/chartFacts.js';

const YEAR = /^(?:19|20)\d\d$/;
/** Of the height of the axis: so far off a value read by eye can be, and from here on it is wrong. */
const RIGHT = 0.03;
const WRONG = 0.1;
/** So close to the highest or lowest point of a curve another one says it as well. */
const SAME_HEIGHT = 0.06;
/** A turn of a curve this far from the straight line between two values that are said is missing. */
const MISSED = 0.15;
/** Points: how even the years below a chart stand. */
const EVEN = 2;

const lettersOf = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** The height of a curve at a place, or nothing beside its ends. */
function heightAt(course, x) {
  const [first, last] = [course[0], course.at(-1)];
  if (x < first[0] - EVEN || x > last[0] + EVEN) return undefined;
  const next = course.findIndex(([own]) => own >= x);
  if (next < 0) return last[1];
  if (next === 0) return first[1];
  const [[x0, y0], [x1, y1]] = [course[next - 1], course[next]];
  return x1 === x0 ? y1 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
}

/** Where a name stands below the curves. Years between two written ones are at even steps. */
function placesOf(marks) {
  const rows = [...Map.groupBy(marks, ({ y }) => Math.round(y / 3)).values()];
  const years = rows
    .map(row => row.filter(({ text }) => YEAR.test(text)).sort((a, b) => a.x - b.x))
    .sort((a, b) => b.length - a.length)[0];
  let yearAt = null;
  if (years?.length > 1) {
    const [first, last] = [years[0], years.at(-1)];
    const step = (last.x - first.x) / (Number(last.text) - Number(first.text));
    const at = year => first.x + (year - Number(first.text)) * step;
    if (step > 0 && years.every(({ text, x }) => Math.abs(at(Number(text)) - x) < EVEN))
      yearAt = at;
  }
  return name => {
    const own = marks.filter(({ text }) => lettersOf(text) === lettersOf(name));
    if (own.length === 1) return own[0].x;
    return YEAR.test(name.trim()) && yearAt ? yearAt(Number(name)) : undefined;
  };
}

/** The curves with the values that are said of them, and whether one value has no place on any. */
function saidOn(values, { curves, marks }) {
  const placeOf = placesOf(marks);
  const own = curves.map(curve => ({ ...curve, said: [] }));
  let isOpen = false;
  for (const value of values) {
    const names = [value.series, value.category];
    const at = names.findIndex(name =>
      own.some(({ series }) => series && lettersOf(series) === lettersOf(name))
    );
    const curve =
      own.length === 1 && at < 0
        ? own[0]
        : own.find(({ series }) => at >= 0 && lettersOf(series) === lettersOf(names[at]));
    const places = (at < 0 ? names : [names[1 - at]]).map(placeOf).filter(Number.isFinite);
    const height = curve && places.length === 1 ? heightAt(curve.course, places[0]) : undefined;
    const size = value.value === null ? NaN : valueOf(value.value);
    if (height === undefined || !Number.isFinite(size)) {
      if (value.from !== 'label' || value.value === null) isOpen = true;
      continue;
    }
    curve.said.push({ value, size, height, x: places[0] });
  }
  return { own, isOpen };
}

const highestOf = course => Math.max(...course.map(([, y]) => y));

/**
 * The curves whose highest point nobody says, although values are given for them.
 *
 * @returns {string[]} Their names; empty for a curve without one.
 */
export function peaksLeftOut(values, { curves: drawn }) {
  if (!drawn || !values.length) return [];
  const entries = values.map(value => ({
    series: String(value?.series ?? ''),
    category: String(value?.category ?? ''),
    value: value?.value === undefined || value.value === '' ? null : String(value.value),
    from: value?.from
  }));
  const perPart = Math.min(
    ...drawn.scales.map(({ perPoint, low, high }) => Math.abs(perPoint / (high - low)))
  );
  return saidOn(entries, drawn)
    .own.filter(({ said, course }) => {
      const top = highestOf(course);
      return said.length && !said.some(({ height }) => (top - height) * perPart < SAME_HEIGHT);
    })
    .map(({ series }) => series || '');
}

/**
 * @param {Object[]} values - `{ series, category, value, from }`
 * @param {{ curves?: Object }} facts - From `engine/chartFacts.js`.
 * @returns {{ isProven: boolean, wrong: Object[] }} `isProven`: each value that was read by eye stands on its curve,
 *   and the ends, the highest and the lowest point of every curve are said. `wrong`: values far away
 *   from their curve.
 */
export function againstCurves(values, { curves: drawn }) {
  const none = { isProven: false, wrong: [] };
  if (!drawn || !values.length) return none;
  const { scales } = drawn;
  const { own, isOpen } = saidOn(values, drawn);
  const wrong = [];
  let isProven = !isOpen;
  for (const { said, course } of own) {
    // With two axes, one of them is that of this curve.
    const offs = scales.map(({ perPoint, zero, low, high }) => ({
      far: said.map(
        ({ size, height }) => Math.abs(size - (height - zero) * perPoint) / (high - low)
      ),
      perPart: perPoint / (high - low)
    }));
    const sum = ({ far }) => far.reduce((all, one) => all + one, 0);
    const [{ far, perPart }] = offs.sort((a, b) => sum(a) - sum(b));
    wrong.push(...said.filter((_, at) => far[at] > WRONG).map(({ value }) => value));
    const ys = course.map(([, y]) => y);
    const isSaid = y => said.some(({ height }) => Math.abs((height - y) * perPart) < SAME_HEIGHT);
    const points = [ys[0], ys.at(-1), Math.min(...ys), Math.max(...ys)];
    const line = said.map(({ x, height }) => [x, height]).sort((a, b) => a[0] - b[0]);
    const isFollowed = course.every(([x, y]) => {
      const height = line.length ? heightAt(line, x) : undefined;
      return height === undefined || Math.abs((height - y) * perPart) < MISSED;
    });
    if (!isFollowed || !far.every(off => off <= RIGHT) || !points.every(isSaid)) isProven = false;
  }
  return { isProven, wrong };
}
