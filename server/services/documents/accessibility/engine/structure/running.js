// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What stands at the top and the bottom of every page: headers, footers and
 * page numbers. They are read once, or not at all when the text says the same.
 *
 * @module services/documents/accessibility/engine/structure/running
 */
import { around, heightOf, isInside } from '../boxes.js';
import { isBold, last, linesOf, median, leastOf, mostOf } from './glyphs.js';
import { gridRules, gridsOf, mergedRules, visibleRules } from './shapes.js';
import { isWholeUnit } from './tableNames.js';

const EDGE = 0.13;
const PAGE_NUMBER =
  /^[-–—|•·\s]*((seite|page|blatt|s\.|p\.|pag\.|strona|sayfa)\s*)?\d{1,4}(\s*(von|of|\/|\||de|di|sur|z)\s*\d{1,4})?[-–—|•·\s]*$/i;
const CALLED = /(seite|page|blatt|strona|sayfa|pagina|página)\s*\d{1,4}/i;
const DAY = /\d{1,2}\.\s?\d{1,2}\.\s?\d{2,4}|\d{4}-\d\d-\d\d/;
/** What a chart or a table is called: the number in it counts them, not the pages. */
const NAMED =
  /^(?:abb(?:ildung)?|tab(?:elle)?|schaubild|grafik|karte|fig(?:ure)?|table|chart)\.?\s?\d/i;
/** The source or the key of the table or chart on this page. */
const SOURCE = /^(?:(?:daten)?quellen?(?:angabe)?|sources?|legende|zeichenerklärung)\s?:/i;
/** The note to a mark in the table on this page. */
const MARKED = /^(?:\*{1,3}|[¹²³])\s?\)?\s?\p{L}|^(?:\*{1,3}|\d)\)\s?\p{L}/u;
/** So many pages have something at one place of their heads before it is one for the name of a section. */
const FEWEST_SLOTS = 5;
const ROMAN = /^[-–—\s]*[ivxlc]{1,7}[-–—\s]*$/i;

export const normal = text =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .replace(/\d+/g, '#');

/** Whether the numbers in repeated lines are the same or count the pages. */
function countsPages(entries) {
  const numbers = entries.map(({ line, page }) => ({
    page,
    values: (line.text.match(/\d+/g) || []).map(Number)
  }));
  const [first] = numbers;
  if (numbers.some(({ values }) => values.length !== first.values.length)) return false;
  return first.values.every((_, at) => {
    const same = numbers.filter(({ values }) => values[at] === first.values[at]).length;
    const steady = numbers.filter(
      ({ values, page }) => values[at] - page === first.values[at] - first.page
    ).length;
    return Math.max(same, steady) >= 0.7 * numbers.length;
  });
}

/** Lines in a table that says something else on every page belong to that table. */
function withoutTables(states, edges, repeated) {
  for (const [index, lines] of edges.entries()) {
    if (!lines.length) continue;
    const { parts, glyphs } = states[index];
    if (parts.level.length + parts.upright.length + parts.areas.length > 3000) continue;
    for (const { box, level, upright } of gridsOf(gridRules(parts))) {
      if (level.length < 3 || upright.length < 3) continue;
      const own = lines.filter(({ line }) => isInside(box, line.u0, line.base, 1));
      if (!own.length) continue;
      const inside = glyphs.filter(({ u0, base, turn }) => !turn && isInside(box, u0, base, 1));
      const others = linesOf(inside).lines.filter(({ text }) => !repeated.has(text));
      if (others.length) for (const entry of own) entry.isInTable = true;
    }
  }
  return edges.map(lines => lines.filter(({ isInTable }) => !isInTable));
}

/** Without lines beside three numbers or more: that is the last row of a table, not a footer. */
function withoutRows(lines) {
  const isNumber = ({ line }) => /\d/.test(line.text) && !/\p{L}{2}/u.test(line.text);
  return lines.filter(({ line }) => {
    const row = lines.filter(other => Math.abs(other.line.base - line.base) < 0.4 * line.size);
    return row.filter(isNumber).length < 3;
  });
}

