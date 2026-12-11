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
import { CLASSIC_THEME_COLORS, DARK_INHERITS_LIGHT, THEME_KEY_VARIABLES } from './themeDefaults.js';
import {
  emittedCssVariableName,
  isAppliedThemeValue,
  isValidThemeColorOverride,
  isVarReference
} from './themeValidation.js';
import { INTRAFIND_THEME_DEFAULTS } from '../looks.js';
import { importedThemeLayers } from './importedTheme.js';

/**
 * @typedef {Object} ContrastCheck
 * @property {'onPrimary'|'primaryOnBackground'} id - What the check measures
 * @property {'light'|'dark'} mode
 * @property {string} foreground - Text colour, hex
 * @property {string} background - Background colour, hex
 * @property {number|null} ratio - WCAG contrast ratio; null when a colour cannot be parsed
 * @property {boolean|null} passes - Whether the ratio meets `MIN_TEXT_CONTRAST`; null when not checked
 * @property {'format'|'reference'} [unchecked] - Why a check has no ratio: a colour
 *   format the calculator cannot read, or a `cssVariables` override that is a
 *   `var()` reference only the browser resolves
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

/** WCAG 1.4.11: a control's boundary needs 3:1 against what it sits on. */
export const MIN_UI_CONTRAST = 3;

/** Share of the surface in the derived control border before it is darkened. */
export const CONTROL_BORDER_START_PERCENT = 75;

/** Share of the text colour in the derived muted text before it is strengthened. */
export const MUTED_TEXT_START_PERCENT = 60;

/** Share of the surface in the derived control fill (`--ih-control`, themeCss.js). */
const CONTROL_FILL_PERCENT = 96;

/** Share of the page colour in the derived sunken fill (`--ih-sunken`, themeCss.js). */
const SUNKEN_FILL_PERCENT = 96;

/**
 * The smallest contrast of a colour against several backgrounds.
 * @param {string} colour
 * @param {string[]} backgrounds
 * @returns {number|null} null when a colour cannot be parsed
 */
function lowestContrast(colour, backgrounds) {
  let lowest = Infinity;
  for (const background of backgrounds) {
    const ratio = contrastRatio(colour, background);
    if (ratio === null) return null;
    lowest = Math.min(lowest, ratio);
  }
  return lowest;
}

/**
 * The share of the surface (in percent) for the control border derived from a
 * customer surface colour: `color-mix(in oklab, surface P%, text)`. It starts
 * at {@link CONTROL_BORDER_START_PERCENT} and moves towards the text colour,
 * one percent at a time, until the border reaches 3:1 (WCAG 1.4.11) against
 * the surface and against the control fill on it. When no mix does, it is 0:
 * the text colour itself.
 *
 * @param {string} surface - The surface colour of the mode
 * @param {string} text - The text colour of the mode
 * @returns {number|null} 0–75, or null when a colour cannot be parsed
 * @example
 * controlBorderSurfacePercent('#ffffff', '#101828'); // 56
 */
export function controlBorderSurfacePercent(surface, text) {
  const control = toHex(mixOklab(surface, text, CONTROL_FILL_PERCENT / 100));
  if (!control || !parseColor(surface) || !parseColor(text)) return null;
  for (let percent = CONTROL_BORDER_START_PERCENT; percent > 0; percent -= 1) {
    const border = toHex(mixOklab(surface, text, percent / 100));
    if (lowestContrast(border, [surface, control]) >= MIN_UI_CONTRAST) return percent;
  }
  return 0;
}

