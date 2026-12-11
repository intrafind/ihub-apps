// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iHub side of the host theme bridge, protocol version 1: the pure part (no DOM).
 *
 * A host page that frames iHub (iFinder 6.10 and later) sends its current design tokens, so the
 * embedded iHub shows the host's colours, font and focus ring and follows every change without a
 * reload. Two messages, both `postMessage`:
 *
 * 1. iHub → host, once iHub listens: `{ type: 'ihub:host-theme-ready', version: 1 }`, posted to
 *    `window.parent` with the target origin `hostOrigin` (the frame parameter).
 * 2. host → iHub, in reply and on every change:
 *    `{ type: 'ihub:host-theme', version: 1, colorScheme: 'light', enhancedAccessibility: false,
 *       tokens: { '--ifs-primary-color': 'hsla(130, 48%, 35%, 1)', … } }`.
 *
 * The token keys are the contract `IFINDER_TOKEN_KEYS` (`shared/theme/ifinderTokens.js`), equal to
 * iFinder's `HOST_THEME_TOKEN_KEYS`. iHub ignores keys it does not know, so a host can add a key
 * before iHub uses it. It also ignores fields it does not use, such as iFinder's
 * `enhancedAccessibility`.
 *
 * Here: the checks of a message (sender, shape, values, contrast) and the declarations it turns
 * into. `hostThemeBridge.js` wires them to the page. Protocol and rules:
 * concepts/ifinder-design-alignment/04-host-theme-bridge.md, docs/embed-mode.md.
 *
 * @module features/embed/hostThemeProtocol
 */

import { guardContrast, validateIfinderTokens } from '../../../../shared/theme/ifinderTokens.js';
import { buildPrimaryRamp } from '../../../../shared/theme/primaryRamp.js';
import { buildThemeVariables } from '../../../../shared/theme/themeCss.js';
import { IMPORTED_THEME_KEYS } from '../../../../shared/theme/importedTheme.js';
import { canonicalHostOrigin } from './hostThemeRequest';

/** The protocol version this iHub speaks. */
export const HOST_THEME_PROTOCOL_VERSION = 1;

/** iHub → host: the listener is registered, send the theme. */
export const HOST_THEME_READY_TYPE = 'ihub:host-theme-ready';

/** host → iHub: the theme. */
export const HOST_THEME_TYPE = 'ihub:host-theme';

/**
 * What became of a theme message. A closed set, for a counter (`ihub.embed.host_theme.messages`,
 * label `outcome`) and the debug log; it never carries an origin, a token name or a value.
 *
 * - `applied`: every known value taken.
 * - `rejected_origin`: not from `window.parent`, or from an origin that is not allowed; ignored.
 * - `rejected_shape`: wrong version, `tokens` not a plain object, or more than 64 entries; ignored.
 * - `partially_invalid`: some values were refused (an unknown key does not count); the rest applied.
 * - `contrast_fallback`: a colour pair failed WCAG AA, so iHub kept its own value for that role.
 *   Reported over `partially_invalid` when both happen.
 * @typedef {'applied'|'rejected_origin'|'rejected_shape'|'partially_invalid'|'contrast_fallback'} HostThemeOutcome
 */
export const HOST_THEME_OUTCOMES = Object.freeze([
  'applied',
  'rejected_origin',
  'rejected_shape',
  'partially_invalid',
  'contrast_fallback'
]);

/** Tokens that apply in every mode: they carry no colour. */
const ALL_MODE_TOKENS = Object.freeze(['--if-font-sans', '--if-radius-control']);

/** The hover colour iHub derives when the host sends none (shared/theme/primaryRamp.js). */
const DERIVED_HOVER = 'color-mix(in oklab, var(--if-primary) 90%, black)';

/**
 * The origins a theme may come from: the allowed host origins of **Admin → Integrations → iHub in
 * another site** (`embedAuth.allowedHostOrigins`, while that switch is on), or, without such a
 * list, only iHub's own origin (a reverse proxy that serves both products under one host).
 *
 * @param {unknown} configured - `hostTheme.allowedOrigins` of `GET /api/configs/platform`
 * @param {string} ownOrigin - `window.location.origin`
 * @returns {string[]} canonical origins
 * @example
 * resolveAllowedHostOrigins([], 'https://ihub.example.com'); // ['https://ihub.example.com']
 */
export function resolveAllowedHostOrigins(configured, ownOrigin) {
  const origins = [];
  if (Array.isArray(configured)) {
    for (const entry of configured) {
      const origin = canonicalHostOrigin(entry);
      if (origin && !origins.includes(origin)) origins.push(origin);
    }
  }
  if (origins.length > 0) return origins;
  const own = canonicalHostOrigin(ownOrigin);
  return own ? [own] : [];
}

