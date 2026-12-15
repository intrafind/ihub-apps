// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  loadOAuthClients,
  findClientById,
  updateClientLastUsed
} from '../utils/oauthClientManager.js';
import { buildPolicyCimdClient } from '../utils/oauthClientResolver.js';
import { isClientIdUrl } from '../utils/clientIdMetadata.js';
import { isPersonalKeyExpired, isPersonalKeysEnabled } from '../utils/personalApiKeyManager.js';
import { isCurrentKeyGeneration } from '../utils/oauthTokenService.js';
import { ownerUser, resolveTokenUser, userRecordState } from '../utils/tokenUser.js';
import { isCurrentSessionGeneration } from '../utils/localSessionGeneration.js';
import { verifyJwt, decodeJwt } from '../utils/tokenService.js';
import { currentSessionGroups, currentSnapshotGroups } from '../utils/sessionGroups.js';
import { recordAuthEvent } from '../telemetry/metrics.js';
import configCache from '../configCache.js';
import logger from '../utils/logger.js';
import { userLogFields } from '../telemetry/identity.js';
import { getClearAuthCookieOptions } from '../utils/cookieSettings.js';
import { oauthClientsFile } from '../utils/contentsPath.js';
import {
  EMBED_SESSION_COOKIE,
  isSameOriginRequest,
  serializeClearEmbedSessionCookie
} from '../utils/embedAuth.js';

import { ServiceError } from '../utils/ServiceError.js';
/**
 * Answer a request whose token is validly signed but whose user is gone.
 *
 * The 401 revokes the session, but the `authToken` cookie is httpOnly, so only
 * this response can drop it. Left in place it fails every later request,
 * including the ones that would let the person sign in again, until it
 * expires. The auth endpoints (status, logins, logout) therefore carry on as
 * if there were no token at all: that is exactly what a visitor without a
 * cookie gets there, so nothing is granted that anonymous access does not
 * already allow, and the client can show its sign-in.
 *
 * @param {Object} req - Express request
 * @param {Object} res - Express response
 * @param {Function} next - Express next function
 * @param {string} source - Where the token came from, for the log line
 * @param {string} userId - The subject the token carries
 * @param {Function} dropCookie - Drops the session cookie if it holds this token
 */
function rejectDeletedUser(req, res, next, source, userId, dropCookie) {
  logger.warn(`JWT Auth token rejected: ${source} user not found`, {
    component: 'JwtAuth',
    ...userLogFields(userId)
  });
  dropCookie();
  // The sign-in endpoints, and the popup page of the sign-in in a frame, carry on as if there
  // were no token: they are where a person signs in again.
  if (req.path.startsWith('/api/auth/') || req.path.startsWith('/embed-auth/')) {
    return next();
  }
  return res.status(401).json({
    error: 'invalid_token',
    error_description: 'User account no longer exists'
  });
}

/**
 * Answer a request whose token stands for a user that is gone (see
 * {@link rejectDeletedUser}) or disabled (403).
 *
 * @param {Object} req - Express request
 * @param {Object} res - Express response
 * @param {Function} next - Express next function
 * @param {'missing'|'disabled'} state - From `userRecordState`
 * @param {string} source - Where the token came from, for the log line
 * @param {string} userId - The subject the token carries
 * @param {Function} dropCookie - Drops the session cookie if it holds this token
 */
function answerUnusableUser(req, res, next, state, source, userId, dropCookie) {
  if (state === 'missing') {
    return rejectDeletedUser(req, res, next, source, userId, dropCookie);
  }
  logger.warn(`JWT Auth token rejected: ${source} user account disabled`, {
    component: 'JwtAuth',
    ...userLogFields(userId)
  });
  return res.status(403).json({
    error: 'access_denied',
    error_description: 'User account has been disabled'
  });
}