/**
 * The share of the text colour (in percent) for the muted text derived from a
 * customised text, surface or page colour: `color-mix(in oklab, text P%,
 * surface)`. It starts at {@link MUTED_TEXT_START_PERCENT} and moves towards
 * the text colour until the muted text reaches 4.5:1 on the surface, the page
 * and the sunken fill, each as the screen shows it (a translucent colour over
 * what is behind it, mixed with premultiplied alpha as `color-mix()` does).
 * When no mix does, it is 100: the text colour itself, which can still be
 * below 4.5:1.
 *
 * @param {string} text - The text colour of the mode
 * @param {string} surface - The surface colour of the mode
 * @param {string} background - The page colour of the mode
 * @returns {number|null} 60–100, or null when a colour cannot be parsed
 * @example
 * mutedTextPercent('#003557', '#ffffff', '#ffffff'); // 60
 */
export function mutedTextPercent(text, surface, background) {
  const sunken = toHex(mixOklab(background, text, SUNKEN_FILL_PERCENT / 100));
  if (!sunken || !parseColor(surface)) return null;
  const page = shownOver(background, '#ffffff');
  const backdrops = [shownOver(surface, page), page, shownOver(sunken, page)];
  for (let percent = MUTED_TEXT_START_PERCENT; percent < 100; percent += 1) {
    const muted = toHex(mixOklab(text, surface, percent / 100));
    if (lowestContrast(muted, backdrops) >= MIN_TEXT_CONTRAST) return percent;
  }
  return 100;
}

/** Share of the primary colour in the derived active navigation row fill (`--ih-nav-active`). */
export const NAV_ACTIVE_PRIMARY_PERCENT = 12;

/** Share of the primary colour in the derived stronger fill (`--ih-nav-active-strong`, badges). */
export const NAV_ACTIVE_STRONG_PRIMARY_PERCENT = 20;

/** Dark text for the active row when the text colour does not stand out (Classic gray-900). */
export const NAV_ACTIVE_DARK_TEXT = '#101828';

/**
 * The fills of the active navigation items on a customised page colour, as the
 * screen shows them. The browser mixes the primary into the sidebar fill
 * (`--if-sunken`) as it is declared, so a translucent page colour gives a
 * translucent fill; that fill is then shown over the sidebar, which is shown
 * over the page. The estimate composes the colours in the same order.
 * @param {{primaryColor: string, backgroundColor: string, textColor: string}} colors
 * @returns {{row: string, strong: string}|null} hex; null when a colour cannot be parsed
 */
function navActiveFills({ primaryColor, backgroundColor, textColor }) {
  const pageColor = parseColor(backgroundColor);
  if (!pageColor || !parseColor(primaryColor)) return null;
  const page = flattenOver(pageColor, { r: 255, g: 255, b: 255, a: 1 });
  // `--ih-sunken` as declared: it keeps the page colour's alpha. Not rounded to
  // hex: near black, OKLab magnifies a rounding step, and the browser mixes
  // the exact value.
  const sunken = mixOklab(backgroundColor, textColor, SUNKEN_FILL_PERCENT / 100);
  if (!sunken) return null;
  const sidebar = flattenOver(sunken, page);
  const tint = percent =>
    toHex(flattenOver(mixOklab(primaryColor, sunken, percent / 100), sidebar));
  const row = tint(NAV_ACTIVE_PRIMARY_PERCENT);
  const strong = tint(NAV_ACTIVE_STRONG_PRIMARY_PERCENT);
  if (!row || !strong || !parseColor(row) || !parseColor(strong)) return null;
  return { row, strong };
}

/**
 * The active navigation row (sidebar) on a customised page colour: its fill
 * is the primary tinted into the sidebar fill, `color-mix(in oklab, primary
 * 12%, sunken)`, and its text is picked here so the pair reaches 4.5:1:
 *
 * - `text`: the text colour of the mode, when it reaches 4.5:1 on the fill;
 * - `dark` ({@link NAV_ACTIVE_DARK_TEXT}) or `light` (white): otherwise,
 *   whichever stands out more, when it reaches 4.5:1;
 * - `black`: when neither does (black always reaches 4.5:1 where white does not).
 *
 * @param {{primaryColor: string, backgroundColor: string, textColor: string}} colors -
 *   The colours of the mode ({@link getEffectiveThemeColors})
 * @returns {{text: 'text'|'dark'|'light'|'black', fill: string|null}} the text choice
 *   and the estimated fill (hex; null when a colour cannot be parsed, and the
 *   text colour is kept)
 * @example
 * // Dark mode with a white page and the Classic light text:
 * navActiveColors({ primaryColor: '#4f46e5', backgroundColor: '#ffffff', textColor: '#f3f4f6' });
 * // { text: 'dark', fill: '#…' }
 */
