// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds out from the picture of a page what the letters of a font are, when the file says nothing
 * about them or something wrong. Mostly headings are set in such fonts.
 *
 * A font has one number for each of its letters. Where recognition reads a word that has as many
 * letters as the file has numbers there, each number gets a vote for its letter. A letter is sure
 * when several words say the same, so one word that was read wrongly does no harm.
 *
 * @module services/documents/accessibility/engine/wrongLetters
 */
import { PDFArray, PDFDict, PDFDocument } from 'pdf-lib';
import { readPages } from '../../../translation/engine/pdfPages.js';
import { repairFonts } from './fontRepair.js';
import { readFontUsage, refOf } from './fontUsage.js';
import { readCharacterMap, writeTexts } from './fonts/characterMaps.js';
import {
  arrayIn,
  bytesOfStream,
  codeMapOf,
  name,
  nameIn,
  putStream,
  streamIn
} from './fonts/pdfObjects.js';
import { isPrivate, isSpaceText, isUseful, plainName, UNKNOWN } from './fonts/repairContext.js';
import { symbolTableOf } from './fonts/symbolFonts.js';
import { oddWordsOf, pairsOf } from './fonts/wordTest.js';
import { stripsOf } from './outlinedText.js';
import { sideBySide } from './sideBySide.js';
import { alongText } from './textLayer.js';

/** Fonts with fewer letters are bullets and other signs. */
const FEWEST_LETTERS = 3;
/** Letters in a senseless order have a smaller share of the usual pairs. */
const SENSELESS = 0.4;
const FEWEST_PAIRS = 5;
/** `www.town.org`, `GVOBl.` */
const NO_WORD = /\p{L}[.@/]\p{L}|^\P{L}*\p{Lu}\p{L}?\p{Lu}/u;
/** What stands between letters and numbers in any text. */
const PLAIN_SIGN = /[\p{L}\p{N}.,:;!?%€§&/()[\]+\-–—=·•*°²³„“"'’…]/u;
/** From this share on, other signs between the letters say that these are no words. */
const MOST_SIGNS = 0.35;

/** Recognition is so sure of a word that counts, of 100, and of one that is enough alone. */
const SURE = 70;
const SURE_ALONE = 88;
const AGREE = 0.7;
/** One word shows all its letters when it is this long and has as many usual pairs. */
const LONG = 5;
const USUAL = 0.5;
/** So many letters of a word must be known from other words, or one word alone proves nothing. */
const FEWEST_KNOWN = 2;
/** What the file says is right when so many letters are the same, and wrong with so few. */
const RIGHT = 0.8;
const WRONG = 0.5;
const FEWEST_COMPARED = 4;
/** So many pages are read for all fonts. */
const MOST_PAGES = 8;
/** Each number should be seen in so many places. */
const PLACES = 3;
/** The numbers stand in the file as private characters while it is read. */
const PRIVATE = 0xe000;
const MOST_CODES = 6000;
const JOINED = /^(ff|fi|fl|ffi|ffl|ft|tt|ti|tz|ch|ck|ll|th|ij)$/i;

const lettersOf = text => text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
/** Whether a text says something, and not only that there is a letter. */
const isPlain = text => isUseful(text) && !isPrivate(text);
const middleOf = ([l, b, r, t]) => [(l + r) / 2, (b + t) / 2];

/** Whether these are no words: private characters, unknown ones, signs, or letters without sense. */
export function isSenseless(text) {
  const letters = [...text].filter(sign => !isSpaceText(sign));
  const unknown = letters.filter(sign => !isUseful(sign) || isPrivate(sign));
  if (unknown.length >= FEWEST_LETTERS && new Set(unknown).size > 1) return true;
  // Addresses, units and short names of laws have odd pairs too, and a footer says them on each page.
  const tokens = [...new Set(text.split(/\s+/))];
  const words = tokens.filter(token => !NO_WORD.test(token) && lettersOf(token) > 3);
  const { pairs, share } = pairsOf(words.join(' '));
  if (pairs >= FEWEST_PAIRS && share < SENSELESS) return true;
  const signs = letters.filter(sign => !PLAIN_SIGN.test(sign));
  const isMixed = signs.length >= MOST_SIGNS * letters.length && new Set(signs).size > 3;
  return isMixed && oddWordsOf(text).share >= 0.5;
}

/** Of a font, for a look at its words. */
const SAMPLE = 4000;
/** pdfium says it for a hyphen at the end of a line. */
const LINE_HYPHEN = 2;
/** Letters of other scripts are rare here, and mostly numbers that mean something else. */
const OTHER_SCRIPT = /(?![\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}])\p{L}/u;
/** A sign that stands behind no letter: `R‰tsel`, `f¸r`. */
const ODD_SIGN = new RegExp(
  `\\p{L}(?:[‰¸]|(?!${PLAIN_SIGN.source}|[\\p{M}\\s\\u00ad_@#|<>~©®™‑‐‚‘”«»›‹½¼¾¹×−´\\u0060]).)`,
  'u'
);

