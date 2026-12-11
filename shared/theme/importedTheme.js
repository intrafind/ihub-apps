// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How an imported iFinder theme (`ui.json` `theme.imported`) joins the admin
 * theme layer. Shared by `/api/theme.css` (server/routes/themeRoutes.js), the
 * Style Editor's preview and its contrast checks, so all three agree.
 *
 * The imported tokens are iHub tokens (`--if-*`), already validated. They are
 * split into three groups:
 *
 * 1. **Theme colours.** Seven tokens have a `theme.*` colour of their own
 *    (`--if-primary` ↔ `primaryColor`, …). An imported value counts as that
 *    colour, set by the admin, unless the admin changed the colour themself
 *    to a valid colour (`isAppliedThemeValue`): then the admin's `theme.*`
 *    value wins. So the primary also feeds the
 *    derived primary ramp and dark mode, exactly like a customised
 *    `primaryColor`; page and text colours stay light-only, because
 *    `/api/theme.css` resets them to the look's dark values in dark mode.
 *    When the admin set their own `primaryColor`, the imported hover and
 *    pressed colours are dropped too, so they never sit next to another primary.
 * 2. **Light-only tokens** (tints, borders, focus, links, status colours,
 *    scrim). iFinder has no dark mode, so these apply in light mode only, and
 *    not with enhanced contrast, whose own values are stronger.
 * 3. **Tokens of every mode**: the font and the control radius.
 *
 * Order, weakest first: the look → the imported tokens → the `theme.*`
 * colours an admin changed → `theme.cssVariables`.
 *
 * @module shared/theme/importedTheme
 */

import { validateImportedTokens } from './ifinderTokens.js';
import { isAppliedThemeValue } from './themeValidation.js';

/** The `theme.*` colour each imported token stands in for. */
export const IMPORTED_THEME_KEYS = Object.freeze({
  '--if-primary': 'primaryColor',
  '--if-primary-hover': 'primaryDark',
  '--if-secondary': 'accentColor',
  '--if-bg': 'backgroundColor',
  '--if-surface': 'surfaceColor',
  '--if-fg': 'textColor',
  '--if-fg-muted': 'textMutedColor'
});

/** Imported tokens that apply in light and dark mode. */
export const IMPORTED_ALL_MODES = Object.freeze(['--if-font-sans', '--if-radius-control']);

/** Imported tokens that belong to the primary, dropped when the admin set their own primary. */
const PRIMARY_FAMILY = Object.freeze([
  '--if-primary',
  '--if-primary-hover',
  '--if-primary-pressed'
]);

/**
 * @typedef {Object} ImportedLayers
 * @property {Record<string, string>} themeValues - `theme.*` keys the import stands in for, e.g. `{ primaryColor: 'hsla(…)' }`
 * @property {Record<string, string>} light - Light-only tokens, e.g. `{ '--if-primary-subtle': … }`
 * @property {Record<string, string>} allModes - Tokens of every mode (font, radius)
 */

/**
 * Splits `theme.imported.tokens` into the three groups. Invalid entries are
 * dropped (the server refuses them on save; a hand-edited file may still hold one).
 *
 * @param {Object|null|undefined} theme - `ui.json` `theme`
 * @returns {ImportedLayers}
 * @example
 * importedThemeLayers({ imported: { tokens: { '--if-primary': '#0060a0', '--if-border': '#ddd' } } });
 * // { themeValues: { primaryColor: '#0060a0' }, light: { '--if-border': '#ddd' }, allModes: {} }
 */
export function importedThemeLayers(theme) {
  const layers = { themeValues: {}, light: {}, allModes: {} };
  const tokens = theme?.imported?.tokens;
  if (!tokens || typeof tokens !== 'object') return layers;
  const { accepted } = validateImportedTokens(tokens);
  const adminPrimary = isAppliedThemeValue('light', 'primaryColor', theme?.primaryColor);

  for (const [token, value] of Object.entries(accepted)) {
    if (adminPrimary && PRIMARY_FAMILY.includes(token)) continue;
    const themeKey = IMPORTED_THEME_KEYS[token];
    if (themeKey) {
      if (!isAppliedThemeValue('light', themeKey, theme?.[themeKey])) {
        layers.themeValues[themeKey] = value;
      }
    } else if (IMPORTED_ALL_MODES.includes(token)) {
      layers.allModes[token] = value;
    } else {
      layers.light[token] = value;
    }
  }
  return layers;
}

/**
 * Whether a theme carries an imported iFinder theme with at least one token.
 * @param {Object|null|undefined} theme - `ui.json` `theme`
 * @returns {boolean}
 */
export function hasImportedTheme(theme) {
  const tokens = theme?.imported?.tokens;
  return Boolean(tokens && typeof tokens === 'object' && Object.keys(tokens).length > 0);
}
