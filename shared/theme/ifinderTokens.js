// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * iFinder's design tokens (`--ifs-*`) and how iHub takes them over.
 *
 * One mapping and one validator for every way iFinder's colours reach iHub:
 *
 * - the iFinder theme import in **Admin → UI Customization → Theme & styles**
 *   (`shared/theme/ifinderThemeImport.js`, #4222);
 * - the host theme bridge, when iHub runs inside iFinder (phase 3);
 * - the sync from a read-only iFinder address (phase 5).
 *
 * The key list is a contract with iFinder: it equals `HOST_THEME_TOKEN_KEYS`
 * in iFinder's `searchbar/app/js/services/ihub/hostTheme.ts`. iHub ignores
 * keys it does not know, so iFinder can add a key before iHub uses it. A key
 * is never renamed or removed without a protocol change.
 *
 * Everything here is pure (no DOM, no config): the browser passes
 * `CSS.supports` as `cssSupports`, the server runs the structural checks only.
 * Mapping table and rules: concepts/ifinder-design-alignment/04-host-theme-bridge.md
 * ("Mapping onto iHub's tokens", "What iHub does with the message").
 *
 * @module shared/theme/ifinderTokens
 */

import { contrastRatio, isSafeCssColor, mixOklab, toHex, MIN_TEXT_CONTRAST } from './contrast.js';
import { INTRAFIND_TOKENS } from '../looks.js';

/** The iFinder tokens iHub reads, in the order of iFinder's `HOST_THEME_TOKEN_KEYS`. */
export const IFINDER_TOKEN_KEYS = Object.freeze([
  '--ifs-primary-color',
  '--ifs-primary-color__hover',
  '--ifs-primary-color__active',
  '--ifs-primary-color-light',
  '--ifs-primary-color-light__active',
  '--ifs-font-color__primary',
  '--ifs-secondary',
  '--ifs-page-color-background',
  '--ifs-grey__lightest',
  '--ifs-font-color__dark',
  '--ifs-font-color__standard',
  '--ifs-font-color__light',
  '--ifs-font-color__lightest',
  '--ifs-border-color',
  '--ifs-control-border-color',
  '--ifs-focus-color',
  '--ifs-source-title',
  '--ifs-hit-title-visited',
  '--ifs-keyword-highlight',
  '--ifs-semantic-success__dark',
  '--ifs-semantic-info__dark',
  '--ifs-semantic-warning',
  '--ifs-semantic-error',
  '--ifs-semantic-info__light',
  '--ifs-semantic-error__light',
  '--ifs-font__standard',
  '--ifs-border-radius',
  '--ifs-modal__wrapper-background-color'
]);

/**
 * The iHub tokens each iFinder token sets. One iFinder token can set two iHub
 * tokens (the page background is iHub's page and surface).
 */
export const IFINDER_TOKEN_MAP = Object.freeze({
  '--ifs-primary-color': Object.freeze(['--if-primary']),
  '--ifs-primary-color__hover': Object.freeze(['--if-primary-hover']),
  '--ifs-primary-color__active': Object.freeze(['--if-primary-pressed']),
  '--ifs-primary-color-light': Object.freeze(['--if-primary-subtle']),
  '--ifs-primary-color-light__active': Object.freeze(['--if-primary-subtle-strong']),
  '--ifs-font-color__primary': Object.freeze(['--if-primary-fg']),
  '--ifs-secondary': Object.freeze(['--if-secondary']),
  '--ifs-page-color-background': Object.freeze(['--if-bg', '--if-surface']),
  '--ifs-grey__lightest': Object.freeze(['--if-sunken', '--if-subtle']),
  '--ifs-font-color__dark': Object.freeze(['--if-fg-strong']),
  '--ifs-font-color__standard': Object.freeze(['--if-fg']),
  '--ifs-font-color__light': Object.freeze(['--if-fg-muted']),
  '--ifs-font-color__lightest': Object.freeze(['--if-fg-subtle']),
  '--ifs-border-color': Object.freeze(['--if-border']),
  '--ifs-control-border-color': Object.freeze(['--if-border-control']),
  '--ifs-focus-color': Object.freeze(['--if-focus']),
  '--ifs-source-title': Object.freeze(['--if-link']),
  '--ifs-hit-title-visited': Object.freeze(['--if-link-visited']),
  '--ifs-keyword-highlight': Object.freeze(['--if-highlight']),
  '--ifs-semantic-success__dark': Object.freeze(['--if-success']),
  '--ifs-semantic-info__dark': Object.freeze(['--if-info']),
  '--ifs-semantic-warning': Object.freeze(['--if-warning']),
  '--ifs-semantic-error': Object.freeze(['--if-danger']),
  '--ifs-semantic-info__light': Object.freeze(['--if-info-subtle']),
  '--ifs-semantic-error__light': Object.freeze(['--if-danger-subtle']),
  '--ifs-font__standard': Object.freeze(['--if-font-sans']),
  '--ifs-border-radius': Object.freeze(['--if-radius-control']),
  '--ifs-modal__wrapper-background-color': Object.freeze(['--if-scrim'])
});

/** What kind of value an iFinder token holds; everything not listed is a colour. */
const NON_COLOUR_KINDS = Object.freeze({
  '--ifs-font__standard': 'font',
  '--ifs-border-radius': 'length'
});

/**
 * The kind of value each iHub token an import may set holds: `colour`,
 * `length` or `font`. The keys are exactly the tokens of {@link IFINDER_TOKEN_MAP}.
 * @type {Readonly<Record<string, 'colour'|'length'|'font'>>}
 */
export const IMPORTED_TOKEN_KINDS = Object.freeze(
  Object.fromEntries(
    IFINDER_TOKEN_KEYS.flatMap(key =>
      IFINDER_TOKEN_MAP[key].map(token => [token, NON_COLOUR_KINDS[key] || 'colour'])
    )
  )
);

/** At most this many tokens in one message or import. */
export const MAX_TOKEN_ENTRIES = 64;

/** At most this many characters in one value. */
export const MAX_TOKEN_VALUE_LENGTH = 128;

/** Text no value may contain: it could load a resource or add CSS rules. */
const FORBIDDEN_FRAGMENTS = Object.freeze(['url(', ';', '{', '}', '\\', '/*', 'expression']);

/** The fonts iHub ships, plus web-safe system fonts that load nothing. */
export const BUILTIN_FONT_FAMILIES = Object.freeze(['Lato', 'Inter', 'Arial', 'Helvetica']);

/** The CSS generic families. */
export const GENERIC_FONT_FAMILIES = Object.freeze([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  'ui-rounded'
]);

/**
 * Other names of an allowed font: iFinder serves Lato's Latin subset as
 * `LatoLatinWeb`, which is iHub's Lato.
 */
export const FONT_ALIASES = Object.freeze({
  latolatinweb: 'Lato',
  latolatinwebsemibold: 'Lato',
  latolatinwebbold: 'Lato',
  latoweb: 'Lato'
});

/**
 * Why a token was not taken. A closed set, so the UI can translate it
 * (`admin.ui.styles.ifinderImport.reason.<code>`) and a metric could count it.
 * @typedef {'too-many'|'unknown-key'|'not-text'|'too-long'|'forbidden'|'invalid-colour'|'invalid-length'|'font-not-allowed'|'unresolved'} RejectReason
 */

/** A safe CSS length: `0`, or a number with px, rem, em or %. */
const SAFE_LENGTH = /^(0|\d{1,4}(\.\d{1,4})?(px|rem|em|%))$/;

/** One font family name, without quotes. */
const FONT_NAME = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,63}$/;