/**
 * Whether the letters, as they were read, can be wrong. The real check compares the drawings of all
 * letters, which is slow, and it finds something in one file of twenty.
 */
function looksWrong(pages) {
  const samples = new Map();
  for (const { characters } of pages) {
    let last = null;
    for (const { code, hasNoText, isAfterGap, text } of characters) {
      if (text.isInvisible) continue;
      const { font } = text;
      if (!samples.has(font)) {
        samples.set(font, { text: '', isSymbol: Boolean(symbolTableOf(plainName(font?.name))) });
      }
      const own = samples.get(font);
      if (own.isSymbol) continue;
      if (hasNoText || !code) return true;
      const sign = code === LINE_HYPHEN ? '-' : String.fromCodePoint(code);
      if (code > 126 || code < 32) {
        if (OTHER_SCRIPT.test(sign) || !isPlain(sign)) return true;
      }
      if (own.text.length < SAMPLE) {
        own.text += (last && (last !== text || isAfterGap) ? ' ' : '') + sign;
      }
      last = text;
    }
  }
  return [...samples.values()].some(({ text }) => ODD_SIGN.test(text) || isSenseless(text));
}

/** The numbers of a font with two bytes for each that have no letter: pdfium leaves them out. */
function unsaidIn(font) {
  const map = streamIn(font, 'ToUnicode');
  const texts = map && readCharacterMap(bytesOfStream(map));
  return number => number > 0 && !isPlain(texts?.textOf(number) ?? '');
}

/** Whether a list of widths, `[first [w w] first last w]`, has such a number, or there is no list. */
function hasUnsaidWidth(font) {
  const widths = arrayIn(arrayIn(font, 'DescendantFonts')?.lookup(0), 'W');
  const isUnsaid = unsaidIn(font);
  for (let at = 0; at < (widths?.size() ?? 0);) {
    const [start, next] = [widths.lookup(at), widths.lookup(at + 1)];
    const first = Number(start);
    const isList = next instanceof PDFArray;
    const last = isList ? first + next.size() - 1 : Number(next);
    for (let number = first; number <= last; number += 1) if (isUnsaid(number)) return true;
    at += isList ? 2 : 3;
  }
  return !widths;
}

/**
 * Fonts in doubt, after the font repair did what it can: tag → what is known about it. `proven`: the
 * fonts whose own outlines show another letter than the file says, such as an `ä` that it calls `‰`.
 */
async function suspectsIn(doc, usage, fontProgram) {
  let [texts, doubted, corrected] = [new Map(), new Set(), new Map()];
  const onLetters = found => ({ texts, doubted, corrected } = found);
  await repairFonts(doc, { usage, fontProgram, onLetters });
  const suspects = new Map();
  const proven = [];
  let codes = 0;
  for (const [tag, use] of usage) {
    const font = doc.context.lookup(refOf(tag));
    if (!(font instanceof PDFDict) || use.visible.size < FEWEST_LETTERS) continue;
    const fontName = plainName(nameIn(font, 'BaseFont') ?? nameIn(font, 'Name') ?? '');
    if (symbolTableOf(fontName)) continue;
    const said = texts.get(font) ?? new Map();
    const text = use.runs.map(run => run.map(code => said.get(code) ?? UNKNOWN).join('')).join(' ');
    const isKnown = said.size > 0;
    const isOdd = isKnown && isSenseless(text);
    if (!isOdd && !doubted.has(font)) {
      const isLetter = code => use.visible.has(code) && /[\p{L}\p{N}]/u.test(said.get(code));
      if (corrected.get(font)?.some(isLetter)) proven.push({ tag, texts: [...said] });
      continue;
    }
    codes += use.codes.size;
    if (codes > MOST_CODES) break;
    const isComposite = nameIn(font, 'Subtype') === 'Type0';
    const map = isComposite ? codeMapOf(font.get(name('Encoding')), doc.context) : null;
    suspects.set(tag, { font, fontName, use, said, map, isOdd });
  }
  return { suspects, proven };
}