/** Without the sources of charts and tables, and the lines right below that go on with them. */
function withoutSources(lines) {
  const own = new Set(lines.filter(({ line }) => SOURCE.test(line.text)));
  for (const { line } of own) {
    const next = lines.find(({ line: { base, size, u0 } }) => {
      const step = line.base - base;
      return step > 0.5 * size && step < 1.5 * size && Math.abs(u0 - line.u0) < size;
    });
    if (next) own.add(next);
  }
  return lines.filter(entry => !own.has(entry));
}

/**
 * A table without lines can run down to the foot of the page, with the same words in its last rows
 * on several pages: from the text down, each line with three pieces or more that begin where those
 * of the line above do.
 */
function withoutLastRows({ glyphs, parts: { sheet } }, lines, room) {
  const edge = sheet[1] + room;
  const isLow = ({ isTop }) => !isTop;
  if (lines.filter(isLow).length < 3) return lines;
  const low = glyphs.filter(({ base, turn, form }) => !turn && !form && base < edge + 0.5 * room);
  const levels = [];
  for (const line of linesOf(low).lines.sort((a, b) => b.base - a.base)) {
    const level = last(levels);
    if (level && level.base - line.base < 0.4 * line.size) level.lines.push(line);
    else levels.push({ base: line.base, lines: [line] });
  }
  const isNext = (above, below) => {
    if (!above || above.base - below.base > 2.5 * below.lines[0].size) return false;
    const level = below.lines.filter(own =>
      above.lines.some(other => Math.abs(own.u0 - other.u0) < 2 || Math.abs(own.u1 - other.u1) < 2)
    );
    return level.length > 2 && level.length >= 0.7 * below.lines.length;
  };
  const rows = [];
  let at = levels.findIndex(({ base }) => base < edge);
  while (at > 0 && at < levels.length && isNext(levels[at - 1], levels[at])) {
    rows.push(levels[at].base);
    at += 1;
  }
  return lines.filter(
    entry => !isLow(entry) || !rows.some(base => Math.abs(base - entry.line.base) < 1)
  );
}

/** Lines at the edges of a page, without those that belong to a table. */
function edgeLines(state) {
  const { glyphs, parts } = state;
  const { sheet } = parts;
  const room = EDGE * heightOf(sheet);
  const near = glyphs.filter(
    ({ base, turn, form, isLabel }) =>
      turn === 0 && !form && !isLabel && (base > sheet[3] - room || base < sheet[1] + room)
  );
  if (!near.length) return [];
  // The unit of a table can be the first line of several pages.
  const own = linesOf(near).lines.filter(({ text }) => !isWholeUnit(text));
  const lines = own.map(line => {
    const isTop = line.base > (sheet[1] + sheet[3]) / 2;
    return {
      line,
      page: state.index,
      isTop,
      at: isTop ? sheet[3] - line.base : line.base - sheet[1],
      key: normal(line.text)
    };
  });
  return withoutSources(withoutLastRows(state, withoutRows(lines), room));
}

