// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Authentication middleware to enforce authentication when required
 */
import { isAnonymousAccessAllowed, enhanceUserWithPermissions } from '../utils/authorization.js';
import authDebugService from '../utils/authDebugService.js';
import configCache from '../configCache.js';
import { hasIdCaseInsensitive } from '../utils/resourceLookup.js';
import { ServiceError } from '../utils/ServiceError.js';
import { isUserAppId } from '../../shared/userAppContent.js';
import { isAgentId } from '../../shared/agentDefinition.js';

/**
 * The gate of the chat routes for an ID of the personal shape
 * (`chatUserAppAccess` in `./userAppAccess.js`). Loaded when the first such
 * ID arrives: this file is imported by nearly every route, and the gate
 * brings the store of personal apps with it.
 */
let personalAppGate = null;
async function loadPersonalAppGate() {
  personalAppGate ??= (await import('./userAppAccess.js')).chatUserAppAccess;
  return personalAppGate;
}

/**
 * Note that a signed-in user was seen, so the owner snapshots of the user's
 * scheduled tasks stay current (at most once an hour per user; with proxy
 * auth a request is the only sign of a sign-in there is). Loaded on the first
 * authenticated request; never delays or fails the request.
 */
let principalRefresh = null;
function noteSeen(user) {
  if (!user?.id || user.id === 'anonymous') return;
  principalRefresh ??= import('../services/run/principalRefresh.js');
  principalRefresh.then(module => module.noteAuthenticatedRequest(user)).catch(() => {});
}

/**
 * Middleware that requires authentication when anonymousAuth is disabled
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next function
 */
export function authRequired(req, res, next) {
  // Initial auth check logging
  authDebugService.log('auth-required', 'debug', 'Authentication middleware called', {
    url: req.url,
    method: req.method
  });
  const platformConfig = configCache.getPlatform() || {};
  noteSeen(req.user);

  // If anonymous access is allowed, proceed regardless of authentication
  if (isAnonymousAccessAllowed(platformConfig)) {
    authDebugService.log(
      'auth-required',
      'info',
      'Anonymous access allowed - proceeding without authentication check',
      { url: req.url, method: req.method }
    );
    return next();
  }

  // Log authentication check with proper token masking
  authDebugService.log(
    'auth-required',
    'info',
    'Authentication check - anonymous access disabled',
    {
      url: req.url,
      method: req.method,
      hasUser: !!req.user,
      userId: req.user?.id,
      userName: req.user?.name,
      userGroups: req.user?.groups,
      authHeader: req.headers.authorization,
      userAgent: req.headers['user-agent']
    }
  );

  // Anonymous access is disabled - require authentication
  if (!req.user || req.user.id === 'anonymous') {
    authDebugService.log('auth-required', 'warn', 'Authentication failed - no valid user found', {
      url: req.url,
      method: req.method,
      hasUser: !!req.user,
      userId: req.user?.id
    });
    throw new ServiceError('AUTH_REQUIRED', 'You must be logged in to access this resource');
  }

  authDebugService.log('auth-required', 'info', 'Authentication successful', {
    url: req.url,
    method: req.method,
    userId: req.user.id,
    userName: req.user.name,
    userGroups: req.user.groups
  });
  next();
}

/**
 * Middleware that allows conditional authentication - always proceeds but with limited access for anonymous
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next function
 */
export function authOptional(req, res, next) {
  // Always proceed - the route handler will decide what to show based on req.user
  next();
}

/**
 * Higher-order function to create resource access middleware
 * Consolidates the identical logic from appAccessRequired and modelAccessRequired
 * @param {string} resourceType - The resource type (e.g., 'app', 'model')
 * @returns {Function} Express middleware function
 */
