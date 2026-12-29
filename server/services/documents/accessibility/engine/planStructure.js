// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The structure of a document, read from what its pages look like: headings,
 * paragraphs, lists, tables, figures and the order they are read in.
 *
 * @module services/documents/accessibility/engine/planStructure
 */
import { markGrounds } from './structure/shapes.js';
import { boxOnPage, markStrong, median } from './structure/glyphs.js';
import { bookmarksOf, metaTitleOf } from './structure/outline.js';
import {
  gatherLists,
  joinBroken,
  joinTables,
  markCaptions,
  markContents,
  markNotes
} from './structure/flow.js';
import { markHeadings, textOf } from './structure/headings.js';
import { mainLanguage } from './structure/language.js';
import { nodeMaker } from './structure/nodes.js';
import { layPage, readPage } from './structure/page.js';
import { dropRepeated, markRunning } from './structure/running.js';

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

/** The words of letters that are not yet put into lines. */
function labelOf(letters) {
  const rows = [];
  for (const glyph of [...letters].sort((a, b) => b.base - a.base)) {
    const row = rows.at(-1);
    if (row && row[0].base - glyph.base < 0.5 * glyph.size) row.push(glyph);
    else rows.push([glyph]);
  }
  return rows
    .map(row =>
      row
        .sort((a, b) => a.u0 - b.u0)
        .map((glyph, index) => {
          const gap = index ? glyph.u0 - row[index - 1].u1 : 0;
          const isWord = gap > (glyph.isAfterGap ? 0.06 : 0.17) * glyph.size;
          return isWord ? ` ${glyph.char}` : glyph.char;
        })
        .join('')
    )
    .join(' ')
    .trim();
}

/** The text beside or above a form field. */
function labelForms(state) {
  const { glyphs } = state;
  const fields = [
    ...glyphs.filter(({ form }) => form).map(({ form, place }) => ({ form, box: place })),
    ...state.forms
  ];
  if (!fields.length) return;
  const letters = glyphs.filter(({ isSpace, form, turn }) => !isSpace && !form && turn === 0);
  for (const { form, box } of fields) {
    const [l, b, r, t] = box;
    const isButton = form.fieldType === 'Btn' && r - l < 30;
    const size = median(letters.map(glyph => glyph.size)) || 10;
    const row = letters.filter(({ base }) => base > b - 0.4 * size && base < t);
    const isFree = (from, to) =>
      !fields.some(
        ({ box: other }) =>
          other !== box && other[0] >= from && other[2] <= to && other[1] < t && other[3] > b
      );
    const right = nearest(
      row.filter(({ u0 }) => u0 >= r - 1),
      r,
      size,
      1
    );
    const left = nearest(
      row.filter(({ u1 }) => u1 <= l + 1),
      l,
      size,
      -1
    );
    const above = letters.filter(
      ({ base, u0, u1 }) => base >= t - 0.3 * size && base < t + 1.8 * size && u1 > l - 1 && u0 < r
    );
    const beside = isButton ? right || left : left && isFree(left.edge, l) ? left : null;
    const text =
      beside?.text || (above.length ? labelOf(above) : '') || (isButton ? '' : left?.text || '');
    const used = beside?.glyphs || (above.length ? above : isButton ? [] : left?.glyphs) || [];
    for (const glyph of used) glyph.isLabel = true;
    if (text) form.label = text.replace(/\s+/g, ' ').trim().slice(0, 200);
  }
}

/** Letters next to a place, up to the first wide gap. */
function nearest(letters, from, size, direction) {
  const sorted = [...letters].sort((a, b) => direction * (a.u0 - b.u0));
  const own = [];
  let edge = from;
  for (const glyph of sorted) {
    const gap = direction > 0 ? glyph.u0 - edge : edge - glyph.u1;
    if (gap > (own.length ? 1.2 : 8) * size) break;
    own.push(glyph);
    edge = direction > 0 ? glyph.u1 : glyph.u0;
  }
  if (!own.length) return null;
  own.sort((a, b) => a.u0 - b.u0);
  return { text: labelOf(own), edge, glyphs: own };
}

/**
 * @param {Object[]} pages - From `readDocument`.
 * @param {{ doc?: Object, language?: string, title?: string }} [options]
 * @returns {Object} The plan, see concepts/pdf-accessibility/README.md.
 */
export function planStructure(pages, { doc = null, language, title } = {}) {
  markStrong(pages);
  const states = pages.map(readPage);
  for (const state of states) labelForms(state);
  markRunning(states);
  markGrounds(states);
  const reasons = states.map(() => []);
  const confidence = [];
  let blocks = [];
  for (const state of states) {
    const { index } = state;
    const { blocks: own, doubt } = layPage(state);
    setPage(own, index, state.turn);
    const { sheet } = state.parts;
    for (const block of own) {
      if (block.lines) block.isLow = block.lines[0].base < sheet[1] + 0.12 * (sheet[3] - sheet[1]);
    }
    confidence.push(Math.max(0, Math.min(1, 1 - doubt)));
    if (doubt > DOUBTFUL) reasons[index].push('unsure-order');
    if (state.isScan) reasons[index].push('scanned');
    blocks.push(...own);
  }

  blocks = dropRepeated(blocks);
  const texts = blocks.filter(({ kind }) => kind === 'text');
  const bodySize = weightedSize(texts);
  markContents(blocks);
  markNotes(blocks, bodySize);
  markHeadings(texts, doc ? bookmarksOf(doc) : []);
  markCaptions(blocks);
  blocks = joinBroken(blocks);
  blocks = joinTables(blocks, cell => {
    for (const { lines = [] } of cell.blocks) {
      for (const { glyphs } of lines) for (const glyph of glyphs) glyph.isExtra = true;
    }
  });
  for (const block of blocks) {
    if (block.kind !== 'table') continue;
    for (const cell of block.cells) cell.blocks = gatherLists(cell.blocks);
    if (isOddTable(block)) reasons[block.page].push('unsure-table');
  }
  blocks = gatherContents(gatherLists(blocks));

  const whole = texts.map(({ lines }) => textOf(lines)).join('\n');
  const found = mainLanguage(whole || allText(states)) || mainLanguage(allText(states));
  const own = language || LOCALES[found] || found || 'de-DE';
  const maker = nodeMaker(states, own.slice(0, 2));
  const children = blocks.map(block => maker.blockNode(block));
  const stats = maker.finish();
  // The largest one at the start: a small box can come before the title.
  const sizeOf = ({ lines }) => Math.max(...lines.map(({ size }) => size));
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
    stats
  };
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

/** A table that a person should look at. */
function isOddTable({ cells, rows, columns, isDrawn }) {
  const filled = cells.filter(({ blocks }) => blocks.length).length;
  const covered = cells.reduce((sum, { rowSpan, colSpan }) => sum + rowSpan * colSpan, 0);
  if (!isDrawn) return filled < 0.75 * rows * columns;
  return covered !== rows * columns || filled < 0.35 * cells.length;
}
