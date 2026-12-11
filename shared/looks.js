// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Looks: the two sets of design-token values the client can show.
 *
 * - `classic`: today's indigo, Inter, radii and shadows (client/src/styles/tokens.css).
 * - `intrafind`: iFinder's colours, Lato, shadows, radii and focus ring
 *   (client/src/styles/looks/intrafind.css).
 *
 * Which look a page shows depends on the internal switch `features.intrafindLook`
 * and on `ui.json` `theme.look`. The server resolves it ({@link resolveLook}) and
 * sends the result as `look` with `/api/configs/ui`, so every client surface (web
 * app, Outlook add-in, browser extension, Nextcloud) gets the same answer
 * without reading the feature flags.
 *
 * This module also holds the resolved IntraFind token values and the colour
 * pairs the look promises to keep readable; tests/unit/client/look-contrast.test.js
 * checks every pair against WCAG 2.2 AA (and 7:1 with enhanced contrast), and
 * that the values here match intrafind.css.
 *
 * @module shared/looks
 */

import { mixOklab, toHex } from './theme/contrast.js';

/** The feature id of the internal switch that makes the IntraFind look available. */
export const LOOK_FEATURE_ID = 'intrafindLook';

/** The looks, in the order the admin picker shows them. */
export const LOOKS = Object.freeze(['intrafind', 'classic']);

/** The look of a `ui.json` without `theme.look`, while the switch is on. */
export const DEFAULT_LOOK = 'intrafind';

/** The look when the switch is off, and the fallback for anything unknown. */
export const FALLBACK_LOOK = 'classic';

/**
 * Normalises a stored or received look name.
 * @param {unknown} value
 * @returns {'intrafind'|'classic'|null} the look, or null when the value is not one
 */
export function parseLook(value) {
  if (value === 'intrafind') return 'intrafind';
  if (value === 'classic') return 'classic';
  return null;
}

/**
 * The look a page shows.
 *
 * With the switch off every install is Classic. With it on, the admin's
 * `theme.look` decides, and a missing or unknown value means IntraFind.
 *
 * @param {boolean} flagOn - Whether `features.intrafindLook` is on
 * @param {{ look?: string }|null|undefined} theme - `ui.json` `theme`
 * @returns {'intrafind'|'classic'}
 * @example
 * resolveLook(false, { look: 'intrafind' }); // 'classic'
 * resolveLook(true, {});                     // 'intrafind'
 * resolveLook(true, { look: 'classic' });    // 'classic'
 */
export function resolveLook(flagOn, theme) {
  return flagOn && theme?.look !== 'classic' ? 'intrafind' : 'classic';
}

/**
 * What each `ui.json` `theme` colour shows in the IntraFind look while an
 * admin has not changed it (the token defaults of intrafind.css). The Style
 * Editor shows them in the colour fields instead of the shipped Classic value.
 */
export const INTRAFIND_THEME_DEFAULTS = Object.freeze({
  light: Object.freeze({
    primaryColor: '#2e843d',
    primaryDark: '#277234',
    accentColor: '#32808f',
    backgroundColor: '#ffffff',
    surfaceColor: '#ffffff',
    textColor: '#3e444c',
    textMutedColor: '#5c6570'
  }),
  dark: Object.freeze({
    primaryColor: '#2e843d',
    primaryDark: '#277234',
    accentColor: '#87b2bb',
    backgroundColor: '#14171a',
    surfaceColor: '#1b1f22',
    textColor: '#e9ebec',
    textMutedColor: '#acb2b9'
  })
});

/**
 * The tokens the look picker shows as swatches, in order. The picker renders
 * them as `var(--if-…)` inside a `data-look` box, so customer colours show.
 */
export const LOOK_SWATCH_TOKENS = Object.freeze([
  '--if-primary',
  '--if-primary-subtle',
  '--if-fg',
  '--if-border-control'
]);

const PRIMARY = '#2e843d';

const mix = (color, partner, weight) => toHex(mixOklab(color, partner, weight));

/**
 * The resolved IntraFind token values without customer colours, per variant.
 * `color-mix()` expressions in intrafind.css are evaluated here in OKLab, the
 * same way the browser does. Enhanced variants list only what they change.
 */
