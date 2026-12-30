// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What somebody who looks at a page is told about how it is read: its blocks
 * with numbers in the order of reading, and what is on the page but is not
 * read. Also says which pages need no look.
 *
 * @module services/documents/accessibility/engine/reviewBlocks
 */
import { gathererOf } from './readingView.js';

/** Letters of a block that are shown, from its start and its end. */
const START = 90;
const END = 40;
const CELL = 36;
const MOST_ROWS = 40;
const MOST_HIDDEN = 12;
/** A page with less text says too little to be read wrongly. */
const FEW_LETTERS = 60;
/** Points: a smaller picture is an ornament. */
const LEAST_PICTURE = 28;
/** Share of the page a picture covers when it is its ground. */
const GROUND = 0.8;
/** Share of the height at the top and at the bottom where running heads stand. */
const EDGE = 0.14;

/** Blocks that are only text. */
const TEXTS = /^(?:P|H[1-6]|LI|TOCI|Note|Caption)$/;

const area = ([left, bottom, right, top]) => Math.max(0, right - left) * Math.max(0, top - bottom);
const common = (a, b) => [
  Math.max(a[0], b[0]),
  Math.max(a[1], b[1]),
  Math.min(a[2], b[2]),
  Math.min(a[3], b[3])
];
const around = boxes =>
  boxes.reduce((sum, box) => [
    Math.min(sum[0], box[0]),
    Math.min(sum[1], box[1]),
    Math.max(sum[2], box[2]),
    Math.max(sum[3], box[3])
  ]);

/**
 * What a text has in common with the same head or foot on other pages. Its number may change from page
 * to page, but not in a heading: `Chapter 1` and `Chapter 2` are not the same.
 */
const patternsOf = ({ text, role, box }) => {
  const letters = text.replace(/\s+/g, '').toLowerCase();
  if (/^H\d/.test(role)) return [letters];
  return [letters, `${letters.replace(/\d+/g, '#')} ${Math.round(box[1] / 3)}`];
};

/** `12`, `- 3 -`, `Seite 4 von 9` */
const PAGE_NUMBER =
  /^[-–—|\s]*(?:(?:seite|page|s\.|p\.)\s*)?\d{1,4}(?:\s*(?:von|of|\/)\s*\d{1,4})?[-–—|\s]*$/i;

/**
 * The parts of a plan that can be moved: an entry of a list or of a table of
 * contents, and every other block as a whole.
 *
 * @param {Object[]} nodes
 * @returns {Object[]} `{ node, list?, depth? }`; the lists inside of an entry are parts of their own.
 */
export function unitsOf(nodes) {
  const units = [];
  const visit = (node, depth) => {
    if ((node.role !== 'L' && node.role !== 'TOC') || !node.children?.length) {
      units.push({ node });
      return;
    }
    for (const entry of node.children) {
      if (entry.role !== 'LI') {
        units.push({ node: entry, ...(entry.role === 'TOCI' ? { list: node, depth: 1 } : {}) });
        continue;
      }
      const body = entry.children?.find(({ role }) => role === 'LBody');
      const inner = [];
      const own = [...(body?.children || [])];
      while (own.at(-1)?.role === 'L') inner.unshift(own.pop());
      const isWhole = !inner.length || (!own.length && !body.content?.length);
      const part = isWhole
        ? entry
        : {
            ...entry,
            children: entry.children.map(child =>
              child === body ? { ...body, children: own } : child
            )
          };
      units.push({ node: part, list: node, depth });
      if (!isWhole) inner.forEach(list => visit(list, depth + 1));
    }
  };
  nodes.forEach(node => visit(node, 1));
  return units;
}

/** The rows of a table: its cells as they stand in the plan. */
export function rowsOf(table) {
  const rows = [];
  const visit = node => {
    if (node.role === 'TR') rows.push(node);
    else if (node.role !== 'Caption') node.children?.forEach(visit);
  };
  table.children?.forEach(visit);
  return rows;
}

/** How many rows at the start and columns at the left are heads. */
function headsOf(rows) {
  let headRows = 0;
  const isHeadRow = ({ children = [] }) =>
    children.length > 0 && children.every(({ role }) => role === 'TH');
  while (headRows < rows.length && isHeadRow(rows[headRows])) headRows += 1;
  const isNamed = ({ children = [] }) => children[0]?.role === 'TH';
  const rest = rows.slice(headRows);
  return {
    headRows,
    headColumns: rest.length && rest.filter(isNamed).length > rest.length / 2 ? 1 : 0
  };
}

