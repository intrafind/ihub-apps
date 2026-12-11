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
import { INTRAFIND_THEME_DEFAULTS } from '../looks.js';
import { importedThemeLayers } from './importedTheme.js';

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
 * `/api/theme.css`: an applied value, else (light) the colour an imported
 * iFinder theme stands in for, else (dark primary, hover and accent) the
 * applied or imported light value, else the look's own colour (Classic:
 * `CLASSIC_THEME_COLORS`; IntraFind: `INTRAFIND_THEME_DEFAULTS`).
 *
 * @param {Object} [theme] - `ui.json` `theme`
 * @param {'classic'|'intrafind'} [look='classic'] - The look whose stock colours apply to values an admin did not change
 * @returns {{light: Record<string,string>, dark: Record<string,string>}} keyed like `theme`
 * @example
 * getEffectiveThemeColors({ primaryColor: '#e30613' }).dark.primaryColor; // '#e30613'
 * getEffectiveThemeColors({}, 'intrafind').light.primaryColor; // '#2e843d'
 */
export function getEffectiveThemeColors(theme = {}, look = 'classic') {
  const stock = look === 'intrafind' ? INTRAFIND_THEME_DEFAULTS : CLASSIC_THEME_COLORS;
  const dark = theme?.darkMode || {};
  // An imported iFinder theme stands in for the colours the admin did not change.
  const imported = importedThemeLayers(theme).themeValues;
  const light = {};
  const darkColors = {};
  for (const key of Object.keys(stock.light)) {
    light[key] = effective('light', key, theme?.[key], imported[key] || stock.light[key]);
  }
  for (const key of Object.keys(stock.dark)) {
    // Dark follows the light value only when an admin applied one; otherwise
    // the look's own dark colour shows (the same as light in Classic).
    const fallback =
      DARK_INHERITS_LIGHT.includes(key) &&
      (isAppliedThemeValue('light', key, theme?.[key]) || imported[key] !== undefined)
        ? light[key]
        : stock.dark[key];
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
 * @param {'classic'|'intrafind'} [look='classic'] - The look whose stock colours apply to values an admin did not change
 * @returns {ContrastCheck[]} up to six checks; colours that cannot be parsed are skipped
 * @example
 * getThemeContrastChecks({ primaryColor: '#e30613' })
 *   .filter(c => !c.passes); // the pairs to warn about
 */
export function getThemeContrastChecks(theme = {}, look = 'classic') {
  const colors = getEffectiveThemeColors(theme, look);
  const lightPrimary = colors.light.primaryColor;
  const lightBackground = colors.light.backgroundColor;
  const darkPrimary = colors.dark.primaryColor;
  const darkBackground = colors.dark.backgroundColor;
  // Dark-mode primary text: Classic uses ramp step 400, IntraFind mixes the
  // primary with 40 % white (--if-primary-fg, styles/looks/intrafind.css).
  const darkPrimaryText =
    look === 'intrafind'
      ? toHex(mixOklab(darkPrimary, '#ffffff', 0.6))
      : estimateRampStep(darkPrimary, 400);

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
