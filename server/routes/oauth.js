// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import crypto from 'node:crypto';
import { validateClientCredentials } from '../utils/oauthClientManager.js';
import { buildPolicyCimdClient, resolveOAuthClient } from '../utils/oauthClientResolver.js';
import { intersectScopes, isUserAllowedByGroups } from '../utils/oauthClientPolicy.js';
import {
  generateOAuthToken,
  introspectOAuthToken,
  isPersonalClient
} from '../utils/oauthTokenService.js';
import {
  getPersonalKeyConfig,
  isPersonalKeyExpired,
  isPersonalKeysEnabled
} from '../utils/personalApiKeyManager.js';
import { buildServerPath } from '../utils/basePath.js';
import { touchConsentLastUsed } from '../utils/consentStore.js';
import configCache from '../configCache.js';
import logger from '../utils/logger.js';
import { userLogFields } from '../telemetry/identity.js';
import { isAdmin } from '../utils/authorization.js';
import { createOAuthTokenLimiter } from '../middleware/rateLimiting.js';
import { consumeCode } from '../utils/authorizationCodeStore.js';
import { oauthClientsFile } from '../utils/contentsPath.js';
import { tokenUser } from '../utils/tokenUser.js';
import { currentSessionGroups, currentSnapshotGroups } from '../utils/sessionGroups.js';
import { verifyCodeChallenge } from '../utils/pkceUtils.js';
import { generateJwt, decodeJwt } from '../utils/tokenService.js';
import {
  generateRefreshToken,
  storeRefreshToken,
  beginRefreshRotation,
  completeRefreshRotation,
  abortRefreshRotation,
  revokeRefreshToken
} from '../utils/refreshTokenStore.js';

/**
 * OAuth 2.0 token endpoints
 * Implements RFC 6749 Client Credentials grant type
 */

/**
 * Sanitize OAuth input
 * @param {string} value - Input value
 * @param {string} fieldName - Field name for error messages
 * @param {number} maxLength - Maximum length
 * @returns {string|null} Sanitized value or null
 */
function sanitizeOAuthInput(value, fieldName, maxLength = 255) {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value !== 'string') {
    throw new Error(`${fieldName} must be a string`);
  }

  const trimmed = value.trim();

  if (trimmed.length === 0) {
    return null;
  }

  if (trimmed.length > maxLength) {
    throw new Error(`${fieldName} exceeds maximum length of ${maxLength} characters`);
  }

  // Remove null bytes and control characters
  const sanitized = trimmed
    .replaceAll('\u{0}', '')
    .replaceAll(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');

  return sanitized;
}

/**
 * Send OAuth error response per RFC 6749
 * @param {Object} res - Express response object
 * @param {number} status - HTTP status code
 * @param {string} error - Error code
 * @param {string} description - Human-readable description
 */
function sendOAuthError(res, status, error, description) {
  logger.info('[OAuth] Error response', { component: 'OAuth', error, description });
  res.status(status).json({
    error: error,
    error_description: description
  });
}

/**
 * The grant types a stored (non-personal) client may use.
 *
 * Clients written before `grantTypes` existed have no such field; they were
 * all client-credentials clients, and `createOAuthClient` still applies the
 * same default (`['client_credentials']`) to a client created without one.
 *
 * @param {Object} client - The stored OAuth client.
 * @returns {string[]} The client's grant types.
 */
function clientGrantTypes(client) {
  return Array.isArray(client.grantTypes) ? client.grantTypes : ['client_credentials'];
}

/** What a grant's user check answers when the users cannot be read. */
const USER_CHECK_UNAVAILABLE = 'Unable to validate the user. Please try again later.';

/**
 * Whether the user a delegated grant was made by is still there to be issued
 * tokens. A grant is bound to the user's id, and grants are signed or stored, so
 * they outlive the account unless it is asked about.
 *
 * @param {Object} platform - Platform configuration
 * @param {string} userId - The user the grant belongs to
 * @returns {Promise<'active'|'missing'|'disabled'|'unavailable'>} `'unavailable'` when
 *   the users cannot be read, which says nothing about the user: callers answer 503
 */
async function delegatedUserState(platform, userId) {
  return (await delegatedUser(platform, userId)).state;
}

/**
 * An authorization-code introspection result checked against its user: an
 * inactive result when the user is gone or disabled, otherwise the result with
 * the groups the token acts with now (utils/sessionGroups.js).
 *
 * @param {Object} platform - Platform configuration
 * @param {Object} introspection - The active introspection result
 * @param {string} token - The token, already verified by the introspection
 * @returns {Promise<Object|null>} null when the users cannot be read
 */
async function withDelegatedUser(platform, introspection, token) {
  const { state, record } = await delegatedUser(platform, introspection.sub);
  if (state === 'unavailable') return null;
  if (state !== 'active') return { active: false };
  const manualGroups = decodeJwt(token)?.payload?.manualGroups;
  return {
    ...introspection,
    groups: currentSnapshotGroups({ groups: introspection.groups, manualGroups }, record).groups
  };
}

