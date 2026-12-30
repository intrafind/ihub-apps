// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Repairs a simple TrueType font.
 *
 * Its codes find their glyphs by rules that depend on the encoding, on a flag
 * and on the character tables of the font, and readers fill gaps in different
 * ways. Where these do not fit together, the glyph a reader shows today is
 * looked up for each code, and written down in the one way without gaps: a
 * table from codes to glyphs, and no encoding.
 *
 * @module services/documents/accessibility/engine/fonts/trueTypeRepair
 */
import { PDFDict, PDFName } from 'pdf-lib';
import { Sfnt } from './sfnt.js';
import { name, nameIn, numberIn } from './pdfObjects.js';
import { ENCODINGS, isListed, listedText, macCodeOf, textOfName } from './glyphNames.js';
import {
  NONSYMBOLIC,
  SYMBOLIC,
  SimpleWidths,
  TOLERANCE,
  isPrivate,
  isSpaceText,
  isUseful,
  setSymbolic
} from './repairContext.js';
import { differencesOf } from '../fontUsage.js';
import { isPictureFont, pictureText } from './symbolFonts.js';
import { numbersOf } from './codeReading.js';

const PREFIXES = [0, 0xf000, 0xf100, 0xf200];
const FOR_ALL = ['WinAnsiEncoding', 'MacRomanEncoding'];

/** What the dictionary of the font says about its codes. */
export function encodingOf(font) {
  const value = font.lookup(name('Encoding'));
  const base = value instanceof PDFName ? value.decodeText() : nameIn(value, 'BaseEncoding');
  return {
    isGiven: value instanceof PDFName || value instanceof PDFDict,
    isDict: value instanceof PDFDict,
    base,
    differences: value instanceof PDFDict ? differencesOf(value) : []
  };
}

const firstCode = text => text?.codePointAt(0) ?? -1;

/** The glyph a reader shows for each code, by the rules pdfium follows. */
export function shownGlyphs(program, { flags, encoding, texts }) {
  const isSymbolic = Boolean(flags & SYMBOLIC);
  const isNonsymbolic = Boolean(flags & NONSYMBOLIC);
  const unicode = program.mapping(3, 1)?.map;
  const symbol = program.mapping(3, 0)?.map;
  const mac = program.mapping(1, 0)?.map;
  let { base } = encoding;
  if (base === 'MacExpertEncoding') base = 'WinAnsiEncoding';
  if (!ENCODINGS[base]) base = null;
  if (!base && encoding.isDict) base = 'StandardEncoding';
  if (isSymbolic && FOR_ALL.includes(base) && program.mappings.length) {
    const hasWindows = program.mappings.some(({ platform }) => platform === 0 || platform === 3);
    const hasMac = program.mappings.some(({ platform }) => platform === 1);
    if (base === 'WinAnsiEncoding' && !hasWindows) base = hasMac ? 'MacRomanEncoding' : null;
    else if (base === 'MacRomanEncoding' && !hasMac) base = hasWindows ? 'WinAnsiEncoding' : null;
  }
  const inSymbol = code => {
    for (const prefix of PREFIXES) if (symbol?.get(prefix + code)) return symbol.get(prefix + code);
    return 0;
  };
  const usesNames = (FOR_ALL.includes(base) && !encoding.differences.length) || isNonsymbolic;
  if (usesNames) {
    const order = isNonsymbolic ? [mac, symbol] : [symbol, mac];
    const table = unicode ?? order.find(Boolean);
    const any = table ?? program.mappings[0]?.map;
    const direct = code => (table && table === symbol ? inSymbol(code) : (any?.get(code) ?? 0));
    return code => {
      const glyphName = encoding.differences[code] || (base && ENCODINGS[base][code]) || null;
      if (!glyphName) return direct(code);
      let glyph = 0;
      const text = listedText(glyphName) ?? textOfName(glyphName);
      if (table && table === symbol) glyph = inSymbol(code);
      else if (table && table === unicode) glyph = unicode.get(firstCode(text)) ?? 0;
      else if (table) glyph = mac.get(macCodeOf(glyphName)) ?? 0;
      if (glyph) return glyph;
      if (glyphName === '.notdef') return direct(32);
      glyph = program.glyphOfName(glyphName);
      if (!glyph && texts) glyph = any?.get(firstCode(texts.textOf(code))) ?? 0;
      return glyph;
    };
  }
  const codes = Array.from({ length: 256 }, (_, code) => code);
  if (symbol && codes.some(inSymbol)) return inSymbol;
  if (mac && codes.some(code => mac.get(code))) return code => mac.get(code) ?? 0;
  const other = program.unicode;
  if (other && codes.some(code => other.get(code))) return code => other.get(code) ?? 0;
  return code => code;
}

