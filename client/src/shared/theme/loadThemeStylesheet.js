// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Puts the customer theme on the page: the `/api/theme.css` variables and the
 * admin's custom CSS, on every client surface (web app, Office task pane,
 * browser-extension side panel, Nextcloud embed).
 *
 * Order in `<head>`, last wins for equal specificity:
 *
 *   app CSS (tokens.css via tailwind.css)
 *   <link id="ih-theme-css">      /api/theme.css — the `--ih-*` variables
 *   <style id="admin-custom-styles"> customStyles.css from ui.json
 *
 * Both elements are (re)appended at the end of `<head>` on every call, so
 * they stay behind stylesheets that were added in the meantime. The theme
 * variables do not depend on the order (they use higher-specificity
 * selectors, see server/routes/themeRoutes.js); the custom CSS does, and
 * coming last is also what lets its own `@import` rules work.
 *
 * The URL comes from `buildApiUrl()`, which honours the base path and the
 * extension's absolute API origin (`setApiBaseUrlOverride`).
 *
 * @module shared/theme/loadThemeStylesheet
 */

import { buildApiUrl, buildAssetUrl } from '../../utils/runtimeBasePath';
import { applyLookFromUiConfig, applyLookToDocument, getStoredLook } from '../../utils/look';
import { applyStoredContrast } from '../../utils/contrastPreference';

/** Id of the `<link>` that loads `/api/theme.css`. */
export const THEME_STYLESHEET_ID = 'ih-theme-css';

/** Id of the `<style>` that holds the admin's custom CSS. */
export const CUSTOM_STYLES_ID = 'admin-custom-styles';

/**
 * The URL of the theme stylesheet.
 * @param {string|number} [version] - Cache buster; changes when the theme changes
 * @returns {string}
 */
export function themeStylesheetUrl(version) {
  const url = buildApiUrl('theme.css');
  return version === undefined ? url : `${url}?v=${encodeURIComponent(String(version))}`;
}

/**
 * Creates or updates the theme `<link>` and moves it to the end of `<head>`.
 *
 * @param {string} [href] - Stylesheet URL; defaults to `themeStylesheetUrl()`
 * @returns {HTMLLinkElement|null} the link, or null outside a browser
 * @example
 * ensureThemeStylesheet(); // Office task pane, before the UI config is loaded
 */
export function ensureThemeStylesheet(href = themeStylesheetUrl()) {
  if (typeof document === 'undefined') return null;
  let link = document.getElementById(THEME_STYLESHEET_ID);
  if (!link) {
    link = document.createElement('link');
    link.id = THEME_STYLESHEET_ID;
    link.rel = 'stylesheet';
  }
  if (link.getAttribute('href') !== href) link.setAttribute('href', href);
  document.head.appendChild(link);
  return link;
}

/**
 * Sets the admin's custom CSS as the last `<style>` in `<head>`, or removes
 * it when there is none.
 *
 * @param {string|null|undefined} css - `ui.json` `customStyles.css`
 * @returns {HTMLStyleElement|null} the style element, or null when removed
 */
export function applyCustomStyles(css) {
  if (typeof document === 'undefined') return null;
  const existing = document.getElementById(CUSTOM_STYLES_ID);
  if (!css || typeof css !== 'string') {
    existing?.remove();
    return null;
  }
  const style = existing || document.createElement('style');
  style.id = CUSTOM_STYLES_ID;
  if (style.textContent !== css) style.textContent = css;
  document.head.appendChild(style);
  return style;
}

/**
 * Applies a loaded UI configuration: theme stylesheet first, custom CSS last.
 *
 * @param {Object|null|undefined} uiConfig - The `/api/configs/ui` response
 * @param {string|number} [version] - Cache buster for the stylesheet
 * @returns {void}
 */
export function applyThemeStyles(uiConfig, version) {
  ensureThemeStylesheet(themeStylesheetUrl(version));
  applyCustomStyles(uiConfig?.customStyles?.css);
}

/** Id of the `<link>` that declares the Lato faces of the IntraFind look. */
export const LOOK_FONT_STYLESHEET_ID = 'ih-lato-css';

/**
 * Declares the Lato faces (`public/fonts/Lato/lato.css`) on a surface whose
 * HTML does not link them (Office, extension, Nextcloud). Declaring costs
 * nothing: a browser downloads a face only when a page uses it.
 *
 * @returns {HTMLLinkElement|null} the link, or null outside a browser
 */
export function ensureLookFontStylesheet() {
  if (typeof document === 'undefined') return null;
  let link = document.getElementById(LOOK_FONT_STYLESHEET_ID);
  if (link) return link;
  link = document.createElement('link');
  link.id = LOOK_FONT_STYLESHEET_ID;
  link.rel = 'stylesheet';
  link.href = buildAssetUrl('/fonts/Lato/lato.css');
  document.head.appendChild(link);
  return link;
}

/**
 * Sets `<html data-surface="…">` for a whole embedded surface, so admins can
 * scope custom CSS to it (`[data-surface='office'] …`). Entry points call it
 * once, before React mounts; React pages use `useSurface()` instead.
 *
 * @param {'office'|'extension'|'nextcloud'} surface
 * @returns {void}
 */
export function markSurface(surface) {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-surface', surface);
}

/**
 * Loads the customer theme on an embedded surface that has no
 * `UIConfigProvider` (Office, extension, the Nextcloud login gate): the theme
 * stylesheet, the look (`<html data-look>`, utils/look.js), the enhanced
 * contrast choice and the custom CSS. The
 * stylesheet needs no sign-in and is added at once; the custom CSS follows
 * when the UI configuration arrives (the request shares the cache with the
 * one i18n makes). A failed request leaves the page on the theme variables
 * alone.
 *
 * @param {() => Promise<Object>} fetchUiConfig - Usually `fetchUIConfig` from `src/api`
 * @returns {Promise<void>}
 * @example
 * installExtensionAuth(config); // sets the API origin first
 * await loadEmbeddedTheme(fetchUIConfig);
 */
export async function loadEmbeddedTheme(fetchUiConfig) {
  ensureThemeStylesheet();
  ensureLookFontStylesheet();
  // These surfaces have no pre-paint script: start with the cached look and the
  // stored contrast choice, then take the look the server resolved.
  const cachedLook = getStoredLook();
  if (cachedLook) applyLookToDocument(cachedLook);
  applyStoredContrast();
  try {
    const uiConfig = await fetchUiConfig();
    applyLookFromUiConfig(uiConfig);
    applyCustomStyles(uiConfig?.customStyles?.css);
  } catch (error) {
    console.warn('Could not load the custom CSS of the theme:', error);
  }
}
