// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import jwt from 'jsonwebtoken';
import { httpFetch } from '../utils/httpConfig.js';
import * as jose from 'jose';
import config from '../config.js';
import configCache from '../configCache.js';
import { enhanceUserGroups } from '../utils/authorization.js';
import { validateAndPersistExternalUser } from '../utils/userManager.js';
import { getLdapProviderByName, lookupLdapGroupsForUser } from './ldapAuth.js';
import logger from '../utils/logger.js';
import { userLogFields } from '../telemetry/identity.js';
import { checkProxyTrust, reportIgnoredProxyHeaders } from '../utils/proxyAuthTrust.js';

import { ServiceError } from '../utils/ServiceError.js';
import { recordAuthEvent } from '../telemetry/metrics.js';
// JWKS documents are cached per provider URL, but only for a bounded TTL. The
// previous cache never expired, so once an IdP rotated its signing keys every
// token signed with the new key failed verification until the process was
// restarted. `httpFetch` is deliberately kept instead of a library with its own
// HTTP stack (e.g. `jwks-rsa`) so the platform's proxy and TLS settings still
// apply to the JWKS request.
const JWKS_CACHE_TTL_MS = 10 * 60 * 60 * 1000; // 10 hours
// Floor between forced refreshes, so a stream of tokens carrying unknown `kid`
// values cannot turn into a stream of outbound requests to the IdP.
const JWKS_REFRESH_MIN_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

const jwksCache = new Map();
// One in-flight request per URL. The throttle below is checked before the fetch
// is awaited, so without this a burst of concurrent requests arriving after the
// TTL expires would each start their own outbound call.
const inFlightFetches = new Map();

// Proxy auth runs on every request. An uncached LDAP lookup per request would
// hammer the directory server, so cache the resolved group list per user with
// a bounded TTL. Keyed by `<providerName>::<userId>` so switching the
// configured provider (or user impersonation across sessions) doesn't reuse a
// stale entry.
const ldapGroupsCache = new Map();
const ldapGroupsInFlight = new Map();
const DEFAULT_LDAP_GROUPS_TTL_MS = 10 * 60 * 1000; // 10 minutes
// Hard cap on cached users per process. Without this, a long-running server
// with churn in the proxy-authenticated user set would accumulate one entry
// per distinct user for the process lifetime. Map preserves insertion order,
// so evicting `keys().next()` drops the least-recently-refreshed entry.
const LDAP_GROUPS_CACHE_MAX_ENTRIES = 5000;
// Cooldown between LDAP lookups for the same user after a failure. Without it,
// every request during a directory outage opens its own LDAP timeout, piling
// latency on top of the outage and load on the recovering server.
const LDAP_GROUPS_FAILURE_COOLDOWN_MS = 30 * 1000;
// Absolute cap on how long a pre-outage group set is trusted while LDAP is
// unavailable. Without it, repeated failures keep re-serving the same snapshot
// forever, so a group revoked at the directory (e.g. offboarded employee)
// stays effective as long as the outage lasts. Header/JWT-only groups take
// over past this age.
const LDAP_GROUPS_MAX_STALE_MS = 60 * 60 * 1000; // 1 hour

function getLdapGroupsCacheKey(providerName, userId) {
  return `${providerName}::${userId}`;
}

function storeLdapGroupsCacheEntry(cacheKey, entry) {
  // Delete + re-set refreshes insertion order, so recently-used entries
  // survive when the cap kicks in.
  ldapGroupsCache.delete(cacheKey);
  ldapGroupsCache.set(cacheKey, entry);
  while (ldapGroupsCache.size > LDAP_GROUPS_CACHE_MAX_ENTRIES) {
    const oldest = ldapGroupsCache.keys().next().value;
    if (oldest === undefined) break;
    ldapGroupsCache.delete(oldest);
  }
}

