// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The structure of a document, read from what its pages look like: headings,
 * paragraphs, lists, tables, figures and the order they are read in.
 *
 * @module services/documents/accessibility/engine/planStructure
 */
import { textAt } from './pdfObjects.js';
import { markGrounds, visibleRules } from './structure/shapes.js';
import {
  boxOnPage,
  isBold,
  markStrong,
  median,
  shareInside,
  addTo,
  leastOf,
  mostOf,
  linesOf
} from './structure/glyphs.js';
import { bookmarksOf, metaTitleOf } from './structure/outline.js';
import {
  gatherLists,
  joinBroken,
  joinHeadings,
  joinTables,
  joinLabels,
  markCaptions,
  markContents,
  markNotes
} from './structure/flow.js';
import { markHeadings, textOf } from './structure/headings.js';
import { isTorn, labelCells, labelFields } from './structure/labels.js';
import { declaredLanguage, mainLanguage } from './structure/language.js';
import { cardsApart } from './structure/cards.js';
import { headOf, nodeMaker } from './structure/nodes.js';
import { hasOddNumbers } from './structure/levelWords.js';
import { layPage, readPage } from './structure/page.js';
import { dropRepeated, markRunning } from './structure/running.js';
import { nameLaterParts } from './structure/laterParts.js';
import { partMeltedRows } from './structure/meltedRows.js';
import { takeNamesBeside } from './structure/namesBeside.js';
import { nameTables, nameUnits, partsOf } from './structure/tableNames.js';
import { gatherRests } from './structure/tableRests.js';
import { isNumeric } from './structure/textTable.js';

const DOUBTFUL = 0.25;
const LOCALES = {
  de: 'de-DE',
  en: 'en-GB',
  fr: 'fr-FR',
  it: 'it-IT',
  es: 'es-ES',
  pl: 'pl-PL',
  tr: 'tr-TR',
  nl: 'nl-NL',
  pt: 'pt-PT'
};

/** Every block and what is in its cells know their page. */
function setPage(blocks, page, turn) {
  for (const block of blocks) {
    block.page = page;
    for (const line of block.lines || []) line.page = page;
    if (block.box)
      block.pageBox = boxOnPage(turn, block.box).map(value => Math.round(value * 100) / 100);
    for (const cell of block.cells || []) setPage(cell.blocks, page, turn);
  }
}

/**
 * @param {Object[]} pages - From `readDocument`.
 * @param {{ doc?: Object, language?: string, title?: string }} [options]
 * @returns {Object} The plan, see concepts/pdf-accessibility/README.md.
 */