/**
 * Normalises a font stack against the allowlist.
 *
 * @param {string} value - e.g. `"LatoLatinWeb", Arial, sans-serif`
 * @param {string[]} fontAllowlist - Extra names the admin allows
 * @returns {string|null} the stack with canonical names (`Lato, Arial, sans-serif`), or null when a name is not allowed
 */
export function normalizeFontStack(value, fontAllowlist = []) {
  const allowed = new Map(
    [...BUILTIN_FONT_FAMILIES, ...(Array.isArray(fontAllowlist) ? fontAllowlist : [])]
      .filter(name => typeof name === 'string' && FONT_NAME.test(name.trim()))
      .map(name => [name.trim().toLowerCase(), name.trim()])
  );
  const generic = new Set(GENERIC_FONT_FAMILIES);
  const names = [];
  for (const raw of value.split(',')) {
    const name = raw
      .trim()
      .replace(/^(['"])(.*)\1$/, '$2')
      .trim();
    if (!FONT_NAME.test(name)) return null;
    const lower = name.toLowerCase();
    let canonical = null;
    if (generic.has(lower)) canonical = lower;
    else if (FONT_ALIASES[lower]) canonical = FONT_ALIASES[lower];
    else if (allowed.has(lower)) canonical = allowed.get(lower);
    if (!canonical) return null;
    const quoted = canonical.includes(' ') ? `'${canonical}'` : canonical;
    if (!names.includes(quoted)) names.push(quoted);
  }
  return names.length > 0 ? names.join(', ') : null;
}

/**
 * Checks one value of a given kind.
 *
 * @param {'colour'|'length'|'font'} kind
 * @param {unknown} value
 * @param {Object} [options]
 * @param {string[]} [options.fontAllowlist] - Extra font names the admin allows
 * @param {(property: string, value: string) => boolean} [options.cssSupports] - `CSS.supports`, in the browser
 * @returns {{ value: string }|{ reason: RejectReason }} the value to use (trimmed; a font stack normalised), or why it is refused
 * @example
 * checkTokenValue('colour', 'hsla(130, 48%, 35%, 1)'); // { value: 'hsla(130, 48%, 35%, 1)' }
 * checkTokenValue('colour', 'url(x)');                 // { reason: 'forbidden' }
 */
export function checkTokenValue(kind, value, { fontAllowlist = [], cssSupports } = {}) {
  if (typeof value !== 'string') return { reason: 'not-text' };
  const trimmed = value.trim();
  if (trimmed.length === 0) return { reason: 'not-text' };
  if (trimmed.length > MAX_TOKEN_VALUE_LENGTH) return { reason: 'too-long' };
  const lower = trimmed.toLowerCase();
  if (FORBIDDEN_FRAGMENTS.some(fragment => lower.includes(fragment))) {
    return { reason: 'forbidden' };
  }
  const supports = (property, candidate) =>
    typeof cssSupports !== 'function' || cssSupports(property, candidate) === true;

  if (kind === 'length') {
    return SAFE_LENGTH.test(lower) && supports('border-radius', trimmed)
      ? { value: trimmed }
      : { reason: 'invalid-length' };
  }
  if (kind === 'font') {
    const stack = normalizeFontStack(trimmed, fontAllowlist);
    return stack ? { value: stack } : { reason: 'font-not-allowed' };
  }
  return isSafeCssColor(trimmed) && supports('color', trimmed)
    ? { value: trimmed }
    : { reason: 'invalid-colour' };
}

/** Whether a value is a plain object (not an array, not null). */
const isPlainObject = value =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/**
 * Validates iFinder tokens and maps them onto iHub's tokens.
 *
 * Rules (Appendix D, "What iHub does with the message"): at most 64 entries,
 * known keys only, each value at most 128 characters and free of `url(`, `;`,
 * `{`, `}`, `\`, `/*` and `expression`; colours must be safe CSS colours (and
 * pass `cssSupports('color', …)` when given), the radius a safe CSS length,
 * the font only names from the allowlist. An explicit hover or pressed colour
 * is kept as its own token, so it wins over the one iHub would derive.
 *
 * @param {unknown} tokens - `{ '--ifs-primary-color': 'hsla(130, 48%, 35%, 1)', … }`
 * @param {Object} [options]
 * @param {string[]} [options.fontAllowlist] - Extra font names the admin allows
 * @param {(property: string, value: string) => boolean} [options.cssSupports] - `CSS.supports`, in the browser
 * @returns {{ accepted: Record<string, string>, rejected: Array<{ key: string, reason: RejectReason }> }}
 *   `accepted` keyed by iHub token (`--if-primary`), in the order of the key list
 * @example
 * validateIfinderTokens({ '--ifs-primary-color': '#2e843d', '--ifs-x': 'red' });
 * // { accepted: { '--if-primary': '#2e843d' }, rejected: [{ key: '--ifs-x', reason: 'unknown-key' }] }
 */
export function validateIfinderTokens(tokens, options = {}) {
  const accepted = {};
  const rejected = [];
  if (!isPlainObject(tokens)) return { accepted, rejected };
  const entries = Object.entries(tokens);
  if (entries.length > MAX_TOKEN_ENTRIES) {
    return { accepted, rejected: [{ key: '*', reason: 'too-many' }] };
  }
  const values = new Map(entries);
  for (const [key] of entries) {
    if (!Object.hasOwn(IFINDER_TOKEN_MAP, key)) rejected.push({ key, reason: 'unknown-key' });
  }
  for (const key of IFINDER_TOKEN_KEYS) {
    if (!values.has(key)) continue;
    const result = checkTokenValue(NON_COLOUR_KINDS[key] || 'colour', values.get(key), options);
    if (result.reason) {
      rejected.push({ key, reason: result.reason });
      continue;
    }
    for (const token of IFINDER_TOKEN_MAP[key]) accepted[token] = result.value;
  }
  return { accepted, rejected };
}

/**
 * Validates tokens already mapped onto iHub's names, as stored in `ui.json`
 * `theme.imported.tokens`. The server runs it on every save.
 *
 * @param {unknown} tokens - `{ '--if-primary': '#2e843d', … }`
 * @param {Object} [options] - As for {@link validateIfinderTokens}
 * @returns {{ accepted: Record<string, string>, rejected: Array<{ key: string, reason: RejectReason }> }}
 */
export function validateImportedTokens(tokens, options = {}) {
  const accepted = {};
  const rejected = [];
  if (!isPlainObject(tokens)) return { accepted, rejected: [{ key: '*', reason: 'not-text' }] };
  const entries = Object.entries(tokens);
  if (entries.length > MAX_TOKEN_ENTRIES) {
    return { accepted, rejected: [{ key: '*', reason: 'too-many' }] };
  }
  for (const [key, value] of entries) {
    const kind = Object.hasOwn(IMPORTED_TOKEN_KINDS, key) ? IMPORTED_TOKEN_KINDS[key] : null;
    if (!kind) {
      rejected.push({ key, reason: 'unknown-key' });
      continue;
    }
    const result = checkTokenValue(kind, value, options);
    if (result.reason) rejected.push({ key, reason: result.reason });
    else accepted[key] = result.value;
  }
  return { accepted, rejected };
}

/** The Classic light values of the roles the contrast guard checks (tokens.css). */
const CLASSIC_LIGHT = Object.freeze({
  '--if-bg': '#ffffff',
  '--if-fg': '#101828',
  '--if-primary': '#4f46e5',
  '--if-on-primary': '#ffffff'
});

/** WCAG 2.2 AA minimum for a non-text element such as a focus ring. */
const MIN_UI_CONTRAST = 3;

/**
 * The light value of a role with the imported tokens laid over a look, with
 * the roles iHub derives from the primary computed the way the look does.
 *
 * @param {Record<string, string>} accepted
 * @param {'intrafind'|'classic'} look
 * @returns {Record<string, string>}
 */
function effectiveLightRoles(accepted, look) {
  const intrafind = look === 'intrafind';
  const base = intrafind ? INTRAFIND_TOKENS.light : CLASSIC_LIGHT;
  const primary = accepted['--if-primary'] || base['--if-primary'];
  const mix = (partner, weight) => toHex(mixOklab(primary, partner, weight)) || primary;
  return {
    bg: accepted['--if-bg'] || base['--if-bg'],
    fg: accepted['--if-fg'] || base['--if-fg'],
    primary,
    onPrimary: base['--if-on-primary'] || '#ffffff',
    // IntraFind: primary-fg mixes 92 % primary with black, primary-subtle 10 %
    // primary with white (looks/intrafind.css). Classic: ramp 600 and 50.
    primaryFg: accepted['--if-primary-fg'] || (intrafind ? mix('#000000', 0.92) : primary),
    primarySubtle:
      accepted['--if-primary-subtle'] || (intrafind ? mix('#ffffff', 0.1) : mix('#ffffff', 0.08)),
    // Classic focus is ramp 500 (85 % primary with white).
    focus: accepted['--if-focus'] || (intrafind ? base['--if-focus'] : mix('#ffffff', 0.85))
  };
}

/**
 * @typedef {Object} ContrastFallback
 * @property {'text-on-bg'|'on-primary'|'primary-fg-on-subtle'|'focus-on-bg'} pair - The pair that fails
 * @property {string} token - The imported iHub token iHub drops, so the look's own value applies
 * @property {string} foreground - Colour as checked
 * @property {string} background - Colour as checked
 * @property {number} ratio - The contrast ratio
 * @property {number} minimum - What the pair needs (4.5 for text, 3 for the focus ring)
 */

/**
 * The contrast guard: recomputes the pairs that carry text or focus, in light
 * mode, with the imported tokens over a look. For every pair below WCAG AA it
 * names the imported role to drop, so iHub keeps the look's (or the derived)
 * value for that one role:
 *
 * | pair                   | needs | role dropped, in this order |
 * |------------------------|-------|-----------------------------|
 * | body text on the page  | 4.5   | `--if-fg`, else `--if-bg` |
 * | white on the primary   | 4.5   | `--if-primary` (with its hover and pressed colours) |
 * | primary text on tint   | 4.5   | `--if-primary-fg`, else `--if-primary-subtle` |
 * | focus ring on the page | 3     | `--if-focus` |
 *
 * A pair none of whose colours was imported is not reported (the look keeps
 * its own pairs readable). Colours that cannot be parsed are skipped.
 *
 * @param {Record<string, string>} accepted - From {@link validateIfinderTokens}
 * @param {'intrafind'|'classic'} [look='intrafind'] - The look under the imported tokens
 * @returns {{ fallbacks: ContrastFallback[], tokens: Record<string, string> }}
 *   the failing pairs, and `accepted` without the dropped roles
 * @example
 * guardContrast({ '--if-primary': '#ffe066' }).fallbacks[0].token; // '--if-primary'
 */
export function guardContrast(accepted = {}, look = 'intrafind') {
  const roles = effectiveLightRoles(accepted, look);
  const has = token => Object.hasOwn(accepted, token);
  const candidates = [
    {
      pair: 'text-on-bg',
      foreground: roles.fg,
      background: roles.bg,
      minimum: MIN_TEXT_CONTRAST,
      drop: has('--if-fg') ? ['--if-fg'] : has('--if-bg') ? ['--if-bg', '--if-surface'] : []
    },
    {
      pair: 'on-primary',
      foreground: roles.onPrimary,
      background: roles.primary,
      minimum: MIN_TEXT_CONTRAST,
      drop: has('--if-primary')
        ? ['--if-primary', '--if-primary-hover', '--if-primary-pressed']
        : []
    },
    {
      pair: 'primary-fg-on-subtle',
      foreground: roles.primaryFg,
      background: roles.primarySubtle,
      minimum: MIN_TEXT_CONTRAST,
      drop: has('--if-primary-fg')
        ? ['--if-primary-fg']
        : has('--if-primary-subtle')
          ? ['--if-primary-subtle']
          : []
    },
    {
      pair: 'focus-on-bg',
      foreground: roles.focus,
      background: roles.bg,
      minimum: MIN_UI_CONTRAST,
      drop: has('--if-focus') ? ['--if-focus'] : []
    }
  ];

  const tokens = { ...accepted };
  const fallbacks = [];
  for (const candidate of candidates) {
    if (candidate.drop.length === 0) continue;
    const ratio = contrastRatio(candidate.foreground, candidate.background);
    if (ratio === null || ratio >= candidate.minimum) continue;
    for (const token of candidate.drop) delete tokens[token];
    fallbacks.push({
      pair: candidate.pair,
      token: candidate.drop[0],
      foreground: candidate.foreground,
      background: candidate.background,
      ratio,
      minimum: candidate.minimum
    });
  }
  return { fallbacks, tokens };
}
