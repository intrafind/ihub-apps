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
import { linerOf, turned } from './reviewLines.js';
import { markUnreadTitles } from './unreadTitles.js';

/** Letters of a block that are shown, from its start and its end. */
const START = 90;
const END = 40;
const CELL = 36;
/** Of a line that is not the first of its cell: enough to find it on the page. */
const NEXT_LINE = 16;
/** Of a head or a value in a row as it is heard. */
const HEARD = 24;
const MOST_ROWS = 60;
/** Text of more lines than this is no part of a table that came out loose. */
const MOST_LINES = 40;
/** The numbers of the lines begin here, or at a later hundred, so nobody takes them for blocks. */
const HUNDRED = 100;
const MOST_HIDDEN = 12;
const MOST_NOTES = 8;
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

const PAGE_WORD = /(?:^|[^\p{L}])(?:seite|page|s\.|p\.)[\s:]*\d/iu;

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

/** Whether a row is a name for the rows below it: one head, and nothing beside it. */
export function isGroupName({ children = [] }) {
  const filled = children.filter(cell => cell.content?.length || cell.children?.length);
  return (
    filled.length === 1 &&
    filled[0] === children[0] &&
    filled[0].role === 'TH' &&
    filled[0].scope === 'Row' &&
    (children.length > 1 || filled[0].colSpan > 1)
  );
}

/** How many rows at the start and columns at the left are heads. */
function headsOf(rows) {
  let headRows = 0;
  const isHeadRow = ({ children = [] }) =>
    children.length > 0 &&
    children.every(({ role }) => role === 'TH') &&
    !isGroupName({ children });
  while (headRows < rows.length && isHeadRow(rows[headRows])) headRows += 1;
  const rest = rows.slice(headRows).filter(row => !isGroupName(row));
  const isNamed = ({ children = [] }) =>
    children[0]?.role === 'TH' || children.some(({ headers }) => headers?.length);
  return {
    headRows,
    headColumns: rest.length && rest.filter(isNamed).length > rest.length / 2 ? 1 : 0
  };
}

/** How a row is heard: its name, and each value after the heads of its column. */
function heardRow(grid, at, textOf) {
  const isName = cell => cell.role === 'TH' && cell.scope !== 'Column';
  const line = grid[at].filter(place => place?.isFirst);
  // A later part of a table names the cells of the first part that count for it.
  const wanted = new Set(line.flatMap(({ cell }) => cell.headers || []));
  const named = wanted.size
    ? grid
        .flat()
        .flatMap(place => (place?.isFirst && wanted.has(place.cell.id) ? [place.cell] : []))
    : [];
  const names = [...line.map(({ cell }) => cell), ...named].filter(isName).map(textOf);
  const values = line
    .filter(({ cell }) => !isName(cell) && textOf(cell))
    .map(({ cell }) => {
      const column = grid[at].findIndex(place => place?.cell === cell);
      const heads = new Set(
        named
          .filter(({ id, scope }) => scope === 'Column' && cell.headers?.includes(id))
          .map(head => clip(textOf(head), HEARD))
      );
      for (let above = 0; above < at && !cell.headers; above += 1) {
        const head = grid[above][column]?.cell;
        if (head && head !== cell && head.role === 'TH' && head.scope === 'Column') {
          heads.add(clip(textOf(head), HEARD));
        }
      }
      return `${[...heads].filter(Boolean).join(', ') || 'no head'}: ${clip(textOf(cell), HEARD)}`;
    });
  return `${
    names
      .filter(Boolean)
      .map(name => clip(name, 2 * HEARD))
      .join(', ') || 'no name'
  } - ${values.join('; ') || 'nothing'}`;
}

/** Rows that tell most about a table when they are heard: the first, one in the middle, the last, the fullest. */
function rowsToHear(shown) {
  const body = shown.filter(
    ({ isGroup, cells }) => !isGroup && !cells.every(({ isHead }) => isHead)
  );
  if (!body.length) return [];
  const linesIn = ({ cells }) => Math.max(...cells.map(({ lines }) => lines.length));
  const fullest = body.reduce((best, row) => (linesIn(row) > linesIn(best) ? row : best));
  const some = [body[0], body[Math.floor(body.length / 2)], body.at(-1), fullest];
  return shown.filter(row => some.includes(row));
}