export function planStructure(pages, { doc = null, language, title } = {}) {
  markStrong(pages);
  const states = pages.map(readPage);
  for (const state of states) labelFields(state);
  markRunning(states);
  markGrounds(states);
  const reasons = states.map(() => []);
  const confidence = [];
  let blocks = [];
  // A stamp or a line at the edge says nothing about the page that was scanned with the others.
  const hasScans = states.some(({ isScan }) => isScan);
  const isPartScan = ({ letters, parts: { sheet, pictures } }) =>
    hasScans && letters < 300 && pictures.some(({ box }) => shareInside(sheet, box) > 0.85);
  for (const state of states) {
    const { index } = state;
    const { blocks: found, doubt, isUnsureTable } = layPage(state);
    const laid = found.flatMap(cardsApart);
    const melted = laid.filter(({ kind }) => kind === 'table').filter(partMeltedRows);
    const named = nameTables(takeNamesBeside(laid), visibleRules(state.parts));
    const own = nameLaterParts(gatherRests(named, state.parts.sheet));
    setPage(own, index, state.turn);
    const { sheet } = state.parts;
    const isForm = isToFill(state);
    for (const block of own) {
      block.isOnForm = isForm;
      if (block.lines) block.isLow = block.lines[0].base < sheet[1] + 0.12 * (sheet[3] - sheet[1]);
    }
    confidence.push(Math.max(0, Math.min(1, 1 - doubt)));
    if (doubt > DOUBTFUL || isTorn(own)) reasons[index].push('unsure-order');
    if (isUnsureTable || melted.length) reasons[index].push('unsure-table');
    if (state.isScan || isPartScan(state)) reasons[index].push('scanned');
    // What we read ourselves was compared with a second reading.
    const isOfFile = (state.isLevelled || state.isRecognised) && !state.page.isRead;
    if (isOfFile && hasOddNumbers(linesOf(state.glyphs).lines.map(({ text }) => text)))
      reasons[index].push('unsure-numbers');
    addTo(blocks, own);
  }

  blocks = joinLabels(dropRepeated(blocks, states));
  // A logo that comes back on every page counts once.
  const outlined = outlinedIn(blocks, states);
  for (const { page } of outlined) reasons[page].push('outlined-text');
  const texts = blocks.filter(({ kind }) => kind === 'text');
  const bodySize = weightedSize(texts);
  markContents(blocks);
  markNotes(blocks, bodySize);
  const tables = blocks.filter(({ kind }) => kind === 'table');
  markHeadings(texts, doc ? bookmarksOf(doc) : [], tables);
  markCaptions(blocks);
  blocks = joinBroken(joinHeadings(blocks));
  const isUnheard = cell => {
    for (const { lines = [] } of cell.blocks) {
      for (const { glyphs } of lines) for (const glyph of glyphs) glyph.isExtra = true;
    }
  };
  blocks = joinTables(blocks, isUnheard, table => headOf(table).rows);
  for (const { isLoosePart, page } of blocks) if (isLoosePart) reasons[page].push('unsure-table');
  blocks = nameUnits(blocks.flatMap(block => titled(block)));
  for (const block of blocks) {
    if (block.kind !== 'table') continue;
    for (const cell of block.cells) cell.blocks = gatherLists(cell.blocks);
    const odd = oddPages(block, at => pages[at]?.isRead || states[at]?.isRecognised);
    for (const page of odd) reasons[page].push('unsure-table');
    // Where the table is in doubt, its names are only better than none.
    labelCells(block, odd.length > 0);
  }
  blocks.forEach((block, at) => {
    if (block.kind === 'table' && hasHeadOutside(block, blocks[at - 1]))
      reasons[block.page].push('unsure-table');
  });
  for (const page of [...tornTables(blocks), ...besideTables(blocks)])
    reasons[page].push('unsure-table');
  // One such line is a row of signs, several are the rows of a table.
  const ticked = texts.filter(text => holdsTicks([text])).map(({ page }) => page);
  for (const page of ticked)
    if (ticked.indexOf(page) < ticked.lastIndexOf(page)) reasons[page].push('unsure-table');
  for (const page of underOtherHeads(blocks)) reasons[page].push('unsure-order');
  blocks = gatherContents(gatherLists(blocks));

  const whole = texts.map(({ lines }) => textOf(lines)).join('\n');
  const every = allText(states);
  const found = mainLanguage(whole || every) || mainLanguage(every);
  const declared = doc && declaredLanguage(textAt(doc.catalog, 'Lang'), whole || every);
  const own = language || declared || LOCALES[found] || found || 'de-DE';
  const maker = nodeMaker(states, own.split('-')[0]);
  const children = blocks.map(block => maker.blockNode(block));
  const stats = maker.finish();
  // White letters on white: they are not read, and nobody misses them.
  const unseen = states.flatMap(({ index, glyphs }) =>
    [...new Set(glyphs.filter(({ isUnseen }) => isUnseen).map(({ text }) => text.key))].map(
      key => ({ page: index, key })
    )
  );
  addTo(unseen, copiedTexts(states, children));
  // The largest one at the start: a small box can come before the title.
  const sizeOf = ({ lines }) => mostOf(lines.map(({ size }) => size));
  const first = texts.find(({ level }) => level === 1);
  const heading = texts
    .filter(({ level, page }) => level === 1 && page === first.page)
    .reduce((best, block) => (best && sizeOf(best) >= sizeOf(block) ? best : block), null);
  return {
    language: own,
    title:
      title ||
      metaTitleOf(doc, whole) ||
      (heading && textOf(heading.lines)) ||
      textOf(texts.find(({ lines }) => textOf(lines).length > 5)?.lines || []).slice(0, 120),
    pages: pages.map(({ pageBox, rotation = 0 }, index) => ({
      width: pageBox[2] - pageBox[0],
      height: pageBox[3] - pageBox[1],
      rotation,
      confidence: Math.round(confidence[index] * 100) / 100,
      reasons: [...new Set(reasons[index])]
    })),
    children,
    ...(outlined.length ? { outlined } : {}),
    ...(unseen.length ? { unseen } : {}),
    stats
  };
}