/** Every drawn character of the pages, those of the fonts in doubt with `tag` and `number`. */
async function glyphsIn(doc, suspects) {
  const owners = [];
  for (const [tag, { font, use, map }] of suspects) {
    const texts = new Map();
    for (const code of use.codes) {
      texts.set(code, String.fromCharCode(PRIVATE + owners.length));
      owners.push({ tag, number: code });
    }
    putStream(doc, font, 'ToUnicode', writeTexts(texts, map ?? null));
  }
  const pages = Array.from({ length: doc.getPageCount() }, () => []);
  const withDoubt = new Set([...suspects.values()].flatMap(({ use }) => [...use.pages]));
  const onPage = ({ characters }, index) => {
    const seen = new Set();
    pages[index] = characters.flatMap(({ code, box, text }) => {
      if (text.isInvisible || code <= 32 || code === 160 || !(box[2] > box[0])) return [];
      // A shadow is the same letter once more.
      const place = `${code} ${Math.round(box[0] / 1.5)} ${Math.round(box[1] / 1.5)}`;
      if (seen.has(place)) return [];
      seen.add(place);
      return [{ code, box, ...owners[code - PRIVATE] }];
    });
  };
  const bytes = await doc.save({ updateFieldAppearances: false });
  await readPages(bytes, onPage, { onlyLetters: true, only: withDoubt });
  return pages;
}

/** The pages that show every number a few times, those with the most of them first. */
function choosePages(glyphs) {
  const open = new Map();
  const chosen = [];
  const wanted = glyphs.map(own => own.filter(({ tag }) => tag).map(({ code }) => code));
  const gainOf = codes => {
    const counts = new Map();
    for (const code of codes) counts.set(code, (counts.get(code) ?? 0) + 1);
    let gain = 0;
    for (const [code, count] of counts) gain += Math.min(count, PLACES - (open.get(code) ?? 0));
    return gain;
  };
  while (chosen.length < MOST_PAGES) {
    let best = { gain: 0 };
    wanted.forEach((codes, index) => {
      const gain = chosen.includes(index) ? 0 : gainOf(codes);
      if (gain > best.gain) best = { gain, index };
    });
    if (!best.gain) break;
    chosen.push(best.index);
    for (const code of wanted[best.index]) {
      open.set(code, Math.min(PLACES, (open.get(code) ?? 0) + 1));
    }
  }
  return chosen.sort((a, b) => a - b);
}

/** Boxes seen along the text. */
const turned = (list, turn) =>
  turn ? list.map(own => ({ ...own, box: alongText(own.box, turn) })) : list;

/** The words that were read where such letters stand, each with the glyphs under it. */
function matched(words, glyphs) {
  return words.flatMap(({ text, box, confidence }) => {
    if (!(confidence >= SURE) || !lettersOf(text)) return [];
    const [l, b, r, t] = box;
    const room = 0.2 * (t - b);
    const own = glyphs
      .filter(glyph => {
        const [x, y] = middleOf(glyph.box);
        return x > l - room && x < r + room && y > b - room && y < t + room;
      })
      .sort((x, y) => x.box[0] - y.box[0]);
    if (!own.some(({ tag }) => tag)) return [];
    return [{ signs: [...text.normalize('NFC')], glyphs: own, confidence }];
  });
}

/**
 * Takes the spaces from the glyphs. A font that says nothing does not say either which number is its
 * space: it is the one without which more words have as many letters as were read. It is put into
 * `blanks`.
 */
function withoutBlanks(words, blanks, isBlank) {
  const tags = new Set(words.flatMap(({ glyphs }) => glyphs.flatMap(({ tag }) => tag ?? [])));
  for (const tag of tags) {
    const own = words.filter(({ glyphs }) => glyphs.some(glyph => glyph.tag === tag));
    const fitting = blank =>
      own.filter(
        ({ signs, glyphs }) => glyphs.filter(({ code }) => code !== blank).length === signs.length
      ).length;
    const codes = new Map();
    for (const { glyphs } of own) {
      for (const glyph of glyphs) if (glyph.tag === tag) codes.set(glyph.code, glyph);
    }
    const usual = fitting(null);
    let best = { gain: 0 };
    for (const [code, glyph] of codes) {
      const gain = fitting(code) - usual - (isBlank(glyph) ? 0 : 1);
      if (gain > best.gain) best = { gain, code };
    }
    if (best.code) blanks.add(best.code);
  }
  return words.flatMap(word => {
    const glyphs = word.glyphs.filter(({ code }) => !blanks.has(code));
    return glyphs.some(({ tag }) => tag) ? [{ ...word, glyphs }] : [];
  });
}