const clip = (text, start, end = 0) =>
  text.length <= start + end + 3
    ? text
    : `${text.slice(0, start).trimEnd()} … ${end ? text.slice(-end).trimStart() : ''}`.trimEnd();

/** Which letters of which objects the plan names, by page. */
function usedIn(plan) {
  const used = plan.pages.map(() => new Map());
  const visit = ({ content = [], children = [] }) => {
    for (const { page, keys = [], from = 0, to = Infinity } of content) {
      for (const key of keys) {
        if (!used[page]) continue;
        if (!used[page].has(key)) used[page].set(key, []);
        used[page].get(key).push([from, to]);
      }
    }
    children.forEach(visit);
  };
  plan.children.forEach(visit);
  return used;
}

/** Pictures and lines of text on a page that nothing reads. */
function hiddenOn({ index, characters, shapes, pageBox }, used) {
  const found = [];
  for (const { key, box, clip: cut, isPicture } of shapes) {
    if (!isPicture || !key || used.has(key)) continue;
    const seen = common(cut ? common(box, cut) : box, pageBox);
    if (seen[2] - seen[0] < LEAST_PICTURE || seen[3] - seen[1] < LEAST_PICTURE) continue;
    if (area(seen) > GROUND * area(pageBox)) continue;
    if (found.some(other => area(common(other.box, seen)) > 0.9 * area(seen))) continue;
    found.push({ role: 'Figure', box: seen, text: '', content: [{ page: index, keys: [key] }] });
  }
  const counts = new Map();
  const lines = [];
  const drawn = [];
  for (const letter of characters) {
    const { key } = letter.text;
    const at = counts.get(key) || 0;
    counts.set(key, at + 1);
    if (letter.code <= 32) continue;
    if (used.get(key)?.some(([from, to]) => at >= from && at < to)) {
      drawn.push(letter);
      continue;
    }
    const line = lines.at(-1);
    const size = Math.max(4, letter.box[3] - letter.box[1]);
    const isSame =
      line &&
      Math.min(Math.abs(line.last.y - letter.y), Math.abs(line.last.x - letter.x)) < 0.5 * size &&
      Math.hypot(line.last.x - letter.x, line.last.y - letter.y) < 6 * size;
    if (isSame) Object.assign(line, { last: letter }).letters.push({ letter, key, at });
    else lines.push({ last: letter, letters: [{ letter, key, at }] });
  }
  const places = new Set(
    drawn.map(({ x, y, code }) => `${Math.round(x)}/${Math.round(y)}/${code}`)
  );
  for (const { letters } of lines) {
    // A shadow of a text that is read, dots and page numbers are left out.
    const isShadow = ({ letter: { x, y, code } }) =>
      [-1, 0, 1].some(dx =>
        [-1, 0, 1].some(dy => places.has(`${Math.round(x) + dx}/${Math.round(y) + dy}/${code}`))
      );
    const words = letters.filter(({ letter }) => /\p{L}/u.test(String.fromCodePoint(letter.code)));
    if (words.length < 3 || letters.filter(isShadow).length > 0.5 * letters.length) continue;
    const content = [];
    for (const { key, at } of letters) {
      const item = content.at(-1);
      if (item?.keys[0] === key) item.to = at + 1;
      else content.push({ page: index, keys: [key], from: at, to: at + 1 });
    }
    found.push({ role: 'P', box: around(letters.map(({ letter }) => letter.box)), content });
  }
  return found;
}

/**
 * Looks at a plan page by page.
 *
 * @param {Object} plan - After `normalizePlan`.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {Object[]} One entry per page: `{ index, blocks, hidden, before, under }`. A block is
 *   `{ number, id, role, box, text, depth?, rows?, isRunning }`; `hidden` has what is not read, with
 *   numbers that go on after the blocks; `before` has blocks that began on an earlier page, and
 *   `under` the headings the page stands under. `isScan`: its words were recognised;
 *   `tableBefore`: a table at the end of the page before that may go on here.
 */
