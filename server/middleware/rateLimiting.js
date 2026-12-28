// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { recordRateLimitHit } from '../telemetry/metrics.js';
import { ClusterRateLimitStore } from '../utils/clusterRateLimitStore.js';

import { ServiceError } from '../utils/ServiceError.js';
import {
  APP_GENERATOR_DRAFT_LIMIT,
  APP_GENERATOR_DRAFT_WINDOW_MS,
  APP_GENERATOR_LIMITER,
  APP_REVISE_LIMITER,
  APP_REVISE_TURN_LIMIT,
  APP_REVISE_WINDOW_MS
} from '../../shared/appGenerator.js';
/**
 * Rate limiting middleware configuration for API protection
 * Creates configurable rate limiters based on platform configuration
 */

/**
 * Read-only endpoints below `/api/auth` that must NOT be governed by the strict
 * credential limiter.
 *
 * The auth limiter exists to slow down password guessing, so it is deliberately
 * tight: 30 requests / 15 minutes in the shipped `platform.json`, and 50 / 15
 * minutes from the code fallback below when `rateLimit.authApi` is absent
 * entirely. Applying it to the whole
 * `/api/auth` namespace also throttles endpoints that carry no credentials and
 * are polled as a matter of course:
 *
 *   - `/api/auth/status` — fetched on every SPA boot and on every 401 recovery,
 *     and commonly used as the container liveness/readiness probe.
 *   - `/api/auth/user` and `/api/auth/teams/client-config` — read-only.
 *   - `/api/auth/oidc/:provider/callback` — the SSO redirect target. One
 *     exhausted window here locks every user out of logging in.
 *   - `/api/auth/logout` and `/api/auth/oidc-logout` — must always be able to
 *     clear a session. Logging out of an OIDC deployment is a two-request flow
 *     (the POST clears iHub's cookie, the GET redirects to the provider's
 *     end_session_endpoint); throttling the second half strands the user
 *     logged out of iHub but still signed in at the provider, which is the
 *     exact failure RP-Initiated Logout exists to prevent.
 *
 * Behind two proxy hops `req.ip` resolves to the inner proxy for every caller
 * (see `trustProxy` in platform.json), so all users share a single counter and
 * a busy afternoon — or one OAuth/MCP handshake — takes the whole deployment's
 * status endpoint down for the rest of the window. These paths stay covered by
 * the public API limiter, which is generous but still bounded.
 *
 * Paths are matched mount-relative (the limiter is mounted on `/api/auth`), so
 * they hold under subpath deployments too.
 */
const READ_ONLY_AUTH_PATHS = new Set([
  '/status',
  '/user',
  '/logout',
  // Not covered by the `/oidc/` prefix rule below - that requires a slash.
  '/oidc-logout',
  '/teams/client-config'
]);

/**
 * True when the request targets a read-only/never-throttle auth endpoint.
 * Exported for tests.
 *
 * @param {import('express').Request} req - Request, as seen by middleware
 *   mounted on `/api/auth` (so `req.path` is mount-relative, e.g. `/status`).
 * @returns {boolean}
 */
export function isReadOnlyAuthRequest(req) {
  const path = req.path || '';
  // Trailing slashes are equivalent for routing; normalise before matching.
  const normalized = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  if (READ_ONLY_AUTH_PATHS.has(normalized)) return true;
  // OIDC sign-in redirect + callback: /oidc/<provider> and /oidc/<provider>/callback.
  // GET only — the POST variants (local/ldap/ntlm login) must stay throttled.
  if (req.method === 'GET' && normalized.startsWith('/oidc/')) return true;
  return false;
}

/**
 * Rate-limit key of the admin API limiter: one bucket per caller instead of
 * one per address.
 *
 * Admins behind one corporate NAT address or reverse proxy share `req.ip`, so
 * counting per address let one busy admin page (which fires many requests on
 * load) spend the budget of every other admin. The limiter therefore runs after
 * the authentication chain and counts per identity:
 *
 *   - a signed-in user (local, LDAP, OIDC, proxy, NTLM, Teams, a personal API
 *     key, or an OAuth token issued on a user's behalf) → `user:<user id>`;
 *   - an OAuth client (client_credentials) or a static API key, whose
 *     `req.user.id` is the client id → `client:<client id>`;
 *   - no signed-in user (no `req.user`, or the anonymous principal) → the
 *     client address, `ip:<address>`. IPv6 addresses are reduced to their /56
 *     subnet by `ipKeyGenerator`, as the library's default key does, so one
 *     host cannot side-step the limit by rotating through its own addresses.
 *
 * The prefixes keep the three kinds apart, so a user id that looks like an
 * address never shares a bucket with that address.
 *
 * Used through {@link userKeyOptions}: with `rateLimit.adminApi.keyBy: "ip"`
 * the library's per-address key applies instead.
 *
 * @param {import('express').Request} req - Request after authentication.
 * @returns {string} The bucket key.
 * @example
 * adminApiRateLimitKey({ user: { id: 'alice' }, ip: '10.0.0.1' }); // 'user:alice'
 * adminApiRateLimitKey({ user: null, ip: '10.0.0.1' }); // 'ip:10.0.0.1'
 */
