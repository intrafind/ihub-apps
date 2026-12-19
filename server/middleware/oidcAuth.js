// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import passport from 'passport';
import { Strategy as OAuth2Strategy } from 'passport-oauth2';
import { httpFetch } from '../utils/httpConfig.js';
import configCache from '../configCache.js';
import credentialService from '../services/CredentialService.js';
import { enhanceUserGroups } from '../utils/authorization.js';
import { validateAndPersistExternalUser } from '../utils/userManager.js';
import { generateJwt } from '../utils/tokenService.js';
import authDebugService from '../utils/authDebugService.js';
import logger from '../utils/logger.js';
import { userLogFields } from '../telemetry/identity.js';
import { buildServerPath } from '../utils/basePath.js';
import { setAuthCookie } from '../utils/cookieSettings.js';
import { appendQueryParams } from '../utils/appendQueryParams.js';
import { setOidcLogoutHint } from '../utils/oidcLogoutHint.js';
import { decodeIdTokenClaims } from '../utils/oidcIdToken.js';
import { logAudit } from '../services/AuditLogService.js';
import { buildLoginGroupDetails } from '../utils/loginGroupDetails.js';
import { createOidcStateStore } from '../utils/oidcLoginState.js';
import {
  shouldStoreLoginTokens,
  storeLoginTokens
} from '../services/integrations/iFinderTokenProvider.js';

import { ServiceError } from '../utils/ServiceError.js';
import { recordAuthEvent } from '../telemetry/metrics.js';
// Store configured providers
const configuredProviders = new Map();

/**
 * Configure Passport with OIDC providers from platform configuration
 */
