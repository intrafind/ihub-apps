// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Repairs one PDF: a copy that looks the same and that a screen reader can
 * follow, and what a person has to check in it. Runs on the server and in the
 * browser.
 *
 * @module services/documents/accessibility/repairPdf
 */
import { describeAnnotations, placeAnnotations } from './engine/annotationNodes.js';
import { judgeOldStructure, keepOldStructure, takeOverWords } from './engine/chooseStructure.js';
import { repairFonts } from './engine/fontRepair.js';
import { readFontUsage } from './engine/fontUsage.js';
import { archiveClaim, writeMetadata } from './engine/metadata.js';
import { normalizePlan } from './engine/normalizePlan.js';
import { readOldStructure } from './engine/oldStructure.js';
import { removeUnused } from './engine/pdfObjects.js';
import { planStructure } from './engine/planStructure.js';
import { openPdf, readDocument } from './engine/readDocument.js';
import { readingView } from './engine/readingView.js';
import { writeTags } from './engine/tagWriter.js';
import { addTextLayer, pageOfWords, scanOf } from './engine/textLayer.js';
import { RepairRefusal } from './errors.js';

const DEFAULT_LANGUAGE = 'de-DE';
/** Problems of fonts that change how letters look, not what they say. */
const LOOKS = new Set(['font-replaced', 'font-weight', 'font-width']);

const everyNode = (nodes, visit) => {
  for (const node of nodes) {
    visit(node);
    if (node.children) everyNode(node.children, visit);
  }
};

/** Pictures get their words from a person or a model, and are named when nobody has any. */
async function describe(plan, describeFigures) {
  const figures = [];
  everyNode(plan.children, node => {
    if (node.role === 'Figure' && !node.alt) figures.push(node);
  });
  if (!figures.length) return [];
  const words = (await describeFigures?.(figures, plan)) || new Map();
  const open = [];
  const decorative = new Set();
  for (const figure of figures) {
    const { alt, decorative: isDecorative, confidence = 1 } = words.get(figure.id) || {};
    if (isDecorative) decorative.add(figure);
    else if (alt?.trim()) figure.alt = alt.trim();
    if (!isDecorative && (!figure.alt || confidence < 0.7)) open.push(figure);
  }
  const without = nodes =>
    nodes
      .filter(node => !decorative.has(node))
      .map(node => {
        if (node.children) node.children = without(node.children);
        return node;
      });
  plan.children = without(plan.children);
  return open;
}

const NOT_READ = 'scanned';
const READ = 'read-from-scan';

/** The words on pages that are only pictures, from whoever can read them. */
async function readScans(plan, pages, bytes, { readScan, onProgress }) {
  const open = pages.filter(({ index }) => plan.pages[index]?.reasons?.includes(NOT_READ));
  const scans = [];
  for (const [at, page] of open.entries()) {
    onProgress({ step: 'recognise', page: at + 1, total: open.length });
    const [left, bottom, right, top] = page.pageBox;
    const read = await readScan({
      page: page.index,
      bytes,
      width: right - left,
      height: top - bottom,
      language: plan.language
    });
    const scan = scanOf(read, page);
    if (scan) scans.push(scan);
  }
  return scans;
}

/** What was read is text now. Only a person can say whether it was read right. */
function noteScans(plan, scans) {
  for (const { page } of scans) {
    const own = plan.pages[page];
    if (own)
      own.reasons = [...own.reasons.filter(code => code !== NOT_READ && code !== READ), READ];
  }
  plan.scans = scans;
}

/** PDF/A-1 rests on PDF 1.4, whose tables have no parts and which knows no compressed objects. */
function withoutTableParts(nodes) {
  return nodes.flatMap(node => {
    if (node.children) node.children = withoutTableParts(node.children);
    return /^T(Head|Body|Foot)$/.test(node.role) ? node.children || [] : [node];
  });
}

/**
 * Doubts about our own order and tables say nothing about the tags of the author.
 * What `normalizePlan` finds in those tags is added after this.
 */
const OUR_DOUBTS = new Set(['unsure-order', 'unsure-table']);
const withoutOurDoubts = plan => ({
  ...plan,
  pages: plan.pages.map(page => ({
    ...page,
    reasons: (page.reasons || []).filter(reason => !OUR_DOUBTS.has(reason))
  }))
});

