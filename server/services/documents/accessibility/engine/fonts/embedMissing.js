// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Puts a font into the file that the file only names.
 *
 * Without it every reader takes a font of its own. The free font has the same
 * widths as the usual one; where the file says another width, the letter is
 * made narrower or gets more room, as readers do it with a font of their own.
 *
 * @module services/documents/accessibility/engine/fonts/embedMissing
 */
import { PDFDict, PDFRef } from 'pdf-lib';
import { Sfnt, isTrueType } from './sfnt.js';
import { latin } from './bytes.js';
import { codeMapOf, dictIn, name, nameIn, numberIn, putStream } from './pdfObjects.js';
import { ENCODINGS, isListed, listedText, nameOfText, textOfName } from './glyphNames.js';
import {
  NONSYMBOLIC,
  SYMBOLIC,
  SimpleWidths,
  TOLERANCE,
  isUseful,
  plainName
} from './repairContext.js';
import { encodingOf } from './trueTypeRepair.js';
import { repairNamed } from './namedRepair.js';
import { readCompositeWidths } from './compositeRepair.js';
import { standardWidthsOf } from './standardWidths.js';
import { readableText, symbolTableOf } from './symbolFonts.js';

const NOTHING = '.notdef';
/** From the Adobe Glyph List. */
const BLANK = 'zerowidthspace';
const FIXED = 1;
const SERIF = 2;
const ITALIC = 64;
const FORCED_BOLD = 1 << 18;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** Has the characters that most fonts lack. */
export const LAST_RESORT = 'DejaVu Sans';
/** Fonts for which a free one with the same widths and nearly the same shapes exists. */
export const HAS_TWIN =
  /^(arial(?!.*(narrow|black|round|unicode))|helvetica(?!.*(neue|cond|light|narrow))|times|courier|calibri|cambria|georgia|opensans|roboto(?!cond|slab|mono)|symbol|zapfdingbats|dejavu|liberation|arimo|tinos|cousine|carlito|caladea|gelasio)/i;

/** Weights a free font does not have: its regular or bold letters stand in for them. */
const OTHER_WEIGHT = /light|thin|hairline|medium|semi|demi|extra|ultra|black|heavy/i;
/** Fonts with nearly the name of a usual one, but other letters. */
const OTHER_DESIGN = /^(arialnova|times(ten|eighteen|europa))/i;

/** Bold strokes are at least this thick. */
const BOLD_STEM = 120;
/** Fonts every reader has in bold. */
const HAS_BOLD_EVERYWHERE = /^(arial|helvetica|times|courier)/i;

/** Characters that look the same, for a font that has only one of them. */
const LOOKS_LIKE = {
  '\u00a0': ' ',
  '\u00ad': '-',
  '\u2010': '-',
  '\u2011': '-',
  '\u2212': '\u2013',
  '\u02c9': '\u00af',
  '\u2215': '\u2044',
  '\u2219': '\u00b7',
  '\u03bc': '\u00b5',
  '\u00b5': '\u03bc',
  '\u2126': '\u03a9',
  '\u03a9': '\u2126',
  '\u2206': '\u0394',
  '\u0394': '\u2206'
};
const JOINED = { ff: '\ufb00', fi: '\ufb01', fl: '\ufb02', ffi: '\ufb03', ffl: '\ufb04' };

export const looksOf = (font, descriptor) => {
  const flags = numberIn(descriptor, 'Flags') ?? 0;
  const text = plainName(nameIn(font, 'BaseFont'));
  return {
    isBold:
      /bold|black|heavy|demi/i.test(text) ||
      Boolean(flags & FORCED_BOLD) ||
      (numberIn(descriptor, 'FontWeight') ?? 0) >= 600,
    isItalic: /italic|oblique/i.test(text) || Boolean(flags & ITALIC),
    isSerif: Boolean(flags & SERIF),
    isFixed: Boolean(flags & FIXED)
  };
};

/** Finds outlines for characters, in the wanted font and then in one that has nearly all. */
export class Source {
  constructor(repair, main) {
    this.repair = repair;
    this.main = main;
  }

  glyphIn(font, text) {
    const codes = [text, LOOKS_LIKE[text], JOINED[text]].filter(Boolean);
    for (const each of codes) {
      const glyph = [...each].length === 1 ? font.unicode?.get(each.codePointAt(0)) : 0;
      if (glyph) return glyph;
    }
    return 0;
  }

