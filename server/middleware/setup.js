// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import cors from 'cors';
import express from 'express';
import cookieParser from 'cookie-parser';
import { attachGuestIdentity } from '../services/chat/chatOwner.js';
import { proxyAuth } from './proxyAuth.js';
import localAuthMiddleware from './localAuth.js';
import { initializePassport, configureOidcProviders } from './oidcAuth.js';
import jwtAuthMiddleware from './jwtAuth.js';
import ldapAuthMiddleware from './ldapAuth.js';
import { teamsAuthMiddleware } from './teamsAuth.js';
import ntlmAuthMiddleware from './ntlmAuth.js';
import { enhanceUserWithPermissions, isAnonymousAccessAllowed } from '../utils/authorization.js';
import { createRateLimiters } from './rateLimiting.js';
import { createCompressionMiddleware } from './compression.js';
import { basePathRewriteMiddleware, buildApiPath } from '../utils/basePath.js';
import configCache from '../configCache.js';
import logger from '../utils/logger.js';
import { runWithContext, setContext } from '../utils/requestContext.js';
import activityTracker from '../telemetry/ActivityTracker.js';
import { auditLogger } from './auditLogger.js';
import { randomUUID } from 'node:crypto';
import { ServiceError } from '../utils/ServiceError.js';
import { SWITCH_OVER_LIMITS } from '../services/switchOver/limits.js';
import { isAdminDocsPagePath } from '../routes/staticRoutes.js';
import { normalizeOriginForMatch, processCorsOrigins } from '../utils/corsOrigins.js';

/**
 * Middleware to verify the Content-Length header before parsing the body.
 * If the declared size exceeds the configured limit, the request is rejected
 * immediately with a 413 status code.
 *
 * @param {number} limit - Maximum allowed payload size in bytes
 * @returns {import('express').RequestHandler}
 */

/**
 * The path of a webhook call, after the base path: of a scheduled task
 * (`/api/schedules/{taskId}/webhooks/{webhookId}`) or a workflow
 * (`/api/workflows/{workflowId}/webhooks/{triggerId}`).
 */
const WEBHOOK_PATH = /\/api\/(?:schedules|workflows)\/[^/]+\/webhooks\/[^/]+\/?$/;

/**
 * Whether a request is a call of a scheduled task's or a workflow's webhook, whose route
 * reads the raw body itself.
 *
 * @param {import('express').Request} req
 * @returns {boolean}
 */
export function isWebhookCall(req) {
  return req.method === 'POST' && WEBHOOK_PATH.test(req.path || '');
}

/**
 * The upload of an export on **Admin → Switch-over**. The base path is gone here
 * (`basePathRewriteMiddleware`), as it is for the route itself.
 */
const SWITCH_OVER_UPLOAD_PATH = /^\/api\/admin\/switch-overs\/?$/;

/** What a multipart body holds besides its files: boundaries, headers and the text fields. */
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;

/**
 * The size a request may declare. The upload of a switch-over has a limit of
 * its own, above the installation's: its route takes the files only after it
 * checked the admin, and counts their bytes itself. No parser of this file
 * reads a multipart body, so nothing else gets larger by it.
 *
 * @param {import('express').Request} req
 * @param {number} limit - The installation's limit in bytes
 * @returns {number}
 */
function contentLengthLimit(req, limit) {
  const isSwitchOverUpload =
    req.method === 'POST' &&
    SWITCH_OVER_UPLOAD_PATH.test(req.path || '') &&
    /^multipart\/form-data\b/i.test(req.headers['content-type'] || '');
  return isSwitchOverUpload
    ? Math.max(limit, SWITCH_OVER_LIMITS.uploadBytes + MULTIPART_OVERHEAD_BYTES)
    : limit;
}

export function checkContentLength(limit) {
  return (req, res, next) => {
    const lenHeader = req.headers['content-length'];
    const length = lenHeader ? Number.parseInt(lenHeader, 10) : Number.NaN;
    if (!Number.isNaN(length) && length > contentLengthLimit(req, limit)) {
      return next(new ServiceError('PAYLOAD_TOO_LARGE', 'Payload Too Large'));
    }
    next();
  };
}