export function adminApiRateLimitKey(req) {
  const user = req.user;
  if (user?.id && user.id !== 'anonymous') {
    return user.isOAuthClient ? `client:${user.id}` : `user:${user.id}`;
  }
  return `ip:${ipKeyGenerator(req.ip || '')}`;
}

/**
 * Whether a finished `/api/admin` request leaves the pre-authentication limiter's count again:
 * every request answered below 400, and every request of a signed-in user or API client, whatever
 * its status. What stays counted is a failed request without a signed-in caller, chiefly one the
 * authentication chain refused (a bad, expired or revoked token), which never reaches the per-user
 * admin limiter.
 *
 * @param {import('express').Request} req - The request, after it was answered.
 * @param {import('express').Response} res - Its response.
 * @returns {boolean} True when the request does not count.
 * @example
 * adminApiAuthenticatedOrSucceeded({ user: null }, { statusCode: 401 }); // false (counts)
 * adminApiAuthenticatedOrSucceeded({ user: { id: 'alice' } }, { statusCode: 404 }); // true
 */
export function adminApiAuthenticatedOrSucceeded(req, res) {
  if (res.statusCode < 400) return true;
  const user = req.user;
  return Boolean(user?.id && user.id !== 'anonymous');
}

/**
 * Create a rate limiter with given configuration
 * @param {Object} config - Rate limiter configuration
 * @param {Object} defaults - Default configuration to merge with
 * @param {string} type - Type of rate limiter for error messages
 * @param {(req: import('express').Request) => boolean} [skip] - Predicate that
 *   exempts a request from this limiter entirely
 * @param {Object} [options]
 * @param {boolean} [options.shared=false] - Count across all cluster workers.
 * @param {(req: import('express').Request) => string} [options.keyGenerator] -
 *   Bucket key; the library's per-address key when omitted.
 * @param {number|((req: import('express').Request) => number)} [options.limit] - Limit
 *   that overrides `config.limit`, e.g. a different one for anonymous requests.
 * @param {(req: import('express').Request, res: import('express').Response) => boolean}
 *   [options.requestWasSuccessful] - Which finished requests count as successful for
 *   `skipSuccessfulRequests` / `skipFailedRequests`; status below 400 when omitted.
 * @param {Object} [options.details] - `details` of the `RATE_LIMITED` error this limiter
 *   answers with, so a client can tell it from the other limiters (`{ limiter: 'appGenerator' }`).
 * @returns {Function} Express rate limiter middleware
 */
function createRateLimiter(
  config = {},
  defaults = {},
  type = 'API',
  skip = undefined,
  {
    shared = false,
    keyGenerator = undefined,
    limit = undefined,
    requestWasSuccessful,
    details = undefined
  } = {}
) {
  const finalConfig = { ...defaults, ...config };

  return rateLimit({
    ...(skip ? { skip } : {}),
    ...(requestWasSuccessful ? { requestWasSuccessful } : {}),
    // Counted across all cluster workers, so the limit means what it says.
    ...(shared ? { store: new ClusterRateLimitStore(type) } : {}),
    // Without one, express-rate-limit keys by IP (an IPv6 /56 counts as one).
    ...(keyGenerator ? { keyGenerator } : {}),
    windowMs: finalConfig.windowMs || 1 * 60 * 1000, // 1 minute default
    limit: limit || finalConfig.limit || 500, // 500 requests default
    message:
      finalConfig.message || `Too many ${type.toLowerCase()} requests, please try again later.`,
    standardHeaders: finalConfig.standardHeaders !== undefined ? finalConfig.standardHeaders : true,
    legacyHeaders: finalConfig.legacyHeaders !== undefined ? finalConfig.legacyHeaders : false,
    skipSuccessfulRequests:
      finalConfig.skipSuccessfulRequests !== undefined ? finalConfig.skipSuccessfulRequests : false,
    skipFailedRequests:
      finalConfig.skipFailedRequests !== undefined ? finalConfig.skipFailedRequests : false,
    // Telemetry hook fires once per IP per window when the limit is exceeded.
    // We label by the limiter's `type` (e.g. 'API', 'Admin API') because the
    // express request path would explode label cardinality.
    handler: (req, res, next, options) => {
      try {
        recordRateLimitHit('http', String(type).toLowerCase());
      } catch {
        // never break the request because of a metrics failure
      }
      // `Retry-After` is already set by the limiter, with the exact wait. A configured message
      // may still be a plain string or an object of an older configuration.
      const text =
        typeof options.message === 'string'
          ? options.message
          : (options.message?.error ?? options.message?.message);
      next(
        new ServiceError('RATE_LIMITED', text || 'Too many requests', {
          status: options.statusCode,
          ...(details ? { details } : {})
        })
      );
    }
  });
}