export function configureOidcProviders() {
  const platform = configCache.getPlatform() || {};
  const oidcConfig = platform.oidcAuth || {};

  if (!oidcConfig.enabled || !oidcConfig.providers?.length) {
    return;
  }

  // Clear existing providers
  configuredProviders.clear();

  // Configure each OIDC provider
  for (const provider of oidcConfig.providers) {
    // Skip disabled providers
    if (provider.enabled === false) {
      logger.info('OIDC provider is disabled, skipping configuration', {
        component: 'OidcAuth',
        providerName: provider.name
      });
      continue;
    }

    if (
      !provider.name ||
      !provider.clientId ||
      !provider.clientSecretRef ||
      !provider.authorizationURL ||
      !provider.tokenURL ||
      !provider.userInfoURL
    ) {
      logger.warn('OIDC provider missing required configuration', {
        component: 'OidcAuth',
        providerName: provider.name || 'unnamed'
      });
      continue;
    }

    // Resolve the client secret from the central credential store
    const clientSecret = credentialService.resolveSecret(provider.clientSecretRef);

    try {
      // Create OAuth2 strategy for this provider
      const strategy = new OAuth2Strategy(
        {
          authorizationURL: provider.authorizationURL,
          tokenURL: provider.tokenURL,
          clientID: provider.clientId,
          clientSecret,
          callbackURL: provider.callbackURL || `/api/auth/oidc/${provider.name}/callback`,
          scope: provider.scope || ['openid', 'profile', 'email'],
          // Signed, browser-bound state instead of passport's session store, so
          // the callback verifies on whichever cluster worker receives it.
          store: createOidcStateStore(provider.name),
          pkce: provider.pkce ?? true,
          customHeaders: {},
          skipUserProfile: false // We'll fetch user info manually
        },
        async (accessToken, _refreshToken, params, _profile, done) => {
          const sessionId = authDebugService.generateSessionId();

          try {
            // Log the access token itself only when the admin explicitly
            // opted into raw data (default off). sanitizeData leaves it
            // unmasked in that mode; the core logger still redacts the
            // token-named key as a safety net.
            if (authDebugService.isRawDataEnabled('oidc')) {
              authDebugService.log(
                'oidc',
                'debug',
                'raw_access_token',
                {
                  provider: provider.name,
                  accessToken
                },
                sessionId
              );
            }

            authDebugService.log(
              'oidc',
              'debug',
              'token_exchange_success',
              {
                provider: provider.name,
                hasAccessToken: !!accessToken,
                hasRefreshToken: !!_refreshToken,
                hasIdToken: !!params?.id_token,
                accessTokenLength: accessToken?.length || 0,
                tokenType: 'Bearer'
              },
              sessionId
            );

            // Decode ID token claims (if present). Some IdPs (notably
            // Microsoft Entra) emit `groups` only in the ID token and not in
            // the userinfo endpoint response, so we read it here and merge it
            // into userInfo before normalization.
            const idTokenClaims = decodeIdTokenClaims(params?.id_token);
            let groupsOverage = false;
            if (idTokenClaims) {
              const groupsAttr = provider.groupsAttribute || 'groups';
              const overage = !!(
                idTokenClaims._claim_names?.[groupsAttr] || idTokenClaims.hasgroups
              );
              authDebugService.log(
                'oidc',
                'debug',
                'id_token_claims_decoded',
                {
                  provider: provider.name,
                  claimKeys: Object.keys(idTokenClaims),
                  hasGroupsClaim: Array.isArray(idTokenClaims[groupsAttr]),
                  groupsCount: Array.isArray(idTokenClaims[groupsAttr])
                    ? idTokenClaims[groupsAttr].length
                    : 0,
                  hasOverageIndicator: overage
                },
                sessionId
              );
              groupsOverage = overage;
              if (overage) {
                logger.warn(
                  'OIDC ID token signaled groups overage; the groups claim list is incomplete. ' +
                    'Consider configuring a Microsoft Graph fallback or an Entra group filter.',
                  {
                    component: 'OidcAuth',
                    providerName: provider.name
                  }
                );
              }
            }

            // Get user info from OIDC provider
            const userInfo = await fetchUserInfo(
              provider.userInfoURL,
              accessToken,
              provider.name,
              sessionId
            );

            // If the userinfo response lacks the configured groups attribute
            // but the ID token carries it, fill it in so downstream extraction
            // picks the groups up unchanged.
            const groupsAttr = provider.groupsAttribute || 'groups';
            if (
              idTokenClaims &&
              userInfo[groupsAttr] === undefined &&
              Array.isArray(idTokenClaims[groupsAttr])
            ) {
              userInfo[groupsAttr] = idTokenClaims[groupsAttr];
              authDebugService.log(
                'oidc',
                'info',
                'groups_merged_from_id_token',
                {
                  provider: provider.name,
                  groupsAttribute: groupsAttr,
                  groupsCount: idTokenClaims[groupsAttr].length
                },
                sessionId
              );
            }

            // Log the full user-info payload only when raw data is enabled.
            if (authDebugService.isRawDataEnabled('oidc')) {
              authDebugService.log(
                'oidc',
                'debug',
                'raw_user_info',
                {
                  provider: provider.name,
                  userInfo: JSON.stringify(userInfo, null, 2)
                },
                sessionId
              );
            }

            // Normalize user data from OIDC provider
            const oidcUser = normalizeOidcUser(userInfo, provider, sessionId);
            // The groups are cut short: background jobs must not read a missing
            // group as withdrawn (see rememberGrantedGroups).
            if (groupsOverage) oidcUser.groupsIncomplete = true;

            authDebugService.log(
              'oidc',
              'info',
              'user_normalization_complete',
              {
                provider: provider.name,
                userId: oidcUser.id,
                userEmail: oidcUser.email,
                userName: oidcUser.name,
                externalGroups: oidcUser.externalGroups,
                internalGroups: oidcUser.groups
              },
              sessionId
            );

            // Validate and persist user based on platform configuration
            const platform = configCache.getPlatform() || {};
            const validatedUser = await validateAndPersistExternalUser(oidcUser, platform);

            authDebugService.log(
              'oidc',
              'info',
              'user_validation_success',
              {
                provider: provider.name,
                userId: validatedUser.id,
                finalGroups: validatedUser.groups,
                authMethod: validatedUser.authMethod,
                persistent: validatedUser.persistedUser || false
              },
              sessionId
            );

            // iFinder token exchange: keep this provider's tokens (encrypted, in
            // the token store, never on the user object) so iHub can exchange
            // them for iFinder tokens, also in background runs. Only for the
            // provider iFinder is configured to share. A failure here must not
            // fail the sign-in; iFinder then asks the user to sign in again.
            if (shouldStoreLoginTokens(provider.name, platform)) {
              try {
                await storeLoginTokens(validatedUser.id, provider.name, {
                  accessToken,
                  refreshToken: _refreshToken,
                  expiresIn: params?.expires_in
                });
              } catch (error) {
                logger.error('Could not store the OIDC sign-in tokens for iFinder', {
                  component: 'OidcAuth',
                  providerName: provider.name,
                  ...userLogFields(validatedUser.id),
                  error
                });
              }
            }

            // Pass the raw ID token out via Passport's `info` argument rather than
            // attaching it to validatedUser: that object flows into
            // validateAndPersistExternalUser() above, which can persist user fields
            // to contents/config/users.json, and the ID token must never end up
            // there. `info` is only used transiently by createOidcCallbackHandler
            // to set the (also transient, httpOnly) oidcLogoutHint cookie.
            return done(null, validatedUser, { idToken: params?.id_token });
          } catch (error) {
            authDebugService.log(
              'oidc',
              'error',
              'user_validation_error',
              {
                provider: provider.name,
                error: error.message,
                stack: error.stack
              },
              sessionId
            );

            logger.error('OIDC user validation error for provider', {
              component: 'OidcAuth',
              providerName: provider.name,
              error
            });
            return done(error, null);
          }
        }
      );

      // Register the strategy with a unique name
      const strategyName = `oidc-${provider.name}`;
      passport.use(strategyName, strategy);

      configuredProviders.set(provider.name, {
        ...provider,
        strategyName
      });

      logger.info('OIDC provider configured', {
        component: 'OidcAuth',
        providerName: provider.name
      });

      // logoutURL enables RP-Initiated Logout (GET /api/auth/oidc-logout), but the
      // provider must separately allow-list iHub's own URL as a post-logout redirect
      // target - a setup step iHub cannot verify from here. Surface it now so it's
      // caught during setup, not by a user hitting the IdP's error page at logout.
      // info, not warn: a configured logoutURL is a correct setup, and warning on
      // every boot for it trains operators to ignore the log.
      if (provider.logoutURL) {
        logger.info(
          'OIDC provider has logoutURL configured (RP-Initiated Logout) - your iHub URL ' +
            'must be allow-listed at the provider as a valid post-logout redirect target ' +
            '(e.g. Keycloak: client "Valid post logout redirect URIs"), otherwise logout ' +
            'will fail with an IdP-side error. See docs/oidc-authentication.md.',
          {
            component: 'OidcAuth',
            providerName: provider.name,
            logoutURL: provider.logoutURL
          }
        );
      }
    } catch (error) {
      logger.error('Failed to configure OIDC provider', {
        component: 'OidcAuth',
        providerName: provider.name,
        error
      });
    }
  }
}