export const INTRAFIND_TOKENS = Object.freeze({
  light: Object.freeze({
    '--if-bg': '#ffffff',
    '--if-surface': '#ffffff',
    '--if-surface-raised': '#ffffff',
    '--if-surface-muted': '#f4f5f6',
    '--if-surface-inset': '#f4f5f6',
    '--if-sunken': '#f4f5f6',
    '--if-sunken-hover': '#e1e3e5',
    '--if-subtle': '#f4f5f6',
    '--if-subtle-strong': '#e1e3e5',
    '--if-track': '#e1e3e5',
    '--if-control': '#ffffff',
    '--if-control-hover': '#f4f5f6',
    '--if-control-hover-strong': '#e1e3e5',
    '--if-fg': '#3e444c',
    '--if-fg-strong': '#14171a',
    '--if-fg-emphasis': '#292e33',
    '--if-fg-item': '#3e444c',
    '--if-fg-secondary': '#3e444c',
    '--if-fg-secondary-strong': '#3e444c',
    '--if-fg-muted-strong': '#5c6570',
    '--if-fg-tertiary': '#5c6570',
    '--if-fg-muted': '#5c6570',
    '--if-fg-placeholder': '#656d76',
    '--if-fg-subtle': '#656d76',
    '--if-fg-disabled': '#b5bbbf',
    '--if-border': '#e1e3e5',
    '--if-border-control': '#6a727c',
    '--if-border-subtle': '#f4f5f6',
    '--if-primary': PRIMARY,
    '--if-primary-hover': mix(PRIMARY, '#000000', 0.9),
    '--if-primary-pressed': mix(PRIMARY, '#000000', 0.8),
    '--if-primary-fg': mix(PRIMARY, '#000000', 0.94),
    '--if-on-primary': '#ffffff',
    '--if-primary-subtle': mix(PRIMARY, '#ffffff', 0.1),
    '--if-primary-subtle-strong': '#c0ddc5',
    '--if-secondary': '#32808f',
    '--if-focus': '#1b7298',
    '--if-link': '#0052cc',
    '--if-link-visited': '#681daa',
    '--if-success': '#00662c',
    '--if-success-subtle': '#e8f5ee',
    '--if-info': '#1e7794',
    '--if-info-subtle': '#eef8fc',
    '--if-warning': '#c0390c',
    '--if-warning-subtle': '#fef0ec',
    '--if-danger': '#d1000e',
    '--if-danger-strong': '#9e000b',
    '--if-danger-subtle': '#fff0f1',
    '--if-danger-fill': '#d1000e',
    '--if-danger-fill-hover': '#9e000b',
    '--if-star': '#ffb700',
    // Ramp steps the UI uses as text (`text-indigo-600`, `dark:text-indigo-400`)
    '--if-primary-400': mix(PRIMARY, '#ffffff', 0.66),
    '--if-primary-600': PRIMARY,
    '--if-gray-100': '#f4f5f6',
    '--if-gray-500': '#636b74',
    '--if-gray-600': '#5c6570',
    '--if-gray-700': '#3e444c',
    '--if-gray-900': '#14171a',
    '--if-gray-50': '#f9fafa',
    '--if-primary-100': mix(PRIMARY, '#ffffff', 0.15),
    // Primary-coloured text (text-indigo-*, text-primary): darker than the fills
    '--if-primary-text': mix(PRIMARY, '#000000', 0.85),
    '--if-primary-text-400': mix(PRIMARY, '#000000', 0.85),
    '--if-primary-text-500': mix(PRIMARY, '#000000', 0.85),
    '--if-primary-text-600': mix(PRIMARY, '#000000', 0.85),
    '--if-primary-text-700': mix(PRIMARY, '#000000', 0.8),
    '--if-primary-text-800': mix(PRIMARY, '#000000', 0.75)
  }),
  dark: Object.freeze({
    '--if-bg': '#14171a',
    '--if-surface': '#1b1f22',
    '--if-surface-raised': '#24292d',
    '--if-surface-muted': '#2d3339',
    '--if-surface-inset': '#171b1e',
    '--if-sunken': '#14171a',
    '--if-sunken-hover': '#24292d',
    '--if-subtle': '#2d3339',
    '--if-subtle-strong': '#3c4248',
    '--if-track': '#3c4248',
    '--if-control': '#24292d',
    '--if-control-hover': '#2d3339',
    '--if-control-hover-strong': '#3c4248',
    '--if-fg': '#e9ebec',
    '--if-fg-strong': '#f7f7f8',
    '--if-fg-emphasis': '#e9ebec',
    '--if-fg-item': '#e9ebec',
    '--if-fg-secondary': '#cdd1d5',
    '--if-fg-secondary-strong': '#e1e3e5',
    '--if-fg-muted-strong': '#cdd1d5',
    '--if-fg-tertiary': '#acb2b9',
    '--if-fg-muted': '#acb2b9',
    '--if-fg-placeholder': '#acb2b9',
    '--if-fg-subtle': '#979ea5',
    '--if-fg-disabled': '#5c6570',
    '--if-border': '#3c4248',
    '--if-border-control': '#7c858d',
    '--if-border-subtle': '#2d3339',
    '--if-primary': PRIMARY,
    '--if-primary-hover': mix(PRIMARY, '#000000', 0.9),
    '--if-primary-pressed': mix(PRIMARY, '#000000', 0.8),
    '--if-primary-fg': mix(PRIMARY, '#ffffff', 0.6),
    '--if-on-primary': '#ffffff',
    '--if-primary-subtle': mix(PRIMARY, '#14171a', 0.2),
    '--if-primary-subtle-strong': '#2d4d33',
    '--if-secondary': mix('#32808f', '#ffffff', 0.6),
    '--if-focus': '#5ab9e2',
    '--if-link': '#7aafff',
    '--if-link-visited': '#caa0ee',
    '--if-success': '#4dcb86',
    '--if-success-subtle': '#16291e',
    '--if-info': '#5ebede',
    '--if-info-subtle': '#132a33',
    '--if-warning': '#f59047',
    '--if-warning-subtle': '#33190f',
    '--if-danger': '#f76e77',
    '--if-danger-strong': '#ff9aa1',
    '--if-danger-subtle': '#43191c',
    '--if-danger-fill': '#d1000e',
    '--if-danger-fill-hover': '#9e000b',
    '--if-star': '#ffb700',
    '--if-primary-400': mix(PRIMARY, '#ffffff', 0.66),
    '--if-gray-400': '#979ea5',
    '--if-gray-300': '#cdd1d5',
    '--if-gray-800': '#292e33',
    '--if-gray-900': '#14171a',
    '--if-gray-700': '#3e444c',
    '--if-primary-text': mix(PRIMARY, '#ffffff', 0.45),
    '--if-primary-text-400': mix(PRIMARY, '#ffffff', 0.45),
    '--if-primary-text-500': mix(PRIMARY, '#ffffff', 0.45),
    '--if-primary-text-600': mix(PRIMARY, '#ffffff', 0.45),
    '--if-primary-text-700': mix(PRIMARY, '#ffffff', 0.45),
    '--if-primary-text-800': mix(PRIMARY, '#ffffff', 0.4)
  }),
  enhancedLight: Object.freeze({
    // Pinned with the text, as in enhanced dark: a customer surface would not
    // pair with the dark text.
    '--if-bg': '#ffffff',
    '--if-surface': '#ffffff',
    '--if-fg': '#14171a',
    '--if-fg-strong': '#14171a',
    '--if-fg-emphasis': '#14171a',
    '--if-fg-item': '#14171a',
    '--if-fg-secondary': '#14171a',
    '--if-fg-secondary-strong': '#14171a',
    '--if-fg-muted-strong': '#3e444c',
    '--if-fg-tertiary': '#3e444c',
    '--if-fg-muted': '#3e444c',
    '--if-fg-placeholder': '#4b525a',
    '--if-fg-subtle': '#4b525a',
    '--if-border': '#6a727c',
    '--if-border-control': '#3e444c',
    '--if-primary': mix(PRIMARY, '#000000', 0.78),
    '--if-primary-hover': mix(mix(PRIMARY, '#000000', 0.78), '#000000', 0.85),
    '--if-primary-fg': '#1f5c2a',
    '--if-focus': '#0f5573',
    '--if-link': '#003d99',
    '--if-link-visited': '#4f1585',
    '--if-danger': '#9e000b',
    '--if-danger-strong': '#7a0008',
    '--if-danger-fill': '#9e000b',
    '--if-danger-fill-hover': '#7a0008',
    '--if-success': '#00511f',
    '--if-info': '#155a70',
    '--if-warning': '#8f2a08',
    // --if-primary-600 is var(--if-primary) (tokens.css)
    '--if-primary-600': mix(PRIMARY, '#000000', 0.78),
    '--if-primary-text': mix(mix(PRIMARY, '#000000', 0.78), '#000000', 0.85),
    '--if-primary-text-600': mix(mix(PRIMARY, '#000000', 0.78), '#000000', 0.85),
    '--if-primary-text-700': mix(mix(PRIMARY, '#000000', 0.78), '#000000', 0.8),
    '--if-gray-400': '#5c6570',
    '--if-gray-500': '#4b525a',
    '--if-gray-600': '#3e444c'
  }),
  enhancedDark: Object.freeze({
    '--if-bg': '#0b0d0f',
    '--if-surface': '#121518',
    '--if-surface-raised': '#1b1f22',
    '--if-sunken': '#0b0d0f',
    '--if-fg': '#ffffff',
    '--if-fg-strong': '#ffffff',
    '--if-fg-emphasis': '#ffffff',
    '--if-fg-item': '#ffffff',
    '--if-fg-secondary': '#ffffff',
    '--if-fg-secondary-strong': '#ffffff',
    '--if-fg-muted-strong': '#d3d7db',
    '--if-fg-tertiary': '#d3d7db',
    '--if-fg-muted': '#d3d7db',
    '--if-fg-placeholder': '#c1c6cb',
    '--if-fg-subtle': '#c1c6cb',
    '--if-border': '#7c858d',
    '--if-border-control': '#b5bbbf',
    '--if-primary': mix(PRIMARY, '#000000', 0.78),
    '--if-primary-hover': mix(mix(PRIMARY, '#000000', 0.78), '#000000', 0.85),
    '--if-primary-fg': '#a3d1a8',
    '--if-focus': '#8fd3f0',
    '--if-link': '#a8c8ff',
    '--if-link-visited': '#dcc2f5',
    '--if-danger': '#ff9aa1',
    '--if-danger-strong': '#ffc2c6',
    '--if-danger-fill': '#9e000b',
    '--if-danger-fill-hover': '#7a0008',
    '--if-success': '#7fe0aa',
    '--if-info': '#8fd6ee',
    '--if-warning': '#ffb07a',
    '--if-gray-400': '#b5bbbf',
    '--if-primary-400': mix(PRIMARY, '#ffffff', 0.45),
    '--if-primary-text': mix(PRIMARY, '#ffffff', 0.4),
    '--if-primary-text-400': mix(PRIMARY, '#ffffff', 0.4),
    '--if-primary-text-500': mix(PRIMARY, '#ffffff', 0.4),
    '--if-primary-text-600': mix(PRIMARY, '#ffffff', 0.4),
    '--if-primary-text-700': mix(PRIMARY, '#ffffff', 0.4)
  })
});

