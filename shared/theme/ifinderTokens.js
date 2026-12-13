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

import {
  contrastRatio,
  isSafeCssColor,
  mixOklab,
  parseColor,
  toHex,
  MIN_TEXT_CONTRAST
} from './contrast.js';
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
 * @typedef {'too-many'|'unknown-key'|'not-text'|'too-long'|'forbidden'|'invalid-colour'|'invalid-length'|'font-not-allowed'|'unresolved'|'unmeasurable'|'contrast'} RejectReason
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
    const reason =
      result.reason ||
      IFINDER_TOKEN_MAP[key].map(token => measurableReason(token, result.value)).find(Boolean);
    if (reason) {
      rejected.push({ key, reason });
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
    const reason = result.reason || measurableReason(key, result.value);
    if (reason) rejected.push({ key, reason });
    else accepted[key] = result.value;
  }
  return { accepted, rejected };
}

/** WCAG 2.2 AA minimum for a non-text element such as a focus ring or a control border. */
const MIN_UI_CONTRAST = 3;

/**
 * The colour pairs the contrast guard checks, in light mode: `[id, foreground
 * role, background role, minimum]`. A role the import does not set has the
 * look's value (or the value the look derives from the primary).
 */
export const GUARDED_PAIRS = Object.freeze([
  ['text-on-bg', '--if-fg', '--if-bg', MIN_TEXT_CONTRAST],
  ['text-on-surface', '--if-fg', '--if-surface', MIN_TEXT_CONTRAST],
  ['text-on-subtle', '--if-fg', '--if-subtle', MIN_TEXT_CONTRAST],
  ['strong-on-bg', '--if-fg-strong', '--if-bg', MIN_TEXT_CONTRAST],
  ['muted-on-bg', '--if-fg-muted', '--if-bg', MIN_TEXT_CONTRAST],
  ['placeholder-on-bg', '--if-fg-subtle', '--if-bg', MIN_TEXT_CONTRAST],
  ['on-primary', '--if-on-primary', '--if-primary', MIN_TEXT_CONTRAST],
  ['on-primary-hover', '--if-on-primary', '--if-primary-hover', MIN_TEXT_CONTRAST],
  ['on-primary-pressed', '--if-on-primary', '--if-primary-pressed', MIN_TEXT_CONTRAST],
  ['primary-fg-on-bg', '--if-primary-fg', '--if-bg', MIN_TEXT_CONTRAST],
  ['primary-fg-on-subtle', '--if-primary-fg', '--if-primary-subtle', MIN_TEXT_CONTRAST],
  ['text-on-primary-subtle', '--if-fg', '--if-primary-subtle', MIN_TEXT_CONTRAST],
  ['link-on-bg', '--if-link', '--if-bg', MIN_TEXT_CONTRAST],
  ['link-visited-on-bg', '--if-link-visited', '--if-bg', MIN_TEXT_CONTRAST],
  ['success-on-bg', '--if-success', '--if-bg', MIN_TEXT_CONTRAST],
  ['success-on-tint', '--if-success', '--if-success-subtle', MIN_TEXT_CONTRAST],
  ['info-on-bg', '--if-info', '--if-bg', MIN_TEXT_CONTRAST],
  ['info-on-tint', '--if-info', '--if-info-subtle', MIN_TEXT_CONTRAST],
  ['warning-on-bg', '--if-warning', '--if-bg', MIN_TEXT_CONTRAST],
  ['warning-on-tint', '--if-warning', '--if-warning-subtle', MIN_TEXT_CONTRAST],
  ['danger-on-bg', '--if-danger', '--if-bg', MIN_TEXT_CONTRAST],
  ['danger-on-tint', '--if-danger', '--if-danger-subtle', MIN_TEXT_CONTRAST],
  ['focus-on-bg', '--if-focus', '--if-bg', MIN_UI_CONTRAST],
  ['control-border-on-bg', '--if-border-control', '--if-bg', MIN_UI_CONTRAST]
]);

/** Every role the guard measures: these must be opaque colours iHub can measure. */
export const GUARDED_ROLES = Object.freeze([
  ...new Set(GUARDED_PAIRS.flatMap(([, fg, bg]) => [fg, bg]).filter(t => t !== '--if-on-primary'))
]);

