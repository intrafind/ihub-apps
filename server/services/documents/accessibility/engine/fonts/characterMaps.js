// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The character maps in a PDF: which character code stands for which glyph,
 * and which one for which text.
 *
 * @module services/documents/accessibility/engine/fonts/characterMaps
 */
import { fromLatin, latin } from './bytes.js';

const WORD =
  /%[^\r\n]*|<<|>>|<[0-9a-fA-F\s]*>|\((?:[^()\\]|\\[\s\S])*\)|\/[^\s<>[\](){}/%]*|[[\]]|[^\s<>[\](){}/%]+/g;

const digitsOf = word => word.slice(1, -1).replace(/\s+/g, '');
const numberOf = word => parseInt(digitsOf(word), 16) || 0;
const isHex = word => word?.[0] === '<' && word !== '<<';

/** The text of `<0041>`: UTF-16 with the high byte first. */
function textOf(word) {
  let digits = digitsOf(word);
  // Some files write a single byte for a letter.
  if (digits.length <= 2) digits = digits.padStart(digits ? 4 : 0, '0');
  let text = '';
  for (let at = 0; at + 3 < digits.length; at += 4) {
    text += String.fromCharCode(parseInt(digits.substr(at, 4), 16));
  }
  return text;
}

/** The text that comes `step` codes behind another one: only its last character counts up. */
function stepped(text, step) {
  if (!step || !text) return text;
  return (
    text.slice(0, -1) + String.fromCharCode((text.charCodeAt(text.length - 1) + step) & 0xffff)
  );
}

export class CharacterMap {
  constructor() {
    /** `[size in bytes, first, last]` */
    this.spaces = [];
    this.texts = new Map();
    this.textRanges = [];
    this.cids = new Map();
    this.cidRanges = [];
    this.wide = 0;
    this.isIdentity = false;
    this.uses = null;
  }

  /** @returns {string|undefined} */
  textOf(code) {
    if (this.texts.has(code)) return this.texts.get(code);
    const range = this.textRanges.find(({ first, last }) => code >= first && code <= last);
    if (range)
      return range.list ? range.list[code - range.first] : stepped(range.text, code - range.first);
    return this.base?.textOf(code);
  }

  /** A range may count up its last byte only. `<0000> <FFFF> <0000>` says nothing to many readers. */
  get hasWideRange() {
    return this.textRanges.some(
      ({ first, last, list, text }) =>
        !list && text && (text.charCodeAt(text.length - 1) & 0xff) + last - first > 0xff
    );
  }

  /** @returns {number|undefined} */
  cidOf(code) {
    if (this.isIdentity) return code;
    if (this.cids.has(code)) return this.cids.get(code);
    const range = this.cidRanges.find(({ first, last }) => code >= first && code <= last);
    return range ? range.cid + code - range.first : this.base?.cidOf(code);
  }

  get allSpaces() {
    return this.spaces.length ? this.spaces : (this.base?.allSpaces ?? []);
  }

  /** Cuts a string of a text instruction into its codes. */
  *codesIn(bytes) {
    const { allSpaces: spaces } = this;
    const shortest = Math.min(...spaces.map(([size]) => size), 4);
    let at = 0;
    while (at < bytes.length) {
      let code = 0;
      let size = 0;
      let found = false;
      while (size < 4 && at + size < bytes.length && !found) {
        code = code * 256 + bytes[at + size];
        size += 1;
        const [now, value] = [size, code];
        found = spaces.some(space => space[0] === now && isWithin(value, space));
      }
      if (!found) size = spaces.length ? shortest : 2;
      if (!found) code = 0;
      yield code;
      at += size;
    }
  }

  /** How many bytes a code has. */
  sizeOf(code) {
    return this.allSpaces.find(space => isWithin(code, space))?.[0] ?? (code > 0xffff ? 4 : 2);
  }
}

/** A code is in a range when each of its bytes is. */
function isWithin(code, [size, first, last]) {
  for (let index = 0; index < size; index += 1) {
    const byte = number => Math.floor(number / 256 ** index) % 256;
    if (byte(code) < byte(first) || byte(code) > byte(last)) return false;
  }
  return code < 256 ** size;
}

