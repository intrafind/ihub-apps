// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Makes the fonts of a PDF pass the rules of PDF/UA-1 (ISO 14289-1, 7.21).
 *
 * The rules want that every reader shows the same glyphs, moves on by the same
 * widths, and can tell the text. The pages keep their look: the tables, the
 * encodings and the widths inside the font programs change, and no drawing
 * instruction. Where the file and the font program disagree about a width, the
 * number in the file counts, because readers move on by it.
 *
 * @module services/documents/accessibility/engine/fontRepair
 */
import { PDFDict } from 'pdf-lib';
import { readFontUsage, refOf, runsOnPages } from './fontUsage.js';
import { Cff } from './fonts/cff.js';
import { cffIn, isTrueType } from './fonts/sfnt.js';
import { arrayIn, codeMapOf, dictIn, name, nameIn } from './fonts/pdfObjects.js';
import { RepairContext, isSpaceText, plainName, programIn } from './fonts/repairContext.js';
import { learnShapes } from './fonts/knownShapes.js';
import { repairTrueType } from './fonts/trueTypeRepair.js';
import { repairNamed } from './fonts/namedRepair.js';
import { repairComposite } from './fonts/compositeRepair.js';
import { repairType3 } from './fonts/type3Repair.js';
import { embedComposite, embedSimple } from './fonts/embedMissing.js';
import { isBadlyRecognised } from './fonts/wordTest.js';
import { readerFor } from './fonts/readers.js';

/** What the bytes really are, whatever the dictionary calls them. */
function formatOf(bytes) {
  if (isTrueType(bytes)) return 'trueType';
  if (cffIn(bytes)) return 'openType';
  if (bytes[0] === 0x80 || (bytes[0] === 37 && bytes[1] === 33)) return 'type1';
  return bytes[0] === 1 ? 'cff' : null;
}

function repairSimple(repair, work, embedded) {
  const { font } = work;
  const format = formatOf(embedded.bytes);
  if (!format) throw new Error('Unknown font program');
  const descriptor = repair.ownDict(font, 'FontDescriptor');
  if (format === 'trueType') {
    repairTrueType(repair, { ...work, ...embedded, descriptor });
    return;
  }
  const bytes = format === 'openType' ? cffIn(embedded.bytes) : embedded.bytes;
  if (format !== 'type1' && new Cff(bytes).isCid) throw new Error('A program with numbers only');
  repairNamed(repair, { ...work, ...embedded, descriptor, bytes, isType1: format === 'type1' });
  if (nameIn(font, 'Subtype') === 'TrueType') font.set(name('Subtype'), name('Type1'));
}

/** An embedded program, or null when there is none or nothing can read it. */
function programOf(dict) {
  try {
    const embedded = programIn(dictIn(dict, 'FontDescriptor'));
    return embedded && formatOf(embedded.bytes) ? embedded : null;
  } catch {
    return null;
  }
}

const hasProgram = dict =>
  ['FontFile', 'FontFile2', 'FontFile3'].some(key =>
    dictIn(dict, 'FontDescriptor')?.has(name(key))
  );

async function repairFont(repair, work) {
  const { font, fontName, use } = work;
  const kind = nameIn(font, 'Subtype');
  if (kind === 'Type3') return repairType3(repair, work);
  if (kind === 'Type0') {
    const descendant = arrayIn(font, 'DescendantFonts')?.lookup(0);
    const embedded = programOf(descendant);
    if (embedded) {
      const reader = await readerFor(repair, { ...work, dict: descendant });
      return repairComposite(repair, { ...work, embedded, reader });
    }
    const isDamaged = hasProgram(descendant);
    if (await embedComposite(repair, work)) {
      // The letters are those of the file. Only their look is another one now.
      if (isDamaged) repair.problem('font-replaced', fontName, use);
      return repairComposite(repair, {
        ...work,
        embedded: programOf(arrayIn(font, 'DescendantFonts').lookup(0))
      });
    }
    if (isDamaged) repair.problem('font-damaged', fontName, use);
    // Text that nobody sees may come without its font.
    if (use.visible.size) repair.problem('font-not-embedded', fontName, use);
    return repair.repairTexts({
      font,
      fontName,
      use,
      map: codeMapOf(font.get(name('Encoding')), repair.context),
      about: () => ({ guesses: () => [], isBlank: false, width: 1000 })
    });
  }
  const embedded = programOf(font);
  if (embedded) {
    const reader = await readerFor(repair, { ...work, dict: font });
    return repairSimple(repair, { ...work, reader }, embedded);
  }
  const isDamaged = hasProgram(font);
  const isEmbedded = await embedSimple(repair, work);
  if (isDamaged) repair.problem(isEmbedded ? 'font-replaced' : 'font-damaged', fontName, use);
  if (!isEmbedded && use.visible.size) repair.problem('font-not-embedded', fontName, use);
  return null;
}

/** Text that stands behind the picture of a page, from a text recognition that did not read well. */
function findBadRecognition(repair, shown) {
  const pages = new Map();
  for (const [tag, { hidden }] of shown) {
    const texts = repair.finalTexts.get(repair.context.lookup(refOf(tag)));
    for (const [page, runs] of texts ? (hidden ?? []) : []) {
      const words = runs.map(run => run.map(code => texts.get(code) ?? '\ufffd').join(''));
      pages.set(page, `${pages.get(page) ?? ''} ${words.join(' ')}`);
    }
  }
  const bad = [...pages].filter(([, text]) => isBadlyRecognised(text)).map(([page]) => page);
  if (bad.length) repair.problem('badly-recognised', '', { pages: bad });
}