/** Tokens that come from one iFinder token, or follow one, and are dropped together. */
const DROP_GROUPS = Object.freeze({
  '--if-primary': ['--if-primary', '--if-primary-hover', '--if-primary-pressed'],
  '--if-bg': ['--if-bg', '--if-surface'],
  '--if-surface': ['--if-bg', '--if-surface'],
  '--if-sunken': ['--if-sunken', '--if-subtle'],
  '--if-subtle': ['--if-sunken', '--if-subtle']
});

/**
 * Why a colour cannot be used for a guarded role, or null when it can:
 * `currentColor` never (it is not a colour of its own); a guarded role only
 * as an opaque colour the guard can measure (hex, `rgb()`, `hsl()`).
 *
 * @param {string} token - The iHub token
 * @param {string|undefined} value - An accepted value
 * @returns {null|'unmeasurable'}
 */
function measurableReason(token, value) {
  if (IMPORTED_TOKEN_KINDS[token] !== 'colour' || typeof value !== 'string') return null;
  if (value.trim().toLowerCase() === 'currentcolor') return 'unmeasurable';
  if (!GUARDED_ROLES.includes(token)) return null;
  const parsed = parseColor(value);
  return parsed && parsed.a >= 1 ? null : 'unmeasurable';
}

/** The Classic light values of the guarded roles (tokens.css, Tailwind v4 shades as hex). */
const CLASSIC_LIGHT = Object.freeze({
  '--if-bg': '#ffffff',
  '--if-surface': '#ffffff',
  '--if-subtle': '#f3f4f6',
  '--if-fg': '#101828',
  '--if-fg-strong': '#101828',
  '--if-fg-muted': '#6a7282',
  '--if-fg-subtle': '#99a1af',
  '--if-border-control': '#d1d5dc',
  '--if-on-primary': '#ffffff',
  '--if-success': '#008236',
  '--if-success-subtle': '#f0fdf4',
  '--if-info': '#155dfc',
  '--if-info-subtle': '#eff6ff',
  '--if-warning': '#bb4d00',
  '--if-warning-subtle': '#fffbeb',
  '--if-danger': '#e7000b',
  '--if-danger-subtle': '#fef2f2'
});

/** The looks the guard checks against when none is named: an import must read well in both. */
const ALL_LOOKS = Object.freeze(['intrafind', 'classic']);

/** The roles a look derives from the primary: they follow an imported primary. */
const PRIMARY_DERIVED_ROLES = Object.freeze({
  intrafind: Object.freeze([
    '--if-primary-hover',
    '--if-primary-pressed',
    '--if-primary-fg',
    '--if-primary-subtle'
  ]),
  classic: Object.freeze([
    '--if-primary-hover',
    '--if-primary-pressed',
    '--if-primary-fg',
    '--if-primary-subtle',
    '--if-focus',
    '--if-link',
    '--if-link-visited'
  ])
});

/** The colours the guard reads, foreground and background of every pair. */
export const GUARDED_PAIR_ROLES = Object.freeze([
  ...new Set(GUARDED_PAIRS.flatMap(([, fg, bg]) => [fg, bg]))
]);

/**
 * The light value of every guarded role with the given tokens laid over a
 * look; roles the look derives from the primary are computed from the
 * effective primary, as the look's CSS does.
 *
 * `page` holds the colours the page shows without the tokens (a customer
 * theme over the look); they replace the look's stock values. When the tokens
 * bring a primary, the roles derived from it follow that primary, not `page`.
 *
 * @param {Record<string, string>} tokens
 * @param {'intrafind'|'classic'} look
 * @param {Record<string, string>} [page={}]
 * @returns {Record<string, string>}
 */
