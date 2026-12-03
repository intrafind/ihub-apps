// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A `t` that reads the real English strings from `shared/i18n/en.json`. A
 * key missing there comes back as the key itself, so a test that looks for the
 * English text fails. A call with a fallback (`t(key, 'Fallback')` or a
 * `defaultValue`) skips that check: it gets the fallback when the key is
 * missing, as i18next does. It understands both call
 * shapes the client uses — `t(key, 'Fallback {{x}}', { x })` and
 * `t(key, { x, defaultValue })` — and i18next's `_one` / `_other` plurals.
 *
 * Use it from a `jest.mock` factory:
 *
 * @example
 * jest.mock('react-i18next', () => {
 *   const { enT } = require('./helpers/i18nMock');
 *   const translation = { t: enT, i18n: { language: 'en' } };
 *   return { useTranslation: () => translation };
 * });
 */
const en = require('../../../../shared/i18n/en.json');
const de = require('../../../../shared/i18n/de.json');
const { resolveTranslationRefsWith } = require('../../../../shared/translationRefs.js');

/**
 * A text of `dictionary` with its `$t(key)` references resolved, as i18next nests
 * them (`$t(product.nameShort)` becomes "iHub").
 *
 * @param {string} text
 * @param {Object} [dictionary] - The parsed `shared/i18n/<lang>.json`; English by default.
 * @returns {string}
 */
function resolveRefs(text, dictionary = en) {
  return resolveTranslationRefsWith(text, key =>
    key.split('.').reduce((node, part) => node?.[part], dictionary)
  );
}

/**
 * A `t` like `enT` over another dictionary.
 *
 * @param {Object} dictionary - The parsed `shared/i18n/<lang>.json`.
 * @returns {function(string, (string|Object)=, Object=): string}
 */
function makeT(dictionary) {
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], dictionary);
  return function translate(key, fallbackOrOptions, maybeOptions) {
    const options =
      fallbackOrOptions && typeof fallbackOrOptions === 'object'
        ? fallbackOrOptions
        : maybeOptions || {};
    const fallback =
      typeof fallbackOrOptions === 'string' ? fallbackOrOptions : options.defaultValue;
    let text = lookup(key);
    if (typeof text !== 'string' && typeof options.count === 'number') {
      text = lookup(`${key}_${options.count === 1 ? 'one' : 'other'}`);
    }
    if (typeof text !== 'string') text = fallback;
    if (typeof text !== 'string') return key;
    return resolveRefs(text, dictionary).replace(/\{\{(\w+)\}\}/g, (_, name) =>
      String(options[name] ?? '')
    );
  };
}

const lookup = key => key.split('.').reduce((node, part) => node?.[part], en);

/** Like `enT`, with the German strings of `shared/i18n/de.json`. */
const deT = makeT(de);

/**
 * @param {string} key
 * @param {string|Object} [fallbackOrOptions]
 * @param {Object} [maybeOptions]
 * @returns {string}
 */
function enT(key, fallbackOrOptions, maybeOptions) {
  const options =
    fallbackOrOptions && typeof fallbackOrOptions === 'object'
      ? fallbackOrOptions
      : maybeOptions || {};
  const fallback = typeof fallbackOrOptions === 'string' ? fallbackOrOptions : options.defaultValue;
  let text = lookup(key);
  if (typeof text !== 'string' && typeof options.count === 'number') {
    text = lookup(`${key}_${options.count === 1 ? 'one' : 'other'}`);
  }
  if (typeof text !== 'string') text = fallback;
  if (typeof text !== 'string') return key;
  return resolveRefs(text).replace(/\{\{(\w+)\}\}/g, (_, name) => String(options[name] ?? ''));
}

const wrappedTs = new WeakMap();

/**
 * A `t` like `translate` whose text has its `$t(key)` references resolved against
 * the English strings, as i18next nests them in a fallback text too. The same
 * `translate` always gets the same wrapper, so a stable `t` stays stable.
 *
 * @param {Function} translate
 * @returns {Function}
 */
function withRefs(translate) {
  if (!wrappedTs.has(translate)) {
    wrappedTs.set(translate, (...args) => {
      const text = translate(...args);
      return typeof text === 'string' ? resolveRefs(text) : text;
    });
  }
  return wrappedTs.get(translate);
}

/**
 * A `react-i18next` mock whose `useTranslation().t` resolves `$t(key)` references
 * (see `withRefs`). Wrap the module a test's `jest.mock` factory returns:
 *
 * @example
 * jest.mock('react-i18next', () =>
 *   require('./helpers/i18nMock').resolvingRefs({ useTranslation: () => ({ t: (k, d) => d }) })
 * );
 *
 * @param {Object} mockModule
 * @returns {Object}
 */
function resolvingRefs(mockModule) {
  return {
    ...mockModule,
    useTranslation: (...args) => {
      const translation = mockModule.useTranslation(...args);
      return { ...translation, t: withRefs(translation.t) };
    }
  };
}

module.exports = { enT, deT, makeT, resolveRefs, withRefs, resolvingRefs };
