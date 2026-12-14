// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Loads iFinder's web UI (the searchbar bundle) into the iHub page and starts
 * it once.
 *
 * The bundle is a UMD script that defines `window.IFS`. It must be started
 * exactly once per page load (`IFS.initClient`); its custom elements
 * (`<ifs-app-bar>`, `<ifs-app-main>`, …) can then be added and removed at any
 * time, so leaving the search page and coming back only re-adds the elements.
 *
 * iHub is the sign-in: the bundle asks `callbacks.jwtTokenProvider` for a
 * token before each request and sends it as `Authorization: Bearer`.
 *
 * @module features/ifinder-search/searchbarLoader
 */

/**
 * A token is renewed this long before it expires, or halfway through its life
 * when that is shorter, so a short-lived token is not fetched for every call.
 */
export const TOKEN_REFRESH_MARGIN_MS = 60_000;

const SCRIPT_ID = 'ifsearchbar';

/** The one start of the bundle for this page load: `{ scriptUrl, viewerKey, promise }`. */
let started = null;

/** Whether iFinder's stylesheets apply now: only while the search page is open. */
let stylesActive = false;

/**
 * The iFinder address the bundle was loaded from. Kept after a failed start,
 * which clears `started` so it can be retried but may have left the bundle's
 * stylesheet in the page.
 */
let stylesUrl = null;

/**
 * The stylesheets iFinder's web UI added to the page: its own
 * (`entrypoint.css`), its chunks' and its plugins', known by their address.
 */
function searchbarStylesheets(url) {
  const prefix = `${url}/`;
  return Array.from(document.querySelectorAll('link[rel~="stylesheet"]')).filter(link =>
    (link.getAttribute('href') ?? '').startsWith(prefix)
  );
}

function applyStylesActive() {
  if (!stylesUrl) return;
  for (const link of searchbarStylesheets(stylesUrl)) link.disabled = !stylesActive;
}

/**
 * Turn iFinder's stylesheets on while the search page is open, and off when
 * it closes. They are written for a page of iFinder's own and apply to the
 * whole document: left on, they hide iHub's sidebar (their `.hidden` beats
 * Tailwind's `md:flex`, unlayered over layered) and draw a second focus
 * border inside the chat input on every page visited after the search.
 *
 * @param {boolean} active
 */
export function setSearchbarStylesActive(active) {
  stylesActive = active;
  applyStylesActive();
}

/**
 * When to renew a token just received, by this browser's clock. The lifetime
 * comes from `expiresIn` (seconds left), so a browser clock that is off does
 * not matter; `expiresAt` is the fallback for a server that does not send it.
 */
function renewAtOf({ expiresAt, expiresIn }, receivedAt) {
  const lifetimeMs = Number.isFinite(expiresIn)
    ? expiresIn * 1000
    : Date.parse(expiresAt) - receivedAt;
  if (!Number.isFinite(lifetimeMs) || lifetimeMs <= 0) return receivedAt;
  return receivedAt + lifetimeMs - Math.min(TOKEN_REFRESH_MARGIN_MS, lifetimeMs / 2);
}

/**
 * A `jwtTokenProvider` for the bundle: hands out the current token and asks
 * `fetchToken` for a new one shortly before it expires. Concurrent callers
 * share one request.
 *
 * @param {() => Promise<{token: string, expiresAt: string, expiresIn?: number}>} fetchToken
 * @param {() => number} [now]
 * @returns {() => Promise<string>}
 */
export function createTokenProvider(fetchToken, now = Date.now) {
  let current = null;
  let pending = null;
  return function jwtTokenProvider() {
    if (current && current.renewAtMs > now()) {
      return Promise.resolve(current.token);
    }
    if (!pending) {
      pending = Promise.resolve()
        .then(fetchToken)
        .then(result => {
          current = { token: result.token, renewAtMs: renewAtOf(result, now()) };
          return result.token;
        })
        .finally(() => {
          pending = null;
        });
    }
    return pending;
  };
}

function loadScript(scriptUrl, cssUrl) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.id = SCRIPT_ID;
    script.src = scriptUrl;
    script.async = true;
    // The bundle reads its stylesheet's address from `data-location`;
    // without it, it assumes iFinder runs at the root of its host.
    script.dataset.location = cssUrl;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      reject(new Error(`The iFinder web UI could not be loaded from ${scriptUrl}`));
    };
    document.head.appendChild(script);
  });
}