export function navActiveColors(colors) {
  const fills = navActiveFills(colors);
  if (!fills) return { text: 'text', fill: null };
  const fill = fills.row;
  const ratio = contrastRatio(colors.textColor, fill);
  if (ratio === null || ratio >= MIN_TEXT_CONTRAST) return { text: 'text', fill };
  const dark = contrastRatio(NAV_ACTIVE_DARK_TEXT, fill);
  const light = contrastRatio('#ffffff', fill);
  if (Math.max(dark, light) >= MIN_TEXT_CONTRAST) {
    return { text: dark >= light ? 'dark' : 'light', fill };
  }
  return { text: 'black', fill };
}

/**
 * Mixes the primary towards black or white, whichever stands out more from
 * the fill, until the text reaches 4.5:1 on it.
 * @param {string} primary
 * @param {string} fill - Opaque hex
 * @returns {{percent: number, partner: '#000000'|'#ffffff'}}
 */
function primaryTextOn(primary, fill) {
  const partner =
    contrastRatio('#000000', fill) >= contrastRatio('#ffffff', fill) ? '#000000' : '#ffffff';
  for (let percent = 100; percent > 0; percent -= 1) {
    // Rounded to hex, as the screen shows it, so the estimate does not pass by a rounding error.
    const text = toHex(mixOklab(primary, partner, percent / 100));
    if (contrastRatio(text, fill) >= MIN_TEXT_CONTRAST) return { percent, partner };
  }
  return { percent: 0, partner };
}

/**
 * The primary-coloured text of the active navigation items on a customised
 * page colour: `color-mix(in oklab, primary P%, partner)`, where the partner
 * is black or white, whichever stands out more from the fill. P starts at 100
 * (the primary itself) and goes down until the text reaches 4.5:1 on the fill.
 * The row (labels, icons, rail) and the badges have fills of different
 * strength, so each gets its own text: one colour cannot always reach 4.5:1
 * on both.
 *
 * @param {{primaryColor: string, backgroundColor: string, textColor: string}} colors -
 *   The colours of the mode ({@link getEffectiveThemeColors})
 * @returns {{row: {percent: number, partner: '#000000'|'#ffffff'},
 *   badge: {percent: number, partner: '#000000'|'#ffffff'}}|null} the text on
 *   the row fill (`--ih-nav-active`) and on the badge fill
 *   (`--ih-nav-active-strong`); null when a colour cannot be parsed
 * @example
 * // Dark mode with a white page: the indigo primary already reads well.
 * navActivePrimaryText({ primaryColor: '#4f46e5', backgroundColor: '#ffffff', textColor: '#f3f4f6' });
 * // { row: { percent: 100, partner: '#000000' }, badge: { percent: 100, partner: '#000000' } }
 */
export function navActivePrimaryText(colors) {
  const fills = navActiveFills(colors);
  if (!fills || !parseColor(colors.primaryColor)) return null;
  return {
    row: primaryTextOn(colors.primaryColor, fills.row),
    badge: primaryTextOn(colors.primaryColor, fills.strong)
  };
}

/** The colours whose change derives the muted text, unless it is set itself. */
export const MUTED_TEXT_SOURCES = Object.freeze(['textColor', 'surfaceColor', 'backgroundColor']);

/**
 * Whether a mode derives its muted text: the admin changed the text, surface
 * or page colour of the mode but not its muted text colour.
 * @param {(key: string) => boolean} customised - Whether a key of the mode is applied
 * @returns {boolean}
 */
