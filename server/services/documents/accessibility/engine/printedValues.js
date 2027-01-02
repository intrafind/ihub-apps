// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The values of a chart that are written in it and that its description does not say, though the file
 * tells which name each of them belongs to. An author often describes only how a chart is made. The
 * values are added behind these words, and nothing of the words is changed.
 *
 * @module services/documents/accessibility/engine/printedValues
 */
import { heightOf } from './boxes.js';
import { factsOf } from './chartFacts.js';

const FEWEST_VALUES = 4;
/** Share of the values that the words and the page may leave out. */
const LEFT_OUT = 0.3;
const MOST_LETTERS = 6000;
/** Texts on a chart that are no name of a value. More of them are an explanation, or another chart. */
const MOST_NOTES = 4;
const YEAR = /^(?:19|20)\d\d$/;

const WORDS = {
  de: {
    without: names => `Ohne gedruckte Zahl: ${names.join('; ')}.`,
    notes: texts => `Weiterer Text im Bild: ${texts.join('; ')}.`,
    values: (names, list) => `Werte${names.length ? ` (${names.join(' / ')})` : ''}: ${list}.`
  },
  en: {
    without: names => `Without a printed number: ${names.join('; ')}.`,
    notes: texts => `More text in the picture: ${texts.join('; ')}.`,
    values: (names, list) => `Values${names.length ? ` (${names.join(' / ')})` : ''}: ${list}.`
  }
};

const numbersIn = text => new Set(text.match(/\d[\d.,]*\d|\d/g) || []);

/** Points, and share of the distance of two names: how close the lines of one name stand. */
const NEXT_LINE = 14;
const OF_ROW = 0.55;
/** Of the same distance: a number that stands on the level of a name. */
const OF_LEVEL = 0.4;
/** Percent of the picture: two lines that begin at the same place, and two that are on one level. */
const SAME = 3;
const AND = '(?:und|oder|bzw|and|or)';
const BROKEN = new RegExp(`(\\p{Ll})- (?!${AND}(?!\\p{L}))(?=\\p{Ll})`, 'gu');

/** The middle one of the distances between two names, in percent of the picture. */
function stepOf(names, axis) {
  const levels = names.map(({ place }) => place[axis]).sort((a, b) => a - b);
  const steps = levels
    .map((level, at) => level - levels[at - 1])
    .filter(step => step >= 1)
    .sort((a, b) => a - b);
  return steps[steps.length >> 1] ?? Infinity;
}

/**
 * The loose texts that stand between the names as if they were names, too. Null when a number stands
 * there that was taken for one of the axis, or for a part of the name: then nobody knows what else is missing.
 */
function namesWithout(names, loose, labels) {
  const spanOf = axis => {
    const all = names.map(({ place }) => place[axis]);
    return [Math.min(...all), Math.max(...all)];
  };
  const [low, high] = spanOf(1);
  const along = high - low <= SAME ? 0 : 1;
  const [[from, to], [first, last]] = [spanOf(along), spanOf(1 - along)];
  const own = loose.filter(
    ({ place }) =>
      place[along] > from &&
      place[along] < to &&
      place[1 - along] >= first - SAME &&
      place[1 - along] <= last + SAME
  );
  const near = OF_LEVEL * stepOf([...names, ...own], along);
  const isLevel = (one, other) => Math.abs(one.place[along] - other.place[along]) < near;
  // Around a pie, names stand anywhere.
  const numbers = labels.filter(({ category }) => category);
  const isInRows = numbers.every(number =>
    names.some(name => name.text === number.category && isLevel(name, number))
  );
  if (!isInRows) return [];
  const isHidden = own.some(
    ({ text, ...name }) =>
      (/\d/.test(text) && !YEAR.test(text)) ||
      labels.some(label => label.isAxis && isLevel(label, name))
  );
  return isHidden ? null : own.map(({ text }) => text);
}

/**
 * The names with all of their lines: a number stands beside one of them, and the others are loose
 * words. Null when a loose line is as close to another name.
 *
 * @returns {{ whole: Map<string, string>, without: string[] }|null} `without`: names in the same row
 *   or column that have no number.
 */
function wholeNames(names, labels, legend, height) {
  const known = new Set(legend.map(entry => entry.text ?? entry));
  const first = labels.filter(({ text }) => names.has(text));
  const isInYears = [...names].every(name => YEAR.test(name));
  const loose = labels.filter(
    ({ text, isNumber, isAxis }) =>
      (!isNumber || (isInYears && YEAR.test(text))) &&
      !isAxis &&
      !known.has(text) &&
      !names.has(text)
  );
  const reach = Math.min((NEXT_LINE / height) * 100, OF_ROW * stepOf(first, 1));
  const isNext = ({ place: [x, y] }, { place: [left, top] }) =>
    Math.abs(x - left) <= SAME && Math.abs(y - top) <= reach;
  const lines = new Map(first.map(label => [label.text, [label]]));
  for (const line of loose) {
    const near = first.filter(label => isNext(label, line));
    if (near.length > 1) return null;
    if (near.length) lines.get(near[0].text).push(line);
  }
  const whole = new Map();
  for (const name of names) {
    const own = [...(lines.get(name) || [])].sort((a, b) => a.place[1] - b.place[1]);
    const text = own.map(line => line.text).join(' ') || name;
    whole.set(name, text.replace(BROKEN, '$1'));
  }
  if (new Set(whole.values()).size < names.size) return null;
  const joined = new Set([...lines.values()].flat());
  const without = namesWithout(
    first,
    loose.filter(line => !joined.has(line)),
    labels
  );
  return without && { whole, without };
}

