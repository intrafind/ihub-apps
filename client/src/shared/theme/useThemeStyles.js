// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';
import { applyThemeStyles, ensureThemeStylesheet } from './loadThemeStylesheet';

/**
 * Keeps the customer theme on the page in step with the UI configuration:
 * the `/api/theme.css` link and the admin's custom CSS, both at the end of
 * `<head>` (see `loadThemeStylesheet.js` for the order and why).
 *
 * When the theme or the custom CSS changes (an admin save refreshes the UI
 * config), the stylesheet URL gets a new cache buster and both elements move
 * to the end of `<head>` again.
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
  const loaded = uiConfig !== null && uiConfig !== undefined;
  const theme = uiConfig?.theme;
  const customCss = uiConfig?.customStyles?.css;

  // At once, before the UI config arrives (and even when it fails): the
  // customer colours must not wait for /api/configs/ui.
  useEffect(() => {
    ensureThemeStylesheet();
  }, []);

  useEffect(() => {
    if (!loaded) return;
    // `theme` is read by the server, not here; it is a dependency so that an
    // admin save that changes it loads the stylesheet again (new cache buster).
    applyThemeStyles({ theme, customStyles: { css: customCss } }, Date.now());
  }, [loaded, theme, customCss]);
}
