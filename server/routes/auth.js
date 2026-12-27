// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  changeOwnPassword,
  isPasswordChangeAllowed,
  loginUser,
  MAX_PASSWORD_LENGTH,
  renewLocalSession
} from '../middleware/localAuth.js';
import {
  getConfiguredProviders,
  createOidcAuthHandler,
  createOidcCallbackHandler,
  configuredProviders
} from '../middleware/oidcAuth.js';
import { loginLdapUser, getConfiguredLdapProviders } from '../middleware/ldapAuth.js';
import {
  processNtlmLogin,
  markNtlmRequested,
  clearNtlmRequested,
  NTLM_REQUESTED_COOKIE
} from '../middleware/ntlmAuth.js';
import { teamsTokenExchange, teamsClientConfig } from '../middleware/teamsAuth.js';
import configCache from '../configCache.js';
import { isRoutingReviewer } from '../services/routing/reviewers.js';
import { isJiraConfigured } from '../services/integrations/jiraConfig.js';
import { cloudStorageStatus } from '../services/integrations/cloudStorageConfig.js';
import { isSearchUiOffered } from '../services/integrations/iFinderSearchUi.js';
import { buildServerPath } from '../utils/basePath.js';
import logger from '../utils/logger.js';
import { isGovernance } from '../utils/authorization.js';
import { ServiceError } from '../utils/ServiceError.js';
import { codeOfStatus } from '../utils/errorResponse.js';
import { recordAuthEvent } from '../telemetry/metrics.js';
import { logAudit } from '../services/AuditLogService.js';
import { buildLoginGroupDetails } from '../utils/loginGroupDetails.js';
import { setAuthCookie, getClearAuthCookieOptions } from '../utils/cookieSettings.js';
import { appendQueryParams } from '../utils/appendQueryParams.js';
import { isValidReturnUrl } from '../utils/oauthReturnUrl.js';
import { buildPublicBaseUrl } from '../utils/publicBaseUrl.js';
import { clearOidcLogoutHint, readOidcLogoutHint } from '../utils/oidcLogoutHint.js';
import {
  LoginLockedError,
  reserveLoginAttempt,
  resolveLockoutConfig,
  settleLoginAttempt
} from '../utils/loginLockout.js';
import { pickRequestLanguage, productName, resolveUiText } from '../utils/uiTextRefs.js';
import {
  EMBED_SESSION_COOKIE,
  isEmbedAuthEnabled,
  isSameOriginRequest,
  serializeClearEmbedSessionCookie,
  serializeEmbedSessionCookie
} from '../utils/embedAuth.js';
import { createOriginGuard } from '../middleware/requestOrigin.js';
import { getDemoCredentialsForLogin } from '../utils/demoAccountPasswords.js';

/**
 * What the login page shows of the demo accounts: their name and password while
 * local sign-in is on and `localAuth.showDemoAccounts` lists them, else nothing.
 * A failure here must not take down the status the whole client waits for.
 */
async function demoAccountsForLogin(localAuthConfig) {
  if (localAuthConfig.enabled !== true || localAuthConfig.showDemoAccounts === false) return [];
  try {
    return await getDemoCredentialsForLogin(localAuthConfig);
  } catch (error) {
    logger.warn('Could not read the demo account passwords for the login page', {
      component: 'Auth',
      error: error.code || error.name
    });
    return [];
  }
}

/**
 * Reduce a client-supplied `returnUrl` to a same-origin path (with query and
 * fragment) that is safe to hand to `res.redirect()`, or `/` when it is not.
 *
 * A same-origin absolute URL is kept as its path, so the redirect can never
 * leave the site. Backslashes are read as slashes (browsers do), and the shared
 * `isValidReturnUrl` check refuses control characters and the protocol-relative
 * `//host` form that would otherwise survive a `startsWith('/')` test.
 *
 * @param {string} rawReturnUrl - Value of the `returnUrl` query parameter
 * @param {import('express').Request} req - Request, for the host to compare with
 * @returns {string} A path starting with a single `/`
 */