export function derivesMutedText(customised) {
  return !customised('textMutedColor') && MUTED_TEXT_SOURCES.some(key => customised(key));
}

/**
 * The colours the screen shows for a theme, per mode, by the rules of
 * `/api/theme.css`: an applied value, else (light) the colour an imported
 * iFinder theme stands in for, else (dark primary, hover and accent) the
 * applied or imported light value, else the look's own colour (Classic:
 * `CLASSIC_THEME_COLORS`; IntraFind: `INTRAFIND_THEME_DEFAULTS`). A customised
 * (or imported) text, surface or page colour without its own muted colour
 * gives a derived muted colour ({@link mutedTextPercent}).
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
  const colors = { light, dark: darkColors };
  for (const [mode, values] of [
    ['light', theme || {}],
    ['dark', dark]
  ]) {
    const own = colors[mode];
    // Imported colours count as customised in light mode, as in /api/theme.css.
    const set = key =>
      isAppliedThemeValue(mode, key, values[key]) ||
      (mode === 'light' && imported[key] !== undefined);
    if (derivesMutedText(set)) {
      const percent = mutedTextPercent(own.textColor, own.surfaceColor, own.backgroundColor);
      if (percent !== null) {
        own.textMutedColor = toHex(mixOklab(own.textColor, own.surfaceColor, percent / 100));
      }
    }
  }
  return colors;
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
 * unparsable colour is returned as it is. A translucent fill over a page set
 * by an unresolved `var()` reference is unresolved too.
 * @param {string|symbol} fill
 * @param {string|symbol} page - The page background behind the fill
 * @returns {string|symbol}
 */
function shownOver(fill, page) {
  const fillColor = parseColor(fill);
  const pageColor = parseColor(page);
  if (fillColor && fillColor.a < 1 && page === UNRESOLVED_REFERENCE) return page;
  if (!fillColor || !pageColor || fillColor.a >= 1) return fill;
  return toHex(flattenOver(fillColor, flattenOver(pageColor, { r: 255, g: 255, b: 255 })));
}

/** The theme key of each `--ih-*` variable, e.g. `--ih-primary` → `primaryColor`. */
const KEY_OF_VARIABLE = new Map(
  Object.entries(THEME_KEY_VARIABLES).map(([key, variable]) => [variable, key])
);

/**
 * Marks a colour set by a `var()` reference: the estimator cannot resolve it,
 * so a check that uses it reports "not checked".
 */
const UNRESOLVED_REFERENCE = Symbol('unresolved var() reference');

/**
 * The theme colours that `cssVariables` of one mode replace, by the rules of
 * `/api/theme.css`: the override rule wins over the theme rule, a value that
 * is not a colour or `var()` reference is skipped, the last of two spellings
 * of a name (`ih-primary`, `--ih-primary`) wins, and the name must match the
 * variable exactly (custom properties are case-sensitive).
 *
 * @param {unknown} cssVariables - `theme.cssVariables` or `theme.darkMode.cssVariables`
 * @returns {Record<string, string|symbol>} theme key → literal colour, or
 *   {@link UNRESOLVED_REFERENCE} for a `var()` reference
 */
function cssVariableOverrides(cssVariables) {
  const overrides = {};
  if (!cssVariables || typeof cssVariables !== 'object') return overrides;
  for (const [name, value] of Object.entries(cssVariables)) {
    // The name as emitted (`ih-primary;` → `--ih-primary`); case-sensitive, as in CSS.
    const key = KEY_OF_VARIABLE.get(emittedCssVariableName(name));
    if (!key || typeof value !== 'string' || !isValidThemeColorOverride(value)) continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    overrides[key] = isVarReference(trimmed) ? UNRESOLVED_REFERENCE : trimmed;
  }
  return overrides;
}

