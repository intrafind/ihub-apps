// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * HTTP Configuration Utilities
 * Provides centralized configuration for HTTP clients including SSL and proxy settings.
 * All outbound HTTP calls should use httpFetch() to ensure proxy/SSL configuration is applied.
 */
import { withOutboundRecording } from './outboundRecorder.js';
import http from 'node:http';
import https from 'node:https';
import nodeFetch from 'node-fetch';
import { HttpProxyAgent } from 'http-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';
import configCache from '../configCache.js';
import config from '../config.js';
import logger from './logger.js';
import { guardedLookup } from './dnsGuard.js';
import tokenStorageService from '../services/TokenStorageService.js';
import { redactUrlSecrets } from './secretNames.js';
import { hostForLog, withHostOnlyMessage } from './urlForLog.js';
import { recordOutboundRequest } from '../telemetry/metrics.js';
import {
  isAbortedRequest,
  isTimeoutReason,
  networkErrorClass
} from '../telemetry/networkErrors.js';

/**
 * Workaround for `https-proxy-agent` >=7.0.0 (verified through 9.0.0).
 *
 * The upstream constructor in `https-proxy-agent/dist/index.js` does:
 *
 *   constructor(proxy, opts) {
 *     super(opts);                        // http.Agent stores opts in this.options
 *     this.options = { path: undefined }; // overwrites — rejectUnauthorized lost here
 *     ...
 *     this.connectOpts = { ALPNProtocols: ['http/1.1'], ...omit(opts,'headers'), host, port };
 *   }
 *
 * `http.Agent.addRequest` merges `{...requestOptions, ...this.options}` before calling
 * `createSocket`. Because `this.options` was clobbered to `{ path: undefined }`,
 * `rejectUnauthorized: false` from the constructor never reaches the options that
 * `agent-base.createSocket` forwards as `connectOpts` to `connect()`. The destination
 * TLS upgrade (`tls.connect({...omit(opts, 'host','path','port'), socket})`) therefore
 * runs with Node's default `rejectUnauthorized: true` and rejects self-signed certs.
 *
 * `this.connectOpts` does retain `rejectUnauthorized`, but it's used only for the socket to
 * the proxy itself, which is irrelevant when the proxy is plain HTTP (the common case).
 *
 * This subclass re-injects `rejectUnauthorized` into the `opts` argument of `connect()`,
 * which the parent then spreads into `tls.connect()` for the destination upgrade.
 *
 * Remove this subclass once upstream stops clobbering `this.options` in the constructor or
 * exposes a TLS-options pass-through API. See `node_modules/https-proxy-agent/dist/index.js`
 * to verify on dependency upgrades.
 */
export class TlsForwardingHttpsProxyAgent extends HttpsProxyAgent {
  /**
   * @param {string} proxy - The proxy URL.
   * @param {Object} [opts] - Agent options; `rejectUnauthorized` also applies to
   *   the destination handshake.
   * @param {Object} [destinationTlsOptions] - Further TLS options (`ca`, `cert`,
   *   `key`) for the destination handshake only, never for the proxy connection.
   */
  constructor(proxy, opts = {}, destinationTlsOptions = {}) {
    super(proxy, opts);
    this._destinationTlsOptions = { ...destinationTlsOptions };
    if (typeof opts.rejectUnauthorized === 'boolean') {
      this._destinationTlsOptions.rejectUnauthorized = opts.rejectUnauthorized;
    }
  }

  async connect(req, opts) {
    return super.connect(req, { ...opts, ...this._destinationTlsOptions });
  }
}

/**
 * The SSL settings of a platform configuration, with their defaults. Pure: it
 * reads nothing but its argument, so it also serves code that runs before the
 * configuration cache exists (the storage bootstrap).
 *
 * @param {Object} [platformConfig] - A platform configuration (`ssl` is read).
 * @returns {{ignoreInvalidCertificates: boolean, domainWhitelist: string[]}}
 */
export function readSSLConfig(platformConfig) {
  return {
    ignoreInvalidCertificates: platformConfig?.ssl?.ignoreInvalidCertificates || false,
    domainWhitelist: platformConfig?.ssl?.domainWhitelist || []
  };
}

/**
 * Get SSL configuration from platform config
 * @returns {Object} SSL configuration object with ignoreInvalidCertificates and domainWhitelist
 */
export function getSSLConfig() {
  const sslConfig = readSSLConfig(configCache.getPlatform() || {});

  // Log SSL config on first access for debugging
  if (!getSSLConfig._logged) {
    logger.info('SSL configuration loaded', {
      component: 'HttpConfig',
      ignoreInvalidCertificates: sslConfig.ignoreInvalidCertificates,
      domainWhitelist: sslConfig.domainWhitelist
    });

    // Only set NODE_TLS_REJECT_UNAUTHORIZED globally if ignoreInvalidCertificates is true AND whitelist is empty
    // NEW BEHAVIOR: Empty whitelist means NO SSL bypass (security improvement)
    if (sslConfig.ignoreInvalidCertificates && sslConfig.domainWhitelist.length === 0) {
      logger.info(
        'SSL validation enabled but no domains whitelisted, certificates will be validated for all connections',
        { component: 'HttpConfig' }
      );
    } else if (sslConfig.ignoreInvalidCertificates && sslConfig.domainWhitelist.length > 0) {
      logger.info('SSL certificate verification disabled only for whitelisted domains', {
        component: 'HttpConfig',
        domainWhitelist: sslConfig.domainWhitelist
      });
    }

    getSSLConfig._logged = true;
  }
  return sslConfig;
}

/**
 * Check if a domain matches any pattern in the whitelist
 * Supports wildcards (*.example.com) and exact matches (api.example.com)
 * @param {string} hostname - The hostname to check
 * @param {Array<string>} whitelist - Array of domain patterns
 * @returns {boolean} True if hostname matches any whitelist pattern
 */
