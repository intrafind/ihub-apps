// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * PowerPoint: the texts of a deck, and the deck with other texts.
 *
 * Only the text of the slides changes. Every other part of the file is
 * written back as it was read, so pictures, animations and the design stay.
 * What is not translated is reported, never silently left out.
 *
 * @module services/translation/engine/pptxAdapter
 */
import {
  REL_TYPES,
  assertWellFormed,
  childElements,
  descendants,
  firstChild,
  readRels,
  readXmlPart,
  resolveTarget,
  writePackage,
  writeXmlPart
} from '../../documents/ooxml/opcPackage.js';
import { plainText } from '../../../../shared/documentTranslation/markers.js';
import { compareFit, measureShape, measureTable } from './fit.js';
import { onUploadedFile, openPresentation } from './openPresentation.js';
import { readParagraph, writeParagraph } from './paragraphs.js';
import { createDeckStyles, isDrawingText, isInFallback, placeholderOf } from './slideStyles.js';

const DIAGRAM_DATA =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData';
const NEW_CHART = 'http://schemas.microsoft.com/office/2014/relationships/chartEx';
const COMMENTS = '/relationships/comments';

const LETTERS = /\p{L}/u;

/**
 * @typedef {Object} Segment
 * @property {number} id
 * @property {number} slide - From 1, in the order of the deck.
 * @property {'title'|'text'|'table'} kind
 * @property {string} source - The paragraph, with markers.
 */

/** Slide parts in the order they are shown. */
async function slidePartsOf(zip, mainPart, presentation) {
  const targets = new Map(
    (await readRels(zip, mainPart)).map(rel => [rel.id, resolveTarget(mainPart, rel.target)])
  );
  return childElements(firstChild(presentation.documentElement, 'sldIdLst'), 'sldId')
    .map(slide => targets.get(slide.getAttribute('r:id')))
    .filter(part => part && zip.file(part));
}

/** The boxes with text on a slide, in the order of the file: shapes and tables. */
function textBoxesOf(slide) {
  const boxes = [];
  for (const element of descendants(slide)) {
    if (element.localName === 'sp' && firstChild(element, 'txBody')) {
      const type = placeholderOf(element)?.getAttribute('type');
      const kind = type === 'title' || type === 'ctrTitle' ? 'title' : 'text';
      boxes.push({ kind, element, paragraphs: childElements(firstChild(element, 'txBody'), 'p') });
    } else if (element.localName === 'tbl' && isDrawingText(element)) {
      boxes.push({
        kind: 'table',
        element,
        paragraphs: descendants(element, 'txBody').flatMap(body => childElements(body, 'p'))
      });
    }
  }
  return boxes;
}

function frameOf(table) {
  let node = table.parentNode;
  while (node && node.localName !== 'graphicFrame') node = node.parentNode;
  return node;
}

function measure(box, styles) {
  // The copy for old programs shows the same text in the same place.
  if (isInFallback(box.element)) return null;
  return box.kind === 'table'
    ? measureTable(box.element, frameOf(box.element), styles)
    : measureShape(box.element, styles);
}

const hasLetters = doc =>
  Boolean(doc) && descendants(doc, 't').some(node => LETTERS.test(node.textContent));

/** What a slide holds that this version does not translate, as counts. */
async function leftOutOnSlide(zip, part, doc) {
  const left = {
    notes: 0,
    charts: 0,
    diagrams: 0,
    embedded: 0,
    pictures: 0,
    comments: 0,
    altTexts: 0
  };
  for (const rel of await readRels(zip, part)) {
    if (rel.external) continue;
    if (rel.type === REL_TYPES.chart || rel.type === NEW_CHART) left.charts += 1;
    else if (rel.type === DIAGRAM_DATA) left.diagrams += 1;
    else if (rel.type.endsWith(COMMENTS)) left.comments += 1;
    else if (rel.type === REL_TYPES.notesSlide) {
      const notes = await readXmlPart(zip, resolveTarget(part, rel.target));
      const body = notes
        ? descendants(notes, 'sp').filter(sp => placeholderOf(sp)?.getAttribute('type') === 'body')
        : [];
      if (body.some(hasLetters)) left.notes += 1;
    }
  }
  // Such as an Excel table: its text is in a file of its own and in a preview picture.
  left.embedded = descendants(doc, 'graphicFrame').filter(
    node => descendants(node, 'oleObj').length > 0 && !isInFallback(node)
  ).length;
  left.pictures = descendants(doc, 'pic').filter(node => !isInFallback(node)).length;
  left.altTexts = descendants(doc, 'cNvPr').filter(
    node => LETTERS.test(node.getAttribute('descr') || '') && !isInFallback(node)
  ).length;
  return left;
}