const pagesOf = node => [
  ...(node.content || []).map(({ page }) => page),
  ...(node.children || []).flatMap(pagesOf)
];

/**
 * @param {Uint8Array} bytes
 * @param {Object} [options] - See `concepts/pdf-accessibility/README.md`.
 * @returns {Promise<{ bytes: Uint8Array|null, plan: Object|null, reading?: Object[],
 *   report: Object }>} `reading`: see `readingView`.
 */
export async function repairPdf(bytes, options = {}) {
  const {
    fontProgram = async () => null,
    describeFigures,
    readScan,
    onProgress = () => {}
  } = options;
  try {
    const opened = await openPdf(bytes);
    const { doc } = opened;
    let pages = await readDocument(opened.bytes, doc, {
      onPage: (page, total) => onProgress({ step: 'read', page: page + 1, total })
    });
    onProgress({ step: 'structure' });
    let plan = options.plan;
    // A plan that was made before knows the words: they are written again, not read again.
    let scans = plan?.scans || [];
    let first = null;
    if (!plan) {
      first = planStructure(pages, { doc, ...options });
      if (readScan && first.pages.some(({ reasons }) => reasons.includes(NOT_READ))) {
        scans = await readScans(first, pages, opened.bytes, { readScan, onProgress });
      }
    }
    if (scans.length && (await addTextLayer(doc, scans, { fontProgram }))) {
      const withText = await doc.save({ updateFieldAppearances: false, addDefaultPage: false });
      pages = await readDocument(withText, doc);
      if (first) {
        const read = new Map(scans.map(scan => [scan.page, scan]));
        const seen = page =>
          read.has(page.index) ? pageOfWords(page, read.get(page.index)) : page;
        first = planStructure(pages.map(seen), { doc, ...options });
      }
    } else scans = [];
    let old = { isKept: false };
    if (first) {
      plan = first;
      const structure = readOldStructure(doc);
      old = judgeOldStructure(plan, structure, pages);
      if (old.isKept) plan = withoutOurDoubts(keepOldStructure(plan, structure));
      else takeOverWords(plan, structure);
      if (scans.length) noteScans(plan, scans);
    }
    normalizePlan(plan, pages);
    plan.language ||= options.language || DEFAULT_LANGUAGE;
    plan.title ||= options.title || options.fileName?.replace(/\.pdf$/i, '') || 'Dokument';
    onProgress({ step: 'figures' });
    const withoutWords = await describe(plan, describeFigures);
    const placed = placeAnnotations(plan, pages);
    onProgress({ step: 'write' });
    const isFirstArchive = archiveClaim(doc)?.part === '1';
    if (isFirstArchive) plan.children = withoutTableParts(plan.children);
    const reasons = pages.map(({ index }) => new Set(plan.pages[index]?.reasons || []));
    for (const { page, code } of describeAnnotations(doc, pages, placed)) reasons[page].add(code);
    for (const figure of withoutWords) reasons[pagesOf(figure)[0]]?.add('picture-text');
    const reading = readingView(plan, pages);
    const { incomplete, ...marks } = writeTags(doc, plan, pages);
    for (const page of incomplete) reasons[page].add('unreadable-text');
    const fonts = await repairFonts(doc, { fontProgram, usage: readFontUsage(doc) });
    writeMetadata(doc, plan, fonts.fixes);
    for (const problem of fonts.problems) {
      for (const page of problem.pages || [])
        reasons[page]?.add(LOOKS.has(problem.code) ? 'looks-different' : 'unreadable-text');
    }
    removeUnused(doc);
    const repaired = await doc.save({
      updateFieldAppearances: false,
      useObjectStreams: !isFirstArchive
    });
    return {
      bytes: repaired,
      plan,
      reading,
      report: {
        refused: null,
        pages: pages.length,
        needsPerson: reasons.flatMap((codes, page) =>
          codes.size ? [{ page: page + 1, reasons: [...codes] }] : []
        ),
        fixes: fonts.fixes,
        problems: fonts.problems,
        marks,
        readFromScan: scans.length,
        old,
        wasProtected: opened.wasProtected
      }
    };
  } catch (error) {
    if (!(error instanceof RepairRefusal)) throw error;
    return { bytes: null, plan: null, report: { refused: error.code, needsPerson: [] } };
  }
}
