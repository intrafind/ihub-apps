// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * PowerPoint: the texts of a deck, and the deck with other texts.
 *
 * Only texts and, where one no longer fits, its font size change. Every other
 * part of the file is written back as it was read, so pictures, animations and
 * the design stay.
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
import { fitText, measureShape, measureTable } from './fit.js';
import { onUploadedFile, openOfficeFile } from './openOfficeFile.js';
import { paragraphText, paragraphTextsOf } from './paragraphs.js';
import { openChart } from './pptxCharts.js';
import { DIAGRAM_DATA, openDiagram } from './pptxDiagrams.js';
import {
  createDeckStyles,
  fixAutofit,
  frameRectOf,
  isDrawingText,
  isInFallback,
  placeholderOf,
  shapeRectOf
} from './slideStyles.js';

const NEW_CHART = 'http://schemas.microsoft.com/office/2014/relationships/chartEx';
const COMMENTS = '/relationships/comments';

const LETTERS = /\p{L}/u;

const openPresentation = bytes =>
  openOfficeFile(bytes, {
    program: 'PowerPoint',
    extension: 'pptx',
    mainPart: /(^|\/)presentation\.xml$/i
  });

/**
 * @typedef {Object} Segment
 * @property {number} id
 * @property {number} part - The slide, from 1, in the order of the deck.
 * @property {'title'|'text'|'table'|'chart'|'diagram'|'notes'} kind
 * @property {string} source - The paragraph, with markers.
 * @property {number[]} [box] - Where it stands: left, top, width and height as parts of the slide.
 */

/**
 * @typedef {Object} TextGroup - Texts that are read, written and saved together.
 * @property {string} kind
 * @property {Array<{ source: string, write: Function }>} texts
 * @property {Array<{ measure: (styles: Object) => (Object|null), text?: Object }>} frames
 *   The boxes they stand in; `text` is the first text of the box if it is not that of the group.
 * @property {(styles: Object) => (Object|null)} [rectOf] - Where the texts stand on the slide.
 * @property {() => (void|Promise<void>)} save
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
function groupsOnSlide(slide, save) {
  const groups = [];
  const add = (kind, element, paragraphs, measure, rectOf) =>
    groups.push({
      kind,
      texts: paragraphs.map(paragraphText).filter(Boolean),
      // The copy for old programs shows the same text in the same place.
      frames: isInFallback(element) ? [] : [{ measure }],
      rectOf,
      save
    });
  for (const element of descendants(slide)) {
    if (element.localName === 'sp' && firstChild(element, 'txBody')) {
      const type = placeholderOf(element)?.getAttribute('type');
      add(
        type === 'title' || type === 'ctrTitle' ? 'title' : 'text',
        element,
        childElements(firstChild(element, 'txBody'), 'p'),
        styles => measureShape(element, styles),
        styles => shapeRectOf(element, styles)
      );
    } else if (element.localName === 'tbl' && isDrawingText(element)) {
      add(
        'table',
        element,
        descendants(element, 'txBody').flatMap(body => childElements(body, 'p')),
        styles => measureTable(element, frameOf(element), styles),
        () => frameRectOf(frameOf(element))
      );
    }
  }
  return groups;
}

function frameOf(table) {
  let node = table.parentNode;
  while (node && node.localName !== 'graphicFrame') node = node.parentNode;
  return node;
}

/** What stands on a notes page besides the notes: header, date, page number, the slide itself. */
const NOT_NOTES = new Set(['hdr', 'dt', 'ftr', 'sldNum', 'sldImg']);

async function openNotes(zip, part) {
  const doc = await readXmlPart(zip, part);
  const shapes = doc
    ? descendants(doc, 'sp').filter(sp => !NOT_NOTES.has(placeholderOf(sp)?.getAttribute('type')))
    : [];
  return {
    texts: shapes.flatMap(sp => paragraphTextsOf(sp)),
    save: () => writeXmlPart(zip, part, doc)
  };
}

/**
 * The texts that belong to a slide but stand in files of their own.
 *
 * @param {Set<string>} seen - Files read before: two slides can share one.
 * @returns {Promise<{ groups: TextGroup[], leftOut: { charts: number, diagrams: number } }>}
 */