/**
 * The token values of one IntraFind variant, with an enhanced variant laid
 * over its base mode.
 *
 * @param {'light'|'dark'|'enhancedLight'|'enhancedDark'} variant
 * @returns {Record<string, string>}
 */
export function intrafindTokens(variant) {
  if (variant === 'enhancedLight') {
    return { ...INTRAFIND_TOKENS.light, ...INTRAFIND_TOKENS.enhancedLight };
  }
  if (variant === 'enhancedDark') {
    return { ...INTRAFIND_TOKENS.dark, ...INTRAFIND_TOKENS.enhancedDark };
  }
  return { ...INTRAFIND_TOKENS[variant] };
}

/**
 * The colour pairs the IntraFind look keeps readable. `text` pairs need 4.5:1
 * (7:1 with enhanced contrast); `ui` pairs (control borders, the focus ring)
 * need 3:1 (4.5:1 for control borders with enhanced contrast).
 *
 * Each entry is `[foreground token, background token, kind, modes]`; `modes`
 * limits a pair to some variants when a token is used only there.
 *
 * @type {ReadonlyArray<readonly [string, string, 'text'|'ui', ReadonlyArray<string>?]>}
 */
export const LOOK_CONTRAST_PAIRS = Object.freeze([
  ['--if-fg', '--if-bg', 'text'],
  ['--if-fg', '--if-surface', 'text'],
  ['--if-fg', '--if-surface-raised', 'text'],
  ['--if-fg', '--if-subtle', 'text'],
  ['--if-fg', '--if-primary-subtle', 'text'],
  ['--if-fg-strong', '--if-bg', 'text'],
  // The paired text and fill tokens of the shared components.
  ['--if-fg', '--if-surface-muted', 'text'],
  ['--if-fg', '--if-control', 'text'],
  ['--if-fg', '--if-control-hover-strong', 'text'],
  ['--if-fg-emphasis', '--if-surface', 'text'],
  ['--if-fg-item', '--if-sunken', 'text'],
  ['--if-fg-item', '--if-sunken-hover', 'text'],
  ['--if-fg-secondary', '--if-surface', 'text'],
  ['--if-fg-secondary', '--if-sunken-hover', 'text'],
  ['--if-fg-secondary-strong', '--if-control', 'text'],
  ['--if-fg-secondary-strong', '--if-control-hover-strong', 'text'],
  ['--if-fg-muted-strong', '--if-surface', 'text'],
  ['--if-fg-tertiary', '--if-surface', 'text'],
  ['--if-fg-tertiary', '--if-sunken', 'text'],
  ['--if-fg-tertiary', '--if-sunken-hover', 'text'],
  ['--if-fg-muted', '--if-surface-inset', 'text'],
  ['--if-fg-placeholder', '--if-control', 'text'],
  ['--if-fg-placeholder', '--if-surface', 'text'],
  ['--if-on-primary', '--if-danger-fill', 'text'],
  ['--if-on-primary', '--if-danger-fill-hover', 'text'],
  ['--if-fg-muted', '--if-bg', 'text'],
  ['--if-fg-muted', '--if-surface', 'text'],
  ['--if-fg-muted', '--if-subtle', 'text'],
  ['--if-fg-subtle', '--if-bg', 'text'],
  ['--if-fg-subtle', '--if-surface', 'text'],
  ['--if-primary-fg', '--if-bg', 'text'],
  ['--if-primary-fg', '--if-surface', 'text'],
  ['--if-primary-fg', '--if-primary-subtle', 'text'],
  ['--if-on-primary', '--if-primary', 'text'],
  ['--if-on-primary', '--if-primary-hover', 'text'],
  ['--if-link', '--if-bg', 'text'],
  ['--if-link', '--if-surface', 'text'],
  ['--if-link-visited', '--if-bg', 'text'],
  ['--if-success', '--if-bg', 'text'],
  ['--if-success', '--if-success-subtle', 'text'],
  ['--if-info', '--if-bg', 'text'],
  ['--if-info', '--if-info-subtle', 'text'],
  ['--if-warning', '--if-bg', 'text'],
  ['--if-warning', '--if-warning-subtle', 'text'],
  ['--if-danger', '--if-bg', 'text'],
  ['--if-danger', '--if-danger-subtle', 'text'],
  ['--if-danger-strong', '--if-bg', 'text'],
  ['--if-border-control', '--if-bg', 'ui'],
  ['--if-border-control', '--if-surface', 'ui'],
  ['--if-border-control', '--if-control', 'ui'],
  ['--if-focus', '--if-bg', 'ui'],
  ['--if-focus', '--if-surface', 'ui'],
  ['--if-focus', '--if-subtle', 'ui'],
  // The secondary as text or accent on dark pages.
  ['--if-secondary', '--if-bg', 'text', ['dark', 'enhancedDark']],
  // The legacy ramp classes the UI uses most for text (`text-indigo-600`,
  // `text-gray-500`, `dark:text-indigo-400`, `dark:text-gray-400`).
  ['--if-primary-600', '--if-bg', 'text', ['light', 'enhancedLight']],
  ['--if-gray-500', '--if-bg', 'text', ['light', 'enhancedLight']],
  ['--if-gray-500', '--if-gray-100', 'text', ['light', 'enhancedLight']],
  ['--if-gray-600', '--if-bg', 'text', ['light', 'enhancedLight']],
  ['--if-gray-600', '--if-gray-100', 'text', ['light', 'enhancedLight']],
  ['--if-primary-400', '--if-gray-900', 'text', ['dark', 'enhancedDark']],
  ['--if-gray-400', '--if-gray-900', 'text', ['dark', 'enhancedDark']],
  ['--if-gray-400', '--if-gray-800', 'text', ['dark', 'enhancedDark']],
  // Primary-coloured text (text-indigo-600/700, text-primary, text-admin-accent)
  // on the pages, the greys and the primary tints it sits on.
  ...['--if-bg', '--if-gray-50', '--if-gray-100', '--if-primary-subtle', '--if-primary-100'].map(
    bg => ['--if-primary-text-600', bg, 'text', ['light', 'enhancedLight']]
  ),
  ['--if-primary-text', '--if-gray-50', 'text', ['light', 'enhancedLight']],
  ['--if-primary-text-700', '--if-primary-subtle-strong', 'text', ['light', 'enhancedLight']],
  ['--if-primary-text-400', '--if-gray-900', 'text', ['dark', 'enhancedDark']],
  ['--if-primary-text-400', '--if-gray-800', 'text', ['dark', 'enhancedDark']],
  ['--if-primary-text-400', '--if-gray-700', 'text', ['dark']],
  ['--if-primary-text-600', '--if-surface', 'text', ['dark', 'enhancedDark']]
]);