/** Layouts and masters with a fixed text of their own, such as a slogan. */
async function countMasterTexts(zip) {
  let count = 0;
  for (const name of Object.keys(zip.files)) {
    if (!/^ppt\/slide(Layouts|Masters)\/[^/]+\.xml$/.test(name)) continue;
    const doc = await readXmlPart(zip, name);
    if (descendants(doc, 'sp').some(sp => !placeholderOf(sp) && hasLetters(sp))) count += 1;
  }
  return count;
}

/** Visit every text of the deck. The order, and so the ids, only depend on the file. */
async function walk(zip, mainPart, visitSlide) {
  const presentation = await readXmlPart(zip, mainPart);
  const parts = await slidePartsOf(zip, mainPart, presentation);
  let id = 0;
  for (const [index, part] of parts.entries()) {
    const doc = await readXmlPart(zip, part);
    const boxes = textBoxesOf(doc).map(box => ({
      ...box,
      texts: box.paragraphs.flatMap(paragraph => {
        const read = readParagraph(paragraph);
        if (!read) return [];
        id += 1;
        return [{ id, paragraph, read }];
      })
    }));
    await visitSlide({ slide: index + 1, part, doc, boxes });
  }
  return { presentation, slides: parts.length };
}

/**
 * Read the texts of a deck.
 *
 * @param {Buffer|Uint8Array} bytes
 * @returns {Promise<{ segments: Segment[], slides: number, words: number,
 *   leftOut: Record<string, number> }>}
 * @throws {TranslationError} For a file that cannot be translated.
 */
export function readPptx(bytes) {
  return onUploadedFile(() => readTexts(bytes));
}

async function readTexts(bytes) {
  const { zip, mainPart } = await openPresentation(bytes);
  const segments = [];
  const leftOut = {};
  const { slides } = await walk(zip, mainPart, async ({ slide, part, doc, boxes }) => {
    for (const { kind, texts } of boxes) {
      for (const { id, read } of texts) {
        segments.push({ id, slide, kind, source: read.source });
      }
    }
    for (const [name, count] of Object.entries(await leftOutOnSlide(zip, part, doc))) {
      leftOut[name] = (leftOut[name] || 0) + count;
    }
  });
  leftOut.masterTexts = await countMasterTexts(zip);
  const words = segments.reduce(
    (sum, { source }) => sum + (plainText(source).match(/\S+/g)?.length || 0),
    0
  );
  return { segments, slides, words, leftOut };
}

/**
 * Write a deck with translated texts. A text without a translation stays.
 *
 * @param {Buffer|Uint8Array} bytes - The same file `readPptx` read.
 * @param {Map<number, string>} translations - By segment id.
 * @param {{ language?: string }} [options] - Target language, such as `de-DE`.
 * @returns {Promise<{ buffer: Buffer, findings: Array<{ code: string, slide: number, id: number }> }>}
 *   `findings`: where the translation needs more room than there is; `id` is the first text of the box.
 */
export function buildPptx(bytes, translations, { language } = {}) {
  return onUploadedFile(() => writeTexts(bytes, translations, language));
}

async function writeTexts(bytes, translations, language) {
  const { zip, mainPart } = await openPresentation(bytes);
  const styles = createDeckStyles(zip, await readXmlPart(zip, mainPart));
  const findings = [];
  await walk(zip, mainPart, async ({ slide, part, doc, boxes }) => {
    const slideStyles = await styles.forSlide(part);
    let changed = false;
    for (const box of boxes) {
      const texts = box.texts.filter(text => translations.has(text.id));
      if (!texts.length) continue;
      const before = measure(box, slideStyles);
      for (const { id, paragraph, read } of texts) {
        writeParagraph(paragraph, read, translations.get(id), { language });
      }
      changed = true;
      for (const finding of compareFit(before, measure(box, slideStyles))) {
        findings.push({ ...finding, slide, id: texts[0].id });
      }
    }
    if (changed) writeXmlPart(zip, part, doc);
  });
  await assertWellFormed(zip);
  return { buffer: await writePackage(zip), findings };
}