/**
 * Formats a check's ratio for the editor, e.g. `4.49`. A failing ratio that
 * would round up to the minimum shows as `<4.50`, so the number never looks
 * like a pass next to "Too low". Pass or fail is decided on the unrounded
 * ratio ({@link ContrastCheck}`.passes`); this only formats it.
 *
 * @param {Pick<ContrastCheck, 'ratio'|'passes'>} check
 * @returns {string|null} the ratio without `:1`; null when not checked
 * @example
 * formatContrastRatio({ ratio: 4.4998, passes: false }); // '<4.50'
 * formatContrastRatio({ ratio: 6.2875, passes: true }); // '6.29'
 */
export function formatContrastRatio({ ratio, passes }) {
  if (typeof ratio !== 'number') return null;
  const rounded = ratio.toFixed(2);
  if (passes === false && Number(rounded) >= MIN_TEXT_CONTRAST) {
    return `<${MIN_TEXT_CONTRAST.toFixed(2)}`;
  }
  return rounded;
}

/**
 * Builds one check. A colour the calculator cannot parse (such as `color()`)
 * gives a check with `ratio` and `passes` null, so the editor can say the
 * pair was not checked; a `var()` reference gives the same with `unchecked`
 * `'reference'`.
 * @returns {ContrastCheck}
 */
function check(id, mode, foreground, background) {
  if (foreground === UNRESOLVED_REFERENCE || background === UNRESOLVED_REFERENCE) {
    return {
      id,
      mode,
      foreground: null,
      background: null,
      ratio: null,
      passes: null,
      unchecked: 'reference'
    };
  }
  const ratio = contrastRatio(foreground, background);
  if (ratio === null) {
    return { id, mode, foreground, background, ratio: null, passes: null, unchecked: 'format' };
  }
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
 * @returns {ContrastCheck[]} six checks; a pair that cannot be parsed has `ratio` null
 * @example
 * getThemeContrastChecks({ primaryColor: '#e30613' })
 *   .filter(c => c.passes === false); // the pairs to warn about
 */
export function getThemeContrastChecks(theme = {}, look = 'classic') {
  const effectiveColors = getEffectiveThemeColors(theme, look);
  // `cssVariables` win over the theme keys in their own mode only.
  const colors = {
    light: { ...effectiveColors.light, ...cssVariableOverrides(theme?.cssVariables) },
    dark: { ...effectiveColors.dark, ...cssVariableOverrides(theme?.darkMode?.cssVariables) }
  };
  const lightPrimary = colors.light.primaryColor;
  const lightBackground = colors.light.backgroundColor;
  const darkPrimary = colors.dark.primaryColor;
  const darkBackground = colors.dark.backgroundColor;
  // Dark-mode primary text: Classic uses ramp step 400, IntraFind mixes the
  // primary with 40 % white (--if-primary-fg, styles/looks/intrafind.css).
  // Unparsable primary: keep the primary itself, so the check reports "not checked".
  const darkPrimaryText =
    darkPrimary === UNRESOLVED_REFERENCE
      ? darkPrimary
      : ((look === 'intrafind'
          ? toHex(mixOklab(darkPrimary, '#ffffff', 0.6))
          : estimateRampStep(darkPrimary, 400)) ?? darkPrimary);

  return [
    // A translucent primary shows the page through it: check white text on what is shown.
    check('onPrimary', 'light', '#ffffff', shownOver(lightPrimary, lightBackground)),
    check('primaryOnBackground', 'light', lightPrimary, lightBackground),
    check('onPrimary', 'dark', '#ffffff', shownOver(darkPrimary, darkBackground)),
    check('primaryOnBackground', 'dark', darkPrimaryText, darkBackground),
    // Cards, menus and dialogs: a dark surface needs a light text colour, and
    // the reverse. A translucent surface shows the page through it.
    check(
      'textOnSurface',
      'light',
      colors.light.textColor,
      shownOver(colors.light.surfaceColor, lightBackground)
    ),
    check(
      'textOnSurface',
      'dark',
      colors.dark.textColor,
      shownOver(colors.dark.surfaceColor, darkBackground)
    )
  ];
}
