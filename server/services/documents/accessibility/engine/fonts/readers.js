// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds a way to read the outlines of a font that does not say what its codes
 * mean: a free font of the same design where there is one, and others that at
 * least have the same letters.
 *
 * @module services/documents/accessibility/engine/fonts/readers
 */
import { CodeReading } from './codeReading.js';
import { HAS_TWIN, LAST_RESORT, looksOf } from './embedMissing.js';
import { Judge, PICTURE_COSTS } from './likeness.js';
import { Sfnt, isTrueType } from './sfnt.js';
import { PictureReading, symbolTableOf } from './symbolFonts.js';
import { Twin } from './twinShapes.js';
import { dictIn, nameIn } from './pdfObjects.js';
import { encodingOf } from './trueTypeRepair.js';
import { isPrivate, isUseful } from './repairContext.js';
import { textOfName } from './glyphNames.js';

/** Designs a font may have under a name that does not say it, such as `F1`. */
const USUAL_FONTS = ['Arial', 'Times New Roman', 'Calibri', 'Cambria', 'Courier New'];
/** A font has a design when nearly all of its glyphs have a twin there. */
const FEWEST_TWINS = 8;
const TWIN_SHARE = 0.8;

/** Names of fonts that a free one can stand in for letter by letter. */
const isKnownDesign = fontName => HAS_TWIN.test(fontName.replace(/[\s,_-]/g, ''));

/** Whether nothing in the file says what most codes of the font mean. */
function isSilent(repair, font, use) {
  const texts = repair.textsOf(font);
  if (texts && !texts.isName) {
    let said = 0;
    for (const code of use.codes) {
      const text = texts.textOf(code);
      if (isUseful(text) && !isPrivate(text)) said += 1;
    }
    return !said;
  }
  if (nameIn(font, 'Subtype') === 'Type0') return true;
  const { isGiven, differences } = encodingOf(font);
  return (
    !isGiven || [...use.codes].some(code => differences[code] && !textOfName(differences[code]))
  );
}

/** A free font, read once for each look. */
async function twinOf(repair, fontName, looks) {
  repair.twins ??= new Map();
  const key = `${fontName} ${JSON.stringify(looks)}`;
  if (!repair.twins.has(key)) {
    const bytes = await repair.fontProgram(fontName, looks);
    const twin = bytes ? new Twin(bytes) : null;
    if (twin?.font) twin.judge = new Judge(twin.font);
    repair.twins.set(key, twin);
  }
  return repair.twins.get(key);
}

/** The design of a font by its outlines, when the name does not tell it. */
function designOf(twins, { program, shown }) {
  if (shown.length < FEWEST_TWINS) return null;
  const most = Math.floor(shown.length * (1 - TWIN_SHARE));
  return (
    twins.find(twin => {
      let without = 0;
      return shown.every(({ glyph, width }) => {
        if (!twin.textOf(program, glyph, width)) without += 1;
        return without <= most;
      });
    }) ?? null
  );
}

/**
 * @param {import('./repairContext.js').RepairContext} repair
 * @param {{ font: import('pdf-lib').PDFDict, dict: import('pdf-lib').PDFDict, fontName: string,
 *   use: { codes: Set<number> } }} work - `dict` is the one with the descriptor.
 * @returns {Promise<{ read: (shown: Object) => { textOf: (code: number) => string|null,
 *   isUnsure: boolean } }|null>} Null when nothing is to be read or tested.
 */
export async function readerFor(repair, { font, dict, fontName, use }) {
  const isUnsaid = isSilent(repair, font, use);
  const looks = looksOf(dict, dictIn(dict, 'FontDescriptor'));
  const table = symbolTableOf(fontName);
  // What the pictures of such a font show, no free font can tell well enough to say it is wrong.
  if (table && !isUnsaid) return null;
  if (table) {
    const twin = isKnownDesign(fontName) ? await twinOf(repair, fontName, looks) : null;
    const signs = await repair.fontProgram(LAST_RESORT, {});
    const judge =
      signs && isTrueType(signs)
        ? new Judge(new Sfnt(signs), new Set(table.values()), PICTURE_COSTS)
        : null;
    return { read: work => new PictureReading({ ...work, fontName, twin, judge }) };
  }
  const own = await twinOf(repair, fontName, looks);
  const others = [];
  // The usual fonts know their look by the name. Serifs and the like would only make more copies.
  const { isBold, isItalic } = looks;
  for (const each of USUAL_FONTS) {
    const twin = await twinOf(repair, each, { isBold, isItalic });
    if (twin?.judge && twin !== own) others.push(twin);
  }
  return {
    read: work => {
      const isKnown = isKnownDesign(fontName);
      return new CodeReading({
        ...work,
        runs: use.runs,
        isSilent: isUnsaid,
        twin: isKnown ? own : null,
        judges: [own, ...others.slice(0, 2)].flatMap(each => each?.judge ?? []),
        findTwin: () => (isKnown ? null : designOf(others, work))
      });
    }
  };
}
