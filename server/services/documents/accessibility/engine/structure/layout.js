// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The order in which a page is read, and its paragraphs.
 *
 * The page is cut where nothing stands: level gaps part what is above from what
 * is below, upright gaps part columns. Where both cuts are possible the order in
 * which the file draws its text decides, because most programs write a text in
 * the order it was written.
 *
 * An item is a line of text `{ box, order, line }` or something that is not cut
 * `{ box, order, atom }`: a table, a figure, a box with text of its own.
 *
 * @module services/documents/accessibility/engine/structure/layout
 */
import { around } from '../boxes.js';
import { areCards } from './cards.js';
import {
  addTo,
  boxOf,
  isBold,
  last,
  leastOf,
  lineOf,
  median,
  mostOf,
  NO_ORDER,
  shareBefore,
  sharesColor
} from './glyphs.js';
import { levelTableOf, wrappedTableOf } from './alignedRows.js';
import { entryNumber, MONTH } from './headings.js';
import { clustersOf } from './shapes.js';
import { isNumeric, textTableOf } from './textTable.js';

const DEEPEST = 12;
const LEADERS = /(?:[.·…_]\s?){4,}\s?(?:\d{1,4}|[ivxl]{1,6})$/;
const sizeOf = items => median(items.flatMap(({ line }) => (line ? [line.size] : []))) || 10;

/** The number of an entry, a box to tick, or both, without the text of the entry. */
const SIGN = /^(?:\(?(?:\d{1,2}|[a-z])[.)])? ?[□☐☑☒■◻◯○\uE000-\uF8FF]?$/u;

/** Items that stand beside each other, from the top. */
function bandsOf(items) {
  const measured = items
    .map(item => {
      const room = 0.12 * Math.min(item.box[3] - item.box[1], 20);
      return { item, top: item.box[3] - room, low: item.box[1] + room };
    })
    .sort((a, b) => b.top - a.top);
  const bands = [];
  for (const { item, top, low } of measured) {
    const band = last(bands);
    if (band && top > band.low) {
      band.items.push(item);
      band.low = Math.min(band.low, low);
    } else bands.push({ items: [item], top, low });
  }
  for (const band of bands) band.spans = spansOf(band.items);
  return bands;
}

/** The only line on a coloured bar is as wide as the bar: a heading across the columns around it. */
function spreadOnBar(band, bars, items) {
  const [{ line }] = band.items;
  if (band.items.length > 1 || !line || line.turn || !/\p{L}{3}/u.test(line.text)) return;
  const isOn = ([l, b, r, t], { box }) =>
    box[2] > l && box[0] < r && (box[1] + box[3]) / 2 > b && (box[1] + box[3]) / 2 < t;
  const own = bars.find(bar => isOn(bar, band.items[0]) && bar[3] - bar[1] < 2.6 * line.size);
  const isAlone = own && items.every(item => item === band.items[0] || !isOn(own, item));
  if (isAlone) band.spans = mergedSpans([...band.spans, [own[0], own[2]]]);
}

/** Where along the line something stands, as stretches that do not touch. */
const spansOf = items => mergedSpans(items.map(({ box }) => [box[0], box[2]]));

