// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
/**
 * iFinder's own search page inside iHub.
 *
 * iHub does not rebuild the iFinder UI: the page loads iFinder's web UI
 * bundle (`/js/entrypoint.js`) from the iFinder server and hands it the
 * signed-in user's token through the bundle's `jwtTokenProvider` callback.
 * iHub is the only sign-in; iFinder trusts the token as it trusts the tokens
 * iHub sends for its own calls (`iFinderTokenProvider.js`).
 *
 * The token the browser gets is short-lived where iHub signs it (five minutes
 * at most): it lives in the page, so a stolen copy is worth minutes, not the
 * hour the server-side tokens live. With the OIDC token exchange the provider
 * sets the lifetime.
 *
 * Only users whose groups grant the iFinder installation
 * (`permissions.integrations`) get the page, its settings or a token.
 *
 * @module services/integrations/iFinderSearchUi
 */
import jwt from 'jsonwebtoken';
import {
  IFINDER_DEFINITION_ID,
  IFINDER_INSTANCE_ID,
  getIFinderConfig,
  getIFinderSearchUiUrl,
  installedInstance,
  isIFinderSearchUiEnabled
} from './ifinderConfig.js';
import { mayUseIntegration } from './integrationAccess.js';
import {
  IFINDER_AUTH_MODES,
  getAuthMode,
  getExchangedAccessToken
} from './iFinderTokenProvider.js';
import { generateIFinderJWT } from '../../utils/iFinderJwt.js';
import {
  parseSearchUiConfigJson,
  parseSearchUiConfigOverrides
} from '../../../shared/ifinderSearchUiConfig.js';

/** Longest lifetime of a token iHub signs for the browser, in seconds. */
export const BROWSER_TOKEN_SECONDS = 300;

/**
 * A plain http(s) address the asset paths can be appended to: no query and
 * no fragment, which would swallow the path.
 */
function isPlainBaseUrl(url) {
  if (/[?#]/.test(url)) return false;
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/** An absolute http(s) address. */
function isHttpUrl(url) {
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Where the browser loads the iFinder web UI from, or null while the page is
 * off.
 *
 * `customConfig` holds only the admin's overrides of the web UI's
 * configuration (`searchUiConfigOverrides`); the page adds the addresses it
 * derives from `url` (`ajax.baseUrl`, `defaultI18nPath`) under them, so an
 * override wins. A line that is not `key=value` is left out.
 *
 * `config` is the admin's complete configuration (`searchUiConfig`), which
 * the page starts the web UI with instead of loading `configUrl`; null when
 * the admin set none, or set text that is not a JSON object.
 *
 * @param {Object} [cfg] - `getIFinderConfig()`
 * @returns {{url: string, scriptUrl: string, configUrl: string, config: Object|null, customConfig: Object, colors: 'ihub'|'ifinder'}|null}
 */
export function getSearchUiSettings(cfg = getIFinderConfig()) {
  if (!isIFinderSearchUiEnabled(cfg)) return null;
  const url = getIFinderSearchUiUrl(cfg);
  if (!url || !isPlainBaseUrl(url)) return null;
  const configUrl = cfg.searchUi?.configUrl;
  return {
    url,
    // The paths the iFinder webapp serves its searchbar under.
    scriptUrl: `${url}/js/entrypoint.js`,
    configUrl: configUrl && isHttpUrl(configUrl) ? configUrl : `${url}/configs/config.json`,
    config: parseSearchUiConfigJson(cfg.searchUi?.config).config,
    customConfig: parseSearchUiConfigOverrides(cfg.searchUi?.configOverrides).config,
    // `ihub`: the page maps iHub's theme onto iFinder's colour variables.
    colors: cfg.searchUi?.colors === 'ifinder' ? 'ifinder' : 'ihub'
  };
}

/**
 * Whether the user's groups grant the iFinder installation. A signed-in user
 * only: iFinder needs a real user.
 * @param {Object|null|undefined} user
 * @returns {boolean}
 */
export function mayUseSearchUi(user) {
  if (!user?.id || user.id === 'anonymous') return false;
  return mayUseIntegration(installedInstance(IFINDER_INSTANCE_ID, IFINDER_DEFINITION_ID), user);
}

/**
 * Whether the search page is offered to this user: it is set up and their
 * groups grant iFinder. Without it they do not get an app of type
 * `document-search`.
 * @param {Object|null|undefined} user
 * @param {Object} [cfg] - `getIFinderConfig()`
 * @returns {boolean}
 */
export function isSearchUiOffered(user, cfg = getIFinderConfig()) {
  return getSearchUiSettings(cfg) !== null && mayUseSearchUi(user);
}

/** When a JWT expires, as epoch milliseconds, or null for an opaque token. */
function expiryOf(token) {
  const exp = jwt.decode(token)?.exp;
  return typeof exp === 'number' ? exp * 1000 : null;
}

/**
 * A token for the iFinder web UI in the user's browser.
 *
 * @param {Object} user - The signed-in user (never anonymous)
 * @param {Object} [cfg] - `getIFinderConfig()`
 * @returns {Promise<{token: string, expiresAt: string, expiresIn: number}>}
 *   `expiresIn` is the seconds the token has left, so the browser can time its
 *   renewal with its own clock rather than compare `expiresAt` with it.
 */
export async function issueSearchUiToken(user, cfg = getIFinderConfig()) {
  const scope = cfg.defaultScope;
  let token;
  let expiresAtMs = null;
  if (getAuthMode(cfg) === IFINDER_AUTH_MODES.IHUB_SIGNED) {
    const expiresIn = Math.min(BROWSER_TOKEN_SECONDS, cfg.tokenExpirationSeconds || Infinity);
    token = generateIFinderJWT(user, { scope, expiresIn });
  } else {
    // The provider's `expires_in` (or the token's own `exp`), as the token
    // exchange recorded it.
    ({ token, expiresAtMs } = await getExchangedAccessToken(user, { scope }));
  }
  // A token whose lifetime nobody stated: ask for a new one as often as for a
  // token iHub signs.
  expiresAtMs = expiresAtMs ?? expiryOf(token) ?? Date.now() + BROWSER_TOKEN_SECONDS * 1000;
  const expiresIn = Math.max(0, Math.floor((expiresAtMs - Date.now()) / 1000));
  return { token, expiresAt: new Date(expiresAtMs).toISOString(), expiresIn };
}