/**
 * The user who granted delegated access: their state, as
 * {@link delegatedUserState} gives it, and their record.
 *
 * @param {Object} platform - Platform configuration
 * @param {string} userId - The user id stored with the grant
 * @returns {Promise<{state: string, record: (Object|undefined)}>}
 */
function delegatedUser(platform, userId) {
  return tokenUser(platform, { authMode: 'oauth_authorization_code', sub: userId });
}

/**
 * Resolve the client behind a grant that is already bound to it.
 *
 * Deliberately never fetches. On the token endpoint the grant being presented
 * carries the binding a metadata document would add: the authorization code
 * pins `client_id`, `redirect_uri` and the PKCE challenge, and a refresh entry
 * pins `client_id`. Making the exchange depend on the client's host being
 * reachable would turn a hiccup at claude.ai into "sign in again" for every
 * user mid-flow, so a CIMD client falls back to one built from policy alone —
 * which still enforces the parts that must stay live: CIMD enabled, host still
 * allowed. The draft's "abort when the document cannot be fetched" rule applies
 * to the *authorization* request, where oauthAuthorize.js enforces it.
 *
 * @param {string} clientId - Client ID carried by the grant
 * @param {Object} platform - Platform configuration
 * @returns {Promise<Object|null>} Client object, or null when unknown/refused
 */
async function resolveGrantClient(clientId, platform) {
  const resolved = await resolveOAuthClient(clientId, platform, { allowFetch: false });
  if (resolved.ok) return resolved.client;
  return buildPolicyCimdClient(clientId, platform);
}

/**
 * Extract client credentials from Authorization: Basic header (RFC 6749 §2.3.1)
 * @param {Object} req - Express request object
 * @returns {{ clientId: string, clientSecret: string } | null}
 */
function extractBasicCredentials(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Basic ')) {
    return null;
  }

  try {
    const base64 = authHeader.substring(6);
    const decoded = Buffer.from(base64, 'base64').toString('utf-8');
    const colonIndex = decoded.indexOf(':');
    if (colonIndex === -1) {
      return null;
    }

    const clientId = decodeURIComponent(decoded.substring(0, colonIndex));
    const clientSecret = decodeURIComponent(decoded.substring(colonIndex + 1));
    return { clientId, clientSecret };
  } catch (error) {
    logger.warn('Failed to parse Basic credentials', { component: 'OAuth', error });
    return null;
  }
}