/** Whether a word shows its letters without the help of others: each number is always one letter. */
function isProof({ signs, glyphs, confidence }) {
  if (confidence < SURE_ALONE || signs.length < LONG || signs.length !== glyphs.length)
    return false;
  const [letters, codes] = [new Map(), new Map()];
  const isSteady = glyphs.every(({ code }, at) => {
    const letter = signs[at];
    if ((letters.get(code) ?? letter) !== letter || (codes.get(letter) ?? code) !== code)
      return false;
    letters.set(code, letter);
    codes.set(letter, code);
    return true;
  });
  const { pairs, share } = pairsOf(signs.join(''));
  return isSteady && pairs >= LONG - 1 && share >= USUAL;
}

const isSameLetter = (a, b) => a?.toLowerCase() === b?.toLowerCase();

/** What the words say about each number: private character → letter → words and how sure. */
class Votes {
  constructor(words, blanks) {
    this.byCode = new Map();
    this.words = words;
    for (const word of words) {
      if (word.signs.length !== word.glyphs.length) continue;
      // Letters nobody doubts must be the same, or the word belongs somewhere else.
      const isOther = ({ tag, code }, at) =>
        !tag && !isSameLetter(String.fromCodePoint(code), word.signs[at]);
      if (word.glyphs.some(isOther)) continue;
      word.glyphs.forEach(({ tag, code }, at) => tag && this.add(code, word.signs[at], word));
    }
    this.known = new Map([...blanks].map(code => [code, ' ']));
    for (const code of this.byCode.keys()) {
      const best = this.bestOf(code);
      if (best.count >= 2 && best.share >= AGREE) this.known.set(code, best.text);
    }
    this.readLong();
    this.readJoined();
    this.readAlone();
    // Letters that one good word shows. They are said, and a person has to look.
    this.likely = new Map();
    for (const code of this.byCode.keys()) {
      const best = this.bestOf(code);
      if (!this.known.has(code) && best.sure >= SURE_ALONE && best.share >= AGREE) {
        this.likely.set(code, best.text);
      }
    }
  }

  add(code, text, word) {
    if (!this.byCode.has(code)) this.byCode.set(code, new Map());
    const own = this.byCode.get(code);
    if (!own.has(text)) own.set(text, new Set());
    own.get(text).add(word);
  }

  /** Large and small letters can look the same: they are one letter, in its more frequent form. */
  bestOf(code) {
    const groups = new Map();
    let all = 0;
    for (const [text, words] of this.byCode.get(code) ?? []) {
      const key = text.toLowerCase();
      const own = groups.get(key) ?? { count: 0, most: 0, sure: 0 };
      own.count += words.size;
      if (words.size > own.most) Object.assign(own, { most: words.size, text });
      own.sure = Math.max(own.sure, ...[...words].map(({ confidence }) => confidence));
      groups.set(key, own);
      all += words.size;
    }
    const [best] = [...groups.values()].sort((a, b) => b.count - a.count);
    return best ? { ...best, share: best.count / all } : { count: 0, share: 0 };
  }

  /** A long word that says nothing against what others say. */
  readLong() {
    for (const word of this.words) {
      if (!isProof(word)) continue;
      const isOther = ({ code }, at) =>
        this.known.has(code) && !isSameLetter(this.known.get(code), word.signs[at]);
      if (word.glyphs.some(isOther)) continue;
      for (const { tag, code } of word.glyphs) {
        const best = tag && !this.known.has(code) ? this.bestOf(code) : { share: 0 };
        if (best.share >= AGREE) this.known.set(code, best.text);
      }
    }
  }

