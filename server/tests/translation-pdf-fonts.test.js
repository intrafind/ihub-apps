// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The fonts a translated PDF is written with (`engine/pdfFonts.js`). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bytesOf, familyFor, shape } from '../services/translation/engine/pdfFonts.js';

const FONTS = [
  ['ArialMT', 'Arimo'],
  ['Calibri-Bold', 'Carlito'],
  ['Cambria', 'Caladea'],
  ['CambriaMath', 'Caladea'],
  ['Georgia-Italic', 'Gelasio'],
  ['OpenSans-Regular', 'OpenSans'],
  ['Open Sans', 'OpenSans'],
  ['OpenSansCondensed-Light', 'Arimo'],
  ['Roboto-Medium', 'Roboto'],
  ['RobotoCondensed-Regular', 'Arimo'],
  ['RobotoMono-Regular', 'Cousine'],
  ['RobotoSlab-Bold', 'Tinos'],
  ['RobotoSerif-Regular', 'Tinos'],
  ['TimesNewRomanPSMT', 'Tinos'],
  ['Garamond', 'Tinos']
];

for (const [name, family] of FONTS) {
  test(`${name} is written with ${family}`, () => {
    assert.equal(familyFor({ name, isSerif: false, isFixed: false }), family);
  });
}

for (const family of new Set(FONTS.map(([, used]) => used))) {
  test(`${family} has a file for each face, and its own letters for our languages`, () => {
    for (const isBold of [false, true]) {
      for (const isItalic of [false, true]) {
        const pieces = shape('Größe déjà señal łódź ção 12 % €', { family, isBold, isItalic });
        assert.deepEqual(
          pieces.map(({ key }) => key),
          [`${family}:${(isBold ? 1 : 0) + (isItalic ? 2 : 0)}`]
        );
        assert.ok(bytesOf(pieces[0].key).length > 0);
      }
    }
  });

  test(`${family} writes Greek and Cyrillic words in one font each`, () => {
    for (const word of ['Ελληνικά', 'Перевод']) {
      const pieces = shape(word, { family, isBold: false, isItalic: false });
      assert.equal(pieces.length, 1, `${word}: ${pieces.map(({ key }) => key)}`);
      assert.ok(!pieces.isMissing);
    }
  });
}