/** The columns of a table by its rows of cells, with cells over several rows. */
export function gridOf(rows) {
  const taken = rows.map(() => []);
  rows.forEach((cells, at) => {
    let column = 0;
    for (const cell of cells) {
      while (taken[at][column]) column += 1;
      const [wide, high] = [cell.colSpan || 1, cell.rowSpan || 1];
      for (let down = 0; down < high && at + down < rows.length; down += 1) {
        for (let right = 0; right < wide; right += 1) {
          taken[at + down][column + right] = { cell, isFirst: !down && !right, isBelow: down > 0 };
        }
      }
      column += wide;
    }
  });
  return taken;
}
export const widthOf = rows => Math.max(0, ...gridOf(rows).map(({ length }) => length));

/** Dots that lead to a value say nothing. */
const withoutDots = text => text.replace(/\s*\.{4,}/g, '');
const clip = (whole, start, end = 0) => {
  const text = withoutDots(whole);
  return clipped(text, start, end);
};
const clipped = (text, start, end) =>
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
    if (letter.code <= 32 || letter.text.isHidden) continue;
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
  // Only letters at the height of a hidden one can lie on it: a page can have very many.
  const heights = new Set(
    lines.flatMap(({ letters }) =>
      letters.flatMap(({ letter: { y } }) => [-1, 0, 1].map(dy => Math.round(y) + dy))
    )
  );
  const places = new Set(
    drawn
      .filter(({ y }) => heights.has(Math.round(y)))
      .map(({ x, y, code }) => `${Math.round(x)}/${Math.round(y)}/${code}`)
  );
  for (const { letters } of lines) {
    // A shadow of a text that is read, dots and page numbers are left out.
    const isShadow = ({ letter: { x, y, code } }) =>
      [-1, 0, 1].some(dx =>
        [-1, 0, 1].some(dy => places.has(`${Math.round(x) + dx}/${Math.round(y) + dy}/${code}`))
      );
    const words = letters.filter(({ letter }) => /\p{L}/u.test(String.fromCodePoint(letter.code)));
    const said = letters.map(({ letter }) => String.fromCodePoint(letter.code)).join('');
    const box = around(letters.map(({ letter }) => letter.box));
    // The year of a chart or a value, but not the number of a page at its edge.
    const margin = EDGE * (pageBox[3] - pageBox[1]);
    const isAtEdge = box[1] > pageBox[3] - margin || box[3] < pageBox[1] + margin;
    const isNumber = !isAtEdge && (said.match(/\d/g)?.length || 0) > 1;
    if (words.length < 3 && !isNumber) continue;
    if (letters.filter(isShadow).length > 0.5 * letters.length) continue;
    const content = [];
    for (const { key, at } of letters) {
      const item = content.at(-1);
      if (item?.keys[0] === key) item.to = at + 1;
      else content.push({ page: index, keys: [key], from: at, to: at + 1 });
    }
    found.push({ role: 'P', box, content });
  }
  return found;
}

/**
 * Which blocks may fall silent: the number of a page, also with words around it, and a head or foot
 * that is still read elsewhere. A single number at the edge can be a sum, and words that differ in a
 * number can be titles.
 */
function markSilent(views) {
  const lettersOf = ({ text }) => text.replace(/\s+/g, '').toLowerCase();
  const read = new Map();
  /** How far the printed numbers are from those of the pages, with the pages where it is so. */
  const shifts = new Map();
  const shiftOf = ({ text }, index) => Number(/\d+/.exec(text)[0]) - index;
  for (const { index, blocks, hidden } of views) {
    for (const block of blocks) {
      if (!read.has(lettersOf(block))) read.set(lettersOf(block), []);
      read.get(lettersOf(block)).push(block);
    }
    for (const block of [...blocks, ...hidden]) {
      if (!block.isAtEdge || !PAGE_NUMBER.test(block.text)) continue;
      const shift = shiftOf(block, index);
      if (!shifts.has(shift)) shifts.set(shift, new Set());
      shifts.get(shift).add(index);
    }
  }
  for (const { index, blocks } of views) {
    for (const block of blocks) {
      if (!block.isRunning) continue;
      const isOwn = block.text.match(/\d+/g)?.some(number => Number(number) === index + 1);
      block.isPageNumber = PAGE_NUMBER.test(block.text)
        ? isOwn || shifts.get(shiftOf(block, index)).size > 1
        : Boolean(isOwn) && PAGE_WORD.test(block.text);
      block.copies = read.get(lettersOf(block)).filter(other => other !== block);
      block.maySilence = block.isPageNumber || block.copies.length > 0;
    }
  }
}

