// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Stock theme values: what "not customised" means for `ui.json` `theme.*`.
 *
 * iHub has always shipped `theme.primaryColor` and friends in
 * `server/defaults/config/ui.json`, but until the token layer they had no
 * visible effect. Those stock values do not match what the screen shows (the
 * stock `backgroundColor` `#f5f7f8` is not the white page). So a value equal
 * to its stock value counts as *not customised*: `/api/theme.css` emits no
 * `--ih-*` variable for it, the Classic token default applies, and a stock
 * install looks exactly as before. Only a value an admin changed takes effect.
 *
 * Shared by the server (`server/routes/themeRoutes.js`) and the admin Style
 * Editor (contrast warnings), so both agree on what is customised.
 *
 * @module shared/theme/themeDefaults
 */

/**
 * The stock value of each theme key, per mode. Light comes from
 * `server/defaults/config/ui.json` `theme`, dark from `theme.darkMode` plus
 * the server's former hard-coded fallbacks (`primaryDark`, `accentColor`).
 */
export const STOCK_THEME_VALUES = Object.freeze({
  light: Object.freeze({
    primaryColor: '#4f46e5',
    primaryDark: '#4338ca',
    accentColor: '#10b981',
    backgroundColor: '#f5f7f8',
    surfaceColor: '#ffffff',
    textColor: '#1a1a2e',
    textMutedColor: '#6b7280'
  }),
  dark: Object.freeze({
    primaryColor: '#4f46e5',
    primaryDark: '#4338ca',
    accentColor: '#10b981',
    backgroundColor: '#1a1a2e',
    surfaceColor: '#16213e',
    textColor: '#f5f5f5',
    textMutedColor: '#a0a0a0'
  })
});

/**
 * Which `--ih-*` variable each theme key sets, and the `--if-*` token that
 * reads it (`client/src/styles/tokens.css`).
 */
export const THEME_KEY_VARIABLES = Object.freeze({
  primaryColor: '--ih-primary',
  primaryDark: '--ih-primary-dark',
  accentColor: '--ih-accent',
  backgroundColor: '--ih-bg',
  surfaceColor: '--ih-surface',
  textColor: '--ih-text',
  textMutedColor: '--ih-text-muted'
});

/**
 * The Classic colours each theme key stands in for, per mode, as hex: what
 * the screen shows when the key is not customised. For contrast estimates and
 * the Style Editor preview. The grays are Tailwind v4 gray in sRGB
 * (gray-900 `#101828`, gray-800 `#1e2939`, gray-500 `#6a7282`,
 * gray-400 `#99a1af`, gray-100 `#f3f4f6`).
 */
export const CLASSIC_THEME_COLORS = Object.freeze({
  light: Object.freeze({
    primaryColor: '#4f46e5',
    primaryDark: '#4338ca',
    accentColor: '#10b981',
    backgroundColor: '#ffffff',
    surfaceColor: '#ffffff',
    textColor: '#101828',
    textMutedColor: '#6a7282'
  }),
  dark: Object.freeze({
    primaryColor: '#4f46e5',
    primaryDark: '#4338ca',
    accentColor: '#10b981',
    backgroundColor: '#101828',
    surfaceColor: '#1e2939',
    textColor: '#f3f4f6',
    textMutedColor: '#99a1af'
  })
});

/** Page background and primary per mode (a subset of `CLASSIC_THEME_COLORS`). */
export const CLASSIC_SURFACES = Object.freeze({
  light: Object.freeze({ background: '#ffffff', primary: '#4f46e5' }),
  dark: Object.freeze({ background: '#101828', primary: '#4f46e5' })
});

/** Dark keys that follow the light value when not customised for dark mode. */
export const DARK_INHERITS_LIGHT = Object.freeze(['primaryColor', 'primaryDark', 'accentColor']);

/**
 * Normalises a colour string for comparison: trimmed, lowercase, `#abc`
 * expanded to `#aabbcc`.
 * @param {unknown} value
 * @returns {string} the normalised value, or '' for a non-string or empty value
 */
export function normalizeThemeValue(value) {
  if (typeof value !== 'string') return '';
  const lower = value.trim().toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(lower);
  return short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : lower;
}

/**
 * Whether a theme value differs from its stock value, i.e. an admin set it.
 *
 * @param {'light'|'dark'} mode
 * @param {string} key - A key of `STOCK_THEME_VALUES[mode]`, e.g. `primaryColor`
 * @param {unknown} value - The configured value
 * @returns {boolean} true when the value is set and not the stock value
 * @example
 * isCustomisedThemeValue('light', 'primaryColor', '#4F46E5'); // false
 * isCustomisedThemeValue('light', 'primaryColor', '#e30613'); // true
 */
export function isCustomisedThemeValue(mode, key, value) {
  const normalized = normalizeThemeValue(value);
  if (!normalized) return false;
  const stock = STOCK_THEME_VALUES[mode]?.[key];
  return normalized !== normalizeThemeValue(stock);
}