/**
 * The limiters that run after authentication and count per signed-in user
 * (`keyBy: "user"`, the default) or per IP address (`keyBy: "ip"`). The
 * others guard sign-in itself and run before a user is known.
 */
export const USER_KEYED_LIMITERS = Object.freeze(['publicApi', 'adminApi', 'inferenceApi']);

/** The signed-in user the request counts for, or null for an anonymous request. */
function countedUserId(req) {
  const id = req.user?.id;
  return typeof id === 'string' && id && id !== 'anonymous' ? id : null;
}

/**
 * Key and limit of a general limiter.
 *
 * With `keyBy: "user"` a signed-in request counts for its user (`limit`), so
 * a thousand colleagues behind one corporate NAT address no longer share one
 * budget; an anonymous request counts for its IP address (`anonymousLimit`,
 * falling back to `limit`). With `keyBy: "ip"` every request counts for its
 * address against `limit`, as before.
 *
 * The counts stay in each worker's memory (no cluster round trip per
 * request), so with `WORKERS=N` a key can make up to N × the limit.
 *
 * @param {{keyBy?: string, limit: number, anonymousLimit?: number}} config
 * @param {(req: import('express').Request) => string} [keyFor] - Bucket key of a
 *   request; `user:<id>` for a signed-in user, `ip:<address>` otherwise when omitted.
 *   The admin API passes {@link adminApiRateLimitKey}, which also keeps API clients apart.
 * @returns {{keyGenerator?: Function, limit?: Function}} Options for createRateLimiter
 */
export function userKeyOptions(config, keyFor = undefined) {
  if (config.keyBy === 'ip') return {};
  const anonymousLimit = config.anonymousLimit || config.limit;
  return {
    keyGenerator:
      keyFor ||
      (req => {
        const userId = countedUserId(req);
        return userId ? `user:${userId}` : `ip:${ipKeyGenerator(req.ip || '')}`;
      }),
    limit: req => (countedUserId(req) ? config.limit : anonymousLimit)
  };
}

/**
 * The submitted username of a sign-in request, normalised so that `Alice`
 * and ` alice ` count as one account. Empty for requests without one.
 */
function submittedUsername(req) {
  const name = req.body?.username;
  // ponytail: capped so a sprayed list of huge names cannot bloat the counters.
  return typeof name === 'string' ? name.trim().toLowerCase().slice(0, 256) : '';
}

/**
 * Whether a sign-in request did not fail. An NTLM handshake answers its first
 * two requests with a 401 challenge (`WWW-Authenticate: NTLM`) before the
 * browser sends credentials; those steps are not failed sign-ins. A rejected
 * NTLM credential answers 403 to the API, and redirects the browser back to the
 * app (a 302) with `res.locals.signInFailed` set.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @returns {boolean}
 */
function signInDidNotFail(req, res) {
  if (res.locals?.signInFailed) return false;
  if (res.statusCode < 400) return true;
  return res.statusCode === 401 && /^NTLM\b/i.test(String(res.getHeader('WWW-Authenticate') || ''));
}

/**
 * The credential limiter, two counters:
 *
 * - `limit` per IP address and submitted username, so one office behind one
 *   address is not limited to a few logins per window together. Requests
 *   without a username (NTLM, Teams token exchange) skip it; they would all
 *   share one counter per address.
 * - `perIpLimit` per address over all usernames, counting only FAILED
 *   attempts: it stops one address from spraying passwords over many
 *   usernames, while a sign-in wave behind a NAT address (successful
 *   sign-ins) never reaches it.
 *
 * Guessing one account's password is stopped earlier by the per-account
 * lockout (`utils/loginLockout.js`). Both count cluster-wide.
 *
 * @param {Object} config - The resolved `rateLimit.authApi` settings
 * @returns {Function} Express middleware
 */
function createAuthLimiter(config) {
  const perAccount = createRateLimiter(
    config,
    {},
    'authentication',
    req => isReadOnlyAuthRequest(req) || !submittedUsername(req),
    {
      shared: true,
      keyGenerator: req => `${ipKeyGenerator(req.ip || '')}|${submittedUsername(req)}`
    }
  );
  if (!(config.perIpLimit >= 1)) return perAccount;
  const perIp = createRateLimiter(
    {
      ...config,
      limit: config.perIpLimit,
      skipSuccessfulRequests: true,
      skipFailedRequests: false
    },
    {},
    'authentication per IP',
    isReadOnlyAuthRequest,
    { shared: true, requestWasSuccessful: signInDidNotFail }
  );
  return (req, res, next) =>
    perIp(req, res, error => (error ? next(error) : perAccount(req, res, next)));
}

