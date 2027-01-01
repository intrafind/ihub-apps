// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which objects a PDF still uses. A program that deletes a comment often leaves it in the file and
 * only lists its number as free. The lists stand in tables, in streams, or in both.
 *
 * @module services/documents/accessibility/engine/crossReferences
 */
import { PDFContext, PDFDict, PDFNumber, PDFObjectParser, PDFRawStream } from 'pdf-lib';
import { contentOf, listAt, name } from './pdfObjects.js';

/** A file gets one list more with each change that is saved. */
const MOST_SECTIONS = 2000;
/** Number of the generation of an object that is never to be used again. */
const NEVER_AGAIN = 65535;

const latin = new TextDecoder('latin1');

/** The first place of some letters in the bytes at or after another, or -1. */
function placeOf(bytes, letters, from) {
  const codes = [...letters].map(letter => letter.charCodeAt(0));
  for (let at = bytes.indexOf(codes[0], from); at >= 0; at = bytes.indexOf(codes[0], at + 1)) {
    if (codes.every((code, index) => bytes[at + index] === code)) return at;
  }
  return -1;
}

const numberIn = (dict, key) => {
  const value = dict.lookup(name(key));
  return value instanceof PDFNumber ? value.asNumber() : undefined;
};

/** `number → { isFree, generation }` of a table, and the dictionary behind it. */
function readTable(bytes, start) {
  const end = placeOf(bytes, 'trailer', start);
  if (end < 0) return null;
  const entries = new Map();
  let number = 0;
  let isFirst = false;
  const pattern = /(\d+)\s+(\d+)\s*([nf]?)/g;
  for (const [, first, second, kind] of latin
    .decode(bytes.subarray(start, end))
    .matchAll(pattern)) {
    if (!kind) {
      number = Number(first);
      isFirst = true;
      continue;
    }
    const entry = { isFree: kind === 'f', generation: Number(second) };
    // Some programs count from 1, but the head of the free objects is always 0.
    if (isFirst && number === 1 && entry.isFree && entry.generation === NEVER_AGAIN) number = 0;
    isFirst = false;
    entries.set(number, entry);
    number += 1;
  }
  const dict = PDFObjectParser.forBytes(
    bytes.subarray(end + 'trailer'.length),
    PDFContext.create()
  ).parseObject();
  return dict instanceof PDFDict ? { entries, dict } : null;
}

/** The same of a stream. */
function readStream(bytes, start) {
  const head = /^\s*\d+\s+\d+\s+obj/.exec(latin.decode(bytes.subarray(start, start + 64)));
  if (!head) return null;
  const own = bytes.subarray(start + head[0].length);
  const stream = PDFObjectParser.forBytes(own, PDFContext.create()).parseObject();
  if (!(stream instanceof PDFRawStream)) return null;
  const { dict } = stream;
  const numbersIn = key =>
    listAt(dict, key)
      ?.asArray()
      .map(value => (value instanceof PDFNumber ? value.asNumber() : 0));
  const widths = numbersIn('W');
  if (widths?.length !== 3) return null;
  const index = numbersIn('Index') ?? [0, numberIn(dict, 'Size') ?? 0];
  const content = contentOf(stream);
  const entries = new Map();
  let at = 0;
  const next = (width, usual) => {
    let value = width ? 0 : usual;
    for (let left = width; left > 0; left -= 1, at += 1) value = value * 256 + content[at];
    return value;
  };
  const length = widths.reduce((sum, width) => sum + width, 0);
  for (let part = 0; part + 1 < index.length; part += 2) {
    for (let count = 0; count < index[part + 1]; count += 1) {
      if (at + length > content.length) return null;
      const [type, , last] = [next(widths[0], 1), next(widths[1], 0), next(widths[2], 0)];
      // The last number of an object in a stream is its place there.
      entries.set(index[part] + count, { isFree: type === 0, generation: type === 2 ? 0 : last });
    }
  }
  return { entries, dict };
}

/** One list. The older programs see only the table of a file that has both. */
function readSection(bytes, start) {
  if (!(start >= 0 && start < bytes.length)) return null;
  const isTable = /^\s*xref/.test(latin.decode(bytes.subarray(start, start + 32)));
  if (!isTable) return readStream(bytes, start);
  return readTable(bytes, placeOf(bytes, 'xref', start) + 'xref'.length);
}

/**
 * @param {Uint8Array} bytes
 * @returns {Map<number, { isFree: boolean, generation: number, wasUsed: boolean }>|null} By number
 *   of the object, as the newest list has it. `wasUsed`: an older list has it as used. Null when a list
 *   cannot be read: viewers then look for the objects themselves, and so do we.
 */
export function readCrossReferences(bytes) {
  const tail = latin.decode(bytes.subarray(Math.max(0, bytes.length - 2048)));
  const last = [...tail.matchAll(/startxref\s+(\d+)/g)].at(-1);
  if (!last) return null;
  // Places count from the head of the file, which some files have letters before.
  const shift = Math.max(0, placeOf(bytes.subarray(0, 1024), '%PDF-', 0));
  const found = new Map();
  const seen = new Set();
  let next = Number(last[1]);
  try {
    while (next !== undefined) {
      if (seen.has(next) || seen.size > MOST_SECTIONS) return null;
      seen.add(next);
      const section = readSection(bytes, next + shift) ?? (shift ? readSection(bytes, next) : null);
      if (!section) return null;
      const { entries, dict } = section;
      const beside = numberIn(dict, 'XRefStm');
      if (beside !== undefined) {
        const hidden = readStream(bytes, beside + shift);
        if (!hidden) return null;
        // The table says free for those that an older program is not to see.
        for (const [number, entry] of hidden.entries) {
          if (entries.get(number)?.isFree ?? true) entries.set(number, entry);
        }
      }
      for (const [number, entry] of entries) {
        const newer = found.get(number);
        if (!newer) found.set(number, { ...entry, wasUsed: false });
        else if (!entry.isFree) newer.wasUsed = true;
      }
      next = numberIn(dict, 'Prev');
    }
  } catch {
    return null;
  }
  return found;
}
