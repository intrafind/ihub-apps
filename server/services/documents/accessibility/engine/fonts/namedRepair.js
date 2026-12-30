// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Repairs a simple font whose glyphs have names: Type 1 and CFF.
 *
 * @module services/documents/accessibility/engine/fonts/namedRepair
 */
import { PDFString, PDFHexString } from 'pdf-lib';
import { Cff } from './cff.js';
import { Type1 } from './type1.js';
import { name, numberIn } from './pdfObjects.js';
import { ENCODINGS, isListed, nameOfText, textOfName } from './glyphNames.js';
import { SimpleWidths, TOLERANCE, isSpaceText, isUseful } from './repairContext.js';
import { encodingOf } from './trueTypeRepair.js';
import { isPictureFont, pictureText } from './symbolFonts.js';
import { numbersOf } from './codeReading.js';

const NOTHING = '.notdef';

/** Where a glyph with a name stands, or -1. */
function placeOf(program, glyphName) {
  if (program instanceof Type1) return program.glyphOfName(glyphName);
  if (glyphName === NOTHING) return 0;
  return program.glyphOfName(glyphName) || -1;
}

/** The name a code has inside the program. */
function ownName(program, code) {
  const own =
    program instanceof Type1 ? program.encoding[code] : program.nameOf(program.encoding[code] ?? 0);
  if (own && own !== NOTHING) return { glyphName: own };
  // Readers then take the code for a letter of the usual Windows encoding.
  const usual = ENCODINGS.WinAnsiEncoding[code];
  return usual && placeOf(program, usual) >= 0
    ? { glyphName: usual, isGuess: true }
    : { glyphName: NOTHING };
}

/** The names in the descriptor, or null when it has none. */
function listedNames(descriptor) {
  const value = descriptor.lookup(name('CharSet'));
  if (!(value instanceof PDFString || value instanceof PDFHexString)) return null;
  return value
    .decodeText()
    .split('/')
    .map(each => each.trim())
    .filter(Boolean);
}

/** A list of the glyphs is not needed, but a wrong one is an error. */
export function repairNameList(repair, descriptor, names) {
  const listed = listedNames(descriptor);
  if (!listed) return;
  const real = new Set(names.filter(each => each && each !== NOTHING));
  const said = new Set(listed.filter(each => each !== NOTHING));
  if (real.size === said.size && [...real].every(each => said.has(each))) return;
  descriptor.set(name('CharSet'), PDFString.of([...real].map(each => `/${each}`).join('')));
  repair.fix('list-of-glyphs');
}

function writeEncoding(repair, font, { base, differences }, changed) {
  const names = [...differences];
  for (const [code, glyphName] of changed) names[code] = glyphName;
  const list = [];
  let last = -2;
  names.forEach((glyphName, code) => {
    if (!glyphName) return;
    if (code !== last + 1) list.push(code);
    list.push(name(glyphName));
    last = code;
  });
  const entries = { Type: 'Encoding', Differences: list };
  if (base) entries.BaseEncoding = base;
  font.set(name('Encoding'), repair.context.obj(entries));
}