/**
 * The session cookie to try when the token in the Authorization header turns
 * out to be unusable, or null.
 *
 * Browsers that signed in before the OIDC callback stopped putting the token in
 * the redirect URL still keep that token in localStorage, and the web client
 * sends it as `Authorization: Bearer` on every request. Once it has expired, or
 * its user or sign-in method is gone, it must not hide the session cookie the
 * browser sends along with it: the person signs in at the identity provider,
 * gets a fresh cookie, and is still shown the login screen, round after round.
 *
 * Only for our own session tokens. An OAuth token (Office add-in, browser
 * extension, API clients) keeps its own answers, so its client refreshes it and
 * its per-client restrictions are never swapped for the cookie's full session.
 * The claim is read without verifying the token: falling back grants nothing a
 * request without the header would not get, since the browser sends the cookie
 * either way.
 *
 * @param {string} headerToken - Token from the Authorization header
 * @param {string|null} cookieToken - Token from the `authToken` cookie
 * @returns {string|null}
 */
function sessionCookieFallback(headerToken, cookieToken) {
  if (!cookieToken || cookieToken === headerToken) return null;
  const authMode = decodeJwt(headerToken)?.payload?.authMode;
  if (typeof authMode === 'string' && authMode.startsWith('oauth_')) return null;
  return cookieToken;
}

/**
 * JWT authentication middleware
 * Validates JWT tokens issued by our system regardless of auth mode (local, oidc, etc.)
 */
export default async function jwtAuthMiddleware(req, res, next) {
  if (req.user && req.user.id !== 'anonymous') {
    return next();
  }

  // Check for token in Authorization header first, then fall back to cookie.
  // Explicit Bearer tokens (e.g. from the Office add-in OAuth flow) must take precedence
  // over the main-app session cookie so that the correct auth mode is used.
  // SSE connections cannot send custom headers and rely on the cookie, but they also
  // never send an Authorization header, so this order is safe for both.
  // A header token that turns out unusable hands over to the cookie, see
  // sessionCookieFallback().
  const authHeader = req.headers.authorization;
  const headerToken =
    authHeader && authHeader.startsWith('Bearer ') ? authHeader.substring(7) : null;
  // The session cookie of a framed iHub (see utils/embedAuth.js). It is
  // `SameSite=None`, so unlike `authToken` the browser does not keep a forged
  // request from carrying it: it counts only for requests the iHub page itself
  // made. Any other request is answered as if the cookie were not there.
  const embedToken = req.cookies?.[EMBED_SESSION_COOKIE];
  const framedSessionToken = embedToken && isSameOriginRequest(req) ? embedToken : null;
  const cookieToken = framedSessionToken || req.cookies?.authToken || null;

  if (headerToken) {
    return authenticateToken(req, res, next, headerToken, {
      fromHeader: true,
      cookieFallback: sessionCookieFallback(headerToken, cookieToken)
    });
  }
  if (cookieToken) {
    return authenticateToken(req, res, next, cookieToken, { fromHeader: false });
  }
  return next(); // No token, continue as anonymous
}

/**
 * Authenticate the request with one token.
 *
 * @param {Object} req - Express request
 * @param {Object} res - Express response
 * @param {Function} next - Express next function
 * @param {string} token - The token to check
 * @param {Object} options
 * @param {boolean} options.fromHeader - The token came in the Authorization header
 * @param {string|null} [options.cookieFallback] - Session cookie to try when the
 *   token is unusable
 */