  /** One number for two or three letters, when all others of its word are known. */
  readJoined() {
    const found = new Map();
    for (const { signs, glyphs } of this.words) {
      if (signs.length === glyphs.length) continue;
      const letterOf = ({ tag, code }) => (tag ? this.known.get(code) : String.fromCodePoint(code));
      const open = glyphs.filter(glyph => !letterOf(glyph));
      if (open.length !== 1) continue;
      const at = glyphs.indexOf(open[0]);
      const rest = glyphs.length - 1 - at;
      const isRight =
        glyphs.slice(0, at).every((glyph, no) => isSameLetter(letterOf(glyph), signs[no])) &&
        glyphs
          .slice(at + 1)
          .every((glyph, no) => isSameLetter(letterOf(glyph), signs[signs.length - rest + no]));
      const text = signs.slice(at, signs.length - rest).join('');
      if (!isRight || !JOINED.test(text)) continue;
      const { code } = open[0];
      found.set(code, found.has(code) && found.get(code) !== text ? null : text);
    }
    for (const [code, text] of found) if (text) this.known.set(code, text);
  }

  /** A letter that only one word has, when the other letters of that word are proven. */
  readAlone() {
    const proven = new Map(this.known);
    for (const { signs, glyphs, confidence } of this.words) {
      if (signs.length !== glyphs.length || confidence < SURE_ALONE) continue;
      const isProven = ({ tag, code }, at) =>
        isSameLetter(tag ? proven.get(code) : String.fromCodePoint(code), signs[at]);
      const others = glyphs.filter((glyph, at) => isProven(glyph, at)).length;
      const open = glyphs.filter(({ tag, code }) => tag && !proven.has(code));
      if (others < FEWEST_KNOWN || others + open.length !== glyphs.length) continue;
      if (open.length > others) continue;
      for (const { code } of open) {
        const best = this.bestOf(code);
        if (best.share >= AGREE) this.known.set(code, best.text);
      }
    }
  }
}

/** How many letters of the words are those the file says. */
function agreementOf(words, saidOf) {
  let [same, all] = [0, 0];
  for (const { signs, glyphs } of words) {
    const open = signs.map(sign => sign.toLowerCase());
    for (const glyph of glyphs) {
      if (!glyph.tag) continue;
      const said = saidOf(glyph);
      if (!isPlain(said)) continue;
      all += 1;
      const at = open.indexOf(said.toLowerCase()[0]);
      if (at < 0) continue;
      same += 1;
      open.splice(at, 1);
    }
  }
  return { all, share: all ? same / all : 0 };
}

/**
 * What each number of one font means now. `weak`: letters that are said and nobody is sure of. One that
 * nobody knows gets no letter, and the font repair says so.
 */
function judge({ use, said, isOdd }, words, votes, codeOf) {
  const { all, share } = agreementOf(words, ({ number }) => said.get(number));
  const isAgreed = all >= FEWEST_COMPARED && share >= RIGHT;
  const isWrong = all >= FEWEST_COMPARED && share < WRONG;
  const texts = new Map();
  const weak = [];
  for (const code of use.codes) {
    const own = codeOf(code);
    const old = isPlain(said.get(code)) ? said.get(code) : null;
    const isKept = old && (isAgreed || !isWrong || isSpaceText(old));
    const known = isAgreed && old ? old : votes.known.get(own);
    const text = known ?? votes.likely.get(own) ?? (isKept ? old : UNKNOWN);
    texts.set(code, text);
    if (known || text === UNKNOWN || isSpaceText(text)) continue;
    // The letter of the file counts, unless its words made no sense and no picture spoke for them.
    if (own && (text !== old || isOdd)) weak.push(own);
  }
  return { texts, weak };
}

/**
 * Reads the letters of fonts that do not say them. Where nobody can read a picture, it only finds the
 * pages with such letters.
 *
 * @param {{ bytes: Uint8Array, doc: PDFDocument }} file - `doc` is not changed.
 * @param {Object[]} pages - From `readDocument`.
 * @param {(page: Object, at: number, total: number, part?: Object) => Promise<Object|null>} [read]
 * @param {{ atOnce?: number, fontProgram: Function }} options
 * @returns {Promise<{ fonts: Array<{ tag: string, texts: Array<[number, string]> }>,
 *   proven: Array<{ tag: string, texts: Array<[number, string]> }>, right: string[],
 *   doubtful: number[] }|null>} Plain data, for the plan. `proven`: fonts that the font repair reads by
 *   itself. `right`: names of fonts whose letters agree with the picture. `doubtful`: pages with
 *   letters nobody is sure of. Null when all fonts say what they show.
 */