function resourceAccessRequired(resourceType) {
  return function (req, res, next) {
    const resourceId = req.params[`${resourceType}Id`]; // e.g., req.params.appId
    const permissionsKey = `${resourceType}s`; // e.g., 'apps'

    // Fail closed: every request reaching a resource route carries a principal
    // (a signed-in user, or the anonymous principal built in setup.js when
    // anonymous access is allowed). No principal means nothing was granted.
    if (!req.user) {
      throw new ServiceError('AUTH_REQUIRED', 'authentication required');
    }

    const allowedResources = req.user.permissions?.[permissionsKey] || new Set();

    // Check if user has wildcard access or specific resource access.
    // Resource ids arriving from outside (e.g. the OpenAI-compatible
    // inference API) may not match the configured casing exactly.
    if (!allowedResources.has('*') && !hasIdCaseInsensitive(allowedResources, resourceId)) {
      throw new ServiceError(
        `${resourceType.toUpperCase()}_ACCESS_DENIED`,
        `You do not have permission to access ${resourceType}: ${resourceId}`
      );
    }

    next();
  };
}

/**
 * Middleware to check if user has permission to access a specific app
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next function
 */
export const appAccessRequired = resourceAccessRequired('app');

/**
 * Middleware to check if user has permission to access a specific model
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next function
 */
export const modelAccessRequired = resourceAccessRequired('model');

/**
 * Stricter guard than `authRequired`: rejects anonymous principals even
 * when `anonymousAuth.enabled === true`. Use for endpoints that surface
 * run data, artifacts, or anything not safe to leak to drive-by traffic.
 *
 * Behavior:
 *  - Passes through if there is an authenticated user with a non-anonymous id.
 *  - Otherwise responds 401 with a clear message.
 */
export function authenticatedOnly(req, res, next) {
  if (req.user && req.user.id && req.user.id !== 'anonymous') {
    return next();
  }
  authDebugService.log(
    'authenticated-only',
    'info',
    'Rejecting anonymous request — endpoint requires a signed-in user',
    { url: req.url, method: req.method, userId: req.user?.id }
  );
  // Generic message — do NOT leak which endpoints are reachable anonymously.
  // That hint would help an attacker map the platform's allowed surface.
  throw new ServiceError('AUTH_REQUIRED', 'authentication required');
}

/**
 * Combined middleware for chat endpoints that enforces authentication and app access
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next function
 */
export function chatAuthRequired(req, res, next) {
  authDebugService.log('chat-auth-required', 'debug', 'Chat authentication middleware called', {
    url: req.url,
    method: req.method
  });

  // First check if authentication is required
  authRequired(req, res, err => {
    if (err) return next(err);

    // setup.js gives tokenless requests the anonymous principal when
    // anonymousAuth is enabled. Routers mounted without that middleware (tests,
    // embedded apps) still need one, so build the same principal here.
    if (!req.user) {
      const platformConfig = configCache.getPlatform() || {};
      if (isAnonymousAccessAllowed(platformConfig)) {
        req.user = enhanceUserWithPermissions(null, platformConfig.auth || {}, platformConfig);
      }
    }

    // A personal app (an ID of the personal shape that no config app has) is
    // not granted by groups: its owner and its shares decide. Neither answer
    // of `appAccessRequired` fits it: 403 without the `apps` wildcard, and
    // "pass" with it. The caller gets the app or the 404 of an unknown ID.
    // A config app that happens to have such an ID is handed back to
    // `appAccessRequired` by the gate.
    // An agent (feature `agents`): only its owner chats with it. Everything
    // else, the feature being off included, is the 404 of an unknown ID.
    if (isAgentId(req.params.appId)) {
      return import('../services/userApps/resolveApp.js')
        .then(({ resolveAppForChat }) => resolveAppForChat(req.params.appId, req.user, { req }))
        .then(found =>
          next(found?.app ? undefined : new ServiceError('NOT_FOUND', 'App not found'))
        )
        .catch(next);
    }
    if (isUserAppId(req.params.appId)) {
      return loadPersonalAppGate()
        .then(gate => gate(appAccessRequired)(req, res, next))
        .catch(next);
    }

    // Check app access permissions whenever a principal exists.
    // resourceAccessRequired() is a safe no-op if req.user.permissions is
    // somehow still missing.
    if (req.user) {
      authDebugService.log('chat-auth-required', 'info', 'Checking app access', {
        url: req.url,
        method: req.method,
        userId: req.user?.id,
        appId: req.params.appId
      });
      return appAccessRequired(req, res, next);
    }

    authDebugService.log(
      'chat-auth-required',
      'info',
      'Proceeding without app access check (no user principal)',
      {
        url: req.url,
        method: req.method,
        hasUser: !!req.user
      }
    );
    next();
  });
}
