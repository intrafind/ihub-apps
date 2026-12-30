// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { NS, childElements, descendants, firstChild } from '../ooxml/opcPackage.js';
import { endsOnPageBreak, paragraphText, wAttr } from './wordTemplate.js';

/**
 * Where the pages of a restyled document break. The template's page and fonts
 * differ from the document's own, so breaks that worked there no longer do:
 *
 * - a typed table of contents has its page to itself;
 * - when most chapters start on a new page, all of them do;
 * - a short section moves to the next page as a whole instead of splitting.
 *
 * All of it is Word's own paragraph settings ("page break before", "keep with
 * next"), so it still holds after the user changes the text.
 */

/** A longer section than this part of a page may split: moving it leaves too large a gap. */
const KEPT_PART_OF_PAGE = 0.6;
/** The elements that come before each setting in `w:pPr` (schema order). */
const BEFORE = {
  keepNext: ['pStyle'],
  keepLines: ['pStyle', 'keepNext'],
  pageBreakBefore: ['pStyle', 'keepNext', 'keepLines']
};

function setFlag(paragraph, name) {
  const doc = paragraph.ownerDocument;
  let properties = firstChild(paragraph, 'pPr');
  if (!properties) {
    properties = doc.createElementNS(NS.w, 'w:pPr');
    paragraph.insertBefore(properties, paragraph.firstChild);
  }
  const old = firstChild(properties, name);
  if (old) properties.removeChild(old);
  const next = childElements(properties).find(child => !BEFORE[name].includes(child.localName));
  properties.insertBefore(doc.createElementNS(NS.w, `w:${name}`), next || null);
}

const sectionOf = node => firstChild(firstChild(node, 'pPr'), 'sectPr');
const hasPageBreak = node =>
  descendants(node, 'br').some(br => br.namespaceURI === NS.w && wAttr(br, 'type') === 'page');
const isBlank = node =>
  node.localName === 'p' &&
  !paragraphText(node).trim() &&
  !['drawing', 'pict', 'object'].some(name => descendants(node, name).length);

/** Whether the block at an index is the first thing on its page. */
function startsPage(blocks, index) {
  if (firstChild(firstChild(blocks[index], 'pPr'), 'pageBreakBefore')) return true;
  for (let at = index - 1; at >= 0; at -= 1) {
    if (sectionOf(blocks[at])) {
      // How a section starts is written where that section ends.
      const own = blocks.slice(index).map(sectionOf).find(Boolean);
      const last = blocks[index].parentNode && firstChild(blocks[index].parentNode, 'sectPr');
      return wAttr(firstChild(own || last, 'type'), 'val') !== 'continuous';
    }
    if (endsOnPageBreak(blocks[at])) return true;
    if (!isBlank(blocks[at])) return false;
  }
  return true;
}

/**
 * About how high some text is, in twips.
 * ponytail: characters times an average width; measure with the font if sections split wrongly.
 */
function textHeight(paragraph, width) {
  const sizes = descendants(paragraph, 'sz').map(size => Number(wAttr(size, 'val')) || 0);
  const points = (Math.max(...sizes, 0) || 21) / 2;
  const lines = Math.max(1, Math.ceil((paragraphText(paragraph).length * points * 10) / width));
  return lines * points * 27 + 80;
}

function heightOf(node, width) {
  if (node.localName === 'p') {
    const pictures = descendants(node, 'extent').map(
      extent => (Number(extent.getAttribute('cy')) || 0) / 635
    );
    return textHeight(node, width) + Math.max(0, ...pictures);
  }
  return childElements(node, 'tr').reduce((sum, row) => {
    const cells = childElements(row, 'tc');
    const heights = cells.map(cell => {
      const size = firstChild(firstChild(cell, 'tcPr'), 'tcW');
      const own = wAttr(size, 'type') === 'dxa' && Number(wAttr(size, 'w'));
      const inner = Math.max(400, (own || width / cells.length) - 200);
      return descendants(cell, 'p').reduce((total, p) => total + textHeight(p, inner), 0);
    });
    return sum + Math.max(0, ...heights);
  }, 0);
}

/** Keep blocks on one page: every paragraph with the next, up to the last block. */
function keepTogether(blocks) {
  blocks.forEach((block, index) => {
    const isLast = index === blocks.length - 1;
    if (block.localName === 'p') {
      setFlag(block, 'keepLines');
      if (!isLast) setFlag(block, 'keepNext');
      return;
    }
    const rows = childElements(block, 'tr');
    for (const row of isLast ? rows.slice(0, -1) : rows) {
      for (const paragraph of descendants(row, 'p')) setFlag(paragraph, 'keepNext');
    }
  });
}

/**
 * @param {Element} body - Already in its final structure.
 * @param {Array<{ paragraph: Element, level: number, text: string }>} headings
 * @param {Object} options
 * @param {(text: string) => boolean} options.isContents - Whether a heading is that of a typed table of contents.
 * @param {(section: Element|null|undefined) => { width: number, height: number }} options.areaOf -
 *   The text area of a section's page, in twips.
 */
export function flowPages(body, headings, { isContents, areaOf }) {
  const blocks = childElements(body).filter(node => node.localName !== 'sectPr');
  const found = headings
    .map(item => ({ ...item, at: blocks.indexOf(item.paragraph) }))
    .filter(item => item.at >= 0);

  const breakBefore = item => {
    if (item && !startsPage(blocks, item.at)) setFlag(item.paragraph, 'pageBreakBefore');
  };
  found.forEach((item, index) => {
    if (!isContents(item.text)) return;
    breakBefore(item);
    breakBefore(found[index + 1]);
  });
  const chapters = found.filter(item => item.level === 1 && item.at > 0);
  const broken = chapters.filter(item => startsPage(blocks, item.at));
  if (broken.length >= 2 && broken.length * 2 >= chapters.length) chapters.forEach(breakBefore);

  found.forEach((item, index) => {
    const section = blocks.slice(item.at, found[index + 1]?.at ?? blocks.length);
    const end = section.findIndex(node => sectionOf(node) || hasPageBreak(node));
    if (end >= 0) section.length = end;
    while (section.length && isBlank(section.at(-1))) section.pop();
    if (section.length < 2 || section.some(node => !['p', 'tbl'].includes(node.localName))) return;
    const governing = blocks.slice(item.at).map(sectionOf).find(Boolean);
    const { width, height } = areaOf(governing || firstChild(body, 'sectPr'));
    const needed = section.reduce((sum, node) => sum + heightOf(node, width), 0);
    if (needed <= height * KEPT_PART_OF_PAGE) keepTogether(section);
  });
}
