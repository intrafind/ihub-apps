// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Runtime base path detection utilities
 *
 * This module detects the base path at runtime from the current URL,
 * eliminating the need for build-time configuration. This allows the same
 * build to work at any subpath.
 */

import { isCompleteAssetUrl, resolveAssetUrl } from './assetUrl';
import { isElementEmbed } from './elementEmbed';
import { IS_DEV_BUILD } from '../shared/utils/isDevBuild';
import { getPackageAssetUrl } from './packageAssets';

/**
 * Known top-level React Router routes — these are app routes, not deployment subpaths.
 *
 * ⚠️ IMPORTANT: When adding new top-level routes to App.jsx, you MUST update this list!
 * Also update the matching array in client/index.html for consistency.
 *
 * Failure to keep this list in sync will cause base path detection to fail for subpath
 * deployments (e.g. /ihub/forbidden would incorrectly be detected as the base path
 * instead of /ihub).
 */
export const KNOWN_ROUTES = [
  'start', // Start page (greeting, chat input, featured apps)
  'apps', // App listing and individual app routes
  'admin', // Admin panel and all admin sub-routes
  'login', // Standalone login page
  'pages', // Dynamic content pages
  'prompts', // Prompts listing
  'chats', // Chat history overview
  'scheduled', // Scheduled tasks
  'tasks', // Old path of Scheduled; redirects to /scheduled
  'notifications', // What waits for you, what runs and what happened
  'agents', // Agents: their pages and their chats
  'projects', // User projects (documents, instructions and chats)
  'investigations', // Investigation workspace: the cases of a person
  'help', // Help: the user guide and FAQ
  'share', // Read-only shared chat (public or sign-in gated per link)
  'artifacts', // One artifact of a chat on its own page (viewer, "Open in new tab")
  'settings', // Settings pages (integrations, etc.)
  'teams', // Microsoft Teams embed routes
  'workflows', // Workflow management and execution
  's', // Short-link redirect (server-side, same base path)
  'setup', // First-run setup wizard
  'tools', // Tool pages (AI OCR, etc.)
  'office', // Office add-in pages (served by server at /office/*)
  'nextcloud', // Nextcloud embed pages (served by server at /nextcloud/*)
  'unauthorized', // 401 / insufficient-permissions error page
  'forbidden', // 403 forbidden error page
  'server-error' // 500 server error page
];

/**
 * Detect the base path from the current window location
 * This works by finding where the app is served from
 * @returns {string} The detected base path (e.g., "", "/ihub", "/tools/ai")
 */
export const detectBasePath = () => {
  // Prefer the authoritative base path injected by the server into index.html
  // (from the X-Forwarded-Prefix header). URL-based detection below is
  // ambiguous for unknown/404 routes, so trust the server whenever it told us.
  if (typeof window !== 'undefined' && typeof window.__SERVER_BASE_PATH__ === 'string') {
    return window.__SERVER_BASE_PATH__;
  }

  // Get the current pathname
  const pathname = window.location.pathname;

  // Find the base path by looking for where index.html is served
  // The app's root is where we are now, before any React routing
  // Remove any trailing /index.html or just trailing slash
  const cleanPath = pathname.replace(/\/index\.html$/, '').replace(/\/$/, '');

  // Split path into segments and find the first known route
  // This correctly handles paths like /admin/apps (route 'admin' at segment 0)
  // vs /ihub/admin/apps (route 'admin' at segment 1, base path is '/ihub')
  const segments = cleanPath.split('/').filter(Boolean); // Remove empty strings

  // Find the index of the first segment that matches a known route
  let routeSegmentIndex = -1;
  for (let i = 0; i < segments.length; i++) {
    if (KNOWN_ROUTES.includes(segments[i])) {
      routeSegmentIndex = i;
      break;
    }
  }

  // Determine base path from segment analysis
  if (routeSegmentIndex === 0) {
    // Route is at root (e.g., /admin/apps) - no subpath deployment
    return '';
  } else if (routeSegmentIndex > 0) {
    // Route found after subpath (e.g., /ihub/admin/apps) - base is /ihub
    return '/' + segments.slice(0, routeSegmentIndex).join('/');
  }

  // No known routes found in URL path.
  // Fall back to window.__BASE_PATH__ set by index.html's inline script,
  // which uses the same detection logic but runs before React mounts.
  // This handles the case where the user lands on the subpath root (e.g., /ihub/).
  if (typeof window !== 'undefined' && window.__BASE_PATH__) {
    return window.__BASE_PATH__;
  }

  return '';
};

/**
 * Get the base path - uses runtime detection
 * @returns {string} The base path
 */
