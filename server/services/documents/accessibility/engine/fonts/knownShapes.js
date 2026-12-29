// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Learns what an outline means from the fonts of a file that say so.
 *
 * Programs that make a PDF out of several ones leave the same font in it many
 * times, with and without a list of its texts. The same outline in a font of
 * the same name is the same character.
 *
 * @module services/documents/accessibility/engine/fonts/knownShapes
 */
import { refOf } from '../fontUsage.js';
import { arrayIn, codeMapOf, dictIn, name, nameIn, numberIn } from './pdfObjects.js';
import { NONSYMBOLIC, plainName, programIn } from './repairContext.js';
import { Sfnt, cffIn, isTrueType } from './sfnt.js';
import { Cff } from './cff.js';
import { openComposite } from './compositeRepair.js';
import { encodingOf, shownGlyphs } from './trueTypeRepair.js';
import { ENCODINGS, textOfName } from './glyphNames.js';

function readerOf(repair, font) {
  const texts = repair.textsOf(font);
  if (nameIn(font, 'Subtype') === 'Type0') {
    const descendant = arrayIn(font, 'DescendantFonts')?.lookup(0);
    const embedded = programIn(dictIn(descendant, 'FontDescriptor'));
    const map = codeMapOf(font.get(name('Encoding')), repair.context);
    if (!embedded || !texts || !map.isKnown) return null;
    const { program, glyphOf } = openComposite(descendant, embedded.bytes);
    return {
      program,
      glyphOf: code => glyphOf(map.cidOf(code) ?? 0),
      textOf: code => texts.textOf(code)
    };
  }
  const descriptor = dictIn(font, 'FontDescriptor');
  const embedded = programIn(descriptor);
  if (!embedded) return null;
  const encoding = encodingOf(font);
  const nameOf = code => encoding.differences[code] || ENCODINGS[encoding.base]?.[code];
  const textOf = code => texts?.textOf(code) ?? textOfName(nameOf(code));
  if (isTrueType(embedded.bytes)) {
    const program = new Sfnt(embedded.bytes);
    const flags = numberIn(descriptor, 'Flags') ?? NONSYMBOLIC;
    return { program, textOf, glyphOf: shownGlyphs(program, { flags, encoding, texts }) };
  }
  if (embedded.key === 'FontFile') return null;
  const program = new Cff(cffIn(embedded.bytes) ?? embedded.bytes);
  const glyphOf = code => {
    const glyphName = nameOf(code);
    return glyphName ? program.glyphOfName(glyphName) : (program.encoding?.[code] ?? 0);
  };
  return { program, glyphOf, textOf };
}

export function learnShapes(repair, usage) {
  for (const [tag, use] of usage) {
    const font = repair.context.lookup(refOf(tag));
    try {
      const reader = readerOf(repair, font);
      if (!reader) continue;
      const fontName = plainName(nameIn(font, 'BaseFont'));
      for (const code of use.codes) {
        const glyph = reader.glyphOf(code);
        if (glyph <= 0 || glyph >= reader.program.count || reader.program.isBlank(glyph)) continue;
        repair.learnShape(fontName, reader.program.outlineKey(glyph), reader.textOf(code));
      }
    } catch {
      // A font nobody can read teaches nothing.
    }
  }
}
