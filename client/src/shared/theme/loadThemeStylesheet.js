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
 * Both elements are (re)appended at the end of `<head>` on every call, and a
 * MutationObserver keeps the custom CSS behind stylesheets added later. The theme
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
import { isElementEmbed } from '../../utils/elementEmbed';
import { applyLookFromUiConfig, applyLookToDocument, getStoredLook } from '../../utils/look';

/** Id of the `<link>` that loads `/api/theme.css`. */
export const THEME_STYLESHEET_ID = 'ih-theme-css';

/** Id of the `<style>` that holds the admin's custom CSS. */
export const CUSTOM_STYLES_ID = 'admin-custom-styles';

/**
 * The URL of the theme stylesheet. In a host page (`<ihub-app>`) the variables
 * are set on the element, where the package's scoped CSS sets their defaults.
 * @param {string|number} [version] - Cache buster; changes when the theme changes
 * @returns {string}
 */
export function themeStylesheetUrl(version) {
  const params = new URLSearchParams();
  if (isElementEmbed()) params.set('scope', 'element');
  if (version !== undefined) params.set('v', String(version));
  const query = params.toString();
  return `${buildApiUrl('theme.css')}${query && `?${query}`}`;
}

/**
 * Creates or updates the theme `<link>` and moves it to the end of `<head>`.
 *
 * Without `href`, an existing link keeps its URL (the one the inline script in
 * `client/index.html` adds, or one added earlier), so the stylesheet is not fetched
 * twice; a new link gets `themeStylesheetUrl()`.
 *
 * @param {string} [href] - Stylesheet URL
 * @returns {HTMLLinkElement|null} the link, or null outside a browser
 * @example
 * ensureThemeStylesheet(); // Office task pane, before the UI config is loaded
 */
export function ensureThemeStylesheet(href) {
  if (typeof document === 'undefined') return null;
  let link = document.getElementById(THEME_STYLESHEET_ID);
  if (!link) {
    link = document.createElement('link');
    link.id = THEME_STYLESHEET_ID;
    link.rel = 'stylesheet';
  }
  const target = href ?? (link.getAttribute('href') ? null : themeStylesheetUrl());
  if (target && link.getAttribute('href') !== target) link.setAttribute('href', target);
  document.head.appendChild(link);
  keepCustomStylesLast();
  return link;
}

let headObserver = null;

/**
 * Moves the custom CSS `<style>` back to the end of `<head>` when it is no
 * longer last. Moving an element that is already last is skipped, so the
 * observer below never reacts to its own move.
 */
function keepCustomStylesLast() {
  const style = document.getElementById(CUSTOM_STYLES_ID);
  if (style && document.head.lastElementChild !== style) document.head.appendChild(style);
}

/**
 * Watches `<head>` for stylesheets added later (lazy chunks, libraries) and
 * keeps the custom CSS behind them, so it still wins for equal specificity.
 * One observer per document; it reacts only to added `<style>` and
 * `<link rel="stylesheet">` elements other than the custom CSS itself.
 */
function watchHead() {
  if (headObserver || typeof MutationObserver === 'undefined') return;
  headObserver = new MutationObserver(records => {
    const stylesheetAdded = records.some(record =>
      [...record.addedNodes].some(
        node =>
          node.id !== CUSTOM_STYLES_ID &&
          (node.nodeName === 'STYLE' ||
            (node.nodeName === 'LINK' && /\bstylesheet\b/i.test(node.rel || '')))
      )
    );
    if (stylesheetAdded) keepCustomStylesLast();
  });
  headObserver.observe(document.head, { childList: true });
}

/**
 * Sets the admin's custom CSS as the last `<style>` in `<head>`, or removes
 * it when there is none. It stays last while other stylesheets are added.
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
  watchHead();
  return style;
}

/**
 * Applies a loaded UI configuration: theme stylesheet first, custom CSS last.
 *
 * @param {Object|null|undefined} uiConfig - The `/api/configs/ui` response
 * @param {string|number} [version] - Cache buster for the stylesheet. Without
 *   one, the link keeps the URL it has (index.html's `api/theme.css`), so the
 *   stylesheet the page already loaded is not requested again.
 * @returns {void}
 */
export function applyThemeStyles(uiConfig, version) {
  ensureThemeStylesheet(version === undefined ? undefined : themeStylesheetUrl(version));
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
 * stylesheet, the look (`<html data-look>`, utils/look.js) and the custom
 * CSS. The stylesheet needs no sign-in and is added at once; the custom CSS follows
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
  // These surfaces have no pre-paint script: start with the cached look (the
  // default look when none is cached), then take the look the server resolved.
  applyLookToDocument(getStoredLook());
  try {
    const uiConfig = await fetchUiConfig();
    applyLookFromUiConfig(uiConfig);
    applyCustomStyles(uiConfig?.customStyles?.css);
  } catch (error) {
    // Only a status or code: the error object of a failed request can carry
    // the request headers, including the Authorization header.
    const reason = error?.response?.status ?? error?.status ?? error?.code ?? error?.name;
    console.warn(`Could not load the custom CSS of the theme (${reason ?? 'unknown error'}).`);
  }
}
