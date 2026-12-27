// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Word: the texts of a document, and the document with other texts.
 *
 * Only texts change. Every other part of the file is written back as it was
 * read. Word lays the text out again when it opens the file, so a longer text
 * moves what follows and needs no smaller font.
 *
 * @module services/translation/engine/docxAdapter
 */
import {
  NS,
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
import { enableFieldUpdate } from '../../documents/docx/wordTemplate.js';
import { plainText, RESERVED_TEXT } from '../../../../shared/documentTranslation/markers.js';
import { TranslationError } from '../errors.js';
import { onUploadedFile, openOfficeFile } from './openOfficeFile.js';
import { openChart } from './pptxCharts.js';
import { DIAGRAM_DATA, openDiagram } from './pptxDiagrams.js';
import {
  choicesOf,
  fallbackOf,
  isInTable,
  isInTextBox,
  textContainersOf,
  wordText
} from './wordParagraphs.js';

/** The parts beside the body, by the end of their relationship type. */
const BESIDE_BODY = {
  header: 'header',
  footer: 'footer',
  footnotes: 'footnote',
  endnotes: 'footnote'
};
const CHANGES = new Set(['ins', 'del', 'moveFrom', 'moveTo']);
const LETTERS = /\p{L}/u;

/** A heading of this level or a higher one starts a new section of the review. */
const SECTION_LEVEL = 2;
/** Without headings, or in a long chapter, a section ends after so many texts. */
const LONGEST_SECTION = 40;

const openDocument = bytes =>
  openOfficeFile(bytes, {
    program: 'Word',
    extension: 'docx',
    mainPart: /(^|\/)document\d*\.xml$/i
  });

const valueOf = (parent, name) => firstChild(parent, name)?.getAttributeNS(NS.w, 'val') || null;

/**
 * What the style of a paragraph says about it. `level`: of a heading, from 1,
 * or 0; the style can have it from the one it is based on.
 */
function readHeadings(styles) {
  const byId = new Map(
    descendants(styles || { firstChild: null }, 'style').map(style => [
      style.getAttributeNS(NS.w, 'styleId'),
      style
    ])
  );
  const levelOfStyle = id => {
    const seen = new Set();
    for (let at = id; at && !seen.has(at); at = valueOf(byId.get(at), 'basedOn')) {
      seen.add(at);
      const level = valueOf(firstChild(byId.get(at), 'pPr'), 'outlineLvl');
      if (level !== null) return Number(level) + 1;
    }
    return 0;
  };
  const levelOf = paragraph => {
    const props = firstChild(paragraph, 'pPr');
    const own = valueOf(props, 'outlineLvl');
    const level = own === null ? levelOfStyle(valueOf(props, 'pStyle')) : Number(own) + 1;
    // 10 is body text.
    return level > 9 ? 0 : level;
  };
  return paragraph => {
    const level = levelOf(paragraph);
    const style = byId.get(valueOf(firstChild(paragraph, 'pPr'), 'pStyle'));
    // The name is English in every language of Word.
    return { level, isTitle: level > 0 || valueOf(style, 'name')?.toLowerCase() === 'title' };
  };
}

/** A text box is there twice; the copy gets the translation of the text Word shows. */
function writeToCopies(texts) {
  const copies = texts.filter(({ container }) => fallbackOf(container));
  const shown = [];
  for (const text of texts) {
    if (copies.includes(text)) {
      // The same words can stand in a box twice: the first copy belongs to the first of them.
      const choices = choicesOf(text.container);
      const original = shown.find(
        ({ source, isCopied, container }) =>
          source === text.source && !isCopied && choicesOf(container) === choices
      );
      if (original) {
        original.isCopied = true;
        const { write } = original;
        original.write = (...change) => {
          text.write(...change);
          return write(...change);
        };
        continue;
      }
    }
    shown.push(text);
  }
  return shown;
}

const picturesIn = doc => descendants(doc, 'pic').filter(node => !fallbackOf(node)).length;

/** The descriptions of pictures, which screen readers read out. */
function altTextsOf(doc) {
  return descendants(doc, 'docPr')
    .filter(node => LETTERS.test(node.getAttribute('descr') || ''))
    .filter(node => !node.getAttribute('descr').match(RESERVED_TEXT))
    .map(node => ({
      kind: 'altText',
      source: node.getAttribute('descr').replace(/\s+/g, ' ').trim(),
      write(translation) {
        node.setAttribute('descr', plainText(translation));
        return true;
      }
    }));
}

/** The texts of a part with paragraphs. */
function textsOfPart(doc, kind, headingOf) {
  if (descendants(doc).some(node => node.namespaceURI === NS.w && CHANGES.has(node.localName))) {
    throw new TranslationError(
      'TRANSLATION_TRACKED_CHANGES',
      'The file has tracked changes. Accept or reject them in Word, save the file and try again.'
    );
  }
  const { containers, bound } = textContainersOf(doc);
  const texts = containers.flatMap(container => {
    const text = wordText(container);
    if (!text) return [];
    const { level, isTitle } =
      headingOf && !isInTextBox(container) ? headingOf(container) : { level: 0, isTitle: false };
    return [
      {
        ...text,
        container,
        level,
        kind: kind || (isTitle && 'title') || (isInTable(container) ? 'table' : 'text')
      }
    ];
  });
  return { texts: writeToCopies(texts), bound };
}

/** Charts and SmartArt of a part: the same files as in PowerPoint. */
async function graphicsOf(zip, part, rels) {
  const texts = [];
  const saves = [];
  const leftOut = { charts: 0, diagrams: 0 };
  for (const rel of rels) {
    const isChart = rel.type === REL_TYPES.chart;
    if (rel.external || (!isChart && rel.type !== DIAGRAM_DATA)) continue;
    const graphic = isChart
      ? await openChart(zip, resolveTarget(part, rel.target))
      : await openDiagram(zip, part, rels, rel);
    if (graphic.leftOut) leftOut[isChart ? 'charts' : 'diagrams'] += 1;
    if (!graphic.texts.length) continue;
    const kind = isChart ? 'chart' : 'diagram';
    texts.push(...graphic.texts.map(text => ({ kind, source: text.source, write: text.write })));
    saves.push(graphic.save);
  }
  return { texts, saves, leftOut };
}

/** Number the sections, so a long document can be checked step by step. */
function numberSections(texts) {
  let part = 1;
  let inPart = 0;
  for (const text of texts) {
    const isHeading = text.level > 0 && text.level <= SECTION_LEVEL;
    if (inPart > 0 && (isHeading || inPart >= LONGEST_SECTION)) {
      part += 1;
      inPart = 0;
    }
    text.part = part;
    // Two headings below each other stay together with what follows.
    if (!isHeading) inPart += 1;
  }
  return texts.length ? part : 0;
}

/** Every text of the document. The order, and so the ids, only depend on the file. */
async function openTexts(bytes) {
  const { zip, mainPart } = await openDocument(bytes);
  const rels = await readRels(zip, mainPart);
  const partOf = type => {
    const rel = rels.find(item => item.type.endsWith(`/${type}`) && !item.external);
    return rel ? resolveTarget(mainPart, rel.target) : null;
  };
  const stylesPart = partOf('styles');
  const commentsPart = partOf('comments');
  const headingOf = readHeadings(stylesPart && (await readXmlPart(zip, stylesPart)));

  const body = await readXmlPart(zip, mainPart);
  const inBody = textsOfPart(body, null, headingOf);
  const graphics = await graphicsOf(zip, mainPart, rels);
  const sections = numberSections(inBody.texts);
  const texts = [...inBody.texts];
  // They stand somewhere in the body; the file does not say on which page.
  const besideText = [...graphics.texts, ...altTextsOf(body)];
  const saves = [() => writeXmlPart(zip, mainPart, body), ...graphics.saves];
  const leftOut = {
    ...graphics.leftOut,
    boundTexts: inBody.bound,
    pictures: picturesIn(body),
    embedded: descendants(body, 'object').length
  };

  const seen = new Set();
  for (const rel of rels) {
    const kind = BESIDE_BODY[rel.type.split('/').at(-1)];
    const part = kind && !rel.external && resolveTarget(mainPart, rel.target);
    if (!part || seen.has(part)) continue;
    seen.add(part);
    const doc = await readXmlPart(zip, part);
    if (!doc) continue;
    const beside = textsOfPart(doc, kind);
    const drawn = await graphicsOf(zip, part, await readRels(zip, part));
    leftOut.boundTexts += beside.bound;
    leftOut.pictures += picturesIn(doc);
    leftOut.embedded += descendants(doc, 'object').length;
    leftOut.charts += drawn.leftOut.charts;
    leftOut.diagrams += drawn.leftOut.diagrams;
    besideText.push(...beside.texts, ...drawn.texts, ...altTextsOf(doc));
    saves.push(() => writeXmlPart(zip, part, doc), ...drawn.saves);
  }
  for (const text of besideText) text.part = sections + 1;
  texts.push(...besideText);
  texts.forEach((text, index) => {
    text.id = index + 1;
  });

  const isField = (node, name) =>
    node.localName === 'instrText' && new RegExp(`^\\s*${name}\\b`).test(node.textContent);
  Object.assign(leftOut, {
    documentComments: commentsPart
      ? descendants(await readXmlPart(zip, commentsPart), 'comment').length
      : 0,
    contents: descendants(body, 'instrText').some(node => isField(node, 'TOC')) ? 1 : 0
  });
  return {
    zip,
    mainPart,
    rels,
    stylesPart,
    texts,
    parts: sections + (besideText.length ? 1 : 0),
    leftOut,
    save: async () => {
      for (const save of saves) await save();
    }
  };
}

/**
 * Read the texts of a document.
 *
 * @param {Buffer|Uint8Array} bytes
 * @returns {Promise<{ segments: Object[], parts: number, words: number,
 *   leftOut: Record<string, number> }>} A part is a chapter; the last one holds what stands
 *   beside the text: headers, footers, notes, charts and descriptions of pictures.
 * @throws {TranslationError} For a file that cannot be translated.
 */
export function readDocx(bytes) {
  return onUploadedFile(async () => {
    const { texts, parts, leftOut } = await openTexts(bytes);
    const segments = texts.map(({ id, part, kind, source }) => ({ id, part, kind, source }));
    const words = segments.reduce(
      (sum, { source }) => sum + (plainText(source).match(/\S+/g)?.length || 0),
      0
    );
    return { segments, parts, words, leftOut };
  });
}

/** The language of the whole document, or Word underlines every word as a mistake. */
async function setLanguage(zip, stylesPart, language) {
  const styles = stylesPart && (await readXmlPart(zip, stylesPart));
  if (!styles || !language) return;
  for (const lang of descendants(styles, 'lang')) lang.setAttributeNS(NS.w, 'w:val', language);
  const defaults = descendants(styles, 'rPrDefault')[0];
  const props = childElements(defaults, 'rPr')[0];
  if (props && !firstChild(props, 'lang')) {
    const lang = styles.createElementNS(NS.w, 'w:lang');
    lang.setAttributeNS(NS.w, 'w:val', language);
    props.appendChild(lang);
  }
  writeXmlPart(zip, stylesPart, styles);
}

/**
 * Write a document with translated texts. A text without a translation stays.
 *
 * @param {Buffer|Uint8Array} bytes - The same file `readDocx` read.
 * @param {Map<number, string>} translations - By segment id.
 * @param {{ language?: string }} [options] - Target language, such as `de-DE`.
 * @returns {Promise<{ buffer: Buffer, findings: Array<{ code: string, part: number, id: number }> }>}
 */
export function buildDocx(bytes, translations, { language } = {}) {
  return onUploadedFile(async () => {
    const { zip, mainPart, rels, stylesPart, texts, leftOut, save } = await openTexts(bytes);
    const findings = [];
    for (const { id, part, write } of texts) {
      if (translations.has(id) && !write(translations.get(id), { language })) {
        findings.push({ code: 'untranslated', part, id });
      }
    }
    await save();
    await setLanguage(zip, stylesPart, language);
    // The page numbers in it are those of the original.
    if (leftOut.contents) await enableFieldUpdate(zip, mainPart, rels);
    await assertWellFormed(zip);
    return { buffer: await writePackage(zip), findings };
  });
}
