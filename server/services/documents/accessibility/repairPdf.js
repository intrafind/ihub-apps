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
import { dropBoxLetters } from './engine/boxLetters.js';
import { arrangeFields } from './engine/arrangeFields.js';
import { findBlankPages, leaveBlank } from './engine/blankPages.js';
import {
  judgeOldStructure,
  keepOldStructure,
  takeOverWords,
  withoutSections
} from './engine/chooseStructure.js';
import { moveFieldsApart } from './engine/fieldsApart.js';
import { findEmptyWords } from './engine/emptyWords.js';
import { takeFinalLetters } from './engine/finalLetters.js';
import { repairFonts } from './engine/fontRepair.js';
import { readFontUsage } from './engine/fontUsage.js';
import { archiveClaim, writeMetadata } from './engine/metadata.js';
import { gatherCharts } from './engine/gatherCharts.js';
import { pagesWithDoubt } from './engine/hiddenText.js';
import {
  findLostPictures,
  isUnderCharts,
  pagesWithLoss,
  picturesIn,
  placeLostPictures
} from './engine/lostPictures.js';
import { freeDataRows } from './engine/dataRows.js';
import { sayMisreadZeros } from './engine/misreadZeros.js';
import { sayMixedLetters } from './engine/mixedLetters.js';
import { sayMaps } from './engine/mapWords.js';
import { looseCharts } from './engine/looseCharts.js';
import { namelessRows } from './engine/namelessRows.js';
import { dropMissingPictures } from './engine/missingPictures.js';
import { joinNestedFigures, readTextPictures, textsIn } from './engine/nestedFigures.js';
import { normalizePlan } from './engine/normalizePlan.js';
import { limitedReads } from './engine/extraReads.js';
import { checkOldLayers } from './engine/oldLayer.js';
import { readOldStructure } from './engine/oldStructure.js';
import { dropRemains } from './engine/deletedObjects.js';
import { removeUnused } from './engine/pdfObjects.js';
import { markPageTitles } from './engine/pageTitles.js';
import { sayPrintedValues } from './engine/printedValues.js';
import { planStructure } from './engine/planStructure.js';
import { freeOtherPages } from './engine/onePage.js';
import { openPdf, readDocument } from './engine/readDocument.js';
import { sayRaisedNumbers } from './engine/raisedNumbers.js';
import { readOutlined, withoutSaid, withOutlinedWords } from './engine/outlinedText.js';
import { findPlaces, gathererOf, readingView } from './engine/readingView.js';
import { dropRepeats, takeSaidLabels, wordsByPage } from './engine/repeatedWords.js';
import { reviewPlan } from './engine/reviewPlan.js';
import { sideBySide } from './engine/sideBySide.js';
import { joinSaidLetters, saySpacedLetters } from './engine/spacedLetters.js';
import { silentLabels } from './engine/silentLabels.js';
import { silentLines } from './engine/silentText.js';
import { sayStruckText } from './engine/struckText.js';
import { namedLanguage } from './engine/structure/language.js';
import { writeTags } from './engine/tagWriter.js';
import { tellFieldsApart } from './engine/tellFieldsApart.js';
import { dropBlankTables, partTables } from './engine/twoTables.js';
import { addTextLayer, pageOfWords, scanOf, withPicturePlace } from './engine/textLayer.js';
import { readWrongLetters, writeLetters } from './engine/wrongLetters.js';
import { RepairRefusal } from './errors.js';

const DEFAULT_LANGUAGE = 'de-DE';
/** Problems of fonts that change how letters look, not what they say. */
const LOOKS = new Set(['font-replaced', 'font-weight', 'font-width']);
/** The outlines of letters look like other ones than the file says. */
const AGAINST = 'text-against-outline';

const everyNode = (nodes, visit) => {
  for (const node of nodes) {
    visit(node);
    if (node.children) everyNode(node.children, visit);
  }
};

/** Pictures get their words from a person or a model, and are named when nobody has any. */
async function describe(plan, pages, describeFigures) {
  const figures = [];
  everyNode(plan.children, node => {
    if (node.role === 'Figure' && (!node.alt || node.isUnsaid)) figures.push(node);
  });
  if (!figures.length) return [];
  const words = (await describeFigures?.(figures, plan, pages)) || new Map();
  if (words.size) dropRepeats(figures, words, wordsByPage(readingView(plan, pages)));
  const open = [];
  const decorative = new Set();
  for (const figure of figures) {
    const { alt, decorative: isDecorative, confidence = 1 } = words.get(figure.id) || {};
    const isSure = confidence >= 0.7;
    // The words of the author are more than a doubtful "decoration".
    if (isDecorative && (isSure || !figure.alt)) decorative.add(figure);
    else if (alt?.trim()) figure.alt = alt.trim();
    if (!isSure || (!isDecorative && !alt?.trim())) open.push(figure);
  }
  const gather = gathererOf(pages);
  const without = nodes =>
    nodes
      .flatMap(node => (decorative.has(node) ? textsIn(node, part => gather(part).text) : [node]))
      .map(node => {
        if (node.children) node.children = without(node.children);
        return node;
      });
  plan.children = without(plan.children);
  if (!plan.isOldStructure) {
    const described = figures.filter(({ id, alt }) => alt && words.has(id));
    takeSaidLabels(described, plan, node => node.text ?? gather(node).text);
  }
  return open;
}

