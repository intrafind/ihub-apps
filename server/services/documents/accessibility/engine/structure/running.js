// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What stands at the top and the bottom of every page: headers, footers and
 * page numbers. They are read once, or not at all when the text says the same.
 *
 * @module services/documents/accessibility/engine/structure/running
 */
import { heightOf, isInside, last, linesOf, median, leastOf, mostOf } from './glyphs.js';
import { gridRules, gridsOf } from './shapes.js';

const EDGE = 0.13;
const PAGE_NUMBER =
  /^[-–—|•·\s]*((seite|page|blatt|s\.|p\.|pag\.|strona|sayfa)\s*)?\d{1,4}(\s*(von|of|\/|\||de|di|sur|z)\s*\d{1,4})?[-–—|•·\s]*$/i;
const CALLED = /(seite|page|blatt|strona|sayfa|pagina|página)\s*\d{1,4}/i;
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

/** Lines at the edges of a page. */
function edgeLines(state) {
  const { glyphs, parts } = state;
  const { sheet } = parts;
  const room = EDGE * heightOf(sheet);
  const near = glyphs.filter(
    ({ base, turn, form, isLabel }) =>
      turn === 0 && !form && !isLabel && (base > sheet[3] - room || base < sheet[1] + room)
  );
  if (!near.length) return [];
  const lines = linesOf(near).lines.map(line => {
    const isTop = line.base > (sheet[1] + sheet[3]) / 2;
    return {
      line,
      page: state.index,
      isTop,
      at: isTop ? sheet[3] - line.base : line.base - sheet[1],
      key: normal(line.text)
    };
  });
  return withoutRows(lines);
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
    for (const glyph of entry.line.glyphs) glyph.isRunning = true;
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
    if (countsPages(group.entries)) return [group];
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
    if (group.entries[0].line.size > 1.35 * usual) continue;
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
  for (const first of firsts) {
    const letters = first.key.replace(/#/g, '').length;
    if (letters < 4 || isElsewhere(first.key, first.page)) drop(first);
    else for (const glyph of first.line.glyphs) glyph.isKept = true;
  }
  for (const [index, lines] of edges.entries()) keepNear(states[index], lines);
  for (const [index, lines] of edges.entries()) keepTitle(states[index], lines);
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

/** A page with nothing but a picture keeps its title, also when the page before has the same one. */
function keepTitle({ glyphs, isScan }, lines) {
  if (isScan || glyphs.some(({ isSpace, isRunning }) => !isSpace && !isRunning)) return;
  const titles = lines.filter(({ isTop, key }) => isTop && key.replace(/#/g, '').length > 7);
  const size = mostOf(titles.map(({ line }) => line.size));
  const title = titles.find(({ line }) => line.size === size);
  for (const glyph of title?.line.glyphs || []) glyph.isRunning = false;
}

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
    shifts.set(shift, (shifts.get(shift) || 0) + 1);
  }
  for (const { entry, isOuter, value } of plain) {
    const count = shifts.get(value - entry.page) || 0;
    if (count >= 2 || (isOuter && entry.at < 60) || (!Number.isFinite(value) && isOuter))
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
  const groups = new Map();
  for (const block of blocks) {
    let key = null;
    if (block.kind === 'text' && (block.isTurned || block.isAskew)) {
      key = normal(block.lines.map(({ text }) => text).join(' '));
    } else if (block.kind === 'figure' && !block.links && !block.isScan && !isLarge(block)) {
      key = block.pageBox.map(value => Math.round(value / 3)).join('|');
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
