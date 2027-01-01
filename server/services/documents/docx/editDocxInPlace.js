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
import { headingsOf, lookOf, tableOfContents } from './restyleDocx.js';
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

/** The outermost element around a node with a given local name. */
function outermost(node, name) {
  let found = null;
  for (let at = node.parentNode; at; at = at.parentNode) if (at.localName === name) found = at;
  return found;
}

/** Word keeps a text box twice; this is the copy for old versions. */
const isFallback = ({ paragraph }) => Boolean(outermost(paragraph, 'Fallback'));

const squash = text => text.replace(/[\s\u00a0]+/g, ' ').trim();

/** The text and tab elements of a paragraph itself, not those of a text box inside it. */
function textsOf(paragraph) {
  return descendants(paragraph).filter(element => {
    let node = element.parentNode;
    // `w:tabs` also holds `w:tab` elements: the tab stops of the paragraph.
    if (element.localName !== 't' && (element.localName !== 'tab' || node.localName !== 'r')) {
      return false;
    }
    while (node && node.localName !== 'p' && node.localName !== 'Fallback') node = node.parentNode;
    return node === paragraph;
  });
}

const textOf = element => (element.localName === 'tab' ? '\t' : element.textContent);

/** Where a text stands in a paragraph, whatever its white space: `[start, end]` pairs. */
function rangesIn(paragraph, needle) {
  let squashed = '';
  const positions = [];
  let at = 0;
  for (const t of textsOf(paragraph)) {
    for (const character of textOf(t).split('')) {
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
    const text = textOf(t);
    const from = Math.max(0, start - offset);
    const to = Math.min(text.length, end - offset);
    offset += text.length;
    if (from >= text.length || to <= 0) continue;
    // A match starts with a character that is not blank, so a tab is never its first element.
    if (t.localName === 'tab') {
      t.parentNode.removeChild(t);
      continue;
    }
    const parts = (text.slice(0, from) + (first ? value : '') + text.slice(to)).split('\t');
    const last = parts.pop();
    for (const part of parts) {
      const before = t.cloneNode(false);
      before.textContent = part;
      before.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
      t.parentNode.insertBefore(before, t);
      t.parentNode.insertBefore(t.ownerDocument.createElementNS(t.namespaceURI, 'w:tab'), t);
    }
    t.textContent = last;
    t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    first = false;
  }
}

/** Remove a paragraph that an edit emptied, unless something else depends on it. */
function removeIfEmpty(paragraph) {
  const holdsMore =
    textsOf(paragraph).some(t => textOf(t).trim()) ||
    ['drawing', 'pict', 'object', 'fldChar', 'br', 'sectPr'].some(
      name => descendants(paragraph, name).length
    );
  const parent = paragraph.parentNode;
  // A table cell must keep one paragraph.
  if (holdsMore || childElements(parent, 'p').length < 2) return;
  parent.removeChild(paragraph);
}

/**
 * The matches that count when a text occurs more than once: not the copy of a
 * text box, not a line of a generated table of contents, and before all others
 * the one heading that is exactly this text: other text repeats headings (a
 * typed table of contents), and no surrounding text could make one unique.
 */
function narrow(matches, text, body, headings) {
  const contents = new Set(
    tableOfContents(body, true).flatMap(node => [node, ...descendants(node, 'p')])
  );
  const own = matches.filter(match => !isFallback(match));
  const outside = own.filter(({ paragraph }) => !contents.has(paragraph));
  const found = outside.length ? outside : own;
  const wanted = squash(withoutMarkdown(text));
  const exact = found.filter(
    ({ paragraph }) =>
      headings.has(paragraph) && squash(textsOf(paragraph).map(textOf).join('')) === wanted
  );
  return {
    found: exact.length === 1 ? exact : found,
    inContents: outside.length > 0 && outside.length < own.length,
    elsewhere: exact.length === 1 && found.length > 1
  };
}

/** @returns {{ inContents?: boolean, elsewhere?: boolean }} Where the old text of a heading still stands. */
function applyEdit({ oldText, newText }, index, body, pages, headings) {
  if (/\n/.test(oldText.trim()) || /\n/.test(newText.trim())) {
    throw new Error(
      `edits[${index}] spans several lines. Each edit changes text inside one paragraph or table cell: send one edit per paragraph, and "insert" for new paragraphs. No change was made.`
    );
  }
  let { matches, plain } = find([body], oldText);
  let left = {};
  if (matches.length > 1) {
    const narrowed = narrow(matches, oldText, body, headings);
    const { found } = narrowed;
    if (found.length !== 1) {
      throw new Error(
        `edits[${index}].oldText occurs ${found.length} times. Include enough surrounding text to make it unique. No change was made.`
      );
    }
    left = narrowed;
    const box = outermost(found[0].paragraph, 'AlternateContent');
    const copies = matches.filter(
      match => box && isFallback(match) && outermost(match.paragraph, 'AlternateContent') === box
    );
    matches = [...found, ...copies];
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
  return left;
}

/** Put the marker for new content where an insert wants it. */
function placeMarker(doc, insert, index, headings) {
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
  const [line] = anchor.split('\n');
  const { found } = narrow(find([body], line).matches, line, body, headings);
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
  const warnings = [];
  if (edits.length) {
    const zip = await openPackage(buffer);
    const mainPart = await mainPartOf(zip);
    const doc = await readXmlPart(zip, mainPart);
    const pages = [];
    for (const part of await headerFooterParts(zip, mainPart)) {
      const page = await readXmlPart(zip, part);
      if (page) pages.push({ part, page });
    }
    const headings = headingsOf(bodyOf(doc), (await stylesOf(zip, mainPart))?.doc);
    const left = edits.map((edit, index) =>
      applyEdit(
        edit,
        index,
        bodyOf(doc),
        pages.map(({ page }) => page.documentElement),
        headings
      )
    );
    if (left.some(({ elsewhere }) => elsewhere)) {
      warnings.push(
        'Only the heading was changed. Its old text also stands in other places, for example in a typed table of contents: change those with edits of their own if they should follow.'
      );
    }
    if (left.some(({ inContents }) => inContents)) {
      warnings.push(
        'The table of contents still shows the old text of a changed heading. Tell the user to update it in Word (right-click it, "Update field").'
      );
    }
    writeXmlPart(zip, mainPart, doc);
    for (const { part, page } of pages) writeXmlPart(zip, part, page);
    buffer = await writePackage(zip);
  }
  for (const [index, item] of insert.entries()) {
    const zip = await openPackage(buffer);
    const mainPart = await mainPartOf(zip);
    const doc = await readXmlPart(zip, mainPart);
    const stylesDoc = (await stylesOf(zip, mainPart))?.doc;
    const look = lookOf(bodyOf(doc), stylesDoc);
    placeMarker(doc, item, index, headingsOf(bodyOf(doc), stylesDoc));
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
