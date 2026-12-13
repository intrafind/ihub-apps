// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Validation of the colour keys of `ui.json` `theme`.
 *
 * Used by the admin UI-config save (`server/routes/admin/ui.js`, 400 on an
 * invalid colour), by `/api/theme.css` (an invalid stored value is skipped)
 * and by the Style Editor (inline error, save blocked), so all three agree.
 *
 * @module shared/theme/themeValidation
 */

import { isSafeCssColor } from './contrast.js';
import { THEME_KEY_VARIABLES, isCustomisedThemeValue } from './themeDefaults.js';

/** The colour keys of `theme` and `theme.darkMode`. */
export const THEME_COLOR_KEYS = Object.freeze(Object.keys(THEME_KEY_VARIABLES));

/**
 * Whether a theme colour value is acceptable: empty (not set) or a safe CSS colour.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidThemeColor(value) {
  if (value === undefined || value === null || value === '') return true;
  return isSafeCssColor(value);
}

/**
 * `var(--name)` or `var(--name, fallback)`; the fallback is checked separately.
 * The function name is case-insensitive in CSS (`VAR(--brand)`), the property
 * name is not, so only `var` is matched in any letter case.
 */
const VAR_REFERENCE_RE = /^[vV][aA][rR]\(\s*--[a-zA-Z0-9_-]+\s*(?:,\s*(.+?)\s*)?\)$/;

/**
 * Whether a value is a `var()` reference to another custom property, which
 * only the browser can resolve.
 * @param {unknown} value
 * @returns {boolean}
 * @example
 * isVarReference('VAR(--brand, #e30613)'); // true
 */
export function isVarReference(value) {
  return typeof value === 'string' && VAR_REFERENCE_RE.test(value.trim());
}

/**
 * Whether a `cssVariables` override of a theme colour (`ih-primary` …) is
 * acceptable: a theme colour ({@link isValidThemeColor}) or a reference to
 * another custom property, such as `var(--brand)` or `var(--brand, #e30613)`,
 * whose fallback is a CSS colour. The browser resolves the reference.
 * @param {unknown} value
 * @returns {boolean}
 * @example
 * isValidThemeColorOverride('var(--brand)'); // true
 * isValidThemeColorOverride('e30613'); // false
 */
export function isValidThemeColorOverride(value) {
  if (isValidThemeColor(value)) return true;
  if (typeof value !== 'string' || value.length > 200) return false;
  const match = VAR_REFERENCE_RE.exec(value.trim());
  return Boolean(match) && (match[1] === undefined || isSafeCssColor(match[1]));
}

/**
 * @typedef {Object} ThemeColorProblem
 * @property {string} pointer - RFC 6901 pointer into the UI config, e.g. `/theme/darkMode/primaryColor`
 * @property {'INVALID_COLOR'} code
 * @property {string} message
 * @property {'light'|'dark'} mode
 * @property {string} key - e.g. `primaryColor`
 */

/**
 * Lists every theme colour that is set but not a valid CSS colour.
 *
 * @param {Object} [theme] - `ui.json` `theme`
 * @returns {ThemeColorProblem[]} empty when everything is valid
 * @example
 * findInvalidThemeColors({ primaryColor: 'e30613' });
 * // [{ pointer: '/theme/primaryColor', code: 'INVALID_COLOR', … }]
 */
export function findInvalidThemeColors(theme) {
  if (!theme || typeof theme !== 'object') return [];
  const problems = [];
  const check = (values, mode, basePointer) => {
    if (!values || typeof values !== 'object') return;
    for (const key of THEME_COLOR_KEYS) {
      if (isValidThemeColor(values[key])) continue;
      problems.push({
        pointer: `${basePointer}/${key}`,
        code: 'INVALID_COLOR',
        message: `${key} is not a CSS colour, such as #e30613`,
        mode,
        key
      });
    }
  };
  // `cssVariables` that override a theme colour (`ih-primary` …) feed the same
  // tokens and the primary ramp, so they need a valid colour or a `var()`
  // reference to one. Other variables stay free-form.
  const checkVariables = (variables, mode, basePointer) => {
    if (!variables || typeof variables !== 'object') return;
    for (const [name, value] of Object.entries(variables)) {
      if (!isThemeColorVariable(name) || isValidThemeColorOverride(value)) continue;
      problems.push({
        pointer: `${basePointer}/${escapePointer(name)}`,
        code: 'INVALID_COLOR',
        message: `${name} is not a CSS colour or var() reference, such as #e30613 or var(--brand)`,
        mode,
        key: name
      });
    }
  };
  check(theme, 'light', '/theme');
  check(theme.darkMode, 'dark', '/theme/darkMode');
  checkVariables(theme.cssVariables, 'light', '/theme/cssVariables');
  checkVariables(theme.darkMode?.cssVariables, 'dark', '/theme/darkMode/cssVariables');
  return problems;
}

/** The `--ih-*` variables the theme colour keys set, e.g. `--ih-primary`. */
const THEME_COLOR_VARIABLES = new Set(Object.values(THEME_KEY_VARIABLES));

/**
 * The custom property a `cssVariables` key is emitted as: everything outside
 * `[a-zA-Z0-9_-]` removed, one leading `--` dropped and added back. `/api/theme.css`,
 * the save check and the contrast estimate all judge a key by this name, so a
 * key such as `ih-primary:` is treated as the `--ih-primary` it becomes.
 *
 * @param {unknown} name - a `cssVariables` key, e.g. `ih-primary` or `--brand`
 * @returns {string|null} e.g. `--ih-primary`; null when nothing is left
 * @example
 * emittedCssVariableName('ih-primary:'); // '--ih-primary'
 */
export function emittedCssVariableName(name) {
  const sanitized = String(name)
    .replaceAll(/[^a-zA-Z0-9_-]/g, '')
    .replace(/^--/, '');
  return sanitized.length > 0 ? `--${sanitized}` : null;
}

/**
 * Whether a `cssVariables` name overrides a theme colour variable, with or
 * without the leading `--`, in any letter case and judged by the name it is
 * emitted as (`ih-primary`, `--IH-Primary`, `ih-primary;`).
 * @param {string} name
 * @returns {boolean}
 */
export function isThemeColorVariable(name) {
  const emitted = emittedCssVariableName(name);
  return emitted !== null && THEME_COLOR_VARIABLES.has(emitted.toLowerCase());
}

/** Escapes a JSON pointer segment (RFC 6901). */
const escapePointer = segment => String(segment).replaceAll('~', '~0').replaceAll('/', '~1');

/**
 * Whether a theme value takes effect: an admin changed it (not the shipped
 * stock value) and it is a valid CSS colour. `/api/theme.css` emits exactly
 * these values; the Style Editor's checks and preview follow the same rule.
 *
 * @param {'light'|'dark'} mode
 * @param {string} key - e.g. `primaryColor`
 * @param {unknown} value
 * @returns {boolean}
 */
export function isAppliedThemeValue(mode, key, value) {
  return isCustomisedThemeValue(mode, key, value) && isSafeCssColor(value);
}
