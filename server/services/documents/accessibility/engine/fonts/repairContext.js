// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What all font repairs share: the counting of fixes and problems, the
 * writing of font programs, and the search for the meaning of a glyph.
 *
 * @module services/documents/accessibility/engine/fonts/repairContext
 */
import { PDFArray, PDFDict, PDFRef, PDFStream } from 'pdf-lib';
import {
  arrayIn,
  bytesOfStream,
  dictIn,
  name,
  nameIn,
  numberIn,
  putStream,
  streamIn
} from './pdfObjects.js';
import { CharacterMap, readCharacterMap, writeTexts } from './characterMaps.js';
import { isListed, listedText } from './glyphNames.js';
import { readableText } from './symbolFonts.js';
import { joinedReader } from './joinedLetters.js';

export const SYMBOLIC = 4;
export const NONSYMBOLIC = 32;
/** Readers call widths the same up to one thousandth. */
export const TOLERANCE = 1;
/** Says "a character stood here that nobody knows". */
export const UNKNOWN = '\ufffd';
const NARROWEST_SPACE = 30;

const FORBIDDEN = /[\u0000\ufeff\ufffe\uffff]/;
const ONLY_CONTROLS = /^[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]+$/;
const LONE_HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** @returns {boolean} Whether a file may say this about a character at all. */
export const isAllowed = text => Boolean(text) && !FORBIDDEN.test(text) && !LONE_HALF.test(text);
/** @returns {boolean} Whether it also tells a reader something. */
export const isUseful = text => isAllowed(text) && !ONLY_CONTROLS.test(text) && text !== UNKNOWN;
export const isPrivate = text => /[\ue000-\uf8ff\udb80-\udbff]/.test(text);

/** Characters that draw nothing. */
export const isSpaceText = text => /^[\s\u00a0\u00ad\u200b-\u200f\u2028-\u202f\u2060]*$/.test(text);

/** @returns {string} A font name without the six letters of a subset. */
export const plainName = text => (text || '').replace(/^[A-Z]{6}\+/, '');

function hashOf(bytes) {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
  return `${bytes.length}:${hash >>> 0}`;
}

const SOFT_HYPHEN = '\u00ad';

/** `fi` and `fl` in one glyph, for which some programs write down only the `f`. */
const LETTERS_IN_ONE = /^(?:f[fijlt]{1,2}|[ct]t|st|tt?[iz]|ch|ck)$/;
/** A glyph so much wider than the letter it says is more than this letter. */
const MUCH_WIDER = 1.3;

/**
 * The letters of a glyph that the font names as several and the file says to be the first of them.
 *
 * @returns {string|null}
 */
function lettersLeftOut(said, glyphName) {
  if (!said || said.length > 2 || !glyphName) return null;
  const listed = isListed(glyphName) ? listedText(glyphName).normalize('NFKC') : null;
  const named = listed ?? glyphName.replace(/_/g, '');
  return LETTERS_IN_ONE.test(named) && named !== said && named.startsWith(said) ? named : null;
}

/**
 * Says whether a code stands among capitals: it draws `F`, and the file says `f`, as in a word set in
 * capitals. No letter is missing then. Such a file says others of its capitals small, too, so that
 * not every neighbour is one.
 */
function isAmongCapitals(code, { texts, runs }) {
  const isCapital = text => /^\p{Lu}$/u.test(text ?? '');
  const isSmall = text => /^\p{Ll}/u.test(text ?? '');
  let capitals = 0;
  let small = 0;
  for (const run of runs) {
    for (const [at, each] of run.entries()) {
      if (each !== code) continue;
      const before = texts.get(run[at - 1]);
      const behind = texts.get(run[at + 1]);
      if (isCapital(behind) || (isCapital(before) && !isSmall(behind))) capitals += 1;
      else if (isSmall(behind)) small += 1;
    }
  }
  return capitals > 2 * small;
}

/** So many letters with two drawings are a second set of them, such as small capitals. */
const SECOND_LETTERS = 3;

/** Says whether a font draws other letters than `f` in two widths, too: no ligature does that. */
function hasSecondLetters(texts, { about, use }) {
  const widths = new Map();
  for (const [code, text] of texts) {
    if (text === 'f' || !/^\p{Ll}$/u.test(text) || !use.visible.has(code)) continue;
    widths.set(text, (widths.get(text) ?? new Set()).add(about(code).width));
  }
  return [...widths.values()].filter(({ size }) => size > 1).length >= SECOND_LETTERS;
}

export class RepairContext {
  constructor(doc, usage, fontProgram) {
    this.doc = doc;
    this.context = doc.context;
    this.usage = usage;
    this.fontProgram = fontProgram;
    this.fixed = new Map();
    this.found = new Map();
    this.written = new Map();
    /** What each font means in the end, by its dictionary: code to text. */
    this.finalTexts = new Map();
    /** Codes that mean something else than the file says, by the dictionary of their font. */
    this.corrected = new Map();
    /** Codes that draw a hyphen and say one that a screen reader passes over. */
    this.softHyphens = [];
    this.#countOwners();
  }