/**
 * The limiters an admin can tune, in the order Admin → Security lists them.
 * Each one is a key of `rateLimit` in platform.json; `default` is the base the
 * others inherit from and is not a limiter of its own.
 */
export const RATE_LIMITER_KEYS = Object.freeze([
  'publicApi',
  'adminApi',
  'authApi',
  'oauthApi',
  'oauthTokenApi',
  'inferenceApi',
  'provenanceVerifyApi'
]);

/**
 * What each limiter falls back to when platform.json does not set a value,
 * layered over `rateLimit.default`.
 */
const LIMITER_FALLBACKS = Object.freeze({
  // Admin API configuration
  adminApi: { limit: 500, skipFailedRequests: false },
  // Public API configuration - same as default
  publicApi: {},
  // Auth API configuration - more restrictive for authentication. `limit`
  // counts per IP and username, `perIpLimit` failed attempts per IP (mirrors
  // server/defaults/config/platform.json for a config without it).
  authApi: { limit: 50, perIpLimit: 300, windowMs: 15 * 60 * 1000, skipFailedRequests: false },
  // OAuth API - every request under /api/oauth, browsers and servers alike.
  // Sized for real traffic: the consent screen is opened from browsers that
  // often share one NAT address, and a server-side client such as Microsoft
  // 365 Copilot exchanges and refreshes every one of its users' tokens from a
  // handful of addresses. Credential guessing is the token limiter's job.
  oauthApi: { limit: 300, windowMs: 60 * 1000, skipFailedRequests: false },
  // OAuth token API - the token and introspection endpoints, which check a
  // client secret with bcrypt on every call. Only failed requests count, so a
  // client that authenticates correctly is never slowed down, while guessing
  // secrets (and burning CPU on bcrypt doing it) stops after a few attempts.
  oauthTokenApi: {
    limit: 30,
    windowMs: 15 * 60 * 1000,
    skipSuccessfulRequests: true,
    skipFailedRequests: false
  },
  // Inference API configuration - balanced for AI inference
  inferenceApi: { limit: 500, windowMs: 1 * 60 * 1000 },
  // Provenance lookup (`POST /api/eu-ai-act/provenance/_verify`): a membership oracle for a
  // candidate text, so it gets its own, stricter budget per client.
  provenanceVerifyApi: { limit: 60, windowMs: 60 * 1000, skipFailedRequests: false },
  // App drafts (`POST /api/admin/apps/_generate`): every request is a paid model call, also
  // one whose answer cannot be used, so failed requests count. Code defaults only: it is not
  // in RATE_LIMITER_KEYS, so platform.json and Admin → Security do not carry it.
  // Sign-in for iHub in a frame of another site (`routes/embedAuth.js`): the popup page and the
  // two code endpoints share this budget. A sign-in is a few requests and the people of one
  // company often reach the server from one address, so it is sized for real traffic. The codes
  // cannot be guessed (384 bits, one try each): this bounds floods, not credential guessing.
  // Code defaults only: not in RATE_LIMITER_KEYS, so platform.json and Admin → Security do not
  // carry it.
  embedAuthApi: {
    limit: 300,
    windowMs: 15 * 60 * 1000,
    skipSuccessfulRequests: false,
    skipFailedRequests: false
  },
  appGeneratorApi: {
    limit: APP_GENERATOR_DRAFT_LIMIT,
    windowMs: APP_GENERATOR_DRAFT_WINDOW_MS,
    skipSuccessfulRequests: false,
    skipFailedRequests: false,
    message: 'Too many drafts were prepared in the last hour. Try again later.'
  },
  // Conversation turns that change an app (`POST /api/admin/apps/_revise`, `POST /api/apps/_revise`):
  // the same reasoning as the draft limit, with a budget of its own. Code defaults only.
  appReviseApi: {
    limit: APP_REVISE_TURN_LIMIT,
    windowMs: APP_REVISE_WINDOW_MS,
    skipSuccessfulRequests: false,
    skipFailedRequests: false,
    message: 'Too many changes were asked for in the last hour. Try again later.'
  },
  // Checks of a proposed agent lesson (`POST .../lessons/{lessonId}/_check`): each one makes up to
  // nine model calls, so a person checks a few lessons an hour, a script no more. Code defaults only.
  lessonCheckApi: {
    limit: 20,
    windowMs: 60 * 60 * 1000,
    skipSuccessfulRequests: false,
    skipFailedRequests: false,
    message: 'Too many lesson checks in the last hour. Try again later.'
  }
});

/**
 * Resolve the settings every limiter runs with: built-in fallbacks, then
 * `rateLimit.default`, then the limiter's own section of platform.json.
 * Exported for the admin page, which shows both the saved settings and the
 * ones the server started with.
 *
 * @param {Object} platformConfig - Platform configuration object
 * @returns {Record<string, {windowMs: number, limit: number, standardHeaders: boolean,
 *   legacyHeaders: boolean, skipSuccessfulRequests: boolean, skipFailedRequests: boolean}>}
 */