/** Marks the glyphs of headers, footers and page numbers with `isRunning`. */
export function markRunning(states) {
  const usual = median(
    states.flatMap(({ glyphs }) => glyphs.filter((_, at) => at % 9 === 0).map(({ size }) => size))
  );
  let edges = states.map(edgeLines);
  const counts = new Map();
  for (const { line } of edges.flat()) counts.set(line.text, (counts.get(line.text) || 0) + 1);
  edges = withoutTables(
    states,
    edges,
    new Set([...counts].filter(([, count]) => count > 1).map(([text]) => text))
  );
  const groups = new Map();
  for (const lines of edges) {
    for (const entry of lines) {
      const { key, isTop, at } = entry;
      if (!key) continue;
      const own = groups.get(`${isTop}${key}`) || [];
      groups.set(`${isTop}${key}`, own);
      let group = own.find(other => Math.abs(other.at - at) < 5);
      if (!group) {
        group = { at, entries: [], pages: new Set() };
        own.push(group);
      }
      group.entries.push(entry);
      group.pages.add(entry.page);
    }
  }
  const drop = entry => {
    // What a mark on this page stands for is read on every page, after its text.
    const isNote = MARKED.test(entry.line.text);
    for (const glyph of entry.line.glyphs) glyph[isNote ? 'isFootNote' : 'isRunning'] = true;
    entry.isGone = true;
  };
  markNumbers(edges, drop);

  let body = null;
  const isElsewhere = (key, page) => {
    body ??= states.map(state =>
      normal(
        state.glyphs
          .filter(({ isSpace, isRunning }) => !isSpace && !isRunning)
          .map(({ char }) => char)
          .join('')
      )
    );
    return body.some((text, index) => index <= page + 1 && index !== page && text.includes(key));
  };
  const all = [...groups.values()].flat().flatMap(group => {
    const isName = NAMED.test(group.entries[0].line.text);
    if (!isName && countsPages(group.entries)) return [group];
    const byText = new Map();
    for (const entry of group.entries) {
      const { text } = entry.line;
      if (!byText.has(text)) byText.set(text, { at: group.at, entries: [], pages: new Set() });
      byText.get(text).entries.push(entry);
      byText.get(text).pages.add(entry.page);
    }
    return [...byText.values()];
  });
  // Below a line that is new on every page the text of the page has begun.
  const outer = new Map();
  for (const group of all) {
    if (group.pages.size > 1) continue;
    for (const { page, isTop, at, isGone, line } of group.entries) {
      const place = `${page}${isTop}`;
      const isText = !isGone && line.size > 0.9 * usual && /\p{L}{3}/u.test(line.text);
      if (isText) outer.set(place, Math.min(at, outer.get(place) ?? Infinity));
    }
  }
  const isInText = ({ page, isTop, at }) => at > (outer.get(`${page}${isTop}`) ?? Infinity) + 6;
  // The first line of a page with room below it.
  const isFirst = ({ page, isTop, at, key, line }) =>
    isTop &&
    key.replace(/#/g, '').length > 7 &&
    edges
      .flat()
      .every(
        other =>
          other.page !== page ||
          !other.isTop ||
          Math.abs(other.at - at) < 3 ||
          other.at > at + 1.8 * line.size
      );
  const firsts = [];
  for (const group of all) {
    if (group.entries.filter(isInText).length > 0.5 * group.entries.length) continue;
    const { size } = group.pages;
    if (size < 2) continue;
    // A title in large letters is read on every page, a small header once.
    const isOnMost = size > 3 && size > 0.6 * states.length;
    if (group.entries[0].line.size > (isOnMost ? 1.6 : 1.35) * usual) continue;
    const pages = [...group.pages];
    const span = mostOf(pages) - leastOf(pages) + 1;
    // On two pages of many it is chance or the same chart twice, unless it is the first line.
    if (size === 2 && states.length > 4 && !(span < 4 && group.entries.every(isFirst))) continue;
    if (size / span < 0.3) continue;
    const entries = group.entries.filter(({ isGone }) => !isGone);
    if (!entries.length) continue;
    for (const entry of entries.slice(1)) drop(entry);
    firsts.push(entries[0]);
  }
  // Only now: until all have been left out, each would be found again on the next page.
  const isNeedless = first => {
    const letters = first.key.replace(/#/g, '').length;
    return (letters < 4 && !DAY.test(first.line.text)) || isElsewhere(first.key, first.page);
  };
  const needless = new Set(firsts.filter(isNeedless));
  // The names of the chapters side by side: a row is read as a whole.
  const isRead = first => {
    const { page, isTop, at, line } = first;
    const isWord = entry => /\p{L}{3}/u.test(entry.key);
    const row = firsts.filter(
      other =>
        other.page === page &&
        other.isTop === isTop &&
        Math.abs(other.at - at) < 0.3 * line.size &&
        isWord(other)
    );
    const read = row.filter(other => !needless.has(other)).length;
    return isWord(first) && row.length > 2 && read >= 0.5 * row.length;
  };
  for (const first of firsts) {
    if (needless.has(first) && !isRead(first)) drop(first);
    else for (const glyph of first.line.glyphs) glyph.isKept = true;
  }
  for (const entry of namesOfSections(states, edges)) drop(entry);
  for (const [index, lines] of edges.entries()) keepNear(states[index], lines);
  for (const state of states) keepHeads(state);
  keepWhole(states, usual);
  for (const [index, lines] of edges.entries()) keepTitle(states[index], lines);
  const heads = headsOfText(states, edges);
  for (const [index, lines] of edges.entries())
    keepLargest(
      states[index],
      lines.filter(({ key }) => !heads.has(key))
    );
}

/**
 * Names of sections in the head of a page that no other page has, because the section fits on one: at
 * the place where other pages have theirs, and with the words of a heading on this very page.
 */
function namesOfSections(states, edges) {
  const isGone = ({ line }) => line.drawn.some(({ isRunning }) => isRunning);
  const tops = edges.flat().filter(({ isTop }) => isTop);
  const gone = tops.filter(isGone);
  return tops.filter(entry => {
    const { key, page, at, line } = entry;
    if (isGone(entry) || line.glyphs.some(({ isKept }) => isKept)) return false;
    if (key.replace(/#/g, '').length <= 7) return false;
    const isSlot = other =>
      Math.abs(other.at - at) < 3 && Math.abs(other.line.size - line.size) < 0.03 * line.size;
    const pages = new Set(gone.filter(isSlot).map(other => other.page));
    if (pages.size < FEWEST_SLOTS || pages.size < 0.3 * states.length) return false;
    const own = new Set(line.glyphs);
    const rest = states[page].glyphs.filter(
      glyph => !glyph.isRunning && !glyph.turn && !own.has(glyph)
    );
    return linesOf(rest).lines.some(other => normal(other.text) === key && other.base < line.base);
  });
}

/** Lines at the top of most pages of a document, some of them with a running text: page heads. */
function headsOfText(states, edges) {
  const pages = new Map();
  for (const [index, lines] of edges.entries()) {
    const keys = new Set(lines.filter(({ isTop }) => isTop).map(({ key }) => key));
    for (const key of keys) pages.set(key, [...(pages.get(key) || []), index]);
  }
  const known = new Map();
  const isText = index => {
    if (!known.has(index)) {
      const text = states[index].glyphs.filter(({ isRunning, turn }) => !isRunning && !turn);
      known.set(index, linesOf(text).lines.filter(line => line.text.length > 50).length > 7);
    }
    return known.get(index);
  };
  const often = [...pages].filter(([, own]) => own.length > 0.5 * states.length);
  return new Set(often.filter(([, own]) => own.some(isText)).map(([key]) => key));
}

/**
 * A line far closer to the text of the page than to the header or footer beyond
 * it belongs to that text, also when other pages have it at the same place: the
 * source of a chart, its legend.
 */
function keepNear({ glyphs }, lines) {
  const text = glyphs.filter(({ isSpace, isRunning, turn }) => !isSpace && !isRunning && !turn);
  for (const isTop of [true, false]) {
    const gone = lines
      .filter(entry => entry.isTop === isTop && entry.line.glyphs.some(glyph => glyph.isRunning))
      .sort((a, b) => a.at - b.at);
    const inner = ({ line }) =>
      leastOf(
        text
          .filter(({ u0, base }) => {
            const isInner = isTop ? base < line.base - 2 : base > line.base + 2;
            return isInner && u0 > line.u0 - 40 && u0 < line.u1 + 40;
          })
          .map(({ base }) => Math.abs(base - line.base))
      );
    const first = gone.findIndex((entry, at) => {
      const before = gone.slice(0, at).findLast(other => entry.at - other.at > 3);
      if (!before) return false;
      const { base, size } = entry.line;
      const gap = inner(entry);
      // The first line of one column, level with that of the next.
      const isLevel = text.some(other => Math.abs(other.base - base) < 2);
      if (isTop && isLevel && gap < 3.2 * size) return true;
      return gap < 2.2 * size && gap < 0.6 * (entry.at - before.at);
    });
    if (first < 0) continue;
    for (const { at, line } of gone) {
      if (at > gone[first].at - 3) for (const glyph of line.glyphs) glyph.isRunning = false;
    }
  }
}

/**
 * The lines of the head of a table that is drawn between two rules over its full width, with a row
 * right below it: names of one, two and three lines do not stand level with each other.
 */
function betweenRules(lines, parts) {
  const rules = mergedRules(visibleRules(parts))
    .filter(({ from, to }) => to - from > 0.5 * (parts.sheet[2] - parts.sheet[0]))
    .sort((a, b) => b.at - a.at);
  const isWithin = ({ from, to }, { u0, u1 }) => u0 > from - 2 && u1 < to + 2;
  for (const [index, low] of rules.entries()) {
    const own = lines.filter(line => isWithin(low, line));
    const row = own.filter(({ base, size }) => base < low.at && base > low.at - 2.2 * size);
    const level = row.filter(({ base, size }) => Math.abs(base - row[0].base) < 0.3 * size);
    if (level.length < 3) continue;
    const high = rules
      .slice(0, index)
      .findLast(
        ({ at, from, to }) =>
          at > low.at + 1.2 * row[0].size &&
          Math.abs(from - low.from) < 3 &&
          Math.abs(to - low.to) < 3
      );
    if (!high || high.at - low.at > 9 * row[0].size) continue;
    const head = own.filter(({ base }) => base > low.at && base < high.at);
    const starts = head.filter(
      (line, at) => !head.slice(0, at).some(({ u0, u1 }) => u0 < line.u1 && u1 > line.u0)
    );
    if (starts.length > 2) return head;
  }
  return [];
}

/**
 * The names of the columns can stand at the edge of a page, the same ones on several pages. They
 * belong to the row of the table right below them, not to the header: going up from the first
 * row, every line that is close to the one below it, when several of them stand side by side.
 */
function keepHeads({ glyphs, parts }) {
  const { sheet } = parts;
  const top = glyphs.filter(
    ({ base, turn, form, isExtra }) =>
      !turn && !form && !isExtra && base > sheet[3] - 2.5 * EDGE * heightOf(sheet)
  );
  if (!top.some(({ isRunning }) => isRunning)) return;
  const isGone = line => line.drawn.some(({ isRunning }) => isRunning);
  const keep = line => {
    for (const glyph of line.glyphs) {
      if (glyph.isRunning) glyph.isRepeatedHead = true;
      glyph.isRunning = false;
    }
  };
  const { lines } = linesOf(top);
  for (const line of betweenRules(lines, parts)) if (isGone(line)) keep(line);
  // The second line of a name whose first one is read.
  for (const line of lines.toSorted((a, b) => b.base - a.base)) {
    const goesOn = ({ base, u0, u1 }) =>
      base - line.base > 0.5 * line.size &&
      base - line.base < 1.5 * line.size &&
      Math.min(u1, line.u1) > Math.max(u0, line.u0);
    if (isGone(line) && lines.some(other => !isGone(other) && goesOn(other))) keep(line);
  }
  const levels = [];
  for (const line of lines) {
    const level = levels.find(({ base, size }) => Math.abs(base - line.base) < 0.4 * size);
    if (level) level.lines.push(line);
    else levels.push({ base: line.base, size: line.size, lines: [line] });
  }
  levels.sort((a, b) => b.base - a.base);
  const lowest = levels.findLastIndex(({ lines }) => lines.some(isGone));
  if (lowest < 0) return;
  const isRow = ({ lines: own }) => own.length > 2;
  // Up from a row, with more room below names in the middle of a high cell.
  const headAbove = (row, room) => {
    let first = row;
    while (first > 0) {
      const [above, below] = [levels[first - 1], levels[first]];
      const reach = (first === row ? room : 2.2) * Math.max(above.size, below.size);
      if (above.base - below.base > reach) break;
      first -= 1;
    }
    const own = levels.slice(first, row);
    return own.some(isRow) ? own : [];
  };
  const row = levels.findIndex((level, at) => at > lowest && isRow(level));
  const wide = row < 0 ? [] : headAbove(row, 3.6);
  // Some columns can be empty in the first row; then it has to stand close below its head.
  const own = wide.length || !levels[lowest + 1] ? wide : headAbove(lowest + 1, 2.8);
  // Level with the number of a page stands the head of the page.
  const isOfPage = ({ lines: all }) => all.some(({ text }) => CALLED.test(text));
  for (const level of own) if (!isOfPage(level)) level.lines.forEach(keep);
}

/** The lines at the top of a page that go on from one to the next as those of one title do. */
function titlesOf({ glyphs, parts: { sheet } }, usual) {
  const low = sheet[3] - 2 * EDGE * heightOf(sheet);
  const top = glyphs.filter(({ base, turn, form }) => !turn && !form && base > low);
  const lines = linesOf(top).lines.sort((a, b) => b.base - a.base);
  const isAlone = line =>
    !lines.some(other => other !== line && Math.abs(other.base - line.base) < 0.4 * line.size);
  const goesOn = (line, next) => {
    const step = line.base - next.base;
    return (
      step > 0.8 * line.size &&
      step < 1.6 * line.size &&
      Math.abs(line.size - next.size) < 0.05 * line.size &&
      isBold(line) === isBold(next) &&
      (Math.abs(line.u0 - next.u0) < line.size ||
        Math.abs(line.u0 + line.u1 - next.u0 - next.u1) < 2 * line.size)
    );
  };
  const runs = [];
  for (const line of lines.filter(isAlone)) {
    const run = last(runs);
    if (run && goesOn(last(run), line)) run.push(line);
    else runs.push([line]);
  }
  const isTitle = ([line]) => NAMED.test(line.text) || isBold(line) || line.size > 1.15 * usual;
  return runs.filter(run => run.length > 1 && isTitle(run));
}

/**
 * A title of several lines is read as a whole or not at all. Not all of its lines may be the same on
 * the other pages, or stand high enough for the head of a page.
 */
function keepWhole(states, usual) {
  const said = new Set();
  const isGone = ({ drawn }) => drawn.some(({ isRunning }) => isRunning);
  for (const state of states) {
    if (!state.glyphs.some(({ isRunning }) => isRunning)) {
      for (const run of titlesOf(state, usual)) said.add(run.map(({ text }) => text).join(' '));
      continue;
    }
    for (const run of titlesOf(state, usual)) {
      const text = run.map(line => line.text).join(' ');
      const isSplit = run.some(isGone) && !run.every(isGone);
      if (isSplit) {
        const isSaid = said.has(text);
        for (const { glyphs } of run) for (const glyph of glyphs) glyph.isRunning = isSaid;
      }
      if (!run.some(isGone)) said.add(text);
    }
  }
}

/** A page with nothing but a picture keeps its title, also when the page before has the same one. */
function keepTitle({ glyphs, isScan }, lines) {
  if (isScan || glyphs.some(({ isSpace, isRunning }) => !isSpace && !isRunning)) return;
  const titles = lines.filter(({ isTop, key }) => isTop && key.replace(/#/g, '').length > 7);
  const size = mostOf(titles.map(({ line }) => line.size));
  const title = titles.find(({ line }) => line.size === size);
  for (const glyph of title?.line.glyphs || []) glyph.isRunning = false;
}

/**
 * What is set larger than all other words of a page is the title of this page, not the head of all
 * pages: a slide or a map with the same title as the one before. A second title goes with it.
 */
function keepLargest({ glyphs }, lines) {
  const isGone = ({ line }) => line.drawn.some(({ isRunning }) => isRunning);
  const isWords = ({ text }) => /\p{L}{3}/u.test(text);
  const gone = lines.filter(
    entry => entry.isTop && isGone(entry) && isWords(entry.line) && !CALLED.test(entry.line.text)
  );
  const size = mostOf(gone.map(({ line }) => line.size));
  const text = glyphs.filter(({ isRunning, turn, form }) => !isRunning && !turn && !form);
  if (!gone.length || !text.length) return;
  if (size < 1.08 * median(text.map(glyph => glyph.size))) return;
  const others = linesOf(text).lines.filter(isWords);
  if (!others.length || size < 1.08 * mostOf(others.map(line => line.size))) return;
  const titles = gone.filter(({ line }) => line.size > 0.98 * size);
  const isNext = ({ line }) =>
    titles.some(
      title =>
        title.line.base > line.base &&
        title.line.base - line.base < 2.2 * size &&
        Math.min(title.line.u1, line.u1) > Math.max(title.line.u0, line.u0)
    );
  for (const entry of gone) {
    if (titles.includes(entry) || isNext(entry))
      for (const glyph of entry.line.glyphs) glyph.isRunning = false;
  }
}

/** Whether a number stands in the line right above or below another one, as in a column. */
const standsOver = ({ line, at }, { line: own, at: ownAt }) =>
  /^\d[\d.,/]*$/.test(line.text) &&
  Math.abs(at - ownAt) > 0.8 * own.size &&
  Math.abs(at - ownAt) < 2.2 * own.size &&
  Math.min(line.u1, own.u1) > Math.max(line.u0, own.u0);

/** Whether a year stands level with a text right beside it: that is when it happened. */
const isYearOf = ({ line }, others) =>
  /^(?:1[5-9]|20)\d\d$/.test(line.text) &&
  others.some(
    ({ line: { base, u0, text } }) =>
      Math.abs(base - line.base) < 0.3 * line.size &&
      u0 > line.u1 &&
      u0 - line.u1 < 4 * line.size &&
      /\p{L}{2}.*\s.*\p{L}{2}/u.test(text)
  );

/** Numbers of pages: they grow with the page, or say what they are. */
function markNumbers(edges, drop) {
  const plain = [];
  for (const lines of edges) {
    for (const isTop of [true, false]) {
      const own = lines.filter(entry => entry.isTop === isTop);
      const outer = leastOf(own.map(({ at }) => at));
      for (const entry of own) {
        const { text } = entry.line;
        if (!PAGE_NUMBER.test(text) && !ROMAN.test(text)) continue;
        // Right below another number: it is one of a column.
        if (!CALLED.test(text) && own.some(other => standsOver(other, entry))) continue;
        if (isYearOf(entry, own)) continue;
        if (CALLED.test(text)) drop(entry);
        else
          plain.push({
            entry,
            isOuter: entry.at < outer + 6,
            value: parseInt(text.replace(/\D*/, ''), 10)
          });
      }
    }
  }
  const shifts = new Map();
  for (const { entry, value } of plain) {
    if (!Number.isFinite(value)) continue;
    const shift = value - entry.page;
    if (!shifts.has(shift)) shifts.set(shift, new Set());
    shifts.get(shift).add(entry.page);
  }
  for (const { entry, isOuter, value } of plain) {
    const count = shifts.get(value - entry.page)?.size || 0;
    if (
      (count >= 2 && (isOuter || count > 0.3 * edges.length)) ||
      (isOuter && entry.at < 60) ||
      (!Number.isFinite(value) && isOuter)
    )
      drop(entry);
  }
}

/**
 * Leaves out what comes back on every page beside the text: a turned or slanted
 * line at the edge, a logo. The first one stays. A large picture is no logo: other
 * pages have another one at the same place.
 */
export function dropRepeated(blocks, states) {
  const isLarge = ({ page, pageBox: [l, b, r, t] }) => {
    const [left, low, right, high] = states[page].parts.sheet;
    return (r - l) * (t - b) > 0.2 * (right - left) * (high - low);
  };
  // A logo comes back on most pages. Photos at one place of some pages are different ones.
  const isLogo = own => {
    const [l, b, r, t] = own[0].pageBox;
    const [left, low, right, high] = states[own[0].page].parts.sheet;
    const isSmall = (r - l) * (t - b) < 0.03 * (right - left) * (high - low);
    const span = last(own).page - own[0].page + 1;
    return isSmall ? own.length >= 0.3 * span : own.length > 4 && own.length >= 0.6 * span;
  };
  // Turned names of columns, bars and axes stand further in, or right beside their chart.
  const figures = blocks.filter(({ kind }) => kind === 'figure');
  const isAtEdge = ({ page, lines }) => {
    const [l, b, r, t] = around(lines.flatMap(({ drawn }) => drawn.map(({ box }) => box)));
    const [left, low, right, high] = states[page].page.pageBox;
    const [wide, tall] = [0.1 * (right - left), 0.1 * (high - low)];
    const isOut = r < left + wide || l > right - wide || t < low + tall || b > high - tall;
    const isBeside = ({ page: other, pageBox: [x, y, u, v] }) =>
      other === page && l < u + 15 && r > x - 15 && b < v + 15 && t > y - 15;
    return isOut && !figures.some(isBeside);
  };
  const groups = new Map();
  for (const block of blocks) {
    let key = null;
    if (block.kind === 'text' && (block.isAskew || (block.isTurned && isAtEdge(block)))) {
      key = normal(block.lines.map(({ text }) => text).join(' '));
    } else if (block.kind === 'figure' && !block.links && !block.isScan && !isLarge(block)) {
      // Charts at the same place have numbers of their own.
      const words = (block.glyphs || []).map(({ char }) => char).join('');
      key = `${block.pageBox.map(value => Math.round(value / 3)).join('|')}|${words}`;
    }
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(block);
  }
  const gone = new Set();
  // Small ornaments: the same drawing at any place of many pages.
  const small = new Map();
  for (const block of blocks) {
    if (block.kind !== 'figure' || block.links || block.isScan || block.glyphs?.length) continue;
    const [l, b, r, t] = block.pageBox;
    if (Math.max(r - l, t - b) > 50) continue;
    const key = `${Math.round((r - l) / 2)}/${Math.round((t - b) / 2)}/${block.shapes.length}`;
    if (!small.has(key)) small.set(key, []);
    small.get(key).push(block);
  }
  for (const own of small.values()) {
    if (new Set(own.map(({ page }) => page)).size > 2) for (const block of own) gone.add(block);
  }
  for (const own of groups.values()) {
    const pages = new Set(own.map(({ page }) => page)).size;
    if (pages < 2 || pages !== own.length) continue;
    if (own[0].kind === 'figure') {
      const shapes = new Set(own.map(block => block.shapes.length));
      if (pages < 3 || shapes.size > 1 || !isLogo(own)) continue;
    }
    for (const block of own.slice(1)) gone.add(block);
  }
  for (const block of gone) {
    for (const { glyphs } of block.lines || [block]) {
      for (const glyph of glyphs || []) glyph.isRunning = true;
    }
  }
  return blocks.filter(block => !gone.has(block));
}