/** From this share of the letters on, a page has a problem even when no word is broken. */
const VISIBLE_SHARE = 0.02;

/** Whether a doubtful character is part of a word or a number, and not a sign that stands alone. */
function isInWord(run, at, textOf) {
  const [before, after] = [textOf(run[at - 1]) ?? '', textOf(run[at + 1]) ?? ''];
  if (/\p{L}\p{M}*$/u.test(before) || (/\p{N}$/u.test(before) && /^\p{N}/u.test(after)))
    return true;
  // A capital behind it can be the first letter after a bullet, a small one hardly.
  return /^\p{Ll}/u.test(after);
}

/**
 * Finds the pages on which characters in doubt matter. A font can be on every page and the character
 * nobody knows on one of them, or be an ornament.
 */
function placeDoubts(repair) {
  const found = [...repair.found.values()].filter(({ doubts }) => doubts);
  const wanted = new Set(found.flatMap(({ doubts }) => doubts.flatMap(({ pages }) => pages)));
  if (!wanted.size) return;
  for (const [page, fonts] of runsOnPages(repair.doc, wanted)) {
    const shown = [...fonts].map(([tag, runs]) => {
      const font = repair.context.lookup(refOf(tag));
      const texts = repair.finalTexts.get(font);
      return { font, runs, textOf: code => texts?.get(code) };
    });
    let letters = 0;
    for (const { runs, textOf } of shown) {
      for (const run of runs) {
        for (const code of run) if (!isSpaceText(textOf(code) ?? '?')) letters += 1;
      }
    }
    for (const { doubts, pages } of found) {
      let doubtful = 0;
      let isBroken = false;
      for (const { font, codes } of doubts) {
        const own = shown.find(each => each.font === font);
        for (const run of own?.runs ?? []) {
          run.forEach((code, at) => {
            if (!codes.has(code)) return;
            doubtful += 1;
            isBroken ||= isInWord(run, at, own.textOf);
          });
        }
      }
      if (isBroken || (doubtful && doubtful >= letters * VISIBLE_SHARE)) pages.add(page);
    }
  }
  for (const [key, { doubts, pages }] of repair.found) {
    if (doubts && !pages.size) repair.found.delete(key);
  }
}

/** `DNK-Erklärung`, `302-4`, `Umwelt- und`: nobody divides a word there at the end of a line. */
const TYPED = /[\p{L}\p{N}]\u00ad(?:[\p{Lu}\p{N}]|\s(?:und|oder|bzw|sowie|bis|and|or)(?!\p{L}))/u;

/**
 * Some programs write each hyphen as the one that only marks where a word may be divided. It is
 * drawn, but nobody hears it: `SRS-302-4` becomes "SRS3024". A font with such words says `-`.
 */
function sayTypedHyphens(repair) {
  const { softHyphens, finalTexts, context, doc } = repair;
  if (!softHyphens.length) return;
  const pages = runsOnPages(doc, new Set(softHyphens.flatMap(({ use }) => [...use.pages])));
  for (const { font, codes, map } of softHyphens) {
    const texts = finalTexts.get(font);
    const isTyped = [...pages.values()].some(fonts =>
      [...fonts].some(
        ([tag, runs]) =>
          context.lookup(refOf(tag)) === font &&
          runs.some(run => TYPED.test(run.map(code => texts.get(code) ?? '\ufffd').join('')))
      )
    );
    if (!isTyped) continue;
    for (const code of codes) texts.set(code, '-');
    repair.fix('text-of-characters', codes.length);
    repair.writeTextsOf({ font, texts, map });
  }
}

/**
 * @param {import('pdf-lib').PDFDocument} doc - Is changed.
 * @param {Object} options
 * @param {(name: string, looks: { isBold: boolean, isItalic: boolean, isSerif: boolean,
 *   isFixed: boolean }) => Promise<Uint8Array|null>} [options.fontProgram] - A free font for one the
 *   file only names.
 * @param {(letters: { texts: Map<PDFDict, Map<number, string>>, doubted: Set<PDFDict>,
 *   corrected: Map<PDFDict, number[]> }) => void} [options.onLetters] - Gets what each code of a font
 *   says now, the fonts with letters nobody is sure of, and the codes that said something else.
 * @param {ReturnType<typeof readFontUsage>} [options.usage] - Read from the file when left out.
 * @returns {Promise<{ fixes: Array<{ code: string, count: number }>, problems: Array<{ code: string,
 *   font: string, pages: number[], count?: number }> }>} Pages count from 0.
 */
export async function repairFonts(doc, { fontProgram = async () => null, usage, onLetters } = {}) {
  const shown = usage ?? readFontUsage(doc);
  const repair = new RepairContext(doc, shown, fontProgram);
  repair.learn = () => learnShapes(repair, shown);
  for (const [tag, use] of shown) {
    const font = doc.context.lookup(refOf(tag));
    if (!(font instanceof PDFDict) || !use.codes.size) continue;
    const fontName =
      plainName(nameIn(font, 'BaseFont') ?? nameIn(font, 'Name')) || nameIn(font, 'Subtype') || tag;
    try {
      await repairFont(repair, { font, tag, fontName, use });
    } catch (error) {
      repair.problem('font-damaged', fontName, use, { reason: error.message });
    }
  }
  sayTypedHyphens(repair);
  placeDoubts(repair);
  findBadRecognition(repair, shown);
  const doubted = new Set(
    [...repair.found.values()].flatMap(({ doubts = [] }) => doubts.map(({ font }) => font))
  );
  onLetters?.({ texts: repair.finalTexts, doubted, corrected: repair.corrected });
  return repair.result;
}