/** Texts of which all that is not read is drawn again over letters that are (`isCopy`). */
function copiedTexts(states, nodes) {
  const open = new Map();
  for (const { index, glyphs } of states) {
    const keys = new Set(glyphs.filter(({ isCopy }) => isCopy).map(({ text }) => text.key));
    for (const key of keys) open.set(`${index}:${key}`, { page: index, key, said: [], own: [] });
    for (const glyph of keys.size ? glyphs : [])
      if (!glyph.isSpace) open.get(`${index}:${glyph.text?.key}`)?.own.push(glyph);
  }
  if (!open.size) return [];
  const visit = ({ content = [], children = [] }) => {
    for (const { page, keys = [], from = 0, to = Infinity } of content)
      for (const key of keys) open.get(`${page}:${key}`)?.said.push([from, to]);
    children.forEach(visit);
  };
  nodes.forEach(visit);
  return [...open.values()]
    .filter(({ own, said }) =>
      own.every(({ isCopy, at }) => isCopy || said.some(([from, to]) => at >= from && at < to))
    )
    .map(({ page, key }) => ({ page, key }));
}

/**
 * Lines that are drawn as shapes, for whoever can read them: where they are, and their shapes. Those
 * with the same `block` belong together.
 */
function outlinedIn(blocks, states) {
  const found = [];
  const visit = ({ kind, page, outlined, cells = [] }) => {
    if (kind === 'figure' && outlined) found.push({ page, lines: outlined });
    for (const cell of cells) cell.blocks.forEach(visit);
  };
  blocks.forEach(visit);
  return found.flatMap(({ page, lines }, block) =>
    lines.map(({ box, letters, shapes }) => ({
      page,
      block,
      box: boxOnPage(states[page].turn, box).map(value => Math.round(value * 100) / 100),
      letters,
      keys: shapes.map(({ key }) => key)
    }))
  );
}

/** Whether a page is a form: fields, or boxes to tick. */
function isToFill({ glyphs, forms, parts }) {
  const fields = forms.length + glyphs.filter(({ form }) => form).length;
  const signs = glyphs.filter(({ char }) => /[☐☑☒□◻]/u.test(char)).length;
  const boxes = parts.marks.filter(
    ({ box: [l, b, r, t], lineColor, hasCurves }) =>
      lineColor && !hasCurves && r - l > 6 && Math.abs(r - l - (t - b)) < 2
  ).length;
  return fields + signs + boxes > 5;
}

const allText = states =>
  states
    .map(({ glyphs }) => glyphs.map(({ char, isSpace }) => (isSpace ? ' ' : char)).join(''))
    .join(' ');

function weightedSize(texts) {
  const sizes = [];
  for (const { lines } of texts) {
    for (const { size, drawn } of lines)
      for (let at = 0; at < drawn.length; at += 8) sizes.push(size);
  }
  return median(sizes) || 10;
}

/** Entries of a table of contents that follow each other are one. */
function gatherContents(blocks) {
  const result = [];
  for (const block of blocks) {
    if (!block.isEntry) {
      result.push(block);
      continue;
    }
    const before = result[result.length - 1];
    if (before?.kind === 'contents') before.blocks.push(block);
    else result.push({ kind: 'contents', blocks: [block] });
  }
  return result;
}