async function fetchLdapGroupsForProxyUser(providerName, userId) {
  const ldapProvider = getLdapProviderByName(providerName);

  if (!ldapProvider) {
    logger.error('Proxy Auth: ldapGroupLookupProvider references non-existent LDAP provider', {
      component: 'ProxyAuth',
      ldapGroupLookupProvider: providerName
    });
    return [];
  }

  if (!ldapProvider.adminDn || !ldapProvider.adminPasswordRef) {
    logger.error(
      'Proxy Auth: LDAP provider for group lookup is missing adminDn or adminPasswordRef',
      {
        component: 'ProxyAuth',
        ldapProvider: providerName
      }
    );
    return [];
  }

  return await lookupLdapGroupsForUser(userId, ldapProvider);
}

/**
 * Resolve a proxy user's LDAP groups through the per-user cache.
 *
 * `ttlMs` of 0 disables caching entirely: no entry is written, and no entry
 * left over from a positive TTL is served — not as a fresh hit, not during a
 * failure cooldown and not as a stale fallback after a failed lookup.
 *
 * @param {string} providerName - Name of the `ldapAuth.providers` entry to query
 * @param {string} userId - User identifier taken from the proxy header or JWT
 * @param {number} ttlMs - Cache TTL in milliseconds, 0 to disable caching
 * @returns {Promise<string[]>} LDAP group names, empty when none apply
 */
async function getLdapGroupsForProxyUser(providerName, userId, ttlMs) {
  const cacheKey = getLdapGroupsCacheKey(providerName, userId);
  const cachingEnabled = ttlMs > 0;
  if (!cachingEnabled) {
    // The TTL may have been lowered to 0 at runtime. Drop whatever an earlier
    // lookup cached so none of the branches below can hand it back.
    ldapGroupsCache.delete(cacheKey);
  }

  const now = Date.now();
  const entry = ldapGroupsCache.get(cacheKey);
  if (entry) {
    if (entry.fetchedAt !== undefined && now - entry.fetchedAt < ttlMs) {
      return entry.groups;
    }
    if (entry.failedAt !== undefined && now - entry.failedAt < LDAP_GROUPS_FAILURE_COOLDOWN_MS) {
      // Recent failure: skip the LDAP round-trip. Serve the pre-outage groups
      // only if they are within the max-stale window; past it, fall back to
      // header/JWT groups only so a revoked permission does not remain
      // effective for the entire duration of a long outage.
      if (entry.fetchedAt !== undefined && now - entry.fetchedAt < LDAP_GROUPS_MAX_STALE_MS) {
        return entry.groups;
      }
      return [];
    }
  }

  let pending = ldapGroupsInFlight.get(cacheKey);
  if (!pending) {
    pending = (async () => {
      try {
        const groups = await fetchLdapGroupsForProxyUser(providerName, userId);
        if (cachingEnabled) {
          storeLdapGroupsCacheEntry(cacheKey, { groups, fetchedAt: Date.now() });
        } else {
          // A lookup started under a positive TTL may have stored an entry
          // while this one was in flight.
          ldapGroupsCache.delete(cacheKey);
        }
        return { groups, stale: false };
      } catch (error) {
        // Fall back to the stale copy, if any, instead of locking a user out
        // while the directory is briefly unreachable.
        logger.error(
          'Proxy Auth: LDAP group lookup failed, continuing with header/JWT groups only',
          {
            component: 'ProxyAuth',
            ...userLogFields(userId),
            ldapGroupLookupProvider: providerName,
            error
          }
        );
        // Preserve the *original* successful `fetchedAt` (if any) instead of
        // dropping it or resetting it to the failure time. That anchor lets the
        // max-stale check bound how long a group set survives across repeated
        // failures — otherwise the failure branch would keep re-serving a snapshot
        // from an old success forever.
        const priorFetchedAt = entry?.fetchedAt;
        const withinMaxStale =
          priorFetchedAt !== undefined && Date.now() - priorFetchedAt < LDAP_GROUPS_MAX_STALE_MS;
        const staleGroups = withinMaxStale ? (entry?.groups ?? []) : [];
        if (cachingEnabled) {
          // Record the failure so the next request within the cooldown skips
          // another LDAP call. Even when the failure is because of pure
          // misconfiguration (bad DN, missing password) the cooldown is fine —
          // the operator has to change config to fix it either way.
          storeLdapGroupsCacheEntry(cacheKey, {
            groups: staleGroups,
            fetchedAt: priorFetchedAt,
            failedAt: Date.now()
          });
        }
        return { groups: staleGroups, stale: true };
      } finally {
        ldapGroupsInFlight.delete(cacheKey);
      }
    })();
    ldapGroupsInFlight.set(cacheKey, pending);
  }

  const { groups, stale } = await pending;
  // A caller running with caching disabled can join a lookup that started
  // under a positive TTL and fell back to its cached snapshot; it must not use
  // that snapshot.
  return stale && !cachingEnabled ? [] : groups;
}

