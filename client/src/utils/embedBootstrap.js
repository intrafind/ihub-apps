// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Applies what must be in place before the app starts: embed mode (`?embed=true`, or the
 * `data-ihub-embed` attribute of an embed page), the `mode` URL parameter (`family`, the hosted
 * mode, is the light scheme) and, in embed mode, the `language` URL parameter and the host theme
 * request (`hostTheme`, `hostOrigin`; `features/embed/hostThemeRequest.js`). {@link applySavedTheme} applies the saved theme for the web app.
 *
 * The i18n service reads the language and picks its storage at the moment it is imported, so this
 * has to have run by then. That is why `i18nService.js` imports this module: a dependency is
 * guaranteed to run before its importer, while the order of an entry point's other imports is not
 * (a production build puts shared modules in shared chunks that run before the entry chunk's own
 * code, so a bootstrap imported "first" by the entry runs last). Running before the first render
 * also means the page opens in the right theme and language instead of flashing the defaults.
 *
 * `header`, `footer` and `sidebar` need the router and are applied by `Layout` (see
 * `integrationSettings.js`); `language` outside embed mode is applied there too.
 */

import {
  activateEmbedMode,
  activateEmbedModeFromUrl,
  isEmbedDocument,
  isEmbedMode,
  setSessionValue
} from './embedMode';
import { parseLanguageParam } from './supportedLanguages';
import {
  applyThemeToDocument,
  getStoredPreference,
  parseModeParam,
  resolveIsDark,
  storePreference
} from './themePreference';
import { applyStoredContrast } from './contrastPreference';
import { applyLookToDocument, getStoredLook } from './look';
import { bootstrapHostTheme } from '../features/embed/hostThemeRequest';

// The key i18next's language detector caches the language under.
const I18NEXT_LANGUAGE_KEY = 'i18nextLng';

/**
 * Apply `embed`, `mode` and the embed-mode `language` from a URL, and the embed page attribute.
 *
 * Invalid values are ignored. In embed mode everything lands in `sessionStorage`; `localStorage`
 * stays untouched.
 *
 * @param {URLSearchParams|string} search - The URL's query string or its parsed parameters.
 */
export function bootstrapFromUrl(search) {
  const params = new URLSearchParams(search);
  // An embed page keeps its session across reloads, so it never resets it.
  const embedPage = isEmbedDocument();
  if (embedPage) {
    activateEmbedMode();
  }
  const embedUrl = activateEmbedModeFromUrl(params);
  // The stored flag alone is not enough outside a frame (see isEmbedMode), so this page's own
  // request counts too.
  const embedded = embedPage || embedUrl || isEmbedMode();

  // The i18n service reads this (instead of localStorage) when it initialises in embed mode.
  const language = parseLanguageParam(params.get('language'));
  if (embedded && language) {
    setSessionValue(I18NEXT_LANGUAGE_KEY, language);
  }

  // Outside embed mode `mode` is stored like a click on the dark-mode toggle.
  const mode = parseModeParam(params.get('mode'));
  if (mode) {
    storePreference(mode);
  }
  if (mode || embedded) {
    applyThemeToDocument(resolveIsDark(getStoredPreference()));
  }

  // The host theme bridge: remember `hostTheme=1&hostOrigin=…` and show neutral greys until the
  // host's colours arrive (at most a second).
  bootstrapHostTheme(params, embedded);
}

/**
 * Apply the saved light/dark preference to the document. The web app's entry point
 * (`src/index.jsx`) calls this before React's first render, so every route opens in the saved
 * theme, not only once a component that calls `useDarkMode` mounts (the admin's loading and
 * access screens have none). In embed mode it reads the tab's own preference, never the
 * direct-visit one in `localStorage`.
 *
 * It is deliberately not part of {@link bootstrapFromUrl}: the Outlook task pane and the browser
 * extension import this module too (through the i18n service), and they keep their own theme
 * (`features/office/utilities/officeTheme.js`), which this must not overwrite.
 */
export function applySavedTheme() {
  applyThemeToDocument(resolveIsDark(getStoredPreference()));
  // The cached look and the contrast choice (the pre-paint script in index.html
  // does this outside embed mode; doing it again is harmless). A look the
  // server wrote into <html> (`data-look`) is the current one and wins over the
  // cache, as in the pre-paint script, or a stale look shows until the UI
  // configuration arrives.
  const look = getStoredLook();
  if (look && !document.documentElement.hasAttribute('data-look')) applyLookToDocument(look);
  applyStoredContrast();
}

if (typeof window !== 'undefined') {
  bootstrapFromUrl(window.location.search);
}