  fix(code, count = 1) {
    if (count) this.fixed.set(code, (this.fixed.get(code) ?? 0) + count);
  }

  /**
   * @param {string} code
   * @param {string} fontName
   * @param {{ pages: Iterable<number> }} use
   * @param {Object} [more]
   * @param {string} [more.reason]
   * @param {PDFDict} [more.font] - With `codes`: only these characters are in doubt, so the pages
   *   without them have no problem.
   * @param {Iterable<number>} [more.codes]
   */
  problem(code, fontName, use, { reason, font, codes } = {}) {
    const key = `${code} ${fontName}`;
    const known = this.found.get(key) ?? {
      code,
      font: fontName,
      pages: new Set(),
      ...(reason ? { reason } : {})
    };
    if (codes) {
      const own = new Set(codes);
      known.count = (known.count ?? 0) + own.size;
      known.doubts = [...(known.doubts ?? []), { font, codes: own, pages: [...use.pages] }];
    } else for (const page of use?.pages ?? []) known.pages.add(page);
    this.found.set(key, known);
  }

  get result() {
    return {
      fixes: [...this.fixed].map(([code, count]) => ({ code, count })),
      problems: [...this.found.values()].map(({ doubts: _doubts, ...problem }) => ({
        ...problem,
        pages: [...problem.pages].sort((a, b) => a - b)
      }))
    };
  }