export default function registerOAuthRoutes(app) {
  // Both endpoints check a client secret with bcrypt. Every failed call counts
  // against `rateLimit.oauthTokenApi`, which stops secret guessing (and the CPU
  // it burns) without slowing down clients that authenticate correctly.
  // Built from the boot-time config, like the other limiters.
  const tokenLimiter = createOAuthTokenLimiter(app.get('platform') || configCache.getPlatform());

  /**
   * @swagger
   * /api/oauth/token:
   *   post:
   *     summary: OAuth 2.0 token endpoint
   *     description: |
   *       Generate access token using client credentials grant type.
   *       Implements RFC 6749 Client Credentials flow.
   *     tags:
   *       - OAuth
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - grant_type
   *               - client_id
   *               - client_secret
   *             properties:
   *               grant_type:
   *                 type: string
   *                 enum: [client_credentials]
   *                 description: OAuth grant type (must be 'client_credentials')
   *               client_id:
   *                 type: string
   *                 description: OAuth client ID
   *               client_secret:
   *                 type: string
   *                 description: OAuth client secret
   *               scope:
   *                 type: string
   *                 description: Optional space-separated list of scopes
   *     responses:
   *       200:
   *         description: Token generated successfully
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 access_token:
   *                   type: string
   *                   description: JWT access token
   *                 token_type:
   *                   type: string
   *                   example: Bearer
   *                 expires_in:
   *                   type: number
   *                   description: Token expiration in seconds
   *                 scope:
   *                   type: string
   *                   description: Granted scopes (space-separated)
   *       400:
   *         description: Invalid request
   *       401:
   *         description: Invalid credentials
   *       403:
   *         description: Client suspended
   */
  app.post(buildServerPath('/api/oauth/token'), tokenLimiter, async (req, res) => {
    try {
      const platform = configCache.getPlatform() || {};
      const oauthConfig = platform.oauth || {};

      // Check if OAuth is enabled
      if (!oauthConfig.enabled?.authz) {
        return sendOAuthError(res, 400, 'invalid_request', 'OAuth is not enabled on this server');
      }

      // Support both client_secret_post (body) and client_secret_basic (header)
      const basicCreds = extractBasicCredentials(req);
      const {
        grant_type,
        client_id: body_client_id,
        client_secret: body_client_secret,
        scope
      } = req.body;
      const client_id = body_client_id || basicCreds?.clientId || null;
      const client_secret = body_client_secret || basicCreds?.clientSecret || null;

      // Sanitize inputs
      let sanitizedGrantType, sanitizedClientId, sanitizedClientSecret, sanitizedScope;

      try {
        sanitizedGrantType = sanitizeOAuthInput(grant_type, 'grant_type', 50);
        sanitizedClientId = sanitizeOAuthInput(client_id, 'client_id', 255);
        sanitizedClientSecret = sanitizeOAuthInput(client_secret, 'client_secret', 1024);
        sanitizedScope = sanitizeOAuthInput(scope, 'scope', 500);
      } catch (error) {
        return sendOAuthError(res, 400, 'invalid_request', error.message);
      }

      // Validate grant_type
      if (!sanitizedGrantType) {
        return sendOAuthError(res, 400, 'invalid_request', 'grant_type is required');
      }

      const supportedGrants = ['client_credentials', 'authorization_code', 'refresh_token'];
      if (!supportedGrants.includes(sanitizedGrantType)) {
        return sendOAuthError(
          res,
          400,
          'unsupported_grant_type',
          `Unsupported grant type. Supported: ${supportedGrants.join(', ')}`
        );
      }

      // --- authorization_code grant ---
      if (sanitizedGrantType === 'authorization_code') {
        const { code, redirect_uri, code_verifier } = req.body;

        let sanitizedCode, sanitizedRedirectUri, sanitizedCodeVerifier;
        try {
          sanitizedCode = sanitizeOAuthInput(code, 'code', 1024);
          sanitizedRedirectUri = sanitizeOAuthInput(redirect_uri, 'redirect_uri', 2048);
          sanitizedCodeVerifier = sanitizeOAuthInput(code_verifier, 'code_verifier', 128);
        } catch (error) {
          return sendOAuthError(res, 400, 'invalid_request', error.message);
        }

        if (!sanitizedCode) {
          return sendOAuthError(res, 400, 'invalid_request', 'code is required');
        }
        if (!sanitizedRedirectUri) {
          return sendOAuthError(res, 400, 'invalid_request', 'redirect_uri is required');
        }

        // Consume the authorization code (single-use). In cluster mode this may
        // resolve against the worker that minted it, so it is asynchronous.
        const codeData = await consumeCode(sanitizedCode);
        // The store also holds codes of other flows (`purpose` names them), for
        // example the embed sign-in code. They are for their own endpoint, never
        // for a token request.
        if (!codeData || codeData.purpose) {
          return sendOAuthError(
            res,
            400,
            'invalid_grant',
            'Authorization code is invalid or expired'
          );
        }

        // The user who authorized this request has to still be there to be
        // issued anything: a deleted or disabled account gets no new tokens.
        const codeUserState = await delegatedUserState(platform, codeData.userId);
        if (codeUserState === 'unavailable') {
          return sendOAuthError(res, 503, 'server_error', USER_CHECK_UNAVAILABLE);
        }
        if (codeUserState !== 'active') {
          return sendOAuthError(
            res,
            400,
            'invalid_grant',
            'The user who authorized this request is no longer available'
          );
        }

        // Validate client
        const authCodeClientsFilePath = oauthClientsFile(oauthConfig);
        const authClient = await resolveGrantClient(
          sanitizedClientId || codeData.clientId,
          platform
        );

        if (!authClient) {
          return sendOAuthError(res, 401, 'invalid_client', 'Client not found');
        }

        // Confidential clients must authenticate with client_secret
        if (authClient.clientType !== 'public') {
          if (!sanitizedClientId || !sanitizedClientSecret) {
            return sendOAuthError(
              res,
              401,
              'invalid_client',
              'client_id and client_secret are required for confidential clients'
            );
          }
          const validatedClient = await validateClientCredentials(
            sanitizedClientId,
            sanitizedClientSecret,
            authCodeClientsFilePath
          );
          if (!validatedClient) {
            return sendOAuthError(res, 401, 'invalid_client', 'Invalid client credentials');
          }
        }

        // Verify client_id matches the code
        const effectiveClientId = sanitizedClientId || codeData.clientId;
        if (codeData.clientId !== effectiveClientId) {
          return sendOAuthError(res, 400, 'invalid_grant', 'client_id mismatch');
        }

        // Verify redirect_uri matches
        if (codeData.redirectUri !== sanitizedRedirectUri) {
          return sendOAuthError(res, 400, 'invalid_grant', 'redirect_uri mismatch');
        }

        // Verify PKCE if code_challenge was stored
        if (codeData.codeChallenge) {
          if (!sanitizedCodeVerifier) {
            return sendOAuthError(res, 400, 'invalid_request', 'code_verifier is required');
          }
          const pkceValid = verifyCodeChallenge(
            sanitizedCodeVerifier,
            codeData.codeChallenge,
            codeData.codeChallengeMethod || 'S256'
          );
          if (!pkceValid) {
            return sendOAuthError(res, 400, 'invalid_grant', 'PKCE verification failed');
          }
        } else if (authClient.clientType === 'public') {
          // Public clients must always use PKCE
          return sendOAuthError(res, 400, 'invalid_request', 'PKCE is required for public clients');
        }

        // Build the user object to embed in the JWT payload
        const userForAuthCode = {
          id: codeData.userId,
          username: codeData.userUsername || codeData.userId,
          name: codeData.userName || codeData.userId,
          email: codeData.userEmail || '',
          groups: codeData.userGroups || [],
          manualGroups: codeData.userManualGroups,
          provider: 'oauth'
        };

        const authCodeExpiresInMinutes = authClient.tokenExpirationMinutes || 60;

        const { token: accessToken, expiresIn: authCodeExpiresIn } = generateJwt(userForAuthCode, {
          authMode: 'oauth_authorization_code',
          expiresInMinutes: authCodeExpiresInMinutes,
          additionalClaims: {
            client_id: codeData.clientId,
            scopes: codeData.scopes || [],
            nonce: codeData.nonce || undefined,
            aud: codeData.clientId
          }
        });

        // Generate OIDC id_token with at_hash binding to the access token
        const { token: idToken } = generateJwt(userForAuthCode, {
          authMode: 'oauth_authorization_code',
          expiresInMinutes: authCodeExpiresInMinutes,
          additionalClaims: {
            client_id: codeData.clientId,
            scopes: codeData.scopes || [],
            nonce: codeData.nonce || undefined,
            aud: codeData.clientId,
            // at_hash: left half of SHA-256 of access token, base64url-encoded (OIDC Core 3.3.2.11)
            at_hash: crypto
              .createHash('sha256')
              .update(accessToken)
              .digest('base64url')
              .substring(0, 22)
          }
        });

        const authCodeResponse = {
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: authCodeExpiresIn,
          scope: (codeData.scopes || []).join(' '),
          id_token: idToken
        };

        // Issue refresh token only if the client declares refresh_token grant support
        if ((authClient.grantTypes || []).includes('refresh_token')) {
          const newRefreshToken = generateRefreshToken();
          await storeRefreshToken(
            newRefreshToken,
            {
              clientId: codeData.clientId,
              userId: codeData.userId,
              userEmail: codeData.userEmail || '',
              userName: codeData.userName || '',
              userUsername: codeData.userUsername || '',
              userGroups: codeData.userGroups || [],
              userManualGroups: codeData.userManualGroups,
              scopes: codeData.scopes || []
            },
            platform.oauth?.refreshTokenExpirationDays || 30
          );
          authCodeResponse.refresh_token = newRefreshToken;
        }

        logger.info('[OAuth] Authorization code exchanged', {
          component: 'OAuth',
          clientId: codeData.clientId,
          ...userLogFields(codeData.userId)
        });
        return res.json(authCodeResponse);
      }

      // --- refresh_token grant ---
      if (sanitizedGrantType === 'refresh_token') {
        const { refresh_token } = req.body;
        let sanitizedRefreshToken;
        try {
          sanitizedRefreshToken = sanitizeOAuthInput(refresh_token, 'refresh_token', 256);
        } catch (error) {
          return sendOAuthError(res, 400, 'invalid_request', error.message);
        }

        if (!sanitizedRefreshToken) {
          return sendOAuthError(res, 400, 'invalid_request', 'refresh_token is required');
        }

        // Consume the token (single-use rotation – deletes the entry)
        // The old token stays in the store as a placeholder until the new one
        // replaces it, so a revoke arriving meanwhile still finds something to
        // delete (see beginRefreshRotation).
        const rotation = await beginRefreshRotation(sanitizedRefreshToken);
        if (!rotation) {
          return sendOAuthError(
            res,
            400,
            'invalid_grant',
            'Refresh token is invalid, expired, or already used'
          );
        }
        const tokenData = rotation.data;
        // Every refusal below ends the grant (the token is spent), as before.
        const endRotation = (options = {}) =>
          abortRefreshRotation(sanitizedRefreshToken, rotation.rotationId, options).catch(error =>
            logger.warn('[OAuth] Could not end refresh rotation', {
              component: 'OAuth',
              error: error.message
            })
          );
        let rotationSettled = false;
        try {
          // A refresh token must not outlive the user who granted it. The token is
          // already consumed above, so refusing here also ends the connection.
          const { state: refreshUserState, record: refreshUserRecord } = await delegatedUser(
            platform,
            tokenData.userId
          );
          if (refreshUserState === 'unavailable') {
            // Nothing is known about the user, so the grant is put back as it was:
            // the client retries with the same token once the users can be read,
            // instead of having to authorize again.
            rotationSettled = true;
            await endRotation({ restore: true });
            return sendOAuthError(res, 503, 'server_error', USER_CHECK_UNAVAILABLE);
          }
          if (refreshUserState !== 'active') {
            return sendOAuthError(
              res,
              400,
              'invalid_grant',
              'The user who granted this access is no longer available'
            );
          }

          // Validate client still exists and is active
          const refreshClient = await resolveGrantClient(tokenData.clientId, platform);

          if (!refreshClient || !refreshClient.active) {
            return sendOAuthError(res, 401, 'invalid_client', 'Client not found or suspended');
          }

          // The refresh-token entry carries the groups the user had when they
          // first authorized. Its manual part is replaced by what users.json
          // assigns now (utils/sessionGroups.js), so a group an admin takes
          // away ends with the next rotation, and the new entry is re-stamped.
          // Groups from an identity provider stand as they were: iHub holds
          // nothing newer; the remedies there are an admin revoke and
          // `refreshTokenExpirationDays`.
          let currentGroups = tokenData.userGroups || [];
          let currentManualGroups = tokenData.userManualGroups;
          if (Array.isArray(tokenData.userManualGroups)) {
            ({ groups: currentGroups, manualGroups: currentManualGroups } = currentSnapshotGroups(
              { groups: tokenData.userGroups, manualGroups: tokenData.userManualGroups },
              refreshUserRecord
            ));
          } else {
            // An entry from before the manual part was recorded. A local user's
            // groups are all in users.json, so they are worked out from there
            // and the new entry gets its manual part.
            // The auth methods decide; a password hash only stands in for a
            // record that lists none (the shipped users), since an admin can
            // set a password on an SSO user without making them local.
            const authMethods = refreshUserRecord?.authMethods;
            const isLocalUser = Array.isArray(authMethods)
              ? authMethods.includes('local')
              : typeof refreshUserRecord?.passwordHash === 'string';
            if (isLocalUser) {
              ({ groups: currentGroups, manualGroups: currentManualGroups } = currentSessionGroups(
                { authMode: 'local' },
                refreshUserRecord,
                platform.auth
              ));
            }
          }

          // Build user object for the new access token
          const userForRefresh = {
            id: tokenData.userId,
            username: tokenData.userUsername || tokenData.userId,
            name: tokenData.userName || tokenData.userId,
            email: tokenData.userEmail || '',
            groups: currentGroups,
            manualGroups: currentManualGroups,
            provider: 'oauth'
          };

          // The client's *current* group policy, not the one that applied when
          // the connection was made. Narrowing a client's `allowedGroups` — or
          // taking the user out of one — therefore ends the connection at the
          // next rotation instead of never.
          if (!isUserAllowedByGroups(refreshClient, userForRefresh)) {
            logger.info('[OAuth] Refresh denied by client group policy', {
              component: 'OAuth',
              clientId: tokenData.clientId,
              ...userLogFields(tokenData.userId)
            });
            return sendOAuthError(
              res,
              400,
              'invalid_grant',
              'This client is no longer available to your groups'
            );
          }

          // Narrowing what a client may be granted has to narrow the connections
          // that already hold those scopes, not only the ones made from now on.
          const refreshedScopes = intersectScopes(tokenData.scopes, refreshClient.scopes);
          if (refreshedScopes.length === 0) {
            logger.info('[OAuth] Refresh denied: no granted scope survives the client policy', {
              component: 'OAuth',
              clientId: tokenData.clientId,
              ...userLogFields(tokenData.userId)
            });
            return sendOAuthError(
              res,
              400,
              'invalid_grant',
              'None of the granted scopes are still available to this client'
            );
          }

          const refreshExpiresInMinutes = refreshClient.tokenExpirationMinutes || 60;
          const { token: newAccessToken, expiresIn: newExpiresIn } = generateJwt(userForRefresh, {
            authMode: 'oauth_authorization_code',
            expiresInMinutes: refreshExpiresInMinutes,
            additionalClaims: {
              client_id: tokenData.clientId,
              scopes: refreshedScopes,
              aud: tokenData.clientId
            }
          });

          // Rotate refresh token: issue a brand new one and replace the old one's
          // placeholder with it in one locked step. When the grant was revoked in
          // the meantime nothing is stored and no access token is handed out.
          const rotatedRefreshToken = generateRefreshToken();
          const refreshPlatform = configCache.getPlatform() || {};
          rotationSettled = true;
          const rotated = await completeRefreshRotation(
            sanitizedRefreshToken,
            rotation.rotationId,
            rotatedRefreshToken,
            {
              clientId: tokenData.clientId,
              userId: tokenData.userId,
              userEmail: tokenData.userEmail || '',
              userName: tokenData.userName || '',
              userUsername: tokenData.userUsername || '',
              // Re-stamped rather than copied: rotation is where a stale group
              // snapshot would otherwise live forever.
              userGroups: currentGroups,
              userManualGroups: currentManualGroups,
              scopes: refreshedScopes
            },
            refreshPlatform.oauth?.refreshTokenExpirationDays || 30
          );
          if (!rotated) {
            return sendOAuthError(res, 400, 'invalid_grant', 'This access was revoked');
          }

          // Rotation is the only moment a long-lived connection makes itself
          // known — access tokens are verified statelessly and leave no trace —
          // so it is where "last used" on the connections list comes from.
          touchConsentLastUsed(tokenData.clientId, tokenData.userId).catch(err => {
            logger.warn('Failed to record connection usage', { component: 'OAuth', error: err });
          });

          logger.info('[OAuth] Refresh token rotated', {
            component: 'OAuth',
            clientId: tokenData.clientId,
            ...userLogFields(tokenData.userId)
          });
          return res.json({
            access_token: newAccessToken,
            token_type: 'Bearer',
            expires_in: newExpiresIn,
            scope: refreshedScopes.join(' '),
            refresh_token: rotatedRefreshToken
          });
        } finally {
          if (!rotationSettled) await endRotation();
        }
      }

      // --- client_credentials grant ---
      // Validate client_id and client_secret
      if (!sanitizedClientId || !sanitizedClientSecret) {
        return sendOAuthError(
          res,
          400,
          'invalid_request',
          'client_id and client_secret are required'
        );
      }

      // Validate client credentials
      const clientsFilePath = oauthClientsFile(oauthConfig);
      const client = await validateClientCredentials(
        sanitizedClientId,
        sanitizedClientSecret,
        clientsFilePath
      );

      if (!client) {
        return sendOAuthError(res, 401, 'invalid_client', 'Invalid client credentials');
      }

      // Check if client is active
      if (!client.active) {
        return sendOAuthError(
          res,
          403,
          'access_denied',
          'Client account is suspended. Please contact your administrator'
        );
      }

      // A personal key acts as its owner, so it may only exchange credentials
      // while the administrator still offers the feature and the key was issued
      // with the client-credentials grant.
      if (isPersonalClient(client)) {
        if (!isPersonalKeysEnabled(platform)) {
          return sendOAuthError(
            res,
            400,
            'invalid_client',
            'Personal API keys are not enabled on this server'
          );
        }

        // The API key itself carries an `exp`; the client credentials do not.
        // Without this check they would keep minting owner-bound tokens forever,
        // and `maxExpirationDays` would bind only the key the user was shown.
        if (isPersonalKeyExpired(client)) {
          return sendOAuthError(
            res,
            400,
            'invalid_client',
            'This API key has expired. Generate a new one to continue'
          );
        }

        // Both the grant recorded on the key and the policy in force right now:
        // turning the administrator's switch off has to stop the keys that
        // already exist, not only the ones created afterwards.
        const clientCredentialsAllowed =
          getPersonalKeyConfig(platform).allowClientCredentials &&
          (client.grantTypes || []).includes('client_credentials');

        if (!clientCredentialsAllowed) {
          return sendOAuthError(
            res,
            400,
            'unauthorized_client',
            'This API key is not authorized for the client_credentials grant'
          );
        }
      } else if (!clientGrantTypes(client).includes('client_credentials')) {
        // A machine token is granted exactly the client's lists, bound to no
        // user. A client registered for the authorization-code flow only (a
        // third-party app acting for its users) must not be able to mint one
        // just because it holds a secret.
        return sendOAuthError(
          res,
          400,
          'unauthorized_client',
          'This client is not authorized for the client_credentials grant'
        );
      }

      // Generate token
      try {
        const tokenResponse = generateOAuthToken(client, {
          requestedScope: sanitizedScope
        });

        // Log token issuance
        logger.info('[OAuth] Token issued', {
          component: 'OAuth',
          clientId: sanitizedClientId,
          scopes: tokenResponse.scope,
          expiresIn: tokenResponse.expires_in,
          ip: req.ip
        });

        res.json(tokenResponse);
      } catch (error) {
        // Handle scope validation errors
        if (error.message.includes('Invalid scopes')) {
          return sendOAuthError(res, 400, 'invalid_scope', error.message);
        }
        throw error;
      }
    } catch (error) {
      logger.error('[OAuth] Token endpoint error:', {
        message: error.message,
        stack: error.stack,
        name: error.name
      });
      sendOAuthError(res, 500, 'server_error', 'An internal error occurred');
    }
  });

  /**
   * @swagger
   * /api/oauth/introspect:
   *   post:
   *     summary: OAuth 2.0 token introspection endpoint
   *     description: |
   *       Introspect and validate an OAuth access token.
   *       Returns information about the token's validity and claims.
   *     tags:
   *       - OAuth
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - token
   *             properties:
   *               token:
   *                 type: string
   *                 description: Access token to introspect
   *     responses:
   *       200:
   *         description: Introspection result
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 active:
   *                   type: boolean
   *                   description: Whether the token is active
   *                 client_id:
   *                   type: string
   *                   description: Client ID (if token is active)
   *                 scopes:
   *                   type: array
   *                   items:
   *                     type: string
   *                   description: Granted scopes
   *                 exp:
   *                   type: number
   *                   description: Expiration timestamp
   *       400:
   *         description: Invalid request
   */
  app.post(buildServerPath('/api/oauth/introspect'), tokenLimiter, async (req, res) => {
    try {
      const platform = configCache.getPlatform() || {};
      const oauthConfig = platform.oauth || {};

      // Check if OAuth is enabled
      if (!oauthConfig.enabled?.authz) {
        return sendOAuthError(res, 400, 'invalid_request', 'OAuth is not enabled on this server');
      }

      // RFC 7662 requires the introspecting party to authenticate
      // For now, we require a valid client_id/client_secret OR an admin user token
      const { client_id: introspectClientId, client_secret: introspectClientSecret } = req.body;
      if (!isAdmin(req.user)) {
        if (!introspectClientId || !introspectClientSecret) {
          return sendOAuthError(
            res,
            401,
            'invalid_client',
            'Client authentication required for token introspection'
          );
        }
        const clientsFilePath = oauthClientsFile(oauthConfig);
        const introspectingClient = await validateClientCredentials(
          introspectClientId,
          introspectClientSecret,
          clientsFilePath
        );
        if (!introspectingClient) {
          return sendOAuthError(
            res,
            401,
            'invalid_client',
            'Invalid client credentials for introspection'
          );
        }
      }

      const { token } = req.body;

      // Sanitize token
      let sanitizedToken;
      try {
        sanitizedToken = sanitizeOAuthInput(token, 'token', 10000);
      } catch (error) {
        return sendOAuthError(res, 400, 'invalid_request', error.message);
      }

      if (!sanitizedToken) {
        return sendOAuthError(res, 400, 'invalid_request', 'token is required');
      }

      // Introspect token
      let introspection = introspectOAuthToken(sanitizedToken);

      // A delegated token is signed, so it still verifies after its user is gone.
      // The resource server asking whether it may serve it has to be told no:
      // answering "active" is what it would act on.
      if (introspection.active && introspection.token_type === 'oauth_authorization_code') {
        introspection = await withDelegatedUser(platform, introspection, sanitizedToken);
        if (!introspection) {
          return sendOAuthError(res, 503, 'server_error', USER_CHECK_UNAVAILABLE);
        }
      }

      logger.info('[OAuth] Token introspected', {
        component: 'OAuth',
        active: introspection.active,
        clientId: introspection.client_id || 'N/A',
        ip: req.ip
      });

      res.json(introspection);
    } catch (error) {
      logger.error('[OAuth] Introspection endpoint error', { component: 'OAuth', error });
      sendOAuthError(res, 500, 'server_error', 'An internal error occurred');
    }
  });

  /**
   * @swagger
   * /api/oauth/revoke:
   *   post:
   *     summary: OAuth 2.0 token revocation endpoint (RFC 7009)
   *     description: |
   *       Revoke a refresh token so it can no longer be used. Per RFC 7009 the
   *       server always responds with HTTP 200, whether or not the token was
   *       found, to avoid leaking token existence information.
   *     tags:
   *       - OAuth
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - token
   *             properties:
   *               token:
   *                 type: string
   *                 description: Refresh token to revoke
   *     responses:
   *       200:
   *         description: Token revoked (or was already absent)
   *       400:
   *         description: Invalid request
   */
  app.post(buildServerPath('/api/oauth/revoke'), async (req, res) => {
    try {
      const platform = configCache.getPlatform() || {};
      const oauthConfig = platform.oauth || {};

      if (!oauthConfig.enabled?.authz) {
        return sendOAuthError(res, 400, 'invalid_request', 'OAuth is not enabled on this server');
      }

      const { token } = req.body;

      let sanitizedToken;
      try {
        sanitizedToken = sanitizeOAuthInput(token, 'token', 10000);
      } catch (error) {
        return sendOAuthError(res, 400, 'invalid_request', error.message);
      }

      if (!sanitizedToken) {
        return sendOAuthError(res, 400, 'invalid_request', 'token is required');
      }

      // Attempt to revoke as a refresh token. Per RFC 7009 §2.2 the response is
      // always 200 so we do not surface whether the token existed.
      await revokeRefreshToken(sanitizedToken);

      logger.info('[OAuth] Revocation request processed', { component: 'OAuth', ip: req.ip });
      res.status(200).json({ revoked: true });
    } catch (error) {
      logger.error('[OAuth] Revocation endpoint error', { component: 'OAuth', error });
      sendOAuthError(res, 500, 'server_error', 'An internal error occurred');
    }
  });

  /**
   * @swagger
   * /api/oauth/userinfo:
   *   get:
   *     summary: OIDC UserInfo endpoint
   *     description: |
   *       Returns claims about the authenticated user. Requires a valid Bearer
   *       access token obtained via the authorization_code grant. Client
   *       credentials tokens are rejected with `insufficient_scope`.
   *     tags:
   *       - OAuth
   *     security:
   *       - bearerAuth: []
   *     responses:
   *       200:
   *         description: User claims
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 sub:
   *                   type: string
   *                   description: Subject (user identifier)
   *                 name:
   *                   type: string
   *                 email:
   *                   type: string
   *                 groups:
   *                   type: array
   *                   items:
   *                     type: string
   *       401:
   *         description: Missing or invalid Bearer token
   *       403:
   *         description: Token is not a user-delegated token
   */
  app.get(buildServerPath('/api/oauth/userinfo'), async (req, res) => {
    try {
      const platform = configCache.getPlatform() || {};
      const oauthConfig = platform.oauth || {};

      if (!oauthConfig.enabled?.authz) {
        return res.status(400).json({
          error: 'invalid_request',
          error_description: 'OAuth authorization server is not enabled'
        });
      }

      // Require a Bearer token in the Authorization header
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res
          .status(401)
          .json({ error: 'invalid_token', error_description: 'Bearer token required' });
      }

      // Use req.user set by jwtAuth middleware — it already verified the token
      // (without audience check, which is correct for OAuth tokens whose aud is the client_id).
      // Calling verifyJwt() here again would fail because it checks audience: 'ihub-apps'.
      const user = req.user;

      // A token jwtAuth could not verify leaves only the anonymous principal.
      if (!user || !user.id || user.id === 'anonymous') {
        return res
          .status(401)
          .json({ error: 'invalid_token', error_description: 'Token is invalid or expired' });
      }

      // Only user-delegated tokens (authorization_code) can access userinfo.
      // Client credentials tokens have no associated user and must be rejected.
      if (user.authMode !== 'oauth_authorization_code') {
        return res.status(403).json({
          error: 'insufficient_scope',
          error_description: 'UserInfo endpoint requires user-delegated token'
        });
      }

      const userInfo = {
        sub: user.id,
        name: user.name,
        preferred_username: user.username,
        email: user.email,
        groups: user.groups || []
      };

      logger.info('[OAuth] UserInfo served', {
        component: 'OAuth',
        ...userLogFields(user.id),
        clientId: user.clientId || 'unknown'
      });
      res.json(userInfo);
    } catch (error) {
      logger.error('[OAuth] UserInfo endpoint error', { component: 'OAuth', error });
      res
        .status(500)
        .json({ error: 'server_error', error_description: 'An internal error occurred' });
    }
  });

  /**
   * RP-Initiated Logout (OIDC RP-Initiated Logout 1.0 - simplified)
   * GET /api/oauth/logout
   *
   * Query params:
   *   - id_token_hint: the id_token previously issued to the client
   *   - post_logout_redirect_uri: where to redirect after logout
   *   - state: opaque value echoed back to the redirect URI
   */
  app.get(buildServerPath('/api/oauth/logout'), async (req, res) => {
    try {
      const platform = configCache.getPlatform() || {};
      const oauthConfig = platform.oauth || {};

      if (!oauthConfig.enabled?.authz) {
        return sendOAuthError(res, 400, 'invalid_request', 'OAuth is not enabled on this server');
      }

      const { id_token_hint, post_logout_redirect_uri, state } = req.query;

      // Clear the authToken cookie
      res.clearCookie('authToken', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax'
      });

      // If post_logout_redirect_uri is provided, validate against client config
      if (post_logout_redirect_uri) {
        let clientId = null;

        // Extract client_id from id_token_hint
        if (id_token_hint) {
          const peeked = decodeJwt(id_token_hint);
          clientId = peeked?.payload?.client_id || peeked?.payload?.aud;
        }

        if (clientId) {
          // A metadata document declares no post-logout URIs, so a CIMD client
          // resolves with an empty list and falls through to the local page —
          // which is the correct outcome, not an oversight.
          const client = await resolveGrantClient(clientId, platform);

          if (client && (client.postLogoutRedirectUris || []).includes(post_logout_redirect_uri)) {
            const redirectUrl = new URL(post_logout_redirect_uri);
            if (state) {
              redirectUrl.searchParams.set('state', state);
            }
            logger.info('[OAuth] RP-initiated logout', {
              component: 'OAuth',
              clientId,
              redirect: post_logout_redirect_uri
            });
            return res.redirect(redirectUrl.toString());
          }
        }

        logger.warn('[OAuth] Logout redirect URI not validated', {
          component: 'OAuth',
          uri: post_logout_redirect_uri,
          clientId
        });
      }

      logger.info('[OAuth] Logout completed', { component: 'OAuth' });
      res.json({ success: true, message: 'Logged out successfully' });
    } catch (error) {
      logger.error('[OAuth] Logout endpoint error', { component: 'OAuth', error });
      res
        .status(500)
        .json({ error: 'server_error', error_description: 'An internal error occurred' });
    }
  });
}