async function groupsBesideSlide(zip, part, doc, seen) {
  const rels = (await readRels(zip, part)).filter(rel => !rel.external);
  const groups = [];
  const notes = [];
  const leftOut = { charts: 0, diagrams: 0 };
  const frameWith = (name, attribute, id) =>
    descendants(doc, 'graphicFrame').find(frame =>
      descendants(frame, name).some(node => node.getAttribute(attribute) === id)
    );
  for (const rel of rels) {
    const target = resolveTarget(part, rel.target);
    if (seen.has(target)) continue;
    if (rel.type === NEW_CHART) leftOut.charts += 1;
    else if (rel.type === REL_TYPES.chart) {
      seen.add(target);
      const chart = await openChart(zip, target);
      if (chart.leftOut) leftOut.charts += 1;
      const frame = frameWith('chart', 'r:id', rel.id);
      groups.push({
        kind: 'chart',
        texts: chart.texts,
        frames: [],
        rectOf: () => frameRectOf(frame),
        save: chart.save
      });
    } else if (rel.type === DIAGRAM_DATA) {
      seen.add(target);
      const diagram = await openDiagram(zip, part, rels, rel);
      if (diagram.leftOut) leftOut.diagrams += 1;
      const frames = diagram.shapes.map(({ shape, text }) => ({
        text,
        measure: styles => measureShape(shape, styles)
      }));
      const frame = frameWith('relIds', 'r:dm', rel.id);
      groups.push({
        kind: 'diagram',
        texts: diagram.texts,
        frames,
        rectOf: () => frameRectOf(frame),
        save: diagram.save
      });
    } else if (rel.type === REL_TYPES.notesSlide) {
      seen.add(target);
      notes.push({ kind: 'notes', frames: [], ...(await openNotes(zip, target)) });
    }
  }
  return { groups: [...groups, ...notes], leftOut };
}

const hasLetters = doc =>
  Boolean(doc) && descendants(doc, 't').some(node => LETTERS.test(node.textContent));

/** What stands on a slide itself and is not translated, as counts. */
async function leftOutOnSlide(zip, part, doc) {
  const count = (name, matches) =>
    descendants(doc, name).filter(node => !isInFallback(node) && matches(node)).length;
  return {
    // Such as an Excel table: its text is in a file of its own and in a preview picture.
    embedded: count('graphicFrame', node => descendants(node, 'oleObj').length > 0),
    pictures: count('pic', () => true),
    comments: (await readRels(zip, part)).filter(rel => rel.type.endsWith(COMMENTS)).length,
    altTexts: count('cNvPr', node => LETTERS.test(node.getAttribute('descr') || ''))
  };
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
  const seen = new Set(parts);
  let id = 0;
  for (const [index, part] of parts.entries()) {
    const doc = await readXmlPart(zip, part);
    const beside = await groupsBesideSlide(zip, part, doc, seen);
    const groups = [
      ...groupsOnSlide(doc, () => writeXmlPart(zip, part, doc)),
      ...beside.groups
    ].filter(({ texts }) => texts.length);
    for (const text of groups.flatMap(({ texts }) => texts)) {
      id += 1;
      text.id = id;
    }
    await visitSlide({ slide: index + 1, part, doc, groups, leftOut: beside.leftOut });
  }
  return { presentation, slides: parts.length };
}

/** A rectangle as parts of the slide, so it fits a picture of any size. */
function partOfSlide(rect, { width, height }) {
  if (!rect) return null;
  const parts = [rect.x / width, rect.y / height, rect.width / width, rect.height / height];
  return parts.every(Number.isFinite) ? parts.map(value => Number(value.toFixed(4))) : null;
}

/**
 * Read the texts of a deck.
 *
 * @param {Buffer|Uint8Array} bytes
 * @returns {Promise<{ segments: Segment[], parts: number, words: number,
 *   leftOut: Record<string, number> }>}
 * @throws {TranslationError} For a file that cannot be translated.
 */
export function readPptx(bytes) {
  return onUploadedFile(() => readTexts(bytes));
}