export function resolveRateLimitConfigs(platformConfig = {}) {
  const rateLimitConfig = platformConfig?.rateLimit || {};

  // Default configuration that all rate limiters inherit from
  const defaultConfig = {
    windowMs: 1 * 60 * 1000, // 1 minute
    limit: 500, // 500 requests
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: false,
    skipFailedRequests: true,
    ...rateLimitConfig.default
  };

  return Object.fromEntries(
    RATE_LIMITER_KEYS.map(key => [
      key,
      { ...defaultConfig, ...LIMITER_FALLBACKS[key], ...rateLimitConfig[key] }
    ])
  );
}

/**
 * Create all rate limiters based on platform configuration
 * @param {Object} platformConfig - Platform configuration object
 * @returns {Object} Object containing all rate limiters
 */
export function createRateLimiters(platformConfig = {}) {
  const configs = resolveRateLimitConfigs(platformConfig);

  return {
    // These three run after authentication (middleware/setup.js), so they can
    // count per user.
    adminApiLimiter: createRateLimiter(
      configs.adminApi,
      {},
      'admin API',
      undefined,
      userKeyOptions(configs.adminApi, adminApiRateLimitKey)
    ),
    // Mounted on /api/admin before the authentication chain, per address, with the admin API's
    // per-address budget (`anonymousLimit`). It counts only failed requests without a signed-in
    // caller, so it bounds a flood of refused tokens (which the auth chain answers before
    // adminApiLimiter runs) without making admins behind one address share a budget again.
    adminApiUnauthenticatedLimiter: createRateLimiter(
      {
        ...configs.adminApi,
        limit: configs.adminApi.anonymousLimit || configs.adminApi.limit,
        skipSuccessfulRequests: true,
        skipFailedRequests: false
      },
      {},
      'admin API',
      undefined,
      { requestWasSuccessful: adminApiAuthenticatedOrSucceeded }
    ),
    publicApiLimiter: createRateLimiter(
      configs.publicApi,
      {},
      'public API',
      undefined,
      userKeyOptions(configs.publicApi)
    ),
    // Read-only auth endpoints skip the strict credential limiter; they are
    // still bounded by the public API limiter mounted on the same path.
    authApiLimiter: createAuthLimiter(configs.authApi),
    inferenceApiLimiter: createRateLimiter(
      configs.inferenceApi,
      {},
      'inference API',
      undefined,
      userKeyOptions(configs.inferenceApi)
    ),
    oauthApiLimiter: createRateLimiter(configs.oauthApi, {}, 'OAuth API', undefined, {
      shared: true
    })
  };
}

/**
 * The limiter for the OAuth endpoints that check a client secret (`/token` and
 * `/introspect`). The routes mount it themselves (routes/oauth.js), one
 * instance for both, so a guess at either endpoint spends the same budget.
 *
 * @param {Object} platformConfig - Platform configuration object
 * @returns {Function} Express rate limiter middleware
 */
export function createOAuthTokenLimiter(platformConfig = {}) {
  const { oauthTokenApi } = resolveRateLimitConfigs(platformConfig);
  return createRateLimiter(oauthTokenApi, {}, 'OAuth token', undefined, { shared: true });
}

/**
 * The limiter of the provenance lookup. The route mounts it itself; the budget
 * is shared across cluster workers.
 *
 * @param {Object} platformConfig - Platform configuration object
 * @returns {Function} Express rate limiter middleware
 */
export function createProvenanceVerifyLimiter(platformConfig = {}) {
  const { provenanceVerifyApi } = resolveRateLimitConfigs(platformConfig);
  return createRateLimiter(provenanceVerifyApi, {}, 'provenance verify', undefined, {
    shared: true
  });
}

/**
 * How many messages one caller may send into running answers
 * (`POST /api/runs/{runId}/human-events` with `kind: 'steer'`).
 */
export const RUN_STEER_RATE_LIMIT = Object.freeze({ limit: 30, windowMs: 60 * 1000 });

/** The steer counters of this process, one per limit and window. */
const runSteerCounters = new Map();

/**
 * The one counter of the messages into running answers for these settings, so
 * every route that counts them draws on the same budget.
 *
 * @param {{limit: number, windowMs: number}} settings
 * @returns {Function} Express rate limiter middleware that counts every request
 */
function runSteerCounter(settings) {
  const key = `${settings.limit}:${settings.windowMs}`;
  let limiter = runSteerCounters.get(key);
  if (!limiter) {
    limiter = createRateLimiter(
      {
        ...settings,
        message: 'Too many messages to a running answer. Try again in a minute.',
        skipSuccessfulRequests: false,
        skipFailedRequests: false
      },
      {},
      'run steer',
      undefined,
      { shared: true, keyGenerator: userKeyOptions(settings).keyGenerator }
    );
    runSteerCounters.set(key, limiter);
  }
  return limiter;
}

