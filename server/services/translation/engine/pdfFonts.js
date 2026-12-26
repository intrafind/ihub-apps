// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The fonts a translated PDF is written with.
 *
 * The fonts in a PDF hold only the characters its text needs, so `ü` is
 * missing in most English files. The text is set again in a free font as wide
 * as the usual one: Arimo for Arial, Tinos for Times New Roman, Carlito for
 * Calibri, Cousine for Courier New, Caladea for Cambria, Gelasio for Georgia.
 * Open Sans and Roboto are free themselves. DejaVu has what these do not have.
 *
 * A font an admin uploaded comes before all of these where the file names it.
 *
 * @module services/translation/engine/pdfFonts
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import * as fontkit from 'fontkit';
import { findFont } from '../../documents/fonts/fontNames.js';

const require = createRequire(import.meta.url);
const folderOf = name => path.dirname(require.resolve(`${name}/package.json`));

const FACES = ['400Regular', '700Bold', '400Regular_Italic', '700Bold_Italic'];
/** Where the characters come from that a family lacks, such as Greek and Cyrillic letters. */
const FALLBACKS = {
  Tinos: ['DejaVuSerif'],
  Caladea: ['Tinos', 'DejaVuSerif'],
  Gelasio: ['Tinos', 'DejaVuSerif']
};
/** These have only a few Greek or Cyrillic letters. A word must not mix two fonts. */
const LATIN_ONLY = new Set(['Caladea', 'Gelasio']);
const GREEK_OR_CYRILLIC = /[\p{Script=Greek}\p{Script=Cyrillic}]/u;
const PACKAGES = { OpenSans: 'open-sans' };
const DEJAVU_FACES = ['', '-Bold', '-Oblique', '-BoldOblique'];
const SERIF_FACES = ['', '-Bold', '-Italic', '-BoldItalic'];

/** The family for code. */
export const CODE = 'Cousine';

const FAMILIES = [
  [/courier|consol|mono|menlo|typewriter|cousine|^(cm|lm|sf|t1x)tt/i, CODE],
  [/cambria|caladea/i, 'Caladea'],
  [/georgia|gelasio/i, 'Gelasio'],
  [/open ?sans(?! ?cond)/i, 'OpenSans'],
  [/roboto(?! ?(cond|slab|serif))/i, 'Roboto'],
  [/robotos(lab|erif)/i, 'Tinos'],
  [/calibri|carlito|lato|corbel|candara/i, 'Carlito'],
  [/arial|helvet|arimo|sans|verdana|tahoma|segoe|roboto|inter|gothic|frutiger|univers/i, 'Arimo'],
  [/futura|myriad|avenir|gill|meta|trebuchet|lucida|optima|franklin|nimbussan|^cmss/i, 'Arimo'],
  [/times|tinos|serif|garamond|bookman|bookantiqua|minion|palat/i, 'Tinos'],
  [/newroman|lmroman|nimbusrom|palladio|termes|stix|century|schlbk|bodoni|baskerville/i, 'Tinos'],
  [/caslon|didot|^cm(r|bx|ti|mi|sl|csc)\d|^sf(rm|ti|bx|sl)\d/i, 'Tinos']
];

/**
 * For `PDFDocument.registerFontkit`. The copy of fontkit that belongs to pdf-lib
 * loses letters when it cuts these fonts down to the characters in use; the
 * current one does not, but hands its result over in another way.
 */
export const fontMaker = {
  create(bytes) {
    const font = fontkit.create(Buffer.from(bytes));
    const createSubset = font.createSubset.bind(font);
    font.createSubset = () => {
      const subset = createSubset();
      subset.encodeStream = () => {
        const stream = {
          on(event, listener) {
            if (event === 'data') listener(subset.encode());
            if (event === 'end') listener();
            return stream;
          }
        };
        return stream;
      };
      return subset;
    };
    return font;
  }
};

const files = new Map();
const fonts = new Map();

let ownFonts = [];
const ownKeys = new Map();

/**
 * The uploaded fonts for the file that is written now. A worker writes one file.
 *
 * @param {Array<Object>} list - As `ownFontsFor` returns them, with their `bytes`.
 */
