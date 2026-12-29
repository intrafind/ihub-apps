// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The free fonts the accessibility repair puts into a PDF that only names its
 * fonts. All of them come with packages the server has anyway.
 *
 * @module services/documents/accessibility/fontPrograms
 */
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { bytesOf, familyFor } from '../../translation/engine/pdfFonts.js';

const require = createRequire(import.meta.url);

/** Fonts of pictures. They come from pdfium, under its BSD licence. */
const PICTURES = [
  [/dingbats/i, 'FoxitDingbats.pfb'],
  [/^symbol/i, 'FoxitSymbol.pfb']
];
/** Has nearly all signs, also those of Wingdings and Webdings. */
const SIGNS = /wingding|webding|dejavu/i;
const BOLD = /bold|black|heavy|demi/i;
const ITALIC = /italic|oblique/i;
const pictures = new Map();

/**
 * @param {string} name - As the file names it, such as `Arial,Bold`.
 * @param {{ isBold?: boolean, isItalic?: boolean, isSerif?: boolean, isFixed?: boolean }} [looks]
 * @returns {Promise<Uint8Array>}
 */
export async function fontProgram(name, looks = {}) {
  const picture = PICTURES.find(([pattern]) => pattern.test(name));
  if (picture) {
    const [, file] = picture;
    if (!pictures.has(file)) {
      const folder = path.dirname(require.resolve('pdfjs-dist/package.json'));
      pictures.set(file, readFile(path.join(folder, 'standard_fonts', file)));
    }
    return new Uint8Array(await pictures.get(file));
  }
  const isBold = looks.isBold ?? BOLD.test(name);
  const isItalic = looks.isItalic ?? ITALIC.test(name);
  const plain = name.replace(/[\s,_-]/g, '');
  const family = SIGNS.test(name) ? 'DejaVuSans' : familyFor({ name: plain, ...looks });
  const face = SIGNS.test(name) ? 0 : (isBold ? 1 : 0) + (isItalic ? 2 : 0);
  return new Uint8Array(bytesOf(`${family}:${face}`));
}