/**
 * Check if the request should bypass authentication
 * Includes static assets and HTML page requests (for SPA routing)
 * @param {import('express').Request} req - Express request object
 * @returns {boolean} - True if the request should bypass authentication
 */
function isStaticAssetRequest(req) {
  const path = req.path || req.url;
  const isDevelopment = process.env.NODE_ENV === 'development';

  // Skip auth for API routes - they handle their own authentication
  if (path.startsWith('/api')) {
    return false;
  }

  // Common static assets (production and development)
  const isCommonStaticAsset =
    path.startsWith('/assets/') ||
    path.startsWith('/favicon') ||
    path.match(/\.(js|css|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot|map|html)$/);

  // Vite dev server specific paths (development only)
  const isViteAsset =
    isDevelopment &&
    (path.startsWith('/vite/') ||
      path.startsWith('/@vite/') ||
      path.startsWith('/@fs/') ||
      path.startsWith('/node_modules/'));

  // SPA routes (HTML page requests without file extensions) - let them through
  // so the catch-all route in staticRoutes.js can serve index.html
  // This allows direct navigation to routes like /apps/meeting-analyser
  // The in-app documentation routes (`/admin/docs/<page>.md`) end in `.md` but are SPA routes
  // too (see staticRoutes.js): without this, a stale or rejected session cookie on a cold load
  // of a doc link would be answered by the auth chain with a JSON 401/403 instead of the SPA.
  // The path is already base-path-relative here (basePathRewriteMiddleware runs first).
  const isSPARoute =
    (!path.match(/\.[a-z0-9]+$/i) && !path.startsWith('/uploads/')) || isAdminDocsPagePath(path);

  return isCommonStaticAsset || isViteAsset || isSPARoute;
}

/**
 * Middleware wrapper that skips authentication for static assets
 * @param {Function[]} authMiddlewares - Array of authentication middleware functions
 * @returns {import('express').RequestHandler}
 */
function createAuthChain(authMiddlewares) {
  return (req, res, next) => {
    // Skip auth for static assets and SPA pages
    if (isStaticAssetRequest(req)) {
      return next();
    }

    // Run auth middleware chain
    let index = 0;
    const runNext = err => {
      if (err) return next(err);
      if (index >= authMiddlewares.length) return next();

      const middleware = authMiddlewares[index++];
      middleware(req, res, runNext);
    };

    runNext();
  };
}

/**
 * Build the cors() `origin` callback used per-request. Performs forgiving
 * matching (normalizes trailing slash + path) and logs a structured debug
 * line on every mismatch so admins can see the exact comparison that failed.
 *
 * Returns either:
 *   - a (origin, callback) function that decides allow/deny per origin, or
 *   - the original `false` / `[]` value when nothing is configured (cors()
 *     will skip setting Access-Control-Allow-Origin entirely).
 */
function makeForgivingOriginMatcher(resolvedOrigin, req) {
  // Empty / disallowed config — preserve cors()'s default behaviour
  if (!resolvedOrigin) return false;

  const list = Array.isArray(resolvedOrigin) ? resolvedOrigin : [resolvedOrigin];
  const normalized = list.map(origin => normalizeOriginForMatch(origin)).filter(Boolean);
  if (normalized.length === 0) return false;

  return (requestOrigin, callback) => {
    if (!requestOrigin) {
      // Same-origin / non-browser caller — allow.
      return callback(null, true);
    }
    const normalizedRequest = normalizeOriginForMatch(requestOrigin);
    if (normalized.includes(normalizedRequest)) {
      return callback(null, true);
    }
    // Don't log on every health-probe / static asset miss in production —
    // only log when this looks like an extension or unexpected origin so
    // admins notice configuration mistakes.
    logger.debug(
      'CORS: request origin not in allowlist; response will omit Access-Control-Allow-Origin',
      {
        component: 'CORS',
        requestOrigin,
        normalizedRequest,
        configuredOrigins: normalized,
        method: req?.method,
        url: req?.url
      }
    );
    return callback(null, false);
  };
}

/**
 * Resolve the Express `trust proxy` setting from `platform.trustProxy`.
 *
 * Defaults to `1` (one proxy hop) to keep existing deployments unchanged.
 * Numeric strings are coerced so the value can also come from an
 * `IHUB_PLATFORM__trustProxy` environment override.
 *
 * @param {Object} platformConfig - Platform configuration
 * @returns {number|boolean|string} Value for `app.set('trust proxy', …)`
 */