/**
 * The limiter of messages sent into a running answer. The run routes mount it
 * themselves, after authentication.
 *
 * It counts per signed-in user, and per address for a caller who is not signed
 * in (a guest cookie is not a key: dropping the cookie would start a new
 * count). Every attempt counts, a refused one too, so the limit also bounds
 * guessing at other people's run ids. Only `kind: 'steer'` counts: a stop must
 * never be held back by the messages sent before it.
 *
 * The count is shared by the workers of one server (`ClusterRateLimitStore`:
 * the primary process counts; a worker whose primary does not answer within
 * half a second counts that request alone). It is not shared between servers:
 * an installation with several servers behind a load balancer counts in each
 * of them, so a caller gets the limit once per server.
 *
 * The messages route (`POST /api/chats/{chatId}/messages`) counts with one
 * too, for a message it hands to the running answer of a busy chat (`onBusy`
 * `steer` or `queue`). Both count in the same budget: limiters of the same
 * settings are one counter in a process (and one store id across the workers).
 *
 * @param {{limit?: number, windowMs?: number}} [config] - Overrides for tests.
 * @param {Object} [options]
 * @param {(req: import('express').Request) => boolean} [options.counts] - Which requests
 *   count (default: a human event of kind `steer`)
 * @returns {Function} Express middleware: counts the request when `counts` says so,
 *   and answers 429 `RATE_LIMITED` over the limit
 */
export function createRunSteerLimiter(
  config = {},
  { counts = req => req.body?.kind === 'steer' } = {}
) {
  const limiter = runSteerCounter({ ...RUN_STEER_RATE_LIMIT, ...config });
  return (req, res, next) => (counts(req) ? limiter(req, res, next) : next());
}

/** The counters of webhook calls by kind, one per process (and one store id across workers). */
const webhookLimiters = new Map();

/** A limiter of webhook calls: `limit` calls a minute per webhook, refused ones included. */
function webhookLimiter(name, settings, keyGenerator) {
  if (!webhookLimiters.has(name)) {
    webhookLimiters.set(
      name,
      createRateLimiter(
        {
          ...settings,
          message: 'Too many calls of this webhook. Try again in a minute.',
          skipSuccessfulRequests: false,
          skipFailedRequests: false
        },
        {},
        name,
        undefined,
        { shared: true, keyGenerator }
      )
    );
  }
  return webhookLimiters.get(name);
}

/**
 * The limiter of the calls of one scheduled task's webhook
 * (`POST /api/schedules/{taskId}/webhooks/{webhookId}`): `limit` calls a
 * minute per webhook, whoever sends them, refused ones included, so it also
 * bounds a flood of unsigned calls. Counted across the workers of a server
 * (`ClusterRateLimitStore`); answers 429 `RATE_LIMITED`.
 *
 * @param {{limit: number, windowMs: number}} settings
 * @returns {Function} Express rate limiter middleware
 */
export function createTaskWebhookLimiter(settings) {
  return webhookLimiter(
    'task webhook',
    settings,
    req => `webhook:${String(req.params?.webhookId || '').slice(0, 64)}`
  );
}

/**
 * The same limiter for the webhook of a workflow
 * (`POST /api/workflows/{workflowId}/webhooks/{triggerId}`).
 *
 * @param {{limit: number, windowMs: number}} settings
 * @returns {Function} Express rate limiter middleware
 */
export function createWorkflowWebhookLimiter(settings) {
  return webhookLimiter('workflow webhook', settings, req => {
    const part = value =>
      encodeURIComponent(
        String(value || '')
          .toLowerCase()
          .slice(0, 200)
      );
    return `workflow-webhook:${part(req.params?.workflowId)}:${part(req.params?.triggerId)}`;
  });
}

/**
 * How many requests one user may send to the iFinder project browser routes
 * (`/api/integrations/ifinder/profiles…`, plan 8.1): every browser request
 * becomes a request to iFinder, as the user.
 */
export const IFINDER_BROWSER_RATE_LIMIT = Object.freeze({ limit: 120, windowMs: 60 * 1000 });

/**
 * The limiter of the iFinder project browser routes. The route file mounts it
 * itself, after authentication and the iFinder gate, one instance for all its
 * routes, so they spend one budget per user.
 *
 * It counts per signed-in user (the routes admit no one else), and every
 * request counts, an answered and a refused one alike. The count is shared by
 * the workers of one server (`ClusterRateLimitStore`), not between servers.
 * Its 429 is `RATE_LIMITED` with `Retry-After`.
 *
 * @param {{limit?: number, windowMs?: number}} [config] - Overrides for tests.
 * @returns {Function} Express rate limiter middleware
 *
 * @example
 * router.get('/profiles', authenticatedOnly, ifinderGate, createIFinderBrowserLimiter(), handler);
 */