  async find(text) {
    const glyph = this.glyphIn(this.main, text);
    if (glyph) return { glyph };
    if (this.other === undefined) {
      const bytes = await this.repair.fontProgram(LAST_RESORT, {});
      this.other = bytes && isTrueType(bytes) ? new Sfnt(bytes) : null;
    }
    const other = this.other ? this.glyphIn(this.other, text) : 0;
    return other ? { glyph: other, font: this.other } : null;
  }
}

/** Squeezes a letter that is too wide, and centres one that is too narrow. */
function placed({ glyph, font }, main, width) {
  const own = (font ?? main).widthOf(glyph);
  const wanted = { glyph, font, width };
  if (width > 0 && own > 0 && width < own - TOLERANCE) wanted.stretch = width / own;
  else if (own > 0 && width > own + TOLERANCE) wanted.shift = (width - own) / 2;
  return wanted;
}

export function subsetName(program, glyphs) {
  let sum = glyphs.reduce((all, { glyph, width }) => (all * 31 + glyph * 7 + width) >>> 0, 17);
  let prefix = '';
  for (let index = 0; index < 6; index += 1) {
    prefix += LETTERS[sum % 26];
    sum = Math.floor(sum / 26) + index * 7919;
  }
  return `${prefix}+${program.postScriptName ?? 'Font'}`;
}

export function newDescriptor(repair, fontName, program, looks, isSymbolic) {
  const view = (tag, at) => {
    const table = program.tables.get(tag);
    if (!table || at + 1 >= table.length) return 0;
    const value = (table[at] << 8) | table[at + 1];
    return Math.round(((value > 0x7fff ? value - 0x10000 : value) * 1000) / program.unitsPerEm);
  };
  const flags =
    (looks.isFixed ? FIXED : 0) |
    (looks.isSerif ? SERIF : 0) |
    (looks.isItalic ? ITALIC : 0) |
    (isSymbolic ? SYMBOLIC : NONSYMBOLIC);
  const ascent = view('hhea', 4);
  return repair.context.obj({
    Type: 'FontDescriptor',
    FontName: fontName,
    Flags: flags,
    FontBBox: [36, 38, 40, 42].map(at => view('head', at)),
    ItalicAngle: looks.isItalic ? -12 : 0,
    Ascent: ascent,
    Descent: view('hhea', 6),
    CapHeight: view('OS/2', 88) || Math.round(ascent * 0.8),
    StemV: looks.isBold ? 140 : 80
  });
}

/** The fonts a form writes new text with: everything a person can type has to be in them. */
function formFonts(repair) {
  if (!repair.forForms) {
    const form = dictIn(repair.doc.catalog, 'AcroForm');
    const fonts = dictIn(dictIn(form, 'DR'), 'Font');
    repair.forForms = new Set();
    for (const [, value] of fonts?.entries() ?? []) {
      if (value instanceof PDFRef) repair.forForms.add(value.tag);
    }
  }
  return repair.forForms;
}

export async function programFor(repair, font, descriptor) {
  const fontName = plainName(nameIn(font, 'BaseFont'));
  const looks = looksOf(font, descriptor);
  const bytes = await repair.fontProgram(fontName, looks);
  return bytes ? { bytes, looks, fontName } : null;
}

