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

import { contrastRatio, mixOklab, toHex, MIN_TEXT_CONTRAST } from './contrast.js';
import { PRIMARY_RAMP_RECIPE, RAMP_MIX_PARTNERS } from './primaryRamp.js';
import { CLASSIC_SURFACES, isCustomisedThemeValue } from './themeDefaults.js';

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
  return isCustomisedThemeValue(mode, key, value) ? String(value).trim() : fallback;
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
 * @returns {ContrastCheck[]} up to four checks; colours that cannot be parsed are skipped
 * @example
 * getThemeContrastChecks({ primaryColor: '#e30613' })
 *   .filter(c => !c.passes); // the pairs to warn about
 */
export function getThemeContrastChecks(theme = {}) {
  const dark = theme?.darkMode || {};

  const lightPrimary = effective(
    'light',
    'primaryColor',
    theme?.primaryColor,
    CLASSIC_SURFACES.light.primary
  );
  const lightBackground = effective(
    'light',
    'backgroundColor',
    theme?.backgroundColor,
    CLASSIC_SURFACES.light.background
  );
  const darkPrimary = effective('dark', 'primaryColor', dark.primaryColor, lightPrimary);
  const darkBackground = effective(
    'dark',
    'backgroundColor',
    dark.backgroundColor,
    CLASSIC_SURFACES.dark.background
  );
  const darkPrimaryText = estimateRampStep(darkPrimary, 400);

  return [
    check('onPrimary', 'light', '#ffffff', lightPrimary),
    check('primaryOnBackground', 'light', lightPrimary, lightBackground),
    check('onPrimary', 'dark', '#ffffff', darkPrimary),
    darkPrimaryText ? check('primaryOnBackground', 'dark', darkPrimaryText, darkBackground) : null
  ].filter(Boolean);
}