/**
 * Fetch user information from OIDC provider
 */
async function fetchUserInfo(userInfoURL, accessToken, providerName, sessionId) {
  try {
    authDebugService.log(
      'oidc',
      'debug',
      'userinfo_request_start',
      {
        provider: providerName,
        url: userInfoURL,
        hasAccessToken: !!accessToken
      },
      sessionId
    );

    const response = await httpFetch(userInfoURL, {
      dependency: 'idp',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json'
      }
    });

    authDebugService.log(
      'oidc',
      'debug',
      'userinfo_response_received',
      {
        provider: providerName,
        status: response.status,
        statusText: response.statusText,
        headers: Object.fromEntries(response.headers.entries())
      },
      sessionId
    );

    if (!response.ok) {
      throw new Error(`Failed to fetch user info: ${response.status} ${response.statusText}`);
    }

    const userInfo = await response.json();

    authDebugService.log(
      'oidc',
      'info',
      'userinfo_parsed_success',
      {
        provider: providerName,
        userKeys: Object.keys(userInfo),
        hasEmail: !!userInfo.email,
        hasName: !!userInfo.name,
        hasSub: !!userInfo.sub
      },
      sessionId
    );

    return userInfo;
  } catch (error) {
    authDebugService.log(
      'oidc',
      'error',
      'userinfo_fetch_error',
      {
        provider: providerName,
        error: error.message,
        url: userInfoURL
      },
      sessionId
    );
    throw error;
  }
}