async function authenticateToken(req, res, next, token, { fromHeader, cookieFallback = null }) {
  // The cookie is httpOnly, so only a response can end it, and only when it is
  // this token that is dead: a stale header token says nothing about the cookie
  // sent next to it, and dropping that would sign the person out.
  const dropCookie = () => {
    if (req.cookies?.authToken === token) {
      res.clearCookie('authToken', getClearAuthCookieOptions(req));
    } else if (req.cookies?.[EMBED_SESSION_COOKIE] === token) {
      res.append('Set-Cookie', serializeClearEmbedSessionCookie());
    }
  };

  // This token gives no identity. A stale session token in the header hands over
  // to the session cookie; anything else is answered as before. The flag tells
  // /api/auth/status to have the client forget the token it sent.
  const unusable = answer => {
    if (fromHeader) req.bearerTokenRejected = true;
    if (cookieFallback) {
      logger.info('JWT Auth: Authorization token unusable, using the session cookie', {
        component: 'JwtAuth'
      });
      return authenticateToken(req, res, next, cookieFallback, { fromHeader: false });
    }
    return answer();
  };

  const refuseUser = (userRecord, source, userId) =>
    unusable(() =>
      answerUnusableUser(
        req,
        res,
        next,
        userRecordState(userRecord),
        source,
        userRecord?.id || userId,
        dropCookie
      )
    );

  const platform = configCache.getPlatform() || {};

  try {
    // Peek at the token first to determine the correct audience for verification.
    // OAuth authorization_code tokens use the client ID as audience instead of 'ihub-apps'.
    // Checking this upfront avoids a spurious verification failure (and log warning)
    // for every Outlook add-in request.
    let decoded = null;
    const peeked = decodeJwt(token);

    if (
      peeked?.payload?.authMode === 'oauth_authorization_code' &&
      peeked?.payload?.aud &&
      peeked.payload.aud !== 'ihub-apps'
    ) {
      // Verify the audience against registered OAuth clients before trusting it.
      // This prevents an attacker from using an arbitrary audience claim to influence verification.
      const oauthConfig = platform.oauth || {};
      if (oauthConfig.enabled?.clients) {
        try {
          const clientsFilePath = oauthClientsFile(oauthConfig);
          // A client identified by a metadata document has a policy record in
          // the same store, so bare store presence would accept its audience
          // while skipping the four conditions that are not `record.active`.
          // Ask the resolver instead: it returns null unless CIMD is on, the
          // host is allowed and not blocked, and the client is approved.
          const audienceIsKnown = isClientIdUrl(peeked.payload.aud)
            ? buildPolicyCimdClient(peeked.payload.aud, platform) !== null
            : !!loadOAuthClients(clientsFilePath).clients[peeked.payload.aud];
          if (audienceIsKnown) {
            decoded = verifyJwt(token, { audience: peeked.payload.aud });
          }
        } catch {
          // If we can't load clients, fall through to standard verification
        }
      }
    }

    // Standard verification for all other tokens (or if client-audience path didn't match)
    if (!decoded) {
      decoded = verifyJwt(token);
    }

    if (!decoded) {
      logger.warn('JWT Auth: Token verification failed', { component: 'JwtAuth' });
      return unusable(() => next()); // Invalid token, continue as anonymous
    }

    // Debug: Log JWT payload in development
    if (process.env.NODE_ENV === 'development') {
      logger.debug('JWT user authenticated', {
        component: 'JwtAuth',
        ...userLogFields(decoded.sub || decoded.username || decoded.id),
        authMode: decoded.authMode,
        method: req.method,
        path: req.path
      });
    }

    const now = Math.floor(Date.now() / 1000);
    if (decoded.exp && decoded.exp < now) {
      return unusable(() => {
        // For /api/auth/status endpoint, don't return 401 on expired token
        // Allow the endpoint to respond with proper auth status and auto-redirect info
        if (req.path === '/api/auth/status') {
          logger.info('JWT Auth: Token expired, continuing to status endpoint', {
            component: 'JwtAuth'
          });
          return next();
        }

        // Passed to `next`: this runs in a callback, where a throw would not reach Express.
        return next(
          new ServiceError('TOKEN_EXPIRED', 'Your session has expired. Please log in again.')
        );
      });
    }

    // Create user object based on token payload
    let user;
    if (
      decoded.authMode === 'oauth_client_credentials' ||
      decoded.authMode === 'oauth_static_api_key'
    ) {
      // OAuth client credentials - this is a machine-to-machine token
      // Validate that the client is still active and token was issued after last rotation
      const oauthConfig = platform.oauth || {};
      if (oauthConfig.enabled?.clients) {
        try {
          const clientsFilePath = oauthClientsFile(oauthConfig);
          const clientsConfig = loadOAuthClients(clientsFilePath);
          const client = findClientById(clientsConfig, decoded.client_id);

          if (!client) {
            logger.warn('OAuth token rejected: client not found', {
              component: 'JwtAuth',
              clientId: decoded.client_id
            });
            return res.status(401).json({
              error: 'invalid_token',
              error_description: 'OAuth client no longer exists'
            });
          }

          if (!client.active) {
            logger.warn('OAuth token rejected: client suspended', {
              component: 'JwtAuth',
              clientId: decoded.client_id
            });
            return res.status(403).json({
              error: 'access_denied',
              error_description: 'OAuth client has been suspended'
            });
          }

          // Check if token was issued before the last secret rotation
          if (client.lastRotated) {
            const tokenIssuedAt = decoded.iat * 1000; // Convert to milliseconds
            const lastRotatedAt = new Date(client.lastRotated).getTime();

            if (tokenIssuedAt < lastRotatedAt) {
              logger.warn('OAuth token rejected: issued before secret rotation', {
                component: 'JwtAuth',
                clientId: decoded.client_id,
                tokenIssuedAt: new Date(tokenIssuedAt).toISOString(),
                lastRotated: client.lastRotated
              });
              return res.status(401).json({
                error: 'invalid_token',
                error_description: 'Token was issued before the last secret rotation'
              });
            }
          }

          // Permissions are retrieved from the client config, not the token
          // This allows revoking access without invalidating tokens
          user = {
            id: decoded.client_id,
            username: decoded.client_name || decoded.client_id,
            name: decoded.client_name || decoded.client_id,
            email: '', // OAuth clients don't have email
            groups: decoded.groups || ['oauth_clients'],
            authMode: decoded.authMode,
            timestamp: Date.now(),
            // OAuth-specific fields
            isOAuthClient: true,
            scopes: decoded.scopes || [],
            allowedApps: client.allowedApps || [],
            allowedModels: client.allowedModels || [],
            allowedPrompts: client.allowedPrompts || [],
            staticKey: decoded.static_key || false
          };
        } catch (loadError) {
          logger.error('OAuth failed to validate client status', {
            component: 'JwtAuth',
            error: loadError
          });
          // Continue anyway to avoid breaking on config errors
          user = {
            id: decoded.client_id,
            username: decoded.client_name || decoded.client_id,
            name: decoded.client_name || decoded.client_id,
            email: '',
            groups: decoded.groups || ['oauth_clients'],
            authMode: decoded.authMode,
            timestamp: Date.now(),
            isOAuthClient: true,
            scopes: decoded.scopes || [],
            allowedApps: [],
            allowedModels: [],
            allowedPrompts: [],
            staticKey: decoded.static_key || false
          };
        }
      } else {
        // OAuth clients not enabled, but token is OAuth type - reject
        logger.warn('OAuth token rejected: OAuth clients not enabled', { component: 'JwtAuth' });
        dropCookie();
        if (req.path === '/api/auth/status') {
          return next(); // Continue as anonymous — let status endpoint return available auth methods
        }
        return res.status(401).json({
          error: 'invalid_token',
          error_description: 'OAuth clients are not enabled'
        });
      }
    } else if (decoded.authMode === 'oauth_personal_key') {
      // Personal API key - a user minted this for themselves from the
      // integrations page. The token carries no identity of its own: the acting
      // user is resolved from the backing client on every request, so revoking
      // the key, suspending it, or turning the feature off cuts access at once.
      if (!isPersonalKeysEnabled(platform)) {
        logger.warn('Personal API key rejected: feature not enabled', { component: 'JwtAuth' });
        return res.status(401).json({
          error: 'invalid_token',
          error_description: 'Personal API keys are not enabled'
        });
      }

      let client;
      try {
        const clientsFilePath = oauthClientsFile(platform.oauth);
        const clientsConfig = loadOAuthClients(clientsFilePath);

        // loadOAuthClients() catches internally and returns a safe empty config
        // with metadata.error set. Fail closed rather than reporting the key as
        // unknown, which would read like a revocation that never happened.
        if (clientsConfig?.metadata?.error) {
          logger.error('OAuth clients configuration unavailable for personal key', {
            component: 'JwtAuth',
            clientId: decoded.client_id,
            loaderError: clientsConfig.metadata.error
          });
          return res.status(503).json({
            error: 'service_unavailable',
            error_description: 'Unable to validate the API key. Please try again later.'
          });
        }

        client = findClientById(clientsConfig, decoded.client_id);
      } catch (loadError) {
        logger.error('Failed to load OAuth clients for personal key', {
          component: 'JwtAuth',
          error: loadError
        });
        return res.status(503).json({
          error: 'service_unavailable',
          error_description: 'Unable to validate the API key. Please try again later.'
        });
      }

      if (!client || client.personal !== true || client.ownerUserId !== decoded.sub) {
        logger.warn('Personal API key rejected: key revoked or not owned by the token subject', {
          component: 'JwtAuth',
          clientId: decoded.client_id
        });
        return res.status(401).json({
          error: 'invalid_token',
          error_description: 'API key has been revoked'
        });
      }

      if (!client.active) {
        logger.warn('Personal API key rejected: key suspended', {
          component: 'JwtAuth',
          clientId: decoded.client_id
        });
        return res.status(403).json({
          error: 'access_denied',
          error_description: 'API key has been suspended'
        });
      }

      // A key is its owner's credential: it ends with the owner (deleting a user
      // removes their keys too, this covers a removal that did not get that far)
      // and is suspended while the owner is.
      const { state: ownerState, record: ownerRecord } = await ownerUser(
        platform,
        client.ownerUserId
      );
      if (ownerState === 'unavailable') {
        return res.status(503).json({
          error: 'service_unavailable',
          error_description: 'Unable to validate the API key. Please try again later.'
        });
      }
      if (ownerState !== 'active') {
        logger.warn('Personal API key rejected: its owner is gone or disabled', {
          component: 'JwtAuth',
          clientId: decoded.client_id,
          ownerState
        });
        return ownerState === 'missing'
          ? res.status(401).json({
              error: 'invalid_token',
              error_description: 'The owner of this API key no longer exists'
            })
          : res.status(403).json({
              error: 'access_denied',
              error_description: 'The owner of this API key has been disabled'
            });
      }

      // The API key JWT carries its own `exp`, already verified, so its
      // lifetime needs no second opinion from the store. A token exchanged from
      // this key's client credentials has a short lifetime of its own that can
      // outlast the key, so for those the key's expiry is what keeps
      // `maxExpirationDays` binding.
      if (!decoded.static_key && isPersonalKeyExpired(client)) {
        logger.warn('Personal API key rejected: key expired', {
          component: 'JwtAuth',
          clientId: decoded.client_id
        });
        return res.status(401).json({
          error: 'invalid_token',
          error_description: 'API key has expired'
        });
      }

      // Rotating a key invalidates every credential issued for an earlier
      // generation. A counter rather than a timestamp: `iat` has second
      // granularity, so a credential minted in the same second as the rotation
      // that replaced it compares equal and would survive.
      if (!isCurrentKeyGeneration(decoded, client)) {
        logger.warn('Personal API key rejected: issued before the last rotation', {
          component: 'JwtAuth',
          clientId: decoded.client_id
        });
        return res.status(401).json({
          error: 'invalid_token',
          error_description: 'API key was issued before the last rotation'
        });
      }

      user = {
        id: client.ownerUserId,
        username: client.ownerUsername || client.ownerUserId,
        name: client.ownerName || client.ownerUsername || client.ownerUserId,
        email: client.ownerEmail || '',
        // The owner's groups as users.json assigns them now (utils/sessionGroups.js).
        groups: currentSnapshotGroups(
          { groups: client.ownerGroups, manualGroups: client.ownerManualGroups },
          ownerRecord
        ).groups,
        authMode: 'oauth_personal_key',
        timestamp: Date.now(),
        isPersonalApiKey: true,
        clientId: client.clientId,
        scopes: decoded.scopes || [],
        // Same filter semantics as an authorization-code token: an empty list
        // means the owner's group permissions apply unchanged.
        clientAllowedApps: Array.isArray(client.allowedApps) ? client.allowedApps : [],
        clientAllowedModels: Array.isArray(client.allowedModels) ? client.allowedModels : [],
        clientAllowedPrompts: Array.isArray(client.allowedPrompts) ? client.allowedPrompts : []
      };

      // Record the use so the integrations page reports keys used through the
      // HTTP APIs, not only those exchanged at the token endpoint. Best effort:
      // a failed bookkeeping write must not fail the request.
      updateClientLastUsed(client.clientId, oauthClientsFile(platform.oauth)).catch(error => {
        logger.error('Failed to record personal API key usage', {
          component: 'JwtAuth',
          clientId: client.clientId,
          error
        });
      });
    } else if (decoded.authMode === 'oauth_authorization_code') {
      // OAuth authorization code - this is a user-delegated token.
      // The token carries user identity, validate the user is still active.
      const oauthConfig = platform.oauth || {};
      if (oauthConfig.enabled?.authz) {
        try {
          // The subject is the user's key in users.json: the token was minted
          // from a session of a local or SSO user, every one of whom is
          // persisted at sign-in. A missing record means the user was deleted
          // since, and a refresh token must not keep their access alive.
          const { userId, record: userRecord } = await resolveTokenUser(platform, decoded);

          if (userRecordState(userRecord) !== 'active') {
            return refuseUser(userRecord, 'OAuth', userId);
          }

          // Load OAuth client to apply current per-client permission restrictions.
          // Client restrictions are looked up fresh on every request so that admin
          // changes take effect immediately without waiting for token refresh.
          let clientAllowedApps = [];
          let clientAllowedModels = [];
          let clientAllowedPrompts = [];
          if (decoded.client_id) {
            try {
              const clientsFilePath = oauthClientsFile(oauthConfig);
              const clientsConfig = loadOAuthClients(clientsFilePath);

              // loadOAuthClients() catches internally and returns a safe empty config with
              // `metadata.error` set. Treat that as a load failure so we fail closed with 503
              // instead of falling through to a misleading "client not found" 401.
              if (clientsConfig?.metadata?.error) {
                logger.error('OAuth clients configuration unavailable for auth-code token', {
                  component: 'JwtAuth',
                  clientId: decoded.client_id,
                  loaderError: clientsConfig.metadata.error
                });
                return res.status(503).json({
                  error: 'service_unavailable',
                  error_description: 'Unable to validate OAuth client. Please try again later.'
                });
              }

              // Same split as the gateway (`mcpAuth`): a metadata-document
              // client's policy is the *layered* result of its record over
              // `platform.oauth.cimd`, and it is refused outright when CIMD is
              // off, its host is blocked or dropped, or its approval has not
              // been given. Reading the raw record with `findClientById` would
              // enforce only `active` and silently drop the platform-wide
              // allowedApps/Models/Prompts narrowing.
              const client = isClientIdUrl(decoded.client_id)
                ? buildPolicyCimdClient(decoded.client_id, platform)
                : findClientById(clientsConfig, decoded.client_id);

              if (!client) {
                logger.warn('OAuth auth-code token rejected: client no longer exists', {
                  component: 'JwtAuth',
                  clientId: decoded.client_id
                });
                return res.status(401).json({
                  error: 'invalid_token',
                  error_description: 'OAuth client no longer exists'
                });
              }

              if (!client.active) {
                logger.warn('OAuth auth-code token rejected: client suspended', {
                  component: 'JwtAuth',
                  clientId: decoded.client_id
                });
                return res.status(403).json({
                  error: 'access_denied',
                  error_description: 'OAuth client has been suspended'
                });
              }

              clientAllowedApps = Array.isArray(client.allowedApps) ? client.allowedApps : [];
              clientAllowedModels = Array.isArray(client.allowedModels) ? client.allowedModels : [];
              clientAllowedPrompts = Array.isArray(client.allowedPrompts)
                ? client.allowedPrompts
                : [];
            } catch (clientLoadError) {
              logger.error('OAuth failed to load client for auth-code token', {
                component: 'JwtAuth',
                error: clientLoadError
              });
              // Fail closed: if we cannot verify client restrictions, reject the request
              return res.status(503).json({
                error: 'service_unavailable',
                error_description: 'Unable to validate OAuth client. Please try again later.'
              });
            }
          }

          user = {
            id: userId,
            username: decoded.username || decoded.preferred_username || userId,
            name: decoded.name || decoded.username || userId,
            email: decoded.email || '',
            ...currentSessionGroups(decoded, userRecord, platform.auth),
            authMode: 'oauth_authorization_code',
            timestamp: Date.now(),
            isOAuthAuthCode: true,
            clientId: decoded.client_id || null,
            scopes: decoded.scopes || [],
            // Per-client restrictions applied as a filter on top of the user's
            // group permissions (see enhanceUserWithPermissions).
            clientAllowedApps,
            clientAllowedModels,
            clientAllowedPrompts
          };
        } catch (loadError) {
          logger.error('OAuth failed to validate user for auth code token', {
            component: 'JwtAuth',
            error: loadError
          });
          return res.status(503).json({
            error: 'service_unavailable',
            error_description: 'Unable to validate user credentials. Please try again later.'
          });
        }
      } else {
        logger.warn('OAuth auth code token rejected: OAuth not enabled', { component: 'JwtAuth' });
        dropCookie();
        if (req.path === '/api/auth/status') {
          return next();
        }
        return res.status(401).json({
          error: 'invalid_token',
          error_description: 'OAuth authentication is not enabled'
        });
      }
    } else if (decoded.authMode === 'local') {
      // For local auth, validate that user still exists and is active
      const localAuthConfig = platform.localAuth || {};
      if (localAuthConfig.enabled) {
        try {
          // Find the user in the database
          const { userId, record: userRecord } = await resolveTokenUser(platform, decoded);

          if (userRecordState(userRecord) !== 'active') {
            return refuseUser(userRecord, 'local', userId);
          }

          // The user changed their password since this session began: it ended.
          if (!isCurrentSessionGeneration(decoded, userRecord)) {
            logger.info('JWT Auth token rejected: session ended by a password change', {
              component: 'JwtAuth',
              ...userLogFields(userId)
            });
            return unusable(() => {
              dropCookie();
              if (req.path.startsWith('/api/auth/') || req.path.startsWith('/embed-auth/')) {
                return next(); // where a person signs in again
              }
              return res.status(401).json({
                error: 'invalid_token',
                error_description: 'The session ended because the password was changed'
              });
            });
          }

          // User exists and is active, create user object from token. The
          // groups come from the record, so a group an admin takes away or
          // grants applies from the next request (utils/sessionGroups.js).
          user = {
            id: userId,
            username: decoded.username || userId,
            name: decoded.name || decoded.username || userId,
            email: decoded.email || '',
            ...currentSessionGroups(decoded, userRecord, platform.auth),
            authMode: 'local',
            // The provider the token was minted for; the admin lockout guard
            // (utils/adminGuards.js) keeps this route open.
            authProvider: decoded.authProvider,
            timestamp: Date.now()
          };
        } catch (loadError) {
          logger.error('JWT Auth failed to validate user status', {
            component: 'JwtAuth',
            error: loadError
          });
          // Return 503 error to prevent authentication bypass
          // We cannot safely validate the user, so we must reject the request
          return res.status(503).json({
            error: 'service_unavailable',
            error_description: 'Unable to validate user credentials. Please try again later.'
          });
        }
      } else {
        // Local auth not enabled, but token is local type - reject
        logger.warn('JWT Auth token rejected: local authentication is not enabled', {
          component: 'JwtAuth'
        });
        return unusable(() => {
          dropCookie();
          if (req.path === '/api/auth/status') {
            return next(); // Continue as anonymous — let status endpoint return available auth methods
          }
          return res.status(401).json({
            error: 'invalid_token',
            error_description: 'Local authentication is not enabled'
          });
        });
      }
    } else if (decoded.authMode === 'oidc') {
      // For OIDC auth, validate that user still exists and is active
      // OIDC users are persisted to users.json via validateAndPersistExternalUser
      try {
        // The user was persisted before this token was issued, so a missing
        // record means the account was deleted since.
        const { userId, record: userRecord } = await resolveTokenUser(platform, decoded);
        if (userRecordState(userRecord) !== 'active') {
          return refuseUser(userRecord, 'OIDC', userId);
        }

        user = {
          id: decoded.sub || decoded.username,
          username: decoded.username || decoded.preferred_username || decoded.sub,
          name: decoded.name || decoded.given_name || decoded.username,
          email: decoded.email || '',
          ...currentSessionGroups(decoded, userRecord, platform.auth),
          authMode: 'oidc',
          authProvider: decoded.authProvider,
          timestamp: Date.now()
        };
      } catch (loadError) {
        logger.error('JWT Auth failed to validate OIDC user status', {
          component: 'JwtAuth',
          error: loadError
        });
        // Return 503 error to prevent authentication bypass
        return res.status(503).json({
          error: 'service_unavailable',
          error_description: 'Unable to validate user credentials. Please try again later.'
        });
      }
    } else if (decoded.authMode === 'ldap') {
      // For LDAP auth, validate that user still exists and is active
      // LDAP users may be persisted to users.json
      try {
        // users.json is keyed by the persisted UUID (decoded.sub). Tokens minted
        // before sub was the canonical id carry the directory subject (or, with no
        // sub, the username); those are matched through ldapData.subject.
        const { userId, record: userRecord } = await resolveTokenUser(platform, decoded);
        if (userRecordState(userRecord) !== 'active') {
          return refuseUser(userRecord, 'LDAP', userId);
        }

        user = {
          id: decoded.sub || decoded.username,
          username: decoded.username || decoded.sub,
          name: decoded.name || decoded.displayName || decoded.username,
          email: decoded.email || decoded.mail || '',
          ...currentSessionGroups(decoded, userRecord, platform.auth),
          // Minted by loginLdapUser when the provider has a NetBIOS domain
          // configured or detected. Needed here for the iFinder
          // `domain\\username` subject, which is otherwise only resolvable on
          // the login request itself.
          domain: decoded.domain,
          authMode: 'ldap',
          authProvider: decoded.authProvider,
          timestamp: Date.now()
        };
      } catch (loadError) {
        logger.error('JWT Auth failed to validate LDAP user status', {
          component: 'JwtAuth',
          error: loadError
        });
        return res.status(503).json({
          error: 'service_unavailable',
          error_description: 'Unable to validate user credentials. Please try again later.'
        });
      }
    } else if (decoded.authMode === 'teams') {
      // For Teams auth, validate that user still exists and is active
      // Teams users are persisted to users.json via validateAndPersistExternalUser
      try {
        const { userId, record: userRecord } = await resolveTokenUser(platform, decoded);
        if (userRecordState(userRecord) !== 'active') {
          return refuseUser(userRecord, 'Teams', userId);
        }

        user = {
          id: decoded.id || decoded.sub,
          username: decoded.username || decoded.userPrincipalName,
          name: decoded.name || decoded.displayName || decoded.username,
          email: decoded.email || decoded.userPrincipalName,
          ...currentSessionGroups(decoded, userRecord, platform.auth),
          authMode: 'teams',
          authProvider: decoded.authProvider,
          timestamp: Date.now()
        };
      } catch (loadError) {
        logger.error('JWT Auth failed to validate Teams user status', {
          component: 'JwtAuth',
          error: loadError
        });
        return res.status(503).json({
          error: 'service_unavailable',
          error_description: 'Unable to validate user credentials. Please try again later.'
        });
      }
    } else if (decoded.authMode === 'ntlm') {
      // For NTLM auth, validate that user still exists and is active
      // NTLM users are persisted to users.json via validateAndPersistExternalUser
      try {
        const { userId, record: userRecord } = await resolveTokenUser(platform, decoded);
        if (userRecordState(userRecord) !== 'active') {
          return refuseUser(userRecord, 'NTLM', userId);
        }

        user = {
          id: decoded.id || decoded.sub,
          username: decoded.username || decoded.id,
          name: decoded.name || decoded.username || decoded.id,
          email: decoded.email || '',
          ...currentSessionGroups(decoded, userRecord, platform.auth),
          authMode: 'ntlm',
          authProvider: decoded.authProvider,
          domain: decoded.domain,
          timestamp: Date.now()
        };
      } catch (loadError) {
        logger.error('JWT Auth failed to validate NTLM user status', {
          component: 'JwtAuth',
          error: loadError
        });
        return res.status(503).json({
          error: 'service_unavailable',
          error_description: 'Unable to validate user credentials. Please try again later.'
        });
      }
    } else {
      // Fallback for unknown auth modes
      user = {
        id: decoded.sub || decoded.username || decoded.id,
        username: decoded.username || decoded.preferred_username || decoded.sub,
        name: decoded.name || decoded.username,
        email: decoded.email || '',
        groups: decoded.groups || [],
        authMode: decoded.authMode || 'unknown',
        timestamp: Date.now()
      };
    }

    req.user = user;
    recordAuthEvent('jwt', 'token_validated');
    return next();
  } catch (error) {
    // For /api/auth/status endpoint, allow expired/invalid tokens to pass through
    // so the endpoint can respond with proper auth status and auto-redirect info
    if (req.path === '/api/auth/status' && error.name === 'TokenExpiredError') {
      logger.info('JWT Auth: expired token on status endpoint, continuing', {
        component: 'JwtAuth'
      });
      recordAuthEvent('jwt', 'token_expired');
      return next();
    }

    logger.warn('JWT Auth token validation failed', { component: 'JwtAuth', error });
    recordAuthEvent('jwt', error?.name === 'TokenExpiredError' ? 'token_expired' : 'token_invalid');
    return next();
  }
}