export function resolveTrustProxy(platformConfig = {}) {
  const configured = platformConfig.trustProxy;
  if (configured === undefined || configured === null || configured === '') return 1;
  if (typeof configured === 'number' || typeof configured === 'boolean') return configured;
  if (typeof configured === 'string') {
    const trimmed = configured.trim();
    if (trimmed === 'true') return true;
    if (trimmed === 'false') return false;
    if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
    // Address / subnet list (e.g. "loopback, 10.0.0.0/8") — hand through verbatim.
    return trimmed;
  }
  logger.warn('Ignoring unsupported trustProxy value; falling back to 1', {
    component: 'Middleware',
    trustProxy: typeof configured
  });
  return 1;
}

/**
 * Configure Express middleware.
 * Body parser limits are controlled by the `requestBodyLimitMB` option in
 * `platform.json`.
 */
export function setupMiddleware(app, platformConfig = {}) {
  const limitMb = Number.parseInt(platformConfig.requestBodyLimitMB || '50', 10);
  const limit = limitMb * 1024 * 1024;

  // Debug middleware - log all requests (helpful for debugging NTLM/proxy issues)
  if (process.env.NODE_ENV === 'development') {
    app.use((req, res, next) => {
      logger.debug('Incoming request', {
        component: 'Middleware',
        method: req.method,
        url: req.url,
        origin: req.get('origin') || 'none'
      });
      next();
    });
  }

  // Trust proxy for proper IP and protocol detection.
  //
  // The number is the count of proxy hops in front of iHub, and it decides what
  // `req.ip` resolves to — which in turn is the rate-limit key and the audit-log
  // client address. A value that is too low makes every caller behind the inner
  // proxy share one identity: with `1` and two hops (ingress + internal LB) all
  // users collapse onto the ingress IP and therefore onto a single rate-limit
  // counter, so one busy client can exhaust the auth/OAuth window for everyone.
  //
  // Accepts anything Express accepts: a hop count, `true`, `false`, or a
  // comma-separated list of trusted addresses/subnets.
  app.set('trust proxy', resolveTrustProxy(platformConfig));

  // Strip a forwarded base path (X-Forwarded-Prefix) from the URL before
  // anything matches on it. The rate limiters below are mounted on
  // `/api/...`; with the rewrite after them, a prefixed request path would
  // reach the routes without passing a limiter. Only a trusted proxy's
  // header is used (see basePathRewriteMiddleware).
  app.use(basePathRewriteMiddleware);

  // Compress the client bundle and JSON API responses (streams are skipped,
  // see compression.js). Mounted ahead of the routes so it wraps them all.
  app.use(createCompressionMiddleware());

  // Open the per-request logging context. Subsequent middleware and route
  // handlers run inside an AsyncLocalStorage scope, so every logger call on
  // the request's async chain gets userId / oauthClientId / ip merged in
  // automatically. The store is a mutable object: the auth chain below
  // mutates it with user/client info once authentication has resolved.
  //
  // The request id is also the `X-Request-Id` header of every response and
  // the `requestId` member of every problem+json body (`errorResponse.js`),
  // so a user can quote it and an admin finds the request's log lines and
  // audit entries. It is always minted here: a client-sent `X-Request-Id`
  // is not trusted into the logs.
  app.use((req, res, next) => {
    const requestId = randomUUID();
    res.setHeader('X-Request-Id', requestId);
    res.locals.requestId = requestId;
    runWithContext(
      {
        ip: req.ip,
        userId: undefined,
        oauthClientId: undefined,
        requestId,
        // Only for `telemetry/channel.js` (which client a turn came through);
        // the logger does not copy it into log lines.
        channelPath: req.path
      },
      () => next()
    );
  });

  // CORS options are resolved per-request from the live platform config so
  // changes saved via /api/admin/cors/config take effect without a server
  // restart. The cors() middleware accepts a (req, callback) -> options
  // function for exactly this reason.
  //
  // Two behaviours we apply on top of the admin's saved config:
  //
  //   1. Spec fix for "*" + credentials: true
  //      The CORS spec forbids Access-Control-Allow-Origin: * when the
  //      response also carries Access-Control-Allow-Credentials: true.
  //      Browsers detect the violation at preflight time. Symptom: simple
  //      GETs work (no preflight) but anything that preflights (POST +
  //      JSON body, custom headers like Authorization, etc.) fails with a
  //      CORS error. When the admin saved cors.origin = "*" (or an array
  //      containing "*") AND credentials are enabled, swap the literal
  //      "*" for `true` so cors() echoes the request's Origin header —
  //      the spec-compliant equivalent of "allow any origin with
  //      credentials".
  //
  //   2. One-shot warning when (1) kicks in, so admins notice their
  //      saved config got auto-upgraded.
  let warnedAboutWildcard = false;
  const dynamicCorsOptions = (req, callback) => {
    const live = configCache.getPlatform() || platformConfig || {};
    const corsConfig = live.cors || {};
    const credentials = corsConfig.credentials !== undefined ? corsConfig.credentials : true;
    let resolvedOrigin = processCorsOrigins(corsConfig.origin);

    const isWildcard =
      resolvedOrigin === '*' || (Array.isArray(resolvedOrigin) && resolvedOrigin.includes('*'));
    if (isWildcard && credentials) {
      if (!warnedAboutWildcard) {
        warnedAboutWildcard = true;
        logger.warn(
          'CORS configured with origin: "*" and credentials: true — echoing ' +
            'the request origin instead, because the browser blocks responses ' +
            'with both headers at the same time. Set credentials: false to ' +
            'keep the literal "*", or replace "*" with an explicit allowlist.',
          { component: 'CORS' }
        );
      }
      resolvedOrigin = true; // cors() echoes req.headers.origin
    } else {
      // Match the request's Origin against the configured allowlist with
      // forgiving normalization (strip trailing slash + path component).
      // The cors() package does strict `===` matching, which silently fails
      // when the admin has pasted "chrome-extension://<id>/" (with trailing
      // slash) or a full URL like "chrome-extension://<id>/options.html"
      // — the browser only sends "chrome-extension://<id>" as the Origin
      // header. We expand the allowlist into a custom function that handles
      // these common admin mistakes and emits a debug log on miss.
      resolvedOrigin = makeForgivingOriginMatcher(resolvedOrigin, req);
    }

    // Request headers the iHub Axios client sends, always or on some requests
    // (If-Match: on a guarded platform or UI config save; If-None-Match: the
    // ETag revalidation of cached lists such as models and prompts, which a
    // UI on another origin, <ihub-app api-base>, sends too). Unioned with the
    // admin's saved allowedHeaders so that a config saved before a new client
    // header landed (e.g. X-Session-ID, If-Match) doesn't break cross-origin
    // requests until an admin re-saves the page. Compared case-insensitively
    // because that's how browsers compare Access-Control-Request-Headers entries.
    const REQUIRED_ALLOWED_HEADERS = [
      'Content-Type',
      'Authorization',
      'X-Requested-With',
      'X-Forwarded-User',
      'X-Forwarded-Groups',
      'X-Session-ID',
      'Accept',
      'Origin',
      'Cache-Control',
      'X-File-Name',
      'If-Match',
      'If-None-Match',
      // W3C trace context: a caller (Office add-in, browser extension, API
      // client) may continue its own trace into the server.
      'traceparent',
      'tracestate'
    ];
    const REQUIRED_EXPOSED_HEADERS = [
      'Content-Disposition',
      'ETag',
      'Default-Model-Assigned',
      'X-Request-Id',
      'Retry-After',
      'X-Item-Chars',
      'X-Item-Truncated',
      'X-Audio-Sample-Rate',
      'X-Speech-Language'
    ];
    let allowedHeaders;
    if (Array.isArray(corsConfig.allowedHeaders) && corsConfig.allowedHeaders.length > 0) {
      const seen = new Set(corsConfig.allowedHeaders.map(h => String(h).toLowerCase()));
      allowedHeaders = [
        ...corsConfig.allowedHeaders,
        ...REQUIRED_ALLOWED_HEADERS.filter(h => !seen.has(h.toLowerCase()))
      ];
    } else {
      allowedHeaders = REQUIRED_ALLOWED_HEADERS;
    }

    callback(null, {
      origin: resolvedOrigin,
      methods: corsConfig.methods || ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH'],
      allowedHeaders,
      // Response headers the browser lets cross-origin callers read. Without
      // Content-Disposition a download started from the browser extension's
      // side panel (origin chrome-extension://<id>) cannot see the filename
      // the server sent and has to fall back to the document title. Without
      // ETag a cross-origin admin client cannot read the config revision it
      // must send back as If-Match. Without Default-Model-Assigned it cannot
      // tell the admin that saving a model made another one the default.
      // Without X-Request-Id it cannot name the request a failure belongs to
      // when the body is not a problem document. The rest the client reads as
      // well: Retry-After (when to retry a busy request), X-Item-Chars and
      // X-Item-Truncated (size of a project or admin item's text),
      // X-Audio-Sample-Rate (the rate of streamed speech) and X-Speech-Language
      // (keeps one voice for an answer read in chunks).
      exposedHeaders: Array.isArray(corsConfig.exposedHeaders)
        ? [
            ...corsConfig.exposedHeaders,
            ...REQUIRED_EXPOSED_HEADERS.filter(
              h => !corsConfig.exposedHeaders.some(e => String(e).toLowerCase() === h.toLowerCase())
            )
          ]
        : REQUIRED_EXPOSED_HEADERS,
      credentials,
      optionsSuccessStatus: corsConfig.optionsSuccessStatus || 200,
      maxAge: corsConfig.maxAge || 86400,
      preflightContinue: corsConfig.preflightContinue || false
    });
  };

  app.use(cors(dynamicCorsOptions));

  // Content-Language header for accessibility (WCAG 3.1.1)
  // Validate against a strict allowlist to prevent header injection from
  // attacker-controlled Accept-Language values.
  app.use((req, res, next) => {
    const SUPPORTED_LANGS = new Set([
      'en',
      'de',
      'fr',
      'es',
      'it',
      'pt',
      'nl',
      'pl',
      'ru',
      'zh',
      'ja',
      'ko',
      'ar'
    ]);
    const acceptLang = req.headers['accept-language'];
    const raw = acceptLang ? acceptLang.split(',')[0].split('-')[0].trim().toLowerCase() : 'en';
    const lang = /^[a-z]{2,3}$/.test(raw) && SUPPORTED_LANGS.has(raw) ? raw : 'en';
    res.setHeader('Content-Language', lang);
    next();
  });

  // Reject requests with a Content-Length exceeding the configured limit
  app.use(checkContentLength(limit));
  // A webhook call signs its raw bytes: its route reads the body itself, so a
  // parsed and re-serialised body never stands in for what was signed.
  const jsonParser = express.json({ limit: `${limitMb}mb` });
  const formParser = express.urlencoded({ limit: `${limitMb}mb`, extended: true });
  app.use((req, res, next) => (isWebhookCall(req) ? next() : jsonParser(req, res, next)));
  app.use((req, res, next) => (isWebhookCall(req) ? next() : formParser(req, res, next)));
  app.use(cookieParser()); // Add cookie parser middleware

  // Store the boot-time platform config for backward compatibility.
  // NOTE: body-size limit, rate limiters, and the NTLM static-asset
  // bypass are all wired from this snapshot and are truly restart-only — they rely
  // on Express middleware objects that cannot be hot-swapped at runtime.
  // All per-request auth and permission decisions (authRequired, enhanceUser…) read
  // configCache.getPlatform() so they pick up admin saves and IHUB_* overrides
  // without a restart.
  app.set('platform', platformConfig);

  // Create configurable rate limiters based on platform configuration
  const rateLimiters = createRateLimiters(platformConfig);

  // The credential limiters run before authentication: they guard sign-in and
  // count per address (and username). The general limiters count per signed-in
  // user, so they are mounted after authentication, further down.
  //
  // Auth API rate limiters. Two layers, deliberately:
  //   1. the public limiter (mounted below) bounds the whole namespace
  //      generously, and
  //   2. the strict credential limiter covers only the endpoints that verify
  //      credentials — it skips read-only ones such as /api/auth/status, which
  //      the SPA fetches on every boot and operators use as a health probe
  //      (see isReadOnlyAuthRequest in ./rateLimiting.js).
  app.use(buildApiPath('/auth'), rateLimiters.authApiLimiter);

  // OAuth rate limiters, two layers like /api/auth: this one bounds the volume
  // per address; the token limiter (mounted by routes/oauth.js) counts the
  // failed calls to the endpoints that check a client secret.
  app.use(buildApiPath('/oauth'), rateLimiters.oauthApiLimiter);

  // No server-side sessions: requests from one browser are spread across
  // cluster workers (and pods), so every multi-request flow carries its state
  // in a signed ticket or a cookie instead — OIDC login (utils/oidcLoginState.js),
  // integration sign-ins (a single-use, server-side flow record, see
  // services/integrations/auth/oauthFlowStore.js), the OAuth consent
  // screen (utils/consentTicket.js) and the NTLM choice (ntlmAuth.js).

  // Initialize Passport for OIDC authentication
  initializePassport(app);

  // Configure OIDC providers based on platform configuration
  configureOidcProviders();

  // Per-address guard for /api/admin ahead of authentication. A request the
  // auth chain refuses (bad, expired or revoked token) is answered there and
  // never reaches the per-user admin limiter below; this limiter counts those
  // failures, and only failures without a signed-in caller, per address.
  app.use(buildApiPath('/admin'), rateLimiters.adminApiUnauthenticatedLimiter);

  // Apply authentication middleware chain (skips static assets automatically)
  // Order matters: proxy auth first, then unified JWT validation
  // NTLM runs its handshake only on /api/auth/ntlm/login; everything else is
  // signed in by the session cookie, as with every other sign-in method.
  app.use(
    createAuthChain([
      proxyAuth,
      teamsAuthMiddleware,
      jwtAuthMiddleware,
      localAuthMiddleware, // Now mainly a placeholder for local auth specific logic
      ldapAuthMiddleware, // LDAP auth placeholder for any LDAP-specific logic
      ntlmAuthMiddleware // NTLM handles its own initialization internally
    ])
  );

  // Populate the request logging context with the authenticated identity so
  // every subsequent log line carries userId / oauthClientId. The store was
  // opened earlier in the middleware chain (right after trust proxy) with a
  // mutable object — see runWithContext above.
  app.use((req, res, next) => {
    if (req.user) {
      const updates = { userId: req.user.id };
      // OAuth client_credentials / static API key: req.user.id IS the client id.
      // OAuth authorization_code (user-delegated): req.user.clientId is set.
      if (req.user.isOAuthClient) {
        updates.oauthClientId = req.user.id;
      } else if (req.user.clientId) {
        updates.oauthClientId = req.user.clientId;
      }
      setContext(updates);
    }
    next();
  });

  // Enhance user with permissions after authentication.
  // Read platform config from configCache per-request so that admin saves and
  // IHUB_PLATFORM__* overrides take effect without a server restart.
  //
  // A request without a signed-in user gets the anonymous principal (id
  // 'anonymous', the anonymousAuth.defaultGroups and their permissions) when
  // anonymous access is allowed. Every permission check downstream then has a
  // principal to check against instead of skipping when req.user is missing.
  // Code that needs a signed-in user must reject id 'anonymous'
  // (authenticatedOnly does).
  app.use((req, res, next) => {
    if (!req.user) {
      const livePlatform = configCache.getPlatform() || platformConfig;
      if (isAnonymousAccessAllowed(livePlatform)) {
        try {
          req.user = enhanceUserWithPermissions(null, livePlatform.auth || {}, livePlatform);
          // Every chat is stored, an anonymous visitor's too: the guest
          // cookie is what lets the next request own the chat this one
          // started (`services/chat/chatOwner.js`).
          attachGuestIdentity(req, res);
        } catch (error) {
          // No principal: permission checks downstream fail closed.
          logger.warn('Could not build the anonymous principal', {
            component: 'Setup',
            error: error.message
          });
        }
      }
    } else if (!req.user.permissions) {
      const livePlatform = configCache.getPlatform() || platformConfig;
      const authConfig = livePlatform.auth || {};
      req.user = enhanceUserWithPermissions(req.user, authConfig, livePlatform);

      // logger.info('🔍 User permissions enhanced:', {
      //   userId: req.user.id,
      //   groups: req.user.groups,
      //   hasPermissions: !!req.user.permissions,
      //   appsCount: req.user.permissions?.apps?.size || 0,
      //   modelsCount: req.user.permissions?.models?.size || 0,
      //   isAdmin: req.user.isAdmin
      // });
    }
    next();
  });

  // General rate limiters. After authentication, so they count per user
  // (`keyBy: "user"`) and an anonymous request per address; see
  // userKeyOptions in ./rateLimiting.js.
  app.use(buildApiPath('/apps'), rateLimiters.publicApiLimiter);
  app.use(buildApiPath('/chats'), rateLimiters.publicApiLimiter);
  app.use(buildApiPath('/schedules'), rateLimiters.publicApiLimiter);
  // Share links open without a sign-in in `public` mode, so they get the
  // general limiter like every other unauthenticated read; the recipient
  // lookup sits under /users.
  app.use(buildApiPath('/shares'), rateLimiters.publicApiLimiter);
  app.use(buildApiPath('/users'), rateLimiters.publicApiLimiter);
  app.use(buildApiPath('/tools'), rateLimiters.publicApiLimiter);
  app.use(buildApiPath('/mcp-apps'), rateLimiters.publicApiLimiter);
  app.use(buildApiPath('/models'), rateLimiters.publicApiLimiter);
  app.use(buildApiPath('/prompts'), rateLimiters.publicApiLimiter);
  app.use(buildApiPath('/projects'), rateLimiters.publicApiLimiter);
  // A webhook call comes without a sign-in, and its trigger is looked up
  // before the signature can be checked: bound it per address.
  app.use(buildApiPath('/workflows/:workflowId/webhooks'), rateLimiters.publicApiLimiter);
  app.use(buildApiPath('/styles'), rateLimiters.publicApiLimiter);
  app.use(buildApiPath('/translations'), rateLimiters.publicApiLimiter);
  app.use(buildApiPath('/configs'), rateLimiters.publicApiLimiter);
  app.use(buildApiPath('/sessions'), rateLimiters.publicApiLimiter);
  app.use(buildApiPath('/pages'), rateLimiters.publicApiLimiter);
  app.use(buildApiPath('/magic-prompt'), rateLimiters.publicApiLimiter);
  app.use(buildApiPath('/shortlinks'), rateLimiters.publicApiLimiter);
  app.use(buildApiPath('/integrations'), rateLimiters.publicApiLimiter);
  // Read before every first send and when a pane regains focus (Outlook, extension).
  app.use(buildApiPath('/eu-ai-act'), rateLimiters.publicApiLimiter);

  // The public limiter also bounds the whole /api/auth namespace, generously;
  // the strict credential limiter (mounted before authentication) covers only
  // the endpoints that verify credentials.
  app.use(buildApiPath('/auth'), rateLimiters.publicApiLimiter);

  // Inference API rate limiter for AI inference endpoints
  app.use(buildApiPath('/inference'), rateLimiters.inferenceApiLimiter);
  // Read aloud calls a paid speech model on every request.
  app.use(buildApiPath('/voice/speech'), rateLimiters.inferenceApiLimiter);

  // Admin API rate limiter. Counts per signed-in user or API client
  // (adminApiRateLimitKey), so admins behind one NAT address or proxy do not
  // share one budget; requests without a sign-in count per address.
  app.use(buildApiPath('/admin'), rateLimiters.adminApiLimiter);
  // `POST /api/completions` is a content-admin route outside `/api/admin`: it calls a model on
  // the server's credentials and had no limiter. It shares the admin budget.
  app.use(buildApiPath('/completions'), rateLimiters.adminApiLimiter);

  // Track every authenticated request for the activity-summary log line and
  // the ihub.active.users observable gauge. Active *chats* are still only
  // bumped from the chat / inference call sites because that is the only
  // place we have a chatId. Anonymous traffic is excluded so dashboards
  // measure real users; flip to track 'anonymous' if you want public-only
  // load instead.
  app.use((req, res, next) => {
    if (req.user && req.user.id && req.user.id !== 'anonymous') {
      activityTracker.recordActivity({ userId: req.user.id });
    }
    next();
  });

  // Global audit safety net. Registered after authentication so req.user is
  // available; records mutating HTTP requests not covered by an explicit
  // logAudit() call (which sets req._auditLogged to suppress duplicates).
  app.use(auditLogger());
}
