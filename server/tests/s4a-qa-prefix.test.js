// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * S4a QA: the edges of E4's prefix match (`browserFacets.js` `matchesPrefix`)
 * and of the body rules around it (`ifinderBrowserSchema.js`) that
 * `ifinderBrowserFacets.unit.test.js` does not pin: several combining marks,
 * the Turkish dotted and dotless i, full-width letters, pattern characters,
 * a prefix longer than the text, characters beyond the BMP, and how the
 * 100-character limit of `prefix` counts.
 *
 * The cases where the match was wrong (ß against ss in a longer text, a
 * combining mark with no precomposed letter) are in
 * `s4a-qa-prefix-expansion-and-raw-values.test.js`, not here.
 */
import { matchesPrefix } from '../services/integrations/ifinder/browserFacets.js';
import {
  IFINDER_MAX_FACET_PREFIX_LENGTH,
  ifinderFacetValuesBodySchema
} from '../validators/ifinderBrowserSchema.js';

describe('S4a QA: matchesPrefix', () => {
  test.each([
    ['a text with two combining marks (NFD), the plain prefix', 'Nguyễn Van', 'nguyen'],
    ['the composed text, the decomposed prefix', 'Nguyễn Van', 'nguyễn'],
    ['the dotted capital I against i', 'İstanbul', 'is'],
    ['full-width letters', 'Ｈｕｂｅｒｔ', 'hu'],
    ['a prefix as long as the text', 'Hubert', 'HÜBERT'],
    ['a character beyond the BMP after the prefix', 'Hu😀', 'hu']
  ])('Given %s, then they match', (_label, text, prefix) => {
    expect(matchesPrefix(text, prefix)).toBe(true);
  });

  test.each([
    ['the dotless ı against I: another letter in the root collation', 'Istanbul', 'ı'],
    ['a prefix longer than the text', 'Hu', 'hub'],
    ['the prefix inside the text', 'Schulz, Hugo', 'hugo'],
    ['a dot as a pattern', 'abc', '.'],
    ['a star as a pattern', 'abc', '.*'],
    ['a class as a pattern', 'abc', '[a-z]'],
    ['an emoji the text does not start with', '😀 Team', '😃']
  ])('Given %s, then they do not match', (_label, text, prefix) => {
    expect(matchesPrefix(text, prefix)).toBe(false);
  });

  test('Given a pattern character the text starts with, then it matches literally', () => {
    expect(matchesPrefix('(intern) Akte', '(')).toBe(true);
    expect(matchesPrefix('[a] Akte', '[a]')).toBe(true);
    expect(matchesPrefix('*star', '*')).toBe(true);
    expect(matchesPrefix('\\\\server', '\\')).toBe(true);
  });

  test('Given the same text and prefix, then the answer does not depend on the process locale or on the order of calls', () => {
    const first = ['Hünig', 'Hubert', 'Schulz'].map(text => matchesPrefix(text, 'hu'));
    const second = ['Schulz', 'Hubert', 'Hünig'].map(text => matchesPrefix(text, 'hu')).reverse();
    expect(first).toEqual([true, true, false]);
    expect(second).toEqual(first);
  });
});

describe('S4a QA: the length of prefix', () => {
  test('The limit is 100 (plan 4.2 E4)', () => {
    expect(IFINDER_MAX_FACET_PREFIX_LENGTH).toBe(100);
  });

  test.each([
    ['100 ASCII characters', 'p'.repeat(100), true],
    ['101 ASCII characters', 'p'.repeat(101), false],
    ['100 composed umlauts', 'ü'.repeat(100), true],
    [
      '100 characters beyond the BMP (200 UTF-16 units): counted as characters',
      '😀'.repeat(100),
      true
    ],
    ['101 characters beyond the BMP', '😀'.repeat(101), false]
  ])('Given a prefix of %s, then valid is %p', (_label, prefix, valid) => {
    expect(ifinderFacetValuesBodySchema.safeParse({ prefix }).success).toBe(valid);
  });

  test('Given a prefix with a regular expression in it, then the schema accepts it as text', () => {
    expect(ifinderFacetValuesBodySchema.parse({ prefix: '(a|b)*[^c]' })).toEqual({
      prefix: '(a|b)*[^c]'
    });
  });
});