export function blocksOf(plan, pages) {
  const gather = gathererOf(pages);
  const used = usedIn(plan);
  const views = pages.map(page => ({
    index: page.index,
    pageBox: page.pageBox,
    blocks: [],
    before: [],
    hidden: hiddenOn(page, used[page.index] || new Map())
  }));
  /** The headings a page stands under, the last one of each level. */
  let path = [];
  const under = views.map(() => null);
  const pagesIn = (node, found = new Set()) => {
    node.content?.forEach(({ page }) => found.add(page));
    node.children?.forEach(child => pagesIn(child, found));
    return found;
  };
  for (const { node, depth } of unitsOf(plan.children)) {
    [...pagesIn(node)].forEach((page, at) => {
      const view = views[page];
      const { box, areas, text } = gather(node, page);
      if (!view || !box) return;
      const block = { id: node.id, role: node.role || 'P', box, text, ...(depth ? { depth } : {}) };
      if (areas.length > 1 && areas.length < 5 && TEXTS.test(block.role)) block.areas = areas;
      if (node.role === 'Figure' && node.alt) block.alt = node.alt;
      if (node.role === 'Table') {
        const rows = rowsOf(node);
        Object.assign(block, headsOf(rows));
        // Also those that stand on an earlier page only.
        block.heads = rows
          .slice(0, block.headRows)
          .flatMap(row => row.children || [])
          .map(cell => gather(cell).text);
        block.rows = rows
          .map(row =>
            (row.children || []).map(cell => ({
              isHead: cell.role === 'TH',
              colSpan: cell.colSpan || 1,
              ...gather(cell, page)
            }))
          )
          // A row on another page has nothing here.
          .filter(cells => cells.some(cell => cell.box));
      }
      view[at ? 'before' : 'blocks'].push(block);
      under[page] ??= path;
    });
    if (/^H[1-6]$/.test(node.role)) {
      const level = Number(node.role[1]);
      path = [
        ...path.filter(({ role }) => Number(role[1]) < level),
        { role: node.role, text: gather(node).text }
      ];
    }
  }
  views.forEach((view, at) => (view.under = under[at] || []));
  const running = new Map();
  const pictures = new Map();
  const placeOf = ({ box }) => box.map(Math.round).join('/');
  for (const view of views) {
    const [, bottom, , top] = view.pageBox;
    for (const entry of view.hidden) {
      if (entry.role !== 'Figure') continue;
      pictures.set(placeOf(entry), (pictures.get(placeOf(entry)) || 0) + 1);
    }
    let number = 0;
    for (const block of view.blocks) block.number = number += 1;
    for (const entry of view.hidden) {
      entry.number = number += 1;
      entry.text ??= gather({ content: entry.content }, view.index).text;
    }
    for (const entry of [...view.blocks, ...view.hidden]) {
      const margin = EDGE * (top - bottom);
      entry.isAtEdge = entry.box[1] > top - margin || entry.box[3] < bottom + margin;
      if (!entry.isAtEdge || !entry.text) continue;
      for (const pattern of patternsOf(entry)) {
        if (!running.has(pattern)) running.set(pattern, new Set());
        running.get(pattern).add(view.index);
      }
    }
  }
  for (const view of views) {
    for (const block of [...view.blocks, ...view.hidden]) {
      block.isRunning =
        block.isAtEdge &&
        Boolean(block.text) &&
        (PAGE_NUMBER.test(block.text) ||
          patternsOf(block).some(pattern => running.get(pattern).size > 1));
    }
    for (const entry of view.hidden) {
      if (entry.role === 'Figure') entry.isRunning = pictures.get(placeOf(entry)) > 1;
    }
  }
  views.forEach((view, at) => {
    view.isScan = Boolean(plan.pages[at]?.reasons?.includes('read-from-scan'));
    // Two tables in the plan can be one for the eye: whoever looks has to know its heads.
    const isText = ({ isRunning }) => !isRunning;
    const first = view.before.length ? null : view.blocks.find(isText);
    const last =
      views[at - 1] && [...views[at - 1].before, ...views[at - 1].blocks].findLast(isText);
    if (first?.rows?.length && last?.rows?.length && widthOf(first) === widthOf(last)) {
      view.tableBefore = last;
    }
  });
  return views;
}

const ENDS = /[.!?:;,)"“”»]$/;

/**
 * Whether a page can be read wrongly at all. One plain column of paragraphs
 * cannot, and a page without words has nothing to look at.
 */