/**
 * The config.json the bundle starts with: the admin's complete configuration
 * (`settings.config`) when there is one, handed over as a `blob:` address of
 * this page, so the bundle loads it like any config.json and asks iFinder for
 * none; otherwise the address of iFinder's config.json.
 *
 * @param {{configUrl: string, config?: Object|null}} settings
 * @returns {{url: string, release: () => void}} `release` frees the blob once
 *   the bundle has read it
 */
export function configUrlOf(settings) {
  const { config } = settings;
  if (!config || typeof config !== 'object' || typeof URL.createObjectURL !== 'function') {
    return { url: settings.configUrl, release: () => {} };
  }
  const url = URL.createObjectURL(new Blob([JSON.stringify(config)], { type: 'application/json' }));
  return { url, release: () => URL.revokeObjectURL(url) };
}

/**
 * Load the bundle from iFinder and start it, once per page load.
 *
 * @param {{url: string, scriptUrl: string, configUrl: string, config?: Object|null, customConfig?: Object}} settings -
 *   From `GET /api/integrations/ifinder/search-ui`
 * @param {() => Promise<string>} jwtTokenProvider - From `createTokenProvider`
 * @param {string} viewerKey - Who is signed in; the bundle keeps that user's
 *   roles and settings, so it serves one viewer per page load
 * @returns {Promise<void>} Resolves when the bundle is ready for its elements.
 *   Rejects with `error.reload === true` when only a page reload can start it
 *   (another user signed in, or the admin moved the page to another iFinder).
 */
export function startSearchbar(settings, jwtTokenProvider, viewerKey) {
  if (started) {
    if (started.scriptUrl === settings.scriptUrl && started.viewerKey === viewerKey) {
      return started.promise;
    }
    // A running bundle cannot be swapped or signed out.
    return Promise.reject(
      Object.assign(new Error('The iFinder page needs a reload'), { reload: true })
    );
  }
  // After a failed start the bundle may already be there: running it a
  // second time would define its custom elements twice.
  stylesUrl = settings.url;
  const configFile = configUrlOf(settings);
  const loaded =
    typeof window.IFS?.initClient === 'function'
      ? Promise.resolve()
      : loadScript(settings.scriptUrl, `${settings.url}/js/entrypoint.css`);
  const promise = loaded
    .then(() => {
      // The bundle added its stylesheet when it ran: off if the page has
      // closed meanwhile.
      applyStylesActive();
      const ifs = window.IFS;
      if (!ifs || typeof ifs.initClient !== 'function') {
        throw new Error('The iFinder web UI did not start (no IFS.initClient)');
      }
      return ifs.initClient({
        configurl: configFile.url,
        customConfig: {
          // Every API call goes to iFinder, not to the iHub page's host.
          'ajax.baseUrl': `${settings.url}/`,
          // The translations too: the web UI fetches this path as given, so
          // its default `/i18n/` would ask the iHub page's host.
          defaultI18nPath: `${settings.url}/i18n/`,
          // The admin's overrides (`searchUiConfigOverrides`) win.
          ...settings.customConfig
        },
        // Cross-origin calls, signed in by the token alone: iFinder's own
        // session cookie must not decide who the user is.
        cors: true,
        withCredentials: false,
        callbacks: {
          jwtTokenProvider,
          // The view is kept in the query string of /search, so a reload or
          // a shared link opens the same search.
          persistentState: false,
          statusCodeHandler: {}
        }
      });
    })
    .then(result => {
      // Starting may load more stylesheets (chunks, plugins).
      applyStylesActive();
      return result;
    })
    .finally(configFile.release)
    .catch(error => {
      // The bundle may have added its stylesheet before it failed.
      applyStylesActive();
      // A failed start may be retried (a network hiccup, iFinder restarting).
      if (started?.promise === promise) started = null;
      throw error;
    });
  started = { scriptUrl: settings.scriptUrl, viewerKey, promise };
  return promise;
}

/** Forget the start (tests only). */
export function resetSearchbarForTests() {
  started = null;
  stylesActive = false;
  stylesUrl = null;
  document.getElementById(SCRIPT_ID)?.remove();
}
