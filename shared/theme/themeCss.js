// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The CSS of `/api/theme.css`, built from `ui.json` `theme`.
 *
 * Shared by the server route (`server/routes/themeRoutes.js`) and the admin
 * Style Editor, whose "Generated CSS" preview shows exactly what is served.
 * Rules and specificity layers: docs/design-tokens.md.
 *
 * - A `--ih-*` variable is emitted only for a value an admin changed
 *   (`isAppliedThemeValue`): not the shipped stock value, and a valid CSS
 *   colour (an invalid stored value is skipped, not served).
 * - A customised primary also emits the derived ramp `--if-primary-50 … 950`.
 * - Dark values that are not customised: primary, hover and accent follow
 *   the light value; page and text colours are reset (`initial`) to the
 *   Classic dark defaults.
 * - A customised page or surface colour also emits the fills and borders
 *   derived from it (`DERIVED_FILL_VARIABLES`), so text tokens stay readable.
 * - An imported iFinder theme (`theme.imported.tokens`) joins the admin layer
 *   (`shared/theme/importedTheme.js`): tokens with a `theme.*` colour of their
 *   own count as that colour unless the admin changed it (so an imported
 *   primary feeds the ramp and dark mode like a customised `primaryColor`),
 *   the font and radius apply in every mode, and the other tokens in light
 *   mode only (`IMPORTED_LIGHT_SELECTOR`, also (0,1,1)). Order, weakest
 *   first: look → imported tokens → `theme.*` colours an admin changed →
 *   `cssVariables`.
 * - `cssVariables` go into rules scoped to light and dark mode with
 *   specificity (0,3,1), above everything else. Setting `ih-primary` there
 *   derives the ramp too.
 *
 * @module shared/theme/themeCss
 */

import { DARK_INHERITS_LIGHT, THEME_KEY_VARIABLES } from './themeDefaults.js';
import {
  isAppliedThemeValue,
  isThemeColorVariable,
  isValidThemeColorOverride
} from './themeValidation.js';
import { buildPrimaryRamp, derivedHoverExpression } from './primaryRamp.js';
import { importedThemeLayers } from './importedTheme.js';
import {
  CONTROL_BORDER_START_PERCENT,
  controlBorderSurfacePercent,
  NAV_ACTIVE_PRIMARY_PERCENT,
  NAV_ACTIVE_STRONG_PRIMARY_PERCENT,
  derivesMutedText,
  getEffectiveThemeColors,
  mutedTextPercent,
  navActiveColors,
  navActivePrimaryText
} from './themeContrast.js';
import { LOOKS } from '../looks.js';

/** Selectors of the admin theme layer (0,1,1). */
export const THEME_SELECTORS = Object.freeze({
  light: 'html:root',
  dark: 'html[data-theme="dark"]'
});

/**
 * Selector of the imported tokens that apply in light mode only: the admin
 * layer's (0,1,1), but not in dark mode and not with enhanced contrast, whose
 * own values are stronger. `:not(:where(…))` adds no specificity.
 */
export const IMPORTED_LIGHT_SELECTOR =
  'html:root:not(:where([data-theme="dark"], [data-contrast="more"]))';

/**
 * Selectors of the `cssVariables` escape hatch, (0,3,1): always wins. Each is
 * scoped to its mode, so a light value never overrides a dark default.
 */
export const CSS_VARIABLE_SELECTORS = Object.freeze({
  light: 'html:root:root:not([data-theme="dark"])',
  dark: 'html:root:root[data-theme="dark"]'
});

/**
 * Sanitize CSS variable name to prevent injection
 * @param {string} name - Variable name
 * @returns {string|null} Sanitized name or null if invalid
 */