export function sameOriginReturnPath(rawReturnUrl, req) {
  let candidate = rawReturnUrl.replaceAll('\\', '/');
  if (/^https?:\/\//i.test(candidate)) {
    try {
      const parsed = new URL(candidate);
      if (parsed.host !== req.get('host')) {
        logger.warn('[Security] Blocked open redirect attempt', {
          component: 'Auth',
          returnUrl: rawReturnUrl
        });
        return '/';
      }
      candidate = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch (error) {
      logger.error('[Security] Invalid return URL', { component: 'Auth', error });
      return '/';
    }
  } else if (!candidate.startsWith('/')) {
    candidate = '/' + candidate;
  }
  if (candidate.startsWith('//') || !isValidReturnUrl(candidate, req)) {
    logger.warn('[Security] Blocked open redirect attempt', {
      component: 'Auth',
      returnUrl: rawReturnUrl
    });
    return '/';
  }
  return candidate;
}

/**
 * Sanitize and validate authentication input
 * @param {string} value - Input value to sanitize
 * @param {string} fieldName - Name of the field for error messages
 * @param {number} maxLength - Maximum allowed length
 * @returns {string} Sanitized value
 * @throws {Error} If validation fails
 */
function sanitizeAuthInput(value, fieldName, maxLength = 255) {
  // Check if value exists and is a string
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value !== 'string') {
    throw new Error(`${fieldName} must be a string`);
  }

  // Trim whitespace
  const trimmed = value.trim();

  // Check if empty after trimming
  if (trimmed.length === 0) {
    return null;
  }

  // Check length constraints
  if (trimmed.length > maxLength) {
    throw new Error(`${fieldName} exceeds maximum length of ${maxLength} characters`);
  }

  // Remove null bytes and control characters that could cause issues
  const sanitized = trimmed
    .replaceAll('\u{0}', '')
    .replaceAll(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');

  return sanitized;
}

/**
 * A refusal of a sign-in route, answered by the global error middleware.
 *
 * @param {number} status - HTTP status
 * @param {string} message - Shown to the caller as `detail` (4xx)
 * @param {{code?: string, details?: object}} [options] - A registry `code` other than the status default, `details`
 * @returns {ServiceError}
 */
/**
 * A password as the sign-in will see it when it is typed again: trimmed and
 * without control characters (`sanitizeAuthInput`). A value that is not a
 * string is passed on for the caller to refuse.
 *
 * @param {*} value - The password from the request body
 * @returns {*} The normalized password, `''` when nothing is left
 */
function asSignInPassword(value) {
  if (typeof value !== 'string') return value;
  // The sign-in refuses a password over the limit before it removes control
  // characters: passed on whole, such a password is refused as too long here too.
  if (value.trim().length > MAX_PASSWORD_LENGTH) return value;
  return sanitizeAuthInput(value, 'Password', MAX_PASSWORD_LENGTH) ?? '';
}

/**
 * Refuses a password change that another site's page sent with the user's
 * cookie: a stream of wrong current passwords would lock the account.
 */
const changePasswordOriginGuard = createOriginGuard({
  action: 'update',
  resource: 'auth',
  resourceIdOf: req => req.user?.id,
  summary: 'Password change refused: request from another origin'
});

function refusal(status, message, { code, details } = {}) {
  return new ServiceError(code ?? codeOfStatus(status), message, { status, details });
}

/**
 * The refusal of a sign-in while the account is locked after repeated failures.
 *
 * @param {number} retryAfterSeconds - Seconds until sign-in is possible again
 * @returns {ServiceError}
 */
function lockedRefusal(retryAfterSeconds) {
  const minutes = Math.ceil(retryAfterSeconds / 60);
  return refusal(
    429,
    `Too many failed sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
    { code: 'RATE_LIMITED', details: { retryAfterMs: retryAfterSeconds * 1000 } }
  );
}

/**
 * What a sign-in route throws for a failure inside its handler. The sign-in routes fail closed:
 * a refusal already thrown passes through, and any other failure answers 401 (never 500), so a
 * failing login can never look like a server fault that is worth retrying or that leaks a cause.
 *
 * @param {Error} error - The failure caught
 * @param {string} context - Log label
 * @param {string} fallback - Message when the failure carries none
 * @returns {ServiceError}
 */
function loginFailure(error, context, fallback) {
  if (error instanceof ServiceError) return error;
  logger.error(context, { component: 'Auth', error });
  return refusal(401, error.message || fallback);
}

export default function registerAuthRoutes(app) {
  /**
   * @swagger
   * /auth/local/login:
   *   post:
   *     summary: Local authentication login (explicit)
   *     description: Authenticates a user with username and password using only local authentication
   *     tags:
   *       - Authentication
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - username
   *               - password
   *             properties:
   *               username:
   *                 type: string
   *                 description: User's username
   *               password:
   *                 type: string
   *                 description: User's password
   *     responses:
   *       200:
   *         description: Login successful
   *       400:
   *         description: Bad request or local auth not enabled
   *       401:
   *         description: Invalid credentials
   *       500:
   *         description: Internal server error
   */
  app.post(buildServerPath('/api/auth/local/login'), async (req, res) => {
    try {
      const platform = configCache.getPlatform() || {};
      const localAuthConfig = platform.localAuth || {};

      const { username, password } = req.body;

      // Sanitize and validate inputs
      let sanitizedUsername;
      let sanitizedPassword;

      try {
        sanitizedUsername = sanitizeAuthInput(username, 'Username', 255);
        sanitizedPassword = sanitizeAuthInput(password, 'Password', 1024);
      } catch (error) {
        throw refusal(400, error.message);
      }

      if (!sanitizedUsername || !sanitizedPassword) {
        throw refusal(400, 'Username and password are required');
      }

      // Check if local authentication is enabled
      if (!localAuthConfig.enabled) {
        throw refusal(
          400,
          'Local authentication is not enabled. Please contact your administrator.'
        );
      }

      // Try local authentication
      let result = null;
      try {
        logger.info('[Auth] Attempting local authentication (explicit)', { component: 'Auth' });
        result = await loginUser(sanitizedUsername, sanitizedPassword, localAuthConfig);
        logger.info('[Auth] Local authentication succeeded', { component: 'Auth' });
        recordAuthEvent('local', 'login_success');
        logAudit({
          req,
          action: 'login',
          resource: 'auth',
          resourceId: result.user?.id,
          summary: 'Local login succeeded',
          source: 'web',
          actor: {
            id: result.user?.id ?? 'unknown',
            username: result.user?.username ?? result.user?.name ?? result.user?.id ?? 'unknown',
            name: result.user?.name ?? result.user?.username ?? result.user?.id ?? 'unknown',
            groups: result.user?.groups || [],
            authenticated: true
          }
        });
      } catch (error) {
        const locked = error instanceof LoginLockedError;
        logger.warn(
          locked ? 'Local login refused: account locked' : 'Local authentication failed',
          {
            component: 'Auth',
            error
          }
        );
        recordAuthEvent('local', 'login_failure');
        logAudit({
          req,
          action: 'login',
          resource: 'auth',
          result: 'failure',
          summary: locked ? 'Local login refused: too many failed attempts' : 'Local login failed',
          source: 'web',
          actor: {
            id: sanitizedUsername,
            username: sanitizedUsername,
            authenticated: false
          }
        });
        if (locked) throw lockedRefusal(error.retryAfterSeconds);
        throw refusal(401, 'Authentication failed. Please check your username and password.');
      }

      // Set HTTP-only cookie for authentication
      setAuthCookie(req, res, result.token, result.expiresIn);
      clearNtlmRequested(res, req); // not a Windows sign-in: no automatic return to it
      // Drop any OIDC logout hint from an earlier login on this browser.
      clearOidcLogoutHint(res, req);

      res.json({ user: result.user, expiresIn: result.expiresIn });
    } catch (error) {
      throw loginFailure(error, 'Local login error', 'Authentication failed');
    }
  });

  /**
   * @swagger
   * /auth/ldap/login:
   *   post:
   *     summary: LDAP authentication login (explicit)
   *     description: Authenticates a user with username and password using only LDAP authentication
   *     tags:
   *       - Authentication
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - username
   *               - password
   *             properties:
   *               username:
   *                 type: string
   *                 description: User's username
   *               password:
   *                 type: string
   *                 description: User's password
   *               provider:
   *                 type: string
   *                 description: Optional LDAP provider name (if multiple LDAP providers are configured)
   *     responses:
   *       200:
   *         description: Login successful
   *       400:
   *         description: Bad request or LDAP auth not enabled
   *       401:
   *         description: Invalid credentials
   *       500:
   *         description: Internal server error
   */
  app.post(buildServerPath('/api/auth/ldap/login'), async (req, res) => {
    try {
      const platform = configCache.getPlatform() || {};
      const ldapAuthConfig = platform.ldapAuth || {};

      const { username, password, provider } = req.body;

      // Sanitize and validate inputs
      let sanitizedUsername;
      let sanitizedPassword;
      let sanitizedProvider;

      try {
        sanitizedUsername = sanitizeAuthInput(username, 'Username', 255);
        sanitizedPassword = sanitizeAuthInput(password, 'Password', 1024);
        sanitizedProvider = sanitizeAuthInput(provider, 'Provider', 100);
      } catch (error) {
        throw refusal(400, error.message);
      }

      if (!sanitizedUsername || !sanitizedPassword) {
        throw refusal(400, 'Username and password are required');
      }

      // Check if LDAP authentication is enabled
      if (!ldapAuthConfig.enabled || !ldapAuthConfig.providers?.length) {
        throw refusal(
          400,
          'LDAP authentication is not enabled. Please contact your administrator.'
        );
      }

      // Failed binds count per username from any address (`ldapAuth.lockout`, same
      // settings as `localAuth.lockout`), so iHub stops binding long before the
      // directory locks the account, and spraying one name from many addresses stops too.
      const lockout = resolveLockoutConfig(ldapAuthConfig);
      const lockKey = `ldap:${sanitizedUsername.trim().toLowerCase()}`;
      const reservation = lockout.enabled ? await reserveLoginAttempt(lockKey, lockout) : null;
      if (reservation?.waitMs > 0) {
        logger.warn('LDAP login refused: account locked', { component: 'Auth' });
        recordAuthEvent('ldap', 'login_failure');
        throw lockedRefusal(Math.ceil(reservation.waitMs / 1000));
      }

      let result = null;
      try {
        // If a specific provider was requested, use it
        if (sanitizedProvider) {
          const ldapProvider = ldapAuthConfig.providers.find(p => p.name === sanitizedProvider);
          if (!ldapProvider) {
            throw refusal(400, `LDAP provider '${sanitizedProvider}' not found`);
          }

          try {
            logger.info('[Auth] Attempting LDAP authentication (explicit)', {
              component: 'Auth',
              provider: sanitizedProvider
            });
            result = await loginLdapUser(sanitizedUsername, sanitizedPassword, ldapProvider);
            logger.info('[Auth] LDAP authentication succeeded', { component: 'Auth' });
            recordAuthEvent('ldap', 'login_success');
          } catch (error) {
            logger.warn('[Auth] LDAP authentication failed', {
              component: 'Auth',
              provider: sanitizedProvider,
              error: error.message
            });
            recordAuthEvent('ldap', 'login_failure');
            logAudit({
              req,
              action: 'login',
              resource: 'auth',
              result: 'failure',
              summary: `LDAP login failed (provider: ${sanitizedProvider})`,
              source: 'web',
              actor: {
                id: sanitizedUsername,
                username: sanitizedUsername,
                authenticated: false
              }
            });
            throw refusal(401, 'Invalid credentials');
          }
        } else {
          // Try each LDAP provider until one succeeds
          for (const ldapProvider of ldapAuthConfig.providers) {
            try {
              logger.info('[Auth] Trying LDAP provider (explicit)', {
                component: 'Auth',
                provider: ldapProvider.name
              });
              result = await loginLdapUser(sanitizedUsername, sanitizedPassword, ldapProvider);
              if (result) {
                logger.info('[Auth] LDAP authentication succeeded', {
                  component: 'Auth',
                  provider: ldapProvider.name
                });
                break;
              }
            } catch (error) {
              logger.warn('[Auth] LDAP provider failed', {
                component: 'Auth',
                provider: ldapProvider.name,
                error: error.message
              });
              // Continue to next provider
            }
          }

          if (!result) {
            recordAuthEvent('ldap', 'login_failure');
            logAudit({
              req,
              action: 'login',
              resource: 'auth',
              result: 'failure',
              summary: 'LDAP login failed',
              source: 'web',
              actor: {
                id: sanitizedUsername,
                username: sanitizedUsername,
                authenticated: false
              }
            });
            throw refusal(401, 'Invalid credentials');
          }
        }
      } finally {
        if (reservation) {
          await settleLoginAttempt(lockKey, lockout, Boolean(result), reservation.shared);
        }
      }

      logAudit({
        req,
        action: 'login',
        resource: 'auth',
        resourceId: result.user?.id,
        summary: 'LDAP login succeeded',
        source: 'web',
        actor: {
          id: result.user?.id ?? 'unknown',
          username: result.user?.username ?? result.user?.name ?? result.user?.id ?? 'unknown',
          name: result.user?.name ?? result.user?.username ?? result.user?.id ?? 'unknown',
          groups: result.user?.groups || [],
          authenticated: true
        },
        details: buildLoginGroupDetails(result.loginGroups)
      });

      // Set HTTP-only cookie for authentication
      setAuthCookie(req, res, result.token, result.expiresIn);
      clearNtlmRequested(res, req); // not a Windows sign-in: no automatic return to it
      // Drop any OIDC logout hint from an earlier login on this browser.
      clearOidcLogoutHint(res, req);

      res.json({ user: result.user, expiresIn: result.expiresIn });
    } catch (error) {
      throw loginFailure(error, 'LDAP login error', 'Authentication failed');
    }
  });

  /**
   * Windows sign-in for the browser (GET). The only page that runs the NTLM
   * handshake: the auth gate sends the browser here, the NTLM middleware
   * negotiates with the domain controller, and this route issues the session
   * cookie and redirects to `returnUrl`. A failed sign-in goes back to the app
   * with `?auth=error`, which the auth gate shows on its login screen.
   */
  app.get(buildServerPath('/api/auth/ntlm/login'), async (req, res) => {
    try {
      const platform = configCache.getPlatform() || {};
      const ntlmAuthConfig = platform.ntlmAuth || {};

      if (!ntlmAuthConfig.enabled) {
        throw refusal(400, 'NTLM authentication is not enabled');
      }
      if (req.ntlmFailure) throw req.ntlmFailure;
      if (!req.ntlm || !req.ntlm.Authenticated) {
        throw refusal(401, 'Windows sign-in did not complete.');
      }

      const result = await processNtlmLogin(req, ntlmAuthConfig);
      recordAuthEvent('ntlm', 'login_success');

      // Set HTTP-only cookie for authentication
      setAuthCookie(req, res, result.token, result.expiresIn);
      // Send this browser back here when its session ends (see /auth/status).
      markNtlmRequested(res, req);
      // Drop any OIDC logout hint from an earlier login on this browser.
      clearOidcLogoutHint(res, req);

      // Validate and sanitize return URL to prevent open redirect attacks
      const rawReturnUrl = req.query.returnUrl;
      let returnUrl;

      if (rawReturnUrl === null || rawReturnUrl === undefined) {
        // No return URL provided, use default
        returnUrl = '/';
      } else if (typeof rawReturnUrl === 'string') {
        returnUrl = sameOriginReturnPath(rawReturnUrl, req);
      } else {
        // Reject array or non-string values to prevent type confusion attacks
        logger.warn('[Security] Invalid return URL type', {
          component: 'Auth',
          type: typeof rawReturnUrl
        });
        throw refusal(400, 'Invalid return URL');
      }

      // Redirect to the validated return path with success indicator, in the query
      // and not inside a #fragment (the auth gate reads it from location.search).
      res.redirect(appendQueryParams(returnUrl, { ntlm: 'success' }));
    } catch (error) {
      // A browser navigation, not an API call: answer with the app and the
      // reason instead of an error document the user would be stranded on.
      recordAuthEvent('ntlm', 'login_failure');
      const failure = loginFailure(error, 'NTLM login error', 'NTLM authentication failed');
      logger.warn('NTLM login failed', { component: 'Auth', code: failure.code });
      res.locals.signInFailed = true; // counts as a failed sign-in (rateLimiting.js)
      res.redirect(
        appendQueryParams(buildServerPath('/'), { auth: 'error', message: failure.message })
      );
    }
  });

  /**
   * NTLM authentication login (POST - for API usage)
   */
  app.post(buildServerPath('/api/auth/ntlm/login'), async (req, res) => {
    try {
      const platform = configCache.getPlatform() || {};
      const ntlmAuthConfig = platform.ntlmAuth || {};

      if (!ntlmAuthConfig.enabled) {
        throw refusal(400, 'NTLM authentication is not enabled');
      }

      if (req.ntlmFailure) throw req.ntlmFailure;
      if (!req.ntlm || !req.ntlm.Authenticated) {
        throw refusal(
          401,
          'NTLM authentication required. This endpoint requires Windows Integrated Authentication.'
        );
      }

      const result = await processNtlmLogin(req, ntlmAuthConfig);
      recordAuthEvent('ntlm', 'login_success');

      logAudit({
        req,
        action: 'login',
        resource: 'auth',
        resourceId: result.user?.id,
        summary: 'NTLM login succeeded',
        source: 'web',
        actor: {
          id: result.user?.id ?? 'unknown',
          username: result.user?.username ?? result.user?.name ?? result.user?.id ?? 'unknown',
          name: result.user?.name ?? result.user?.username ?? result.user?.id ?? 'unknown',
          groups: result.user?.groups || [],
          authenticated: true
        },
        details: buildLoginGroupDetails(result.loginGroups)
      });

      // Set HTTP-only cookie for authentication
      setAuthCookie(req, res, result.token, result.expiresIn);
      markNtlmRequested(res, req);
      // Drop any OIDC logout hint from an earlier login on this browser.
      clearOidcLogoutHint(res, req);

      res.json({ user: result.user, expiresIn: result.expiresIn });
    } catch (error) {
      recordAuthEvent('ntlm', 'login_failure');
      throw loginFailure(error, 'NTLM login error', 'NTLM authentication failed');
    }
  });

  /**
   * Get current user information
   */
  app.get(buildServerPath('/api/auth/user'), (req, res) => {
    if (!req.user || req.user.id === 'anonymous') {
      throw refusal(401, 'Authentication required');
    }

    res.json({
      user: {
        id: req.user.id,
        username: req.user.username,
        name: req.user.name,
        email: req.user.email,
        groups: req.user.groups,
        permissions: req.user.permissions,
        isAdmin: req.user.isAdmin,
        // May read other people's chats: a member of the governance group. Without other
        // admin rights the admin area shows Admin → Governance and nothing else.
        isGovernance: isGovernance(req.user),
        // May review approval requests of model routing (#4515): true for
        // admins too, who review every request.
        isRoutingReviewer: isRoutingReviewer(req.user, configCache.getModelRouting?.() || null),
        authenticated: req.user.authenticated,
        authMethod: req.user.authMethod
      }
    });
  });

  /**
   * @swagger
   * /auth/user/_change-password:
   *   post:
   *     summary: Change the signed-in local user's own password
   *     description: |
   *       Only for users who signed in with a local account, and only while
   *       `localAuth.allowPasswordChange` is on (Admin → Authentication → Local
   *       Authentication). A wrong current password counts towards the account
   *       lockout. The new password ends every other session of the user; this
   *       session gets a new `authToken` cookie.
   *     tags:
   *       - Authentication
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - currentPassword
   *               - newPassword
   *             properties:
   *               currentPassword:
   *                 type: string
   *               newPassword:
   *                 type: string
   *                 minLength: 6
   *     responses:
   *       204:
   *         description: Password changed
   *       400:
   *         description: |
   *           `CURRENT_PASSWORD_INVALID`, `PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG`,
   *           `PASSWORD_UNCHANGED` or `BAD_REQUEST`
   *       401:
   *         description: Not signed in
   *       403:
   *         description: |
   *           `PASSWORD_CHANGE_DISABLED` (the setting is off or the session is not a
   *           local one) or `FORBIDDEN` (the account has no local password)
   *       409:
   *         description: The account was changed in the meantime
   *       429:
   *         description: Locked after too many wrong passwords
   */
  app.post(
    buildServerPath('/api/auth/user/_change-password'),
    changePasswordOriginGuard,
    async (req, res) => {
      if (!req.user || req.user.id === 'anonymous') {
        throw new ServiceError('AUTH_REQUIRED', 'Authentication required');
      }
      const platform = configCache.getPlatform() || {};
      const localAuthConfig = platform.localAuth || {};
      if (!isPasswordChangeAllowed(localAuthConfig) || req.user.authMode !== 'local') {
        throw new ServiceError(
          'PASSWORD_CHANGE_DISABLED',
          'Changing your password is not enabled for this account'
        );
      }

      const { currentPassword, newPassword } = req.body || {};
      try {
        // Stored as the sign-in will compare it: a space at either end would
        // otherwise make the new password one that can never be typed in.
        await changeOwnPassword(
          req.user.id,
          asSignInPassword(currentPassword),
          asSignInPassword(newPassword),
          localAuthConfig
        );
      } catch (error) {
        const locked = error instanceof LoginLockedError;
        const wrongPassword =
          error instanceof ServiceError && error.code === 'CURRENT_PASSWORD_INVALID';
        if (locked || wrongPassword) {
          recordAuthEvent('local', 'password_change_failure');
          logAudit({
            req,
            action: 'update',
            resource: 'auth',
            resourceId: req.user.id,
            result: 'failure',
            summary: locked
              ? 'Password change refused: too many failed attempts'
              : 'Password change failed: wrong current password',
            source: 'web'
          });
        }
        if (locked) throw lockedRefusal(error.retryAfterSeconds);
        throw error;
      }

      recordAuthEvent('local', 'password_change');
      logAudit({
        req,
        action: 'update',
        resource: 'auth',
        resourceId: req.user.id,
        summary: 'Changed own password',
        source: 'web'
      });
      logger.info('Local user changed their password', { component: 'Auth' });

      // The change ended every older session, this one included: carry on with a new one.
      const session = await renewLocalSession(req.user.id, localAuthConfig);
      setAuthCookie(req, res, session.token, session.expiresIn);
      // In a framed iHub the framed-session cookie is read first; it ended too.
      if (req.cookies?.[EMBED_SESSION_COOKIE] && isSameOriginRequest(req)) {
        res.append('Set-Cookie', serializeEmbedSessionCookie(session.token, session.expiresIn));
      }
      res.status(204).end();
    }
  );

  /**
   * Logout (clear cookies and track logout)
   */
  app.post(buildServerPath('/api/auth/logout'), (req, res) => {
    // Presence-only check: whether an OIDC RP-Initiated Logout redirect is
    // needed. Deliberately does not read/parse the cookie's content here - the
    // ID token it carries is only ever touched by GET /api/auth/oidc-logout,
    // never by this JSON-responding endpoint.
    //
    // Presence alone is authoritative because the hint is written on *every*
    // OIDC callback and cleared on every other successful login (see
    // setOidcLogoutHint / clearOidcLogoutHint call sites), so it can only
    // exist for a live OIDC session that has a logoutURL. Deliberately NOT
    // gated on req.user.authMode === 'oidc': the iHub JWT typically expires
    // long before the provider's SSO session, and gating on it would mean a
    // logout after that expiry silently stops ending the provider session -
    // exactly the shared-device case this feature exists for.
    const oidcLogoutRequired = req.cookies?.oidcLogoutHint !== undefined;

    // Clear the authentication cookie
    res.clearCookie('authToken', getClearAuthCookieOptions(req));
    // The session of a framed iHub is a cookie of its own; a logout from the frame ends it.
    res.append('Set-Cookie', serializeClearEmbedSessionCookie());
    // Only clear the hint here when it WON'T be used - i.e. when the client
    // will redirect straight to /?logout=true and never call
    // GET /api/auth/oidc-logout at all. When oidcLogoutRequired is true, that
    // route is the one responsible for reading *and* clearing this cookie (see
    // below) - clearing it here too would delete it before the client's
    // follow-up navigation ever gets to read it, silently downgrading every
    // OIDC logout to a local-only one.
    if (!oidcLogoutRequired) {
      clearOidcLogoutHint(res, req);
    }
    recordAuthEvent(req.user?.authMode || 'unknown', 'logout');
    if (req.user && req.user.id !== 'anonymous') {
      logAudit({
        req,
        action: 'logout',
        resource: 'auth',
        resourceId: req.user.id,
        summary: 'Logout',
        source: 'web'
      });
    }

    // Forget the NTLM choice to prevent auto-relogin
    clearNtlmRequested(res, req);

    // Log the event for analytics
    if (req.user && req.user.id !== 'anonymous') {
      logger.info('User logged out', { component: 'Auth' });
    }

    res.json({ oidcLogoutRequired });
  });

  /**
   * Get authentication status and configuration
   */
  app.get(buildServerPath('/api/auth/status'), async (req, res) => {
    const platform = configCache.getPlatform() || {};
    const authConfig = platform.auth || {};
    const proxyAuthConfig = platform.proxyAuth || {};
    const localAuthConfig = platform.localAuth || {};
    const oidcAuthConfig = platform.oidcAuth || {};
    const ldapAuthConfig = platform.ldapAuth || {};
    const ntlmAuthConfig = platform.ntlmAuth || {};

    // Check for auto-redirect scenario
    const enabledAuthMethods = [
      proxyAuthConfig.enabled,
      localAuthConfig.enabled,
      oidcAuthConfig.enabled,
      ldapAuthConfig.enabled,
      ntlmAuthConfig.enabled,
      platform.anonymousAuth?.enabled
    ].filter(Boolean).length;

    const oidcProviders = getConfiguredProviders();
    const enabledOidcProviders = oidcProviders.filter(p => p.enabled !== false);
    const autoRedirectProvider = enabledOidcProviders.find(p => p.autoRedirect === true);

    // Don't auto-redirect if this request comes from an OIDC callback or admin route
    const isOidcCallback = req.headers.referer && req.headers.referer.includes('/api/auth/oidc/');
    const isAdminRoute = req.headers.referer && req.headers.referer.includes('/admin');

    // Auto-redirect should happen if:
    // 1. Only OIDC is enabled (no anonymous, local, or proxy)
    // 2. There's exactly one OIDC provider enabled
    // 3. That provider has autoRedirect set to true
    // 4. Not an OIDC callback or admin route
    const shouldAutoRedirect =
      enabledAuthMethods === 1 &&
      oidcAuthConfig.enabled &&
      enabledOidcProviders.length === 1 &&
      autoRedirectProvider &&
      !isOidcCallback &&
      !isAdminRoute;

    // Windows sign-in runs only on its login page, so a signed-out browser is
    // sent there: always when NTLM is the only way in, and otherwise when this
    // browser signed in with Windows before (until it logs out).
    const signedIn = Boolean(req.user && req.user.id !== 'anonymous');
    const shouldNtlmRedirect =
      !signedIn &&
      ntlmAuthConfig.enabled === true &&
      (enabledAuthMethods === 1 || req.cookies?.[NTLM_REQUESTED_COOKIE] === '1');

    let autoRedirect = null;
    if (shouldAutoRedirect) {
      autoRedirect = {
        provider: autoRedirectProvider.name,
        url: `/api/auth/oidc/${autoRedirectProvider.name}`
      };
    } else if (shouldNtlmRedirect) {
      autoRedirect = { provider: 'ntlm', url: buildServerPath('/api/auth/ntlm/login') };
    }

    const status = {
      authMode: authConfig.mode || 'proxy',
      anonymousAuth: {
        enabled: platform.anonymousAuth?.enabled ?? false,
        defaultGroups: platform.anonymousAuth?.defaultGroups || ['anonymous']
      },
      authenticated: req.user && req.user.id !== 'anonymous',
      // The token the client sent as `Authorization: Bearer` was not accepted
      // (expired, another installation's, its user or sign-in method gone); any
      // session came from the cookie (see jwtAuth). The client drops the stored
      // token so it stops sending it.
      bearerTokenRejected: req.bearerTokenRejected === true,
      autoRedirect,
      // iHub may be signed in to from a frame of another site, through a popup.
      embedSignIn: isEmbedAuthEnabled(platform),
      user:
        req.user && req.user.id !== 'anonymous'
          ? {
              id: req.user.id,
              username: req.user.username,
              name: req.user.name,
              email: req.user.email,
              groups: req.user.groups,
              // Expose resolved permissions so the client can distinguish a
              // content admin (permissions.contentAdmin) from a full admin
              // (isAdmin). Without this the admin sidebar can't filter its
              // sections and the user menu can't show the admin link for
              // content-admin-only users (issue #1923). Mirrors /api/auth/user.
              permissions: req.user.permissions,
              isAdmin: req.user.isAdmin,
              isGovernance: isGovernance(req.user),
              // May review approval requests of model routing (#4515); true for
              // admins too. Without other admin rights the admin area shows
              // Approval requests and nothing else.
              isRoutingReviewer: isRoutingReviewer(
                req.user,
                configCache.getModelRouting?.() || null
              ),
              authMethod: req.user.authMethod,
              // Whether this user may change their own password (a local
              // session while `localAuth.allowPasswordChange` is on).
              canChangePassword:
                req.user.authMode === 'local' && isPasswordChangeAllowed(localAuthConfig)
            }
          : null,
      authMethods: {
        // Only whether proxy auth is on: the header names are not public.
        proxy: {
          enabled: proxyAuthConfig.enabled ?? false
        },
        local: {
          enabled: localAuthConfig.enabled ?? false,
          showDemoAccounts: localAuthConfig.showDemoAccounts ?? true,
          // The demo accounts with the password this installation generated or
          // was given, while the login page lists them; [] otherwise.
          demoAccounts: await demoAccountsForLogin(localAuthConfig),
          // Whether a local user may change their own password (settings page).
          allowPasswordChange: isPasswordChangeAllowed(localAuthConfig)
        },
        oidc: {
          enabled: oidcAuthConfig.enabled ?? false,
          providers: oidcProviders
        },
        ldap: {
          enabled: ldapAuthConfig.enabled ?? false,
          providers: getConfiguredLdapProviders()
        },
        ntlm: {
          enabled: ntlmAuthConfig.enabled ?? false,
          domain: ntlmAuthConfig.domain
        }
      },
      // The storage providers (no secrets): every installation of Office 365,
      // Google Drive and Nextcloud the user's groups grant
      // (`permissions.integrations`), with its installation id and definition
      // id so the chat can match an app's bindings (`cloudStorage.enabled`,
      // `cloudStorage.providers[]`).
      cloudStorage: cloudStorageStatus(req.user),
      // The iFinder search page (/search), for the sidebar link: whether it is
      // set up and this user's groups grant iFinder. Where iFinder is goes to
      // them on /api/integrations/ifinder/search-ui.
      ifinderSearch: { enabled: isSearchUiOffered(req.user) },
      // Expose Jira integration status (no secrets)
      jira: {
        enabled: isJiraConfigured()
      },
      // UI hints for the pre-auth gate (no sensitive data)
      gateUI: (() => {
        const uiConfig = configCache.getUI()?.data || {};
        // The title is usually `$t(product.name)`: resolved in the reader's language.
        const language = pickRequestLanguage(req);
        const appName = resolveUiText(uiConfig.title, language, productName(language));
        const logoUrl = uiConfig.header?.logo?.url || null;
        const headerColor = uiConfig.header?.defaultColor || null;
        return { appName, logoUrl, primaryColor: headerColor };
      })(),
      // Setup wizard state — default true so existing installs are never blocked
      setup: {
        configured: platform.setup?.configured ?? true,
        disabled: platform.setup?.disabled === true
      }
    };

    // Who is signed in changes with every login and logout: no cache may keep it.
    res.set('Cache-Control', 'no-store');
    res.json(status);
  });

  /**
   * OIDC authentication initiation
   * GET /api/auth/oidc/:provider
   */
  app.get(buildServerPath('/api/auth/oidc/:provider'), (req, res, next) => {
    const providerName = req.params.provider;
    const handler = createOidcAuthHandler(providerName);
    handler(req, res, next);
  });

  /**
   * OIDC authentication callback
   * GET /api/auth/oidc/:provider/callback
   */
  app.get(buildServerPath('/api/auth/oidc/:provider/callback'), (req, res, next) => {
    const providerName = req.params.provider;
    const handler = createOidcCallbackHandler(providerName);
    handler(req, res, next);
  });

  /**
   * OIDC RP-Initiated Logout redirect (https://openid.net/specs/openid-connect-rpinitiated-1_0.html)
   * GET /api/auth/oidc-logout
   *
   * Reads the hint stashed in the httpOnly oidcLogoutHint cookie (set on OIDC
   * login, see createOidcCallbackHandler) and redirects the browser to the
   * provider's end_session_endpoint so it also terminates its own SSO session,
   * not just iHub's local one. Always safe to hit directly: with no usable hint
   * it just falls back to the normal post-logout landing page. Not gated behind
   * auth - it's an exit point of the auth flow, like the OIDC routes above, not
   * a protected resource.
   *
   * The hint cookie is SameSite=Strict (see utils/oidcLogoutHint.js), so a
   * cross-site navigation to this URL never carries one and can only ever reach
   * the local fallback below - it cannot force a global SSO logout at the user's
   * IdP, nor burn the hint to downgrade this session's real logout.
   *
   * Note: this is a plain top-level navigation target (the client redirects the
   * whole page here via window.location.href), never called via fetch/XHR - the
   * ID token must never travel through a JS-readable response body, only
   * through this httpOnly cookie and the Location header of the 302 below.
   */
  app.get(buildServerPath('/api/auth/oidc-logout'), (req, res) => {
    const fallbackUrl = `${buildServerPath('/')}?logout=true`;

    const { present, parseError, hint } = readOidcLogoutHint(req);

    clearOidcLogoutHint(res, req);

    if (!present) {
      // Expected whenever this URL is opened without going through
      // POST /api/auth/logout first (e.g. a stale bookmark, a cross-site
      // navigation, or a browser that dropped the cookie between the two
      // requests) - not an error.
      logger.info('OIDC logout redirect requested with no hint cookie - local logout only', {
        component: 'Auth'
      });
      return res.redirect(fallbackUrl);
    }

    // A hint means this really is the second half of a logout, and a hint can
    // only arrive on a same-site navigation (SameSite=Strict). Clear the iHub
    // session too, so the endpoint can never end the provider session while
    // leaving iHub signed in - and so that this doesn't double as a cross-site
    // forced logout for iHub itself, which an unconditional clear would.
    res.clearCookie('authToken', getClearAuthCookieOptions(req));

    if (parseError) {
      logger.warn('OIDC logout hint cookie was present but not valid JSON - falling back', {
        component: 'Auth'
      });
      return res.redirect(fallbackUrl);
    }

    const provider = hint?.provider ? configuredProviders.get(hint.provider) : null;
    if (!provider) {
      // The provider referenced by the cookie is no longer configured - most
      // likely removed or renamed since the user logged in.
      logger.warn('OIDC logout hint referenced an unknown provider - falling back', {
        component: 'Auth',
        providerName: hint?.provider
      });
      return res.redirect(fallbackUrl);
    }
    if (!provider.logoutURL) {
      // Most likely logoutURL was unset on this provider after the user logged
      // in (the hint cookie is only ever set while it was configured).
      logger.warn('OIDC logout hint referenced a provider without logoutURL - falling back', {
        component: 'Auth',
        providerName: provider.name
      });
      return res.redirect(fallbackUrl);
    }
    // The spec requires the request to identify the client, via id_token_hint
    // (RECOMMENDED) or client_id. The hint carries no ID token when it was too
    // large to store (see setOidcLogoutHint); client_id alone still terminates
    // the session, so only give up when neither is available.
    if (!hint.idToken && !provider.clientId) {
      logger.warn(
        'OIDC logout hint has neither an idToken nor a configured clientId - falling back',
        { component: 'Auth', providerName: provider.name }
      );
      return res.redirect(fallbackUrl);
    }

    // logoutURL isn't validated at save time (platformConfigSchema is only used
    // for schema export, not enforced by the admin config save route), so a
    // malformed value can reach here - guard the same way as every other
    // invalid-state branch above rather than letting new URL() throw.
    let logoutUrl;
    try {
      logoutUrl = new URL(provider.logoutURL);
    } catch {
      logger.warn('OIDC provider logoutURL is not a valid URL - falling back', {
        component: 'Auth',
        providerName: provider.name
      });
      return res.redirect(fallbackUrl);
    }
    // new URL() happily parses `javascript:` and friends, and an unresolved
    // `${VAR}` placeholder (configCache keeps those verbatim and only warns)
    // parses as a perfectly legal host - both would send the browser somewhere
    // useless. Take the same graceful fallback instead.
    if (logoutUrl.protocol !== 'https:' && logoutUrl.protocol !== 'http:') {
      logger.warn('OIDC provider logoutURL is not an http(s) URL - falling back', {
        component: 'Auth',
        providerName: provider.name,
        protocol: logoutUrl.protocol
      });
      return res.redirect(fallbackUrl);
    }
    if (provider.logoutURL.includes('${')) {
      logger.warn(
        'OIDC provider logoutURL still contains an unresolved ${VAR} placeholder - ' +
          'falling back. Set the environment variable it references.',
        { component: 'Auth', providerName: provider.name }
      );
      return res.redirect(fallbackUrl);
    }

    // Where the provider sends the browser after it has logged the user out.
    // `?logout=true` is load-bearing: it is what stops the client from
    // immediately auto-redirecting back into the provider on `autoRedirect`
    // deployments (see AuthContext / auth-gate). Providers that match
    // post-logout URIs exactly and reject query strings need
    // postLogoutRedirectURL set to whatever they will accept instead.
    //
    // Default uses the shared X-Forwarded-Host-aware helper, not req.get('host')
    // directly: in dev, Vite proxies /api/* to this server with changeOrigin (see
    // vite.config.js), which rewrites Host to localhost:3000 - the backend port,
    // not the SPA the browser actually needs to land back on (localhost:5173).
    // Vite compensates by setting X-Forwarded-Host to the real browser host,
    // which buildPublicBaseUrl() already knows to prefer.
    const postLogoutRedirectUri =
      provider.postLogoutRedirectURL || `${buildPublicBaseUrl(req)}/?logout=true`;

    if (hint.idToken) {
      logoutUrl.searchParams.set('id_token_hint', hint.idToken);
    }
    logoutUrl.searchParams.set('post_logout_redirect_uri', postLogoutRedirectUri);
    if (provider.clientId) {
      logoutUrl.searchParams.set('client_id', provider.clientId);
    }

    // Log the target host/path only - never the query string, which carries
    // id_token_hint.
    logger.info('OIDC RP-Initiated Logout redirect issued', {
      component: 'Auth',
      providerName: provider.name,
      endSessionHost: logoutUrl.host,
      hasIdTokenHint: !!hint.idToken,
      postLogoutRedirectUri
    });

    res.redirect(logoutUrl.toString());
  });

  /**
   * Teams SSO token exchange
   * POST /api/auth/teams/exchange
   */
  app.post(buildServerPath('/api/auth/teams/exchange'), teamsTokenExchange);

  /**
   * Teams client configuration (public Azure AD client/tenant IDs)
   * GET /api/auth/teams/client-config
   */
  app.get(buildServerPath('/api/auth/teams/client-config'), teamsClientConfig);
}