async function requestJwks(jwkUrl, previous) {
  const attemptedAt = Date.now();
  try {
    const res = await httpFetch(jwkUrl, { dependency: 'idp' });
    if (!res.ok) throw new Error(`Failed to load JWKs: ${res.status}`);
    const jwks = await res.json();
    jwksCache.set(jwkUrl, { jwks, fetchedAt: attemptedAt, lastAttemptAt: attemptedAt });
    return jwks;
  } catch (error) {
    logger.error('Error fetching JWKs', { component: 'ProxyAuth', error });
    // Record the attempt whatever the outcome, so an unreachable endpoint is
    // retried on a fixed interval instead of on every request. This has to
    // happen on a cold start too, where there is no stale document to carry
    // over — otherwise an outage at startup turns into one outbound call per
    // login attempt.
    jwksCache.set(jwkUrl, {
      jwks: previous?.jwks ?? null,
      fetchedAt: previous?.fetchedAt ?? 0,
      lastAttemptAt: attemptedAt
    });
    return null;
  }
}

function fetchJwks(jwkUrl, previous) {
  const inFlight = inFlightFetches.get(jwkUrl);
  if (inFlight) return inFlight;

  const pending = requestJwks(jwkUrl, previous).finally(() => inFlightFetches.delete(jwkUrl));
  inFlightFetches.set(jwkUrl, pending);
  return pending;
}

async function getJwks(jwkUrl, { forceRefresh = false } = {}) {
  const entry = jwksCache.get(jwkUrl);
  if (entry) {
    const now = Date.now();
    const fresh = now - entry.fetchedAt < JWKS_CACHE_TTL_MS;
    const throttled = now - entry.lastAttemptAt < JWKS_REFRESH_MIN_INTERVAL_MS;
    if ((fresh && !forceRefresh) || throttled) return entry.jwks;
  }

  // Fall back to the stale copy if the refresh fails, rather than locking every
  // user out while the IdP's JWKS endpoint is briefly unreachable.
  const jwks = await fetchJwks(jwkUrl, entry);
  return jwks || entry?.jwks || null;
}

function findSigningKey(jwks, kid) {
  if (!jwks?.keys?.length) return null;
  return (kid ? jwks.keys.find(k => k.kid === kid) : jwks.keys[0]) || null;
}

async function verifyJwt(token, provider) {
  try {
    const decoded = jwt.decode(token, { complete: true });
    const kid = decoded?.header?.kid;

    let jwks = await getJwks(provider.jwkUrl);
    let jwk = findSigningKey(jwks, kid);

    // An unknown `kid` normally means the IdP rotated keys since the last fetch;
    // refresh once before giving up instead of waiting out the full TTL.
    if (!jwk && kid) {
      jwks = await getJwks(provider.jwkUrl, { forceRefresh: true });
      jwk = findSigningKey(jwks, kid);
    }
    if (!jwk) throw new Error('Key not found');

    // Use jose to import the JWK and verify the JWT
    const publicKey = await jose.importJWK(jwk, 'RS256');
    const { payload } = await jose.jwtVerify(token, publicKey, {
      issuer: provider.issuer,
      audience: provider.audience
    });

    return payload;
  } catch (error) {
    logger.error('JWT verification failed', { component: 'ProxyAuth', error });
    return null;
  }
}