const NOT_READ = 'scanned';
const READ = 'read-from-scan';
const UNSURE_NUMBERS = 'unsure-numbers';
const UNREADABLE = 'unreadable-text';
const SILENT = 'silent-text';
const UNSEEN = 'unseen-text';
const NOT_LOOKED_AT = 'not-looked-at';

/** `readScan` for one page of the file. */
const pageReader =
  (plan, bytes, { readScan, onProgress = () => {} }) =>
  (page, at, total, part) => {
    onProgress({ step: 'recognise', page: at + 1, total });
    const [left, bottom, right, top] = page.pageBox;
    return readScan({
      page: page.index,
      bytes,
      width: right - left,
      height: top - bottom,
      language: plan.language,
      ...(part ? { part } : {})
    });
  };

const isNotRead = (plan, { index }) => plan.pages[index]?.reasons?.includes(NOT_READ);

/** The words on pages that are only pictures, from whoever can read them. */
async function readScans(plan, pages, readPage, atOnce, blank) {
  const open = pages.filter(page => isNotRead(plan, page) && !blank.has(page.index));
  const read = await sideBySide(open, atOnce, (page, at) => readPage(page, at, open.length));
  return open.map((page, at) => scanOf(read[at], page)).filter(Boolean);
}

/** What was read is text now. Only a person can say whether it was read right. */
function noteScans(plan, scans, { doubtful, unsureNumbers: unsure = [] }) {
  // A map whose old text said nothing has no words of its own now.
  const empty = scans.filter(({ lines }) => !lines.length).map(({ page }) => page);
  const proven = scans.filter(({ isProven }) => isProven).map(({ page }) => page);
  for (const page of [...scans.map(scan => scan.page), ...doubtful]) {
    const own = plan.pages[page];
    if (!own) continue;
    own.reasons = own.reasons.filter(old => old !== NOT_READ && old !== READ);
    if (!proven.includes(page)) own.reasons.push(empty.includes(page) ? NOT_READ : READ);
  }
  for (const page of unsure) plan.pages[page]?.reasons.push(UNSURE_NUMBERS);
  for (const { page, unsureNumbers, isTextUnsure } of scans) {
    if (unsureNumbers) plan.pages[page]?.reasons.push(UNSURE_NUMBERS);
    if (isTextUnsure) plan.pages[page]?.reasons.push(UNREADABLE);
  }
  if (scans.length) plan.scans = scans;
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

const figuresWithWords = plan => {
  const figures = [];
  everyNode(plan.children, node => {
    if (node.role === 'Figure' && node.alt) figures.push(node);
  });
  return figures;
};

/** The numbers and names in pictures that neither their words nor their page say. */
function labelsNotSaid(plan, pages, open, ofAuthor) {
  const figures = figuresWithWords(plan).filter(figure => !open.includes(figure));
  if (!figures.length) return [];
  return silentLabels(figures, plan, pages, wordsByPage(readingView(plan, pages)), ofAuthor);
}

/**
 * The look at how the pages are read, for which an error must not cost the whole file: the plan is
 * again as it was, and every page goes to a person.
 */
async function lookAtPages(plan, pages, reviewPages) {
  const before = structuredClone({ children: plan.children, pages: plan.pages });
  try {
    return await reviewPlan(plan, pages, reviewPages);
  } catch (error) {
    if (error instanceof RepairRefusal || error?.name === 'AbortError') throw error;
    Object.assign(plan, before);
    for (const { index } of pages) {
      const own = plan.pages[index];
      if (own) own.reasons = [...new Set([...(own.reasons || []), NOT_LOOKED_AT])];
    }
    // Where it happened. The message can hold words of the file.
    const [, place = ''] = String(error?.stack).match(/accessibility\/([\w/.]+:\d+)/) || [];
    return { failed: pages.length, error: `${error?.name || 'Error'} ${place}`.trim() };
  }
}

const pagesOf = node => [
  ...(node.content || []).map(({ page }) => page),
  ...(node.children || []).flatMap(pagesOf)
];

/**
 * @param {Uint8Array} bytes
 * @param {Object} [options] - See `concepts/pdf-accessibility/README.md`.
 * @returns {Promise<{ bytes: Uint8Array|null, plan: Object|null, pages?: Object[],
 *   reading?: Object[], report: Object }>} `pages`: from `readDocument`; `reading`: see `readingView`.
 */
export async function repairPdf(bytes, options = {}) {
  const {
    fontProgram = async () => null,
    describeFigures,
    readScan,
    scansAtOnce = 1,
    reviewPages,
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
    let { letters } = plan ?? {};
    // The language is known only after the first plan. All second looks share one limit.
    const known = { language: options.language };
    const extra =
      readScan && limitedReads(pageReader(known, opened.bytes, { readScan, onProgress }));
    if (!plan) {
      const looks = { atOnce: scansAtOnce, fontProgram };
      letters = await readWrongLetters(opened.bytes, pages, extra?.read, looks);
    }
    const withoutProven = writeLetters(doc, letters);
    if (withoutProven) {
      const withLetters = await doc.save({ updateFieldAppearances: false, addDefaultPage: false });
      pages = await readDocument(withLetters, doc);
    }
    let layers = { scans: [], doubtful: [], checked: [], unsureNumbers: [] };
    let blank = new Set();
    if (!plan) {
      first = planStructure(pages, { doc, ...options });
      known.language = first.language;
      const notRead = pages.filter(page => isNotRead(first, page));
      blank = await findBlankPages(opened.bytes, notRead);
      const read = readScan && pageReader(first, opened.bytes, { readScan, onProgress });
      if (read) scans = await readScans(first, pages, read, scansAtOnce, blank);
      if (first.outlined) {
        withoutSaid(first, readOldStructure(doc));
        if (read) scans.push(...(await readOutlined(first, pages, extra.read, scansAtOnce)));
      }
      const others = pages.filter(page => !isNotRead(first, page));
      layers = await checkOldLayers(
        others,
        extra?.read,
        scansAtOnce,
        extra?.skipped,
        read || undefined
      );
      // A page whose old text goes is read as a whole.
      const isWhole = new Set(layers.scans.map(({ page }) => page));
      scans = [...scans.filter(({ page }) => !isWhole.has(page)), ...layers.scans];
    }
    if (scans.length && (await addTextLayer(doc, scans, { fontProgram }))) {
      const withText = await doc.save({ updateFieldAppearances: false, addDefaultPage: false });
      pages = await readDocument(withText, doc);
      const read = new Map(scans.map(scan => [scan.page, scan]));
      pages = pages.map(page =>
        read.has(page.index) ? withPicturePlace(page, read.get(page.index)) : page
      );
      if (first) {
        const seen = page => {
          const scan = read.get(page.index);
          if (!scan) return page;
          return scan.shapes ? withOutlinedWords(page, scan) : pageOfWords(page, scan);
        };
        first = planStructure(pages.map(seen), { doc, ...options });
      }
    } else scans = [];
    let old = { isKept: false };
    if (first) {
      plan = first;
      const structure = readOldStructure(doc);
      withoutSaid(plan, structure);
      old = judgeOldStructure(plan, structure, pages);
      if (old.isKept) {
        plan = withoutOurDoubts(keepOldStructure(plan, structure));
        for (const page of old.turned) plan.pages[page]?.reasons.push('unsure-order');
      } else {
        takeOverWords(plan, structure);
        arrangeFields(plan, pages);
      }
      const lost = await findLostPictures(opened.bytes, plan, pages, old.isKept);
      const grounds = lost.filter(picture => isUnderCharts(picture, pages));
      placeLostPictures(
        plan,
        pages,
        lost.filter(picture => !grounds.includes(picture))
      );
      if (!old.isKept) gatherCharts(plan, pages);
      placeLostPictures(plan, pages, grounds);
      noteScans(plan, scans, layers);
      leaveBlank(plan, blank, NOT_READ);
      if (letters) {
        plan.letters = letters;
        for (const page of letters.doubtful) plan.pages[page]?.reasons.push(UNREADABLE);
      }
    }
    const pictures = first ? picturesIn(plan) : [];
    if (old.isKept) {
      readTextPictures(plan.children);
      plan.children = joinNestedFigures(plan.children);
    }
    if (first && !old.isKept) {
      joinSaidLetters(plan, pages);
      dropBlankTables(plan, pages);
      partTables(plan, pages);
      dropBoxLetters(plan, pages);
      moveFieldsApart(plan, pages);
    }
    if (first) dropMissingPictures(plan, pages);
    if (first && !old.isKept) markPageTitles(plan, pages);
    if (first) freeDataRows(plan, pages);
    normalizePlan(plan, pages);
    // Also what an author tagged: a tree that looks careful can have a wrong head on every page.
    let review = null;
    if (reviewPages && first) {
      onProgress({ step: 'review' });
      if (old.isKept) plan.children = withoutSections(plan.children);
      review = await lookAtPages(plan, pages, reviewPages);
    }
    plan.language = namedLanguage(plan.language) || options.language || DEFAULT_LANGUAGE;
    plan.title ||= options.title || options.fileName?.replace(/\.pdf$/i, '') || 'Dokument';
    const unsaid = first ? sayStruckText(plan, pages) : [];
    if (first) sayMixedLetters(plan, pages);
    if (first) saySpacedLetters(plan, pages);
    if (first) sayRaisedNumbers(plan, pages);
    if (first) sayMisreadZeros(plan, pages);
    if (first && !old.isKept) freeOtherPages(plan, pages);
    onProgress({ step: 'figures' });
    if (old.isKept) findPlaces(plan, pages);
    if (first) findEmptyWords(plan.children);
    const ofAuthor = new Set(figuresWithWords(plan).filter(({ isUnsaid }) => !isUnsaid));
    const withLoss = pagesWithLoss(pictures, plan);
    const withoutWords = await describe(plan, pages, describeFigures);
    sayMaps(withoutWords, plan, pages);
    if (ofAuthor.size || withoutWords.length) {
      const read = wordsByPage(readingView(plan, pages));
      const wordless = withoutWords.filter(({ alt }) => !alt?.trim());
      const besideOf = figure => read.get(pagesOf(figure)[0]) || '';
      sayPrintedValues([...ofAuthor, ...wordless], plan, pages, besideOf);
    }
    tellFieldsApart(plan, pages);
    const placed = placeAnnotations(plan, pages);
    onProgress({ step: 'write' });
    const isFirstArchive = archiveClaim(doc)?.part === '1';
    if (isFirstArchive) plan.children = withoutTableParts(plan.children);
    const reasons = pages.map(({ index }) => new Set(plan.pages[index]?.reasons || []));
    for (const { page, code } of describeAnnotations(doc, pages, placed, plan.language))
      reasons[page].add(code);
    for (const { page } of silentLines(plan, pages)) reasons[page]?.add(SILENT);
    for (const { page } of labelsNotSaid(plan, pages, withoutWords, ofAuthor))
      reasons[page]?.add(SILENT);
    if (!old.isKept) for (const page of pagesWithDoubt(plan, pages)) reasons[page].add(UNSEEN);
    for (const page of unsaid) reasons[page]?.add(UNREADABLE);
    for (const page of [...withLoss, ...looseCharts(plan, pages)])
      reasons[page]?.add('picture-text');
    for (const page of namelessRows(plan, pages)) reasons[page]?.add('unsure-table');
    for (const figure of withoutWords) reasons[pagesOf(figure)[0]]?.add('picture-text');
    const { incomplete, unmarked, ...marks } = writeTags(doc, plan, pages);
    for (const page of incomplete) reasons[page].add(UNREADABLE);
    for (const page of unmarked) reasons[page].add(SILENT);
    withoutProven?.();
    const fonts = await repairFonts(doc, { fontProgram, usage: readFontUsage(doc) });
    writeMetadata(doc, plan, fonts.fixes);
    for (const problem of fonts.problems) {
      // The picture of the page says that these letters are right, whatever their outlines are like.
      if (problem.code === AGAINST && letters?.right.includes(problem.font)) continue;
      for (const page of problem.pages || []) {
        // Odd words, such as names of parts, that a second reading found too.
        if (problem.code === 'badly-recognised' && layers.checked.includes(page)) continue;
        reasons[page]?.add(LOOKS.has(problem.code) ? 'looks-different' : UNREADABLE);
      }
    }
    dropRemains(doc);
    removeUnused(doc);
    const repaired = await doc.save({
      updateFieldAppearances: false,
      useObjectStreams: !isFirstArchive
    });
    if (fonts.fixes.some(({ code }) => code === 'text-of-characters')) {
      await takeFinalLetters(pages, repaired);
    }
    return {
      bytes: repaired,
      plan,
      pages,
      reading: readingView(plan, pages),
      report: {
        refused: null,
        pages: pages.length,
        needsPerson: reasons.flatMap((codes, page) =>
          codes.size ? [{ page: page + 1, reasons: [...codes] }] : []
        ),
        fixes: fonts.fixes,
        problems: fonts.problems,
        marks,
        readFromScan: scans.filter(({ lines }) => lines.length).length,
        old,
        ...(review ? { review } : {}),
        wasProtected: opened.wasProtected
      }
    };
  } catch (error) {
    if (!(error instanceof RepairRefusal)) throw error;
    return { bytes: null, plan: null, report: { refused: error.code, needsPerson: [] } };
  }
}
