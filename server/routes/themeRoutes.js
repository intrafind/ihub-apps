// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Theme CSS Route
 *
 * GET /api/theme.css turns the `theme` section of `ui.json` into CSS custom
 * properties that the client token layer (`client/src/styles/tokens.css`)
 * reads. Docs: docs/ui.md (theme) and docs/design-tokens.md.
 *
 * Rules:
 * - A `--ih-*` variable is emitted only when its value differs from the
 *   shipped stock value (`STOCK_THEME_VALUES`). A stock value means "not
 *   customised": no variable, so the Classic token default applies and a
 *   stock install looks exactly as before.
 * - When a primary colour is customised, the derived primary ramp
 *   `--if-primary-50 … 950` is emitted too (`shared/theme/primaryRamp.js`), so
 *   every former indigo shade follows the customer's colour.
 * - Dark values that are not customised: the primary, its hover and the
 *   accent follow the light value; background, surface and text colours are
 *   reset to the Classic dark defaults (`initial` makes `var()` use its
 *   fallback), so a light page colour never leaks into dark mode.
 *
 * Specificity layers, so the order of the stylesheets no longer matters:
 *
 *   (0,1,0) token defaults in tokens.css        `:root`, `[data-theme='dark']`
 *   (0,1,1) admin theme from ui.json (here)      `html:root`, `html[data-theme="dark"]`
 *   (0,2,0) host theme bridge (reserved)         `:root[data-host-theme]`
 *   (0,3,1) theme.cssVariables escape hatch      `html:root:root:root`,
 *                                                `html:root:root[data-theme="dark"]`
 *
 * An imported iFinder theme (`theme.imported.tokens`, #4222) joins the admin
 * layer (`shared/theme/importedTheme.js`): tokens with a `theme.*` colour of
 * their own count as that colour unless the admin changed it (so an imported
 * primary feeds the ramp and dark mode like a customised `primaryColor`), the
 * font and radius apply in every mode, and the other tokens in light mode only
 * (`IMPORTED_LIGHT_SELECTOR`, also (0,1,1)). Order, weakest first: look →
 * imported tokens → `theme.*` colours an admin changed → `cssVariables`.
 *
 * The custom CSS (`customStyles.css`) is not part of this stylesheet: the
 * client injects it as the last <style> in <head> on every surface.
 */

import crypto from 'node:crypto';
import configCache from '../configCache.js';
import { buildServerPath } from '../utils/basePath.js';
import logger from '../utils/logger.js';
import {
  STOCK_THEME_VALUES,
  THEME_KEY_VARIABLES,
  isCustomisedThemeValue
} from '../../shared/theme/themeDefaults.js';
import { buildPrimaryRamp, derivedHoverExpression } from '../../shared/theme/primaryRamp.js';
import { importedThemeLayers } from '../../shared/theme/importedTheme.js';

export { STOCK_THEME_VALUES };

/** Selectors of the admin theme layer (0,1,1). */
export const THEME_SELECTORS = Object.freeze({
  light: 'html:root',
  dark: 'html[data-theme="dark"]'
});

/** Selectors of the `cssVariables` escape hatch (0,3,1): always wins. */
export const CSS_VARIABLE_SELECTORS = Object.freeze({
  light: 'html:root:root:root',
  dark: 'html:root:root[data-theme="dark"]'
});

/**
 * Selector of the imported tokens that apply in light mode only: the admin
 * layer's (0,1,1), but not in dark mode and not with enhanced contrast, whose
 * own values are stronger. `:not(:where(…))` adds no specificity.
 */
export const IMPORTED_LIGHT_SELECTOR =
  'html:root:not(:where([data-theme="dark"], [data-contrast="more"]))';

/** Dark keys that fall back to the light value when not customised. */
const DARK_INHERITS_LIGHT = new Set(['primaryColor', 'primaryDark', 'accentColor']);

/**
 * Sanitize CSS variable name to prevent injection
 * @param {string} name - Variable name
 * @returns {string|null} Sanitized name or null if invalid
 */
function sanitizeCSSName(name) {
  // Only allow alphanumeric, hyphens, and underscores
  const sanitized = String(name).replaceAll(/[^a-zA-Z0-9_-]/g, '');
  // Return null if sanitized name is empty
  return sanitized.length > 0 ? sanitized : null;
}

/**
 * Sanitize CSS value to prevent injection
 * @param {string} value - CSS value
 * @returns {string} Sanitized value
 */
function sanitizeCSSValue(value) {
  // Remove potentially dangerous characters and patterns
  return String(value)
    .replaceAll(/[;{}]/g, '') // Remove CSS structural characters
    .replaceAll('\\', '') // Remove backslashes
    .replaceAll(/[<>]/g, '') // Remove angle brackets
    .trim();
}

/**
 * Collects the customised `--ih-*` declarations of one mode.
 *
 * @param {'light'|'dark'} mode
 * @param {Object} values - `theme` (light) or `theme.darkMode` (dark)
 * @param {Object} lightValues - `theme`, to know what dark inherits
 * @param {Record<string, string>} [importedValues] - Light `theme.*` values an
 *   imported iFinder theme stands in for (`importedThemeLayers().themeValues`);
 *   they count as customised
 * @returns {Array<[string, string]>} `[name, value]` pairs, in key order
 */
function buildThemeDeclarations(mode, values, lightValues, importedValues = {}) {
  const declarations = [];
  const own = mode === 'light' ? importedValues : {};
  const customised = key =>
    own[key] !== undefined || isCustomisedThemeValue(mode, key, values?.[key]);
  const lightCustomised = key =>
    importedValues[key] !== undefined || isCustomisedThemeValue('light', key, lightValues?.[key]);

  for (const [key, variable] of Object.entries(THEME_KEY_VARIABLES)) {
    if (customised(key)) {
      const value = sanitizeCSSValue(own[key] ?? values[key]);
      if (value) declarations.push([variable, value]);
    } else if (key === 'primaryDark' && customised('primaryColor')) {
      // A new primary without its own hover colour: derive the hover from it,
      // or hover would stay Classic indigo next to the customer's colour.
      declarations.push([variable, derivedHoverExpression('--ih-primary')]);
    } else if (mode === 'dark' && !DARK_INHERITS_LIGHT.has(key) && lightCustomised(key)) {
      // Page and text colours are per mode: a light page colour must not
      // reach dark mode. `initial` lets the token fall back to Classic dark.
      declarations.push([variable, 'initial']);
    }
  }

  if (customised('primaryColor')) {
    for (const [name, value] of Object.entries(buildPrimaryRamp('--ih-primary'))) {
      declarations.push([name, value]);
    }
  }
  return declarations;
}

/**
 * Collects the sanitised `cssVariables` declarations.
 * @param {unknown} cssVariables - `theme.cssVariables` or `theme.darkMode.cssVariables`
 * @returns {Array<[string, string]>}
 */
function buildCssVariableDeclarations(cssVariables) {
  if (!cssVariables || typeof cssVariables !== 'object') return [];
  const declarations = [];
  for (const [name, value] of Object.entries(cssVariables)) {
    if (typeof value !== 'string') continue;
    const sanitizedName = sanitizeCSSName(name.replace(/^--/, ''));
    const sanitizedValue = sanitizeCSSValue(value);
    if (sanitizedName && sanitizedValue) declarations.push([`--${sanitizedName}`, sanitizedValue]);
  }
  return declarations;
}

/**
 * Renders one rule, or nothing when there are no declarations.
 * @param {string} selector
 * @param {Array<[string, string]>} declarations
 * @returns {string[]} lines
 */
function renderRule(selector, declarations) {
  if (declarations.length === 0) return [];
  return [`${selector} {`, ...declarations.map(([name, value]) => `  ${name}: ${value};`), '}', ''];
}

/**
 * Generate CSS from theme configuration.
 *
 * @param {Object} theme - `ui.json` `theme`
 * @returns {string} The CSS; only a comment when nothing is customised
 * @example
 * generateThemeCSS({ primaryColor: '#e30613' });
 * // html:root { --ih-primary: #e30613; --ih-primary-dark: color-mix(…); --if-primary-50: … }
 */
export function generateThemeCSS(theme) {
  if (!theme || typeof theme !== 'object') {
    return getDefaultThemeCSS();
  }
  const darkMode = theme.darkMode && typeof theme.darkMode === 'object' ? theme.darkMode : {};
  const imported = importedThemeLayers(theme);
  const toDeclarations = tokens =>
    Object.entries(tokens).map(([name, value]) => [name, sanitizeCSSValue(value)]);

  const lines = [
    ...renderRule(THEME_SELECTORS.light, [
      ...buildThemeDeclarations('light', theme, theme, imported.themeValues),
      ...toDeclarations(imported.allModes)
    ]),
    ...renderRule(IMPORTED_LIGHT_SELECTOR, toDeclarations(imported.light)),
    ...renderRule(
      THEME_SELECTORS.dark,
      buildThemeDeclarations('dark', darkMode, theme, imported.themeValues)
    ),
    ...renderRule(CSS_VARIABLE_SELECTORS.light, buildCssVariableDeclarations(theme.cssVariables)),
    ...renderRule(CSS_VARIABLE_SELECTORS.dark, buildCssVariableDeclarations(darkMode.cssVariables))
  ];

  if (lines.length === 0) return getDefaultThemeCSS();
  return lines.join('\n').trimEnd();
}

/**
 * The CSS for a theme with nothing customised: no variables, so every token
 * keeps its Classic default (`client/src/styles/tokens.css`).
 * @returns {string} A comment only
 */
export function getDefaultThemeCSS() {
  return '/* iHub theme: no customised theme values; the Classic token defaults apply. */';
}

/**
 * Generate ETag from theme configuration
 * @param {Object} theme - Theme configuration
 * @returns {string} ETag value
 */
function generateETag(theme) {
  const content = JSON.stringify(theme || {});
  const hash = crypto.createHash('md5').update(content).digest('hex').substring(0, 16);
  return `"theme-${hash}"`;
}

/**
 * Register theme routes
 * @param {Express} app - Express application instance
 */
export default function registerThemeRoutes(app) {
  /**
   * GET /api/theme.css
   * Returns dynamically generated CSS based on theme configuration
   */
  app.get(buildServerPath('/api/theme.css'), (req, res) => {
    try {
      // Get UI configuration
      const uiConfig = configCache.getUI();
      const theme = uiConfig?.data?.theme || {};

      // Only the variables: the custom CSS (`customStyles.css`) reaches the
      // page through one channel, a <style> the client appends last in <head>
      // (client/src/shared/theme/useThemeStyles.js), where its own @import
      // rules work and it wins over the app CSS.
      const fullCSS = generateThemeCSS(theme);

      // Generate ETag for caching
      const etag = generateETag({ theme });

      // Check If-None-Match header
      const ifNoneMatch = req.get('If-None-Match');
      if (ifNoneMatch === etag) {
        return res.status(304).end();
      }

      // Set response headers
      res.set({
        'Content-Type': 'text/css; charset=utf-8',
        'Cache-Control': 'no-cache, must-revalidate',
        ETag: etag,
        'X-Content-Type-Options': 'nosniff'
      });

      res.send(fullCSS);
    } catch (error) {
      logger.error('Error generating theme CSS', { component: 'Theme', error });

      // Return default CSS on error
      res.set({
        'Content-Type': 'text/css; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      res.send(getDefaultThemeCSS());
    }
  });
}