export async function proxyAuth(req, res, next) {
  const platform = configCache.getPlatform() || {};
  const proxyCfg = {
    enabled:
      (config.PROXY_AUTH_ENABLED ?? '').toLowerCase() === 'true' || platform?.proxyAuth?.enabled,
    userHeader:
      config.PROXY_AUTH_USER_HEADER || platform?.proxyAuth?.userHeader || 'x-forwarded-user',
    groupsHeader: config.PROXY_AUTH_GROUPS_HEADER || platform?.proxyAuth?.groupsHeader,
    jwtProviders: platform?.proxyAuth?.jwtProviders || [],
    ldapGroupLookupProvider: platform?.proxyAuth?.ldapGroupLookupProvider,
    ldapGroupLookupCacheTtlSeconds: platform?.proxyAuth?.ldapGroupLookupCacheTtlSeconds
  };

  if (!proxyCfg.enabled) {
    // Even if proxy auth is disabled, check for invalid JWT tokens from other auth modes
    const currentAuthMode = platform.auth?.mode || 'anonymous';
    const authHeader = req.headers.authorization;

    if (authHeader && authHeader.startsWith('Bearer ') && currentAuthMode === 'anonymous') {
      // In anonymous mode, JWT tokens are generally not valid, but admin tokens should be allowed
      // Admin authentication will be handled by the adminAuth middleware
      // Only warn for non-admin routes
      if (!req.path.startsWith('/api/admin/')) {
        logger.warn('Token rejected: JWT token not valid in current auth mode', {
          component: 'ProxyAuth',
          currentAuthMode
        });
      }
      // Don't set req.user, let it continue as anonymous (admin auth will handle admin routes)
    }

    return next();
  }

  // Identity headers count only when the request came through a proxy an
  // admin trusts (proxyAuth.trustedProxies and/or the shared secret); any
  // client could set them otherwise. Signed JWTs below are verified on their own.
  const trust = checkProxyTrust(req, {
    ...platform.proxyAuth,
    userHeader: proxyCfg.userHeader,
    groupsHeader: proxyCfg.groupsHeader
  });
  const header = name => (trust.trusted ? req.headers[name.toLowerCase()] : undefined);
  if (!trust.trusted && req.headers[proxyCfg.userHeader.toLowerCase()]) {
    reportIgnoredProxyHeaders(req, trust.reason);
  }

  let userId = header(proxyCfg.userHeader);
  let groups = [];
  if (proxyCfg.groupsHeader) {
    const raw = header(proxyCfg.groupsHeader);
    if (raw)
      groups = raw
        .split(',')
        .map(g => g.trim())
        .filter(Boolean);
  }

  let tokenPayload = null;
  // A JWT header was sent; whether any provider accepted it is known only
  // after the loop (two providers may read the same header).
  let tokenPresented = false;
  for (const provider of proxyCfg.jwtProviders) {
    const hdr = (provider.header || 'authorization').toLowerCase();
    const value = req.headers[hdr];
    if (!value) continue;
    tokenPresented = true;
    let token = value;
    if (hdr === 'authorization' && token.startsWith('Bearer ')) {
      token = token.slice(7);
    }
    tokenPayload = await verifyJwt(token, provider);
    if (tokenPayload) {
      // Check if token's auth method is still enabled
      // Allow tokens from any enabled auth method, regardless of primary auth mode
      const localAuthConfig = platform.localAuth || {};
      const oidcAuthConfig = platform.oidcAuth || {};

      let authMethodEnabled = false;
      if (tokenPayload.authMode === 'local' && localAuthConfig.enabled) {
        authMethodEnabled = true;
      } else if (tokenPayload.authMode === 'oidc' && oidcAuthConfig.enabled) {
        authMethodEnabled = true;
      } else if (!tokenPayload.authMode) {
        // Legacy tokens without authMode - allow if any auth method is enabled
        authMethodEnabled = true;
      }

      if (!authMethodEnabled) {
        logger.warn('Token rejected: authentication mode is disabled', {
          component: 'ProxyAuth',
          authMode: tokenPayload.authMode
        });
        tokenPayload = null; // Invalidate token from disabled auth method
        continue;
      }

      // For OIDC tokens, also check if the provider is still enabled and available
      if (tokenPayload.authMode === 'oidc' && tokenPayload.authProvider) {
        const oidcConfig = platform.oidcAuth || {};
        const enabledProviders = oidcConfig.enabled
          ? (oidcConfig.providers || []).map(p => p.name)
          : [];

        if (!enabledProviders.includes(tokenPayload.authProvider)) {
          logger.warn('Token rejected: OIDC provider is no longer enabled', {
            component: 'ProxyAuth',
            authProvider: tokenPayload.authProvider
          });
          tokenPayload = null; // Invalidate token from disabled provider
          continue;
        }
      }

      break;
    }
  }
  // Forged, expired or wrongly signed, or from an auth method that is off.
  if (tokenPresented && !tokenPayload) recordAuthEvent('proxy', 'token_invalid');

  if (tokenPayload) {
    if (!userId) {
      userId =
        tokenPayload.preferred_username ||
        tokenPayload.upn ||
        tokenPayload.email ||
        tokenPayload.sub;
    }
    if (Array.isArray(tokenPayload.groups)) {
      groups = groups.concat(tokenPayload.groups);
    }
  }

  if (!userId) {
    req.user = null;
    return next();
  }

  if (proxyCfg.ldapGroupLookupProvider) {
    const ttlSeconds = Number.isFinite(proxyCfg.ldapGroupLookupCacheTtlSeconds)
      ? proxyCfg.ldapGroupLookupCacheTtlSeconds
      : DEFAULT_LDAP_GROUPS_TTL_MS / 1000;
    const ttlMs = Math.max(0, ttlSeconds) * 1000;
    const ldapGroups = await getLdapGroupsForProxyUser(
      proxyCfg.ldapGroupLookupProvider,
      userId,
      ttlMs
    );
    if (ldapGroups.length > 0) {
      groups = [...new Set([...groups, ...ldapGroups])];
    }
  }

  let user = {
    id: userId,
    name:
      header('x-forwarded-name') ||
      (tokenPayload &&
        (tokenPayload.name ||
          (tokenPayload.given_name && tokenPayload.family_name
            ? `${tokenPayload.given_name} ${tokenPayload.family_name}`.trim()
            : tokenPayload.given_name || tokenPayload.family_name))) ||
      userId,
    email: header('x-forwarded-email') || (tokenPayload && tokenPayload.email) || null,
    groups: [], // Will be populated by merging external and internal groups
    externalGroups: groups, // Store raw external groups for mapping and merging
    authenticated: true,
    authMethod: 'proxy'
  };

  try {
    // Validate and persist proxy user using centralized function
    user = await validateAndPersistExternalUser(user, platform);

    // Enhance user with authenticated group
    const authConfig = platform.auth || {};
    user = enhanceUserGroups(user, authConfig);
  } catch (error) {
    logger.error('Proxy user validation error', { component: 'ProxyAuth', error });
    // A user the platform refuses (disabled, unknown), not a bad token.
    recordAuthEvent('proxy', 'login_failure');
    // A 403 with the validation's own, user-friendly message; the request never goes on.
    // Passed to `next` rather than thrown: `createAuthChain` calls this middleware with its own
    // callback and never observes the returned promise, so a rejection would leave the request hanging.
    return next(new ServiceError('USER_VALIDATION_FAILED', error.message, { cause: error }));
  }

  recordAuthEvent('proxy', 'token_validated');
  req.user = user;
  next();
}