/**
 * The values name by name, when each number of the chart has a name of its own.
 *
 * @param {Object} facts - Of one figure, from `factsOf`.
 * @param {number} height - Of the figure, in points.
 * @returns {{ names: string[], without: string[], rows: Array<[string, string[]]> }|null} `names`: what the values of a
 *   row count, in their order.
 */
export function valueRows({ labels = [], legend = [], bars, pyramid, isMap }, height) {
  if (pyramid || isMap) return null;
  const numbers = labels.filter(
    ({ text, isNumber, isAxis, isSum }) => isNumber && !isAxis && !isSum && !YEAR.test(text)
  );
  if (numbers.length < FEWEST_VALUES || !numbers.every(({ category }) => category)) return null;
  // A share between counts says something else, such as what a part is of all.
  const shares = numbers.filter(({ text }) => text.includes('%')).length;
  if (shares && shares < numbers.length) return null;
  const isSeries = numbers.some(({ series }) => series);
  if (isSeries ? !numbers.every(({ series }) => series) : legend.length > 1) return null;
  const names = [...new Set(numbers.map(({ series = '' }) => series))];
  // A part that has a name and no number here would be missing without a word.
  if (isSeries && legend.length > names.length) return null;
  const named = new Set(numbers.map(({ category }) => category));
  const levels = labels.filter(({ text }) => named.has(text)).map(({ place }) => place[1]);
  const isLevel = levels.length > 1 && Math.max(...levels) - Math.min(...levels) <= SAME;
  const axis = bars?.isUpright || isLevel ? 0 : 1;
  const byPlace = [...numbers].sort(
    (a, b) => a.place[axis] - b.place[axis] || a.place[1 - axis] - b.place[1 - axis]
  );
  const isInRows =
    new Set(byPlace.map(({ category }) => category)).size > 1 &&
    numbers.every(({ isInField }) => isInField);
  const rows = new Map();
  for (const { text, series = '', category } of byPlace) {
    if (!rows.has(category)) rows.set(category, new Map());
    // Two numbers for one thing: one of them belongs to something else.
    if (rows.get(category).has(series)) return null;
    rows.get(category).set(series, text);
  }
  if (isSeries && [...rows.values()].some(own => own.size < names.length)) return null;
  const sides = isInRows
    ? [...names].sort((a, b) => {
        const leftOf = name => numbers.find(({ series = '' }) => series === name).place[0];
        return leftOf(a) - leftOf(b);
      })
    : names;
  const own = wholeNames(new Set(rows.keys()), labels, legend, height);
  if (!own) return null;
  const { whole, without } = own;
  const isInYears = [...rows.keys()].every(name => YEAR.test(name));
  const inOrder = isInYears ? [...rows].sort(([a], [b]) => a - b) : [...rows];
  return {
    names: isSeries ? sides : [],
    without,
    rows: inOrder.map(([name, own]) => [whole.get(name), sides.map(side => own.get(side))])
  };
}

const lettersOf = text => text.toLowerCase().replace(/[^\p{L}\p{N}%€]/gu, '');

/** What else is written on the chart and heard nowhere, such as `Number in 1,000`. */
function notesOf({ labels, legend = [], title = '' }, { names, without, rows }, heard) {
  const said = lettersOf(
    [
      heard,
      title,
      ...legend.map(entry => entry.text ?? entry),
      ...names,
      ...without,
      ...rows.flat(2)
    ].join(' ')
  );
  const notes = labels
    .filter(({ isNumber, isAxis }) => !isNumber && !isAxis)
    .map(({ text }) => text.replace(/[\s.:;]+$/, ''))
    .filter(text => lettersOf(text) && !said.includes(lettersOf(text)));
  return [...new Set(notes)];
}

/**
 * Adds the values that are written in a chart to its words.
 *
 * @param {Object[]} figures - Nodes of the plan: those with the words of the author, and those
 *   without any. Their `alt` is changed.
 * @param {Object} plan
 * @param {Object[]} pages - From `readDocument`.
 * @param {(figure: Object) => string} readBeside - What else is read on the page of a figure.
 */
export function sayPrintedValues(figures, plan, pages, readBeside) {
  const facts = factsOf(
    figures.filter(({ isMap, isDiagram }) => !isMap && !isDiagram),
    plan,
    pages
  );
  const words = WORDS[plan.language?.slice(0, 2)] || WORDS.en;
  for (const figure of figures) {
    const own = facts.get(figure.id);
    const found = own && valueRows(own, heightOf(figure.box));
    if (!found) continue;
    const notes = notesOf(own, found, `${figure.alt || ''} ${readBeside(figure)}`);
    // With the values said, nobody would look for what is still missing beside an author's words.
    const isMore = notes.length > MOST_NOTES || own.labels.some(({ isSum }) => isSum);
    if (figure.alt && isMore) continue;
    if (notes.length > MOST_NOTES) notes.length = 0;
    const said = numbersIn(`${figure.alt || ''} ${readBeside(figure)}`);
    const numbers = found.rows.flatMap(([, values]) => values);
    const quiet = numbers.filter(text => [...numbersIn(text)].some(number => !said.has(number)));
    if (quiet.length <= LEFT_OUT * numbers.length) continue;
    const list = found.rows.map(([name, values]) => `${name} ${values.join(' / ')}`).join('; ');
    if (list.length > MOST_LETTERS) continue;
    const before = (figure.alt || own.title || '').replace(/[\s\p{C}]+$/u, '').trimStart();
    figure.alt = [
      before && /[.!?:]["“”]?$/.test(before) ? before : before && `${before}.`,
      words.values(found.names, list),
      found.without.length ? words.without(found.without) : '',
      notes.length ? words.notes(notes) : ''
    ]
      .filter(Boolean)
      .join(' ');
  }
}
