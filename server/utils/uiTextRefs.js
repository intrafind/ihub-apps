// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Server-side resolution of `$t(key)` references in ui.json text (site title, PWA
 * name, ...). The merged locale data (built-in texts plus the admin's overrides
 * from Admin → Localization) is the source, so renaming `product.name` there
 * reaches the PWA manifest and the sign-in screen the same way it reaches the app.
 */

import configCache from '../configCache.js';
import { resolveTranslationRefsWith } from '../../shared/translationRefs.js';
import { getLocalizedString } from './localize.js';
import builtInEnglish from '../../shared/i18n/en.json' with { type: 'json' };

function platformDefaultLanguage() {
  try {
    return configCache.getPlatform()?.defaultLanguage || 'en';
  } catch {
    return 'en';
  }
}

function getPath(object, key) {
  return key
    .split('.')
    .reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), object);
}

/**
 * A lookup that tries the language, then the platform default language, then English.
 * @param {string} language
 * @returns {(key: string) => (string|undefined)}
 */
export function createTranslationLookup(language = 'en') {
  const languages = [...new Set([language, platformDefaultLanguage(), 'en'])];
  return key => {
    for (const lang of languages) {
      let value;
      try {
        value = getPath(configCache.getLocalizations(lang)?.data, key);
      } catch {
        value = undefined;
      }
      if (typeof value === 'string' && value !== '') return value;
    }
    // Before the locales are loaded (and in tests): the built-in English text.
    const builtIn = getPath(builtInEnglish, key);
    return typeof builtIn === 'string' && builtIn !== '' ? builtIn : undefined;
  };
}

/** Resolve the `$t()` references in one string. */
export function resolveUiRefs(text, language = 'en') {
  return resolveTranslationRefsWith(text, createTranslationLookup(language));
}

/**
 * Resolve a ui.json text that is a plain string or a `{ lang: text }` map to the
 * text a visitor reading `language` sees. Empty results become `fallback`, so a
 * missing translation never shows a key or an empty name.
 */
export function resolveUiText(value, language = 'en', fallback = '') {
  const text = resolveUiRefs(getLocalizedString(value, language, undefined, ''), language).trim();
  return text || fallback;
}

/** First language of an `Accept-Language` header, reduced to its primary subtag. */
export function pickRequestLanguage(req) {
  const header = req?.headers?.['accept-language'];
  const primary = typeof header === 'string' ? header.split(',')[0]?.split(';')[0]?.trim() : '';
  return primary ? primary.split('-')[0].toLowerCase() : platformDefaultLanguage();
}

/** The text when the product name resolves to nothing. */
export const FALLBACK_PRODUCT_NAME = 'iHub Apps';

/** The product name (`product.name`) in `language`, never empty. */
export function productName(language = 'en') {
  return resolveUiRefs('$t(product.name)', language).trim() || FALLBACK_PRODUCT_NAME;
}

/** The short product name (`product.nameShort`) in `language`, never empty. */
export function productShortName(language = 'en') {
  return resolveUiRefs('$t(product.nameShort)', language).trim() || 'iHub';
}

/**
 * A `{ lang: text }` map (or a plain string) with the `$t()` references of each
 * text resolved in that text's language. For config sent to a client or into an
 * external manifest, which cannot resolve references itself.
 *
 * @param {*} value
 * @returns {*}
 */
export function resolveLocalizedRefs(value) {
  if (typeof value === 'string') return resolveUiRefs(value, platformDefaultLanguage());
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([language, text]) => [language, resolveUiRefs(text, language)])
  );
}