export function createIFinderBrowserLimiter(config = {}) {
  const settings = { ...IFINDER_BROWSER_RATE_LIMIT, ...config };
  return createRateLimiter(
    {
      ...settings,
      message: 'Too many requests',
      skipSuccessfulRequests: false,
      skipFailedRequests: false
    },
    {},
    'ifinder browser',
    undefined,
    { shared: true, keyGenerator: userKeyOptions(settings).keyGenerator }
  );
}

/**
 * How many reports of the browser check of the content guardrails one user
 * may send (`POST /api/guardrails/browser-events`): one per sent message at
 * most, in batches of up to 20 events.
 */
export const GUARDRAIL_BROWSER_EVENTS_RATE_LIMIT = Object.freeze({
  limit: 30,
  windowMs: 60 * 1000
});

/**
 * The limiter of `POST /api/guardrails/browser-events`: per signed-in user,
 * per address for anonymous visitors, counted across the workers of one
 * server. Its 429 is `RATE_LIMITED` with `Retry-After`.
 *
 * @param {{limit?: number, windowMs?: number}} [config] - Overrides for tests.
 * @returns {Function} Express rate limiter middleware
 */
export function createGuardrailBrowserEventsLimiter(config = {}) {
  const settings = { ...GUARDRAIL_BROWSER_EVENTS_RATE_LIMIT, ...config };
  return createRateLimiter(
    {
      ...settings,
      message: 'Too many reports',
      skipSuccessfulRequests: false,
      skipFailedRequests: false
    },
    {},
    'guardrail browser events',
    undefined,
    { shared: true, keyGenerator: userKeyOptions(settings).keyGenerator }
  );
}

/**
 * The files of the browser's entity model (#4437): a page loads four of them
 * once and keeps them, so this allows 60 first loads a minute, also for
 * anonymous visitors who share an address.
 */
const GUARDRAIL_MODEL_FILES_RATE_LIMIT = Object.freeze({ limit: 240, windowMs: 60 * 1000 });

/**
 * The limiter of `GET /api/guardrails/browser-model/files/…`, counted as
 * {@link createGuardrailBrowserEventsLimiter} does.
 *
 * @param {{limit?: number, windowMs?: number}} [config] - Overrides for tests.
 * @returns {Function} Express rate limiter middleware
 */
export function createGuardrailModelFilesLimiter(config = {}) {
  const settings = { ...GUARDRAIL_MODEL_FILES_RATE_LIMIT, ...config };
  return createRateLimiter(
    {
      ...settings,
      message: 'Too many downloads',
      skipSuccessfulRequests: false,
      skipFailedRequests: false
    },
    {},
    'guardrail model files',
    undefined,
    { shared: true, keyGenerator: userKeyOptions(settings).keyGenerator }
  );
}

/**
 * The limiter of the sign-in for iHub in a frame of another site: the popup page and the two code
 * endpoints. The route file mounts it itself, one instance for all three, so they spend one
 * budget per address, counted across cluster workers. Limit and window are code defaults
 * (`LIMITER_FALLBACKS.embedAuthApi`); only the header settings follow `rateLimit.default`.
 *
 * Its 429 carries `details.limiter: 'embedAuth'`.
 *
 * @param {Object} platformConfig - Platform configuration object
 * @returns {Function} Express rate limiter middleware
 */
export function createEmbedAuthLimiter(platformConfig = {}) {
  const { standardHeaders = true, legacyHeaders = false } =
    platformConfig?.rateLimit?.default || {};
  return createRateLimiter(
    { standardHeaders, legacyHeaders, ...LIMITER_FALLBACKS.embedAuthApi },
    {},
    'embed sign-in',
    undefined,
    { shared: true, details: { limiter: 'embedAuth' } }
  );
}

/**
 * The limiter of the app draft generator (`POST /api/admin/apps/_generate`): 30 drafts per
 * user per hour, counted across cluster workers. Failed requests count, because a draft that
 * ends in an unusable answer is a model call that was paid for, and the admin limiter skips
 * failed requests as shipped. The route mounts it itself, after `contentAdminAuth`, so the
 * key is always a signed-in user.
 *
 * Its 429 carries `details.limiter: 'appGenerator'`: `RATE_LIMITED` is also the code of the
 * admin limiter and of a throttled model provider, and the client shows a different message.
 *
 * Limit and window are code defaults (`LIMITER_FALLBACKS.appGeneratorApi`). Only the header
 * settings follow `rateLimit.default` of the platform configuration.
 *
 * @param {Object} platformConfig - Platform configuration object
 * @returns {Function} Express rate limiter middleware
 */
