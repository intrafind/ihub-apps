// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The derived primary ramp: every former indigo shade, computed from one
 * primary colour.
 *
 * The token layer (`client/src/styles/tokens.css`) ships the Classic ramp
 * `--if-primary-50 … --if-primary-950` as the Tailwind v3 indigo values, and
 * Tailwind's `--color-indigo-N` points at it. When a customer sets their own
 * primary colour, the ramp must follow, or `bg-indigo-50`, `text-indigo-400`
 * and friends would stay indigo next to a red button. This module is the
 * recipe for that ramp, shared by:
 *
 * - the server's `/api/theme.css` (`server/routes/themeRoutes.js`), for
 *   `theme.primaryColor` / `theme.darkMode.primaryColor`;
 * - the client's host theme bridge and theme import (later phases), which
 *   derive the ramp from a colour that arrives at runtime.
 *
 * Steps 50–500 mix the primary with white, 800–950 with black, in OKLab
 * (`color-mix(in oklab, …)`). 600 is the primary itself and 700 the hover
 * colour. The weights were fitted so that the Classic indigo `#4f46e5` gives
 * back the Tailwind v3 indigo ramp within a few sRGB units.
 *
 * Browser floor for `color-mix()`: Chrome 111, Firefox 113, Safari 16.2.
 *
 * @module shared/theme/primaryRamp
 */

/** The ramp steps, as used in `--if-primary-N` and `--color-indigo-N`. */
export const PRIMARY_RAMP_STEPS = Object.freeze([
  50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950
]);

/**
 * How each step is made. `mix` is the share of the primary colour (0–1) and
 * `with` the colour it is mixed with; `ref` steps point at another token.
 * @type {Readonly<Record<number, {mix?: number, with?: string, ref?: string}>>}
 */
export const PRIMARY_RAMP_RECIPE = Object.freeze({
  50: { mix: 0.08, with: 'white' },
  100: { mix: 0.15, with: 'white' },
  200: { mix: 0.27, with: 'white' },
  300: { mix: 0.45, with: 'white' },
  400: { mix: 0.66, with: 'white' },
  500: { mix: 0.85, with: 'white' },
  600: { ref: '--if-primary' },
  700: { ref: '--if-primary-hover' },
  800: { mix: 0.78, with: 'black' },
  900: { mix: 0.67, with: 'black' },
  950: { mix: 0.47, with: 'black' }
});

/** The hex value of each `with` keyword, for estimates outside CSS. */
export const RAMP_MIX_PARTNERS = Object.freeze({ white: '#ffffff', black: '#000000' });

/**
 * Normalises a custom property name: `ih-primary` and `--ih-primary` both
 * become `--ih-primary`.
 * @param {string} name
 * @returns {string}
 */
function asCustomProperty(name) {
  const trimmed = String(name).trim();
  return trimmed.startsWith('--') ? trimmed : `--${trimmed}`;
}

/**
 * Builds the CSS declarations of the primary ramp for a source variable.
 *
 * @param {string} [sourceVariable='--ih-primary'] - The custom property that holds the primary colour
 * @returns {Record<string, string>} `{ '--if-primary-50': 'color-mix(in oklab, var(--ih-primary) 8%, white)', … }`, in step order
 * @example
 * const ramp = buildPrimaryRamp('--ih-primary');
 * const css = Object.entries(ramp).map(([k, v]) => `${k}: ${v};`).join('\n');
 */
export function buildPrimaryRamp(sourceVariable = '--ih-primary') {
  const source = asCustomProperty(sourceVariable);
  const declarations = {};
  for (const step of PRIMARY_RAMP_STEPS) {
    const recipe = PRIMARY_RAMP_RECIPE[step];
    declarations[`--if-primary-${step}`] = recipe.ref
      ? `var(${recipe.ref})`
      : `color-mix(in oklab, var(${source}) ${Math.round(recipe.mix * 100)}%, ${recipe.with})`;
  }
  return declarations;
}

/**
 * The expression for a derived hover colour when only the primary colour is
 * set: the primary darkened in OKLab, close to Classic indigo-600 → 700.
 *
 * @param {string} [sourceVariable='--ih-primary']
 * @returns {string} a `color-mix()` expression
 */
export function derivedHoverExpression(sourceVariable = '--ih-primary') {
  return `color-mix(in oklab, var(${asCustomProperty(sourceVariable)}) 90%, black)`;
}