export const getBasePath = () => {
  // Embedded in a host page (`<ihub-app api-base>`): the page's path is the
  // host's, never an iHub deployment prefix; the API address comes from
  // setApiBaseUrlOverride instead.
  if (isElementEmbed()) {
    return '';
  }

  // The server-injected base path is authoritative and cannot be stale (it is
  // set fresh on every index.html render), so short-circuit before touching the
  // sessionStorage cache or URL heuristics. This is what fixes 404 URLs like
  // `/tools-service` misdetecting the whole path as a deployment prefix.
  if (typeof window !== 'undefined' && typeof window.__SERVER_BASE_PATH__ === 'string') {
    return window.__SERVER_BASE_PATH__;
  }

  // Cache the detected base path in sessionStorage for performance
  const cacheKey = 'runtime-base-path';

  // Check if we're on a logout page - if so, clear the cache to force fresh detection
  // This prevents stale cache from causing routing issues after logout redirects
  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get('logout') === 'true') {
    sessionStorage.removeItem(cacheKey);
  }

  let basePath = sessionStorage.getItem(cacheKey);

  // Validate cached base path against current URL
  // This prevents issues when navigating between different deployments
  if (basePath !== null) {
    const currentPath = window.location.pathname;

    // Check if cached base path is actually a known route (invalid - routes are not base paths)
    const isKnownRoute = KNOWN_ROUTES.some(route => basePath === '/' + route);

    if (isKnownRoute) {
      // Cached base path is a React route, not a deployment path - invalid!
      sessionStorage.removeItem(cacheKey);
      basePath = null;
    }
    // If base path is not empty, current path should start with it
    else if (
      basePath !== '' &&
      !currentPath.startsWith(basePath + '/') &&
      currentPath !== basePath
    ) {
      // Cached base path doesn't match current URL - clear and re-detect
      sessionStorage.removeItem(cacheKey);
      basePath = null;
    }
    // If base path is empty (root deployment), make sure we're not actually in a subpath
    else if (basePath === '') {
      // Detect fresh to see if we should have a base path
      const freshDetection = detectBasePath();
      if (freshDetection !== '') {
        // We detected a base path but cache says root - cache is stale
        sessionStorage.removeItem(cacheKey);
        basePath = null;
      }
    }
  }

  if (basePath === null) {
    basePath = detectBasePath();
    sessionStorage.setItem(cacheKey, basePath);
  }

  return basePath;
};

/**
 * Override the API origin used by `buildApiUrl()`.
 *
 * When the iHub UI runs from a non-iHub origin (e.g. a chrome-extension://
 * side panel), relative `/api/...` URLs resolve against the wrong host.
 * Hosts in that situation call `setApiBaseUrlOverride('https://ihub.example.com')`
 * once at entry time so every subsequent `buildApiUrl(...)` returns an
 * absolute URL pointing at the iHub server.
 *
 * Pass `null` to clear the override.
 */
let apiBaseUrlOverride = null;
export const setApiBaseUrlOverride = baseUrl => {
  apiBaseUrlOverride = baseUrl ? String(baseUrl).replace(/\/$/, '') : null;
};
export const getApiBaseUrlOverride = () => apiBaseUrlOverride;

/**
 * The absolute address of the iHub server, without a trailing slash: the API
 * override when the UI runs on another page (`<ihub-app api-base>`, the browser
 * extension), else this page's origin and base path. For addresses that an
 * admin copies into another system; routes of the app use `getBasePath()`.
 *
 * @returns {string} e.g. `https://ihub.example.com/ihub`
 */
export const getServerUrl = () => apiBaseUrlOverride ?? `${window.location.origin}${getBasePath()}`;

/**
 * Build a complete URL relative to the base path
 * @param {string} path - The path to append (e.g., "/api/health", "logo.svg")
 * @returns {string} The complete path
 */
/**
 * Whether `pathname` is a shared chat page (`/share/<id>`), under whatever
 * base path this deployment runs at.
 *
 * A shared chat decides its own audience server-side — a public link opens
 * with nobody signed in — so the sign-in redirects that guard every other
 * page must leave it alone. Both places that redirect ask here: the React
 * auth context, and (as a copy, because it runs before any module loads) the
 * pre-React gate in `client/src/auth-gate/auth-gate.js`.
 *
 * @param {string} [pathname] - Path to test; the current location by default.
 * @returns {boolean}
 */
export const isSharedChatPath = (
  pathname = typeof window !== 'undefined' ? window.location.pathname : ''
) => {
  const base = getBasePath();
  const relative = base && pathname.startsWith(base) ? pathname.slice(base.length) : pathname;
  return relative.startsWith('/share/');
};

/**
 * The address of a page of the app, for a plain link or a page navigation
 * (inside the router, use `<Link>` or `navigate`). In `<ihub-app>` the route is
 * in the hash of the host's page, so the link never leaves that page.
 *
 * @param {string} route - App route, such as `/apps/translator`
 * @returns {string}
 */