  /** How many fonts point to a descriptor, to a program or to a part of a composite font. */
  #countOwners() {
    this.owners = new Map();
    const count = value => {
      if (value instanceof PDFRef)
        this.owners.set(value.tag, (this.owners.get(value.tag) ?? 0) + 1);
    };
    for (const [, object] of this.context.enumerateIndirectObjects()) {
      if (!(object instanceof PDFDict)) continue;
      for (const key of ['FontDescriptor', 'FontFile', 'FontFile2', 'FontFile3']) {
        count(object.get(name(key)));
      }
      const parts = object.has(name('DescendantFonts')) ? arrayIn(object, 'DescendantFonts') : null;
      if (parts?.size()) count(parts.get(0));
    }
  }

  /** What the copy points to has one more owner now. */
  #copyOf(dict) {
    for (const key of ['FontDescriptor', 'FontFile', 'FontFile2', 'FontFile3']) {
      const value = dict.get(name(key));
      if (value instanceof PDFRef)
        this.owners.set(value.tag, (this.owners.get(value.tag) ?? 0) + 1);
    }
    return dict.clone(this.context);
  }

  /** The dictionary under a key, as one that belongs to this font alone and may change. */
  ownDict(dict, key) {
    const value = dict.get(name(key));
    const found = dictIn(dict, key);
    if (!found || !(value instanceof PDFRef) || (this.owners.get(value.tag) ?? 0) < 2) return found;
    this.owners.set(value.tag, this.owners.get(value.tag) - 1);
    const copy = this.#copyOf(found);
    dict.set(name(key), this.context.register(copy));
    return copy;
  }

  /** The font inside a composite font, as one that belongs to it alone. */
  ownDescendant(font) {
    const list = arrayIn(font, 'DescendantFonts');
    const value = list?.get(0);
    const found = list?.lookup(0);
    if (!(found instanceof PDFDict)) return null;
    if (!(value instanceof PDFRef) || (this.owners.get(value.tag) ?? 0) < 2) return found;
    this.owners.set(value.tag, this.owners.get(value.tag) - 1);
    const copy = this.#copyOf(found);
    const parts = PDFArray.withContext(this.context);
    parts.push(this.context.register(copy));
    font.set(name('DescendantFonts'), parts);
    return copy;
  }

  /** Puts a changed program in the place of the old one. */
  writeProgram(descriptor, key, bytes, entries = {}) {
    for (const each of ['FontFile', 'FontFile2', 'FontFile3']) {
      const old = descriptor.get(name(each));
      descriptor.delete(name(each));
      if (!(old instanceof PDFRef)) continue;
      const left = (this.owners.get(old.tag) ?? 1) - 1;
      this.owners.set(old.tag, left);
      if (left <= 0) this.context.delete(old);
    }
    const hash = `${key} ${hashOf(bytes)}`;
    if (!this.written.has(hash))
      this.written.set(hash, putStream(this.doc, descriptor, key, bytes, entries));
    const ref = this.written.get(hash);
    descriptor.set(name(key), ref);
    this.owners.set(ref.tag, (this.owners.get(ref.tag) ?? 0) + 1);
  }

  /** @returns {CharacterMap|null} What the file says about the text of a font. */
  textsOf(font) {
    const value = font.lookup(name('ToUnicode'));
    if (value instanceof PDFStream) {
      try {
        return readCharacterMap(bytesOfStream(value));
      } catch {
        return null;
      }
    }
    if (/^Identity/.test(nameIn(font, 'ToUnicode') ?? '')) {
      const map = new CharacterMap();
      map.textOf = code => String.fromCharCode(code & 0xffff);
      map.isName = true;
      return map;
    }
    return null;
  }

  /**
   * Decides what each code means and writes it down where the file does not say it yet.
   *
   * @param {Object} work
   * @param {(code: number) => { name?: string|null, guesses: () => Iterable<string|null>,
   *   isBlank: boolean, width: number, key?: string, program?: Object, glyph?: number }} work.about - `name` is the glyph name a
   *   reader sees in the font. `guesses` are texts the font gives a reason for, best one first.
   * @param {{ textOf: (code: number) => string|null, isUnsure: boolean }} [work.reading] - Reads the
   *   outlines, for codes without any other reason.
   * @param {CharacterMap} [work.map] - The codes of a composite font.
   */
  repairTexts({ font, fontName, use, about, map = null, reading = null }) {
    const existing = this.textsOf(font);
    const texts = new Map();
    let isWrong = false;
    const unknown = [];
    const read = [];
    const stated = new Map();
    let named = 0;
    for (const code of use.codes) {
      const said = existing?.textOf(code);
      const { name: glyphName, guesses, isBlank, width, key } = about(code);
      const listed = glyphName && isListed(glyphName) ? listedText(glyphName) : null;
      const now = said ?? listed;
      stated.set(code, now);
      let text = isUseful(now) && !isPrivate(now) ? now : null;
      if (!text && isUseful(now)) text = readableText(now, fontName);
      text = lettersLeftOut(text, glyphName) ?? text;
      for (const guess of text ? [] : guesses()) {
        if (isUseful(guess) && !isPrivate(guess)) text = guess;
        if (text) break;
      }
      if (!text && key) text = this.textByShape(fontName, key);
      if (!text && !isBlank && reading) {
        text = reading.textOf(code) || null;
        if (text) read.push(code);
      }
      if (!text && isBlank) text = width < NARROWEST_SPACE ? '\u200b' : ' ';
      if (!text) {
        // A private character is all the file says. It stays, and a person has to look at it.
        text = isAllowed(now) ? now : UNKNOWN;
        if (use.visible.has(code)) unknown.push(code);
      }
      if (text !== now) {
        isWrong = true;
        named += 1;
      }
      texts.set(code, text);
    }
    const readJoined = unknown.length ? joinedReader({ texts, about, runs: use.runs }) : null;
    for (const code of [...unknown]) {
      const text = readJoined(code);
      if (!text) continue;
      texts.set(code, text);
      unknown.splice(unknown.indexOf(code), 1);
      read.push(code);
      isWrong = true;
      named += 1;
    }
    for (const code of this.#halfSaid({ texts, about, use })) {
      if (isAmongCapitals(code, { texts, runs: use.runs })) continue;
      const text = joinedReader({ texts, about, runs: use.runs })(code);
      if (text?.startsWith(texts.get(code))) {
        texts.set(code, text);
        read.push(code);
        isWrong = true;
        named += 1;
      } else if (!hasSecondLetters(texts, { about, use })) unknown.push(code);
    }
    const verdict = reading?.verdictOn?.(code => texts.get(code));
    if (verdict) {
      const isMap = Boolean(existing) && !existing.isName;
      // A list of texts was made on purpose. A person decides about it, not the outlines.
      const letterOf =
        verdict === 'false' && !isMap ? reading.readAgainst(code => texts.get(code)) : null;
      const shown = [...texts.keys()].filter(code => !isSpaceText(texts.get(code)));
      if (!letterOf) this.problem('text-against-outline', fontName, use, { font, codes: shown });
      for (const code of letterOf ? shown : []) {
        const text = texts.get(code);
        const seen = letterOf(code) ?? UNKNOWN;
        if (seen === UNKNOWN && use.visible.has(code)) unknown.push(code);
        if (seen === text) continue;
        texts.set(code, seen);
        isWrong = true;
        named += 1;
        read.push(code);
      }
    }
    const softOnes = [...texts.keys()].filter(
      code => texts.get(code) === SOFT_HYPHEN && use.visible.has(code) && !about(code).isBlank
    );
    if (softOnes.length) this.softHyphens.push({ font, codes: softOnes, map, use });
    this.finalTexts.set(font, texts);
    this.corrected.set(
      font,
      [...texts.keys()].filter(code => texts.get(code) !== stated.get(code))
    );
    if (unknown.length) this.problem('unknown-character', fontName, use, { font, codes: unknown });
    if (reading?.isUnsure) this.problem('unsure-character', fontName, use, { font, codes: read });
    if (!isWrong && !existing?.hasWideRange) return;
    if (isWrong) this.fix('text-of-characters', named);
    this.fix('text-read-by-shape', read.length);
    this.writeTextsOf({ font, texts, map, existing: isWrong ? existing : null });
  }

  /**
   * Codes that say `f` and draw more than it: the font has another glyph for the plain letter, and
   * this one is wider by half a letter.
   */
  #halfSaid({ texts, about, use }) {
    const plain = [...texts].filter(([code, text]) => text === 'f' && use.visible.has(code));
    if (plain.length < 2) return [];
    const widthOf = code => about(code).width || 0;
    const own = plain.reduce(
      (best, [code]) => (widthOf(code) < widthOf(best) ? code : best),
      plain[0][0]
    );
    return plain
      .map(([code]) => code)
      .filter(code => code !== own && widthOf(code) > MUCH_WIDER * widthOf(own));
  }

  /** Writes down what the codes of a font say, with those that the file does not use. */
  writeTextsOf({ font, texts, map, existing = this.textsOf(font) }) {
    if (existing && !existing.isName) {
      for (const [code, text] of existing.texts)
        if (!texts.has(code) && isAllowed(text)) texts.set(code, text);
      for (const { first, last } of existing.textRanges) {
        for (let code = first; code <= last && texts.size < 5000; code += 1) {
          const text = existing.textOf(code);
          if (!texts.has(code) && isAllowed(text)) texts.set(code, text);
        }
      }
    }
    putStream(this.doc, font, 'ToUnicode', writeTexts(texts, map));
  }

  /** What another font of the file with the same name says about the same outline. */
  textByShape(fontName, key) {
    if (!key) return null;
    if (!this.shapes) {
      this.shapes = new Map();
      this.learn?.();
    }
    return this.shapes.get(`${plainName(fontName)} ${key}`) || null;
  }

  /** Remembers outlines whose text the file knows. Two texts for one outline are none. */
  learnShape(fontName, key, text) {
    if (!key || !isUseful(text) || isPrivate(text)) return;
    const place = `${plainName(fontName)} ${key}`;
    if (!this.shapes.has(place)) this.shapes.set(place, text);
    else if (this.shapes.get(place) !== text) this.shapes.set(place, '');
  }
}