/**
 * Normalize user data from different OIDC providers
 */
function normalizeOidcUser(userInfo, provider, sessionId) {
  authDebugService.log(
    'oidc',
    'debug',
    'user_normalization_start',
    {
      provider: provider.name,
      userInfoKeys: Object.keys(userInfo),
      groupsAttribute: provider.groupsAttribute
    },
    sessionId
  );

  // Handle different provider formats
  const userId = userInfo.sub || userInfo.id || userInfo.preferred_username || userInfo.email;
  const email = userInfo.email || userInfo.mail || userInfo.emailAddress;
  const name =
    userInfo.name ||
    userInfo.displayName ||
    `${userInfo.given_name || ''} ${userInfo.family_name || ''}`.trim() ||
    userInfo.preferred_username ||
    email;

  authDebugService.log(
    'oidc',
    'debug',
    'user_fields_extracted',
    {
      provider: provider.name,
      userId: userId,
      email: email,
      name: name,
      hasUserId: !!userId,
      hasEmail: !!email,
      hasName: !!name
    },
    sessionId
  );

  // Extract groups from user info
  let groups = [];
  if (provider.groupsAttribute) {
    const groupsData = userInfo[provider.groupsAttribute];
    if (Array.isArray(groupsData)) {
      groups = groupsData;
    } else if (typeof groupsData === 'string') {
      groups = groupsData
        .split(',')
        .map(g => g.trim())
        .filter(Boolean);
    }

    authDebugService.log(
      'oidc',
      'debug',
      'groups_extracted',
      {
        provider: provider.name,
        groupsAttribute: provider.groupsAttribute,
        rawGroupsData: groupsData,
        extractedGroups: groups,
        groupsCount: groups.length
      },
      sessionId
    );
  }

  // Create user object with external groups
  let user = {
    id: userId,
    name: name,
    email: email,
    groups: [], // Will be populated by merging external and internal groups
    externalGroups: groups, // Store raw external groups for mapping and merging
    provider: provider.name,
    authMethod: 'oidc',
    authenticated: true,
    raw: userInfo // Keep raw data for debugging
  };

  authDebugService.log(
    'oidc',
    'debug',
    'user_object_created',
    {
      provider: provider.name,
      userId: user.id,
      externalGroupsCount: user.externalGroups.length,
      authMethod: user.authMethod
    },
    sessionId
  );

  // Enhance user with authenticated group and provider-specific groups
  const platform = configCache.getPlatform() || {};
  const authConfig = platform.auth || {};

  user = enhanceUserGroups(user, authConfig, provider);

  authDebugService.log(
    'oidc',
    'debug',
    'user_groups_enhanced',
    {
      provider: provider.name,
      userId: user.id,
      finalGroups: user.groups,
      groupsCount: user.groups.length
    },
    sessionId
  );

  return user;
}

/**
 * Initialize Passport for OIDC authentication
 */
export function initializePassport(app) {
  app.use(passport.initialize());

  // Serialize user for session (not used in stateless mode, but required by Passport)
  passport.serializeUser((user, done) => {
    done(null, user);
  });

  passport.deserializeUser((user, done) => {
    done(null, user);
  });
}

/**
 * Get list of configured OIDC providers
 */
export function getConfiguredProviders() {
  return Array.from(configuredProviders.values()).map(provider => ({
    name: provider.name,
    displayName: provider.displayName || provider.name,
    authURL: buildServerPath(`/api/auth/oidc/${provider.name}`),
    callbackURL:
      provider.callbackURL || buildServerPath(`/api/auth/oidc/${provider.name}/callback`),
    autoRedirect: provider.autoRedirect || false,
    enabled: provider.enabled
  }));
}

