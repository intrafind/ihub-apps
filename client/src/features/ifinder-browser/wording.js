// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createContext, use, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * The words of the iFinder browser for its destination. The browser's texts
 * name a project ("Add 12 documents", "The project takes no more documents");
 * a destination that is not a project (the chat) names its own wording, and
 * every text it words differently lives under `ifinderBrowser.<wording>.*`,
 * mirroring the default key: `ifinderBrowser.chat.review.submitDocuments`
 * stands in for `ifinderBrowser.review.submitDocuments`. A text it does not
 * word differently is the default one, so a new browser text needs no copy.
 *
 * The browser provides the wording of its destination (`destination.wording`)
 * once, around everything it renders; its components translate through
 * {@link useBrowserTranslation}.
 *
 * @module features/ifinder-browser/wording
 */

/** The wording of the destination: `null` for a project, `'chat'` for the chat. */
export const BrowserWordingContext = createContext(null);

/** The namespace of the browser's texts. */
const PREFIX = 'ifinderBrowser.';

/**
 * The key a destination's wording translates `key` with: its own key when the
 * language has one (plural forms included, through `options.count`), else `key`.
 *
 * @param {{exists: (key: string, options?: Object) => boolean}} i18n
 * @param {string|null} wording
 * @param {unknown} key
 * @param {Object} [options]
 * @returns {unknown}
 *
 * @example
 * wordedKey(i18n, 'chat', 'ifinderBrowser.selection.addNow'); // 'ifinderBrowser.chat.selection.addNow'
 * wordedKey(i18n, 'chat', 'ifinderBrowser.results.preview');  // 'ifinderBrowser.results.preview'
 */
export function wordedKey(i18n, wording, key, options) {
  if (!wording || typeof key !== 'string' || !key.startsWith(PREFIX)) return key;
  const own = `${PREFIX}${wording}.${key.slice(PREFIX.length)}`;
  return i18n?.exists?.(own, options) ? own : key;
}

/**
 * `useTranslation()` for the browser's components: `t` reads the texts of the
 * destination's wording first ({@link wordedKey}). Without a wording it is
 * `useTranslation()` unchanged.
 *
 * @returns {ReturnType<typeof useTranslation>}
 */
export function useBrowserTranslation() {
  const translation = useTranslation();
  const wording = use(BrowserWordingContext);
  const { t, i18n } = translation;
  const worded = useMemo(() => {
    if (!wording) return t;
    return (key, ...rest) => {
      const options = rest.find(arg => arg && typeof arg === 'object');
      return t(wordedKey(i18n, wording, key, options), ...rest);
    };
  }, [t, i18n, wording]);
  return useMemo(() => {
    if (worded === t) return translation;
    return Object.assign([worded, i18n, translation.ready], { ...translation, t: worded });
  }, [translation, worded, t, i18n]);
}
