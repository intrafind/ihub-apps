// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * UI-config text (ui.json) can refer to a translation key with `$t(key)`, the
 * same syntax the built-in translations use to share one text. The shipped
 * header tagline is `$t(product.tagline)` and the shipped footer text is
 * `$t(footer.legal)`, so an admin changes them under Admin → Translations
 * instead of editing ui.json per language.
 */
import { TRANSLATION_REF_PATTERN } from '../../../shared/translationRefs.js';
import { getLocalizedContent } from './localizeContent';

const REFERENCE = TRANSLATION_REF_PATTERN;

/**
 * Replace every `$t(key)` in `text` with the translation of `key`. A key that
 * has no translation becomes an empty string, never the key itself. Text
 * without a reference is returned as it is.
 *
 * @param {*} text - A string from the UI config; anything else is returned unchanged.
 * @param {(key: string, options?: object) => string} t - The i18next `t` function.
 * @param {object} [options] - Values for the placeholders of the referenced texts, e.g. `{ year }`.
 * @returns {*}
 */
export function resolveTranslationRefs(text, t, options = {}) {
  if (typeof text !== 'string' || !text.includes('$t(')) return text;
  return text.replace(REFERENCE, (_match, key) => t(key, { ...options, defaultValue: '' }));
}

/**
 * A ui.json text (a string or a `{ lang: text }` map) in `language`, with its
 * `$t(key)` references resolved. The shipped header brand is
 * `$t(product.nameShort)` + ` $t(product.nameAdditive)`, so renaming the product
 * under Admin → Translations reaches it.
 *
 * @param {*} value - The ui.json value.
 * @param {string} language - The reader's language.
 * @param {(key: string, options?: object) => string} t - The i18next `t` function.
 * @returns {string}
 */
export function localizeUiText(value, language, t) {
  const text = resolveTranslationRefs(getLocalizedContent(value, language), t);
  return typeof text === 'string' ? text : '';
}
