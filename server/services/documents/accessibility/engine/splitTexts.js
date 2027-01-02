// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One instruction can draw the text of several cells or lines. Here it is cut
 * into several instructions that draw the same letters at the same places, so
 * that each part gets a mark of its own.
 *
 * @module services/documents/accessibility/engine/splitTexts
 */
import { PDFStream } from 'pdf-lib';
import { instructionsOf } from '../../../translation/engine/pdfContent.js';
import { fromLatin, latin } from './fonts/bytes.js';
import { readCharacterMap } from './fonts/characterMaps.js';
import { codeMapOf } from './fonts/pdfObjects.js';
import { bytesOfString } from './fontUsage.js';
import { contentOf, dictAt, isName, joinBytes, name } from './pdfObjects.js';

const SHOWING = new Set(['Tj', 'TJ', "'", '"']);

const toHex = bytes =>
  `<${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}>`;

/** How the codes of a font are cut out of a string, and what they mean. */
function readerOf(context, resources, fontName) {
  const font = fontName && dictAt(dictAt(resources, 'Font'), fontName);
  if (!font) return null;
  const isComposite = isName(font.lookup(name('Subtype')), 'Type0');
  const map = isComposite ? codeMapOf(font.get(name('Encoding')), context) : null;
  const texts = font.lookup(name('ToUnicode'));
  let meaning = null;
  if (texts instanceof PDFStream) {
    try {
      meaning = readCharacterMap(contentOf(texts));
    } catch {
      meaning = null;
    }
  }
  const windows = new TextDecoder('windows-1252');
  return {
    codesOf(bytes) {
      if (!map)
        return Array.from(bytes, (code, at) => ({ code, bytes: bytes.subarray(at, at + 1) }));
      const codes = [];
      let at = 0;
      for (const code of map.codesIn(bytes)) {
        const size = map.sizeOf(code);
        codes.push({ code, bytes: bytes.subarray(at, at + size) });
        at += size;
      }
      return codes;
    },
    textOf: code => meaning?.textOf(code) ?? (map ? undefined : windows.decode(Uint8Array.of(code)))
  };
}

const isSpace = text => text !== undefined && !text.trim();

/**
 * For each letter pdfium read, the number of the code that drew it. pdfium
 * makes several letters of one code (`fi`) and leaves out some spaces.
 */
function codeOfLetters(letters, codes, textOf) {
  const groups = [];
  letters.forEach(({ x, y }, index) => {
    const before = letters[index - 1];
    if (!before || Math.abs(before.x - x) > 1e-4 || Math.abs(before.y - y) > 1e-4) groups.push([]);
    groups.at(-1).push(index);
  });
  const owners = new Array(letters.length);
  if (groups.length === codes.length) {
    groups.forEach((group, code) => group.forEach(index => (owners[index] = code)));
    return owners;
  }
  let at = 0;
  for (const group of groups) {
    const wanted = String.fromCodePoint(letters[group[0]].code || 0xfffd);
    let next = at;
    // Only codes that are spaces, or that mean something else, are passed over.
    while (next < codes.length) {
      const text = textOf(codes[next].code);
      if (text === undefined || text.startsWith(wanted) || (isSpace(text) && !wanted.trim())) break;
      next += 1;
    }
    if (next >= codes.length) {
      if (at >= codes.length) return null;
      next = at;
    }
    group.forEach(index => (owners[index] = next));
    at = next + 1;
  }
  return owners;
}

/**
 * Cut the texts of one content stream.
 *
 * @param {Object} context - pdf-lib's.
 * @param {Uint8Array} bytes
 * @param {Object} resources
 * @param {Map<number, { cuts: number[], letters: Object[] }>} wanted - By the number of the text:
 *   before which of its letters it is cut.
 * @returns {{ bytes: Uint8Array, pieces: Map<number, number[]>, failed: number }} `pieces`: for each
 *   text that was cut, which part (counted by `cuts`) each new instruction is.
 */
export function splitTexts(context, bytes, resources, wanted) {
  const out = [];
  const pieces = new Map();
  const readers = new Map();
  let failed = 0;
  let copied = 0;
  let number = -1;
  let font = null;
  const saved = [];
  for (const instruction of instructionsOf(bytes)) {
    const { name: operator, start, end, operands } = instruction;
    if (operator === 'q') saved.push(font);
    else if (operator === 'Q') font = saved.length ? saved.pop() : font;
    else if (operator === 'Tf') font = operands.at(-2)?.name ?? null;
    if (!SHOWING.has(operator)) continue;
    if (!operands.some(({ type, isEmpty }) => type === 'string' && !isEmpty)) continue;
    number += 1;
    const request = wanted.get(number);
    if (!request) continue;
    if (!readers.has(font)) readers.set(font, readerOf(context, resources, font));
    const reader = readers.get(font);
    const parts = [];
    const codes = [];
    if (reader) {
      const strings = operator === 'TJ' ? operands : operands.slice(-1);
      for (const operand of strings) {
        if (operand.type === 'value')
          parts.push({ move: latin(bytes, operand.start, operand.end) });
        if (operand.type !== 'string') continue;
        for (const code of reader.codesOf(bytesOfString(bytes, operand.start, operand.end))) {
          parts.push({ code: codes.length, bytes: code.bytes });
          codes.push(code);
        }
      }
    }
    const owners = codes.length ? codeOfLetters(request.letters, codes, reader.textOf) : null;
    if (!owners) {
      failed += 1;
      continue;
    }
    // The part each code belongs to; codes without a letter go with the ones before them.
    const partOfCode = new Array(codes.length).fill(-1);
    owners.forEach((code, letter) => {
      if (partOfCode[code] >= 0) return;
      partOfCode[code] = request.cuts.filter(cut => cut <= letter).length;
    });
    let last = Math.max(0, partOfCode.find(part => part >= 0) ?? 0);
    for (let code = 0; code < codes.length; code += 1) {
      if (partOfCode[code] < 0) partOfCode[code] = last;
      last = partOfCode[code];
    }
    const groups = [];
    for (const part of parts) {
      const of =
        part.move === undefined ? partOfCode[part.code] : (groups.at(-1)?.of ?? partOfCode[0]);
      if (groups.at(-1)?.of !== of) groups.push({ of, items: [] });
      groups.at(-1).items.push(part);
    }
    let text = '';
    if (operator === "'") text = 'T* ';
    if (operator === '"') {
      const [word, letter] = operands.map(operand => latin(bytes, operand.start, operand.end));
      text = `${word} Tw ${letter} Tc T* `;
    }
    text += groups
      .map(({ items }) => {
        const words = [];
        let open = [];
        const flush = () => {
          if (open.length) words.push(toHex(joinBytes(open)));
          open = [];
        };
        for (const item of items) {
          if (item.move === undefined) open.push(item.bytes);
          else {
            flush();
            words.push(item.move);
          }
        }
        flush();
        return `[${words.join(' ')}] TJ`;
      })
      .join(' ');
    pieces.set(
      number,
      groups.map(({ of }) => of)
    );
    out.push(bytes.subarray(copied, start), fromLatin(` ${text} `));
    copied = end;
  }
  out.push(bytes.subarray(copied));
  return { bytes: joinBytes(out), pieces, failed };
}