/** Pages with tables right below each other, equally wide: one table that came out in pieces. */
function tornTables(blocks) {
  const tables = blocks.filter(({ kind }) => kind === 'table');
  return tables.slice(1).flatMap((table, at) => {
    const before = tables[at];
    const [a, b] = [before.lastBox || before.box, table.box];
    const gap = a[1] - b[3];
    // Without names of its own the lower one goes on with the columns of the one above.
    const isHeadless = table.columns === before.columns && !headOf(table).rows;
    const isBelow =
      (before.endPage ?? before.page) === table.page && gap > -8 && gap < (isHeadless ? 30 : 8);
    const shared = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
    const isSame = shared > 0.9 * Math.max(a[2] - a[0], b[2] - b[0]);
    return isBelow && isSame ? [table.page] : [];
  });
}

/** Pages with short lines level with the rows of a table, or rows right above or below it. */
function besideTables(blocks) {
  const linesIn = own =>
    own.flatMap(({ lines, cells }) => lines || (cells || []).flatMap(cell => linesIn(cell.blocks)));
  const tables = blocks.flatMap(({ kind, cells, isDrawn }) => {
    if (kind !== 'table') return [];
    const all = linesIn(cells.flatMap(cell => cell.blocks)).filter(({ turn }) => !turn);
    return [...new Set(all.map(({ page }) => page))].map(page => ({
      page,
      isDrawn,
      rows: all.filter(line => line.page === page)
    }));
  });
  return tables.flatMap(({ page, isDrawn, rows }) => {
    const high = mostOf(rows.map(({ base }) => base));
    const low = leastOf(rows.map(({ base }) => base));
    const near = blocks
      .filter(block => block.kind === 'text' && block.page === page && !block.level)
      .flatMap(({ lines }) => lines)
      .filter(({ turn, text }) => !turn && text.length < 160);
    const beside = near.filter(
      line =>
        line.text.length < 40 &&
        rows.some(({ base, size, u0, u1 }) => {
          const away = Math.max(line.u0 - u1, u0 - line.u1);
          return Math.abs(base - line.base) < 0.25 * size && away < 12 * size;
        })
    ).length;
    const isRow = ({ isRow: isOne, text, base, size }) =>
      isOne && /\d$|[€%]$/.test(text) && base < high + 5 * size && base > low - 5 * size;
    return beside > 2 || (!isDrawn && near.filter(isRow).length > 1) ? [page] : [];
  });
}

/**
 * Pages on which a passage is read after the heading of another column: both headings first, then
 * both texts. Who listens takes the last heading for that of the passage.
 */
function underOtherHeads(blocks) {
  const placed = blocks.flatMap(
    ({ kind, level, lines, page, isTurned, isAskew, isCaption }, at) => {
      if (kind !== 'text' || isTurned || isAskew || isCaption) return [];
      const own = lines.filter(line => line.page === page);
      if (!own.length) return [];
      return [
        {
          at,
          page,
          level,
          letters: own.reduce((sum, { text }) => sum + text.length, 0),
          size: own[0].size,
          left: leastOf(own.map(({ u0 }) => u0)),
          right: mostOf(own.map(({ u1 }) => u1)),
          top: mostOf(own.map(({ base }) => base)),
          low: leastOf(own.map(({ base }) => base))
        }
      ];
    }
  );
  const shared = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const isOver = (head, own) =>
    shared(head, own) > 0.5 * Math.min(own.right - own.left, head.right - head.left);
  return placed.flatMap(own => {
    if (own.level || own.letters < 30) return [];
    const heads = placed.filter(({ level, page }) => level && page === own.page);
    const near = heads
      .filter(head => head.low > own.top && isOver(head, own))
      .reduce((best, head) => (best && best.low <= head.low ? best : head), null);
    const read = heads.findLast(({ at }) => at < own.at);
    if (!near || !read || near === read || near.at > read.at) return [];
    // What stands far below a heading can belong to the text beside it.
    if (near.low - own.top > 3 * Math.max(near.size, own.size)) return [];
    const isBeside =
      shared(read, near) < 0 &&
      shared(read, own) < 0 &&
      Math.abs(read.top - near.top) < 4 * Math.max(read.size, near.size);
    return isBeside && read.level <= near.level + 1 ? [own.page] : [];
  });
}