/** @returns {Promise<boolean>} Whether the font is in the file now. */
export async function embedSimple(repair, { font, tag, fontName, use }) {
  const old = dictIn(font, 'FontDescriptor');
  const found = await programFor(repair, font, old);
  if (!found) return false;
  const { bytes, looks } = found;
  const encoding = encodingOf(font);
  if (!isTrueType(bytes)) {
    embedNamed(repair, { font, fontName, use, bytes, old });
    return true;
  }
  const isTrueTypeFont = nameIn(font, 'Subtype') === 'TrueType';
  const base =
    ENCODINGS[encoding.base] ??
    ENCODINGS[isTrueTypeFont && !encoding.isDict ? 'WinAnsiEncoding' : 'StandardEncoding'];
  const table = symbolTableOf(fontName);
  const texts = repair.textsOf(font);
  const nameOf = code => encoding.differences[code] || base[code] || null;
  const textOf = code => {
    const said = texts?.textOf(code);
    return (
      (table && !encoding.differences[code] ? table.get(code) : textOfName(nameOf(code))) ??
      (isUseful(said) ? said : null)
    );
  };
  const codes = new Set(use.codes);
  if (formFonts(repair).has(tag) && !table) {
    for (let code = 32; code < 256; code += 1) if (nameOf(code)) codes.add(code);
  }
  const main = new Sfnt(bytes);
  const source = new Source(repair, main);
  const widths = new SimpleWidths(font, old);
  const standard = widths.list ? null : standardWidthsOf(fontName);
  const wanted = [];
  const glyphs = new Map();
  const names = new Map();
  const missing = [];
  for (const code of [...codes].sort((a, b) => a - b)) {
    const text = textOf(code);
    const place = text ? await source.find(text) : null;
    if (!place && use.visible.has(code) && text && !/^\s+$/.test(text)) missing.push(code);
    const width =
      widths.of(code) ??
      standard?.of(nameOf(code)) ??
      (place ? Math.round((place.font ?? main).widthOf(place.glyph)) : 0);
    // The letters behind this sign move in Chrome, to where the other readers had them before.
    if (standard?.isDisputed(text) && use.visible.has(code)) {
      repair.problem('font-width', fontName, use);
    }
    if (!widths.isStated(code)) widths.add(code, width);
    wanted.push(place ? placed(place, main, width) : { glyph: null, width });
    glyphs.set(code, wanted.length);
    // A code that shows nothing gets a sign that shows nothing: no text may use `.notdef`.
    const isNothing = nameOf(code) === NOTHING && !place;
    names.set(code, isNothing ? BLANK : (nameOf(code) ?? (text ? nameOfText(text) : null)));
  }
  if (missing.length) repair.problem('missing-glyph', fontName, use, { font, codes: missing });
  const program = main.subset(wanted);

  // Codes find their glyphs by names, as a form needs it, unless two codes want the same name.
  const byCharacter = new Map();
  let isNamed = !table;
  for (const [code, glyph] of glyphs) {
    const text = isListed(names.get(code) ?? '') ? listedText(names.get(code)) : null;
    const character = text?.codePointAt(0);
    if (!text || text.length > 1 || byCharacter.has(character)) isNamed = false;
    else byCharacter.set(character, glyph);
  }
  const newName = subsetName(main, wanted);
  const descriptor = newDescriptor(repair, newName, main, looks, !isNamed);
  if (isNamed) {
    program.setMappings([{ platform: 3, encoding: 1, map: byCharacter }]);
    const usual = ENCODINGS.WinAnsiEncoding;
    const list = [];
    for (const [code, glyphName] of names) {
      if (usual[code] !== glyphName) list.push(code, name(glyphName));
    }
    font.set(
      name('Encoding'),
      list.length
        ? repair.context.obj({
            Type: 'Encoding',
            BaseEncoding: 'WinAnsiEncoding',
            Differences: list
          })
        : name('WinAnsiEncoding')
    );
  } else {
    const high = new Map([...glyphs].map(([code, glyph]) => [0xf000 + code, glyph]));
    program.setMappings([
      { platform: 1, encoding: 0, map: glyphs },
      { platform: 3, encoding: 0, map: high }
    ]);
    font.delete(name('Encoding'));
  }
  repair.repairTexts({
    font,
    fontName,
    use: { ...use, codes },
    about: code => ({
      name: isNamed ? names.get(code) : null,
      guesses: () => [textOf(code)],
      isBlank: program.isBlank(glyphs.get(code)),
      width: widths.of(code) ?? 0
    })
  });
  widths.save(repair.context);
  const saved = program.save();
  repair.writeProgram(descriptor, 'FontFile2', saved, { Length1: saved.length });
  font.set(name('FontDescriptor'), repair.context.register(descriptor));
  font.set(name('Subtype'), name('TrueType'));
  font.set(name('BaseFont'), name(newName));
  report(repair, fontName, use, { looks, old });
  return true;
}

/**
 * The name, the weight or a flag asks for bold, but the thickness of the strokes does not. Readers
 * that go by the thickness drew the text light until now, so a person should look at it.
 */
const isNewlyBold = (fontName, looks, descriptor) =>
  looks.isBold &&
  !HAS_BOLD_EVERYWHERE.test(fontName) &&
  (numberIn(descriptor, 'StemV') ?? 0) < BOLD_STEM;

function report(repair, fontName, use, { looks, old } = {}) {
  repair.fix('font-embedded');
  const plain = fontName.replace(/[\s,_-]/g, '');
  if (!HAS_TWIN.test(plain) || OTHER_DESIGN.test(plain)) {
    repair.problem('font-replaced', fontName, use);
  } else if (OTHER_WEIGHT.test(plain) || (looks && isNewlyBold(fontName, looks, old))) {
    repair.problem('font-weight', fontName, use);
  }
}