/** The glyph the check finds for a code, and the name it has for it. */
function checkedGlyphs(program, { isSymbolic, encoding }) {
  const unicode = program.mapping(3, 1)?.map;
  const symbol = program.mapping(3, 0)?.map;
  const mac = program.mapping(1, 0)?.map;
  if (!isSymbolic && encoding.isGiven) {
    const standard = ENCODINGS.StandardEncoding;
    const base = ENCODINGS[encoding.base] ?? standard;
    return code => {
      let glyphName = encoding.differences[code] || base[code] || '.notdef';
      if (encoding.isDict && glyphName === '.notdef') glyphName = standard[code] || '.notdef';
      const glyph =
        unicode?.get(firstCode(listedText(glyphName))) ||
        (mac && macCodeOf(glyphName) !== undefined ? mac.get(macCodeOf(glyphName)) : 0) ||
        program.glyphOfName(glyphName);
      return { glyph: glyph || 0, name: glyphName };
    };
  }
  return code => {
    if (symbol) {
      const high = Math.min(...symbol.keys()) & 0xff00;
      return { glyph: symbol.get(high + code) ?? 0, name: null };
    }
    return { glyph: mac?.get(code) ?? 0, name: null };
  };
}

/** Whether the encoding, the flag and the tables of the font may stand together. */
function fits(program, { isSymbolic, isNonsymbolic, encoding }) {
  const tables = program.mappings.length;
  if (isSymbolic === isNonsymbolic) return false;
  if (isSymbolic) return !encoding.isGiven && (tables === 1 || Boolean(program.mapping(3, 0)));
  if (!FOR_ALL.includes(encoding.base)) return false;
  if (program.mapping(3, 0) ? tables < 2 : tables < 1) return false;
  return (
    !encoding.differences.length ||
    (Boolean(program.mapping(3, 1)) && encoding.differences.every(each => !each || isListed(each)))
  );
}

/** A table from each glyph to the first character it stands for, a real one where there is one. */
export function charactersOf(program) {
  program.characters ??= new Map();
  if (!program.characters.size) {
    for (const [code, glyph] of program.unicode ?? []) {
      const text = String.fromCodePoint(code);
      const known = program.characters.get(glyph);
      if (glyph && (!known || (isPrivate(known) && !isPrivate(text)))) {
        program.characters.set(glyph, text);
      }
    }
  }
  return program.characters;
}