/** A first row with one text over all columns is the title of a table, not the head of its columns. */
function titled(block) {
  if (block.kind !== 'table' || block.rows < 4 || block.columns < 2) return [block];
  const rowOf = at => block.cells.filter(cell => cell.row === at);
  const [title, ...others] = rowOf(0);
  const isTitle =
    title?.colSpan === block.columns &&
    title.rowSpan === 1 &&
    !others.length &&
    title.blocks.length > 0 &&
    title.blocks.every(({ kind }) => kind === 'text') &&
    [1, 2].some(at => rowOf(at).filter(({ blocks }) => blocks.length).length > 1);
  if (!isTitle) return [block];
  block.cells = block.cells.filter(cell => cell !== title);
  for (const cell of block.cells) cell.row -= 1;
  block.rows -= 1;
  if (block.headRows) block.headRows -= 1;
  const [first] = title.blocks;
  const lines = title.blocks.flatMap(own => own.lines);
  return [{ ...first, lines, mark: null, isCaption: true, captionOf: block }, block];
}

/** Whether nothing names three columns or more: the head is missing or on another page. */
function hasNoHead(table) {
  const { cells, rows, columns, headRows = 0 } = table;
  const textIn = ({ blocks }) => blocks.map(({ lines }) => (lines ? textOf(lines) : '')).join(' ');
  if (headRows) {
    // The names above the table were put to its columns by their place: each has to have one.
    const named = new Set(
      cells
        .filter(cell => cell.row < headRows && cell.colSpan === 1 && textIn(cell).trim())
        .map(({ column }) => column)
    );
    return Array.from({ length: columns - 1 }, (_, at) => at + 1).some(at => !named.has(at));
  }
  // Names of groups and of rows, and one column of values.
  if (table.isGrouped) return false;
  return columns > 2 && rows > 3 && !headOf(table).rows;
}

/** Whether a cell has two numbers side by side: a line between two columns was not found. */
function holdsColumns({ blocks }) {
  const lines = blocks.flatMap(block => block.lines || []);
  return lines.some(line => {
    if (!isNumeric(line.text)) return false;
    if (line.isRow) return true;
    return lines.some(
      other =>
        other !== line &&
        isNumeric(other.text) &&
        Math.abs(other.base - line.base) < 0.3 * line.size &&
        Math.abs(other.u0 - line.u0) > 2 * line.size
    );
  });
}

/** `12 47`, `8 . 1`: values side by side, as only the thousands of one number stand apart. */
const PAIR = /(?:^|\s)\d+(?:,\d+)?\s(?:\d{1,2}(?:[\s,]|$)|\d{4,})|\d\s[.–](?:\s\S+)*$|^[.–]\s\d/;
const isRange = text => /^\d+\s?[–-]\s?\d+$/.test(text);

/** Whether a cell has the values of several columns, alone or after the name of the row. */
function holdsPair({ blocks }) {
  const lines = blocks.flatMap(block => block.lines || []);
  const isLevel = lines.every(({ base, size }) => Math.abs(base - lines[0].base) < 0.3 * size);
  const texts = isLevel ? [textOf(lines)] : lines.map(({ text }) => text);
  return texts.some(text =>
    isNumeric(text)
      ? PAIR.test(text) && !isRange(text)
      : /\p{L}{3}.*(?:\s\d{1,3}(?:,\d+)?){3}$/u.test(text)
  );
}

/** A number with its unit, or the dash for none. */
const isValue = text => /^(?:[+±–-]?\s?\d[\d.,\s]*(?:\s?[^\d\s]{1,5}){0,3}|[–-])$/.test(text);