function effectiveRoles(tokens, look, page = {}) {
  const intrafind = look === 'intrafind';
  const base = intrafind ? INTRAFIND_TOKENS.light : CLASSIC_LIGHT;
  const primaryImported = Object.hasOwn(tokens, '--if-primary');
  const primary =
    tokens['--if-primary'] ||
    page['--if-primary'] ||
    (intrafind ? base['--if-primary'] : '#4f46e5');
  const mix = (partner, weight) => toHex(mixOklab(primary, partner, weight)) || primary;
  const derived = intrafind
    ? {
        '--if-primary-hover': mix('#000000', 0.9),
        '--if-primary-pressed': mix('#000000', 0.8),
        '--if-primary-fg': mix('#000000', 0.92),
        '--if-primary-subtle': mix('#ffffff', 0.1)
      }
    : {
        '--if-primary-hover': primaryImported ? mix('#000000', 0.9) : '#4338ca',
        '--if-primary-pressed': mix('#000000', 0.78),
        '--if-primary-fg': primary,
        '--if-primary-subtle': mix('#ffffff', 0.08),
        '--if-focus': mix('#ffffff', 0.85),
        '--if-link': primary
      };
  const shown = { ...page };
  if (primaryImported) {
    for (const role of PRIMARY_DERIVED_ROLES[intrafind ? 'intrafind' : 'classic']) {
      delete shown[role];
    }
  }
  const roles = { ...base, ...derived, '--if-primary': primary, ...shown, ...tokens };
  if (
    !intrafind &&
    !Object.hasOwn(tokens, '--if-link-visited') &&
    (Object.hasOwn(tokens, '--if-link') || !Object.hasOwn(shown, '--if-link-visited'))
  ) {
    roles['--if-link-visited'] = roles['--if-link'];
  }
  return roles;
}

/** Stands in for a page colour the guard cannot read: every ratio with it is null, so it fails. */
const UNMEASURABLE_PAGE_COLOUR = 'unmeasurable';

/**
 * The colours of `page` the guard checks against. An opaque colour it can
 * parse is kept; a translucent one is left to the look's own value. A colour
 * it cannot parse at all (a `color()` space the bridge does not convert) is
 * kept as unmeasurable, so a pair with it fails and an imported colour paired
 * with it is refused: the page shows that colour, not the look's.
 * @param {unknown} page
 * @returns {Record<string, string>}
 */
function measurablePage(page) {
  const result = {};
  if (!page || typeof page !== 'object') return result;
  for (const role of GUARDED_PAIR_ROLES) {
    const value = page[role];
    if (typeof value !== 'string' || value.trim() === '') continue;
    const parsed = parseColor(value);
    if (!parsed) result[role] = UNMEASURABLE_PAGE_COLOUR;
    else if (parsed.a >= 1) result[role] = value;
  }
  return result;
}

/**
 * The measurable page for a set of tokens: the same colours for every set
 * when `page` is an object, or `page(tokens)` measured once per distinct set.
 * @param {unknown} page
 * @returns {(tokens: Record<string, string>) => Record<string, string>}
 */
function pageForTokens(page) {
  if (typeof page !== 'function') {
    const shown = measurablePage(page);
    return () => shown;
  }
  const measured = new Map();
  return tokens => {
    const key = JSON.stringify(Object.entries(tokens).sort(([a], [b]) => a.localeCompare(b)));
    if (!measured.has(key)) measured.set(key, measurablePage(page({ ...tokens })));
    return measured.get(key);
  };
}

/**
 * @typedef {Object} ContrastFallback
 * @property {string} pair - The pair that fails, an id of {@link GUARDED_PAIRS}
 * @property {string} token - The first imported token dropped for it
 * @property {string[]} tokens - Every imported token dropped for it
 * @property {string} foreground - Colour as checked
 * @property {string} background - Colour as checked
 * @property {number|null} ratio - The contrast ratio, null when it cannot be measured
 * @property {number} minimum - What the pair needs (4.5 for text, 3 for focus ring and control border)
 * @property {'intrafind'|'classic'} look - The look in which it failed
 */