async function readTexts(bytes) {
  const { zip, mainPart } = await openPresentation(bytes);
  const styles = createDeckStyles(zip, await readXmlPart(zip, mainPart));
  const segments = [];
  const leftOut = {};
  const { slides } = await walk(
    zip,
    mainPart,
    async ({ slide, part, doc, groups, leftOut: left }) => {
      const slideStyles = await styles.forSlide(part);
      for (const { kind, texts, rectOf } of groups) {
        const box = partOfSlide(rectOf?.(slideStyles), styles.slideSize);
        for (const { id, source } of texts) {
          segments.push({ id, part: slide, kind, source, ...(box ? { box } : {}) });
        }
      }
      for (const [name, count] of Object.entries({
        ...left,
        ...(await leftOutOnSlide(zip, part, doc))
      })) {
        leftOut[name] = (leftOut[name] || 0) + count;
      }
    }
  );
  leftOut.masterTexts = await countMasterTexts(zip);
  const words = segments.reduce(
    (sum, { source }) => sum + (plainText(source).match(/\S+/g)?.length || 0),
    0
  );
  return { segments, parts: slides, words, leftOut };
}

/**
 * Write a deck with translated texts. A text without a translation stays.
 *
 * @param {Buffer|Uint8Array} bytes - The same file `readPptx` read.
 * @param {Map<number, string>} translations - By segment id.
 * @param {{ language?: string }} [options] - Target language, such as `de-DE`.
 * @returns {Promise<{ buffer: Buffer, findings: Array<{ code: string, part: number, id: number }> }>}
 *   `findings`: a text that was made smaller, or still needs more room than there is (`id` is
 *   the first text of the box), and an `untranslated` text that could not be changed.
 */
export function buildPptx(bytes, translations, { language } = {}) {
  return onUploadedFile(() => writeTexts(bytes, translations, language));
}

async function writeTexts(bytes, translations, language) {
  const { zip, mainPart } = await openPresentation(bytes);
  const styles = createDeckStyles(zip, await readXmlPart(zip, mainPart));
  const findings = [];
  await walk(zip, mainPart, async ({ slide, part, groups }) => {
    const slideStyles = await styles.forSlide(part);
    const saves = new Set();
    for (const { texts, frames, save } of groups) {
      const translated = texts.filter(({ id }) => translations.has(id));
      if (!translated.length) continue;
      const before = frames.map(({ measure }) => measure(slideStyles));
      for (const { id, write } of translated) {
        if (!write(translations.get(id), { language })) {
          findings.push({ code: 'untranslated', part: slide, id });
        }
      }
      frames.forEach(({ measure, text = translated[0] }, index) => {
        const fit = fitText(shrink => measure({ ...slideStyles, shrink }), before[index]);
        for (const finding of fit) findings.push({ ...finding, part: slide, id: text.id });
      });
      saves.add(save);
    }
    for (const save of saves) await save();
  });
  await assertWellFormed(zip);
  return { buffer: await writePackage(zip), findings };
}

/**
 * A copy of a deck to make pictures from, in a program that is not PowerPoint.
 * Text has the size PowerPoint shows, and hidden slides are shown, so page 5
 * of the pictures is slide 5.
 *
 * @param {Buffer|Uint8Array} bytes
 * @returns {Promise<{ buffer: Buffer }>}
 */
export function copyPptxForPictures(bytes) {
  return onUploadedFile(async () => {
    const { zip, mainPart } = await openPresentation(bytes);
    const presentation = await readXmlPart(zip, mainPart);
    const styles = createDeckStyles(zip, presentation);
    for (const part of await slidePartsOf(zip, mainPart, presentation)) {
      const doc = await readXmlPart(zip, part);
      const slideStyles = await styles.forSlide(part);
      doc.documentElement.removeAttribute('show');
      for (const shape of descendants(doc, 'sp')) {
        if (firstChild(shape, 'txBody')) fixAutofit(shape, slideStyles);
      }
      await writeXmlPart(zip, part, doc);
    }
    return { buffer: await writePackage(zip) };
  });
}