/**
 * Validate a returnUrl query parameter to prevent open-redirect attacks via
 * the OIDC callback (which appends ?oidc=success to the value).
 *
 * Allows:
 *  - Same-origin absolute URLs (host must match req.get('host'))
 *  - Relative paths starting with a single '/'
 *
 * Rejects (returns null):
 *  - Non-string values, including arrays from duplicate ?returnUrl= params
 *  - Cross-origin absolute URLs
 *  - Protocol-relative URLs ('//evil.com')
 *  - Backslash bypass attempts ('\\evil.com')
 *
 * @param {*} rawReturnUrl - Untrusted value from req.query.returnUrl.
 * @param {import('express').Request} req - Express request, used for host comparison.
 * @returns {string|null} Sanitized returnUrl, or null if invalid.
 */
function sanitizeReturnUrl(rawReturnUrl, req) {
  if (rawReturnUrl === null || rawReturnUrl === undefined) return null;
  if (typeof rawReturnUrl !== 'string') {
    logger.warn('[Security] OIDC returnUrl rejected: non-string value', {
      component: 'OidcAuth',
      type: typeof rawReturnUrl
    });
    return null;
  }

  // Normalize backslashes — '\evil.com' is parsed as '/evil.com' by some clients
  let value = rawReturnUrl.replaceAll('\\', '/');

  if (value.startsWith('//')) {
    // Protocol-relative — '//evil.com' resolves to https://evil.com
    logger.warn('[Security] OIDC returnUrl rejected: protocol-relative URL', {
      component: 'OidcAuth',
      returnUrl: rawReturnUrl
    });
    return null;
  }

  if (value.startsWith('http://') || value.startsWith('https://')) {
    try {
      const parsed = new URL(value);
      if (parsed.host !== req.get('host')) {
        logger.warn('[Security] OIDC returnUrl rejected: cross-origin', {
          component: 'OidcAuth',
          returnUrl: rawReturnUrl
        });
        return null;
      }
      return value;
    } catch {
      logger.warn('[Security] OIDC returnUrl rejected: invalid absolute URL', {
        component: 'OidcAuth',
        returnUrl: rawReturnUrl
      });
      return null;
    }
  }

  if (!value.startsWith('/')) {
    value = '/' + value;
  }
  return value;
}

/**
 * OIDC authentication route handler
 */
export function createOidcAuthHandler(providerName) {
  return (req, res, next) => {
    const provider = configuredProviders.get(providerName);
    if (!provider) {
      throw new ServiceError('NOT_FOUND', `OIDC provider '${providerName}' not found`);
    }

    // The return URL travels inside the signed state (utils/oidcLoginState.js).
    // Sanitize first to prevent open redirects through the callback's
    // `${returnUrl}?oidc=success` redirect.
    const sanitized = sanitizeReturnUrl(req.query.returnUrl, req);

    // Pass callbackURL at request time so buildServerPath() can detect the base path
    // from X-Forwarded-Prefix header for subpath deployments
    const callbackURL =
      provider.callbackURL || buildServerPath(`/api/auth/oidc/${providerName}/callback`);
    passport.authenticate(provider.strategyName, {
      scope: provider.scope || ['openid', 'profile', 'email'],
      callbackURL,
      // An object (not a string) makes passport hand it to the state store.
      state: sanitized ? { returnUrl: sanitized } : undefined
    })(req, res, next);
  };
}

/**
 * OIDC callback route handler
 */
