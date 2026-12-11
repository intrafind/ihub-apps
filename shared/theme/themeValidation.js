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
  check(theme, 'light', '/theme');
  check(theme.darkMode, 'dark', '/theme/darkMode');
  return problems;
}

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