/**
 * Whether an origin is one of the allowed ones (exact match of canonical origins).
 *
 * @param {unknown} origin
 * @param {string[]} allowedOrigins
 * @returns {boolean}
 */
export function isAllowedHostOrigin(origin, allowedOrigins) {
  if (typeof origin !== 'string' || !Array.isArray(allowedOrigins)) return false;
  return allowedOrigins.includes(origin);
}

/** Whether a value is a plain object (not an array, not null). */
const isPlainObject = value =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/**
 * @typedef {Object} HostThemeEvaluation
 * @property {HostThemeOutcome|null} outcome - null: not a theme message, ignored without a count
 * @property {Record<string, string>} [tokens] - iHub tokens to apply (`--if-primary`, …), validated and contrast-guarded
 * @property {Record<string, string>} [accepted] - The validated tokens before the contrast guard, to guard again
 *   against the page's colours when they change ({@link guardHostTokens})
 * @property {'light'|'dark'|null} [colorScheme] - The scheme the host asks for, null when none
 * @property {number} [droppedCount] - How many values were refused (unknown keys not counted)
 * @property {number} [fallbackCount] - How many colour pairs fell back for contrast
 */

/**
 * Check one `message` event against protocol version 1.
 *
 * In this order: a message whose `type` is not `ihub:host-theme` is not for the bridge (ignored,
 * not counted); then the sender (`event.source === parentWindow` and an allowed `event.origin`);
 * then the shape (`version === 1`, `tokens` a plain object of at most 64 entries); then every value (`validateIfinderTokens`); then the
 * contrast guard (`guardContrast`), which drops a role whose colour pair fails WCAG AA.
 *
 * @param {Pick<MessageEvent, 'data'|'origin'|'source'>} event
 * @param {Object} context
 * @param {Window|null} context.parentWindow - `window.parent`
 * @param {string[]} context.allowedOrigins - From {@link resolveAllowedHostOrigins}
 * @param {string[]} [context.fontAllowlist] - Extra font names the admin allows (`embedAuth.hostThemeFonts`)
 * @param {(property: string, value: string) => boolean} [context.cssSupports] - `CSS.supports`, in the browser
 * @param {'intrafind'|'classic'} [context.look='intrafind'] - The look under the host's values, for the contrast guard
 * @param {Record<string, string>|null} [context.pageColors] - The light colours the page shows without the
 *   host's values (customer theme included), for the contrast guard; without them the look's stock values
 * @returns {HostThemeEvaluation}
 * @example
 * evaluateHostThemeMessage(event, {
 *   parentWindow: window.parent,
 *   allowedOrigins: ['https://ifinder.example.com'],
 *   cssSupports: (property, value) => CSS.supports(property, value)
 * });
 */
export function evaluateHostThemeMessage(event, context) {
  const data = event?.data;
  if (!isPlainObject(data) || data.type !== HOST_THEME_TYPE) return { outcome: null };

  const {
    parentWindow,
    allowedOrigins,
    fontAllowlist = [],
    cssSupports,
    look,
    pageColors = null
  } = context || {};
  if (!parentWindow || event.source !== parentWindow) return { outcome: 'rejected_origin' };
  if (!isAllowedHostOrigin(event.origin, allowedOrigins)) return { outcome: 'rejected_origin' };

  if (data.version !== HOST_THEME_PROTOCOL_VERSION) return { outcome: 'rejected_shape' };
  if (!isPlainObject(data.tokens)) return { outcome: 'rejected_shape' };

  const { accepted, rejected } = validateIfinderTokens(data.tokens, { fontAllowlist, cssSupports });
  if (rejected.some(entry => entry.reason === 'too-many')) return { outcome: 'rejected_shape' };
  const droppedCount = rejected.filter(entry => entry.reason !== 'unknown-key').length;

  const { fallbacks, tokens } = guardHostTokens(accepted, { look, pageColors });

  let outcome = 'applied';
  if (fallbacks.length > 0) outcome = 'contrast_fallback';
  else if (droppedCount > 0) outcome = 'partially_invalid';

  return {
    outcome,
    tokens,
    accepted,
    colorScheme:
      data.colorScheme === 'light' || data.colorScheme === 'dark' ? data.colorScheme : null,
    droppedCount,
    fallbackCount: fallbacks.length
  };
}

