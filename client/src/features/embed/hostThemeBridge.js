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
 * change of light/dark or contrast recomputes them from the last accepted tokens.
 *
 * Telemetry: the outcome of each message (`HOST_THEME_OUTCOMES`) goes to `console.debug` only,
 * with the number of refused values and never a value, token name or origin. The browser sends no
 * telemetry to the server (docs/observability-guidelines.md, "Scope").
 *
 * @module features/embed/hostThemeBridge
 */

import { setThemePreference, getThemeSnapshot, subscribeTheme } from '../../utils/themePreference';
import {
  getContrastSnapshot,
  setContrastPreference,
  subscribeContrast
} from '../../utils/contrastPreference';
import {
  buildHostThemeDeclarations,
  buildReadyMessage,
  evaluateHostThemeMessage,
  isAllowedHostOrigin,
  resolveAllowedHostOrigins
} from './hostThemeProtocol';
import { clearHostThemePending, getHostThemeRequest } from './hostThemeRequest';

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
 * @returns {() => void} Stop: removes the listener and the host rule.
 */
export function connectHostTheme({
  win,
  hostOrigin,
  allowedOrigins,
  fontAllowlist = [],
  onOutcome = logOutcome
}) {
  const doc = win.document;
  const cssSupports = (property, value) =>
    typeof win.CSS?.supports === 'function' ? win.CSS.supports(property, value) : true;
  let lastTokens = null;

  const render = () => {
    if (lastTokens === null) return;
    writeHostRule(
      doc,
      buildHostThemeDeclarations(lastTokens, {
        dark: getThemeSnapshot().isDark,
        moreContrast: getContrastSnapshot().isMore
      })
    );
  };

  const onMessage = event => {
    const result = evaluateHostThemeMessage(event, {
      parentWindow: win.parent,
      allowedOrigins,
      fontAllowlist,
      cssSupports,
      look: doc.documentElement.getAttribute('data-look') === 'classic' ? 'classic' : 'intrafind'
    });
    if (result.outcome === null) return;
    onOutcome(result.outcome, result);
    if (result.outcome === 'rejected_origin' || result.outcome === 'rejected_shape') return;
    // evaluateHostThemeMessage checked the sender already; repeated here, where the message
    // arrives, so nothing below can run for another window or origin.
    if (event.source !== win.parent || !isAllowedHostOrigin(event.origin, allowedOrigins)) return;

    // The scheme and the contrast first: the declarations depend on them.
    if (result.colorScheme && getThemeSnapshot().preference !== result.colorScheme) {
      setThemePreference(result.colorScheme);
    }
    if (result.enhancedAccessibility !== null) {
      const wanted = result.enhancedAccessibility ? 'more' : 'auto';
      if (getContrastSnapshot().preference !== wanted) setContrastPreference(wanted);
    }
    lastTokens = result.tokens;
    render();
    doc.documentElement.setAttribute(HOST_THEME_ATTRIBUTE, '');
    clearHostThemePending(doc);
  };

  win.addEventListener('message', onMessage);
  const unsubscribeTheme = subscribeTheme(render);
  const unsubscribeContrast = subscribeContrast(render);
  // Only now that the listener is in place, so a theme sent in reply is never lost.
  if (isAllowedHostOrigin(hostOrigin, allowedOrigins)) {
    win.parent.postMessage(buildReadyMessage(), hostOrigin);
  }

  return () => {
    win.removeEventListener('message', onMessage);
    unsubscribeTheme();
    unsubscribeContrast();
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
 * outside a frame, without the request, or when the admin chose `ignore`.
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
    settings = undefined;
  }
  // An older server sends no settings: the default is to follow.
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