/**
 * Looks at a plan page by page.
 *
 * @param {Object} plan - After `normalizePlan`.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {Object[]} One entry per page: `{ index, blocks, hidden, before, under }`. A block is
 *   `{ number, id, role, box, text, depth?, rows?, isRunning, maySilence }`; `hidden` has what is not
 *   read, with
 *   numbers that go on after the blocks, and `isUnread` and `titleOf` for titles, see
 *   `unreadTitles.js`; `before` has blocks that began on an earlier page, and
 *   `under` the headings the page stands under. `isScan`: its words were recognised;
 *   `tableBefore`: a table at the end of the page before that may go on here. `lines` of a block are
 *   its pieces, see `reviewLines.js`, with a `number` where the list shows them; those of a table
 *   are also in its cells. `rowsAt`: which rows of the whole table `rows` are, of
 *   `rowCount`. The table that goes on from the page before has the number 0.
 */
export function blocksOf(plan, pages) {
  const gather = gathererOf(pages);
  const linesOf = linerOf(pages);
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
        const shown = rows
          .map((row, at) => ({
            at,
            isGroup: isGroupName(row),
            cells: (row.children || []).map(cell => ({
              isHead: cell.role === 'TH',
              colSpan: cell.colSpan || 1,
              ...(cell.rowSpan > 1 ? { rowSpan: cell.rowSpan } : {}),
              ...gather(cell, page),
              lines: linesOf(cell, page)
            }))
          }))
          // A row on another page has nothing here.
          .filter(({ cells }) => cells.some(cell => cell.box));
        block.rows = shown.map(({ cells }) => cells);
        block.rowsAt = shown.map(({ at }) => at);
        block.rowCount = rows.length;
        block.groupRows = shown.flatMap(({ isGroup }, at) => (isGroup ? [at + 1] : []));
        block.lines = block.rows.flat().flatMap(({ lines }) => lines);
        const texts = new Map();
        const textOf = cell => {
          if (!texts.has(cell)) texts.set(cell, gather(cell).text);
          return texts.get(cell);
        };
        const grid = gridOf(rows.map(({ children = [] }) => children));
        block.heard = rowsToHear(shown).map(row => ({
          row: shown.indexOf(row) + 1,
          text: heardRow(grid, row.at, textOf)
        }));
      } else block.lines = linesOf(node, page);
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
      entry.lines = linesOf(entry, view.index);
    }
    numberLines(view, content => gather({ content }, view.index).text);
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
  markSilent(views);
  markUnreadTitles(views, pages);
  views.forEach((view, at) => {
    view.isScan = Boolean(plan.pages[at]?.reasons?.includes('read-from-scan'));
    // Two tables in the plan can be one for the eye: whoever looks has to know its heads.
    const isText = ({ isRunning }) => !isRunning;
    const isBreak = ({ role }) => /^H\d|^Figure$/.test(role);
    const first = view.before.length ? null : view.blocks.find(isText);
    const above = views[at - 1] ? [...views[at - 1].before, ...views[at - 1].blocks] : [];
    const last = above.findLastIndex(({ rows }) => rows?.length);
    if (first && last >= 0 && !isBreak(first) && !above.slice(last + 1).some(isBreak)) {
      view.tableBefore = above[last];
    }
  });
  return views;
}

/** Whether a text looks like a part of a table: its lines have gaps, or most of them end early. */
function isLoose({ role, box, lines }, isBesideTable) {
  if (!TEXTS.test(role) || role === 'TOCI') return false;
  if (lines.length < 2 || lines.length > MOST_LINES) return false;
  const isGap = (line, at) => at > 0 && Math.abs(line.box[1] - lines[at - 1].box[1]) < 2;
  if (lines.some(isGap)) return true;
  const isShort = line => line.box[2] - line.box[0] < 0.8 * (box[2] - box[0]);
  return isBesideTable && lines.slice(0, -1).filter(isShort).length * 2 >= lines.length - 1;
}