/**
 * The contrast guard for host tokens, in light mode: each pair is measured with the host's values
 * over the colours the page shows (`pageColors`, the customer theme included), so a host page
 * colour is checked against the text colour that stays, not against iHub's stock text. A refused
 * role leaves the page's own value in place. Without `pageColors`, the look's stock values.
 *
 * @param {Record<string, string>} accepted - Validated iHub tokens
 * @param {Object} [options]
 * @param {'intrafind'|'classic'} [options.look='intrafind']
 * @param {Record<string, string>|null} [options.pageColors] - Role → colour, e.g. `{ '--if-fg': '#ffffff' }`
 * @returns {{ fallbacks: Array<Object>, tokens: Record<string, string> }}
 * @example
 * // A customer theme with white text on #111: a white host page is refused.
 * guardHostTokens({ '--if-bg': '#ffffff' }, {
 *   pageColors: { '--if-fg': '#ffffff', '--if-bg': '#111111', '--if-surface': '#111111' }
 * }).tokens; // {}
 */
export function guardHostTokens(accepted, { look, pageColors = null } = {}) {
  return guardContrast(accepted, look === 'classic' ? 'classic' : 'intrafind', {
    page: pageColors
  });
}

/**
 * The declarations of the host rule `:root[data-host-theme]` for the accepted tokens.
 *
 * Each value is either a value the validator accepted, unchanged, or a constant expression that
 * refers to other tokens by `var()`: host values are never pasted into CSS text.
 *
 * - **Light:** the host's colours also feed the customer-theme inputs
 *   (`--ih-primary`, `--ih-bg`, `--ih-surface`, `--ih-text`, …) and what `/api/theme.css` derives
 *   from them (`buildThemeVariables()`, shared/theme/themeCss.js): the fills on the host surface,
 *   a control border with 3:1, and muted and secondary text with 4.5:1. Then every token the host
 *   sent, which wins over a derived one. With a primary colour, the derived primary ramp
 *   (`--if-primary-50 … 950`, `buildPrimaryRamp('--if-primary')`) and, unless the host sent its
 *   own, the hover colour, so `indigo-*` classes and the hover follow the host in both looks.
 * - **Dark:** the font and the radius only. The host's colours are light colours.
 *
 * @param {Record<string, string>} tokens - From {@link evaluateHostThemeMessage}
 * @param {Object} [mode]
 * @param {boolean} [mode.dark=false] - The page is dark
 * @returns {Record<string, string>} custom property → value
 * @example
 * buildHostThemeDeclarations({ '--if-primary': '#003557' });
 * // { '--if-primary': '#003557', '--if-primary-hover': 'color-mix(…)', '--if-primary-50': 'color-mix(…)', … }
 */
export function buildHostThemeDeclarations(tokens, { dark = false } = {}) {
  const declarations = {};
  const source = tokens && typeof tokens === 'object' ? tokens : {};
  for (const token of ALL_MODE_TOKENS) {
    if (typeof source[token] === 'string') declarations[token] = source[token];
  }
  if (dark) return declarations;

  const primary = typeof source['--if-primary'] === 'string' ? source['--if-primary'] : null;

  // The host's colours as a customer theme, so the paired tokens follow them.
  const theme = {};
  for (const [token, key] of Object.entries(IMPORTED_THEME_KEYS)) {
    if (typeof source[token] === 'string') theme[key] = source[token];
  }
  for (const [name, value] of buildThemeVariables(theme, 'light')) declarations[name] = value;
  // Steps 600 and 700 are the primary and its hover in tokens.css already.
  delete declarations['--if-primary-600'];
  delete declarations['--if-primary-700'];

  for (const [token, value] of Object.entries(source)) {
    if (typeof value === 'string' && !ALL_MODE_TOKENS.includes(token)) {
      declarations[token] = value;
    }
  }
  if (primary) {
    if (typeof source['--if-primary-hover'] !== 'string') {
      declarations['--if-primary-hover'] = DERIVED_HOVER;
    }
    Object.assign(declarations, rampWithoutRefs());
  }
  return declarations;
}

/**
 * The derived ramp steps that mix the primary (50–500, 800–950). Steps 600 and 700 are the
 * primary and its hover in both looks already (`tokens.css`), so they are left alone.
 * @returns {Record<string, string>}
 */
function rampWithoutRefs() {
  const ramp = buildPrimaryRamp('--if-primary');
  delete ramp['--if-primary-600'];
  delete ramp['--if-primary-700'];
  return ramp;
}

/**
 * The `ready` message iHub posts to the host.
 * @returns {{type: string, version: number}}
 */
export function buildReadyMessage() {
  return { type: HOST_THEME_READY_TYPE, version: HOST_THEME_PROTOCOL_VERSION };
}