export function repairNamed(
  repair,
  { font, descriptor, fontName, use, bytes, key, kind, isType1, reader }
) {
  const program = isType1 ? new Type1(bytes) : new Cff(bytes);
  if (program.isCid) throw new Error('A simple font has a program for a composite font');
  const encoding = encodingOf(font);
  const base = ENCODINGS[encoding.base] ?? null;
  if (!base) encoding.base = null;
  const widths = new SimpleWidths(font, descriptor);
  const texts = repair.textsOf(font);
  const byText = new Map();
  const names = [...program.names];
  names.forEach((each, glyph) => {
    const text = textOfName(each);
    if (text && !byText.has(text)) byText.set(text, glyph);
  });

  const glyphs = new Map();
  /** What a reader draws for each code, at the width the font had for it. */
  const outlines = [];
  const wanted = new Map();
  const wrongWidths = new Map();
  const renamed = new Map();
  const missing = [];
  let corrected = 0;
  const has = new Set(names);
  const freshName = (code, text) => {
    const wish = [text && nameOfText(text), text && `uni${nameOfText(text)}`, `code${code}`];
    let fresh = wish.find(each => each && !has.has(each) && /^[\w.]+$/.test(each));
    for (let step = 1; !fresh; step += 1) {
      if (!has.has(`code${code}.${step}`)) fresh = `code${code}.${step}`;
    }
    has.add(fresh);
    return fresh;
  };

  for (const code of [...use.codes].sort((a, b) => a - b)) {
    const inFile = encoding.differences[code] || (base ? base[code] || NOTHING : null);
    const own = inFile ? null : ownName(program, code);
    const glyphName = inFile ?? own.glyphName;
    if (own?.isGuess) renamed.set(code, glyphName);
    let glyph = glyphName === NOTHING ? -1 : placeOf(program, glyphName);
    const isAbsent = glyph < 0;
    const text = textOfName(glyphName);
    // Readers look for another glyph with the same meaning, such as `mu` for `mu1`.
    const other = isAbsent && text ? (byText.get(text) ?? -1) : -1;
    const drawn = isAbsent ? other : glyph;
    const shown = drawn < 0 ? placeOf(program, NOTHING) : drawn;
    const width = widths.of(code) ?? (shown < 0 ? 0 : program.widthOf(shown));
    if (!widths.isStated(code)) widths.add(code, width);
    const add = (from, wish) => {
      const fresh = wish ?? freshName(code, text ?? texts?.textOf(code));
      if (!wish) renamed.set(code, fresh);
      has.add(fresh);
      return program.addGlyph({ from, width, name: fresh });
    };
    if (isAbsent) {
      const isSpace = text ? isSpaceText(text) : !isUseful(texts?.textOf(code));
      const from = shown < 0 || (isSpace && drawn < 0) || program.isBlank(shown) ? null : shown;
      if (drawn < 0 && !isSpace && use.visible.has(code)) missing.push(code);
      const canKeep = glyphName !== NOTHING && !has.has(glyphName);
      glyph = add(from, canKeep ? glyphName : null);
      wanted.set(glyph, width);
    } else {
      const numbers = numbersOf(glyph, glyphName);
      outlines.push({ code, glyph, width: program.widthOf(glyph), numbers });
      const known = wanted.get(glyph);
      const isWrong = Math.abs(program.widthOf(glyph) - width) > TOLERANCE;
      if (isWrong) corrected += 1;
      if (known !== undefined && Math.abs(known - width) > TOLERANCE) glyph = add(glyph, null);
      else {
        if (known === undefined) wanted.set(glyph, width);
        if (isWrong) wrongWidths.set(glyph, width);
      }
    }
    glyphs.set(code, glyph);
  }
  for (const [glyph, width] of wrongWidths) program.setWidth(glyph, width);
  repair.fix('width-of-glyph', corrected);
  if (missing.length) repair.problem('missing-glyph', fontName, use, { font, codes: missing });
  if (renamed.size) {
    writeEncoding(repair, font, encoding, renamed);
    repair.fix('encoding-of-font');
  }

  const isEncoded = !encoding.isGiven;
  const reading = isType1 ? null : reader?.read({ program, shown: outlines, isEncoded });
  repair.repairTexts({
    font,
    fontName,
    use,
    reading,
    about: code => {
      const glyph = glyphs.get(code);
      const glyphName = program.nameOf(glyph);
      return {
        name: isListed(glyphName) && !isPictureFont(fontName) ? glyphName : null,
        *guesses() {
          if (isPictureFont(fontName) || !isListed(glyphName)) {
            yield pictureText(fontName, code, glyphName);
          }
          yield textOfName(encoding.differences[code] || base?.[code]);
          yield textOfName(glyphName);
        },
        isBlank: program.isBlank(glyph),
        width: widths.of(code) ?? widths.added.get(code),
        key: program.outlineKey(glyph),
        glyph,
        program
      };
    }
  });
  if (widths.save(repair.context)) repair.fix('list-of-widths');

  const wantedKind = isType1 ? null : 'Type1C';
  if (program.isChanged) {
    const saved = program.save();
    if (isType1) {
      const [Length1, Length2, Length3] = saved.lengths;
      repair.writeProgram(descriptor, 'FontFile', saved.bytes, { Length1, Length2, Length3 });
    } else repair.writeProgram(descriptor, 'FontFile3', saved, { Subtype: 'Type1C' });
  } else if (!isType1 && (key !== 'FontFile3' || kind !== wantedKind)) {
    repair.writeProgram(descriptor, 'FontFile3', bytes, { Subtype: 'Type1C' });
  }
  repairNameList(repair, descriptor, program.names);
  if (numberIn(descriptor, 'Flags') === null) descriptor.set(name('Flags'), repair.context.obj(4));
}
