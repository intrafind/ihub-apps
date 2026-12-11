// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iHub side of the host theme bridge: wires the protocol (`hostThemeProtocol.js`) to the page.
 *
 * When the frame URL asked for it (`hostTheme=1&hostOrigin=…`, see `hostThemeRequest.js`) and the
 * admin did not switch it off (**Admin → Integrations → iHub in another site**,
 * `embedAuth.hostTheme`), {@link startHostThemeBridge}:
 *
 * 1. checks `hostOrigin` against the allowed host origins (from `GET /api/configs/platform`,
 *    `hostTheme.allowedOrigins`; without a list only iHub's own origin), and stops if it is not one;
 * 2. registers the `message` listener;
 * 3. posts `ready` to `window.parent`, addressed to `hostOrigin` only.
 *
 * Every accepted theme is written with `style.setProperty()` into one rule,
 * `:root[data-host-theme]`, of a `<style id="ihub-host-theme">` element of its own. Its
 * specificity (0,2,0) sits above the admin theme (`html:root`, 0,1,1) and below the admin's
 * `theme.cssVariables` (0,3,1), so an iHub admin can still pin a single value
 * (docs/design-tokens.md, "Which value wins"). A later message replaces the declarations; a
 * change of light/dark recomputes them from the last accepted tokens.
 *
 * The contrast guard measures the host's colours against the colours the page shows without
 * them ({@link readPageColors}: the look with the customer theme), not against iHub's stock
 * colours, so a host page colour that the customer's text cannot be read on is refused and the
 * customer's pair stays. It runs again on every render, because the page colours differ by mode.
 *
 * Telemetry: the outcome of each message (`HOST_THEME_OUTCOMES`) goes to `console.debug` only,
 * with the number of refused values and never a value, token name or origin. The browser sends no
 * telemetry to the server (docs/observability-guidelines.md, "Scope").
 *
 * @module features/embed/hostThemeBridge
 */

import { setThemePreference, getThemeSnapshot, subscribeTheme } from '../../utils/themePreference';
import {
  buildHostThemeDeclarations,
  buildReadyMessage,
  evaluateHostThemeMessage,
  guardHostTokens,
  isAllowedHostOrigin,
  resolveAllowedHostOrigins
} from './hostThemeProtocol';
import {
  HOST_THEME_PENDING_ATTRIBUTE,
  clearHostThemePending,
  getHostThemeRequest
} from './hostThemeRequest';
import { GUARDED_PAIR_ROLES } from '../../../../shared/theme/ifinderTokens.js';

/** `id` of the `<style>` element that holds the host rule. */
export const HOST_THEME_STYLE_ID = 'ihub-host-theme';

/** The selector of the host rule. Its specificity (0,2,0) is part of the layering contract. */
export const HOST_THEME_SELECTOR = ':root[data-host-theme]';

/** `<html>` attribute that switches the host rule on. */
export const HOST_THEME_ATTRIBUTE = 'data-host-theme';

/**
 * The host rule, created on first use.
 * @param {Document} doc
 * @returns {CSSStyleRule}
 */
function hostRule(doc) {
  let element = doc.getElementById(HOST_THEME_STYLE_ID);
  if (!element) {
    element = doc.createElement('style');
    element.id = HOST_THEME_STYLE_ID;
    doc.head.appendChild(element);
  }
  const sheet = element.sheet;
  if (sheet.cssRules.length === 0) sheet.insertRule(`${HOST_THEME_SELECTOR} {}`, 0);
  return sheet.cssRules[0];
}

/**
 * Replace the declarations of the host rule, one `setProperty()` per value.
 *
 * @param {Document} doc
 * @param {Record<string, string>} declarations - From `buildHostThemeDeclarations()`
 */
export function writeHostRule(doc, declarations) {
  const { style } = hostRule(doc);
  for (const name of Array.from(style)) style.removeProperty(name);
  for (const [name, value] of Object.entries(declarations)) style.setProperty(name, value);
}

/** sRGB transfer function: a linear channel 0–1 to its encoded value 0–1. */
const encodeSrgb = c =>
  Math.abs(c) <= 0.0031308 ? 12.92 * c : Math.sign(c) * (1.055 * Math.abs(c) ** (1 / 2.4) - 0.055);

/** The inverse: an encoded channel 0–1 (sRGB and Display P3 share it) to linear. */
const decodeSrgb = c =>
  Math.abs(c) <= 0.04045 ? c / 12.92 : Math.sign(c) * ((Math.abs(c) + 0.055) / 1.055) ** 2.4;

/** Linear Display P3 → linear sRGB (both D65). */
const P3_TO_SRGB = [
  [1.2249401763, -0.2249401763, 0],
  [-0.0420569547, 1.0420569547, 0],
  [-0.0196375546, -0.0786360456, 1.0982736002]
];

/** XYZ (D65) → linear sRGB. */
const XYZ_D65_TO_SRGB = [
  [3.2409699419, -1.5373831776, -0.4986107603],
  [-0.9692436363, 1.8759675015, 0.0415550574],
  [0.0556300797, -0.2039769589, 1.0569715142]
];

const times = (matrix, [x, y, z]) => matrix.map(([a, b, c]) => a * x + b * y + c * z);

/** Each `color()` space a browser may compute that iHub converts: channels → linear sRGB. */
const COLOR_SPACES = {
  srgb: channels => channels.map(decodeSrgb),
  'srgb-linear': channels => channels,
  'display-p3': channels => times(P3_TO_SRGB, channels.map(decodeSrgb)),
  xyz: channels => times(XYZ_D65_TO_SRGB, channels),
  'xyz-d65': channels => times(XYZ_D65_TO_SRGB, channels)
};

/** A `color()` argument as a number: `none` is 0; anything else not a finite number is NaN. */
const colorArgument = token => (token === 'none' ? 0 : Number(token));

/**
 * A computed `color()` value as `rgb()`, which the contrast guard can measure: how a browser
 * gives a `color-mix(in srgb, …)` (`color(srgb …)`) or a wide-gamut colour such as
 * `color(display-p3 1 1 1)`. A colour outside sRGB is clipped per channel. Every other value is
 * returned unchanged; a `color()` space not listed in {@link COLOR_SPACES} stays as it is, and the
 * guard then counts the role as one it cannot measure.
 * @param {string} value
 * @returns {string}
 */
export function colorFunctionAsRgb(value) {
  if (!value.startsWith('color(') || !value.endsWith(')')) return value;
  const [channelPart, alphaPart, ...rest] = value.slice(6, -1).split(' / ');
  const [space, ...channels] = channelPart.split(' ');
  if (rest.length > 0 || channels.length !== 3 || !Object.hasOwn(COLOR_SPACES, space)) return value;
  const numbers = channels.map(colorArgument);
  const alphaValue = alphaPart === undefined ? 1 : colorArgument(alphaPart);
  if (![...numbers, alphaValue].every(Number.isFinite)) return value;
  const channel = linear => Math.round(Math.min(1, Math.max(0, encodeSrgb(linear))) * 255);
  const [r, g, b] = COLOR_SPACES[space](numbers).map(channel);
  const alpha = alphaPart === undefined ? '' : ` / ${alphaValue}`;
  return `rgb(${r} ${g} ${b}${alpha})`;
}

/**
 * The colours the page shows for the roles the contrast guard measures, without the host rule
 * and the neutral wait: the look, the customer theme (`/api/theme.css`) and the admin's
 * `cssVariables`, as the browser computes them. Each role is resolved through `color` on a hidden
 * probe, so `var()` and `color-mix()` arrive as one colour, and `color()` values are converted
 * ({@link colorFunctionAsRgb}). A role the page leaves empty is left out, and the guard uses the
 * look's value for it; a colour iHub still cannot measure is passed on, and the guard refuses a
 * host colour paired with it.
 *
 * @param {Window} win
 * @returns {Record<string, string>|null} role → colour, or null without `getComputedStyle`
 */
export function readPageColors(win) {
  const doc = win?.document;
  if (!doc?.documentElement || typeof win.getComputedStyle !== 'function') return null;
  const root = doc.documentElement;
  const switchedOff = [HOST_THEME_ATTRIBUTE, HOST_THEME_PENDING_ATTRIBUTE].filter(name =>
    root.hasAttribute(name)
  );
  const probe = doc.createElement('span');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.display = 'none';
  const colors = {};
  try {
    for (const name of switchedOff) root.removeAttribute(name);
    (doc.body || root).appendChild(probe);
    for (const role of GUARDED_PAIR_ROLES) {
      probe.style.color = '';
      probe.style.color = `var(${role})`;
      const value = win.getComputedStyle(probe).color;
      if (typeof value === 'string' && value.trim() !== '')
        colors[role] = colorFunctionAsRgb(value.trim());
    }
  } finally {
    probe.remove();
    for (const name of switchedOff) root.setAttribute(name, '');
  }
  return colors;
}

/**
 * Log one outcome, without values, names or origins.
 * @param {string} outcome
 * @param {{droppedCount?: number, fallbackCount?: number}} [counts]
 */
function logOutcome(outcome, counts = {}) {
  console.debug('[host-theme]', {
    outcome,
    dropped: counts.droppedCount ?? 0,
    contrastFallbacks: counts.fallbackCount ?? 0
  });
}

/**
 * Listen for the host's theme and apply it. Exported for tests; the app uses
 * {@link startHostThemeBridge}.
 *
 * @param {Object} options
 * @param {Window} options.win - The iHub window (in the frame)
 * @param {string} options.hostOrigin - The allowed origin of the host, from the frame parameter
 * @param {string[]} options.allowedOrigins - From `resolveAllowedHostOrigins()`
 * @param {string[]} [options.fontAllowlist] - Extra font names the admin allows
 * @param {(outcome: string, counts: Object) => void} [options.onOutcome] - Called for each theme message
 * @param {(win: Window) => Record<string, string>|null} [options.pageColors] - The light colours the
 *   page shows without the host rule, for the contrast guard ({@link readPageColors})
 * @returns {() => void} Stop: removes the listener and the host rule.
 */
export function connectHostTheme({
  win,
  hostOrigin,
  allowedOrigins,
  fontAllowlist = [],
  onOutcome = logOutcome,
  pageColors = readPageColors
}) {
  const doc = win.document;
  const cssSupports = (property, value) =>
    typeof win.CSS?.supports === 'function' ? win.CSS.supports(property, value) : true;
  const look = () =>
    doc.documentElement.getAttribute('data-look') === 'classic' ? 'classic' : 'intrafind';
  // The page's colours count in light mode only: the host's colours apply there only.
  const lightPageColors = () => (getThemeSnapshot().isDark ? null : pageColors(win));
  let lastAccepted = null;

  const render = () => {
    if (lastAccepted === null) return;
    const dark = getThemeSnapshot().isDark;
    // Dark mode takes the font and the radius only, which the guard never drops.
    const tokens = dark
      ? lastAccepted
      : guardHostTokens(lastAccepted, { look: look(), pageColors: lightPageColors() }).tokens;
    writeHostRule(doc, buildHostThemeDeclarations(tokens, { dark }));
  };

  const onMessage = event => {
    const result = evaluateHostThemeMessage(event, {
      parentWindow: win.parent,
      allowedOrigins,
      fontAllowlist,
      cssSupports,
      look: look(),
      pageColors: lightPageColors()
    });
    if (result.outcome === null) return;
    onOutcome(result.outcome, result);
    if (result.outcome === 'rejected_origin' || result.outcome === 'rejected_shape') return;
    // evaluateHostThemeMessage checked the sender already; repeated here, where the message
    // arrives, so nothing below can run for another window or origin.
    if (event.source !== win.parent || !isAllowedHostOrigin(event.origin, allowedOrigins)) return;

    // The scheme first: the declarations depend on it.
    if (result.colorScheme && getThemeSnapshot().preference !== result.colorScheme) {
      setThemePreference(result.colorScheme);
    }
    lastAccepted = result.accepted;
    render();
    doc.documentElement.setAttribute(HOST_THEME_ATTRIBUTE, '');
    clearHostThemePending(doc);
  };

  win.addEventListener('message', onMessage);
  const unsubscribeTheme = subscribeTheme(render);
  // Only now that the listener is in place, so a theme sent in reply is never lost.
  if (isAllowedHostOrigin(hostOrigin, allowedOrigins)) {
    win.parent.postMessage(buildReadyMessage(), hostOrigin);
  }

  return () => {
    win.removeEventListener('message', onMessage);
    unsubscribeTheme();
    doc.documentElement.removeAttribute(HOST_THEME_ATTRIBUTE);
    doc.getElementById(HOST_THEME_STYLE_ID)?.remove();
  };
}

/**
 * @typedef {Object} HostThemeSettings
 * @property {boolean} follow - `embedAuth.hostTheme` is `follow` (the default)
 * @property {string[]} allowedOrigins - The allowed host origins, empty when none are in force
 * @property {string[]} fontAllowlist - Extra font names (`embedAuth.hostThemeFonts`)
 */

/**
 * Start the bridge when this embed asked for it. Safe to call on every page: it does nothing
 * outside a frame, without the request, when the admin chose `ignore`, or when the settings
 * cannot be read (a failed request). A response without `hostTheme` (an older server) follows.
 *
 * @param {Object} options
 * @param {() => Promise<HostThemeSettings|undefined>} options.loadSettings - Reads `hostTheme` of `GET /api/configs/platform`
 * @param {Window} [options.win=window]
 * @returns {Promise<(() => void)|null>} Stop, or null when the bridge does not run
 * @example
 * startHostThemeBridge({ loadSettings: async () => (await fetchPlatformConfig()).hostTheme });
 */
export async function startHostThemeBridge({ loadSettings, win = window }) {
  const request = getHostThemeRequest();
  if (!request || win.parent === win) return null;
  let settings;
  try {
    settings = await loadSettings();
  } catch {
    // Without the settings iHub cannot know whether the admin chose `ignore`: it keeps its own
    // theme rather than follow the host against that choice.
    console.debug('[host-theme]', { outcome: 'settings_unavailable' });
    clearHostThemePending(win.document);
    return null;
  }
  // An older server answers without these settings: the default is to follow.
  if (settings && settings.follow === false) {
    clearHostThemePending(win.document);
    return null;
  }
  const allowedOrigins = resolveAllowedHostOrigins(settings?.allowedOrigins, win.location.origin);
  if (!isAllowedHostOrigin(request.hostOrigin, allowedOrigins)) {
    console.debug('[host-theme]', { outcome: 'host_not_allowed' });
    clearHostThemePending(win.document);
    return null;
  }
  return connectHostTheme({
    win,
    hostOrigin: request.hostOrigin,
    allowedOrigins,
    fontAllowlist: Array.isArray(settings?.fontAllowlist) ? settings.fontAllowlist : []
  });
}
