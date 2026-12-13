// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which theme colour problems the Style Editor can show on a field.
 *
 * `findInvalidThemeColors` (shared/theme/themeValidation.js) checks every
 * colour key of `theme` and `theme.darkMode` and every theme-colour
 * `cssVariables` override, but the Style Editor has fields for only some of
 * them. The save message names the others, so an admin is never told to fix
 * a "marked" colour that nothing marks.
 *
 * @module features/admin/utils/styleEditorFields
 */

import { THEME_COLOR_KEYS } from '../../../../../shared/theme/themeValidation.js';

/** The light colour keys with a field under Theme & styles: all of them. */
export const STYLE_EDITOR_LIGHT_KEYS = Object.freeze([...THEME_COLOR_KEYS]);

/** The dark-mode colour keys with a field under Theme & styles. */
export const STYLE_EDITOR_DARK_KEYS = Object.freeze([
  'primaryColor',
  'backgroundColor',
  'surfaceColor',
  'textColor',
  'textMutedColor'
]);

/**
 * Whether the Style Editor marks the field of a theme colour problem.
 *
 * @param {string} pointer - JSON pointer of a problem, e.g. `/theme/darkMode/accentColor`
 * @returns {boolean} true for a light key, a dark key with a field, or a light
 *   `cssVariables` row; false for the rest (such as `darkMode.cssVariables`)
 * @example
 * hasStyleEditorField('/theme/primaryColor'); // true
 * hasStyleEditorField('/theme/darkMode/accentColor'); // false
 */
export function hasStyleEditorField(pointer) {
  const path = String(pointer);
  if (path.startsWith('/theme/cssVariables/')) return true;
  const dark = /^\/theme\/darkMode\/([^/]+)$/.exec(path);
  if (dark) return STYLE_EDITOR_DARK_KEYS.includes(dark[1]);
  const light = /^\/theme\/([^/]+)$/.exec(path);
  return Boolean(light) && STYLE_EDITOR_LIGHT_KEYS.includes(light[1]);
}

/**
 * Splits theme colour problems into those the Style Editor marks and those it
 * cannot, as the key paths the save message lists (`theme/darkMode/accentColor`).
 *
 * @param {Array<{ pointer: string }>} problems - from `findInvalidThemeColors`
 * @returns {{ marked: string[], unmarked: string[] }}
 */
export function splitThemeColorProblems(problems) {
  const marked = [];
  const unmarked = [];
  for (const { pointer } of problems) {
    (hasStyleEditorField(pointer) ? marked : unmarked).push(pointer.slice(1));
  }
  return { marked, unmarked };
}
