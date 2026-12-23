#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Write the widths of the characters of the usual Office fonts, for the check
 * whether a translated text fits. They are read from the free fonts that are
 * as wide as the Office fonts, so no font file has to be shipped:
 *
 *     node scripts/generate-font-widths.mjs [folder with the fonts]
 *
 * Needs Liberation, Carlito and Caladea (Debian: `fonts-liberation`,
 * `fonts-crosextra-carlito`, `fonts-crosextra-caladea`). Run it again only to
 * add a font or characters.
 */
import { globSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../server/package.json', import.meta.url));
const fontkit = require('@pdf-lib/fontkit');

const folder = process.argv[2] || '/usr/share/fonts';
const OUT = new URL('../server/services/translation/engine/fontWidths.json', import.meta.url);

/** Latin, Greek, Cyrillic, and the punctuation Office puts in while typing. */
const RANGES = [
  [0x20, 0x17f],
  [0x370, 0x3ff],
  [0x400, 0x45f],
  [0x2010, 0x2026],
  [0x20ac, 0x20ac]
];
const FACES = {
  arial: 'LiberationSans',
  times: 'LiberationSerif',
  calibri: 'Carlito',
  cambria: 'Caladea'
};

/** In thousandths of the font size; 0 for a character the font does not have. */
function widthsOf(fileName) {
  const [file] = globSync(`${folder}/**/${fileName}.ttf`);
  if (!file) throw new Error(`${fileName}.ttf was not found in ${folder}.`);
  const font = (fontkit.default || fontkit).create(readFileSync(file));
  return RANGES.flatMap(([from, to]) =>
    Array.from({ length: to - from + 1 }, (_, i) =>
      font.hasGlyphForCodePoint(from + i)
        ? Math.round((font.glyphForCodePoint(from + i).advanceWidth / font.unitsPerEm) * 1000)
        : 0
    )
  );
}

const faces = Object.fromEntries(
  Object.entries(FACES).map(([name, file]) => [
    name,
    { regular: widthsOf(`${file}-Regular`), bold: widthsOf(`${file}-Bold`) }
  ])
);
writeFileSync(OUT, `${JSON.stringify({ ranges: RANGES, faces })}\n`);