function mergedSpans(spans) {
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [from, to] of sorted) {
    const span = last(merged);
    if (span && from <= span[1]) span[1] = Math.max(span[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

const guttersOf = (spans, room) => {
  const gutters = [];
  for (let index = 1; index < spans.length; index += 1) {
    if (spans[index][0] - spans[index - 1][1] >= room) {
      gutters.push([spans[index - 1][1], spans[index][0]]);
    }
  }
  return gutters;
};

/** Whether a sentence goes on from one band to the next, with one line in each. */
function isTorn(above, below) {
  const [[line, ...more], [next, ...others]] = [above, below].map(band =>
    band ? band.items.map(item => item.line) : []
  );
  if (!line || !next || more.length || others.length) return false;
  return isOpen(line) && startsSmall(next) && line.base - next.base < 1.7 * line.size;
}

/** Neighbouring bands that have a gutter in common, and those between that have none. */
function groupsOf(bands, room, size, level) {
  const groups = [];
  let group = null;
  for (const band of bands) {
    const own = guttersOf(band.spans, room);
    if (group) {
      const spans = mergedSpans([...group.spans, ...band.spans]);
      const gutters = guttersOf(spans, room);
      if (group.isWide ? gutters.length > 0 : !own.length) {
        group.bands.push(band);
        group.spans = spans;
        continue;
      }
    }
    const next = { bands: [band], spans: band.spans, isWide: own.length > 0 };
    if (group && next.isWide && !group.isWide) {
      // A right column that starts higher than the left one.
      const higher = [];
      let { spans } = next;
      while (group.bands.length) {
        const before = last(group.bands);
        const all = mergedSpans([...spans, ...before.spans]);
        const gutters = guttersOf(all, room);
        const isRight = gutters.length && before.spans[0][0] >= gutters[0][1] - 0.1;
        const isNear = before.low - (higher[0] || next.bands[0]).top < 2 * size;
        if (!isRight || !isNear) break;
        higher.unshift(group.bands.pop());
        spans = all;
      }
      // The end of a sentence stays with its start.
      while (higher.length && isTorn(last(group.bands), higher[0]))
        group.bands.push(higher.shift());
      next.bands.unshift(...higher);
      next.spans = mergedSpans(next.bands.flatMap(({ spans: own }) => own));
      if (!group.bands.length) groups.pop();
      else group.spans = mergedSpans(group.bands.flatMap(({ spans }) => spans));
    }
    if (group?.isWide && !next.isWide) {
      // Names and values far below the left column alone are columns of their own.
      const tail = moveTail(group, next, room, size, level);
      if (tail) addTo(groups, groupsOf(tail, room, size, level));
    }
    group = next;
    groups.push(group);
  }
  return groups;
}

/** Whether a line is drawn across a gutter between two bands. */
const isRuledOff = (level, high, low, gutter, size) =>
  level.some(
    ({ at, from, to, isEdge }) =>
      !isEdge &&
      at < high + 2 &&
      at > low - 2 &&
      from < gutter[0] - 2 * size &&
      to > gutter[1] + 2 * size
  );

/**
 * A heading below two columns belongs to what comes after them, not to the left column. The end
 * of a longer left column does not: it goes on without a gap wider than those above it.
 *
 * @returns {Object[]|null} Bands far below that have gaps of their own: they are no part of either.
 */
function moveTail(group, next, room, size, level) {
  const { bands } = group;
  const gutter = guttersOf(group.spans, room)[0];
  if (!gutter) return null;
  const isLeft = ({ spans }) => last(spans)[1] <= gutter[0] + 0.1;
  const final = bands.findLastIndex(band => !isLeft(band));
  if (final < 0 || final === bands.length - 1) return null;
  const above = bands.slice(0, final + 1).flatMap(({ items }) => items);
  const columns = columnsOf(above, [gutter]);
  const right = columns[1];
  const woven = shareBefore(...columns) ?? 1;
  const isWoven = woven > 0.2 && woven < 0.8 && columns.every(isProse);
  const gapAt = at => bands[at - 1].low - bands[at].top;
  const usual = median(bands.slice(1).map((_, at) => gapAt(at + 1)));
  const isText = isProse(columns[0]);
  const least = Math.max(
    0.4 * size,
    isText ? usual + 0.15 * size : 0,
    isWoven ? paragraphGaps(columns) : 0
  );
  // Rows with a gap of their own are no text below the columns.
  const wide = bands.findLastIndex(({ spans }) => guttersOf(spans, room).length > 0);
  for (let at = final + 1; at < bands.length; at += 1) {
    const [before, tail] = [bands[at - 1], bands[at]];
    const gap = gapAt(at);
    if (at <= wide) {
      if (gap < 4 * size) continue;
      const own = bands.splice(at);
      group.spans = mergedSpans(bands.flatMap(({ spans }) => spans));
      return own;
    }
    const isApart = gap > 2.4 * size || isRuledOff(level, before.low, tail.top, gutter, size);
    const share = shareBefore(right, tail.items);
    const isAfter = isApart || (share === null ? gap > 1.2 * size : share > 0.95);
    if (!isAfter || gap < (isApart ? 0.4 * size : least)) continue;
    next.bands.unshift(...bands.splice(at));
    group.spans = mergedSpans(bands.flatMap(({ spans }) => spans));
    next.spans = mergedSpans(next.bands.flatMap(({ spans }) => spans));
    return null;
  }
  return null;
}

/** Items of a group by the columns its gutters make. */
function columnsOf(items, gutters) {
  const columns = Array.from({ length: gutters.length + 1 }, () => []);
  for (const item of items) {
    let at = 0;
    while (at < gutters.length && item.box[0] >= gutters[at][1] - 0.1) at += 1;
    columns[at].push(item);
  }
  return columns;
}

/** Lines that fill their column and go on in the next: a text, not a list of entries. */
function isProse(items) {
  const lines = items.flatMap(({ line }) => (line ? [line] : []));
  if (lines.length < 4) return false;
  const u0 = leastOf(lines.map(line => line.u0));
  const u1 = mostOf(lines.map(line => line.u1));
  const full = lines.filter(line => line.u1 - line.u0 > 0.75 * (u1 - u0));
  return (
    full.length >= 0.5 * lines.length &&
    median(lines.map(({ text }) => text.length)) >= 22 &&
    lines.filter(({ text }) => /^\p{Ll}/u.test(text)).length >= 0.25 * lines.length
  );
}

/** Lines that nearly all fill their column. Names, values and labels do not. */
function isFilled(items) {
  const lines = items.flatMap(({ line }) => (line ? [line] : []));
  if (lines.length < 5) return false;
  const [u0, u1] = [leastOf(lines.map(line => line.u0)), mostOf(lines.map(line => line.u1))];
  const full = lines.filter(line => line.u1 - line.u0 > 0.75 * (u1 - u0));
  return full.length >= 0.6 * lines.length && median(lines.map(({ text }) => text.length)) >= 24;
}

/** The first words of where the figures of a chart or table come from. */
const SOURCE = /^(?:(?:daten)?quellen?(?:angabe)?|sources?)\s?:/i;

/** Whether a sentence goes on from one line to the next. */
function hasSentence(items) {
  const lines = bandInOrder(items).map(({ line }) => line);
  return lines
    .slice(1)
    .some(({ text }, at) => /^\p{Ll}{2}/u.test(text) && !ENDED.test(lines[at].text));
}

/** The last lines of a paragraph and a note beside them, as the source of a chart. */
function isBesideNote(text, note) {
  if (text.length < 2 || !note.length || !hasSentence(text)) return false;
  if (median(text.map(({ line }) => line.text.length)) < 28) return false;
  const sizeIn = items => median(items.map(({ line }) => line.size));
  if (note.every(isAmount)) return false;
  return (
    SOURCE.test(bandInOrder(note)[0].line.text) ||
    (note.length > 1 && (hasSentence(note) || sizeIn(note) < 0.9 * sizeIn(text)))
  );
}

/** Whether each number on the left has its name beside it, as in a box with key figures. */
function isFigures(numbers, names) {
  const isName = ({ line }) => /\p{L}{3}/u.test(line.text) && line.text.length < 60;
  return (
    numbers.length > 1 &&
    numbers.length === names.length &&
    numbers.every(isAmount) &&
    names.every(isName) &&
    isBesideAll(numbers, names) &&
    isBesideAll(names, numbers)
  );
}

/**
 * What tells that a column is read from its top to its end: headings above other lines, lines that
 * go on in the next one, and signs of a list.
 */
function flowIn(items) {
  const found = { count: items.length, heads: 0, wraps: 0, marks: 0 };
  if (items.some(item => !item.line || hasFields(item))) return null;
  const lines = bandInOrder(items).map(({ line }) => line);
  lines.forEach((line, at) => {
    const next = lines[at + 1];
    if (markOf(line)) found.marks += 1;
    if (!next) return;
    const step = line.base - next.base;
    if (step < 0.7 * line.size || step > 3 * line.size) return;
    if (isHeadOver(line, next)) found.heads += 1;
    else if (
      step < 1.8 * line.size &&
      sharesSize(line, next) &&
      /^\p{Ll}/u.test(next.text) &&
      !ENDED.test(line.text) &&
      line.text.length > 14
    )
      found.wraps += 1;
  });
  return found;
}

/** Whether a line looks like the heading of the one below it. */
const isHeadOver = (line, next) =>
  line.text.length < 80 &&
  /\p{L}{2}/u.test(line.text) &&
  (line.size > 1.1 * next.size || (isBold(line) && !isBold(next) && line.size > 0.95 * next.size));

/**
 * Whether columns are texts next to each other, each with headings, lists or paragraphs of its own:
 * their lines stand level only by chance. Names and values, or questions and answers, do not.
 */
function areTexts(columns) {
  const flows = columns.filter(({ length }) => length).map(flowIn);
  return (
    flows.length > 1 &&
    flows.every(
      flow =>
        flow &&
        ((flow.heads > 0 && (flow.wraps > 0 || flow.marks > 1 || flow.count < 3)) ||
          (flow.marks > 1 && flow.wraps > 0) ||
          flow.marks > 2)
    ) &&
    flows.filter(({ count }) => count > 2).length > 1
  );
}

/** The same for what could be the rows of a table: there the first line is bold as well. */
function areLists(columns) {
  if (!areTexts(columns)) return false;
  const flows = columns.map(flowIn);
  const marks = flows.reduce((sum, own) => sum + own.marks, 0);
  return marks > 2 || flows.every(({ count, heads }) => count < 3 || heads > 1);
}

/** Where a town is: `91154 Roth`. */
const TOWN = /^(?:[A-Z]{1,2}[- ]?)?\d{5} \p{Lu}/u;

/**
 * Whether an address stands beside a block with a name of its own: `Contact:` in bold letters and
 * two persons below. They stand level by chance, or by one table without lines.
 */
function areBlocks(columns) {
  if (columns.length !== 2 || columns.some(({ length }) => length < 3)) return false;
  const [left, right] = columns.map(column =>
    column.map(({ line }) => line).sort((a, b) => b.base - a.base)
  );
  const isHeaded = ([first, ...others]) =>
    (isBold(first) || /:$/.test(first.text)) &&
    !others.some(line => isBold(line) || /:$/.test(line.text) || isNumeric(line.text));
  return isHeaded(right) && !isHeaded(left) && left.some(({ text }) => TOWN.test(text));
}

/** Whether two columns are read line by line: names and values, labels and fields. */
function isRowwise(columns, notes) {
  const [first, ...others] = columns;
  const rest = others.flat();
  const all = columns.flat();
  if (all.some(({ atom }) => atom)) return false;
  if (areBlocks(columns) || areCards(columns)) return false;
  if (isFigures(first, rest)) return true;
  if (columns.length === 2 && isBesideNote(first, rest)) return false;
  // Prices and sums at the right edge belong to the line beside them, whatever that is.
  if (isBesideAll(rest, first) && rest.length > 1 && share(rest, isAmount) >= 0.8) return true;
  if (isPaired(first, rest)) return true;
  if (areTexts(columns)) return false;
  if (columns.some(isProse) || columns.every(isFilled)) return false;
  const shares = columns
    .slice(1)
    .map((column, index) => shareBefore(columns.slice(0, index + 1).flat(), column))
    .filter(value => value !== null);
  const before = shares.length ? leastOf(shares) : null;
  const bases = first.map(({ line }) => line);
  const isBeside = ({ line }) =>
    bases.some(base => Math.abs(base.base - line.base) < 0.35 * Math.max(base.size, line.size));
  const beside = rest.filter(isBeside).length / rest.length;
  const labels = bases.filter(({ text }) => /[:?]$/.test(text)).length / bases.length;
  const numbers = rest.filter(({ line }) => /^[\p{N}\p{P}\p{S}\s]+$/u.test(line.text)).length;
  if (first.length < 2 && rest.length < 2) return true;
  const isInterleaved = before !== null && before < 0.9 && before > 0.1;
  if (beside >= 0.6 && (labels > 0.5 || numbers > 0.6 * rest.length)) return true;
  if (isInterleaved && beside < 0.4 && isWoven(first, rest)) notes.doubt += 0.15;
  if (!isInterleaved || beside < 0.6) return false;
  // Several lines here, then several there: columns that happen to stand level, or rows after all.
  if (blocksOf(first, rest).length * 3 <= all.length) notes.sure = false;
  return true;
}

const share = (items, test) => items.filter(test).length / items.length;
const isAmount = ({ line }) => isNumeric(line.text);
const isLevelWith = (a, b) =>
  Math.abs(a.line.base - b.line.base) < 0.35 * Math.max(a.line.size, b.line.size);
const isBesideAll = (items, others) =>
  share(items, item => others.some(other => isLevelWith(item, other))) >= 0.8;

/**
 * Whether each line on the left is a short name and has its value beside it:
 * `Phone`, `Address` and what follows. Values say more than names, or have
 * digits; two columns of names have neither.
 */
function isPaired(names, values) {
  if (names.length < 3 || !isBesideAll(names, values)) return false;
  const isName = ({ line }) => line.text.length <= 28 && line.text.split(' ').length <= 3;
  if (share(names, isName) < 0.9) return false;
  if (share(names, ({ line }) => /^\p{Ll}|^[\d\p{P}]/u.test(line.text)) > 0.2) return false;
  const lengthOf = items => median(items.map(({ line }) => line.text.length));
  const isSaying =
    lengthOf(values) > 1.4 * lengthOf(names) &&
    share(values, ({ line }) => /[\d@]|www/.test(line.text)) >= 0.3;
  return isSaying && share(names, ({ line }) => /\d/.test(line.text)) < 0.2;
}

/** What a program writes at any time: pictures and what has no place in the drawing order. */
const isPlaced = ({ atom }) => !atom || atom.kind === 'table' || atom.kind === 'group';
const hasFields = ({ line, atom }) =>
  atom ? atom.kind === 'form' : line.drawn.some(({ form }) => form && !form.tick);
const topOf = ({ line, box }) => (line ? line.base : box[3]);

/**
 * Whether the file goes back and forth between two columns. One that writes a
 * whole block here and a whole block there only has another order for its
 * blocks: that says nothing about the columns, unless the blocks follow each
 * other down the page.
 */
function isWoven(left, right) {
  const blocks = blocksOf(left, right);
  if (blocks.length <= 2) return false;
  if (blocks.length > 3) return true;
  return blocks.slice(2).some((block, index) => {
    const between = mostOf(blocks[index + 1].items.map(topOf));
    const before = leastOf(blocks[index].items.map(topOf));
    return before > between && between > mostOf(block.items.map(topOf));
  });
}

/** What the file writes in one go left and right, in its order. */
function blocksOf(left, right) {
  const placed = [
    ...left.filter(isPlaced).map(item => ({ item, side: 0 })),
    ...right.filter(isPlaced).map(item => ({ item, side: 1 }))
  ]
    .filter(({ item }) => item.order < NO_ORDER)
    .sort((a, b) => a.item.order - b.item.order);
  const blocks = [];
  for (const { item, side } of placed) {
    const block = last(blocks);
    if (block?.side === side) block.items.push(item);
    else blocks.push({ side, items: [item] });
  }
  return blocks;
}

/** How unsure it is that a column is read after what stands left of it, 0 to 1. */
function doubtBetween(left, right) {
  const share = shareBefore(left.filter(isPlaced), right.filter(isPlaced));
  if (share === null || share >= 0.85) return 0;
  // The fields of a form have no place in the file: its other text has to tell.
  if (![...left, ...right].some(hasFields) && !isWoven(left, right)) return 0;
  return 0.85 - share;
}

/** Whether some short lines stand in the margin of a text: headings beside it. */
function isMarginal(labels, rest, size) {
  const widthOf = items =>
    mostOf(items.map(({ box }) => box[2])) - leastOf(items.map(({ box }) => box[0]));
  const lines = rest.filter(({ line }) => line);
  if (lines.length < 4 || widthOf(labels) > 0.6 * widthOf(rest)) return false;
  if (labels.length > 0.7 * lines.length || isProse(labels)) return false;
  return median(lines.map(({ line }) => line.text.length)) > 25 && widthOf(rest) > 15 * size;
}

/** Whether a paragraph begins beside the first line of a heading in the margin. */
function startsText({ label: [{ line }] }, rest, size, kind = '') {
  const lines = rest.filter(item => item.line).sort((a, b) => b.line.base - a.line.base);
  const at = lines.findIndex(item => Math.abs(item.line.base - line.base) < 0.7 * size);
  if (at < 0) return false;
  if (!at) return true;
  const [before, own] = [lines[at - 1].line, lines[at].line];
  if (before.base - own.base > 1.45 * own.size || before.u1 < own.u0 || !sharesSize(before, own))
    return true;
  // The line above ends a text, or had room for the first word of this one.
  const hadRoom = before.u1 + firstWord(own) + own.size < mostOf(lines.map(item => item.line.u1));
  if (kind === 'date') return ENDED.test(before.text) || hadRoom;
  return kind === 'note' && ENDED.test(before.text) && hadRoom;
}
const sharesSize = (a, b) => Math.abs(a.size - b.size) < 0.1 * a.size;

/**
 * Notes in the margin that stand beside the middle of a paragraph: each comes before it.
 *
 * @returns {boolean} Whether they are notes; `top` of each is then the start of its paragraph.
 */
function placeNotes(parts, labels, rest, size) {
  const order = shareBefore(labels, rest);
  // A file that writes the margin in one go says that it is read in one go.
  if (order === null || order < 0.03 || order > 0.97 || parts.length < 2) return false;
  const lines = rest.filter(({ line }) => line).sort((a, b) => b.line.base - a.line.base);
  if (parts.some(({ label }) => label.length > 8) || !isProse(rest)) return false;
  const starts = lines.filter(item => startsText({ label: [item] }, rest, size, 'note'));
  for (const part of parts) {
    const { base } = part.label[0].line;
    const start = starts.findLast(({ line }) => line.base > base - 0.7 * size) || lines[0];
    part.top = start.line.base + 0.8 * start.line.size;
  }
  return true;
}

const COUNTED_NAME = /^(\p{L}+\.?) ?(\d{1,3})[.:)]?$/u;

/** `Item 1`, `Item 2`: one word with a number that grows. */
function isCounted(labels) {
  const found = bandInOrder(labels).map(({ line }) => COUNTED_NAME.exec(line.text));
  return (
    found.length > 2 &&
    found.every(
      (own, at) => own && (!at || (own[1] === found[0][1] && +own[2] > +found[at - 1][2]))
    )
  );
}

/**
 * Signs with what each of them stands for: `0`, `.`, `x` and `/` below each other, as in the key to a
 * table. Read by columns, nobody would hear which words belong to which sign.
 */
function isKey(labels, rest) {
  const signs = new Set(labels.map(({ line }) => line.text.trim()));
  return (
    signs.size > 2 &&
    signs.size === labels.length &&
    [...signs].every(sign => sign.length <= 5) &&
    [...signs].some(sign => !/[\p{L}\p{N}]/u.test(sign)) &&
    labels.every(label =>
      rest.some(item => item.line && isLevelWith(label, item) && /\p{L}{3}/u.test(item.line.text))
    )
  );
}

/** Puts a label into the line that starts beside it; the next lines of the text start there, too. */
function joinLabel(part) {
  if (part.label.length > 1) return;
  const [label] = part.label;
  const joined = line => ({ ...joinedLine([label, { line }]), hang: line.u0, isRow: false });
  const [start] = part.rest
    .filter(item => item.line && isLevelWith(label, item))
    .sort((a, b) => a.box[0] - b.box[0]);
  if (start) {
    part.rest[part.rest.indexOf(start)] = asItem(joined(start.line));
    part.label = [];
    return;
  }
  // A text in a box of its own is put together already.
  const [first] = part.rest;
  const [block] = first?.atom?.kind === 'group' ? first.atom.blocks : [];
  if (block?.kind !== 'text' || block.mark || !isLevelWith(label, { line: block.lines[0] })) return;
  block.lines = [joined(block.lines[0]), ...block.lines.slice(1)];
  part.label = [];
}

/**
 * A narrow column of labels and what belongs to each of them: names with a
 * colon and their values, questions and the fields for the answers.
 *
 * @returns {{ label: Object[], rest: Object[] }[]|null}
 */
function labelledParts([labels, ...others], size, isRight = false) {
  const rest = others.flat();
  if (others.length > 1 && areTexts([labels, ...others])) return null;
  if (
    (labels.length < 2 && !rest.some(({ line }) => line)) ||
    labels.some(({ atom }) => atom) ||
    labels.some(hasFields)
  )
    return null;
  const isNamed = labels.filter(({ line }) => /[:?]$/.test(line.text)).length > 0.5 * labels.length;
  const isForm = rest.filter(hasFields).length >= 0.3 * rest.length;
  const hasKey = others.length === 1 && isKey(labels, rest);
  const isMarked = hasKey || labels.every(({ line }) => SIGN.test(line.text)) || isCounted(labels);
  const isAside = (isRight || (!isNamed && !isMarked)) && isMarginal(labels, rest, size);
  if (isRight && !isAside) return null;
  if (!isNamed && !isMarked && !isAside && !(isForm && !isProse(labels))) return null;
  const isBeside = ({ line }) =>
    rest.some(item => Math.abs(topOf(item) - line.base) < 0.35 * line.size);
  const parts = [];
  for (const item of bandInOrder(labels)) {
    const { line } = item;
    const before = parts.length ? last(last(parts).label).line : null;
    const isSame = before && before.base - line.base < 1.35 * size && !/[:?]$/.test(before.text);
    if (isSame && !((isNamed || isMarked) && isBeside(item))) last(parts).label.push(item);
    else parts.push({ label: [item], rest: [], top: line.base + 0.8 * line.size });
  }
  if (isAside) {
    if (isRight && parts.length < 2) return null;
    if (
      share(parts, part => startsText(part, rest, size)) < 0.75 &&
      !(others.length === 1 && placeNotes(parts, labels, rest, size))
    )
      return null;
    // The text above the first heading in the margin comes before it.
    parts.unshift({ label: [], rest: [], top: Infinity });
  }
  if (parts.length < 2) return null;
  const isJoined = hasKey || isCounted(labels);
  for (const item of rest) {
    const own = parts.filter(({ top }) => topOf(item) < top);
    (last(own) || parts[0]).rest.push(item);
  }
  const used = parts.filter(part => part.rest.length);
  // `Item 1` and its title are one entry, as in a list of tables.
  if (isJoined) for (const part of used) joinLabel(part);
  if (isAside) return parts.filter(part => part.label.length || part.rest.length);
  return used.length >= 0.6 * parts.length ? parts : null;
}

const DAY_OF_WEEK =
  '(?:mo|di|mi|do|fr|sa|so|mon|tue|wed|thu|fri|sat|sun|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag|monday|tuesday|wednesday|thursday|friday|saturday|sunday)[.,]?';
const TIME = [
  '(?:1\\d|20)\\d\\d(?:er\\sjahre|s)?',
  `\\d{1,2}\\.\\s?(?:\\d{1,2}\\.|(?:${MONTH})\\.?)(?:\\s?\\d{2,4})?`,
  `(?:\\d{1,2}\\s)?(?:${MONTH})\\.?(?:\\s\\d{1,2},)?(?:\\s\\d{4})?`,
  '\\d{1,2}[.:]\\d{2}(?:\\s?(?:uhr|h|am|pm))?',
  '\\d{1,2}\\s?(?:uhr|h|am|pm)'
].join('|');
const BEFORE = '(?:(?:ca\\.|um|seit|ab|bis|von|vor|nach|im|since|from|until|about)\\s)?';
/** A year, a day or a time, or a stretch of them, and nothing else. */
export const DATE = new RegExp(
  `^${BEFORE}(?:${DAY_OF_WEEK}\\s?)?(?:${TIME})(?:\\s?(?:[-–—/,]|bis|to|und|and)\\s?(?:${DAY_OF_WEEK}\\s?)?(?:${TIME}|\\d{2}))*(?:\\s?[-–—:]|\\sff?\\.)?$`,
  'i'
);

/**
 * A narrow column of years, days or times and what happened then: each date with the text
 * that starts beside it, wherever the file has drawn the dates.
 *
 * @returns {Object[][]|null} Lines and atoms, a group for each date.
 */
function datedParts(items, gutters, size, table, read) {
  for (let at = gutters.length - 1; at >= 0; at -= 1) {
    const isLeft = ({ box }) => box[0] < gutters[at][1] - 0.1;
    const left = items.filter(isLeft);
    if (left.length < 3 || left.some(item => item.atom || hasFields(item))) continue;
    // A table with a line for each date is one.
    if (table && at === 0) return null;
    if (!left.some(({ line }) => /\d/.test(line.text))) continue;
    const dates = rowsOfDates(left);
    if (!dates) continue;
    const rest = items.filter(item => !isLeft(item));
    const lines = rest.filter(({ line }) => line);
    if (!lines.length || share(lines, ({ line }) => /\p{L}{3}/u.test(line.text)) < 0.7) return null;
    const parts = dates.map(row => ({ row, own: [], top: row[0].line.base + 0.8 * size }));
    if (share(parts, ({ row }) => startsText({ label: row }, rest, size, 'date')) < 0.75)
      return null;
    const above = [];
    for (const item of rest) {
      const part = parts.findLast(({ top }) => topOf(item) < top);
      (part ? part.own : above).push(item);
    }
    if (parts.filter(({ own }) => own.length).length < 0.75 * parts.length) return null;
    return [
      ...read(above),
      ...parts.flatMap(({ row, own }) => {
        const [first = [], ...others] = read(own);
        const [start, ...more] = first;
        if (!start?.line || Math.abs(start.line.base - row[0].line.base) > 0.7 * size)
          return [row, ...(first.length ? [first] : []), ...others];
        const hang = start.line.u0;
        const line = { ...joinedLine([...row, start]), hang, isRow: false };
        return [[asItem(line), ...more], ...others];
      })
    ];
  }
  return null;
}

/** The lines of a column with nothing but dates, or numbers that grow, each with all of its pieces, or null. */
function rowsOfDates(items) {
  const rows = [];
  for (const item of bandInOrder(items)) {
    const row = last(rows);
    if (row && isLevelWith(row[0], item)) row.push(item);
    else rows.push([item]);
  }
  for (const row of rows) row.sort((a, b) => a.box[0] - b.box[0]);
  const isDate = row => DATE.test(row.map(({ line }) => line.text).join(' '));
  const values = rows.map(row => (row.length === 1 ? row[0].line.text : ''));
  const isCounted = values.every(
    (value, at) => /^\d{1,3}$/.test(value) && (!at || Number(value) > Number(values[at - 1]))
  );
  return rows.length >= 3 && (isCounted || rows.every(isDate)) ? rows : null;
}

const PAGE = /^(?:\d{1,4}|[ivxl]{1,6})$/;

/**
 * Entries and the numbers of their pages at the right, which stand a little higher or lower:
 * each number with its entry.
 */
function pagedRows(columns) {
  const numbers = bandInOrder(last(columns));
  if (numbers.length < 4 || !numbers.every(({ line }) => line && PAGE.test(line.text))) return null;
  const pages = numbers.map(({ line }) => parseInt(line.text, 10)).filter(Number.isFinite);
  if (pages.some((page, at) => at && page < pages[at - 1])) return null;
  const left = columns.slice(0, -1).flat();
  if (left.some(({ atom }) => atom) || isBesideAll(numbers, left)) return null;
  const entries = rowsIn(left);
  if (share(entries, ({ line }) => /\p{L}{2}/u.test(line.text)) < 0.9) return null;
  const step = median(entries.slice(1).map(({ line }, at) => entries[at].line.base - line.base));
  const isSame = entries.length === numbers.length;
  const pageOf = new Map();
  for (const [at, number] of numbers.entries()) {
    const apart = entry => Math.abs(entry.line.base - number.line.base);
    const entry = isSame
      ? entries[at]
      : entries.reduce((best, own) => (apart(own) < apart(best) ? own : best));
    if (pageOf.has(entry) || apart(entry) > (isSame ? 0.9 : 0.4) * step) return null;
    pageOf.set(entry, number);
  }
  return entries.map(entry =>
    pageOf.has(entry) ? asItem(rowLine([entry, pageOf.get(entry)])) : entry
  );
}

const COUNTED = /^\d{1,3}$/;
const PAGED = /\p{L}{2}.*?(?:\s|[.·…_]\s?)(\d{1,3})$/u;
const STARTED = /^(\d{1,3})\.?\s.*\p{L}{2}/u;

/**
 * A list of entries that goes on in the next column, as a table of contents or an index: the
 * numbers grow down the first column and on from there down the next one.
 *
 * @returns {Object[][]|null} The lines of each column, a line for each entry.
 */
function pagedColumns(columns) {
  if (columns.length < 2 || columns.length > 8) return null;
  if (columns.some(column => column.length < 3 || column.some(({ line }) => !line))) return null;
  const isPages = column => column.every(({ line }) => COUNTED.test(line.text));
  const isNames = column => share(column, ({ line }) => /\p{L}{2}/u.test(line.text)) >= 0.9;
  const parts = [];
  if (isPages(columns[0]) || isPages(columns[1])) {
    // The numbers stand in a column of their own, on the same side of all names.
    const at = isPages(columns[0]) ? 0 : 1;
    if (columns.length < 4 || columns.length % 2) return null;
    for (let index = 0; index < columns.length; index += 2) {
      const [pages, names] = [columns[index + at], columns[index + 1 - at]];
      if (!isPages(pages) || !isNames(names)) return null;
      const own = [columns[index], columns[index + 1]];
      const lines = (at === 1 && pagedRows(own)) || rowsIn(own.flat());
      parts.push({ lines, pages: bandInOrder(pages).map(({ line }) => Number(line.text)) });
    }
  } else {
    const form = [PAGED, STARTED].find(own =>
      columns.every(column => share(column, ({ line }) => own.test(line.text)) > 0.6)
    );
    if (!form) return null;
    for (const column of columns) {
      const lines = bandInOrder(column);
      const found = lines.map(({ line }) => form.exec(line.text)?.[1]).filter(Boolean);
      parts.push({ lines, pages: found.map(Number) });
    }
  }
  const pages = parts.flatMap(part => part.pages);
  const falls = pages.slice(1).filter((page, at) => page < pages[at]).length;
  const isOn = parts.slice(1).every((part, at) => part.pages[0] >= last(parts[at].pages));
  const isMore = parts.every(part => last(part.pages) > part.pages[0]);
  return isOn && isMore && falls <= 0.05 * pages.length ? parts.map(({ lines }) => lines) : null;
}

const isSentence = text => /\p{L}{2}.*\s.*\p{L}{2}[.!?]$/u.test(text) && !/\d/.test(text);

/**
 * Whole sentences in two columns and more, without lines between them: the words below pictures
 * that lie side by side, or texts in columns. They fill a grid, but they are no table.
 *
 * @returns {Object[][]|null} Each of the texts, those of one row before those of the next.
 */
function textsBeside({ cells, rows, columns }, items, level) {
  const textOf = lines => lines.map(({ text }) => text).join(' ');
  const told = Array.from({ length: columns }, (_, column) => {
    const own = cells.filter(cell => cell.column === column && cell.lines.length);
    return own.length > 1 && share(own, cell => isSentence(textOf(cell.lines))) > 0.5;
  }).filter(Boolean).length;
  const [l, b, r, t] = around(items.map(({ box }) => box));
  const cuts = level.filter(
    ({ at, from, to }) => at > b && at < t && Math.min(to, r) - Math.max(from, l) > 0.6 * (r - l)
  );
  if (told < 2 || told <= 0.5 * columns || cuts.length >= rows - 2) return null;
  const lines = Array.from({ length: rows }, (_, row) =>
    cells.filter(cell => cell.row === row).flatMap(cell => cell.lines)
  );
  const isStrong = own => own.length > 1 && own.every(isBold);
  const steps = lines
    .slice(1)
    .map((own, at) => leastOf(lines[at].map(({ base }) => base)) - mostOf(own.map(o => o.base)));
  const tight = leastOf(steps);
  const itemsOf = new Map(items.map(item => [item.line, item]));
  const parts = [];
  lines.forEach((own, row) => {
    const isNew =
      !row || steps[row - 1] > 1.6 * tight || (isStrong(own) && !isStrong(lines[row - 1]));
    if (isNew || tight > 2 * own[0]?.size) parts.push([]);
    last(parts).push(row);
  });
  return parts.flatMap(part =>
    Array.from({ length: columns }, (_, column) =>
      bandInOrder(
        cells
          .filter(cell => cell.column === column && part.includes(cell.row))
          .flatMap(cell => cell.lines.map(line => itemsOf.get(line)))
      )
    ).filter(({ length }) => length)
  );
}

/** The rows of names and texts that lines over all columns part, or null. */
function ruledRows(items, level, gutters) {
  const [first, final] = [gutters[0], last(gutters)];
  const isInside = (at, { box }) => at > box[1] + 1 && at < box[3] - 1;
  // A line can be drawn in pieces, one for each cell.
  const lines = [];
  for (const { at, from, to, isEdge } of [...level].sort((a, b) => a.from - b.from)) {
    if (isEdge) continue;
    const line = lines.find(own => Math.abs(own.at - at) < 1 && from < own.to + 3);
    if (line) line.to = Math.max(line.to, to);
    else lines.push({ at, from, to });
  }
  const cuts = lines
    .filter(({ from, to }) => from < first[0] - 12 && to > final[1] + 12)
    .map(({ at }) => at)
    .filter(at => !items.some(item => isInside(at, item)))
    .sort((a, b) => b - a);
  const strips = [[]];
  let next = 0;
  for (const item of [...items].sort((a, b) => b.box[1] - a.box[1])) {
    while (next < cuts.length && item.box[3] <= cuts[next] + 1) {
      if (last(strips).length) strips.push([]);
      next += 1;
    }
    last(strips).push(item);
  }
  return strips.length > 2 ? strips : null;
}

/** Whether a column is nothing but the dates of the events in the next one. */
function areDatesOf(dates, events) {
  if (dates.length < 3 || dates.some(item => item.atom || hasFields(item))) return false;
  const rows = rowsOfDates(dates);
  const lines = events.filter(({ line }) => line);
  if (!rows || lines.length < 1.5 * rows.length) return false;
  const isText = ({ line }) => /\p{L}{3}/u.test(line.text);
  return (
    share(rows, ([{ line }]) => DATE.test(line.text)) === 1 &&
    share(lines, isText) > 0.7 &&
    share(rows, label => startsText({ label }, events, sizeOf(events), 'date')) >= 0.75
  );
}

/** Names and their numbers in a page of several columns stay together, as do dates and events. */
function joinPairs(columns, notes) {
  if (columns.length < 3) return columns;
  const result = [];
  for (const column of columns) {
    const before = last(result);
    if (before && areDatesOf(before, column)) {
      addTo(before, column);
      continue;
    }
    const isNumbers =
      column.length > 1 &&
      column.every(({ line }) => line && /^[\p{N}\p{P}\p{S}\s]+$/u.test(line.text));
    const isLines = [...(before || []), ...column].every(({ line }) => line);
    if (before && isNumbers && isRowwise([before, column], notes)) addTo(before, column);
    else if (before && isLines && isFigures(before, column)) addTo(before, column);
    else result.push([...column]);
  }
  return result;
}

/** Whether a sentence of a column goes on over a level gap: the gap is then no end of all columns. */
function runsOn(above, below, gutters, size) {
  const columnsIn = part =>
    columnsOf(
      part.flatMap(band => band.items),
      gutters
    ).map(column => column.filter(({ line }) => line).sort((a, b) => b.line.base - a.line.base));
  const next = columnsIn(below);
  return columnsIn(above).some((column, at) => {
    if (!column.length || !next[at].length) return false;
    const [{ line }, { line: after }] = [last(column), next[at][0]];
    return (
      line.base - after.base < 1.7 * size &&
      Math.abs(line.size - after.size) < 0.1 * line.size &&
      line.text.length > 20 &&
      !ENDED.test(line.text) &&
      /^\p{Ll}{2}/u.test(after.text)
    );
  });
}

/** How wide a gap must be that is more than one between the paragraphs of these columns. */
function paragraphGaps(columns) {
  const wide = columns.flatMap(column => {
    const lines = bandInOrder(column.filter(({ line }) => line));
    const gaps = lines.slice(1).map(({ box }, at) => lines[at].box[1] - box[3]);
    const usual = median(gaps);
    const { size } = lines[0].line;
    return gaps.filter(gap => gap > usual + 0.3 * size && gap < usual + 2 * size);
  });
  // Below the parts of a column is more room than below their headings.
  if (areTexts(columns)) return 1.3 * mostOf([0, ...wide]);
  return wide.length > 1 ? 1.3 * median(wide) : 0;
}

/** Whether a band is nothing but headings, one above each of the columns that go on below it. */
function isHeads(band, below, gutters) {
  const [heads, next] = [band, below].map(({ items }) => columnsOf(items, gutters));
  if (heads.filter(({ length }) => length).length < 2) return false;
  return heads.every(
    (own, at) =>
      own.length < 2 &&
      own.every(
        ({ line }) =>
          line && (!next[at][0]?.line || isHeadOver(line, bandInOrder(next[at])[0].line))
      )
  );
}

/** Whether what stands above ends with a heading in several columns, each of the text below it. */
function endsInHeads(above, below, gutters) {
  const [high, low] = [above, below].map(part =>
    columnsOf(
      part.flatMap(band => band.items),
      gutters
    ).map(column => bandInOrder(column.filter(({ line }) => line && !line.turn)))
  );
  const pairs = high
    .map((column, at) => [last(column)?.line, low[at][0]?.line])
    .filter(pair => pair.every(Boolean));
  return pairs.length > 1 && pairs.every(([line, next]) => isHeadOver(line, next));
}

/** Level gaps in a group of columns at which the file goes on below only after all columns above. */
function splitByOrder(group, room, size, level) {
  const { bands } = group;
  if (bands.length < 2) return [group];
  const gutters = guttersOf(group.spans, room);
  const items = bands.flatMap(band => band.items);
  const columns = columnsOf(items, gutters);
  const upright = columns
    .slice(1)
    .map((column, index) => shareBefore(columns.slice(0, index + 1).flat(), column) ?? 1);
  const isUpright = leastOf(upright) > 0.97;
  const gaps = bands.slice(1).map((band, index) => bands[index].low - band.top);
  const usual = median(gaps);
  // Drawn line by line over all columns: only a gap wider than those between paragraphs parts.
  const isWoven =
    (columns.every(isProse) || areTexts(columns)) &&
    upright.some(value => value > 0.2 && value < 0.8);
  const between = isWoven ? paragraphGaps(columns) : 0;
  for (let at = 0; at < gaps.length; at += 1) {
    const isRuled = isRuledOff(level, bands[at].low, bands[at + 1].top, gutters[0], size);
    if (!isRuled && (isUpright || gaps[at] < Math.max(1.4 * usual, 0.45 * size, between))) continue;
    const above = bands.slice(0, at + 1);
    const below = bands.slice(at + 1);
    const isWide = part =>
      columnsOf(
        part.flatMap(band => band.items),
        gutters
      ).filter(column => column.length).length > 1;
    if (!isWide(above) || !isWide(below)) continue;
    // One name above each column, close to a text or a list below it: read with its column.
    const names = columnsOf(bands[0].items, gutters);
    const isNames =
      at === 0 &&
      !isRuled &&
      gaps[0] < 2.5 * size &&
      names.every(own => own.length === 1 && own[0].line && own[0].line.text.length < 40) &&
      columnsOf(
        below.flatMap(band => band.items),
        gutters
      ).every(
        own =>
          own.some(({ atom }) => atom?.kind === 'group') ||
          (own.length > 3 && own.some(({ line }) => line?.text.length > 20))
      );
    if (isNames) continue;
    if (!isRuled && gaps[at] < 2.5 * size && isHeads(bands[at], bands[at + 1], gutters)) continue;
    if (runsOn(above, below, gutters, size)) continue;
    if (!isRuled && endsInHeads(above, below, gutters)) continue;
    const share = shareBefore(
      above.flatMap(band => band.items),
      below.flatMap(band => band.items)
    );
    if (!(isRuled && !isUpright) && (share === null || share < 0.985)) continue;
    const part = own => ({
      bands: own,
      spans: mergedSpans(own.flatMap(({ spans }) => spans)),
      isWide: true
    });
    return [part(above), ...splitByOrder(part(below), room, size, level)];
  }
  return [group];
}

/** Segments that are read as one line. */
const rowLine = items => joinedLine([...items].sort((a, b) => a.box[0] - b.box[0]));

function joinedLine(sorted) {
  const glyphs = sorted.flatMap(({ line }, index) => {
    if (index > 0) line.drawn[0].isWord = true;
    return line.glyphs;
  });
  return { ...lineOf(glyphs), isRow: true };
}

const asItem = line => ({
  box: boxOf(line),
  order: line.order,
  line
});

/**
 * How far apart two columns are at least. Columns of justified text can stand closer than words
 * of a title do: the lines on the left all end at one place, those beside them all start at one.
 */
function roomBetween(items, size) {
  const usual = Math.max(5, 0.85 * size);
  const lines = items.filter(({ line }) => line);
  const starts = new Map();
  for (const item of lines) {
    const at = Math.round(item.box[0]);
    if (!starts.has(at)) starts.set(at, []);
    starts.get(at).push(item);
  }
  let room = usual;
  for (const own of starts.values()) {
    if (own.length < 6) continue;
    const pairs = own.flatMap(item => {
      const beside = lines.filter(
        other =>
          other.box[2] < item.box[0] &&
          other.line.text.length > 14 &&
          item.box[0] - other.box[2] < 1.3 * usual &&
          Math.abs(other.line.base - item.line.base) < 0.7 * size
      );
      return beside.length ? [{ gap: item.box[0] - beside[0].box[2], end: beside[0].box[2] }] : [];
    });
    const end = median(pairs.map(pair => pair.end));
    const even = pairs.filter(pair => Math.abs(pair.end - end) < 1);
    if (even.length < 5 || even.length < 0.6 * pairs.length) continue;
    const least = leastOf(pairs.map(({ gap }) => gap));
    if (least > 0.4 * size) room = Math.min(room, 0.95 * least);
  }
  return room;
}

/**
 * What was set into the middle of two columns of text, as a quotation in large letters: the lines
 * beside it give way to it, and it is read after them, not between them.
 *
 * @returns {Object[]} Nothing when nothing stands there.
 */
function insetIn(items, size) {
  const isUsual = ({ line }) => line && Math.abs(line.size - size) < 0.04 * size;
  const usual = items.filter(isUsual);
  const others = items.filter(item => !isUsual(item));
  if (!others.length || usual.length < 20) return [];
  for (const inset of clustersOf(others, 2.5 * size)) {
    const [left, , right] = around(inset.map(({ box }) => box));
    const middle = (left + right) / 2;
    const base = around(inset.map(({ box }) => box))[1];
    // Whose words they are stands right below, in small letters. More lines are a column.
    const isInside = ({ box }) => box[0] > left - size && box[2] < right + size;
    // The columns can close again right below a picture and its name.
    const isPicture = inset.every(({ atom }) => atom?.kind === 'figure');
    const below = usual.filter(
      item =>
        item.box[0] < middle &&
        item.box[2] > middle &&
        item.box[3] < base + size &&
        item.box[3] > base - 5 * size &&
        (!isPicture || isInside(item))
    );
    if (below.length > 2 || !below.every(isInside)) continue;
    addTo(inset, below);
    const [, low, , high] = around(inset.map(({ box }) => box));
    // Lines from the edge of the page to it, and from it to the other edge.
    const beside = usual.filter(
      item => item.box[1] < high && item.box[3] > low && !inset.includes(item)
    );
    const sides = [
      beside.filter(({ box }) => box[2] < middle),
      beside.filter(({ box }) => box[0] > middle)
    ];
    if (sides[0].length + sides[1].length < beside.length) continue;
    // Further columns have nothing to do with it.
    const isLevel = (a, b) => a.box[1] < b.box[3] && a.box[3] > b.box[1];
    const isNext = (item, at, own) =>
      !own.some(
        other =>
          other !== item &&
          isLevel(item, other) &&
          Math.abs((other.box[0] + other.box[2]) / 2 - middle) <
            Math.abs((item.box[0] + item.box[2]) / 2 - middle)
      );
    const [before, after] = sides.map(own => own.filter(isNext));
    if (Math.min(before.length, after.length) < 3) continue;
    // Above or below it the two columns come closer to each other than it is wide.
    const near = usual.filter(({ box }) => box[1] > low - 20 * size && box[3] < high + 20 * size);
    // A picture can reach further into one of the columns than into the other one.
    const [most, least] = isPicture ? [right, left] : [middle + size, middle - size];
    const wider = near.filter(({ box }) => box[2] > left + size && box[2] < most);
    const further = near.filter(({ box }) => box[0] < right - size && box[0] > least);
    const starts = leastOf(before.map(({ box }) => box[0]));
    const ends = mostOf(after.map(({ box }) => box[2]));
    const columns = [
      wider.filter(({ box }) => Math.abs(box[0] - starts) < 2),
      further.filter(({ box }) => Math.abs(box[2] - ends) < 2)
    ];
    const isText = own => own.length > 2 && median(own.map(({ line }) => line.text.length)) > 21;
    if (!columns.every(isText)) continue;
    const [end, start] = [
      mostOf(columns[0].map(({ box }) => box[2])),
      leastOf(columns[1].map(({ box }) => box[0]))
    ];
    if (end < start) return inset;
  }
  return [];
}

const linesIn = chunk => chunk.flatMap(({ line }) => (line ? [line] : []));

/** Whether the sentence of a line is not over at its end. */
const isOpen = line => line.text.length > 20 && !ENDED.test(line.text) && !LEADERS.test(line.text);
const startsSmall = line => /^\p{Ll}{2}/u.test(line.text);
const isAlike = (a, b) => Math.abs(a.size - b.size) < 0.06 * a.size && isBold(a) === isBold(b);

/**
 * The next line of a sentence stands right below its line, with the same edge. Where a gap
 * between columns ends, both can fall into different parts: the rest is read behind its line.
 */
function joinTorn(chunks) {
  const isNext = (line, next) =>
    line.turn === next.turn &&
    isAlike(line, next) &&
    line.base - next.base > 0.8 * line.size &&
    line.base - next.base < 1.6 * line.size &&
    Math.min(Math.abs(line.u0 - next.u0), Math.abs(line.u1 - next.u1)) < 0.3 * line.size;
  // Only the first piece of a line that was read in pieces.
  const lines = chunks.flatMap(linesIn);
  const isFirst = ({ line }, { u0 }) =>
    !lines.some(
      other =>
        other !== line &&
        Math.abs(other.base - line.base) < 0.2 * line.size &&
        other.u1 <= line.u0 &&
        other.u1 > u0
    );
  for (let at = 0; at < chunks.length - 1; at += 1) {
    const end = last(chunks[at])?.line;
    if (!end || !isOpen(end)) continue;
    // A line that reaches into the next column was read across it.
    const edge = mostOf(linesIn(chunks[at]).map(({ u1 }) => u1)) + end.size;
    const isWithin = ({ line }) => line && line.u1 < edge;
    const from = chunks.findIndex(
      ([first], index) =>
        index > at && first && isWithin(first) && isNext(end, first.line) && isFirst(first, end)
    );
    if (from < 0) continue;
    const next = chunks[from][0].line;
    // `from ____ to ____` is an answer of its own.
    if (/_{4}/.test(next.text)) continue;
    const isFull =
      /^\p{Lu}/u.test(next.text) &&
      !markOf(next) &&
      end.text.length > 30 &&
      !isBold(end) &&
      end.base - next.base < 1.45 * end.size;
    if (!(startsSmall(next) || /[/-]$/.test(end.text) || isFull)) continue;
    const rest = chunks[from];
    let count = 1;
    while (rest[count] && isWithin(rest[count]) && isNext(rest[count - 1].line, rest[count].line))
      count += 1;
    chunks[at].push(...rest.splice(0, count));
  }
  return chunks.filter(({ length }) => length);
}

/**
 * A picture between the columns of an article: its first column goes on below the picture, and
 * the second one starts within the sentence that ends there. What stands below is read first.
 */
function joinColumns(read) {
  // What is no text below a column is no part of it: a box over the whole page.
  const chunks = read.flatMap(chunk => {
    const end = chunk.findLastIndex(({ line }) => line) + 1;
    return end && end < chunk.length ? [chunk.slice(0, end), chunk.slice(end)] : [chunk];
  });
  const placeOf = chunk => {
    const lines = linesIn(chunk);
    return [leastOf(lines.map(({ u0 }) => u0)), mostOf(lines.map(({ u1 }) => u1))];
  };
  const sharesPlace = (a, b) => {
    const [left, right] = [placeOf(a), placeOf(b)];
    return left.every((edge, side) => Math.abs(edge - right[side]) < 3 * linesIn(a)[0].size);
  };
  for (let top = 1; top < chunks.length - 1; top += 1) {
    const first = chunks[top][0]?.line;
    const before = last(chunks[top - 1])?.line;
    if (!first || !startsSmall(first) || !before || !ENDED.test(before.text)) continue;
    const end = chunks.findIndex((chunk, at) => {
      const line = last(chunk)?.line;
      const next = chunks[at + 1]?.[0]?.line;
      return (
        at > top &&
        line &&
        isOpen(line) &&
        isAlike(line, first) &&
        line.turn === first.turn &&
        line.base < before.base &&
        line.u1 < first.u0 &&
        line.u1 > placeOf(chunk)[1] - 2 * line.size &&
        !(next && startsSmall(next)) &&
        sharesPlace(chunks[top - 1], chunk)
      );
    });
    if (end < 0) continue;
    let start = end;
    const [from, to] = placeOf(chunks[end]);
    const isWithin = chunk =>
      chunk.every(({ box }) => box[0] > from - first.size && box[2] < to + first.size);
    while (start - 1 > top && isWithin(chunks[start - 1])) start -= 1;
    if (!isWithin(chunks[end])) continue;
    chunks.splice(top, 0, ...chunks.splice(start, end - start + 1));
  }
  return chunks;
}

/**
 * @param {Object[]} items
 * @param {{ level: Object[] }} context - Rules that part paragraphs and rows.
 * @param {{ doubt: number }} notes - Grows with every decision that was not clear.
 * @returns {Object[]} Lines and atoms in reading order, in groups that are read as one column.
 */
function orderOf(items, context, notes, depth = 0) {
  if (!items.length) return [];
  const size = sizeOf(items);
  const inset = insetIn(items, size);
  if (inset.length) {
    const rest = items.filter(item => !inset.includes(item));
    return [rest, inset].flatMap(part => orderOf(part, context, notes, depth + 1));
  }
  const room = roomBetween(items, size);
  const bands = bandsOf(items);
  for (const band of bands) spreadOnBar(band, context.bars || [], items);
  const result = [];
  const tableIn = group => {
    const own = group.bands.flatMap(band => band.items);
    const columns = columnsOf(own, guttersOf(group.spans, room));
    const plain =
      areLists(columns) || areCards(columns) ? null : textTableOf(own, columns, context);
    const texts = plain && textsBeside(plain.atom, own, context.level);
    if (texts) return { ...group, texts };
    const { table: words } = wordsIn(columns);
    // A cell in the middle of its row was taken for a row of its own.
    const isTorn =
      plain && words && words.atom.rows < plain.atom.rows && share(own, isAmount) < 0.1;
    const table = plain && !isTorn ? plain : words;
    return table && { ...group, table };
  };
  // Headings in the margin of a text are read each before its part.
  const wordsIn = columns => {
    const found = wrappedTableOf(columns);
    const isText = (found.table || found.isUnsure) && columns.length === 2;
    return isText && labelledParts(columns, size) ? {} : found;
  };
  const pagedIn = group => {
    const own = group.bands.flatMap(band => band.items);
    const paged = pagedColumns(columnsOf(own, guttersOf(group.spans, room)));
    return paged && { ...group, paged };
  };
  // Questions with their boxes are read first; what stands around them is grouped as ever.
  const parts = bands.some(({ items: own }) => own.some(isTick))
    ? answeredBands(bands)
    : figureBands(bands);
  const grouped = (parts || [{ bands }]).flatMap(part =>
    part.answered ? [part] : groupsOf(part.bands, room, size, context.level)
  );
  const groups = grouped.flatMap(group =>
    group.isWide
      ? pagedIn(group) ||
        tableIn(group) ||
        splitByOrder(group, room, size, context.level).map(own => tableIn(own) || own)
      : [group]
  );
  for (const group of groups) {
    if (group.answered) {
      addTo(result, group.answered);
      continue;
    }
    const own = group.bands.flatMap(band => band.items);
    const gutters = guttersOf(group.spans, room);
    if (!group.isWide || !gutters.length || depth > DEEPEST) {
      result.push(group.bands.flatMap(band => bandInOrder(band.items)));
      continue;
    }
    if (group.paged || group.texts) {
      addTo(result, group.paged || group.texts);
      continue;
    }
    const read = part => orderOf(part, context, notes, depth + 1);
    const dated = datedParts(own, gutters, size, group.table, read);
    if (dated) {
      addTo(result, dated);
      continue;
    }
    if (group.table) {
      result.push([group.table]);
      continue;
    }
    const paged = pagedRows(columnsOf(own, gutters));
    if (paged) {
      result.push(paged);
      continue;
    }
    const columns = joinPairs(columnsOf(own, gutters), notes);
    const strips = ruledRows(own, context.level, gutters);
    if (strips) {
      for (const strip of strips) {
        const parts = columnsOf(strip, gutters).filter(({ length }) => length);
        // One line in each: a name and its value. Otherwise the name stands beside the middle.
        const isLine = parts.every(({ length }) => length === 1) || parts.length === 1;
        for (const part of isLine ? [strip] : parts)
          addTo(result, orderOf(part, context, notes, depth + 1));
      }
      continue;
    }
    const seen = { doubt: 0 };
    if (columns.length === 1 || isRowwise(columns, seen)) {
      if (seen.sure === false) notes.doubt += (0.3 * own.length) / (context.count || own.length);
      const { table } = levelTableOf(columns, true);
      result.push(table ? [table] : group.bands.flatMap(band => rowsIn(band.items)));
      continue;
    }
    // Headings can stand in the right margin as well.
    const parts =
      labelledParts(columns, size) ||
      labelledParts([last(columns), ...columns.slice(0, -1)], size, true);
    if (parts) {
      for (const { label, rest } of parts) {
        addTo(result, [
          ...(label.length ? [bandInOrder(label)] : []),
          ...orderOf(rest, context, notes, depth + 1)
        ]);
      }
      continue;
    }
    const aligned = levelTableOf(columns, false);
    if (aligned.table) {
      result.push([aligned.table]);
      continue;
    }
    const isUnsure = aligned.isUnsure || wordsIn(columnsOf(own, gutters)).isUnsure;
    notes.unsureTable ||= Boolean(isUnsure);
    notes.doubt += seen.doubt;
    for (let index = 1; index < columns.length; index += 1) {
      const gutter = [
        mostOf(columns[index - 1].map(({ box }) => box[2])),
        leastOf(columns[index].map(({ box }) => box[0]))
      ];
      const weight = own.length / Math.max(1, context.count || own.length);
      notes.doubt += doubtBetween(columns.slice(0, index).flat(), columns[index]) * weight;
      if (gutter[1] - gutter[0] < 1.1 * size) notes.doubt += 0.1 * weight;
    }
    for (const column of columns) addTo(result, orderOf(column, context, notes, depth + 1));
  }
  return result;
}

/**
 * A sentence with a blank to fill in, drawn as a line: `an area of ____ m² is available`. What
 * comes behind the blank is no column of its own.
 */
function joinBlanks(items, level) {
  const isBlank = (left, right) =>
    level.some(
      ({ at, from, to }) =>
        at < left.base + 0.1 * left.size &&
        at > left.base - 1.6 * left.size &&
        from > left.u1 - 0.3 * left.size &&
        to < right.u0 + 0.3 * right.size &&
        to - from > 0.6 * (right.u0 - left.u1)
    );
  const isRest = (left, right) =>
    !left.turn &&
    !right.turn &&
    Math.abs(left.base - right.base) < 0.15 * left.size &&
    Math.abs(left.size - right.size) < 0.1 * left.size &&
    right.u0 > left.u1 &&
    !ENDED.test(left.text) &&
    /\p{L}{3}.*\s/u.test(left.text) &&
    /^(?:\p{Ll}|[€%])/u.test(right.text);
  let result = items;
  for (const item of items) {
    if (!item.line || !result.includes(item)) continue;
    const isBehind = ({ line }) =>
      line && line !== item.line && isRest(item.line, line) && isBlank(item.line, line);
    const next = result.find(isBehind);
    if (!next) continue;
    const joined = asItem({ ...rowLine([item, next]), isRow: false });
    result = result.flatMap(other => (other === item ? [joined] : other === next ? [] : [other]));
  }
  return result;
}

const NUMBER_ONLY =
  /^(?:Abb(?:ildung)?|Tab(?:elle)?|Schaubild|Grafik|Karte|Übersicht|Fig(?:ure)?|Table|Chart)\.?\s?\p{Lu}?\d[\d.–-]*:?$/iu;

/** `Fig. 3.5` and the title that stands right of it at a tab are one line, whatever is above them. */
function joinNumbers(items) {
  const isNumber = ({ line }) => line && !line.turn && NUMBER_ONLY.test(line.text.trim());
  const numbers = items.filter(isNumber);
  // Many of them are a list of figures.
  if (numbers.length > 4) return items;
  let result = items;
  for (const item of numbers) {
    const { line } = item;
    const [next] = result
      .filter(({ line: other }) => other && !other.turn && other.u0 > line.u1)
      .filter(({ line: other }) => Math.abs(other.base - line.base) < 0.1 * line.size)
      .sort((a, b) => a.line.u0 - b.line.u0);
    const isTitle =
      next &&
      next.line.u0 - line.u1 < 5 * line.size &&
      isAlike(line, next.line) &&
      /^[\p{Lu}\d]/u.test(next.line.text);
    if (!isTitle) continue;
    const joined = asItem({ ...rowLine([item, next]), isRow: false });
    result = result.flatMap(other => (other === item ? [joined] : other === next ? [] : [other]));
  }
  return result;
}

/** Whether the gap between two parts of a row comes back in another row: it parts two columns. */
function isGutter([before, after], items) {
  const { size, base, u1 } = before.line;
  const isAt = (a, b) => Math.abs(a - b) < 0.3 * size;
  const others = items.filter(({ line }) => line && !line.turn && !isAt(line.base, base));
  return others.some(
    ({ line: left }) =>
      isAt(left.u1, u1) &&
      others.some(({ line }) => isAt(line.u0, after.line.u0) && isAt(line.base, left.base))
  );
}

/**
 * A line with few words that is spread to the full width can have gaps as wide as those between
 * columns. Its parts are one line when a full line of the text stands right above or below it.
 */
function joinSpread(items) {
  let result = items;
  for (const { line: full } of items) {
    if (!full || full.turn || full.isRow || full.text.length < 30) continue;
    const { size, u0, u1 } = full;
    const near = (a, b, room = 0.3) => Math.abs(a - b) < room * size;
    const isWord = ({ line }) =>
      line && !line.turn && near(line.size, size, 0.06) && /\p{L}/u.test(line.text);
    for (const side of [1, -1]) {
      const first = result.find(item => {
        const step = item.line ? side * (item.line.base - full.base) : 0;
        return (
          step > 0.8 * size && step < 1.6 * size && isWord(item) && near(item.line.u0, u0, 1.5)
        );
      });
      if (!first) continue;
      const row = [first];
      const gaps = [];
      const others = result
        .filter(({ line }) => line && near(line.base, first.line.base, 0.1))
        .filter(({ line }) => line.u0 > first.line.u1)
        .sort((a, b) => a.line.u0 - b.line.u0);
      for (const item of others) {
        const gap = item.line.u0 - last(row).line.u1;
        const isLike = [...gaps, gap].every(own => gap < 1.4 * own && own < 1.4 * gap);
        if (!isWord(item) || !isLike || gap > 4 * size) break;
        row.push(item);
        gaps.push(gap);
      }
      if (!gaps.length) continue;
      const end = last(row).line.u1;
      // Beside a picture lines are of another length: then gaps of one width tell it.
      const isEven = gaps.length > 1 && mostOf(gaps) < 1.15 * leastOf(gaps);
      const isSpread =
        (near(first.line.u0, u0) && near(end, u1)) ||
        (isEven && near(end, u1, 1.5)) ||
        (gaps.length > 4 && near(first.line.u0, u0) && end > u1);
      if (!isSpread || (gaps.length === 1 && isGutter(row, result))) continue;
      const joined = asItem({ ...rowLine(row), isRow: false });
      result = result.flatMap(item => {
        if (item === first) return [joined];
        return row.includes(item) ? [] : [item];
      });
    }
  }
  return result;
}

/** The items of a page in the order they are read: see `orderOf`. */
export function readingOrder(items, context, notes) {
  return joinColumns(
    joinTorn(orderOf(joinBlanks(joinNumbers(joinSpread(items)), context.level), context, notes))
  );
}

function bandInOrder(items) {
  if (items.length === 1) return items;
  const sorted = [...items].sort(
    (a, b) =>
      (b.line && a.line ? b.line.base - a.line.base : 0) ||
      b.box[3] - a.box[3] ||
      a.box[0] - b.box[0]
  );
  if (!items.every(({ line }) => line)) return sorted;
  // A line written a hair higher than the one left of it is not read before it.
  const rows = [];
  for (const item of sorted) {
    const row = last(rows);
    const isNear = row && Math.abs(row[0].line.size - item.line.size) < 0.5 * item.line.size;
    if (isNear && isLevelWith(row[0], item)) row.push(item);
    else rows.push([item]);
  }
  return rows.flatMap(row => row.sort((a, b) => a.box[0] - b.box[0]));
}

/** A line that starts with a box to tick: a field, a sign, or a drawn square. */
const isTick = ({ line }) => {
  if (!line) return false;
  const mark = markOf(line);
  if (mark?.kind === 'form') return line.drawn[0].form.fieldType === 'Btn';
  return Boolean(mark?.isBox) || /[☐☑☒□◻]/u.test(mark?.kind ?? '');
};

/** Whether an item is an answer to give: a box to tick, or a blank to write on. */
const isAnswer = item => isTick(item) || /_{4}|\.{8}/.test(item.line?.text ?? '');

/** The questions of a form, from the top: lines close below each other, or with one number. */
function questionsIn(items) {
  const bands = [];
  for (const item of bandInOrder(items)) {
    if (bands.length && isLevelWith(last(bands)[0], item)) last(bands).push(item);
    else bands.push([item]);
  }
  const steps = bands.slice(1).map((band, at) => bands[at][0].line.base - band[0].line.base);
  const tight = leastOf(steps.filter((step, at) => step > 0.8 * bands[at][0].line.size));
  const questions = [];
  bands.forEach((band, at) => {
    const [{ line }] = band;
    const step = at ? bands[at - 1][0].line.base - line.base : Infinity;
    const isNumbered = Boolean(markOf(line)) || SIGN.test(line.text);
    const isNext = step < 1.5 * line.size && step < 1.25 * tight && !isNumbered;
    if (isNext && isBold(line) === isBold(bands[at - 1][0].line)) last(questions).push(...band);
    else questions.push([...band]);
  });
  return questions;
}

/**
 * Questions with boxes to tick right of them: each is read to its end, then come its boxes. They
 * stand level with its first or last line, or in the middle beside it, and would else be read
 * between the lines of the question, or all of them after the last one.
 *
 * @returns {Object[][]|null} Null when the boxes are a list of their own beside a text.
 */
function answeredParts(items, edge) {
  const [left, answers] = [[], []];
  for (const item of items) (item.box[0] < edge - 1 ? left : answers).push(item);
  const isClean = left.length > 0 && !left.some(isTick) && items.every(({ line }) => line);
  if (!isClean || !answers.some(isTick)) return null;
  // Every line is a question when it has its own answer beside it.
  const isEach =
    left.length > 1 &&
    left.every(item => answers.some(answer => isAnswer(answer) && isLevelWith(answer, item)));
  if (answers.filter(isEach ? isAnswer : isTick).length < 0.6 * answers.length) return null;
  const own = isEach ? bandInOrder(left).map(item => [item]) : questionsIn(left);
  const questions = own.map(lines => ({
    lines,
    top: lines[0].line.base,
    low: last(lines).line.base,
    answers: []
  }));
  for (const item of bandInOrder(answers)) {
    const { base, size } = item.line;
    const question = questions.findLast(({ top }) => top > base - 0.4 * size);
    if (!question) return null;
    question.answers.push(item);
  }
  const answered = questions.filter(question => question.answers.length);
  const isBeside = ({ top, low, answers: [{ line }] }) =>
    [top, low, (top + low) / 2].some(base => Math.abs(base - line.base) < 0.45 * line.size);
  const hasRow = ({ answers: [first, ...more] }) => more.some(item => isLevelWith(first, item));
  const isForm =
    answered.every(isBeside) &&
    (answered.every(hasRow) || (answered.length > 1 && answered.length > 0.7 * questions.length));
  if (!isForm) return null;
  return questions.flatMap(({ lines, answers: given }) =>
    given.length ? [lines, given] : [lines]
  );
}

/**
 * Key figures side by side: numbers in large letters, and right below or above each of them what
 * it counts. Each number is read with its name, not all numbers first.
 *
 * @returns {Object[][]|null} The lines of each figure.
 */
function keyFigures(items) {
  if (items.length < 4 || !items.every(({ line }) => line)) return null;
  const [numbers, names] = [[], []];
  for (const item of items) (isAmount(item) ? numbers : names).push(item);
  if (numbers.length < 2 || names.length < numbers.length || names.length > 4 * numbers.length)
    return null;
  numbers.sort((a, b) => a.box[0] - b.box[0]);
  const least = leastOf(numbers.map(({ line }) => line.size));
  if (!numbers.every(item => isLevelWith(item, numbers[0]))) return null;
  if (names.some(({ line }) => line.size > 0.85 * least || line.text.length > 40)) return null;
  const figures = numbers.map(number => [number]);
  for (const name of names) {
    const own = numbers.filter(
      ({ box }) => Math.min(box[2], name.box[2]) > Math.max(box[0], name.box[0])
    );
    if (own.length !== 1) return null;
    figures[numbers.indexOf(own[0])].push(name);
  }
  return figures.every(({ length }) => length > 1) ? figures.map(bandInOrder) : null;
}

/** Whether the columns of the figures go on below them: then they are the heads of columns. */
function goesOnBelow(figures, end, next) {
  if (!next || end.low - next.top > 5 * figures[0][0].line.size) return false;
  const starts = next.items.filter(({ line, box }) =>
    figures.some(own => line && own.some(item => Math.abs(item.box[0] - box[0]) < line.size))
  );
  return starts.length > 1;
}

/** Bands with key figures apart from those around them, or null. */
function figureBands(bands) {
  const parts = [];
  let isFound = false;
  for (let at = 0; at < bands.length; at += 1) {
    let figures = null;
    let end = at;
    // A number and the lines of its name can be bands of their own.
    for (let count = 1; !figures && count < 5 && at + count <= bands.length; count += 1) {
      const own = bands.slice(at, at + count);
      const { size } = own[0].items[0].line || {};
      if (count > 1 && !(own.at(-2).low - own.at(-1).top < size)) break;
      figures = keyFigures(own.flatMap(({ items }) => items));
      end = at + count - 1;
    }
    if (figures) {
      // Further lines of the names.
      for (let more = end + 1; more < bands.length && more < end + 4; more += 1) {
        const longer = keyFigures(bands.slice(at, more + 1).flatMap(({ items }) => items));
        const gap = bands[more - 1].low - bands[more].top;
        if (!longer || gap > 0.6 * bands[more].items[0].line.size) break;
        figures = longer;
        end = more;
      }
      if (goesOnBelow(figures, bands[end], bands[end + 1])) return null;
      isFound = true;
      parts.push({ answered: figures, bands: bands.slice(at, end + 1) });
      at = end;
    } else if (parts.length && !last(parts).answered) last(parts).bands.push(bands[at]);
    else parts.push({ bands: [bands[at]] });
  }
  return isFound ? parts : null;
}

/** Bands of a page in stretches, those with questions and their boxes to tick, or null. */
function answeredBands(bands) {
  // The boxes can come closer to the longest line of a question than two columns do.
  const edges = bands.flatMap(({ items }) => {
    const ticks = items.filter(isTick).map(({ box }) => box[0]);
    const from = leastOf(ticks);
    return items.some(({ line, box }) => line && box[2] < from) ? [from] : [];
  });
  if (!edges.length) return null;
  const edge = leastOf(edges);
  // Two columns with lists of boxes are no questions with answers. A name stands above the boxes.
  const all = bands.flatMap(({ items }) => items);
  const start = edge - 2 * sizeOf(all);
  const left = all.filter(({ box }) => box[0] < start && box[2] < edge);
  const right = all.filter(({ box }) => box[0] >= start);
  const own = left.filter(isTick).length;
  const isList = own > 1 || flowIn(right)?.heads > 0;
  if (isList && areTexts([left, right])) return null;
  // Questions with their boxes below them, in both columns.
  const others = [left.length - own, right.filter(item => !isAnswer(item)).length];
  if (own > 1 && right.filter(isTick).length > 1 && leastOf(others) > 2) return null;
  // A list of boxes above or below the questions has no answers beside it.
  const isOwnList = ({ items }) =>
    items.every(({ box }) => box[0] < edge - 1) && items.some(item => isTick(item));
  const isAcross = band =>
    isOwnList(band) || band.items.some(({ box }) => box[0] < edge - 1 && box[2] > edge);
  const parts = [];
  for (const band of bands) {
    const isOut = isAcross(band);
    if (parts.length && last(parts).isOut === isOut) last(parts).bands.push(band);
    else parts.push({ isOut, bands: [band] });
  }
  for (const part of parts) {
    if (part.isOut) continue;
    const items = part.bands.flatMap(band => band.items);
    if (items.some(isTick)) part.answered = answeredParts(items, edge);
  }
  if (!parts.some(({ answered }) => answered)) return null;
  // The rest is grouped as if there were no such questions.
  return parts.reduce((joined, part) => {
    const before = last(joined);
    if (before && !before.answered && !part.answered) addTo(before.bands, part.bands);
    else joined.push(part);
    return joined;
  }, []);
}

/** The lines of a band of names and values, each read from left to right. */
function rowsIn(items) {
  const rows = [];
  for (const item of bandInOrder(items)) {
    const row = last(rows);
    if (row && Math.abs(row[0].line.base - item.line.base) < 0.35 * item.line.size) row.push(item);
    else rows.push([item]);
  }
  return rows.map(row => {
    if (row.length === 1) return row[0];
    return asItem(rowLine(row));
  });
}

/** How wide the first word of a line is. */
function firstWord({ drawn }) {
  // A paragraph sign stays with its number.
  const start = drawn[0].char === '§' ? drawn.findIndex(({ char }) => char !== '§') : 0;
  const end = drawn.findIndex((glyph, index) => index > start && glyph.isWord);
  return (end === -1 ? last(drawn) : drawn[end - 1]).u1 - drawn[0].u0;
}

const DAY = new RegExp(`^\\d{1,2}\\.\\s(?:${MONTH})(?:$|\\s\\d{4}|\\s?[-–,])`, 'i');

/** The mark of a list entry at the start of a line, and where its text starts. */
function markOf(line) {
  const { drawn } = line;
  if (line.bullet) return line.bullet;
  if (drawn[0].form && drawn[1] && !drawn[1].form && drawn[0].u1 - drawn[0].u0 < 2.5 * line.size) {
    return { kind: 'form', mark: '', count: 1, u0: drawn[0].u0, textAt: drawn[1].u0 };
  }
  // `- 3 -` is a number between two dashes, and `- 3.000 €` one below zero.
  if (/^[-–—]/.test(line.text) && isNumeric(line.text)) return null;
  if (/^[-–—].*\s[-–—]$/.test(line.text)) return null;
  const end = drawn.findIndex((glyph, index) => index > 0 && glyph.isWord);
  if (end < 1 || end > 7) return null;
  const mark = drawn
    .slice(0, end)
    .map(({ char }) => char)
    .join('');
  const text = { mark, count: end, textAt: drawn[end].u0, u0: drawn[0].u0 };
  const gap = drawn[end].u0 - drawn[end - 1].u1;
  const [{ char }] = drawn;
  if (end === 1 && /[•◦▪▫‣●○■□◾◽▶►▸▹➢➤➔→⇒❖◆◇♦✓✔✗✘☐☑☒★☆⁃»›\uE000-\uF8FF\uFFFD]/u.test(char)) {
    return { ...text, kind: char };
  }
  if (end === 1 && /[·∙\-–—*o]/.test(char) && gap > (char === 'o' ? 0.4 : 0.1) * line.size) {
    return { ...text, kind: char, isDash: true };
  }
  // `3. March` is a day.
  if (/^\d{1,2}\.$/.test(mark) && DAY.test(line.text)) return null;
  if (/^(?:\(?\d{1,3}[.)]|\[\d{1,3}\])$/.test(mark))
    return { ...text, kind: 'number', value: parseInt(mark.replace(/\D/, ''), 10) };
  if (
    /^\(?[a-z][.)]$/i.test(mark) &&
    !(gap < 0.4 * line.size && mark.endsWith('.') && /[A-Z]/.test(mark))
  ) {
    return {
      ...text,
      kind: /[a-z]/.test(mark) ? 'letter' : 'capital',
      value: mark.replace(/\W/g, '').toLowerCase().charCodeAt(0) - 96
    };
  }
  if (/^\(?[ivx]{2,5}[.)]$/i.test(mark)) return { ...text, kind: 'roman' };
  return null;
}

const isCut = (level, upper, lower) =>
  level.some(
    ({ at, from, to }) =>
      // A line close below the words and no longer than they are underlines them.
      !(
        at > upper.base - 0.32 * upper.size &&
        from > upper.u0 - 0.6 * upper.size &&
        to < upper.u1 + 0.6 * upper.size
      ) &&
      at < upper.base - 0.05 * upper.size &&
      at > lower.base + 0.6 * lower.size &&
      Math.min(to, upper.u1) - Math.max(from, upper.u0) >
        0.5 * Math.min(upper.u1 - upper.u0, lower.u1 - lower.u0)
  );

const ENDED = /[.!?:;…]["“”»)]?$/;
const OPEN = /[,;&/(\-–]$/;
/** A line that ends so goes on, also when a date or a paragraph sign comes next. */
const OPEN_WORD =
  /\s(?:gemäß|gem\.|nach|laut|zu|von|vom|der|des|den|dem|die|das|und|oder|the|of|and|to)$/;
const OPEN_SMALL = /\s(?:in|mit|auf|für|bei|zum|zur|ein|eine|im|am|with|for|a)$/;

/** The usual step from line to line for each size of letters. */
function stepsOf(lines) {
  const steps = [];
  for (let index = 1; index < lines.length; index += 1) {
    const [a, b] = [lines[index - 1], lines[index]];
    const step = a.base - b.base;
    if (Math.abs(a.size - b.size) < 0.1 * a.size && step > 0.8 * a.size && step < 2 * a.size) {
      steps.push(step / a.size);
    }
  }
  return steps.length >= 3 ? median(steps) : 1.25;
}

/** So many bold letters at the end of a line are words, not a sign. */
const BOLD_END = 8;

/** Whether the line `next` belongs to the same paragraph as the lines before it. */
function goesOn(paragraph, next, column, context) {
  const { lines } = paragraph;
  const line = last(lines);
  const { size } = line;
  // The text of an event starts right of its date, and so do its other lines.
  if (next.hang) return false;
  const edge = line.hang || line.u0;
  const step = line.base - next.base;
  const ratio = next.size / size;
  if (line.turn !== next.turn) return false;
  if (ratio > 1.16 || ratio < 0.86) return false;
  if (step < 0.4 * size || step > 2.3 * size) return false;
  if (next.isRow || line.isRow) return false;
  // An entry of a table of contents ends with its page.
  if (LEADERS.test(line.text) || (entryNumber(line) && entryNumber(next))) return false;
  const mark = markOf(next);
  const goesOnSmall = /^\p{Ll}/u.test(next.text) && !mark;
  const hasHyphen = /\p{L}-$/u.test(line.text);
  if (mark && !(mark.isDash && !ENDED.test(line.text) && !paragraph.mark && mark.kind !== '*')) {
    const isWrapped =
      mark.kind === 'number' &&
      paragraph.mark?.kind !== 'number' &&
      !ENDED.test(line.text) &&
      line.u1 > column.u1 - 2 * size &&
      Math.abs(next.u0 - line.u0) < 0.3 * size;
    // `GV. NRW. | S. 442`: a letter with a point at the start of a full line.
    const isInside =
      mark.kind === 'capital' &&
      lines.length > 1 &&
      line.u1 > column.u1 - 0.5 * size &&
      Math.abs(next.u0 - line.u0) < 0.3 * size;
    if (!isWrapped && !isInside) return false;
  }
  if (
    /^(\d+(\.\d+)+\.?|§§?\s?\d+|(Artikel|Art\.|Anlage|Abschnitt|Kapitel)\s\d+)\s/.test(next.text) &&
    !OPEN.test(line.text) &&
    !(OPEN_WORD.test(line.text) && /^(?:[§A]|\d{1,2}\.\d{1,2}\.\d{4})/.test(next.text)) &&
    !(line.u1 > column.u1 - 3 * size && !isBold(next))
  )
    return false;
  if (isCut(context.level, line, next)) return false;
  const usual = Math.max(context.step * size, 1.1 * size);
  const own = lines.length > 1 ? lines[lines.length - 2].base - line.base : 0;
  const pitch = own || usual;
  // Large letters at the foot of a page: a full line whose sentence goes on.
  const isUnfinished =
    lines.length === 1 &&
    size > 1.2 * context.body &&
    step < 1.6 * size &&
    Math.abs(next.size - size) < 0.1 * size &&
    Math.abs(next.u0 - line.u0) < 0.5 * size &&
    line.u1 > column.u1 - 3 * size &&
    [OPEN_WORD, OPEN_SMALL].some(word => word.test(line.text));
  if (!isUnfinished && step > 1.28 * pitch && step > usual * 1.12) return false;
  if (own && step < 0.8 * own && own > 1.3 * size) return false;
  const nextBold = isBold(next);
  const lineBold = isBold(line);
  const isWide = column.u1 - column.u0 > 24 * size;
  const isFull =
    line.u1 >
    column.u1 -
      Math.max(firstWord(next) + 0.4 * size, (isWide && !ENDED.test(line.text) ? 4 : 0.6) * size);
  if (lineBold !== nextBold) {
    // Bold words can end within the next line.
    const startsSo =
      isFull && lines.length < 6 && isBold({ drawn: next.drawn.slice(0, 12) }) === lineBold;
    // Bold words can begin at the end of this line: `… . Even after the | reform of 2013 …`.
    const endsSo =
      nextBold && !ENDED.test(line.text) && isBold({ drawn: line.drawn.slice(-BOLD_END) });
    const partly = isFull && (goesOnSmall || hasHyphen || startsSo || endsSo);
    if (!partly && (isBold(lines[0]) !== nextBold || lines.length === 1)) return false;
  }
  if (!sharesColor(line, next) && !(isFull && lines.some(other => sharesColor(other, next)))) {
    return false;
  }
  if (hasHyphen && goesOnSmall) return true;
  // The lines of a title are broken where it looks good, not where they are full.
  const isSmallTitle =
    size > 1.1 * context.body && lineBold && nextBold && line.text.length > 15 && lines.length < 3;
  const isTitle =
    (size > 1.3 * context.body || isSmallTitle) &&
    step < 1.45 * size &&
    Math.abs(ratio - 1) < 0.03 &&
    lines.length < 5 &&
    !ENDED.test(line.text) &&
    Math.abs(next.u0 - line.u0) < 0.3 * size;
  if (isTitle) return true;
  if (
    paragraph.mark &&
    next.u0 < paragraph.mark.u0 + 0.3 * size &&
    paragraph.mark.textAt - paragraph.mark.u0 > 0.8 * size
  ) {
    // Text that starts below the sign, not below the text of the entry.
    const isHung = lines.length > 1 && line.u0 > next.u0 + 0.3 * size;
    if (isHung || !isFull) return false;
  }
  // Below the text of an entry, not below its sign.
  const isHanging =
    paragraph.mark &&
    paragraph.mark.textAt - paragraph.mark.u0 > 0.6 * size &&
    Math.abs(next.u0 - paragraph.mark.textAt) < 0.35 * size;
  if (isHanging && step < 1.12 * usual) return true;
  const middle = ({ u0, u1 }) => (u0 + u1) / 2;
  const isLeft = Math.abs(next.u0 - edge) < 0.5 * size;
  const isCentred = !isLeft && Math.abs(middle(next) - middle(line)) < 0.6 * size;
  if (isCentred) return true;
  if (!isLeft && line.hang) return false;
  if (lines[0].hang && isLeft && step < 1.4 * size && !ENDED.test(line.text)) return true;
  if (!isLeft) {
    const isFirst = lines.length === 1;
    const isIndentedBelow = isFirst && next.u0 > line.u0 && next.u0 - line.u0 < 9 * size;
    const hasInitial = lines.some(other => other.hasInitial) && lines.length < 6;
    const isIndented = (isFirst || hasInitial) && next.u0 < line.u0 && line.u0 - next.u0 < 6 * size;
    const isRight = Math.abs(next.u1 - line.u1) < 0.3 * size;
    if (!isIndentedBelow && !isIndented && !isRight) return false;
    if (isIndentedBelow && !paragraph.mark && !isFull && !goesOnSmall) return false;
  }
  if (goesOnSmall && !ENDED.test(line.text)) return true;
  return isFull;
}

/** Marks lines that start with a date or a page, a gap, and a text at the same place as in others. */
function markDates(lines) {
  const dated = lines.flatMap(line => {
    if (line.hang || !/^\p{L}{0,10}\.?\s?\d/u.test(line.text)) return [];
    const { drawn, size } = line;
    const at = drawn.findIndex(({ u0 }, index) => index && u0 - drawn[index - 1].u1 > 0.9 * size);
    if (at < 0 || at > 24) return [];
    const date = drawn
      .slice(0, at)
      .map(({ char, isWord }, index) => (isWord && index ? ' ' : '') + char)
      .join('');
    return DATE.test(date) || PAGE.test(date) ? [{ line, hang: drawn[at].u0 }] : [];
  });
  for (const { line, hang } of dated) {
    const same = dated.filter(
      other =>
        Math.abs(other.hang - hang) < 0.3 * line.size &&
        Math.abs(other.line.u0 - line.u0) < 2 * line.size
    );
    if (same.length < 3) continue;
    line.hang = hang;
    line.isRow = false;
  }
}

/**
 * Lines of one column as paragraphs, with the atoms between them.
 *
 * @returns {Object[]} `{ kind: 'text', lines, mark }` or the atoms as they are.
 */
export function paragraphsOf(group, context) {
  const lines = group.flatMap(({ line }) => (line ? [line] : []));
  const step = stepsOf(lines);
  const own = { ...context, step };
  const result = [];
  let current = null;
  markDates(lines);
  lines.forEach(line => {
    // The edge of lines with the same size around it: narrow and wide texts can follow each other.
    line.near = null;
  });
  const edgeOf = line => {
    if (line.near) return line.near;
    const near = lines.filter(
      other =>
        Math.abs(other.base - line.base) < 14 * line.size &&
        Math.abs(other.size / line.size - 1) < 0.2 &&
        other.u0 < line.u1 &&
        other.u1 > line.u0
    );
    line.near = {
      u0: leastOf(near.map(({ u0 }) => u0)),
      u1: mostOf(near.map(({ u1 }) => u1))
    };
    return line.near;
  };
  for (const { line, atom } of group) {
    if (atom) {
      result.push(atom);
      current = null;
      continue;
    }
    if (current && goesOn(current, line, edgeOf(last(current.lines)), own)) {
      current.lines.push(line);
      continue;
    }
    current = { kind: 'text', lines: [line], mark: markOf(line), column: edgeOf(line) };
    result.push(current);
  }
  return result;
}
