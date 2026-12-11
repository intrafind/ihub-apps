// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef } from 'react';
import { applyThemeStyles, ensureThemeStylesheet } from './loadThemeStylesheet';

/**
 * Keeps the customer theme on the page in step with the UI configuration:
 * the `/api/theme.css` link and the admin's custom CSS, both at the end of
 * `<head>` (see `loadThemeStylesheet.js` for the order and why).
 *
 * The first UI config keeps the stylesheet index.html already loaded: it was
 * made from the same theme, so it is not requested again. When the theme
 * changes after that (an admin save refreshes the UI config), the stylesheet
 * URL gets a new cache buster. A change of the custom CSS alone only replaces
 * the `<style>`: `/api/theme.css` holds the theme variables, not the custom CSS.
 * Either way both elements move to the end of `<head>` again.
 *
 * The elements are left in place on unmount on purpose: the theme belongs to
 * the document, and the Nextcloud embed swaps the app for its login gate,
 * which must keep the customer's colours.
 *
 * @param {Object|null} uiConfig - The UI configuration, or null while loading
 * @returns {void}
 * @example
 * function UIConfigProvider({ children }) {
 *   const [uiConfig] = useState(null);
 *   useThemeStyles(uiConfig);
 *   …
 * }
 */
export default function useThemeStyles(uiConfig) {
  const loaded = Boolean(uiConfig);
  const theme = uiConfig?.theme;
  const customCss = uiConfig?.customStyles?.css;
  // The theme by content: a refreshed UI config is a new object even when the
  // theme did not change, and only a change needs a new stylesheet.
  const themeKey = JSON.stringify(theme ?? null);
  // The theme the stylesheet on the page was made from; undefined until the
  // first UI config arrives.
  const appliedThemeKeyRef = useRef(undefined);

  // At once, before the UI config arrives (and even when it fails): the
  // customer colours must not wait for /api/configs/ui.
  useEffect(() => {
    ensureThemeStylesheet();
  }, []);

  useEffect(() => {
    if (!loaded) return;
    const firstConfig = appliedThemeKeyRef.current === undefined;
    const themeChanged = !firstConfig && appliedThemeKeyRef.current !== themeKey;
    appliedThemeKeyRef.current = themeKey;
    // The theme itself is read by the server, not here.
    applyThemeStyles({ customStyles: { css: customCss } }, themeChanged ? Date.now() : undefined);
  }, [loaded, themeKey, customCss]);
}