export function repairTrueType(repair, { font, descriptor, fontName, use, bytes, key, reader }) {
  const program = new Sfnt(bytes);
  const encoding = encodingOf(font);
  const flags = numberIn(descriptor, 'Flags') ?? NONSYMBOLIC;
  const isSymbolic = Boolean(flags & SYMBOLIC);
  const isNonsymbolic = Boolean(flags & NONSYMBOLIC);
  const texts = repair.textsOf(font);
  const shown = shownGlyphs(program, { flags, encoding, texts });
  const checked = checkedGlyphs(program, { isSymbolic, encoding });
  const widths = new SimpleWidths(font, descriptor);

  const meaning = code => {
    const glyphName = encoding.differences[code] || ENCODINGS[encoding.base]?.[code] || null;
    return glyphName && glyphName !== '.notdef' ? glyphName : null;
  };
  const guessesFor = (code, glyph) =>
    function* guesses() {
      yield pictureText(fontName, code, encoding.differences[code]);
      if (encoding.isGiven && (!isSymbolic || encoding.differences.length)) {
        yield textOfName(meaning(code));
      }
      yield charactersOf(program).get(glyph);
      yield textOfName(program.names[glyph]);
      if (encoding.isGiven) yield textOfName(meaning(code));
    };

  let isFitting = fits(program, { isSymbolic, isNonsymbolic, encoding });
  const glyphs = new Map();
  /** What a reader draws for each code, at the width the font had for it. */
  const drawn = [];
  const wanted = new Map();
  const wrongWidths = new Map();
  let isMoved = false;
  const missing = [];
  let corrected = 0;
  const original = program.count;
  for (const code of [...use.codes].sort((a, b) => a - b)) {
    let glyph = shown(code);
    const said = widths.of(code);
    const width = said ?? program.widthOf(glyph);
    if (!widths.isStated(code)) widths.add(code, width);
    if (glyph <= 0 || glyph >= original) {
      // Nothing is drawn for a space. For anything else readers draw the sign for a missing glyph.
      const text = texts?.textOf(code) ?? [...guessesFor(code, 0)()].find(isUseful);
      const isSpace = !text || isSpaceText(text) || !isUseful(text);
      const isBlank = isSpace || program.isBlank(0);
      if (!isSpace && use.visible.has(code)) missing.push(code);
      glyph = program.addGlyph({ from: isBlank ? null : 0, width });
      isMoved = true;
    } else {
      const numbers = numbersOf(glyph, encoding.differences[code] || program.names[glyph]);
      drawn.push({ code, glyph, width: program.widthOf(glyph), numbers });
      const known = wanted.get(glyph);
      const isWrong = Math.abs(program.widthOf(glyph) - width) > TOLERANCE;
      if (known !== undefined && Math.abs(known - width) > TOLERANCE) {
        glyph = program.addGlyph({ from: glyph, width });
        isMoved = true;
      } else {
        if (known === undefined) wanted.set(glyph, width);
        if (isWrong) wrongWidths.set(glyph, width);
      }
      if (isWrong) corrected += 1;
      const seen = checked(code);
      if (seen.glyph !== glyph || seen.name === '.notdef') isMoved = true;
    }
    glyphs.set(code, glyph);
  }
  for (const [glyph, width] of wrongWidths) program.setWidth(glyph, width);
  repair.fix('width-of-glyph', corrected);
  if (missing.length) repair.problem('missing-glyph', fontName, use, { font, codes: missing });
  if (isMoved) isFitting = false;

  const isEncoded = !encoding.isGiven;
  const reading = reader?.read({ program, shown: drawn, isEncoded });
  repair.repairTexts({
    font,
    fontName,
    use,
    reading,
    about: code => {
      const glyph = glyphs.get(code);
      return {
        name: isFitting && !isSymbolic && !isPictureFont(fontName) ? checked(code).name : null,
        guesses: guessesFor(code, glyph),
        isBlank: program.isBlank(glyph),
        width: widths.of(code) ?? widths.added.get(code),
        key: program.outlineKey(glyph),
        glyph,
        program
      };
    }
  });
  if (widths.save(repair.context)) repair.fix('list-of-widths');

  if (!isFitting) {
    const high = new Map();
    const low = new Map();
    for (const [code, glyph] of glyphs) {
      high.set(0xf000 + code, glyph);
      low.set(code, glyph);
    }
    program.setMappings([
      { platform: 1, encoding: 0, map: low },
      { platform: 3, encoding: 0, map: high }
    ]);
    font.delete(name('Encoding'));
    setSymbolic(repair.context, descriptor, true);
    repair.fix('encoding-of-font');
  }
  if (program.changed.size) {
    const saved = program.save();
    repair.writeProgram(descriptor, 'FontFile2', saved, { Length1: saved.length });
  } else if (key !== 'FontFile2') {
    repair.writeProgram(descriptor, 'FontFile2', bytes, { Length1: bytes.length });
  }
  font.set(name('Subtype'), name('TrueType'));
}