/** @returns {CharacterMap} */
export function readCharacterMap(bytes) {
  const map = new CharacterMap();
  const words = latin(bytes).match(WORD) || [];
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at];
    if (word === '/WMode') map.wide = Number(words[at + 1]) || 0;
    else if (word === '/CMapName' && words[at + 1]?.[0] === '/') map.name = words[at + 1].slice(1);
    else if (word === '/Registry' && words[at + 1]?.[0] === '(') {
      map.registry = words[at + 1].slice(1, -1);
    } else if (word === '/Ordering' && words[at + 1]?.[0] === '(') {
      map.ordering = words[at + 1].slice(1, -1);
    } else if (word === '/Supplement') map.supplement = Number(words[at + 1]) || 0;
    else if (word === 'usecmap') map.uses = words[at - 1]?.slice(1);
    else if (word === 'begincodespacerange') {
      for (at += 1; isHex(words[at]) && isHex(words[at + 1]); at += 2) {
        const size = Math.max(1, digitsOf(words[at]).length >> 1);
        map.spaces.push([size, numberOf(words[at]), numberOf(words[at + 1])]);
      }
      at -= 1;
    } else if (word === 'beginbfchar') {
      for (at += 1; isHex(words[at]) && words[at + 1]; at += 2) {
        const text = isHex(words[at + 1]) ? textOf(words[at + 1]) : null;
        if (text !== null) map.texts.set(numberOf(words[at]), text);
      }
      at -= 1;
    } else if (word === 'beginbfrange') {
      at += 1;
      while (isHex(words[at]) && isHex(words[at + 1])) {
        const range = { first: numberOf(words[at]), last: numberOf(words[at + 1]) };
        at += 2;
        if (words[at] === '[') {
          range.list = [];
          for (at += 1; at < words.length && words[at] !== ']'; at += 1) {
            range.list.push(isHex(words[at]) ? textOf(words[at]) : '');
          }
        } else range.text = isHex(words[at]) ? textOf(words[at]) : '';
        at += 1;
        map.textRanges.push(range);
      }
      at -= 1;
    } else if (word === 'begincidchar') {
      for (at += 1; isHex(words[at]); at += 2)
        map.cids.set(numberOf(words[at]), Number(words[at + 1]));
      at -= 1;
    } else if (word === 'begincidrange') {
      for (at += 1; isHex(words[at]) && isHex(words[at + 1]); at += 3) {
        map.cidRanges.push({
          first: numberOf(words[at]),
          last: numberOf(words[at + 1]),
          cid: Number(words[at + 2]) || 0
        });
      }
      at -= 1;
    }
  }
  return map;
}

/** The map where a code of two bytes is the number of the glyph. */
export function identityMap(isVertical = false) {
  const map = new CharacterMap();
  map.isIdentity = true;
  map.wide = isVertical ? 1 : 0;
  map.spaces = [[2, 0, 0xffff]];
  return map;
}

const hex = (value, digits) => value.toString(16).toUpperCase().padStart(digits, '0');
const PIECE = 100;

function blocks(kind, lines) {
  const out = [];
  for (let at = 0; at < lines.length; at += PIECE) {
    const some = lines.slice(at, at + PIECE);
    out.push(`${some.length} begin${kind}`, ...some, `end${kind}`);
  }
  return out;
}

function mapOf({ name, type, ordering, spaces, body, wide }) {
  return fromLatin(
    [
      '/CIDInit /ProcSet findresource begin',
      '12 dict begin',
      'begincmap',
      '/CIDSystemInfo',
      `<< /Registry (Adobe) /Ordering (${ordering}) /Supplement 0 >> def`,
      `/CMapName /${name} def`,
      `/CMapType ${type} def`,
      ...(type === 1 ? [`/WMode ${wide} def`] : []),
      ...blocks(
        'codespacerange',
        spaces.map(([size, first, last]) => `<${hex(first, size * 2)}> <${hex(last, size * 2)}>`)
      ),
      ...body,
      'endcmap',
      'CMapName currentdict /CMap defineresource pop',
      'end',
      'end'
    ].join('\n')
  );
}

/**
 * The map a reader takes the text of a font from.
 *
 * @param {Map<number, string>} texts
 * @param {CharacterMap} [map] - Of a font with codes of several bytes.
 */
export function writeTexts(texts, map = null) {
  const lines = [...texts]
    .sort(([a], [b]) => a - b)
    .map(([code, text]) => {
      const size = map ? map.sizeOf(code) : 1;
      const units = Array.from({ length: text.length }, (_, at) => hex(text.charCodeAt(at), 4));
      return `<${hex(code, size * 2)}> <${units.join('')}>`;
    });
  return mapOf({
    name: 'Adobe-Identity-UCS',
    type: 2,
    ordering: 'UCS',
    spaces: map?.allSpaces.length ? map.allSpaces : [map ? [2, 0, 0xffff] : [1, 0, 255]],
    body: blocks('bfchar', lines)
  });
}

/** A map from codes to glyph numbers, in the size of codes another map has. */
export function writeCids(cids, map) {
  const rows = [];
  for (const [code, cid] of [...cids].sort(([a], [b]) => a - b)) {
    const last = rows.at(-1);
    const isNext =
      last && last.end + 1 === code && last.cid + (code - last.first) === cid && code % 256 !== 0;
    if (isNext) last.end = code;
    else rows.push({ first: code, end: code, cid });
  }
  const written = code => `<${hex(code, map.sizeOf(code) * 2)}>`;
  return mapOf({
    name: 'Adobe-Identity-Repaired',
    type: 1,
    ordering: 'Identity',
    wide: map.wide,
    spaces: map.allSpaces.length ? map.allSpaces : [[2, 0, 0xffff]],
    body: blocks(
      'cidrange',
      rows.map(({ first, end, cid }) => `${written(first)} ${written(end)} ${cid}`)
    )
  });
}