export function isDomainWhitelisted(hostname, whitelist) {
  if (!hostname || !whitelist || whitelist.length === 0) {
    return false;
  }

  const lowerHostname = hostname.toLowerCase();

  for (const pattern of whitelist) {
    const lowerPattern = pattern.toLowerCase().trim();
    if (!lowerPattern) continue;

    // Wildcard pattern: *.example.com matches api.example.com, sub.example.com, etc.
    // but NOT example.com itself
    if (lowerPattern.startsWith('*.')) {
      const domain = lowerPattern.slice(2); // Remove *.
      // Validate that domain is not empty after removing wildcard
      if (domain && lowerHostname.endsWith('.' + domain)) {
        return true;
      }
    }
    // Exact match
    else if (lowerHostname === lowerPattern) {
      return true;
    }
    // Subdomain pattern: .example.com matches sub.example.com but not example.com
    else if (lowerPattern.startsWith('.')) {
      const domain = lowerPattern.slice(1); // Remove leading .
      // Validate that domain is not empty after removing leading dot
      if (domain && lowerHostname.endsWith(lowerPattern)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Whether an admin has marked a host as trusted, so the private-address rule of
 * the SSRF guard does not apply to it. A host is trusted when it is on
 * `ssl.domainWhitelist` or on the platform-wide `ssrf.allowedHosts` (same
 * pattern rules as {@link isDomainWhitelisted}). This is the one place the
 * page reader (Preview) and the URL test agree on that question.
 *
 * Trust is per host: every redirect hop must be checked on its own.
 *
 * @param {string} hostname - Host name of the URL about to be requested
 * @returns {boolean} True when the host may bypass the private-address check
 */
export function isSsrfTrustedHost(hostname) {
  const platformConfig = configCache.getPlatform() || {};
  return (
    isDomainWhitelisted(hostname, platformConfig.ssl?.domainWhitelist) ||
    isDomainWhitelisted(hostname, platformConfig.ssrf?.allowedHosts)
  );
}

// Hosts already warned about, so a per-request check does not repeat the same
// warning on every LLM call. Cleared when the whitelist changes, so a new
// configuration warns again. Capped, because crawls reach any number of hosts:
// past the cap the oldest host is forgotten (and may be warned about again).
const MAX_WARNED_HOSTS = 1000;
const warnedNotWhitelisted = new Set();
const warnedEmptyWhitelist = new Set();
let warnedForWhitelist = '';

/**
 * Whether this is the first warning about `hostname` in `warned`; remembers it.
 *
 * @param {Set<string>} warned
 * @param {string} hostname
 * @returns {boolean}
 */
function firstWarning(warned, hostname) {
  if (warned.has(hostname)) return false;
  warned.add(hostname);
  if (warned.size > MAX_WARNED_HOSTS) warned.delete(warned.values().next().value);
  return true;
}

/**
 * The domain a subdomain pattern (`*.example.com` or `.example.com`) covers,
 * or null for a plain host name.
 *
 * @param {string} pattern - A whitelist entry, trimmed and lower case.
 * @returns {string|null} `example.com`, or null.
 */
function wildcardDomain(pattern) {
  if (pattern.startsWith('*.')) return pattern.slice(2) || null;
  if (pattern.startsWith('.')) return pattern.slice(1) || null;
  return null;
}

/**
 * Whether `ssrf.allowedHosts` already trusts every host a whitelist entry
 * matches. A plain host is covered when a pattern there matches it. A subdomain
 * pattern for `example.com` is covered by an equivalent pattern
 * (`*.example.com` / `.example.com`) or a broader one (`*.com`); a list of some
 * of its hosts (`api.example.com`) covers it only partly, which does not count.
 *
 * @param {string} pattern - A whitelist entry, trimmed and lower case.
 * @param {string[]} allowedHosts - `ssrf.allowedHosts`.
 * @returns {boolean}
 */
function coveredByAllowedHosts(pattern, allowedHosts) {
  const domain = wildcardDomain(pattern);
  if (domain === null) return isDomainWhitelisted(pattern, allowedHosts);
  const allowedDomains = allowedHosts
    .filter(h => typeof h === 'string')
    .map(h => wildcardDomain(h.trim().toLowerCase()))
    .filter(Boolean);
  return allowedDomains.some(d => domain === d || domain.endsWith(`.${d}`));
}

/**
 * The `ssl.domainWhitelist` entries that the SSRF guard trusts only because
 * they are on the TLS whitelist: not also covered by `ssrf.allowedHosts` (see
 * {@link coveredByAllowedHosts}). Today the TLS
 * whitelist doubles as SSRF trust ({@link isSsrfTrustedHost}); this names the
 * hosts an admin may not realise can reach private addresses.
 *
 * @param {Object} platformConfig - The platform config (`ssl`, `ssrf`).
 * @returns {string[]} The entries, trimmed, in whitelist order, without duplicates.
 */
export function hostsSsrfTrustedOnlyViaTlsWhitelist(platformConfig) {
  const whitelist = Array.isArray(platformConfig?.ssl?.domainWhitelist)
    ? platformConfig.ssl.domainWhitelist
    : [];
  const allowedHosts = Array.isArray(platformConfig?.ssrf?.allowedHosts)
    ? platformConfig.ssrf.allowedHosts
    : [];
  const allowedStrings = allowedHosts.filter(h => typeof h === 'string');
  const out = [];
  for (const entry of whitelist) {
    if (typeof entry !== 'string') continue;
    const pattern = entry.trim();
    if (!pattern || out.includes(pattern)) continue;
    if (coveredByAllowedHosts(pattern.toLowerCase(), allowedStrings)) continue;
    out.push(pattern);
  }
  return out;
}

/**
 * Warn at startup about hosts the SSRF guard trusts only through
 * `ssl.domainWhitelist`, so an admin who added a host for its certificate
 * learns it may also reach private network addresses. Logging only; trust is
 * unchanged.
 *
 * @param {Object} platformConfig - The platform config.
 * @returns {string[]} The hosts warned about (empty when none).
 */
export function warnSsrfTrustViaTlsWhitelist(platformConfig) {
  const hosts = hostsSsrfTrustedOnlyViaTlsWhitelist(platformConfig);
  if (hosts.length > 0) {
    logger.warn(
      'Hosts on ssl.domainWhitelist are also trusted by the SSRF guard and may reach private network addresses. Review them, or list them on ssrf.allowedHosts to make the trust explicit.',
      { component: 'HttpConfig', hosts }
    );
  }
  return hosts;
}

/**
 * Determine if SSL certificate validation should be ignored for a specific URL
 * @param {string} url - The URL to check
 * @param {Object} sslConfig - SSL configuration object
 * @returns {boolean} True if SSL validation should be ignored for this URL
 */
export function shouldIgnoreSSLForURL(url, sslConfig = null) {
  const config = sslConfig || getSSLConfig();

  let hostname = '';
  try {
    hostname = new URL(url).hostname;
  } catch {
    // hostname stays empty; we still log below so the operator sees why bypass didn't apply
  }

  // If ignoreInvalidCertificates is false, always validate SSL
  if (!config.ignoreInvalidCertificates) {
    logger.debug('SSL bypass not applied: ignoreInvalidCertificates is false', {
      component: 'HttpConfig',
      hostname
    });
    return false;
  }

  const whitelistKey = JSON.stringify(config.domainWhitelist || []);
  if (whitelistKey !== warnedForWhitelist) {
    warnedForWhitelist = whitelistKey;
    warnedNotWhitelisted.clear();
    warnedEmptyWhitelist.clear();
  }

  // If whitelist is empty, do NOT ignore SSL (security: require explicit domain whitelisting).
  // Operators upgrading from older versions used to rely on a global bypass when whitelist
  // was empty — that behavior was removed for security. This warning makes the silent skip visible.
  if (!config.domainWhitelist || config.domainWhitelist.length === 0) {
    const firstTime = firstWarning(warnedEmptyWhitelist, hostname);
    logger[firstTime ? 'warn' : 'debug'](
      'SSL bypass not applied: ignoreInvalidCertificates is true but ssl.domainWhitelist is empty. Add the LLM hostname to ssl.domainWhitelist in platform.json.',
      { component: 'HttpConfig', hostname }
    );
    return false;
  }

  if (!hostname) {
    logger.warn('Error parsing URL for SSL whitelist check', {
      component: 'HttpConfig',
      operation: 'ssl-whitelist'
    });
    return false;
  }

  // Check if hostname is in whitelist
  const isWhitelisted = isDomainWhitelisted(hostname, config.domainWhitelist);

  if (isWhitelisted) {
    logger.debug('SSL validation will be ignored for whitelisted domain', {
      component: 'HttpConfig',
      hostname
    });
  } else {
    // Called on every outbound request: warn once per host per process, debug after.
    const firstTime = firstWarning(warnedNotWhitelisted, hostname);
    logger[firstTime ? 'warn' : 'debug'](
      'SSL bypass not applied: hostname is not in ssl.domainWhitelist. Self-signed certs will be rejected for this host.',
      { component: 'HttpConfig', hostname, domainWhitelist: config.domainWhitelist }
    );
  }

  return isWhitelisted;
}

/**
 * TLS options for a connection that does not go through `createAgent()` (a `ws`
 * socket, an undici dispatcher, a pinned agent). Single sink for the whitelist
 * bypass outside the agent factory: nothing is skipped unless
 * ssl.ignoreInvalidCertificates is true and the host is on ssl.domainWhitelist.
 *
 * @param {string} url - The URL about to be dialed
 * @param {Object} [sslConfig] - SSL configuration (defaults to the platform config)
 * @returns {{ rejectUnauthorized?: false }} Options to merge into the socket/agent options
 */
export function getTlsBypassOptions(url, sslConfig = null) {
  const options = {};
  // Admin opt-in only, see shouldIgnoreSSLForURL.
  if (shouldIgnoreSSLForURL(url, sslConfig)) options.rejectUnauthorized = false; // codeql[js/disabling-certificate-validation]
  return options;
}

/**
 * TLS options for an outbound WebSocket (`ws`) connection to `url`. `ws` takes no
 * agent from us, so the whitelist `createAgent()` applies to HTTP(S) is applied to
 * the socket options directly. Only `wss://` can be affected; plain `ws://` has no
 * certificate to verify.
 *
 * @param {string} url - The `ws://` or `wss://` URL about to be dialed
 * @param {Object} [sslConfig] - SSL configuration (defaults to the platform config)
 * @returns {{ rejectUnauthorized?: false }} Options to merge into the `ws` constructor options
 */
export function getWebSocketTlsOptions(url, sslConfig = null) {
  if (typeof url !== 'string' || !url.toLowerCase().startsWith('wss://')) return {};
  return getTlsBypassOptions(url, sslConfig);
}

/**
 * Detect a `${VAR}` placeholder that was never substituted.
 *
 * `configCache` resolves `${VAR}` from the environment but deliberately leaves
 * the placeholder verbatim when the variable is undefined (see
 * `utils/envVars.js`). For a proxy URL that is worse than an empty value: the
 * literal string `"${HTTPS_PROXY}"` is truthy, so without this check it would be
 * handed to `HttpsProxyAgent` as a proxy URL and every outbound call would fail
 * with an unparseable-URL error instead of simply going direct.
 *
 * @param {*} value - Value to inspect
 * @returns {boolean} True when the value still contains a placeholder
 */
export function isUnresolvedPlaceholder(value) {
  return typeof value === 'string' && /\$\{[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\}/.test(value);
}

/**
 * Proxy URLs may be stored encrypted (`ENC[...]`), and `getProxyConfig()` runs on
 * every outbound request, so memoize by ciphertext. Bounded in practice: the only
 * writer is an admin save.
 */
const decryptedProxyUrlCache = new Map();

/**
 * Normalize one proxy URL field: drop blanks and unresolved placeholders, and
 * decrypt `ENC[...]` values so credentials can be stored encrypted at rest.
 *
 * @param {*} value - Raw value from platform config or the environment
 * @returns {string|undefined} A usable proxy URL, or undefined when unset
 */
function normalizeProxyUrl(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (isUnresolvedPlaceholder(trimmed)) return undefined;
  if (!tokenStorageService.isEncrypted(trimmed)) return trimmed;

  if (decryptedProxyUrlCache.has(trimmed)) return decryptedProxyUrlCache.get(trimmed);
  let usable;
  try {
    usable = tokenStorageService.decryptString(trimmed).trim() || undefined;
  } catch (error) {
    // Rotated or missing encryption key. Going direct is the safe failure here;
    // handing ciphertext to a proxy agent only produces a confusing "Invalid URL"
    // on every outbound call.
    logger.error('Failed to decrypt proxy URL, ignoring it', {
      component: 'HttpConfig',
      error
    });
    usable = undefined;
  }
  decryptedProxyUrlCache.set(trimmed, usable);
  return usable;
}

/**
 * Normalize `noProxy` to an array of lower-cased entries.
 *
 * Admins supply either the shell-style comma-separated string
 * (`"localhost,127.0.0.1,.local"`, matching `NO_PROXY`) or an array (matching the
 * neighbouring `ssl.domainWhitelist`). Both are accepted. Anything else yields an
 * empty list rather than throwing: a malformed bypass list must never silently
 * disable every bypass, which is what happened while this was `String.split()`
 * inside a swallowed try/catch.
 *
 * @param {string|Array<string>|undefined} noProxy - Raw bypass list
 * @returns {Array<string>} Trimmed, lower-cased, non-empty entries
 */
export function normalizeNoProxy(noProxy) {
  if (!noProxy) return [];
  if (typeof noProxy !== 'string' && !Array.isArray(noProxy)) return [];
  const raw = Array.isArray(noProxy) ? noProxy : noProxy.split(',');
  const entries = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().toLowerCase();
    if (trimmed && !isUnresolvedPlaceholder(trimmed)) entries.push(trimmed);
  }
  return entries;
}

/**
 * Resolve the proxy configuration together with where each field came from.
 *
 * Used by the admin API (`GET /api/admin/proxy/config`) so an operator can tell
 * whether a value is coming from `platform.json` or from the process
 * environment — the difference decides whether editing it in the admin UI will
 * have any effect.
 *
 * Provenance values:
 * - `platform`    — set in `platform.json`
 * - `environment` — from `config.env` / process environment
 * - `default`     — not configured anywhere; the built-in default applies
 *
 * @param {Object} [platformConfigOverride] - Read `proxy` from this platform
 *   configuration instead of the cached one. For code that runs before the
 *   configuration cache exists (the storage bootstrap); it must have its
 *   `${VAR}` placeholders resolved already.
 * @returns {Object} `{ enabled, http, https, noProxy, urlPatterns }`, each
 *   `{ value, source, placeholderIgnored? }`
 */
export function getProxyProvenance(platformConfigOverride = null) {
  const platformConfig = platformConfigOverride || configCache.getPlatform() || {};
  const proxyConfig = platformConfig.proxy || {};

  const urlField = (platformValue, envValue) => {
    const fromPlatform = normalizeProxyUrl(platformValue);
    if (fromPlatform) return { value: fromPlatform, source: 'platform' };
    const fromEnv = normalizeProxyUrl(envValue);
    if (fromEnv) return { value: fromEnv, source: 'environment' };
    return {
      value: undefined,
      source: 'default',
      // Surfaced in the admin UI: an operator who wrote "${HTTPS_PROXY}" into
      // platform.json needs to know the variable never resolved.
      placeholderIgnored: isUnresolvedPlaceholder(platformValue) ? platformValue : undefined
    };
  };

  const noProxyFromPlatform = normalizeNoProxy(proxyConfig.noProxy);
  const noProxyFromEnv = normalizeNoProxy(
    config.NO_PROXY || process.env.NO_PROXY || process.env.no_proxy
  );
  const noProxy =
    noProxyFromPlatform.length > 0
      ? { value: noProxyFromPlatform, source: 'platform' }
      : noProxyFromEnv.length > 0
        ? { value: noProxyFromEnv, source: 'environment' }
        : { value: [], source: 'default' };

  return {
    enabled: {
      // Historically absent means enabled, so an operator who only sets
      // HTTP_PROXY in the environment still gets a proxy.
      value: proxyConfig.enabled !== false,
      source: typeof proxyConfig.enabled === 'boolean' ? 'platform' : 'default'
    },
    http: urlField(
      proxyConfig.http,
      config.HTTP_PROXY || process.env.HTTP_PROXY || process.env.http_proxy
    ),
    https: urlField(
      proxyConfig.https,
      config.HTTPS_PROXY || process.env.HTTPS_PROXY || process.env.https_proxy
    ),
    noProxy,
    urlPatterns: {
      value: Array.isArray(proxyConfig.urlPatterns)
        ? proxyConfig.urlPatterns.filter(p => typeof p === 'string' && p.trim())
        : [],
      source:
        Array.isArray(proxyConfig.urlPatterns) && proxyConfig.urlPatterns.length > 0
          ? 'platform'
          : 'default'
    }
  };
}

/**
 * Get proxy configuration from platform config and environment
 * @returns {Object} Proxy configuration object. `noProxy` is always an array —
 *   normalization happens here so no caller has to repeat it.
 */
export function getProxyConfig() {
  const provenance = getProxyProvenance();
  const result = {
    enabled: provenance.enabled.value,
    http: provenance.http.value,
    https: provenance.https.value,
    noProxy: provenance.noProxy.value,
    urlPatterns: provenance.urlPatterns.value
  };

  // Log proxy configuration on first access for debugging
  if (!getProxyConfig._logged) {
    if (result.http || result.https) {
      logger.info('Proxy configuration loaded', {
        component: 'HttpConfig',
        http: result.http ? redactUrlSecrets(result.http) : 'none',
        https: result.https ? redactUrlSecrets(result.https) : 'none',
        noProxy: result.noProxy.length > 0 ? result.noProxy.join(',') : 'none'
      });
    } else {
      logger.info('No proxy configured', { component: 'HttpConfig' });
    }
    getProxyConfig._logged = true;
  }

  return result;
}

/**
 * Check if a URL should bypass proxy based on NO_PROXY configuration
 *
 * Entry semantics (matching `isDomainWhitelisted` in this module):
 * - `example.com`   — exact hostname match
 * - `.example.com`  — subdomains only, not the bare domain
 * - `*.example.com` — same as `.example.com`
 *
 * CIDR ranges, `host:port` entries and the catch-all `*` are **not** supported;
 * see `docs/proxy-configuration.md`.
 *
 * @param {string} url - The URL to check
 * @param {string|Array<string>} noProxy - NO_PROXY configuration (comma-separated string or array)
 * @returns {boolean} True if proxy should be bypassed
 */
export function shouldBypassProxy(url, noProxy) {
  const noProxyList = normalizeNoProxy(noProxy);
  if (noProxyList.length === 0 || !url) return false;

  let hostname;
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch (error) {
    logger.warn('Error parsing URL for proxy bypass', {
      component: 'HttpConfig',
      operation: 'proxy-bypass',
      errorType: error?.code || error?.name
    });
    return false;
  }

  for (const entry of noProxyList) {
    // Wildcard domain (*.example.com) — subdomains only, like ssl.domainWhitelist
    if (entry.startsWith('*.')) {
      const domain = entry.slice(2);
      if (domain && hostname.endsWith('.' + domain)) return true;
    }
    // Subdomain form (.example.com) — subdomains only
    else if (entry.startsWith('.')) {
      const domain = entry.slice(1);
      if (domain && hostname.endsWith(entry)) return true;
    }
    // Exact hostname match
    else if (hostname === entry) {
      return true;
    }
  }

  return false;
}

/**
 * Compiled `urlPatterns` regexes, keyed by pattern source. `null` marks a pattern
 * that does not compile, so it is reported once instead of on every request.
 */
const proxyPatternCache = new Map();

function compileProxyPattern(pattern) {
  if (proxyPatternCache.has(pattern)) return proxyPatternCache.get(pattern);
  let regex = null;
  try {
    regex = new RegExp(pattern);
  } catch (error) {
    logger.warn('Ignoring proxy URL pattern that is not a valid regular expression', {
      component: 'HttpConfig',
      pattern,
      error: error.message
    });
  }
  proxyPatternCache.set(pattern, regex);
  return regex;
}

/**
 * The part of a URL `proxy.urlPatterns` are tested against: the URL as written,
 * cut at its first `?` or `#`, so without the query string and the fragment.
 * The query of an outbound request can carry what a user typed (a search, a
 * folder level of the iFinder browser, a filter value), and that text must not
 * decide whether the request, with the user's credentials, goes through the
 * proxy or around it.
 *
 * The rest stays exactly as written, not as a URL parser would rebuild it: a
 * parser adds a `/` to `https://api.openai.com`, and a pattern anchored at the
 * host (`openai\.com$`) would then stop matching and send the request direct.
 * A URL parser splits at the same first `?` or `#`, since neither may appear
 * unencoded before the query.
 *
 * @param {string} url
 * @returns {string}
 *
 * @example
 * proxyPatternTarget('https://ifinder.example.com/internal-api/v2/search?sPath=api.openai.com#x');
 * // 'https://ifinder.example.com/internal-api/v2/search'
 */
export function proxyPatternTarget(url) {
  const text = String(url ?? '');
  const end = text.search(/[?#]/);
  return end === -1 ? text : text.slice(0, end);
}

/**
 * Check if URL matches any of the configured URL patterns for selective proxy.
 *
 * The patterns are tested against the URL without its query string and
 * fragment ({@link proxyPatternTarget}), which can hold a user's text.
 *
 * Each pattern is compiled independently: one uncompilable entry is skipped with
 * a warning naming it, and the remaining patterns are still evaluated. Wrapping
 * the whole loop in a single try/catch (as this used to) meant a single bad entry
 * aborted evaluation, silently sending every URL direct.
 *
 * @param {string} url - The URL to check
 * @param {Array<string>} patterns - Array of regex pattern strings
 * @returns {boolean} True if URL matches any pattern
 */
export function matchesProxyPattern(url, patterns) {
  if (!patterns || patterns.length === 0) return true; // If no patterns, apply proxy to all

  const target = proxyPatternTarget(url);
  for (const pattern of patterns) {
    if (typeof pattern !== 'string') continue;
    const regex = compileProxyPattern(pattern);
    if (regex?.test(target)) return true;
  }

  return false;
}

/**
 * Decide how an outbound request to `url` is transported, without performing it.
 *
 * Single source of truth for the routing rules, so `createAgent()`, the
 * integration diagnostics and the admin proxy test all report the same decision.
 *
 * @param {string} url - Request URL
 * @param {Object} [proxyConfig] - Config to evaluate against; defaults to the live one
 * @returns {{decision: string, proxyUrl: string|undefined, reason: string}}
 *   `decision` is one of `proxied`, `disabled`, `bypassed`, `excluded`, `direct`.
 */
export function describeProxyRouting(url = '', proxyConfig = null) {
  const cfg = proxyConfig || getProxyConfig();
  const isHttps = url.startsWith('https://');
  const isHttp = url.startsWith('http://');
  const candidateProxy = isHttps ? cfg.https : isHttp ? cfg.http : undefined;

  if (!cfg.enabled) {
    return { decision: 'disabled', proxyUrl: undefined, reason: 'proxy.enabled is false' };
  }
  if (shouldBypassProxy(url, cfg.noProxy)) {
    return { decision: 'bypassed', proxyUrl: undefined, reason: 'host matches proxy.noProxy' };
  }
  if (cfg.urlPatterns?.length > 0 && !matchesProxyPattern(url, cfg.urlPatterns)) {
    return {
      decision: 'excluded',
      proxyUrl: undefined,
      reason: 'URL matches none of proxy.urlPatterns'
    };
  }
  if (candidateProxy) {
    return {
      decision: 'proxied',
      proxyUrl: candidateProxy,
      reason: isHttps ? 'proxy.https applies to this URL' : 'proxy.http applies to this URL'
    };
  }
  return {
    decision: 'direct',
    proxyUrl: undefined,
    reason: isHttps ? 'no proxy.https configured' : 'no proxy.http configured'
  };
}

/**
 * Build an agent for a direct (non-proxied) connection.
 *
 * Returns `undefined` (letting the fetch library use its default agent) when
 * no SSL bypass and no pinned DNS lookup are required, preserving prior
 * behavior. When a `lookup` is supplied it is attached to a concrete agent so
 * the connection resolves only to the caller-validated addresses (SSRF DNS
 * pinning); the lookup is intentionally never attached to proxy agents.
 *
 * @param {boolean} isHttps - Whether the request is HTTPS
 * @param {boolean} shouldIgnoreSSL - Whether to disable certificate validation
 * @param {Function|null} lookup - Optional dns.lookup-compatible function to pin DNS
 * @returns {http.Agent|https.Agent|undefined}
 */
function createDirectAgent(isHttps, shouldIgnoreSSL, lookup = null) {
  const options = {};
  // Admin opt-in only: reached solely when shouldIgnoreSSL is true, which
  // requires ssl.ignoreInvalidCertificates=true AND an explicit per-domain
  // whitelist match (see shouldIgnoreSSLForURL / isDomainWhitelisted). This is
  // pre-existing, intentional behavior consolidated here from three prior call
  // sites; it is not introduced by this change.
  if (shouldIgnoreSSL) options.rejectUnauthorized = false; // codeql[js/disabling-certificate-validation]
  if (typeof lookup === 'function') options.lookup = lookup;

  if (Object.keys(options).length === 0 && !isHttps) {
    return undefined; // nothing to customize for plain HTTP -> default agent
  }
  if (Object.keys(options).length === 0) {
    return undefined; // plain HTTPS with default settings -> default agent
  }
  return isHttps ? new https.Agent(options) : new http.Agent(options);
}

/**
 * Direct agent for a URL, resolving hostnames through the DNS guard.
 *
 * Without a caller-supplied lookup the agent is shared per (protocol, SSL
 * bypass) so every outbound connection goes through `guardedLookup` (see
 * dnsGuard.js): one getaddrinfo per hostname at a time, a bounded wait and a
 * short negative cache, so an unreachable model endpoint cannot stall other
 * requests by occupying the threadpool's DNS slots. A caller-supplied lookup
 * (the SSRF guard's DNS pinning) is request-specific and gets its own agent.
 */
const sharedDirectAgents = new Map();
function guardedDirectAgent(isHttps, shouldIgnoreSSL, lookup = null) {
  if (typeof lookup === 'function') {
    return createDirectAgent(isHttps, shouldIgnoreSSL, lookup);
  }
  const key = `${isHttps ? 'https' : 'http'}:${shouldIgnoreSSL ? 'insecure' : 'strict'}`;
  let agent = sharedDirectAgents.get(key);
  if (!agent) {
    agent = createDirectAgent(isHttps, shouldIgnoreSSL, guardedLookup);
    sharedDirectAgents.set(key, agent);
  }
  return agent;
}

/** The fixed operation label of the agent factory's log lines. */
const AGENT_OPERATION = 'outbound-agent';

/**
 * Create HTTP/HTTPS agent with global SSL and proxy configuration
 * @param {string} url - Request URL (used to determine protocol and proxy bypass)
 * @param {boolean} [forceIgnoreSSL] - Force ignore SSL (overrides global setting)
 * @param {Function} [lookup] - Optional dns.lookup-compatible function to pin DNS resolution
 *   for direct connections (used by the SSRF guard). Ignored for proxied requests.
 * @param {Object} [proxyConfigOverride] - Evaluate against this proxy config instead of the
 *   live one. Used by the admin proxy test so an unsaved draft can be probed through the
 *   very same agent construction real traffic uses, rather than a copy that can drift.
 * @returns {http.Agent|https.Agent|HttpProxyAgent|HttpsProxyAgent|undefined} Agent with appropriate configuration
 */
export function createAgent(
  url = '',
  forceIgnoreSSL = null,
  lookup = null,
  proxyConfigOverride = null
) {
  // Always call getSSLConfig() to ensure configuration is loaded
  const sslConfig = getSSLConfig();
  const proxyConfig = proxyConfigOverride || getProxyConfig();

  const isHttps = url.startsWith('https://');

  // Determine if SSL should be ignored for this specific URL
  let shouldIgnoreSSL;
  if (forceIgnoreSSL !== null) {
    shouldIgnoreSSL = forceIgnoreSSL;
  } else {
    shouldIgnoreSSL = shouldIgnoreSSLForURL(url, sslConfig);
  }

  // One routing decision, shared with the diagnostics and the admin proxy test
  // so all three can never disagree about how a URL is transported.
  const routing = describeProxyRouting(url, proxyConfig);

  if (routing.decision === 'bypassed') {
    logger.info('Bypassing proxy for URL', {
      component: 'HttpConfig',
      operation: AGENT_OPERATION,
      host: hostForLog(url)
    });
    // Direct connection: apply SSL bypass and/or DNS pinning as needed.
    return guardedDirectAgent(isHttps, shouldIgnoreSSL, lookup);
  }

  if (routing.decision === 'excluded') {
    logger.info('URL does not match proxy patterns', {
      component: 'HttpConfig',
      operation: AGENT_OPERATION,
      host: hostForLog(url)
    });
    // Direct connection: apply SSL bypass and/or DNS pinning as needed.
    return guardedDirectAgent(isHttps, shouldIgnoreSSL, lookup);
  }

  // Apply proxy configuration
  if (routing.decision === 'proxied') {
    const proxyUrl = routing.proxyUrl;
    logger.info('Using proxy for URL', {
      component: 'HttpConfig',
      operation: AGENT_OPERATION,
      proxyUrl: redactUrlSecrets(proxyUrl),
      host: hostForLog(url)
    });
    if (shouldIgnoreSSL) {
      logger.info('SSL certificate verification disabled for proxied request', {
        component: 'HttpConfig'
      });
    }

    try {
      const agentOptions = shouldIgnoreSSL ? { rejectUnauthorized: false } : {};

      if (isHttps) {
        // TlsForwardingHttpsProxyAgent ensures rejectUnauthorized propagates to the
        // destination TLS handshake, not just the proxy connection.
        return new TlsForwardingHttpsProxyAgent(proxyUrl, agentOptions);
      } else {
        return new HttpProxyAgent(proxyUrl, agentOptions);
      }
    } catch (error) {
      logger.error('Failed to create proxy agent', { component: 'HttpConfig', error });
    }
  }

  // No proxy path: optionally bypass SSL and/or pin DNS via a direct agent.
  if (isHttps && shouldIgnoreSSL) {
    logger.info('SSL certificate verification disabled for direct HTTPS request', {
      component: 'HttpConfig',
      operation: AGENT_OPERATION,
      host: hostForLog(url)
    });
  } else if (isHttps && typeof lookup !== 'function') {
    // No agent applied. If the request later fails with a TLS error, the operator can
    // look at the preceding shouldIgnoreSSLForURL log to see why bypass was skipped.
    logger.debug('No SSL bypass agent applied for HTTPS request', {
      component: 'HttpConfig',
      operation: AGENT_OPERATION,
      host: hostForLog(url),
      proxyConfigured: Boolean(proxyConfig.https)
    });
  }
  return guardedDirectAgent(isHttps, shouldIgnoreSSL, lookup);
}

/**
 * An agent for `url` like `createAgent` builds (proxy routing, the SSL
 * whitelist bypass, the DNS guard), that also presents caller-supplied TLS
 * material to the destination: a private root CA (`ca`) and a client
 * certificate and key for mutual TLS (`cert`, `key`).
 *
 * The agent is always a new one, so the material never reaches the shared
 * agents other outbound calls use. Without TLS material this is `createAgent(url)`.
 *
 * @param {string} url - The destination URL.
 * @param {{ca?: Buffer|string, cert?: Buffer|string, key?: Buffer|string}} [tlsOptions] -
 *   TLS material for the destination. Missing entries are left out.
 * @returns {http.Agent|https.Agent|HttpProxyAgent|HttpsProxyAgent|undefined}
 *
 * @example
 * createAgentWithTls('https://collector.internal:4318/v1/traces', { ca, cert, key });
 */
export function createAgentWithTls(url = '', tlsOptions = {}) {
  const material = Object.fromEntries(
    Object.entries(tlsOptions || {}).filter(([, value]) => value != null)
  );
  const isHttps = url.startsWith('https://');
  if (!isHttps || Object.keys(material).length === 0) return createAgent(url);

  // Bypass only for a whitelisted host, exactly as createAgent decides it.
  const bypass = getTlsBypassOptions(url);
  const routing = describeProxyRouting(url, getProxyConfig());
  if (routing.decision === 'proxied') {
    return new TlsForwardingHttpsProxyAgent(routing.proxyUrl, bypass, material);
  }
  return new https.Agent({ keepAlive: true, ...material, ...bypass, lookup: guardedLookup });
}

/**
 * A `dns.lookup`-compatible function that fails when a resolved address is
 * one the caller refuses.
 *
 * @param {Function} inner - The lookup to wrap.
 * @param {(address: string, family: number) => string|null} refuseAddress -
 *   Answers a reason to refuse an address, or null.
 * @returns {Function}
 */
export function refusingLookup(inner, refuseAddress) {
  return (hostname, options, callback) => {
    const done = typeof options === 'function' ? options : callback;
    const lookupOptions = typeof options === 'function' ? {} : options;
    return inner(hostname, lookupOptions, (error, address, family) => {
      if (error) return done(error);
      const found = Array.isArray(address) ? address : [{ address, family }];
      for (const entry of found) {
        const reason = refuseAddress(entry.address, entry.family);
        if (reason) {
          return done(
            Object.assign(new Error(`${reason} (${hostname})`), { code: 'ERR_ADDRESS_REFUSED' })
          );
        }
      }
      return done(null, address, family);
    });
  };
}

/**
 * A keep-alive agent for one endpoint that the caller owns and may destroy,
 * built with the routing and TLS rules of `createAgent`: the proxy
 * configuration (`describeProxyRouting`), the SSL whitelist bypass
 * (`getTlsBypassOptions`, host-whitelist-only) and the DNS guard.
 *
 * For a client library that keeps its own connection pool and destroys its
 * agent when it is closed (the AWS SDK does). Handing such a library the
 * shared agents of `createAgent` would end every other outbound call with it,
 * and those have no keep-alive.
 *
 * `platformConfig` makes the decision independent of the configuration cache:
 * the storage bootstrap runs before the cache exists, and reading the cache
 * there would silently skip the whitelist and the proxy for exactly the
 * private-CA endpoints the whitelist is for.
 *
 * @param {string} url - The endpoint (`http://` or `https://`).
 * @param {Object} [options]
 * @param {boolean} [options.keepAlive=true]
 * @param {number} [options.maxSockets] - Connections kept to the endpoint.
 * @param {Object} [options.platformConfig] - Read `ssl` and `proxy` from this
 *   platform configuration (placeholders resolved) instead of the cache.
 * @param {(address: string, family: number) => string|null} [options.refuseAddress] -
 *   Called with every address the endpoint's name resolves to; a returned
 *   reason fails the connection with `ERR_ADDRESS_REFUSED`. Applies to a
 *   direct connection; through a proxy the proxy resolves the name.
 * @returns {{agent: http.Agent|https.Agent, routing: {decision: string, reason: string}, tlsBypass: boolean}}
 *   The agent, how the endpoint is reached, and whether certificate
 *   verification is skipped for it. `routing` never holds the proxy URL.
 *
 * @example
 * const { agent } = createDedicatedAgent('https://s3.internal:7070', {
 *   maxSockets: 32,
 *   platformConfig: rawPlatform
 * });
 */
export function createDedicatedAgent(
  url,
  { keepAlive = true, maxSockets, platformConfig = null, refuseAddress = null } = {}
) {
  const isHttps = String(url).startsWith('https://');
  const sslConfig = platformConfig ? readSSLConfig(platformConfig) : getSSLConfig();
  // Bypass only for a whitelisted host, exactly as createAgent decides it.
  const bypass = isHttps ? getTlsBypassOptions(url, sslConfig) : {};
  let proxyConfig;
  if (platformConfig) {
    const provenance = getProxyProvenance(platformConfig);
    proxyConfig = {
      enabled: provenance.enabled.value,
      http: provenance.http.value,
      https: provenance.https.value,
      noProxy: provenance.noProxy.value,
      urlPatterns: provenance.urlPatterns.value
    };
  } else {
    proxyConfig = getProxyConfig();
  }
  const routing = describeProxyRouting(url, proxyConfig);
  const pool = {
    keepAlive,
    ...(Number.isInteger(maxSockets) && maxSockets > 0 ? { maxSockets } : {})
  };
  let agent;
  if (routing.decision === 'proxied') {
    agent = isHttps
      ? // The certificate exception is for the endpoint only, never for the
        // TLS connection to the proxy itself.
        new TlsForwardingHttpsProxyAgent(routing.proxyUrl, pool, bypass)
      : new HttpProxyAgent(routing.proxyUrl, pool);
  } else {
    const lookup =
      typeof refuseAddress === 'function'
        ? refusingLookup(guardedLookup, refuseAddress)
        : guardedLookup;
    const options = { ...pool, ...bypass, lookup };
    agent = isHttps ? new https.Agent(options) : new http.Agent(options);
  }
  return {
    agent,
    routing: { decision: routing.decision, reason: routing.reason },
    tlsBypass: bypass.rejectUnauthorized === false
  };
}

/**
 * Enhance fetch options with SSL and proxy configuration
 * @param {Object} options - Existing fetch options
 * @param {string} url - Request URL
 * @param {boolean} [forceIgnoreSSL] - Force ignore SSL (overrides global setting)
 * @param {Function} [lookup] - Optional dns.lookup-compatible function to pin DNS resolution
 * @returns {Object} Enhanced fetch options
 */
export function enhanceFetchOptions(
  options = {},
  url = '',
  forceIgnoreSSL = null,
  lookup = null,
  proxyConfigOverride = null
) {
  const enhancedOptions = { ...options };

  // Only add agent if not already specified
  if (!enhancedOptions.agent) {
    const agent = createAgent(url, forceIgnoreSSL, lookup, proxyConfigOverride);
    if (agent) {
      enhancedOptions.agent = agent;
    }
  }

  return enhancedOptions;
}

// `redactUrlSecrets` lives in the dependency-free `secretNames.js` so the
// env-override log (which runs while the config cache loads) can use it too;
// it is re-exported here for the existing callers.
export { redactUrlSecrets };

/**
 * Fetch wrapper that automatically applies proxy and SSL configuration.
 * Uses node-fetch (not native fetch) to support the agent option required
 * by http-proxy-agent/https-proxy-agent.
 *
 * All outbound HTTP calls in the server should use this function.
 *
 * @param {string} url - The URL to fetch
 * @param {Object} [options] - Standard fetch options (method, headers, body, signal, etc.).
 *   A `lookup` property (dns.lookup-compatible) is extracted to pin DNS resolution for
 *   direct connections, and a `proxyConfig` property is extracted to route this one call
 *   by a config other than the live one, and an `onConnect` function is called once the
 *   request has a connected socket (see {@link trackConnection}), and a `dependency` string
 *   names the kind of dependency for the outbound metrics (`llm`, `ifinder`, `idp`, …;
 *   `other` by default); none of these is forwarded to the underlying fetch. A `timeout`
 *   (milliseconds) becomes a deadline on the signal, combined with the caller's `signal`
 *   ({@link withDeadline}): when it runs out the call rejects with a `TimeoutError`
 *   (`code: 'ETIMEDOUT'`); when the caller's signal fires, with node-fetch's `AbortError`.
 * @param {boolean} [forceIgnoreSSL] - Force ignore SSL (overrides global setting)
 * @returns {Promise<Response>} node-fetch Response
 */
export function httpFetch(url, options = {}, forceIgnoreSSL = null) {
  // An admin's action test shows the requests it sent (#2974); outside a
  // recording this is one lookup.
  return withOutboundRecording(url, options, () => sendHttpFetch(url, options, forceIgnoreSSL));
}

/**
 * Refuse a URL whose scheme is not http(s). Admin-configured URLs are trusted
 * but must use http(s). The error names the URL (secrets redacted): a bad
 * scheme usually means a model or tool has no valid endpoint URL and its id
 * or an unresolved placeholder leaked through as the URL (e.g. "ministral"),
 * which the bare scheme alone does not reveal.
 *
 * @param {unknown} url
 * @throws {Error} for a string URL with another scheme
 */
function assertHttpScheme(url) {
  if (!url || typeof url !== 'string') return;
  const scheme = url.split(':')[0].toLowerCase();
  if (scheme === 'http' || scheme === 'https') return;
  throw new Error(
    `Unsupported URL scheme "${scheme}" (expected http or https) for URL: ${redactUrlSecrets(url)}`
  );
}

/**
 * The error of a request whose signal fired before it started: shaped like
 * node-fetch's `AbortError` (`name: 'AbortError'`, `type: 'aborted'`), the
 * error node-fetch rejects with when the signal fires later, so callers
 * classify both alike. Built here rather than imported, so a test that mocks
 * `node-fetch` with its default export only still loads this module.
 *
 * @returns {Error}
 */
function abortedBeforeStart() {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  error.type = 'aborted';
  return error;
}

/** {@link httpFetch} without the recording. */
async function sendHttpFetch(url, options = {}, forceIgnoreSSL = null) {
  assertHttpScheme(url);
  // `lookup` and `proxyConfig` are not node-fetch options; pull them out and apply
  // them to the agent. `lookup` is used by the workflow SSRF guard to pin
  // connections to validated IPs; `proxyConfig` lets the admin proxy test probe an
  // unsaved draft through this same path instead of a bespoke fetch of its own.
  // `onConnect` is not a node-fetch option either: it is called once the
  // request has a connected socket (see trackConnection).
  const {
    lookup = null,
    proxyConfig = null,
    onConnect = null,
    dependency = 'other',
    timeout = undefined,
    ...callerOptions
  } = options;
  // A caller that has gone already (the client left, its deadline ran out
  // while the request waited in a throttle queue) sends nothing. node-fetch
  // would answer such a request with an AbortError too, but for a request with
  // a body it also destroys the body stream with that error, and nobody
  // listens for it there: an uncaught exception that ends the process. No
  // request goes out, so no outbound metric is recorded, as for any request
  // the caller stopped.
  if (callerOptions.signal?.aborted) throw abortedBeforeStart();
  // node-fetch 3 ignores `timeout`: it becomes a deadline on the signal here,
  // combined with the caller's own signal (see withDeadline).
  const { signal, deadline } = withDeadline(callerOptions.signal, timeout);
  const fetchOptions = signal ? { ...callerOptions, signal } : callerOptions;
  const enhanced = enhanceFetchOptions(fetchOptions, url, forceIgnoreSSL, lookup, proxyConfig);
  if (typeof onConnect === 'function') {
    enhanced.agent = trackConnection(enhanced.agent, url, onConnect);
  }
  // `ihub.outbound.request.duration` / `ihub.dependency.up` per dependency
  // kind, until the response headers (the body is read by the caller).
  const startedAt = performance.now();
  try {
    const response = await nodeFetch(url, enhanced);
    recordOutboundRequest({
      kind: dependency,
      seconds: (performance.now() - startedAt) / 1000,
      status: response.status
    });
    return response;
  } catch (error) {
    throw outboundFailure(error, {
      url,
      dependency,
      seconds: (performance.now() - startedAt) / 1000,
      timeout,
      signal,
      deadline,
      callerSignal: callerOptions.signal
    });
  }
}

/**
 * Record a failed outbound request and return the error to throw.
 *
 * node-fetch rejects with its own AbortError whatever aborted the signal. A
 * deadline (our own `timeout`, an `AbortSignal.timeout()` of the caller, a
 * caller's timer) leaves a TimeoutError as the reason: that is the hung
 * dependency the metric is for and is recorded as `timeout`. The caller
 * stopping is not recorded.
 *
 * @param {unknown} error - What node-fetch rejected with.
 * @param {Object} context
 * @param {string} context.url
 * @param {string} context.dependency - The `kind` of the outbound metrics.
 * @param {number} context.seconds - How long the request ran.
 * @param {unknown} context.timeout - The `timeout` option.
 * @param {AbortSignal|undefined} context.signal - The signal the request ran with.
 * @param {AbortSignal|null} context.deadline - Our own deadline, if any.
 * @param {AbortSignal|undefined} context.callerSignal - The caller's signal.
 * @returns {unknown} a `TimeoutError` when our own deadline ran out, else the
 *   error with a message that names the host only
 */
function outboundFailure(
  error,
  { url, dependency, seconds, timeout, signal, deadline, callerSignal }
) {
  const aborted = isAbortedRequest(error);
  if (!aborted || isTimeoutReason(signal?.reason)) {
    const { type, tls } = aborted ? { type: 'timeout', tls: false } : networkErrorClass(error);
    recordOutboundRequest({ kind: dependency, seconds, errorType: type, tls });
  }
  // Our own deadline ran out, not the caller's signal: a timeout, not an abort.
  if (aborted && deadline?.aborted && !callerSignal?.aborted) {
    return deadlineError(url, timeout, error);
  }
  return withHostOnlyMessage(error, url);
}

/** The longest delay a Node.js timer takes; a longer one fires after 1 ms. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * The delay of a deadline of `timeout` milliseconds, as a timer can run it:
 * `null` (no deadline) for anything but a positive finite number, and at most
 * {@link MAX_TIMER_MS}. A longer delay would overflow the timer, which then
 * fires after 1 ms (Node prints a `TimeoutOverflowWarning`): a timeout meant
 * as "practically never" would cut off every request at once.
 *
 * @param {unknown} timeout - Milliseconds.
 * @returns {number|null}
 *
 * @example
 * deadlineMsOf(30000);         // 30000
 * deadlineMsOf(0);             // null
 * deadlineMsOf(3_000_000_000); // 2147483647
 */
export function deadlineMsOf(timeout) {
  const ms = Number(timeout);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.min(Math.ceil(ms), MAX_TIMER_MS);
}

/**
 * The signal a request with a `timeout` option runs with: a deadline of
 * `timeout` milliseconds (`AbortSignal.timeout`, at most {@link MAX_TIMER_MS}),
 * combined with the caller's signal when there is one (`AbortSignal.any`).
 * node-fetch 3 ignores the `timeout` option node-fetch 2 had, so without this
 * a hung server is never cut off. As with node-fetch 2, the deadline covers
 * the whole request, reading the body included.
 *
 * @param {AbortSignal|undefined} callerSignal
 * @param {unknown} timeout - Milliseconds; anything but a positive finite number means none.
 * @returns {{signal: AbortSignal|undefined, deadline: AbortSignal|null}}
 *
 * @example
 * const { signal } = withDeadline(req.signal, 30000); // aborts after 30 s or when req.signal does
 */
export function withDeadline(callerSignal, timeout) {
  const ms = deadlineMsOf(timeout);
  if (ms === null) return { signal: callerSignal, deadline: null };
  const deadline = AbortSignal.timeout(ms);
  return { signal: callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline, deadline };
}

/**
 * The error of a request whose `timeout` ran out: a `TimeoutError` (code
 * `ETIMEDOUT`, type `request-timeout`) that names the host and the deadline
 * only, so callers and `networkErrorClass` read it as a timeout and not as a
 * caller who left.
 *
 * @param {string} url
 * @param {number} timeout - Milliseconds.
 * @param {unknown} cause - node-fetch's `AbortError`.
 * @returns {Error}
 */
function deadlineError(url, timeout, cause) {
  const error = new Error(
    `request to ${hostForLog(url)} timed out after ${deadlineMsOf(timeout)} ms`,
    { cause }
  );
  error.name = 'TimeoutError';
  error.code = 'ETIMEDOUT';
  error.type = 'request-timeout';
  return error;
}

/**
 * Wrap an agent so `onConnect` is called once the request it carries has a
 * connected socket: after TCP connect (and the TLS handshake for HTTPS) on a
 * new socket, at once on a reused keep-alive socket, and once the proxy has
 * handed over its tunnel for a proxied request. This is what lets a caller
 * bound "can the endpoint be reached" without also bounding the time the
 * endpoint takes to send its response headers, which for a provider that
 * withholds them until its first token (Google) is generation time.
 *
 * The wrapper is a per-request object that inherits from the real agent and
 * hands `addRequest` on to it, so the shared agent itself is never modified
 * and keeps its socket pool.
 *
 * @param {http.Agent|Function|undefined} agent - agent from enhanceFetchOptions
 *   (undefined means Node's global agent; node-fetch also accepts a function)
 * @param {string} url - request URL, for the protocol's global agent
 * @param {Function} onConnect - called at most once, with no arguments
 * @returns {http.Agent|Function} agent to hand to node-fetch
 */
export function trackConnection(agent, url, onConnect) {
  if (typeof agent === 'function') {
    return parsedUrl => trackConnection(agent(parsedUrl), url, onConnect);
  }
  const base = agent || (String(url).startsWith('https:') ? https.globalAgent : http.globalAgent);
  let called = false;
  const connected = () => {
    if (called) return;
    called = true;
    onConnect();
  };
  const tracked = Object.create(base);
  tracked.addRequest = (req, requestOptions) => {
    req.once('socket', socket => {
      if (!socket.connecting) {
        connected();
        return;
      }
      socket.once(socket.encrypted ? 'secureConnect' : 'connect', connected);
    });
    return base.addRequest(req, requestOptions);
  };
  return tracked;
}