/** Gives the lines of tables and of what may be a part of one a number and their text. */
function numberLines({ before, blocks, hidden }, textOf) {
  const table = before.findLast(({ rows }) => rows);
  if (table) table.number = 0;
  let number = HUNDRED * Math.max(1, Math.ceil((blocks.length + hidden.length + 1) / HUNDRED));
  const all = [...(table ? [table] : []), ...blocks];
  const hasTable = all.some(({ rows }) => rows);
  for (const block of all) {
    if (!block.rows && !isLoose(block, hasTable)) continue;
    block.hasLines = true;
    for (const line of block.lines) {
      line.number = number += 1;
      line.text = line.kind === 'field' ? '(field)' : textOf(line.content);
      if (line.kind === 'picture' && !line.text) line.text = '(picture)';
    }
  }
}

/**
 * Whether a page has words to look at. Words that stand on the page and are not read are words, too:
 * all of them can have ended up in a picture.
 */
export function needsLook({ blocks, before, hidden }) {
  const silent = hidden.filter(({ isRunning }) => !isRunning);
  // A table that only goes on here cannot be corrected, but a person can be told.
  // A picture of the page before can have taken all words of this one.
  const goesOn = before.some(({ rows, role, text }) => rows || (role === 'Figure' && text));
  if (!blocks.length && !goesOn && !silent.length) return false;
  const letters = [...before, ...blocks, ...silent].reduce(
    (sum, { text }) => sum + (text || '').replace(/\s/g, '').length,
    0
  );
  return letters >= FEW_LETTERS;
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

const quoted = (text, start, end) => JSON.stringify(clip(text, start, end));

const numbered = lines =>
  lines
    .map(({ number, text }, at) => `#${number} ${clip(text, at ? NEXT_LINE : CELL)}`)
    .join(' / ');

function tableLines({ rows, headRows, headColumns, groupRows, number, heard = [] }) {
  const grid = gridOf(rows);
  const groups = groupRows.length ? `, groupRows ${groupRows.join(' ')}` : '';
  const isShown = at => rows.length <= MOST_ROWS || at < MOST_ROWS - 5 || at >= rows.length - 4;
  return {
    title: `${rows.length} rows, ${widthOf(rows)} columns${number === 0 ? '' : `, headRows ${headRows}`}, headColumns ${headColumns}${groups}`,
    lines: [
      ...grid.flatMap((line, at) => {
        if (!isShown(at)) return [];
        const texts = Array.from(line, place => {
          if (!place) return '';
          const { cell, isFirst, isBelow } = place;
          if (!isFirst) return isBelow ? '^' : '<';
          // Only the last table that goes on from the page before has numbers at its lines.
          const hasNumbers = cell.lines.some(({ number: own }) => own);
          return `${cell.isHead ? 'H:' : ''}${hasNumbers ? numbered(cell.lines) : clip(cell.text, CELL)}`;
        });
        return [`   row ${at + 1}: ${texts.join(' | ')}`];
      }),
      ...heard.map(({ row, text }) => `   row ${row} is heard as: ${text}`)
    ]
  };
}

/** Letters of a picture that are shown: a text that it took by mistake has to be noticed. */
const IN_PICTURE = 160;
const SWALLOWED = 300;
const QUESTIONS = {
  order:
    'does each text follow the one it belongs to, and are no numbers or labels of a chart or plan among the texts?',
  tables: 'is each table one table, with every value under its own heads and beside its own name?',
  pictures:
    'is each chart, plan and diagram one picture, and nothing of it read as loose words or missing?',
  fields:
    'does each field to fill in or to tick come right after or before its own question, with no other question, field or sentence between them?',
  letters: 'are all words, names, dates and numbers those on the picture, letter by letter?'
};

const REPEATED = ' (page number, or also on other pages)';
const UNREAD = ' (also on the next pages, but read on none)';
const titleOver = number => ` (a title right above ${number})`;
const APART = ' (its lines stand far apart: "split" it when they are not one text)';
/** So many heights of a line without a letter lie between two parts of a text that is not one. */
const FAR = 6;
const SHORT = 120;

/** Whether the lines of a text stand in places of the page that have nothing to do with each other. */
function isApart({ role, text, lines = [] }) {
  // A longer text goes on in the next column.
  if (!TEXTS.test(role) || text.length > SHORT) return false;
  const words = lines.filter(({ kind }) => !kind);
  return words.some(({ box, turn }, at) => {
    const last = words[at - 1];
    if (!last || last.turn !== turn) return false;
    const [own, before] = [turned(box, turn), turned(last.box, turn)];
    const gap = (from, to) => Math.max(own[from] - before[to], before[from] - own[to]);
    const height = Math.min(own[3] - own[1], before[3] - before[1]);
    // Beside each other a wide gap is usual, such as before the page in a table of contents.
    return gap(1, 3) > FAR * height;
  });
}
const NAMES = { LI: 'list item', TOCI: 'contents entry', Table: 'table', Figure: 'picture' };

const namesOf = ({ heads }) =>
  heads.length
    ? `heads of the columns: ${heads.map(head => clip(head, CELL)).join(' | ')}`
    : 'no heads';

/**
 * The page as a list in plain text, for whoever looks at its picture.
 *
 * @param {Object} view - From `blocksOf`.
 * @param {string[]} [notes] - What was not possible of the corrections made before.
 * @param {string[]} [doubts] - What the answer has to say something about: `order`, `tables`,
 *   `pictures`, `fields` or `letters`.
 */
export function describeBlocks(
  { blocks, before, hidden, under, isScan, tableBefore },
  notes = [],
  doubts = []
) {
  const lines = [];
  if (isScan) lines.push('This page is a scan. Its words come from a text recognition.');
  if (under.length) {
    const path = under.map(({ role, text }) => `${role} ${quoted(text, 40)}`).join(' > ');
    lines.push(`Headings above, from the pages before: ${path}`);
  }
  if (before.length) {
    lines.push('Goes on from the page before (read first, stands in no "order"):');
    for (const block of before) {
      const { number, role, text, rows } = block;
      if (rows) {
        const table = tableLines(block);
        lines.push(
          `${number ?? '-'}  table, here ${table.title}, ${namesOf(block)}`,
          ...table.lines
        );
      } else if (role === 'Figure' && text) {
        lines.push(
          `-  picture of the page before. These words on this page are only a part of it, and nobody hears them: ${quoted(text, SWALLOWED, END)}`
        );
      } else lines.push(`-  ${NAMES[role] || role} ${quoted(text, 40, 30)}`);
    }
  }
  if (tableBefore) {
    const columns = widthOf(tableBefore.rows);
    lines.push(`The page before ends with a table of ${columns} columns, ${namesOf(tableBefore)}`);
  }
  lines.push('Read in this order:');
  for (const block of blocks) {
    const { number, role, depth, text, rows, alt, maySilence } = block;
    const kind = `${NAMES[role] || role}${depth > 1 ? ` level ${depth}` : ''}`;
    if (rows) {
      const table = tableLines(block);
      lines.push(`${number}  table, ${table.title}`, ...table.lines);
      continue;
    }
    if (block.hasLines) {
      lines.push(
        `${number}  ${kind} in lines: ${numbered(block.lines)}${isApart(block) ? APART : ''}`
      );
      continue;
    }
    const isPicture = role === 'Figure';
    const isField = !text && block.lines?.some(({ kind: own }) => own === 'field');
    if (isField) {
      lines.push(`${number}  ${kind} (field to fill in, without a word of its own)`);
      continue;
    }
    const words = isPicture
      ? text &&
        `${alt ? '' : ', only its description will be heard, not its words'} ${quoted(text, IN_PICTURE, END)}`
      : ` ${quoted(text, START, END)}`;
    lines.push(
      `${number}  ${kind}${words}${alt ? `, described as ${quoted(alt, 300)}` : ''}${maySilence ? REPEATED : ''}${isApart(block) ? APART : ''}`
    );
  }
  const shown = hidden.slice(0, MOST_HIDDEN);
  if (shown.length) {
    lines.push('On the page, but not read:');
    for (const { number, role, text, isRunning, isUnread, titleOf } of shown) {
      const what = role === 'Figure' ? 'picture' : `text ${quoted(text, 60)}`;
      const isTitle = isUnread || titleOf;
      const note = isTitle ? (isUnread ? UNREAD : titleOver(titleOf)) : isRunning ? REPEATED : '';
      lines.push(`${number}  ${what}${note}`);
    }
  }
  if (hidden.length > shown.length) {
    lines.push(`-  and ${hidden.length - shown.length} more texts or pictures that are not read`);
  }
  if (doubts.length) {
    lines.push('Not sure yet. Check each of these on the picture and answer it in "doubts":');
    for (const about of doubts) lines.push(`-  ${about}: ${QUESTIONS[about]}`);
  }
  if (notes.length) {
    lines.push('Of your corrections before, these were not possible. Do them in another way:');
    for (const note of notes.slice(0, MOST_NOTES)) lines.push(`-  ${note}`);
  }
  return lines.join('\n');
}