export function needsLook({ blocks, before, hidden }) {
  const all = [...before, ...blocks];
  const letters = all.reduce((sum, { text }) => sum + text.replace(/\s/g, '').length, 0);
  // A table that only goes on here cannot be corrected, but a person can be told.
  const goesOn = before.some(({ rows }) => rows);
  if (letters < FEW_LETTERS || (!blocks.length && !goesOn)) return false;
  if (hidden.some(({ isRunning }) => !isRunning)) return true;
  if (all.some(({ role }) => role !== 'P' && role !== 'TOCI')) return true;
  // A short line without an end can be a heading.
  if (
    all.some(
      ({ role, text, isRunning }) =>
        role === 'P' && text.length < 80 && !ENDS.test(text) && !isRunning
    )
  )
    return true;
  return all.some((block, at) => at > 0 && all[at - 1].box[1] < block.box[3] - 4);
}

/** What a number stands for in the picture of the page: `{ number, box, kind, areas?, cells? }`. */
export const marksOf = ({ blocks, hidden }) => [
  ...hidden.slice(0, MOST_HIDDEN).map(({ number, box }) => ({ number, box, kind: 'hidden' })),
  ...blocks.map(({ number, box, areas, role, rows }) => ({
    number,
    box,
    ...(areas ? { areas } : {}),
    kind: rows ? 'table' : role === 'Figure' ? 'figure' : 'text',
    ...(rows ? { cells: rows.flat().flatMap(cell => (cell.box ? [cell.box] : [])) } : {})
  }))
];

const widthOf = ({ rows }) =>
  Math.max(...rows.map(cells => cells.reduce((sum, { colSpan }) => sum + colSpan, 0)));

const quoted = (text, start, end) => JSON.stringify(clip(text, start, end));

function tableLines({ rows, headRows, headColumns }) {
  const shown =
    rows.length > MOST_ROWS ? [...rows.slice(0, MOST_ROWS - 5), ...rows.slice(-4)] : rows;
  const width = widthOf({ rows });
  return {
    title: `${rows.length} rows, ${width} columns, headRows ${headRows}, headColumns ${headColumns}`,
    lines: shown.map(cells => {
      const at = rows.indexOf(cells) + 1;
      const texts = cells.map(
        ({ text, isHead, colSpan }) =>
          `${isHead ? 'H:' : ''}${clip(text, CELL)}${colSpan > 1 ? ` (over ${colSpan})` : ''}`
      );
      return `   row ${at}: ${texts.join(' | ')}`;
    })
  };
}

const REPEATED = ' (page number, or also on other pages)';
const NAMES = { LI: 'list item', TOCI: 'contents entry', Table: 'table', Figure: 'picture' };

const namesOf = ({ heads }) =>
  heads.length
    ? `heads of the columns: ${heads.map(head => clip(head, CELL)).join(' | ')}`
    : 'no heads';

/** The page as a list in plain text, for whoever looks at its picture. */
export function describeBlocks({ blocks, before, hidden, under, isScan, tableBefore }) {
  const lines = [];
  if (isScan) lines.push('This page is a scan. Its words come from a text recognition.');
  if (under.length) {
    const path = under.map(({ role, text }) => `${role} ${quoted(text, 40)}`).join(' > ');
    lines.push(`Headings above, from the pages before: ${path}`);
  }
  if (before.length) {
    lines.push('Goes on from the page before (read first, cannot be changed here):');
    for (const block of before) {
      const { role, text, rows } = block;
      if (rows) {
        lines.push(
          `-  table, ${rows.length} rows here, ${namesOf(block)}`,
          ...tableLines(block).lines
        );
      } else lines.push(`-  ${NAMES[role] || role} ${quoted(text, 40, 30)}`);
    }
  }
  if (tableBefore) lines.push(`The page before ends with a table, ${namesOf(tableBefore)}`);
  lines.push('Read in this order:');
  for (const block of blocks) {
    const { number, role, depth, text, rows, alt, isRunning } = block;
    const kind = `${NAMES[role] || role}${depth > 1 ? ` level ${depth}` : ''}`;
    if (rows) {
      const table = tableLines(block);
      lines.push(`${number}  table, ${table.title}`, ...table.lines);
      continue;
    }
    const words = text || role !== 'Figure' ? ` ${quoted(text, START, END)}` : '';
    lines.push(
      `${number}  ${kind}${words}${alt ? `, described as ${quoted(alt, 300)}` : ''}${isRunning ? REPEATED : ''}`
    );
  }
  const shown = hidden.slice(0, MOST_HIDDEN);
  if (shown.length) {
    lines.push('On the page, but not read:');
    for (const { number, role, text, isRunning } of shown) {
      const what = role === 'Figure' ? 'picture' : `text ${quoted(text, 60)}`;
      lines.push(`${number}  ${what}${isRunning ? REPEATED : ''}`);
    }
  }
  return lines.join('\n');
}