function createAppGeneratorLimiter(platformConfig = {}) {
  const { standardHeaders = true, legacyHeaders = false } =
    platformConfig?.rateLimit?.default || {};
  return createRateLimiter(
    { standardHeaders, legacyHeaders, ...LIMITER_FALLBACKS.appGeneratorApi },
    {},
    'app generator',
    undefined,
    {
      shared: true,
      keyGenerator: adminApiRateLimitKey,
      details: { limiter: APP_GENERATOR_LIMITER }
    }
  );
}

let sharedAppGeneratorLimiter = null;

/**
 * The one draft limiter of this process. The admin draft route and the draft route of personal
 * apps both mount this instance, so a user has one budget of drafts for the two routes together,
 * also on a server with a single worker, where every limiter instance counts for itself.
 *
 * The instance is created on the first call, so the header settings of later calls are ignored.
 *
 * @param {Object} platformConfig - Platform configuration object
 * @returns {Function} Express rate limiter middleware
 */
export function appGeneratorLimiter(platformConfig = {}) {
  sharedAppGeneratorLimiter ??= createAppGeneratorLimiter(platformConfig);
  return sharedAppGeneratorLimiter;
}

/** Forget the shared draft limiter, so the next route registration counts from zero (tests). */
export function resetAppGeneratorLimiter() {
  sharedAppGeneratorLimiter = null;
}

/**
 * The limiter of the conversation that changes an app (`POST /api/admin/apps/_revise` and
 * `POST /api/apps/_revise`): 60 turns per user per hour, counted across cluster workers. Every
 * turn is a paid model call, so failed turns count too. A budget of its own, apart from the
 * draft limit: a conversation takes many more turns than drafts are asked for.
 *
 * Its 429 carries `details.limiter: 'appRevise'`. Limit and window are code defaults
 * (`LIMITER_FALLBACKS.appReviseApi`); only the header settings follow `rateLimit.default`.
 *
 * @param {Object} platformConfig - Platform configuration object
 * @returns {Function} Express rate limiter middleware
 */
function createAppReviseLimiter(platformConfig = {}) {
  const { standardHeaders = true, legacyHeaders = false } =
    platformConfig?.rateLimit?.default || {};
  return createRateLimiter(
    { standardHeaders, legacyHeaders, ...LIMITER_FALLBACKS.appReviseApi },
    {},
    'app revise',
    undefined,
    {
      shared: true,
      keyGenerator: adminApiRateLimitKey,
      details: { limiter: APP_REVISE_LIMITER }
    }
  );
}

let sharedAppReviseLimiter = null;

/**
 * The one revise limiter of this process. The admin and the personal revise routes both mount
 * this instance, so a user has one budget of turns for the two routes together, also on a server
 * with a single worker.
 *
 * The instance is created on the first call, so the header settings of later calls are ignored.
 *
 * @param {Object} platformConfig - Platform configuration object
 * @returns {Function} Express rate limiter middleware
 */
export function appReviseLimiter(platformConfig = {}) {
  sharedAppReviseLimiter ??= createAppReviseLimiter(platformConfig);
  return sharedAppReviseLimiter;
}

/** Forget the shared revise limiter, so the next route registration counts from zero (tests). */
export function resetAppReviseLimiter() {
  sharedAppReviseLimiter = null;
}

/** The `details.limiter` of the lesson check limiter's 429. */
export const LESSON_CHECK_LIMITER = 'lessonCheck';

let sharedLessonCheckLimiter = null;

/**
 * The limiter of the checks of a proposed agent lesson: 20 checks per user per hour, counted
 * across cluster workers, for the owner's route and the publishers' route together. The quota
 * bounds what the calls cost; this bounds how often a request may start them.
 *
 * Its 429 carries `details.limiter: 'lessonCheck'`. Limit and window are code defaults
 * (`LIMITER_FALLBACKS.lessonCheckApi`); only the header settings follow `rateLimit.default`.
 * The instance is created on the first call, so the header settings of later calls are ignored.
 *
 * @param {Object} platformConfig - Platform configuration object
 * @returns {Function} Express rate limiter middleware
 */
export function lessonCheckLimiter(platformConfig = {}) {
  if (!sharedLessonCheckLimiter) {
    const { standardHeaders = true, legacyHeaders = false } =
      platformConfig?.rateLimit?.default || {};
    sharedLessonCheckLimiter = createRateLimiter(
      { standardHeaders, legacyHeaders, ...LIMITER_FALLBACKS.lessonCheckApi },
      {},
      'lesson check',
      undefined,
      {
        shared: true,
        keyGenerator: adminApiRateLimitKey,
        details: { limiter: LESSON_CHECK_LIMITER }
      }
    );
  }
  return sharedLessonCheckLimiter;
}

/** Forget the shared lesson check limiter, so the next route registration counts from zero (tests). */
export function resetLessonCheckLimiter() {
  sharedLessonCheckLimiter = null;
}
