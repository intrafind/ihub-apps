// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a glyph name means, and which name a code has in an encoding.
 *
 * @module services/documents/accessibility/engine/fonts/glyphNames
 */
import * as data from './fontData.js';

function readList(text) {
  const words = text.split(/\s+/);
  const list = new Map();
  for (let at = 0; at < words.length; at += 2) {
    const codes = words[at + 1].split('_').map(code => parseInt(code, 16));
    list.set(words[at], String.fromCodePoint(...codes));
  }
  return list;
}

let lists = null;
const known = () => {
  if (!lists) {
    const names = readList(data.GLYPH_LIST);
    const characters = new Map();
    for (const [name, text] of names) if (!characters.has(text)) characters.set(text, name);
    // The usual names, where the list has more than one for a character.
    for (const table of [data.CFF_STRINGS, data.SYMBOL, data.STANDARD, data.WIN_ANSI]) {
      for (const name of table) if (names.has(name)) characters.set(names.get(name), name);
    }
    lists = { names, characters, dingbats: readList(data.DINGBATS_LIST) };
  }
  return lists;
};

/**
 * Names whose code in the Adobe Glyph List is a private one, which nothing can
 * read out, though the character exists.
 */
const READABLE = {
  registerserif: '\u00ae',
  registersans: '\u00ae',
  copyrightserif: '\u00a9',
  copyrightsans: '\u00a9',
  trademarkserif: '\u2122',
  trademarksans: '\u2122',
  dotlessj: '\u0237',
  radicalex: '\u203e',
  arrowvertex: '\u23d0',
  arrowhorizex: '\u23af',
  parenlefttp: '\u239b',
  parenleftex: '\u239c',
  parenleftbt: '\u239d',
  parenrighttp: '\u239e',
  parenrightex: '\u239f',
  parenrightbt: '\u23a0',
  bracketlefttp: '\u23a1',
  bracketleftex: '\u23a2',
  bracketleftbt: '\u23a3',
  bracketrighttp: '\u23a4',
  bracketrightex: '\u23a5',
  bracketrightbt: '\u23a6',
  bracelefttp: '\u23a7',
  braceleftmid: '\u23a8',
  braceleftbt: '\u23a9',
  braceex: '\u23aa',
  bracerighttp: '\u23ab',
  bracerightmid: '\u23ac',
  bracerightbt: '\u23ad',
  integralex: '\u23ae',
  // Ligatures and shapes of TeX fonts and of old Adobe fonts.
  ff: 'ff',
  fi: 'fi',
  fl: 'fl',
  ffi: 'ffi',
  ffl: 'ffl',
  nbspace: '\u00a0',
  visiblespace: '\u2423',
  mu1: '\u00b5',
  Ohm: '\u2126'
};

/** Styles a name can end with, which do not change the character. */
const STYLED = [
  [/^(.+)(oldstyle|inferior|superior|small|fitted|swash)$/, 1],
  [/^(.+)(taboldstyle|denominator|numerator|slash0)$/, 1]
];
const isPrivate = text => /[\ue000-\uf8ff]/.test(text);

function wordOf(word) {
  const { names, dingbats } = known();
  if (Object.hasOwn(READABLE, word)) return READABLE[word];
  const listed = names.get(word);
  if (listed && !isPrivate(listed)) return listed;
  if (dingbats.has(word)) return dingbats.get(word);
  const four = /^uni((?:[0-9A-F]{4})+)$/i.exec(word);
  if (four) {
    const codes = four[1].match(/.{4}/g).map(code => parseInt(code, 16));
    if (codes.every(code => code && (code < 0xd800 || code > 0xdfff))) {
      return String.fromCodePoint(...codes);
    }
  }
  const single = /^u([0-9A-F]{4,6})$/i.exec(word);
  if (single) {
    const code = parseInt(single[1], 16);
    if (code && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)) {
      return String.fromCodePoint(code);
    }
  }
  for (const [pattern, group] of STYLED) {
    const match = pattern.exec(word);
    if (!match) continue;
    const plain = /^[A-Z][a-z]*$/.test(match[group]) ? match[group].toLowerCase() : match[group];
    const text = names.get(plain) || names.get(match[group]);
    if (text && !isPrivate(text)) return text;
  }
  return listed || null;
}

/**
 * The characters a glyph name stands for, by the rules of the Adobe Glyph List.
 *
 * @param {string} name
 * @returns {string|null} Null when the name says nothing, such as `g17`.
 */
export function textOfName(name) {
  if (!name || name === '.notdef') return null;
  if (Object.hasOwn(READABLE, name)) return READABLE[name];
  const base = name.split('.')[0];
  if (!base) return null;
  const parts = base.split('_').map(wordOf);
  return parts.every(Boolean) ? parts.join('') : null;
}

/** @returns {boolean} Whether the Adobe Glyph List itself has the name. */
export const isListed = name => known().names.has(name);

/** @returns {string|undefined} What the Adobe Glyph List itself says about a name. */
export const listedText = name => known().names.get(name);

/** @returns {string} A name for a character, one from the list where there is one. */
export function nameOfText(text) {
  const listed = known().characters.get(text);
  if (listed) return listed;
  const units = Array.from({ length: text.length }, (_, at) => text.charCodeAt(at));
  return `uni${units.map(unit => unit.toString(16).toUpperCase().padStart(4, '0')).join('')}`;
}

/** The encodings a font can name. */
export const ENCODINGS = {
  StandardEncoding: data.STANDARD,
  WinAnsiEncoding: data.WIN_ANSI,
  MacRomanEncoding: data.MAC_ROMAN,
  MacExpertEncoding: data.MAC_EXPERT,
  SymbolEncoding: data.SYMBOL,
  ZapfDingbatsEncoding: data.ZAPF_DINGBATS
};

let macCodes = null;
/** @returns {number|undefined} The code of a glyph name in a Macintosh character table. */
export function macCodeOf(name) {
  if (!macCodes) {
    macCodes = new Map();
    data.MAC_ROMAN.forEach((each, code) => each && !macCodes.has(each) && macCodes.set(each, code));
    const others = {
      notequal: 173,
      infinity: 176,
      lessequal: 178,
      greaterequal: 179,
      partialdiff: 182,
      summation: 183,
      product: 184,
      pi: 185,
      integral: 186,
      Omega: 189,
      radical: 195,
      approxequal: 197,
      Delta: 198,
      lozenge: 215,
      Euro: 219,
      apple: 240
    };
    for (const [each, code] of Object.entries(others)) macCodes.set(each, code);
  }
  return macCodes.get(name);
}