export function createOidcCallbackHandler(providerName) {
  return (req, res, next) => {
    const sessionId = authDebugService.generateSessionId();

    authDebugService.log(
      'oidc',
      'info',
      'callback_handler_start',
      {
        provider: providerName,
        queryParams: req.query,
        hasState: !!req.query.state, // lgtm[js/sensitive-get-query] -- OIDC callback state by design (RFC 6749)
        hasCode: !!req.query.code, // lgtm[js/sensitive-get-query] -- OIDC authorization code by design (RFC 6749)
        hasError: !!req.query.error
      },
      sessionId
    );

    const provider = configuredProviders.get(providerName);
    if (!provider) {
      authDebugService.log(
        'oidc',
        'error',
        'provider_not_found',
        {
          provider: providerName,
          availableProviders: Array.from(configuredProviders.keys())
        },
        sessionId
      );

      // Redirect to app with error instead of returning JSON
      const errorMessage = encodeURIComponent(`OIDC provider '${providerName}' not found`);
      return res.redirect(`${buildServerPath('/')}?auth=error&message=${errorMessage}`);
    }

    // Pass callbackURL at request time for subpath deployment support
    const callbackURL =
      provider.callbackURL || buildServerPath(`/api/auth/oidc/${providerName}/callback`);
    passport.authenticate(provider.strategyName, { callbackURL }, (err, user, info) => {
      if (err) {
        authDebugService.log(
          'oidc',
          'error',
          'authentication_error',
          {
            provider: providerName,
            error: err.message,
            stack: err.stack,
            isStateVerificationError: err.message?.includes('Failed to verify request state')
          },
          sessionId
        );

        // Special handling for state verification errors
        if (err.message && err.message.includes('Failed to verify request state')) {
          authDebugService.log(
            'oidc',
            'error',
            'state_verification_failed',
            {
              provider: providerName,
              requestQuery: req.query,
              hasCookies: !!req.headers.cookie,
              cookieCount: req.headers.cookie?.split(';').length || 0
            },
            sessionId
          );

          logger.error('OIDC callback: OAuth state verification failed', {
            component: 'OidcAuth',
            error: err,
            // The names of the callback's query parameters only: their values are
            // the one-time authorization `code` and the `state`.
            queryParams: Object.keys(req.query || {}),
            // Names only, never the raw Cookie header: it carries the authToken
            // JWT and (for providers with a logoutURL) the oidcLogoutHint ID
            // token. Which cookies arrived is what actually diagnoses a state
            // failure; their values never were.
            cookieNames: Object.keys(req.cookies || {})
          });
        }

        recordAuthEvent('oidc', 'login_failure');
        // Redirect back to the app with error message instead of returning JSON
        const errorMessage = encodeURIComponent(
          err.message || 'Unable to verify authorization request state.'
        );
        return res.redirect(`${buildServerPath('/')}?auth=error&message=${errorMessage}`);
      }

      if (!user) {
        authDebugService.log(
          'oidc',
          'warn',
          'authentication_failed',
          {
            provider: providerName,
            info: info,
            reason: info?.message || 'User object not returned'
          },
          sessionId
        );

        logger.warn('OIDC authentication failed for provider', {
          component: 'OidcAuth',
          providerName,
          info
        });

        recordAuthEvent('oidc', 'login_failure');
        // Redirect back to the app with error message
        const errorMessage = encodeURIComponent(info?.message || 'Authentication failed');
        return res.redirect(`${buildServerPath('/')}?auth=error&message=${errorMessage}`);
      }

      authDebugService.log(
        'oidc',
        'info',
        'authentication_success',
        {
          provider: providerName,
          userId: user.id,
          userEmail: user.email,
          userGroups: user.groups,
          authMethod: user.authMethod
        },
        sessionId
      );

      try {
        // Generate JWT token using centralized token service
        const { token, expiresIn } = generateJwt(user, {
          authMode: 'oidc',
          authProvider: user.provider,
          additionalClaims: {
            authMethods: user.authMethods || ['oidc'],
            active: user.active !== false,
            persistedUser: user.persistedUser || false
          }
        });

        // Carry the ID token for a possible later RP-Initiated Logout
        // (https://openid.net/specs/openid-connect-rpinitiated-1_0.html) in a
        // dedicated httpOnly cookie. Consumed exclusively by
        // POST /api/auth/logout (presence only) and GET /api/auth/oidc-logout;
        // never exposed to client JS or included in any JSON API response.
        //
        // Called unconditionally: setOidcLogoutHint() *clears* any existing hint
        // when this provider has no logoutURL, so logging in via a second
        // provider can't leave the first provider's stale hint behind. See
        // utils/oidcLogoutHint.js.
        setOidcLogoutHint(res, req, {
          provider: providerName,
          idToken: info?.idToken,
          logoutURL: provider.logoutURL,
          maxAge: expiresIn * 1000
        });

        authDebugService.log(
          'oidc',
          'info',
          'jwt_token_generated',
          {
            provider: providerName,
            userId: user.id,
            tokenLength: token?.length || 0,
            expiresIn: expiresIn,
            authMode: 'oidc'
          },
          sessionId
        );

        recordAuthEvent('oidc', 'login_success');
        logAudit({
          req,
          action: 'login',
          resource: 'auth',
          resourceId: user.id,
          summary: `OIDC login succeeded (provider: ${providerName})`,
          source: 'web',
          actor: {
            id: user.id,
            // Same username a later request's JWT carries (it falls back to the
            // persisted id), so login and follow-up entries share one identity.
            username: user.username ?? user.id,
            name: user.name ?? user.email ?? user.id,
            groups: user.groups || [],
            authenticated: true
          },
          // The groups the provider sent and what each mapped to, for the
          // entry's detail view.
          details: buildLoginGroupDetails(user.loginGroups)
        });

        // Return URL from the signed login state; an OAuth authorization flow
        // that sent the user here comes back through it as well
        // (/api/oauth/authorize?...). Default to the base path.
        let returnUrl = info?.state?.returnUrl || buildServerPath('/');

        // In development, redirect to Vite dev server instead of backend
        const isDevelopment =
          process.env.NODE_ENV === 'development' || process.env.NODE_ENV !== 'production';
        if (isDevelopment && returnUrl.startsWith('/')) {
          // Convert relative URLs to Vite dev server URL
          const viteDevServer = process.env.VITE_DEV_SERVER || 'http://localhost:5173';
          returnUrl = `${viteDevServer}${returnUrl}`;
        }

        authDebugService.log(
          'oidc',
          'debug',
          'redirect_preparation',
          {
            provider: providerName,
            returnUrl: returnUrl,
            isDevelopment: isDevelopment,
            redirectDisabled: req.query.redirect === 'false'
          },
          sessionId
        );

        // Set HTTP-only cookie for authentication
        setAuthCookie(req, res, token, expiresIn);

        // For web flows, redirect back to the app. The session is the httpOnly cookie set
        // above; the token is never put in the URL (it would end up in history, logs and
        // Referer headers).
        if (req.query.redirect !== 'false') {
          // In the query, never inside a #fragment: the auth gate reads it from
          // location.search to know the sign-in just happened.
          const finalRedirectUrl = appendQueryParams(returnUrl, {
            oidc: 'success',
            provider: providerName
          });

          authDebugService.log(
            'oidc',
            'info',
            'auth_flow_complete_redirect',
            {
              provider: providerName,
              userId: user.id,
              finalRedirectUrl
            },
            sessionId
          );

          return res.redirect(finalRedirectUrl);
        }

        // For API flows, return JSON
        authDebugService.log(
          'oidc',
          'info',
          'auth_flow_complete_json',
          {
            provider: providerName,
            userId: user.id,
            responseFormat: 'json'
          },
          sessionId
        );

        res.json({
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            groups: user.groups,
            provider: user.provider,
            authMethod: user.authMethod
          },
          token,
          expiresIn
        });
      } catch (tokenError) {
        authDebugService.log(
          'oidc',
          'error',
          'jwt_token_generation_error',
          {
            provider: providerName,
            userId: user?.id,
            error: tokenError.message,
            stack: tokenError.stack
          },
          sessionId
        );

        logger.error('JWT token generation error for OIDC provider', {
          component: 'OidcAuth',
          providerName,
          error: tokenError
        });

        // Redirect back to the app with error message
        const errorMessage = encodeURIComponent('Token generation failed: ' + tokenError.message);
        return res.redirect(`${buildServerPath('/')}?auth=error&message=${errorMessage}`);
      }
    })(req, res, next);
  };
}

/**
 * Reconfigure providers when platform config changes
 */
export function reconfigureOidcProviders() {
  logger.info('Reconfiguring OIDC providers', { component: 'OidcAuth' });
  configureOidcProviders();
}

// Export for testing
export { configuredProviders, normalizeOidcUser };