/** Width of a code of a simple font: what readers move on by. */
export class SimpleWidths {
  constructor(font, descriptor) {
    this.font = font;
    this.list = arrayIn(font, 'Widths');
    this.first = numberIn(font, 'FirstChar') ?? 0;
    this.missing = numberIn(descriptor, 'MissingWidth') ?? 0;
    this.added = new Map();
  }

  /** @returns {number|null} Null when the file leaves it to the font. */
  of(code) {
    if (!this.list) return null;
    const value = this.list.lookup(code - this.first);
    const isListed = code >= this.first && code < this.first + this.list.size();
    return isListed && value?.asNumber ? value.asNumber() : this.missing;
  }

  /** Whether the check finds the same number as readers do. */
  isStated(code) {
    return Boolean(this.list) && code >= this.first && code < this.first + this.list.size();
  }

  add(code, width) {
    this.added.set(code, width);
  }

  /** Writes the widths the file left open. */
  save(context) {
    if (!this.added.size) return false;
    const codes = [...this.added.keys()];
    if (this.list) {
      for (let index = 0; index < this.list.size(); index += 1) codes.push(this.first + index);
    }
    const first = Math.min(...codes);
    const last = Math.max(...codes);
    const widths = [];
    for (let code = first; code <= last; code += 1)
      widths.push(this.added.get(code) ?? this.of(code) ?? 0);
    this.font.set(name('FirstChar'), context.obj(first));
    this.font.set(name('LastChar'), context.obj(last));
    this.font.set(name('Widths'), context.obj(widths));
    return true;
  }
}

/** Bits of the descriptor that say whether the characters are the usual letters. */
export function setSymbolic(context, descriptor, isSymbolic) {
  const flags = numberIn(descriptor, 'Flags') ?? 0;
  const set = isSymbolic ? (flags | SYMBOLIC) & ~NONSYMBOLIC : (flags | NONSYMBOLIC) & ~SYMBOLIC;
  descriptor.set(name('Flags'), context.obj(set));
}

/** The program of a font and what kind it really is. */
export function programIn(descriptor) {
  for (const key of ['FontFile2', 'FontFile3', 'FontFile']) {
    const stream = streamIn(descriptor, key);
    if (stream)
      return { key, stream, kind: nameIn(stream.dict, 'Subtype'), bytes: bytesOfStream(stream) };
  }
  return null;
}
