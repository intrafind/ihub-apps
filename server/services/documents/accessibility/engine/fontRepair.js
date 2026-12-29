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
import { readFontUsage, refOf } from './fontUsage.js';
import { Cff } from './fonts/cff.js';
import { cffIn, isTrueType } from './fonts/sfnt.js';
import { arrayIn, codeMapOf, dictIn, name, nameIn } from './fonts/pdfObjects.js';
import { RepairContext, plainName, programIn } from './fonts/repairContext.js';
import { learnShapes } from './fonts/knownShapes.js';
import { repairTrueType } from './fonts/trueTypeRepair.js';
import { repairNamed } from './fonts/namedRepair.js';
import { repairComposite } from './fonts/compositeRepair.js';
import { repairType3 } from './fonts/type3Repair.js';
import { HAS_TWIN, embedComposite, embedSimple, programFor } from './fonts/embedMissing.js';
import { Twin } from './fonts/twinShapes.js';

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

/** Names of fonts that a free one can stand in for letter by letter. */
const isKnownDesign = fontName => HAS_TWIN.test(fontName.replace(/[\s,_-]/g, ''));

/** A free font of the same design, for a font that does not say what its letters are. */
async function twinFor(repair, { font, fontName, dict, embedded }) {
  const texts = font.lookup(name('ToUnicode'));
  if (texts || !isTrueType(embedded.bytes) || !isKnownDesign(fontName)) return null;
  const found = await programFor(repair, dict, dictIn(dict, 'FontDescriptor'));
  if (!found) return null;
  repair.twins ??= new Map();
  const key = `${fontName} ${JSON.stringify(found.looks)}`;
  if (!repair.twins.has(key)) repair.twins.set(key, new Twin(found.bytes));
  return repair.twins.get(key);
}

async function repairFont(repair, work) {
  const { font, fontName, use } = work;
  const kind = nameIn(font, 'Subtype');
  if (kind === 'Type3') return repairType3(repair, work);
  if (kind === 'Type0') {
    const descendant = arrayIn(font, 'DescendantFonts')?.lookup(0);
    const embedded = programOf(descendant);
    if (embedded) {
      const twin = await twinFor(repair, { ...work, dict: descendant, embedded });
      return repairComposite(repair, { ...work, embedded, twin });
    }
    if (hasProgram(descendant)) repair.problem('font-damaged', fontName, use);
    if (await embedComposite(repair, work)) {
      return repairComposite(repair, {
        ...work,
        embedded: programOf(arrayIn(font, 'DescendantFonts').lookup(0))
      });
    }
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
    const twin = await twinFor(repair, { ...work, dict: font, embedded });
    return repairSimple(repair, { ...work, twin }, embedded);
  }
  if (hasProgram(font)) repair.problem('font-damaged', fontName, use);
  if (!(await embedSimple(repair, work)) && use.visible.size) {
    repair.problem('font-not-embedded', fontName, use);
  }
  return null;
}

/**
 * @param {import('pdf-lib').PDFDocument} doc - Is changed.
 * @param {Object} options
 * @param {(name: string, looks: { isBold: boolean, isItalic: boolean, isSerif: boolean,
 *   isFixed: boolean }) => Promise<Uint8Array|null>} [options.fontProgram] - A free font for one the
 *   file only names.
 * @param {ReturnType<typeof readFontUsage>} [options.usage] - Read from the file when left out.
 * @returns {Promise<{ fixes: Array<{ code: string, count: number }>, problems: Array<{ code: string,
 *   font: string, pages: number[], count?: number }> }>} Pages count from 0.
 */
export async function repairFonts(doc, { fontProgram = async () => null, usage } = {}) {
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
  return repair.result;
}
