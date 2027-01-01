// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which codes of a font are spaces. A font with a part of its letters can give the space any code,
 * so the bytes of a text do not tell that it draws nothing. Such a text stands between two words,
 * and a screen reader that does not get it reads both words as one.
 *
 * @module services/documents/accessibility/engine/spaceCodes
 */
import { PDFDict, PDFStream } from 'pdf-lib';
import { bytesOfString, differencesOf } from './fontUsage.js';
import { readCharacterMap } from './fonts/characterMaps.js';
import { bytesOfStream } from './fonts/pdfObjects.js';
import { dictAt, name } from './pdfObjects.js';

const SPACE_NAMES = new Set(['space', 'nbspace', 'nonbreakingspace', 'uni0020', 'uni00A0']);
/** A text of more bytes than this is no space between two words. */
const LONGEST = 12;

/** `{ size, has }` of a font: the bytes of a code, and whether a code is a space. */
function readSpaces(font) {
  const size = font.lookup(name('Subtype')) === name('Type0') ? 2 : 1;
  const map = font.lookup(name('ToUnicode'));
  let texts = null;
  if (map instanceof PDFStream) {
    try {
      texts = readCharacterMap(bytesOfStream(map));
    } catch {
      texts = null;
    }
  }
  const encoding = size === 1 ? font.lookup(name('Encoding')) : null;
  const names = encoding instanceof PDFDict ? differencesOf(encoding) : [];
  return {
    size,
    has: code => {
      const text = texts?.textOf(code);
      return text ? /^[ \u00a0]+$/.test(text) : SPACE_NAMES.has(names[code]);
    }
  };
}

/**
 * Marks the texts of a drawing that are only spaces in the code of their font.
 *
 * @param {Uint8Array} bytes
 * @param {Object[]} atoms - From `readDrawing`; `isBlank` is set.
 * @param {PDFDict} resources
 */
export function markSpaces(bytes, atoms, resources) {
  const fonts = new Map();
  const spacesOf = font => {
    if (!fonts.has(font)) {
      const found = dictAt(dictAt(resources, 'Font'), font);
      fonts.set(font, found ? readSpaces(found) : null);
    }
    return fonts.get(font);
  };
  for (const atom of atoms) {
    if (atom.kind !== 'text' || atom.isBlank || !atom.font) continue;
    const length = atom.strings.reduce((sum, { start, end }) => sum + end - start, 0);
    if (length > LONGEST) continue;
    const spaces = spacesOf(atom.font);
    if (!spaces) continue;
    const codes = atom.strings.flatMap(({ start, end }) => {
      const own = bytesOfString(bytes, start, end);
      if (spaces.size === 1) return [...own];
      return Array.from(
        { length: own.length >> 1 },
        (_, at) => own[2 * at] * 256 + own[2 * at + 1]
      );
    });
    atom.isBlank = codes.length > 0 && codes.every(spaces.has);
  }
}