/**
 * The contrast guard: checks every pair of {@link GUARDED_PAIRS} in light
 * mode, with the imported tokens over each look, and drops imported roles
 * until every pair reads well, so iHub keeps its own value for that one role.
 *
 * For a failing pair it first tries to drop one imported role (foreground
 * before background; the primary takes its hover and pressed colours along,
 * the page its surface), and keeps that drop only when the colour left in
 * place passes. Otherwise it drops every imported role of the pair. It runs
 * again after each drop until nothing changes.
 *
 * A pair passes at the minimum, or at the look's own ratio for that pair when
 * the look itself is lower (Classic's placeholder grey): an import is never
 * refused for being as good as the look, and where the look's own pair is
 * lower only an imported foreground is checked. A ratio that cannot be
 * measured fails.
 *
 * The result is the same on the client and the server, and running the guard
 * on its own result drops nothing.
 *
 * `options.page` checks against the colours a page shows (the host theme
 * bridge reads them from the document, customer theme included) instead of
 * the look's stock values: a host background is then measured against the
 * customer's text colour, and a refused one leaves the customer's pair. As a
 * function it is called with each set of tokens the guard tries and returns
 * the page with those tokens applied, so a role that follows one of them
 * (strong text follows the host text) is measured as it will show.
 *
 * @param {Record<string, string>} accepted - From {@link validateIfinderTokens}
 * @param {'intrafind'|'classic'|Array<'intrafind'|'classic'>} [looks] - The looks to check; both by default
 * @param {Object} [options]
 * @param {Record<string, string>|((tokens: Record<string, string>) => Record<string, string>|null)|null} [options.page]
 *   Role → colour the page shows without `accepted`, or a function that returns the page with
 *   the given tokens applied; roles missing or translucent keep the look's value, and a colour
 *   that cannot be parsed fails every pair it is in
 * @returns {{ fallbacks: ContrastFallback[], tokens: Record<string, string> }}
 *   the failing pairs, and `accepted` without the dropped roles
 * @example
 * guardContrast({ '--if-primary': '#ffe066' }).fallbacks[0].token; // '--if-primary'
 */
export function guardContrast(accepted = {}, looks = ALL_LOOKS, { page = null } = {}) {
  const lookList = Array.isArray(looks) ? looks : [looks];
  const shownFor = pageForTokens(page);
  const tokens = { ...accepted };
  const fallbacks = [];

  const without = (source, roles) => {
    const next = { ...source };
    for (const role of roles) for (const token of DROP_GROUPS[role] || [role]) delete next[token];
    return next;
  };
  /** The first look in which the pair fails with these tokens, or null. */
  const failure = (pair, set) => {
    const [, fg, bg, minimum] = pair;
    const own = [fg, bg].filter(role => Object.hasOwn(set, role));
    for (const look of lookList) {
      const roles = effectiveRoles(set, look, shownFor(set));
      const ratio = contrastRatio(roles[fg], roles[bg]);
      const baseSet = without(set, own);
      const baseRoles = effectiveRoles(baseSet, look, shownFor(baseSet));
      const baseline = contrastRatio(baseRoles[fg], baseRoles[bg]);
      // Where the look's own pair is below the minimum (Classic's placeholder
      // grey and control border), an imported background is not blamed for it:
      // only an imported foreground is checked, against the look's ratio.
      if (baseline !== null && baseline < minimum && !Object.hasOwn(set, fg)) continue;
      const target = baseline === null ? minimum : Math.min(minimum, baseline);
      if (ratio === null || ratio < target - 1e-9) {
        return { look, ratio, foreground: roles[fg], background: roles[bg], minimum };
      }
    }
    return null;
  };

  for (let round = 0; round < GUARDED_PAIRS.length + 1; round += 1) {
    let changed = false;
    for (const pair of GUARDED_PAIRS) {
      const imported = [pair[1], pair[2]].filter(role => Object.hasOwn(tokens, role));
      if (imported.length === 0) continue;
      const failed = failure(pair, tokens);
      if (!failed) continue;
      const single = imported.find(role => !failure(pair, without(tokens, [role])));
      const roles = single ? [single] : imported;
      const next = without(tokens, roles);
      const dropped = Object.keys(tokens).filter(token => !Object.hasOwn(next, token));
      for (const token of dropped) delete tokens[token];
      fallbacks.push({ pair: pair[0], token: dropped[0], tokens: dropped, ...failed });
      changed = true;
    }
    if (!changed) break;
  }
  return { fallbacks, tokens };
}
