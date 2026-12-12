// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The origins the platform's CORS allow-list (`platform.cors.origin`) names:
 * read by the CORS middleware (`middleware/setup.js`) and by routes that refuse
 * a cross-origin request from any other origin (the iFinder browser, plan 8.1).
 *
 * @module utils/corsOrigins
 */

/**
 * Process CORS origins, replacing environment variables and handling special cases
 * @param {string|Array} origins - CORS origins configuration
 * @returns {Array|string|boolean} - Processed origins
 */
export function processCorsOrigins(origins) {
  if (!origins) return false; // Deny cross-origin if not configured

  if (typeof origins === 'string') {
    // Handle environment variable replacement
    if (origins.includes('${')) {
      const processed = origins.replace(/\$\{([^}]+)\}/g, (match, envVar) => {
        return process.env[envVar] || '';
      });
      // Split comma-separated values and filter out empty strings
      return processed
        .split(',')
        .map(o => o.trim())
        .filter(Boolean);
    }
    return origins;
  }

  if (Array.isArray(origins)) {
    const processed = [];
    for (const origin of origins) {
      if (typeof origin === 'string' && origin.includes('${')) {
        // Handle environment variable replacement
        const envProcessed = origin.replace(/\$\{([^}]+)\}/g, (match, envVar) => {
          return process.env[envVar] || '';
        });
        if (envProcessed && envProcessed !== origin) {
          // Split comma-separated values if environment variable contains multiple origins
          const envOrigins = envProcessed
            .split(',')
            .map(o => o.trim())
            .filter(Boolean);
          processed.push(...envOrigins);
        } else if (envProcessed) {
          processed.push(envProcessed);
        }
      } else if (origin) {
        processed.push(origin);
      }
    }
    return processed.length ? processed : false;
  }

  return origins;
}

/**
 * The text without the slashes it ends with (a loop, not `/\/+$/`, which
 * backtracks on a long run of slashes).
 *
 * @param {string} text
 * @returns {string}
 */
function withoutTrailingSlashes(text) {
  let end = text.length;
  while (end > 0 && text[end - 1] === '/') end -= 1;
  return text.slice(0, end);
}

/**
 * Strip a trailing slash and any path component from an origin string so the
 * comparison is "scheme + host (+ port)" — the form the browser actually sends
 * in the Origin header. Idempotent on already-clean origins.
 *
 *   "chrome-extension://abc/options.html"  -> "chrome-extension://abc"
 *   "chrome-extension://abc/"              -> "chrome-extension://abc"
 *   "https://app.example.com/"             -> "https://app.example.com"
 *   "https://app.example.com:8080"         -> "https://app.example.com:8080"
 */
export function normalizeOriginForMatch(origin) {
  if (typeof origin !== 'string') return origin;
  const trimmed = origin.trim();
  // Find the start of the path: the first "/" *after* the "://"
  const schemeEnd = trimmed.indexOf('://');
  if (schemeEnd === -1) return withoutTrailingSlashes(trimmed);
  const pathStart = trimmed.indexOf('/', schemeEnd + 3);
  return pathStart === -1 ? trimmed : trimmed.slice(0, pathStart);
}

/**
 * Whether the CORS allow-list names an origin explicitly. A wildcard (`*`, or
 * `true`) names none: a route that checks this answers only the origins an
 * administrator listed, whatever the CORS middleware echoes.
 *
 * The opaque origin `null` (a sandboxed frame, a `file:` page, a redirect
 * across origins) is never listed, even when an administrator lists it: it
 * names no host, and any page can send it.
 *
 * @param {string} origin - the request's `Origin` header
 * @param {Object} [corsConfig] - `platform.cors`
 * @returns {boolean}
 *
 * @example
 * isListedCorsOrigin('https://intranet.example.com', { origin: ['https://intranet.example.com/'] }); // true
 * isListedCorsOrigin('null', { origin: ['null'] }); // false
 */
export function isListedCorsOrigin(origin, corsConfig) {
  if (typeof origin !== 'string' || !origin) return false;
  if (origin.trim().toLowerCase() === 'null') return false;
  const resolved = processCorsOrigins(corsConfig?.origin);
  if (!resolved || resolved === true) return false;
  const listed = (Array.isArray(resolved) ? resolved : [resolved])
    .filter(entry => typeof entry === 'string' && entry.trim() !== '*')
    .map(entry => normalizeOriginForMatch(entry))
    .filter(Boolean);
  return listed.includes(normalizeOriginForMatch(origin));
}
