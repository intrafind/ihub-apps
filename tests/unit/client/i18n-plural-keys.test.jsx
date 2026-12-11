// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import i18next from 'i18next';
import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';

/**
 * The client's i18next (v21+, JSON v4) picks plural forms by the `_one` /
 * `_other` suffixes. The old `_plural` suffix is never read, so a key that
 * used it said "Rate 4 star" to a screen reader.
 */

/** Every key path in |tree| that ends in `_plural`. */
function pluralKeys(tree, prefix = '') {
  return Object.entries(tree).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object') return pluralKeys(value, path);
    return key.endsWith('_plural') ? [path] : [];
  });
}

describe('i18n plural keys', () => {
  it.each([
    ['en', en],
    ['de', de]
  ])('%s has no `_plural` keys, which i18next v4 JSON ignores', (_language, messages) => {
    expect(pluralKeys(messages)).toEqual([]);
  });

  it('names the star buttons with the right plural in English and German', async () => {
    const instance = i18next.createInstance();
    await instance.init({
      lng: 'en',
      resources: { en: { translation: en }, de: { translation: de } }
    });
    expect(instance.t('starRating.rate', { count: 1 })).toBe('Rate 1 star');
    expect(instance.t('starRating.rate', { count: 4 })).toBe('Rate 4 stars');
    await instance.changeLanguage('de');
    expect(instance.t('starRating.rate', { count: 1 })).toBe('1 Stern bewerten');
    expect(instance.t('starRating.rate', { count: 4 })).toBe('4 Sterne bewerten');
  });
});