/** Whether the numbers of several rows stand in one row: two cells or more with as many lines. */
function holdsRows(cells) {
  const counts = new Map();
  for (const { row, column, blocks } of cells) {
    const lines = blocks.flatMap(block => block.lines || []);
    if (!column || lines.length < 2 || !lines.every(({ text }) => isValue(text))) continue;
    const key = `${row}/${lines.length}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.values()].some(count => count > 1);
}

/** Whether sentences run on from row to row: the lines of a text were taken for rows. */
function holdsText({ cells, isDrawn }) {
  const textIn = ({ blocks }) =>
    blocks
      .map(({ lines }) => (lines ? textOf(lines) : ''))
      .join(' ')
      .trim();
  const texts = new Map(cells.map(cell => [`${cell.row}/${cell.column}`, textIn(cell)]));
  const values = new Map();
  for (const [place, text] of texts) {
    const row = parseInt(place, 10);
    if (isNumeric(text)) values.set(row, (values.get(row) || 0) + 1);
  }
  const torn = cells.filter(({ row, column, rowSpan }) => {
    const text = texts.get(`${row}/${column}`);
    const next = texts.get(`${row + rowSpan}/${column}`);
    if (!next || !/^\p{Ll}/u.test(next)) return false;
    // A row with values of its own is no second line of the one above.
    if (values.get(row + rowSpan) > 1) return false;
    return /\p{Ll}-$/u.test(text) || (!isDrawn && text.length > 14 && /[\p{L},]$/u.test(text));
  }).length;
  return torn > 1;
}

/** Whether recognition has left out a value: a gap in a column of numbers, in a row of numbers. */
function lacksValues({ cells, rows, columns }) {
  const numbers = new Set();
  const filled = new Set();
  for (const { row, column, colSpan, blocks } of cells) {
    const text = blocks
      .map(({ lines }) => (lines ? textOf(lines) : ''))
      .join(' ')
      .trim();
    if (!text) continue;
    for (let at = column; at < column + colSpan; at += 1) filled.add(`${row}/${at}`);
    if (isNumeric(text)) numbers.add(`${row}/${column}`);
  }
  const all = Array.from({ length: rows }, (_, at) => at);
  const places = Array.from({ length: columns }, (_, at) => at);
  const countIn = row => places.filter(column => numbers.has(`${row}/${column}`)).length;
  const most = mostOf(all.map(countIn));
  const full = all.filter(row => countIn(row) > 0.5 * most);
  const own = places.filter(
    column => full.filter(row => numbers.has(`${row}/${column}`)).length >= 0.75 * full.length
  );
  const isGap = row => {
    const values = own.filter(column => numbers.has(`${row}/${column}`)).length;
    return values >= 0.5 * own.length && own.some(column => !filled.has(`${row}/${column}`));
  };
  return own.length > 1 && full.length > 2 && full.some(isGap);
}

/** Whether a cell holds a table, or a heading in the middle of other text: the page itself, not a value. */
function holdsPage({ cells, isDrawn }) {
  const isHeading = ({ lines }, usual) =>
    lines && isBold(lines[0]) && lines.length < 3 && lines[0].size > 1.12 * usual;
  const sizes = cells.flatMap(({ blocks }) =>
    blocks.flatMap(({ lines = [] }) => lines.map(({ size }) => size))
  );
  const usual = median(sizes);
  return cells.some(
    ({ row, blocks }) =>
      (isDrawn && blocks.some(({ kind }) => kind === 'table')) ||
      (row > 0 &&
        blocks.length > 2 &&
        blocks.slice(1).some((block, at) => isHeading(block, usual) && blocks[at + 2]))
  );
}

/** Whether columns of values stand below a head that has no name for them. */
function lacksNames(table) {
  const { cells, columns } = table;
  const { rows: head } = headOf(table);
  if (!head || columns < 3) return false;
  const isFilled = ({ blocks }) =>
    blocks.some(({ kind, lines }) => kind !== 'text' || /[\p{L}\p{N}%€]/u.test(textOf(lines)));
  const named = new Set();
  const used = new Map();
  for (const cell of cells) {
    if (!isFilled(cell)) continue;
    for (let at = cell.column; at < cell.column + cell.colSpan; at += 1) {
      if (cell.row < head) named.add(at);
      else if (cell.colSpan === 1 && isNumeric(textOf(cell.blocks.flatMap(own => own.lines || []))))
        used.set(at, (used.get(at) || 0) + 1);
    }
  }
  // The numbers and names of the rows need no name themselves.
  const first = leastOf([...named].filter(at => at > 0));
  return [...used].some(([at, count]) => at > first && count > 1 && !named.has(at));
}

/** Whether the head says the same kind of thing as the row below it: `May 1` over `June 15`. */
function hasValuesAsHead(table) {
  const { cells, columns } = table;
  const { rows: head } = headOf(table);
  if (head !== 1 || columns < 2) return false;
  const shapeAt = row => column => {
    const cell = cells.find(own => own.row === row && own.column === column && own.colSpan === 1);
    const text = cell ? textOf(cell.blocks.flatMap(({ lines }) => lines || [])) : '';
    return text.replace(/\d+/g, '#').replace(/\p{L}+/gu, 'x');
  };
  const places = Array.from({ length: columns - 1 }, (_, at) => at + 1);
  const [names, values] = [places.map(shapeAt(0)), places.map(shapeAt(1))];
  const same = names.filter((shape, at) => shape.includes('#') && shape === values[at]).length;
  // Years over years are the names of columns of years.
  const isPlain = names.every(shape => !shape || shape === '#');
  return !isPlain && same > 0.5 * places.length;
}

/** Whether names with gaps between them stand right above a table: its head was not found. */
function hasHeadOutside(table, above) {
  if (above?.kind !== 'text' || above.page !== table.page || above.isCaption) return false;
  const lines = table.cells
    .filter(({ row }) => row === 0)
    .flatMap(({ blocks }) => blocks.flatMap(own => own.lines || []));
  const line = above.lines.at(-1);
  if (!lines.length || line.turn || lines[0].turn) return false;
  const gap = line.base - mostOf(lines.map(({ base }) => base));
  const names = partsOf(line);
  return (
    gap > 0 &&
    gap < 3 * line.size &&
    names.length > 1 &&
    names.length <= table.columns &&
    // `Table 3:` with its title behind a gap is no name of a column.
    !/^\p{L}+\.?\s?\d+[:.]?$/u.test(names[0].text) &&
    names.every(({ text }) => /\p{L}{2}/u.test(text) && text.length < 40)
  );
}

/**
 * Whether bold lines stand apart between the rows of a table without lines and without a head: the
 * headings of a text, and what stands below each is a table or a list of its own.
 */
function holdsHeadings(table) {
  const { cells, rows, isDrawn } = table;
  if (isDrawn || rows < 5 || headOf(table).rows) return false;
  const all = Array.from({ length: rows }, () => ({ cells: 0, column: 0, lines: [] }));
  for (const { row, column, blocks } of cells) {
    const lines = blocks.flatMap(own => own.lines || []).filter(({ turn }) => !turn);
    if (!lines.length) continue;
    all[row].cells += 1;
    all[row].column = column;
    addTo(all[row].lines, lines);
  }
  const gaps = all.map(({ lines }, at) => {
    const above = all[at - 1]?.lines;
    if (!above?.length || !lines.length || above[0].page !== lines[0].page) return null;
    return leastOf(above.map(({ base }) => base)) - mostOf(lines.map(({ base }) => base));
  });
  const usual = median(gaps.filter(gap => gap !== null)) || 0;
  return all.some(
    ({ cells: count, column, lines }, at) =>
      at > 1 &&
      count === 1 &&
      !column &&
      gaps[at] > 1.7 * usual &&
      lines.every(isBold) &&
      !all[at - 1].lines.every(isBold)
  );
}

/** Whether a row below the head has nothing but one value, without the name it belongs to. */
function holdsLoneValue(cells, head) {
  const rows = new Map();
  for (const cell of cells) {
    if (cell.row < head || !cell.blocks.some(({ lines }) => lines?.length)) continue;
    if (!rows.has(cell.row)) rows.set(cell.row, []);
    rows.get(cell.row).push(cell);
  }
  // A name over several rows stands in the first of them.
  const isNamed = at =>
    cells.some(({ row, rowSpan, column }) => !column && row < at && row + rowSpan > at);
  return [...rows].some(
    ([at, [first, ...more]]) => !more.length && first.column > 0 && !isNamed(at)
  );
}

/** Whether a line has two numbers with a gap between them as wide as the one between columns. */
const holdsGap = ({ blocks }) =>
  blocks.some(({ lines }) =>
    lines?.some(line => partsOf(line).filter(({ text }) => isNumeric(text)).length > 1)
  );

/** Ticks of several columns in one line: nobody hears which column each of them is in. */
const holdsTicks = blocks =>
  /(?:^|\s)([xX×✓✔✗✘☑☒●■•])\s+\1(?:\s|$)/u.test(
    blocks.flatMap(({ lines = [] }) => lines.map(({ text }) => text)).join(' ')
  );

/** The pages on which a person should look at a table. */
function oddPages(table, isRecognised) {
  const { page: start, endPage = start } = table;
  const isOdd =
    isOddTable(table) ||
    hasNoHead(table) ||
    hasValuesAsHead(table) ||
    holdsHeadings(table) ||
    lacksNames(table) ||
    holdsPage(table);
  if (isOdd || (isRecognised(start) && lacksValues(table)))
    return [start, ...oddParts(table, start, endPage)];
  return oddParts(table, start, endPage);
}

/** The pages with cells of a table that were read wrongly. */
function oddParts(table, start, end) {
  const { cells, isDrawn } = table;
  const { rows: head } = headOf(table);
  const pageOf = ({ blocks }) => blocks.find(({ page }) => page !== undefined)?.page;
  const parts = Array.from({ length: end - start + 1 }, (_, at) => start + at);
  return parts.filter(page => {
    const own = cells.filter(cell => pageOf(cell) === page);
    return (
      own.filter(holdsColumns).length > 2 ||
      own.filter(holdsPair).length > 2 ||
      holdsRows(own) ||
      own.some(holdsGap) ||
      own.some(({ blocks }) => holdsTicks(blocks)) ||
      holdsLoneValue(own, head) ||
      (!table.isGrouped && holdsText({ cells: own, isDrawn }))
    );
  });
}

/** Whether the rows and columns of a table do not fit together. */
function isOddTable({ cells, rows, columns, isDrawn }) {
  const filled = cells.filter(({ blocks }) => blocks.length).length;
  const covered = cells.reduce((sum, { rowSpan, colSpan }) => sum + rowSpan * colSpan, 0);
  // The name of a group of rows fills its row.
  const groups = cells.filter(
    ({ row, colSpan, blocks }) => row > 0 && colSpan === columns && blocks.length === 1
  );
  const isGroup = at => groups.some(({ row }) => row === at);
  if (!isDrawn) {
    if (filled >= 0.75 * (rows - groups.length) * columns) return false;
    // Empty cells are fine below a full head, as long as every row says something about its name.
    const inRow = at => cells.filter(({ row, blocks }) => row === at && blocks.length).length;
    // A head can have two or three levels.
    const headed = new Set(
      cells.filter(({ row, blocks }) => row < 3 && blocks.length).map(({ column }) => column)
    );
    const isSparse =
      filled >= 0.5 * (rows - groups.length) * columns &&
      headed.size >= columns - 1 &&
      Array.from({ length: rows }, (_, at) => inRow(at)).every(
        (count, at) => count > 1 || isGroup(at)
      );
    return !isSparse;
  }
  return covered !== rows * columns || filled < 0.35 * cells.length;
}