export function sanitizeCSSName(name) {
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
export function sanitizeCSSValue(value) {
  // Remove potentially dangerous characters and patterns
  return String(value)
    .replaceAll(/\/\*|\*\//g, '') // Remove comment delimiters
    .replaceAll(/[;{}]/g, '') // Remove CSS structural characters
    .replaceAll('\\', '') // Remove backslashes
    .replaceAll(/[<>]/g, '') // Remove angle brackets
    .trim();
}

/**
 * The `--ih-*` declarations of one mode for a theme, with everything derived
 * from them (hover, primary ramp, fills, control border, muted text): the
 * admin-layer rules of `/api/theme.css` as `[name, value]` pairs, for a
 * caller that sets them elsewhere (the host theme bridge).
 *
 * @param {Object} theme - `ui.json`-shaped `theme`
 * @param {'light'|'dark'} [mode='light']
 * @returns {Array<[string, string]>}
 * @example
 * buildThemeVariables({ surfaceColor: '#1f2937', textColor: '#f9fafb' });
 * // [['--ih-surface', '#1f2937'], ['--ih-text', '#f9fafb'], ['--ih-text-muted', 'color-mix(…)'], …]
 */
export function buildThemeVariables(theme, mode = 'light') {
  if (!theme || typeof theme !== 'object') return [];
  const values = mode === 'dark' ? theme.darkMode || {} : theme;
  return buildThemeDeclarations(mode, values, theme);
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
export function buildThemeDeclarations(mode, values, lightValues, importedValues = {}) {
  const declarations = [];
  const own = mode === 'light' ? importedValues : {};
  const customised = key => own[key] !== undefined || isAppliedThemeValue(mode, key, values?.[key]);
  const lightCustomised = key =>
    importedValues[key] !== undefined || isAppliedThemeValue('light', key, lightValues?.[key]);
  // The colours this mode shows, to size the derived mixes for their contrast.
  // The CSS mixes read `var(--if-fg)` and `var(--if-surface)`, whose stock
  // values depend on the look: size each mix for every look.
  const colors = LOOKS.map(look => getEffectiveThemeColors(lightValues, look)[mode]);
  const lightColors = LOOKS.map(look => getEffectiveThemeColors(lightValues, look).light);
  const derivesMuted = derivesMutedText(customised);
  // Whether light mode declares a muted text colour (its own or derived): dark
  // mode resets it when it declares none itself, or the light value leaks in.
  const lightDeclaresMuted =
    lightCustomised('textMutedColor') ||
    (derivesMutedText(lightCustomised) &&
      strongest(
        lightColors.map(own =>
          mutedTextPercent(own.textColor, own.surfaceColor, own.backgroundColor)
        ),
        Math.max
      ) !== null);

  for (const [key, variable] of Object.entries(THEME_KEY_VARIABLES)) {
    const mutedPercent =
      key === 'textMutedColor' && derivesMuted
        ? strongest(
            colors.map(own =>
              mutedTextPercent(own.textColor, own.surfaceColor, own.backgroundColor)
            ),
            Math.max
          )
        : null;
    if (customised(key)) {
      // The admin's applied value wins over the imported one.
      const value = sanitizeCSSValue(
        isAppliedThemeValue(mode, key, values?.[key]) ? values[key] : own[key]
      );
      if (value) declarations.push([variable, value]);
    } else if (key === 'primaryDark' && customised('primaryColor')) {
      // A new primary without its own hover colour: derive the hover from it,
      // or hover would stay Classic indigo next to the customer's colour.
      declarations.push([variable, derivedHoverExpression('--ih-primary')]);
    } else if (mutedPercent !== null) {
      // A new text, surface or page colour without its own muted colour: mix
      // the muted text (and the secondary text tokens that read it) from the
      // text colour and the surface, aiming at 4.5:1, instead of Classic grey.
      declarations.push([variable, towardSurface('--if-fg', mutedPercent)]);
    } else if (key === 'textMutedColor' && mode === 'dark' && lightDeclaresMuted) {
      // Dark mode declared no muted text (not set, or a derivation that could
      // not be measured, such as on a `color()` surface): the light muted text
      // must not reach dark mode.
      declarations.push([variable, 'initial']);
    } else if (mode === 'dark' && !DARK_INHERITS_LIGHT.includes(key) && lightCustomised(key)) {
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

  // Fills and borders on a customised page or surface colour, derived from it
  // and the text colour, so every token pair on it stays together. A light
  // value does not reach dark mode: `initial` gives back the Classic dark fill.
  for (const [key, derived] of Object.entries(DERIVED_FILL_VARIABLES)) {
    if (customised(key)) {
      for (const [name, value] of Object.entries(derived)) {
        declarations.push([name, DERIVED_FROM_COLORS[name]?.(colors) ?? value]);
      }
    } else if (mode === 'dark' && lightCustomised(key)) {
      for (const name of Object.keys(derived)) declarations.push([name, 'initial']);
    }
  }
  return declarations;
}

/**
 * `color-mix()` of a base colour token and the text colour.
 * @param {string} base - e.g. `--if-surface`
 * @param {number} percent - Share of the base colour
 * @returns {string}
 */
const towardText = (base, percent) =>
  percent <= 0 ? 'var(--if-fg)' : `color-mix(in oklab, var(${base}) ${percent}%, var(--if-fg))`;

/**
 * `color-mix()` of a text colour token and the surface.
 * @param {string} base - e.g. `--if-fg`
 * @param {number} percent - Share of the text colour
 * @returns {string}
 */
const towardSurface = (base, percent) =>
  percent >= 100
    ? `var(${base})`
    : `color-mix(in oklab, var(${base}) ${percent}%, var(--if-surface))`;

/**
 * The control border on a customised surface: mixed from the surface and the
 * text colour so it reaches 3:1 against the surface and the control fill
 * (`controlBorderSurfacePercent`); the text colour when no mix does.
 * @param {Array<Record<string, string>>} colors - The colours of the mode in each look (`getEffectiveThemeColors`)
 * @returns {string}
 */
function controlBorder(colors) {
  const percent = strongest(
    colors.map(own => controlBorderSurfacePercent(own.surfaceColor, own.textColor)),
    Math.min
  );
  return towardText('--if-surface', percent ?? CONTROL_BORDER_START_PERCENT);
}

/**
 * The share that satisfies every look: the strongest of the computed ones.
 * @param {Array<number|null>} percents - null where a colour cannot be parsed
 * @param {Math.min|Math.max} pick - Which end is the stronger one
 * @returns {number|null} null when no share could be computed
 */
function strongest(percents, pick) {
  const known = percents.filter(percent => percent !== null);
  return known.length > 0 ? pick(...known) : null;
}

/**
 * The active sidebar row's text on a customised page colour: the text colour
 * when it reaches 4.5:1 on the derived fill (`--ih-nav-active`), else Classic
 * gray-900 or white, whichever stands out more, and black when neither reaches
 * 4.5:1 (`navActiveColors`). A look that needs a fixed text colour decides for
 * all: the page colour is the same in each.
 * @param {Array<Record<string, string>>} colors - The colours of the mode in each look (`getEffectiveThemeColors`)
 * @returns {string}
 */
function navActiveText(colors) {
  const texts = colors.map(own => navActiveColors(own).text);
  if (texts.includes('black')) return '#000000';
  if (texts.includes('dark')) return 'var(--if-gray-900)';
  if (texts.includes('light')) return '#ffffff';
  return 'var(--if-fg)';
}

/**
 * The strongest of the looks' primary text choices (`navActivePrimaryText`) for
 * one fill: the smallest share of the primary, as for the other derived shares.
 * @param {Array<Record<string, string>>} colors - The colours of the mode in each look
 * @param {'row'|'badge'} fill
 * @returns {{percent: number, partner: string}|null}
 */
function strongestPrimaryChoice(colors, fill) {
  return colors
    .map(own => navActivePrimaryText(own)?.[fill])
    .filter(Boolean)
    .reduce((best, next) => (best && best.percent <= next.percent ? best : next), null);
}

/**
 * A primary text choice (`navActivePrimaryText`) as CSS.
 * @param {{percent: number, partner: string}|null|undefined} choice
 * @returns {string}
 */
function primaryTextValue(choice) {
  if (!choice || choice.percent >= 100) return 'var(--if-primary)';
  if (choice.percent <= 0) return choice.partner;
  return `color-mix(in oklab, var(--if-primary) ${choice.percent}%, ${choice.partner})`;
}

/**
 * The primary-coloured text of the active sidebar row (labels, icons, rail)
 * on a customised page colour: the primary, mixed towards black or white until
 * it reaches 4.5:1 on the row fill (`navActivePrimaryText`).
 * @param {Array<Record<string, string>>} colors - The colours of the mode in each look (`getEffectiveThemeColors`)
 * @returns {string}
 */
const navActivePrimary = colors => primaryTextValue(strongestPrimaryChoice(colors, 'row'));

/**
 * The primary-coloured text of the sidebar badges on a customised page colour:
 * as {@link navActivePrimary}, but on the stronger badge fill.
 * @param {Array<Record<string, string>>} colors - The colours of the mode in each look (`getEffectiveThemeColors`)
 * @returns {string}
 */
const navActivePrimaryBadge = colors => primaryTextValue(strongestPrimaryChoice(colors, 'badge'));

/** Derived declarations whose value depends on the mode's colours. */
const DERIVED_FROM_COLORS = Object.freeze({
  '--ih-border-control': controlBorder,
  '--ih-nav-active-text': navActiveText,
  '--ih-nav-active-primary': navActivePrimary,
  '--ih-nav-active-primary-badge': navActivePrimaryBadge
});

/**
 * The `--ih-*` fills derived from a customised page or surface colour
 * (client/src/styles/tokens.css reads them, with the Classic shades as fallback).
 */
export const DERIVED_FILL_VARIABLES = Object.freeze({
  backgroundColor: Object.freeze({
    '--ih-sunken': towardText('--if-bg', 96),
    '--ih-sunken-hover': towardText('--if-bg', 90),
    // The active sidebar row: the primary tinted into the sidebar fill, and a
    // text colour paired with it (the value here is replaced by navActiveText).
    '--ih-nav-active': `color-mix(in oklab, var(--if-primary) ${NAV_ACTIVE_PRIMARY_PERCENT}%, var(--if-sunken))`,
    '--ih-nav-active-text': 'var(--if-fg)',
    // Badges in the sidebar (a stronger tint) and the primary-coloured text of
    // the active items, each paired with its own fill (replaced by
    // navActivePrimary and navActivePrimaryBadge).
    '--ih-nav-active-strong': `color-mix(in oklab, var(--if-primary) ${NAV_ACTIVE_STRONG_PRIMARY_PERCENT}%, var(--if-sunken))`,
    '--ih-nav-active-primary': 'var(--if-primary)',
    '--ih-nav-active-primary-badge': 'var(--if-primary)'
  }),
  surfaceColor: Object.freeze({
    '--ih-surface-muted': towardText('--if-surface', 94),
    '--ih-surface-inset': towardText('--if-surface', 96),
    '--ih-subtle': towardText('--if-surface', 90),
    '--ih-subtle-strong': towardText('--if-surface', 82),
    '--ih-track': towardText('--if-surface', 85),
    '--ih-control': towardText('--if-surface', 96),
    '--ih-control-hover': towardText('--if-surface', 90),
    '--ih-control-hover-strong': towardText('--if-surface', 86),
    '--ih-border': towardText('--if-surface', 85),
    '--ih-border-control': towardText('--if-surface', 75),
    '--ih-border-subtle': towardText('--if-surface', 92)
  })
});

/**
 * Collects the sanitised `cssVariables` declarations.
 * @param {unknown} cssVariables - `theme.cssVariables` or `theme.darkMode.cssVariables`
 * @returns {Array<[string, string]>}
 */
export function buildCssVariableDeclarations(cssVariables) {
  if (!cssVariables || typeof cssVariables !== 'object') return [];
  const declarations = [];
  for (const [name, value] of Object.entries(cssVariables)) {
    if (typeof value !== 'string') continue;
    // An override of a theme colour (`ih-primary` …) must be a colour, as the
    // key is, or a `var()` reference to one.
    if (isThemeColorVariable(name) && !isValidThemeColorOverride(value)) continue;
    const sanitizedName = sanitizeCSSName(name.replace(/^--/, ''));
    const sanitizedValue = sanitizeCSSValue(value);
    if (sanitizedName && sanitizedValue) declarations.push([`--${sanitizedName}`, sanitizedValue]);
  }
  // `ih-primary` set here moves every shade, as `primaryColor` does.
  const names = new Set(declarations.map(([name]) => name));
  if (names.has('--ih-primary')) {
    if (!names.has('--ih-primary-dark')) {
      declarations.push(['--ih-primary-dark', derivedHoverExpression('--ih-primary')]);
    }
    for (const [name, value] of Object.entries(buildPrimaryRamp('--ih-primary'))) {
      if (!names.has(name)) declarations.push([name, value]);
    }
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
 * @param {Object} [options]
 * @param {boolean} [options.importEnabled=true] - Whether `theme.imported` applies. The
 *   server passes `features.intrafindLook`: while the switch is off, the import
 *   UI is hidden, so an import must not change the page either.
 * @returns {string} The CSS; only a comment when nothing is customised
 * @example
 * generateThemeCSS({ primaryColor: '#e30613' });
 * // html:root { --ih-primary: #e30613; --ih-primary-dark: color-mix(…); --if-primary-50: … }
 */
export function generateThemeCSS(theme, { importEnabled = true } = {}) {
  if (!theme || typeof theme !== 'object') {
    return getDefaultThemeCSS();
  }
  const darkMode = theme.darkMode && typeof theme.darkMode === 'object' ? theme.darkMode : {};
  const imported = importedThemeLayers(importEnabled ? theme : { ...theme, imported: undefined });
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