export function useOwnFonts(list) {
  ownFonts = list;
  ownKeys.clear();
  for (const { id, bytes } of list) files.set(`own:${id}`, Buffer.from(bytes));
}

/** @returns {string|null} The key of the uploaded font for a font of the file. */
export function ownFontFor({ name, isBold, isItalic }) {
  if (!ownFonts.length) return null;
  const wanted = `${name}|${Boolean(isBold)}|${Boolean(isItalic)}`;
  if (!ownKeys.has(wanted)) {
    const font = findFont(ownFonts, { name, isBold, isItalic });
    ownKeys.set(wanted, font && `own:${font.id}`);
  }
  return ownKeys.get(wanted);
}

function fileOf(family, face) {
  if (family.startsWith('DejaVu')) {
    const suffix = (family === 'DejaVuSerif' ? SERIF_FACES : DEJAVU_FACES)[face];
    return path.join(folderOf('dejavu-fonts-ttf'), 'ttf', `${family}${suffix}.ttf`);
  }
  const folder = folderOf(`@expo-google-fonts/${PACKAGES[family] || family.toLowerCase()}`);
  return path.join(folder, FACES[face], `${family}_${FACES[face]}.ttf`);
}

/** The bytes of a font, to put it into a file. */
export function bytesOf(key) {
  if (!files.has(key)) {
    const [family, face] = key.split(':');
    files.set(key, readFileSync(fileOf(family, Number(face))));
  }
  return files.get(key);
}

function fontOf(key) {
  if (!fonts.has(key)) {
    const font = fontkit.create(bytesOf(key));
    fonts.set(key, { font, widths: new Map() });
  }
  return fonts.get(key);
}

/** @returns {number|null} The width for a font size of 1, or null when the font lacks the character. */
function widthIn(key, code) {
  const { font, widths } = fontOf(key);
  if (!widths.has(code)) {
    widths.set(
      code,
      font.hasGlyphForCodePoint(code)
        ? font.glyphForCodePoint(code).advanceWidth / font.unitsPerEm
        : null
    );
  }
  return widths.get(code);
}

/** The family that stands in for a font of the file. */
export function familyFor({ name, isSerif, isFixed }) {
  const known = FAMILIES.find(([pattern]) => pattern.test(name));
  if (known) return known[1];
  if (isFixed) return CODE;
  return isSerif ? 'Tinos' : 'Arimo';
}

/**
 * A text as pieces that one font can write.
 *
 * @param {string} text
 * @param {{ family: string, isBold: boolean, isItalic: boolean, own?: string|null }} style - `own`
 *   is the key of an uploaded font, which comes first.
 * @returns {Array<{ key: string, text: string, width: number }>} `key` names the font, `width` is for
 *   a font size of 1. A character no font has is left out of them, and `isMissing` is set.
 */
export function shape(text, { family, isBold, isItalic, own }) {
  const face = (isBold ? 1 : 0) + (isItalic ? 2 : 0);
  const families = [family, ...(FALLBACKS[family] || ['DejaVuSans'])];
  const keys = [...families.map(name => `${name}:${face}`), 'DejaVuSans:0'];
  if (own) keys.unshift(own);
  const otherKeys = LATIN_ONLY.has(family) ? keys.filter(key => key !== `${family}:${face}`) : keys;
  const pieces = [];
  for (const char of text) {
    const code = char.codePointAt(0);
    const candidates = GREEK_OR_CYRILLIC.test(char) ? otherKeys : keys;
    const key = candidates.find(candidate => widthIn(candidate, code) !== null);
    if (!key) {
      pieces.isMissing = true;
      continue;
    }
    const width = widthIn(key, code);
    const before = pieces[pieces.length - 1];
    if (before?.key === key) {
      before.text += char;
      before.width += width;
    } else {
      pieces.push({ key, text: char, width });
    }
  }
  return pieces;
}

/** @returns {number} The width of a text for a font size of 1. */
export const widthOf = (text, style) =>
  shape(text, style).reduce((sum, { width }) => sum + width, 0);