/** Symbol and ZapfDingbats, whose free versions are Type 1 fonts. */
function embedNamed(repair, { font, fontName, use, bytes, old }) {
  const isSymbol = !/dingbat/i.test(fontName);
  const descriptor =
    (old && repair.ownDict(font, 'FontDescriptor')) ??
    repair.context.obj({
      Type: 'FontDescriptor',
      FontName: nameIn(font, 'BaseFont') ?? fontName,
      Flags: SYMBOLIC,
      FontBBox: isSymbol ? [-180, -293, 1090, 1010] : [-1, -143, 981, 820],
      ItalicAngle: 0,
      Ascent: isSymbol ? 1010 : 820,
      Descent: isSymbol ? -293 : -143,
      CapHeight: 700,
      StemV: 85
    });
  if (!old) font.set(name('FontDescriptor'), repair.context.register(descriptor));
  descriptor.delete(name('CharSet'));
  font.set(name('Subtype'), name('Type1'));
  // These two have their own encoding. Readers do not listen to another base.
  const { differences } = encodingOf(font);
  const own = ENCODINGS[isSymbol ? 'SymbolEncoding' : 'ZapfDingbatsEncoding'];
  const list = [];
  for (const code of use.codes) {
    const glyphName = differences[code] || own[code];
    if (glyphName) list.push(code, name(glyphName));
  }
  font.set(name('Encoding'), repair.context.obj({ Type: 'Encoding', Differences: list }));
  repairNamed(repair, {
    font,
    descriptor,
    fontName,
    use,
    bytes,
    key: null,
    kind: null,
    isType1: latin(bytes, 0, 2) === '%!' || bytes[0] === 0x80,
    isNew: true
  });
  report(repair, fontName, use);
}

/** @returns {Promise<boolean>} Whether the font is in the file now. */
export async function embedComposite(repair, { font, fontName, use }) {
  const map = codeMapOf(font.get(name('Encoding')), repair.context);
  const descendant = repair.ownDescendant(font);
  if (!map.isKnown || !(descendant instanceof PDFDict)) return false;
  const old = dictIn(descendant, 'FontDescriptor');
  const texts = repair.textsOf(font);
  // The codes are numbers of glyphs in a font nobody has here. Only their texts say what they are.
  const known = new Map();
  for (const code of use.codes) {
    const said = texts?.textOf(code);
    const text = readableText(said ?? '', fontName) ?? said;
    if (isUseful(text)) known.set(code, text);
    else if (use.visible.has(code)) return false;
  }
  const found = await programFor(repair, descendant, old);
  // The free picture fonts have another format. Their signs come from the font that has nearly all.
  if (found && !isTrueType(found.bytes)) {
    found.bytes = await repair.fontProgram(LAST_RESORT, {});
  }
  if (!found?.bytes || !isTrueType(found.bytes)) return false;
  const main = new Sfnt(found.bytes);
  const source = new Source(repair, main);
  const widths = readCompositeWidths(descendant);
  const wanted = [];
  const places = new Map();
  const missing = [];
  for (const [code, text] of known) {
    const cid = map.cidOf(code) ?? 0;
    if (places.has(cid)) continue;
    const place = await source.find(text);
    if (!place && !/^\s+$/.test(text)) missing.push(code);
    const width = widths.of(cid);
    wanted.push(place ? placed(place, main, width) : { glyph: null, width });
    places.set(cid, wanted.length);
  }
  if (missing.length) repair.problem('missing-glyph', fontName, use, { font, codes: missing });
  const program = main.subset(wanted);
  const newName = subsetName(main, wanted);
  const descriptor = newDescriptor(repair, newName, main, found.looks, true);
  const saved = program.save();
  repair.writeProgram(descriptor, 'FontFile2', saved, { Length1: saved.length });
  const numbers = new Uint8Array((Math.max(0, ...places.keys()) + 1) * 2);
  for (const [cid, glyph] of places) numbers.set([glyph >> 8, glyph & 255], cid * 2);
  putStream(repair.doc, descendant, 'CIDToGIDMap', numbers);
  descendant.set(name('Subtype'), name('CIDFontType2'));
  descendant.set(name('FontDescriptor'), repair.context.register(descriptor));
  descendant.set(name('BaseFont'), name(newName));
  font.set(name('BaseFont'), name(newName));
  report(repair, fontName, use, { looks: found.looks, old });
  return true;
}
