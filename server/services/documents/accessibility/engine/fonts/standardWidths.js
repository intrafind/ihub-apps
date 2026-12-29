// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The widths of the standard fonts of PDF.
 *
 * A file may leave them out, because every reader knows them. The free fonts
 * have the same widths for letters and digits, but not for every sign.
 *
 * @module services/documents/accessibility/engine/fonts/standardWidths
 */
import { StandardFontEmbedder } from 'pdf-lib';

/** The names of the standard fonts, and the names readers take for the same fonts. */
const FAMILIES = [
  [
    /^(helvetica|arial(mt)?)(bold)?(italic|oblique)?(mt)?$/,
    ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique']
  ],
  [
    /^times(roman|newroman(ps)?(mt)?)?(bold)?(italic)?(mt)?$/,
    ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic']
  ],
  [
    /^courier(new(ps)?(mt)?)?(bold)?(italic|oblique)?(mt)?$/,
    ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique']
  ]
];

/**
 * Signs after which pdfium, the reader in Chrome, moves on by another width than the standard one,
 * when the file gives no widths. Measured with version 5.15 of pypdfium2.
 */
const OTHER_IN_CHROME = {
  Helvetica: '\u20ac\u203a\u00ab\u00bb',
  'Helvetica-Bold': '\u20ac@',
  'Helvetica-Oblique': '\u20ac@\u2039',
  'Helvetica-BoldOblique': '\u20ac@5\u00f8',
  'Times-Roman': '\u20ac',
  'Times-Bold': '\u20ac',
  'Times-BoldItalic': '\u20ac'
};

/**
 * @param {string} fontName Without the letters in front of a part of a font.
 * @returns {{ of: (glyphName: string|null) => number|null, isDisputed: (text: string|null) =>
 *   boolean }|null} Null for every other font.
 */
export function standardWidthsOf(fontName) {
  const text = fontName.replace(/[\s,_-]/g, '').toLowerCase();
  const family = FAMILIES.find(([pattern]) => pattern.test(text));
  if (!family) return null;
  const style = (/bold/.test(text) ? 1 : 0) + (/italic|oblique/.test(text) ? 2 : 0);
  const standardName = family[1][style];
  const { font } = StandardFontEmbedder.for(standardName);
  return {
    of: glyphName => (glyphName && font.getWidthOfGlyph(glyphName)) || null,
    isDisputed: text => Boolean(text) && (OTHER_IN_CHROME[standardName] ?? '').includes(text)
  };
}
