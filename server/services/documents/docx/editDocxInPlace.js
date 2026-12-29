// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  childElements,
  descendants,
  firstChild,
  openPackage,
  readXmlPart,
  writePackage,
  writeXmlPart
} from '../ooxml/opcPackage.js';
import { buildDocx } from './buildDocx.js';
import { lookOf } from './restyleDocx.js';
import {
  bodyOf,
  headerFooterParts,
  lastSectPr,
  mainPartOf,
  mergeIntoWordTemplate,
  readWordTemplateLayout,
  stylesOf,
  wAttr
} from './wordTemplate.js';

/**
 * Change a Word document in the file itself: replace text where it stands and
 * put new content between what is there. Everything else in the package stays
 * as it is, which a document rebuilt from its extracted text cannot promise.
 */

/** Stands where new content goes while the file is being changed; never saved. */
const INSERT_MARKER = '\uE0FFihub-insert\uE0FF';
const INSERT_PATTERN = new RegExp(`^${INSERT_MARKER}$`);
const READ_HINT =
  'Copy it from the document text, from one paragraph or one table cell. No change was made.';

/** The Markdown marks the extracted text of a document carries, taken off. */
const withoutMarkdown = text =>
  text
    .replace(/^\s*(?:#{1,6}|[-*+]|>)\s+/, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/(^|[\s(„"])\*(?=\S)|(?<=\S)\*(?=$|[\s).,;:"“])/g, '$1')
    .replace(/\\([\\`*_{}[\]()#+\-.!|<>])/g, '$1');

const squash = text => text.replace(/[\s\u00a0]+/g, ' ').trim();

/** The text elements of a paragraph itself, not those of a text box inside it. */
function textsOf(paragraph) {
  return descendants(paragraph, 't').filter(t => {
    let node = t.parentNode;
    while (node && node.localName !== 'p' && node.localName !== 'Fallback') node = node.parentNode;
    return node === paragraph;
  });
}

/** Where a text stands in a paragraph, whatever its white space: `[start, end]` pairs. */
function rangesIn(paragraph, needle) {
  let squashed = '';
  const positions = [];
  let at = 0;
  for (const t of textsOf(paragraph)) {
    for (const character of t.textContent.split('')) {
      const blank = /[\s\u00a0]/.test(character);
      if (!blank || !squashed.endsWith(' ')) {
        squashed += blank ? ' ' : character;
        positions.push(at);
      }
      at += 1;
    }
  }
  const ranges = [];
  for (
    let from = squashed.indexOf(needle);
    from >= 0;
    from = squashed.indexOf(needle, from + needle.length)
  ) {
    ranges.push([positions[from], positions[from + needle.length - 1] + 1]);
  }
  return ranges;
}

/** Find a text in some roots, as written or without its Markdown marks. */
function find(roots, text) {
  for (const plain of [false, true]) {
    const needle = squash(plain ? withoutMarkdown(text) : text);
    if (!needle) continue;
    const matches = roots
      .flatMap(root => descendants(root, 'p'))
      .flatMap(paragraph => rangesIn(paragraph, needle).map(range => ({ paragraph, range })));
    if (matches.length) return { matches, plain };
  }
  return { matches: [], plain: false };
}

/** Replace a range of a paragraph's text; the new text looks like the start of the old. */
function replaceRange(paragraph, [start, end], value) {
  let offset = 0;
  let first = true;
  for (const t of textsOf(paragraph)) {
    const text = t.textContent;
    const from = Math.max(0, start - offset);
    const to = Math.min(text.length, end - offset);
    offset += text.length;
    if (from >= text.length || to <= 0) continue;
    t.textContent = text.slice(0, from) + (first ? value : '') + text.slice(to);
    t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    first = false;
  }
}

/** Remove a paragraph that an edit emptied, unless something else depends on it. */
function removeIfEmpty(paragraph) {
  const holdsMore =
    textsOf(paragraph).some(t => t.textContent.trim()) ||
    ['drawing', 'pict', 'object', 'fldChar', 'br', 'sectPr'].some(
      name => descendants(paragraph, name).length
    );
  const parent = paragraph.parentNode;
  // A table cell must keep one paragraph.
  if (holdsMore || childElements(parent, 'p').length < 2) return;
  parent.removeChild(paragraph);
}

function applyEdit({ oldText, newText }, index, body, pages) {
  if (/\n/.test(oldText.trim()) || /\n/.test(newText.trim())) {
    throw new Error(
      `edits[${index}] spans several lines. Each edit changes text inside one paragraph or table cell: send one edit per paragraph, and "insert" for new paragraphs. No change was made.`
    );
  }
  let { matches, plain } = find([body], oldText);
  if (matches.length > 1) {
    throw new Error(
      `edits[${index}].oldText occurs ${matches.length} times. Include enough surrounding text to make it unique. No change was made.`
    );
  }
  if (!matches.length) {
    // Headers and footers repeat per section: the same text changes in all of them.
    ({ matches, plain } = find(pages, oldText));
  }
  if (!matches.length) {
    throw new Error(`edits[${index}].oldText does not occur in the document. ${READ_HINT}`);
  }
  for (const { paragraph, range } of matches.reverse()) {
    replaceRange(paragraph, range, plain ? withoutMarkdown(newText) : newText);
    if (!newText) removeIfEmpty(paragraph);
  }
}

/** Put the marker for new content where an insert wants it. */
function placeMarker(doc, insert, index) {
  const body = bodyOf(doc);
  const marker = doc.createElementNS(body.namespaceURI, 'w:p');
  const run = doc.createElementNS(body.namespaceURI, 'w:r');
  const text = doc.createElementNS(body.namespaceURI, 'w:t');
  text.textContent = INSERT_MARKER;
  run.appendChild(text);
  marker.appendChild(run);
  const anchor = insert.after || insert.before;
  if (!anchor) {
    body.insertBefore(marker, lastSectPr(body));
    return;
  }
  const { matches } = find([body], anchor.split('\n')[0]);
  // A heading that a typed table of contents repeats: the paragraph that is exactly this text wins.
  const wanted = squash(withoutMarkdown(anchor.split('\n')[0]));
  const exact = matches.filter(
    ({ paragraph }) =>
      paragraph.parentNode === body &&
      squash(
        textsOf(paragraph)
          .map(t => t.textContent)
          .join('')
      ) === wanted
  );
  const found = exact.length === 1 ? exact : matches;
  if (found.length !== 1) {
    throw new Error(
      `insert[${index}]: the text of "${insert.after ? 'after' : 'before'}" ${found.length ? `occurs ${found.length} times; give more of the paragraph` : `does not occur in the document. ${READ_HINT}`}`
    );
  }
  let block = found[0].paragraph;
  while (block.parentNode !== body) block = block.parentNode;
  body.insertBefore(marker, insert.after ? block.nextSibling : block);
}

/**
 * Give new content the look the document's own text has by hand. A document
 * that uses its styles needs nothing: the content takes them.
 */
function matchLook(nodes, look) {
  for (const node of nodes) {
    if (node.localName !== 'p') continue;
    const doc = node.ownerDocument;
    const properties = firstChild(node, 'pPr');
    const style = wAttr(firstChild(properties, 'pStyle'), 'val') || '';
    const level = Number(/^Heading(\d)$/.exec(style)?.[1]);
    const model = level ? look.headings.get(level) : !style && look.text;
    if (!model) continue;
    if (level) {
      const copy = model.paragraph
        ? doc.importNode(model.paragraph, true)
        : doc.createElementNS(node.namespaceURI, 'w:pPr');
      for (const name of ['sectPr', 'pageBreakBefore', 'outlineLvl']) {
        const old = firstChild(copy, name);
        if (old) copy.removeChild(old);
      }
      if (properties) node.replaceChild(copy, properties);
      else node.insertBefore(copy, node.firstChild);
    }
    for (const run of descendants(node, 'r')) {
      const own = firstChild(run, 'rPr');
      const copy = doc.importNode(model.run, true);
      if (!level) {
        // Bold and italic of the new text stay its own.
        for (const name of ['b', 'bCs', 'i', 'iCs', 'u', 'rStyle']) {
          const old = firstChild(copy, name);
          if (old) copy.removeChild(old);
        }
        const before = firstChild(copy, 'rFonts');
        for (const property of childElements(own)) {
          if (firstChild(copy, property.localName)) continue;
          const at = property.localName === 'rStyle' ? copy.firstChild : before?.nextSibling;
          copy.insertBefore(property.cloneNode(true), at || copy.firstChild);
        }
      }
      if (own) run.replaceChild(copy, own);
      else run.insertBefore(copy, run.firstChild);
    }
  }
}

/**
 * Change a Word document in place. All changes apply, or none.
 *
 * @param {Object} spec
 * @param {Array<{ oldText: string, newText: string }>} [spec.edits]
 * @param {Array<{ markdown: string, after?: string, before?: string, newPage?: boolean }>} [spec.insert]
 * @param {string} [spec.language]
 * @param {Object} assets
 * @param {Uint8Array} assets.document
 * @returns {Promise<{ buffer: Buffer, meta: Object, warnings: string[] }>}
 */
export async function editDocxInPlace({ edits = [], insert = [], language }, { document }) {
  let buffer = Buffer.from(document);
  if (edits.length) {
    const zip = await openPackage(buffer);
    const mainPart = await mainPartOf(zip);
    const doc = await readXmlPart(zip, mainPart);
    const pages = [];
    for (const part of await headerFooterParts(zip, mainPart)) {
      const page = await readXmlPart(zip, part);
      if (page) pages.push({ part, page });
    }
    edits.forEach((edit, index) =>
      applyEdit(
        edit,
        index,
        bodyOf(doc),
        pages.map(({ page }) => page.documentElement)
      )
    );
    writeXmlPart(zip, mainPart, doc);
    for (const { part, page } of pages) writeXmlPart(zip, part, page);
    buffer = await writePackage(zip);
  }
  const warnings = [];
  for (const [index, item] of insert.entries()) {
    const zip = await openPackage(buffer);
    const mainPart = await mainPartOf(zip);
    const doc = await readXmlPart(zip, mainPart);
    const look = lookOf(bodyOf(doc), (await stylesOf(zip, mainPart))?.doc);
    placeMarker(doc, item, index);
    writeXmlPart(zip, mainPart, doc);
    const target = await writePackage(zip);
    const layout = await readWordTemplateLayout(target);
    const built = await buildDocx(
      {
        markdown: `${item.newPage ? '\\pagebreak\n\n' : ''}${item.markdown}`,
        showTitle: false,
        language,
        colors: { primary: look.colour ? `#${look.colour}` : layout.accent && `#${layout.accent}` }
      },
      { forTemplate: true, setupOverride: layout.setup }
    );
    warnings.push(...built.warnings);
    buffer = await mergeIntoWordTemplate(built.buffer, target, {
      contentMarker: INSERT_PATTERN,
      keepDocument: true,
      accent: look.colour || layout.accent,
      onContent: nodes => matchLook(nodes, look)
    });
  }
  return { buffer, meta: {}, warnings };
}