export async function readWrongLetters({ bytes, doc }, pages, read, { atOnce = 1, fontProgram }) {
  const isOdd = looksWrong(pages);
  const isUnsaid = ([, font]) =>
    font instanceof PDFDict && nameIn(font, 'Subtype') === 'Type0' && hasUnsaidWidth(font);
  if (!isOdd && !doc.context.enumerateIndirectObjects().some(isUnsaid)) return null;
  const copy = await PDFDocument.load(bytes, { updateMetadata: false });
  const usage = readFontUsage(copy);
  const drawsUnsaid = ([tag, { visible }]) => {
    const font = copy.context.lookup(refOf(tag));
    return nameIn(font, 'Subtype') === 'Type0' && [...visible].some(unsaidIn(font));
  };
  if (!isOdd && ![...usage].some(drawsUnsaid)) return null;
  const { suspects, proven } = await suspectsIn(copy, usage, fontProgram);
  if (!suspects.size) return proven.length ? { fonts: [], proven, right: [], doubtful: [] } : null;
  const glyphs = await glyphsIn(copy, suspects);
  const chosen = read ? choosePages(glyphs) : [];
  const found = await sideBySide(chosen, atOnce, async (index, at) => {
    const own = glyphs[index].filter(({ tag }) => tag);
    const page = pages[index];
    const words = [];
    // Strips are only drawn of upright pages.
    for (const strip of page.rotation ? [undefined] : stripsOf(own, page.pageBox)) {
      const answer = await read(page, at, chosen.length, strip);
      if (!answer) continue;
      const turn = (answer.turn ?? page.rotation / 90) % 4;
      const seen = answer.lines.flatMap(line => line.words);
      words.push(...matched(turned(seen, turn), turned(glyphs[index], turn)));
    }
    return words;
  });
  const saidOf = ({ tag, number }) => suspects.get(tag)?.said.get(number);
  const blanks = new Set();
  const words = withoutBlanks(found.flat(), blanks, own => isSpaceText(saidOf(own) ?? '?'));
  const votes = new Votes(words, blanks);
  const codes = new Map();
  for (const own of glyphs) {
    for (const { tag, number, code } of own) if (tag) codes.set(`${tag} ${number}`, code);
  }
  const fonts = [];
  const right = new Set();
  const open = new Set();
  const weak = new Set();
  for (const [tag, suspect] of suspects) {
    const own = words.flatMap(word => {
      const letters = word.glyphs.filter(glyph => glyph.tag === tag);
      return letters.length ? [{ ...word, glyphs: letters }] : [];
    });
    const verdict = judge(suspect, own, votes, code => codes.get(`${tag} ${code}`));
    for (const code of verdict.weak) weak.add(code);
    (own.length && !verdict.weak.length ? right : open).add(suspect.fontName);
    if (own.length) fonts.push({ tag, texts: [...verdict.texts] });
  }
  return {
    fonts,
    proven,
    right: [...right].filter(fontName => !open.has(fontName)),
    doubtful: glyphs.flatMap((own, page) => (own.some(({ code }) => weak.has(code)) ? [page] : []))
  };
}

/**
 * Writes down in the file what `readWrongLetters` has found.
 *
 * @param {PDFDocument} doc - Is changed.
 * @returns {null|(() => void)} Null when the pages say the same as before. Else a function that takes
 *   the letters of `proven` away again: the font repair finds them itself, and reports them.
 */
export function writeLetters(doc, letters) {
  const { fonts = [], proven = [] } = letters ?? {};
  if (!fonts.length && !proven.length) return null;
  // Gives fonts without a number of their own the same one as before.
  readFontUsage(doc);
  const TEXTS = name('ToUnicode');
  const write = ({ tag, texts }) => {
    const font = doc.context.lookup(refOf(tag));
    if (!(font instanceof PDFDict)) return [];
    const old = font.get(TEXTS);
    const isComposite = nameIn(font, 'Subtype') === 'Type0';
    const map = isComposite ? codeMapOf(font.get(name('Encoding')), doc.context) : null;
    putStream(doc, font, 'ToUnicode', writeTexts(new Map(texts), map));
    return [() => (old ? font.set(TEXTS, old) : font.delete(TEXTS))];
  };
  fonts.forEach(write);
  const undo = proven.flatMap(write);
  return () => undo.forEach(takeBack => takeBack());
}