export const buildAppHref = route =>
  isElementEmbed() ? `${window.location.href.split('#')[0]}#${route}` : buildPath(route);

export const buildPath = path => {
  const basePath = getBasePath();

  // Handle absolute URLs
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return path;
  }

  // Remove leading slash from path if present
  const cleanPath = path.startsWith('/') ? path.substring(1) : path;

  // Build the complete path
  if (!basePath) {
    return '/' + cleanPath;
  }

  return basePath + '/' + cleanPath;
};

/**
 * Build an API endpoint URL
 * @param {string} endpoint - API endpoint (e.g., "/health", "/chat")
 * @returns {string} Complete API URL relative to base
 */
export const buildApiUrl = endpoint => {
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint.substring(1) : endpoint;
  // When the host has set an absolute API base URL (e.g. the browser
  // extension's side panel running from chrome-extension://<id>), return
  // a fully-qualified URL so callers like `fetch()` and `new EventSource()`
  // don't resolve relative paths against the wrong origin.
  if (apiBaseUrlOverride) {
    return apiBaseUrlOverride + '/api/' + cleanEndpoint;
  }
  return buildPath('api/' + cleanEndpoint);
};

/**
 * Build an absolute WebSocket URL for an API endpoint.
 * Uses ws:// or wss:// to match the current page protocol and respects the
 * runtime base path (and any absolute API base override).
 * @param {string} endpoint - API endpoint (e.g., "/voice/realtime")
 * @returns {string} Complete ws(s):// URL
 */
export const buildWsUrl = endpoint => {
  const apiPath = buildApiUrl(endpoint); // handles base path + override

  // Already absolute (http/https override) → just swap the scheme.
  if (/^https?:\/\//i.test(apiPath)) {
    return apiPath.replace(/^http/i, 'ws');
  }

  const { protocol, host } = window.location;
  const wsProtocol = protocol === 'https:' ? 'wss:' : 'ws:';
  const path = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  return `${wsProtocol}//${host}${path}`;
};

/**
 * Build an asset URL (images, fonts, etc.)
 * @param {string} asset - Asset path
 * @returns {string} Complete asset URL
 */
export const buildAssetUrl = asset => {
  // A complete URL (another origin, `data:image/…`, `blob:…`) is used as it is.
  if (isCompleteAssetUrl(asset)) return asset;

  // From the npm package: the client's own files are part of the host's build.
  const packageAsset = getPackageAssetUrl(asset);
  if (packageAsset) return packageAsset;

  // When the host has set an absolute API base URL (e.g. the browser
  // extension's side panel running from chrome-extension://<id>), assets
  // such as `/icons/<app-icon>.svg` live on the iHub server, NOT on the
  // current origin. Return a fully-qualified URL so <img src> etc. fetch
  // them from the right place.
  if (apiBaseUrlOverride) {
    const cleanAsset = asset.startsWith('/') ? asset.substring(1) : asset;
    return apiBaseUrlOverride + '/' + cleanAsset;
  }

  // For Vite dev server, use root paths
  if (IS_DEV_BUILD) {
    return asset.startsWith('/') ? asset : '/' + asset;
  }

  return resolveAssetUrl(asset, getBasePath());
};

/**
 * Build upload URL
 * @param {string} path - Upload path
 * @returns {string} Complete upload URL
 */
export const buildUploadUrl = path => {
  const cleanPath = path.startsWith('/') ? path.substring(1) : path;
  if (apiBaseUrlOverride) {
    return apiBaseUrlOverride + '/uploads/' + cleanPath;
  }
  return buildPath('uploads/' + cleanPath);
};

/**
 * Get the relative path from a full pathname
 * @param {string} fullPath - The full pathname
 * @returns {string} The relative path without base
 */
export const getRelativePath = fullPath => {
  const basePath = getBasePath();

  if (!basePath) {
    return fullPath;
  }

  if (fullPath.startsWith(basePath + '/')) {
    return fullPath.substring(basePath.length);
  }

  if (fullPath === basePath) {
    return '/';
  }

  return fullPath;
};

/**
 * Check if we're running at a subpath
 * @returns {boolean} True if running at subpath
 */
export const isSubpathDeployment = () => {
  return getBasePath() !== '';
};

/**
 * Clear the cached base path (useful for testing or after navigation)
 */
export const clearBasePathCache = () => {
  sessionStorage.removeItem('runtime-base-path');
};

/**
 * Initialize base path detection on app start
 * This should be called early in the app lifecycle
 */
export const initializeBasePath = () => {
  const basePath = getBasePath();

  // Store in window for debugging
  window.__BASE_PATH__ = basePath;

  return basePath;
};
