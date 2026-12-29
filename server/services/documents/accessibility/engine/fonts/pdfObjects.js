// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Small helpers around the objects of a PDF.
 *
 * @module services/documents/accessibility/engine/fonts/pdfObjects
 */
import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream
} from 'pdf-lib';
import { CharacterMap, identityMap, readCharacterMap } from './characterMaps.js';

export const name = text => PDFName.of(text);

/** Some writers filter the rows of a compressed stream first, which pdf-lib leaves in. */
function withoutPredictor(bytes, dict) {
  let parms = dict.lookup(name('DecodeParms'));
  if (parms instanceof PDFArray) parms = parms.size() === 1 ? parms.lookup(0) : null;
  if (!(parms instanceof PDFDict)) return bytes;
  const number = (key, otherwise) => {
    const value = parms.lookup(name(key));
    return value instanceof PDFNumber ? value.asNumber() : otherwise;
  };
  if (number('Predictor', 1) < 10) return bytes;
  const size = Math.max(1, (number('Colors', 1) * number('BitsPerComponent', 8)) >> 3);
  const width = Math.ceil(
    (number('Columns', 1) * number('Colors', 1) * number('BitsPerComponent', 8)) / 8
  );
  const rows = Math.ceil(bytes.length / (width + 1));
  const out = new Uint8Array(rows * width);
  for (let row = 0; row < rows; row += 1) {
    const kind = bytes[row * (width + 1)];
    for (let index = 0; index < width; index += 1) {
      const at = row * width + index;
      const left = index >= size ? out[at - size] : 0;
      const up = row ? out[at - width] : 0;
      const corner = row && index >= size ? out[at - width - size] : 0;
      let guess = 0;
      if (kind === 1) guess = left;
      else if (kind === 2) guess = up;
      else if (kind === 3) guess = (left + up) >> 1;
      else if (kind === 4) {
        const sum = left + up - corner;
        const [a, b, c] = [left, up, corner].map(each => Math.abs(sum - each));
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[at] = (bytes[row * (width + 1) + 1 + index] ?? 0) + guess;
    }
  }
  return out;
}

/** @returns {Uint8Array} What a stream holds, unpacked. */
export function bytesOfStream(stream) {
  if (stream instanceof PDFRawStream) {
    return withoutPredictor(decodePDFRawStream(stream).decode(), stream.dict);
  }
  if (typeof stream.getUnencodedContents === 'function') return stream.getUnencodedContents();
  return stream.getContents();
}

/** @returns {number|null} */
export function numberIn(dict, key) {
  const value = dict?.lookup(name(key));
  return value instanceof PDFNumber ? value.asNumber() : null;
}

/** @returns {string|null} The text of a name, without the slash. */
export function nameIn(dict, key) {
  const value = dict?.lookup(name(key));
  return value instanceof PDFName ? value.decodeText() : null;
}

/** @returns {PDFDict|null} */
export function dictIn(dict, key) {
  const value = dict?.lookup(name(key));
  if (value instanceof PDFStream) return value.dict;
  return value instanceof PDFDict ? value : null;
}

/** @returns {PDFStream|null} */
export function streamIn(dict, key) {
  const value = dict?.lookup(name(key));
  return value instanceof PDFStream ? value : null;
}

/** @returns {PDFArray|null} */
export function arrayIn(dict, key) {
  const value = dict?.lookup(name(key));
  return value instanceof PDFArray ? value : null;
}

/** Puts a value into a dictionary under a reference of its own. */
export function putStream(doc, dict, key, bytes, entries = {}) {
  const ref = doc.context.register(doc.context.flateStream(bytes, entries));
  dict.set(name(key), ref);
  return ref;
}

const SPACES = {
  japanese: [
    [1, 0, 0x80],
    [1, 0xa0, 0xdf],
    [2, 0x8140, 0x9ffc],
    [2, 0xe040, 0xfcfc]
  ],
  mixed: [
    [1, 0, 0x80],
    [2, 0x8140, 0xfefe]
  ]
};

/**
 * The map from the bytes of a text to the glyphs of a composite font.
 *
 * @returns {CharacterMap} `isKnown` is false for a map the reader has to bring along.
 */
export function codeMapOf(encoding, context, depth = 0) {
  const value = encoding instanceof PDFRef ? context.lookup(encoding) : encoding;
  if (value instanceof PDFStream) {
    const map = readCharacterMap(bytesOfStream(value));
    const used = value.dict.get(name('UseCMap')) ?? (map.uses ? name(map.uses) : null);
    if (used && depth < 5) map.base = codeMapOf(used, context, depth + 1);
    map.isKnown = true;
    map.isEmbedded = true;
    return map;
  }
  const text = value instanceof PDFName ? value.decodeText() : 'Identity-H';
  if (/^Identity-[HV]$/.test(text)) {
    const map = identityMap(text === 'Identity-V');
    map.isKnown = true;
    map.name = text;
    return map;
  }
  const map = new CharacterMap();
  map.name = text;
  map.isKnown = false;
  map.wide = /V$/.test(text) ? 1 : 0;
  if (/RKSJ/.test(text)) map.spaces = SPACES.japanese;
  else if (/EUC|GBK|GBpc|B5|KSC/.test(text)) map.spaces = SPACES.mixed;
  else map.spaces = [[2, 0, 0xffff]];
  return map;
}
