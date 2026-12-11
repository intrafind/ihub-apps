// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Contrast checks for a configured theme, shown in the admin Style Editor
 * (**Admin → UI Customization → Theme & styles**).
 *
 * A customer sets one primary colour and the token layer derives the rest
 * (`shared/theme/primaryRamp.js`). Derived contrast is not guaranteed for
 * every colour, so the editor estimates the pairs that carry text:
 *
 * | id                    | light                         | dark                                     |
 * |-----------------------|-------------------------------|------------------------------------------|
 * | `onPrimary`           | white on the primary fill     | white on the dark primary fill           |
 * | `primaryOnBackground` | primary text on the page      | derived primary text (ramp 400) on the dark page |
 *
 * The values follow the same rules as `/api/theme.css`: a stock value means
 * "not customised" and the Classic value applies; a dark value that is not
 * customised falls back to the light primary (the page background falls back
 * to the Classic dark page).
 *
 * @module shared/theme/themeContrast
 */

import {
  contrastRatio,
  flattenOver,
  mixOklab,
  parseColor,
  toHex,
  MIN_TEXT_CONTRAST
} from './contrast.js';
import { PRIMARY_RAMP_RECIPE, RAMP_MIX_PARTNERS } from './primaryRamp.js';
import { CLASSIC_THEME_COLORS, DARK_INHERITS_LIGHT } from './themeDefaults.js';
import { isAppliedThemeValue } from './themeValidation.js';

/**
 * @typedef {Object} ContrastCheck
 * @property {'onPrimary'|'primaryOnBackground'} id - What the check measures
 * @property {'light'|'dark'} mode
 * @property {string} foreground - Text colour, hex
 * @property {string} background - Background colour, hex
 * @property {number} ratio - WCAG contrast ratio
 * @property {boolean} passes - Whether the ratio meets `MIN_TEXT_CONTRAST`
 */

/**
 * The configured value when an admin set it, else the fallback.
 * @param {'light'|'dark'} mode
 * @param {string} key
 * @param {unknown} value
 * @param {string} fallback
 * @returns {string}
 */
function effective(mode, key, value, fallback) {
  return isAppliedThemeValue(mode, key, value) ? String(value).trim() : fallback;
}

/**
 * The colours the screen shows for a theme, per mode, by the rules of
 * `/api/theme.css`: an applied value, else (dark primary, hover and accent)
 * the light value, else the Classic colour.
 *
 * @param {Object} [theme] - `ui.json` `theme`
 * @returns {{light: Record<string,string>, dark: Record<string,string>}} keyed like `theme`
 * @example
 * getEffectiveThemeColors({ primaryColor: '#e30613' }).dark.primaryColor; // '#e30613'
 */
export function getEffectiveThemeColors(theme = {}) {
  const dark = theme?.darkMode || {};
  const light = {};
  const darkColors = {};
  for (const key of Object.keys(CLASSIC_THEME_COLORS.light)) {
    light[key] = effective('light', key, theme?.[key], CLASSIC_THEME_COLORS.light[key]);
  }
  for (const key of Object.keys(CLASSIC_THEME_COLORS.dark)) {
    const fallback = DARK_INHERITS_LIGHT.includes(key)
      ? light[key]
      : CLASSIC_THEME_COLORS.dark[key];
    darkColors[key] = effective('dark', key, dark[key], fallback);
  }
  return { light, dark: darkColors };
}

/**
 * Estimates the colour of a ramp step for a primary colour.
 * @param {string} primary
 * @param {number} step - A mixed step of `PRIMARY_RAMP_RECIPE`, e.g. 400
 * @returns {string|null} hex, or null when the primary cannot be parsed
 */
export function estimateRampStep(primary, step) {
  const recipe = PRIMARY_RAMP_RECIPE[step];
  if (!recipe || recipe.ref) return null;
  return toHex(mixOklab(primary, RAMP_MIX_PARTNERS[recipe.with], recipe.mix));
}

/**
 * The colour a translucent fill shows over the page, as hex; an opaque or
 * unparsable colour is returned as it is.
 * @param {string} fill
 * @param {string} page - The page background behind the fill
 * @returns {string}
 */
function shownOver(fill, page) {
  const fillColor = parseColor(fill);
  const pageColor = parseColor(page);
  if (!fillColor || !pageColor || fillColor.a >= 1) return fill;
  return toHex(flattenOver(fillColor, flattenOver(pageColor, { r: 255, g: 255, b: 255 })));
}

/**
 * Builds one check, or null when a colour cannot be parsed.
 * @returns {ContrastCheck|null}
 */
function check(id, mode, foreground, background) {
  const ratio = contrastRatio(foreground, background);
  if (ratio === null) return null;
  return {
    id,
    mode,
    foreground,
    background,
    ratio,
    passes: ratio >= MIN_TEXT_CONTRAST
  };
}

/**
 * Computes the contrast checks for a `ui.json` theme.
 *
 * @param {Object} [theme] - `ui.json` `theme` (with optional `darkMode`)
 * @returns {ContrastCheck[]} up to six checks; colours that cannot be parsed are skipped
 * @example
 * getThemeContrastChecks({ primaryColor: '#e30613' })
 *   .filter(c => !c.passes); // the pairs to warn about
 */
export function getThemeContrastChecks(theme = {}) {
  const colors = getEffectiveThemeColors(theme);
  const lightPrimary = colors.light.primaryColor;
  const lightBackground = colors.light.backgroundColor;
  const darkPrimary = colors.dark.primaryColor;
  const darkBackground = colors.dark.backgroundColor;
  const darkPrimaryText = estimateRampStep(darkPrimary, 400);

  return [
    // A translucent primary shows the page through it: check white text on what is shown.
    check('onPrimary', 'light', '#ffffff', shownOver(lightPrimary, lightBackground)),
    check('primaryOnBackground', 'light', lightPrimary, lightBackground),
    check('onPrimary', 'dark', '#ffffff', shownOver(darkPrimary, darkBackground)),
    darkPrimaryText ? check('primaryOnBackground', 'dark', darkPrimaryText, darkBackground) : null,
    // Cards, menus and dialogs: a dark surface needs a light text colour, and the reverse.
    check('textOnSurface', 'light', colors.light.textColor, colors.light.surfaceColor),
    check('textOnSurface', 'dark', colors.dark.textColor, colors.dark.surfaceColor)
  ].filter(Boolean);
}
