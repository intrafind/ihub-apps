// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useContext, useReducer, useEffect, useCallback, useRef } from 'react';
import { AuthContext } from './authContextValue';
import { apiClient } from '../../api/client.js';
import { fetchAuthStatus, invalidateAuthStatusCache } from '../../api';
import {
  isSharedChatPath,
  buildPath,
  buildApiUrl,
  getApiBaseUrlOverride
} from '../../utils/runtimeBasePath';
import { getSafeReturnPath } from '../../utils/safeUrl';
import { bindChatIdsToUser } from '../../utils/chatId';
import { clearSessionStorageKeepingEmbed } from '../../utils/embedMode';
import { isElementEmbed } from '../../utils/elementEmbed';
import { authTokenKey } from '../../utils/authTokenKey';

// Auth action types
const AUTH_ACTIONS = {
  SET_LOADING: 'SET_LOADING',
  SET_USER: 'SET_USER',
  SET_ERROR: 'SET_ERROR',
  LOGOUT: 'LOGOUT',
  SET_AUTH_CONFIG: 'SET_AUTH_CONFIG'
};

// Initial state
const initialState = {
  user: null,
  isAuthenticated: false,
  isLoading: true,
  error: null,
  authConfig: {
    authMode: 'proxy',
    anonymousAuth: {
      enabled: true,
      defaultGroups: ['anonymous']
    },
    authMethods: {
      proxy: { enabled: false },
      local: { enabled: false },
      oidc: { enabled: false, providers: [] }
    }
  }
};

// Auth reducer
function authReducer(state, action) {
  switch (action.type) {
    case AUTH_ACTIONS.SET_LOADING:
      return {
        ...state,
        isLoading: action.payload,
        error: null
      };

    case AUTH_ACTIONS.SET_USER:
      return {
        ...state,
        user: action.payload,
        isAuthenticated: !!action.payload && action.payload.id !== 'anonymous',
        isLoading: false,
        error: null
      };

    case AUTH_ACTIONS.SET_ERROR:
      return {
        ...state,
        error: action.payload,
        isLoading: false
      };

    case AUTH_ACTIONS.LOGOUT:
      // Clear token from localStorage
      localStorage.removeItem(authTokenKey());
      return {
        ...state,
        user: null,
        isAuthenticated: false,
        isLoading: false,
        error: null
      };

    case AUTH_ACTIONS.SET_AUTH_CONFIG:
      return {
        ...state,
        authConfig: action.payload
      };

    default:
      return state;
  }
}

// Redirect to a stored return URL after successful authentication, skipping the
// redirect if we're already on the target page (e.g. embedded login in setup wizard).
// The stored value is only followed as a path on this app; anything else lands on
// the app root (see getSafeReturnPath).
function redirectToReturnUrl(logContext) {
  const returnUrl = sessionStorage.getItem('authReturnUrl');
  if (!returnUrl) return;

  sessionStorage.removeItem('authReturnUrl');
  // Embedded as <ihub-app>, the page is the host's: the app stays on its route.
  if (isElementEmbed()) return;
  const safeReturnPath = getSafeReturnPath(returnUrl);
  const currentPath = window.location.pathname;
  const returnPath = new URL(safeReturnPath, window.location.origin).pathname;
  if (currentPath !== returnPath) {
    console.log(`↩️ Redirecting to stored return URL after ${logContext}:`, safeReturnPath);
    window.location.href = safeReturnPath;
  }
}

// The return URL forwarded to a sign-in provider's start URL, as an absolute URL
// on this origin. The server validates it again; keeping the absolute form it has
// always received means its handling of relative paths (e.g. the dev-server
// prefix) does not come into play.
function returnUrlForProvider(returnUrl) {
  return new URL(getSafeReturnPath(returnUrl), window.location.origin).href;
}

// Create context
// The context object lives in its own module; see authContextValue.js.

// Auth provider component
export function AuthProvider({ children }) {
  const [state, dispatch] = useReducer(authReducer, initialState);

  // Get auth headers for API requests
  const getAuthHeaders = () => {
    const token = localStorage.getItem(authTokenKey());
    if (token) {
      return { Authorization: `Bearer ${token}` };
    }
    return {};
  };

  // Load authentication status
  const loadAuthStatus = useCallback(async () => {
    try {
      dispatch({ type: AUTH_ACTIONS.SET_LOADING, payload: true });

      // Shared, cached and deduplicated with PlatformConfigContext so a page
      // load fires /auth/status once. Login paths clear the API cache before
      // calling this, so a post-login refresh always reaches the server.
      const data = await fetchAuthStatus();

      // The server did not accept the stored token (expired, or left over from
      // before sign-in moved to the httpOnly cookie); any session came from the
      // cookie. Drop it so it is not sent in front of the cookie again.
      if (data?.bearerTokenRejected) {
        localStorage.removeItem(authTokenKey());
      }

      if (data.success !== false) {
        dispatch({
          type: AUTH_ACTIONS.SET_AUTH_CONFIG,
          payload: {
            authMode: data.authMode,
            anonymousAuth: data.anonymousAuth,
            authMethods: data.authMethods,
            autoRedirect: data.autoRedirect,
            // Per user: whether this viewer is offered the iFinder search
            // page. Kept here, not in the platform config, because it is
            // reloaded on every sign-in and sign-out.
            ifinderSearch: data.ifinderSearch
          }
        });

        if (data.authenticated && data.user) {
          // Clear any auto-redirect attempt tracking on successful authentication
          Object.keys(sessionStorage).forEach(key => {
            if (key.startsWith('autoRedirect_')) {
              sessionStorage.removeItem(key);
            }
          });

          // Clear logout parameter from URL on successful login
          const urlParams = new URLSearchParams(window.location.search);
          if (urlParams.get('logout') === 'true') {
            console.log('🧹 Clearing logout parameter after successful login');
            window.history.replaceState({}, document.title, window.location.pathname);
          }

          dispatch({ type: AUTH_ACTIONS.SET_USER, payload: data.user });
        } else {
          // If we had a token but auth status says not authenticated,
          // it means the token was invalidated or expired - clear it immediately
          const hadToken = !!localStorage.getItem(authTokenKey());
          if (hadToken) {
            console.log('🔐 Token invalidated by server (expired or auth mode change)');
            localStorage.removeItem(authTokenKey());
          }

          // Check for auto-redirect scenario
          // Only redirect if user is not authenticated AND not just logged out
          const urlParams = new URLSearchParams(window.location.search);
          const isLogoutPage = urlParams.get('logout') === 'true';

          // Store current URL for return after authentication (for all auth methods)
          // Only store if not already on login page and not just logged out
          if (!isLogoutPage && !window.location.pathname.includes('/login')) {
            const currentUrl = window.location.href;
            // Remove any existing auth-related query parameters
            const cleanUrl = currentUrl.split('?')[0];
            const searchParams = new URLSearchParams(window.location.search);
            searchParams.delete('oidc');
            searchParams.delete('provider');
            searchParams.delete('logout');
            const queryString = searchParams.toString();
            const returnUrl = queryString ? `${cleanUrl}?${queryString}` : cleanUrl;

            sessionStorage.setItem('authReturnUrl', returnUrl);
            console.log('📍 Stored return URL for post-authentication redirect:', returnUrl);
          }

          // Skip the OIDC auto-redirect when the app is iframed (e.g. the
          // Nextcloud embed) or embedded as <ihub-app> (the page is the host's).
          // An iframe can't complete an IdP redirect —
          // most IdPs serve X-Frame-Options: DENY — and our embed entries
          // run their own OAuth-popup flow before mounting <App />.
          const isIframed = typeof window !== 'undefined' && window.self !== window.top;

          // A shared chat page is left alone as well: a public link is meant
          // to open for a visitor with no account, and the server, not this
          // redirect, decides per link who may read it. The page itself sends
          // a viewer to the login when the link needs one.
          if (
            data.autoRedirect &&
            !data.authenticated &&
            !isLogoutPage &&
            !isIframed &&
            !isElementEmbed() &&
            !isSharedChatPath()
          ) {
            // Prevent infinite redirect loops by checking if we've already attempted a redirect
            const redirectAttemptKey = `autoRedirect_${data.autoRedirect.provider}`;
            const lastRedirectAttempt = sessionStorage.getItem(redirectAttemptKey);
            const now = Date.now();

            // Only redirect if we haven't attempted in the last 5 minutes
            if (
              !lastRedirectAttempt ||
              now - Number.parseInt(lastRedirectAttempt) > 5 * 60 * 1000
            ) {
              console.log(`🔀 Auto-redirecting to ${data.autoRedirect.provider} provider`);
              sessionStorage.setItem(redirectAttemptKey, now.toString());

              // Add returnUrl parameter to the OIDC redirect
              const returnUrl = returnUrlForProvider(
                sessionStorage.getItem('authReturnUrl') || window.location.href
              );
              const authUrl = data.autoRedirect.url;
              const separator = authUrl.includes('?') ? '&' : '?';
              const redirectUrl = `${authUrl}${separator}returnUrl=${encodeURIComponent(returnUrl)}`;

              window.location.href = redirectUrl;
              return; // Don't continue with normal auth flow
            } else {
              console.log(
                `⚠️ Skipping auto-redirect to ${data.autoRedirect.provider} - attempted recently`
              );
            }
          } else if (isLogoutPage) {
            console.log('🚫 Skipping auto-redirect - user just logged out');
          }

          dispatch({ type: AUTH_ACTIONS.SET_USER, payload: null });
        }
      } else {
        dispatch({ type: AUTH_ACTIONS.SET_USER, payload: null });
      }
    } catch (error) {
      console.error('Failed to load auth status:', error);
      dispatch({ type: AUTH_ACTIONS.SET_ERROR, payload: error.message });
    }
  }, []);

  // Login with external token (proxy auth)
  const loginWithToken = async token => {
    try {
      dispatch({ type: AUTH_ACTIONS.SET_LOADING, payload: true });

      // Store token
      localStorage.setItem(authTokenKey(), token);

      // Verify token by getting user info
      const response = await apiClient.get('/auth/user', {
        headers: { Authorization: `Bearer ${token}` }
      });

      const data = response.data;

      if (data.user) {
        // Clear any existing cached data to prevent permission leakage
        try {
          const { clearApiCache } = await import('../../api/utils/cache');
          clearApiCache();
        } catch (error) {
          // Cache clearing is optional, don't fail login
          console.warn('Could not clear API cache on token login:', error);
        }

        dispatch({ type: AUTH_ACTIONS.SET_USER, payload: data.user });

        // Check for stored return URL and redirect (for all auth methods)
        redirectToReturnUrl('token login');

        return { success: true };
      } else {
        localStorage.removeItem(authTokenKey());
        const error = 'Invalid token';
        dispatch({ type: AUTH_ACTIONS.SET_ERROR, payload: error });
        return { success: false, error };
      }
    } catch (error) {
      localStorage.removeItem(authTokenKey());
      console.error('Token login error:', error);
      const errorMessage = error.message || 'Token login failed';
      dispatch({ type: AUTH_ACTIONS.SET_ERROR, payload: errorMessage });
      return { success: false, error: errorMessage };
    }
  };

  // Handle the OIDC callback: the server set the httpOnly session cookie and redirected here
  const handleOidcCallback = useCallback(async () => {
    try {
      const urlParams = new URLSearchParams(window.location.search);

      if (urlParams.get('oidc') === 'success') {
        // Clean URL
        window.history.replaceState({}, document.title, window.location.pathname);

        // The session is the cookie the callback just set. A token left in localStorage by
        // an earlier session would be sent in front of it (the server reads the
        // Authorization header first), so drop it before asking who is signed in.
        localStorage.removeItem(authTokenKey());

        // Pick the session up from the cookie, then return to the page the user came from
        await loadAuthStatus();
        redirectToReturnUrl('oidc login');

        return { success: true };
      }
    } catch (error) {
      console.error('OIDC callback error:', error);
      dispatch({ type: AUTH_ACTIONS.SET_ERROR, payload: error.message });
      return { success: false, error: error.message };
    }
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, []);

  // Guard to prevent concurrent/recursive execution of the token-expired handler
  const isHandlingTokenExpired = useRef(false);

  // A remembered chat belongs to the user who started it (see
  // `bindChatIdsToUser`).
  useEffect(() => {
    if (!state.isLoading) bindChatIdsToUser(state.user?.id || 'anonymous');
  }, [state.isLoading, state.user?.id]);

  // The iFinder browser keeps a user's ticked documents in sessionStorage for
  // a while (`ihub.ifinderBrowser.selection.v1.<user>.<destination>`). When the
  // signed-in user goes away (logout, an expired session) or another user
  // takes over the tab, remove them, so the next person in this tab never
  // finds them. The prefix is spelled out here, not imported, so the shared
  // auth context does not pull in the lazily loaded browser; a test keeps it
  // equal to `SELECTION_KEY_PREFIX` of `features/ifinder-browser/config.js`.
  const previousUserIdRef = useRef(null);
  useEffect(() => {
    const userId = state.user?.id ?? null;
    const previous = previousUserIdRef.current;
    previousUserIdRef.current = userId;
    if (previous === null || previous === userId) return;
    try {
      const keys = [];
      for (let index = 0; index < sessionStorage.length; index += 1) {
        const key = sessionStorage.key(index);
        if (key?.startsWith('ihub.ifinderBrowser.selection.')) keys.push(key);
      }
      keys.forEach(key => sessionStorage.removeItem(key));
    } catch {
      // A storage the browser refuses to list holds nothing we could remove.
    }
  }, [state.user?.id]);

  // Load authentication status on mount and handle OIDC callback
  useEffect(() => {
    // Check if this is an OIDC callback
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('oidc') === 'success') {
      handleOidcCallback();
    } else {
      loadAuthStatus();
    }

    // Listen for token expiration events from API client
    const handleTokenExpired = async () => {
      if (isHandlingTokenExpired.current) return;
      isHandlingTokenExpired.current = true;

      try {
        console.log('🔐 Session expired - handling automatic relogin');

        // Clear the expired token
        const currentToken = localStorage.getItem(authTokenKey());
        if (currentToken) {
          localStorage.removeItem(authTokenKey());
        }

        // Store the current URL for return after re-authentication
        const currentUrl = window.location.href;
        const urlParams = new URLSearchParams(window.location.search);
        const isLogoutPage = urlParams.get('logout') === 'true';

        // Only store return URL if not on logout page
        if (!isLogoutPage) {
          sessionStorage.setItem('authReturnUrl', currentUrl);
          console.log('📍 Stored return URL for post-authentication redirect:', currentUrl);
        }

        // Try to get fresh auth config to check for auto-redirect
        try {
          // Drop the now-stale authenticated entry rather than bypassing the
          // cache, so every other consumer sees the refreshed status too.
          invalidateAuthStatusCache();
          const data = await fetchAuthStatus();

          // If auto-redirect is configured, redirect to the auth provider
          if (data.autoRedirect && !isLogoutPage && !isElementEmbed()) {
            const redirectAttemptKey = `autoRedirect_${data.autoRedirect.provider}`;
            const lastRedirectAttempt = sessionStorage.getItem(redirectAttemptKey);
            const now = Date.now();

            // Only redirect if we haven't attempted recently (prevent loops)
            if (
              !lastRedirectAttempt ||
              now - Number.parseInt(lastRedirectAttempt) > 5 * 60 * 1000
            ) {
              console.log(
                `🔀 Session expired - auto-redirecting to ${data.autoRedirect.provider} provider`
              );
              sessionStorage.setItem(redirectAttemptKey, now.toString());

              // Dispatch event for components to show reconnecting UI
              window.dispatchEvent(
                new CustomEvent('sessionExpiredReconnecting', {
                  detail: { provider: data.autoRedirect.provider }
                })
              );

              // Redirect to auth provider with return URL
              const returnUrl = returnUrlForProvider(
                sessionStorage.getItem('authReturnUrl') || currentUrl
              );
              const authUrl = data.autoRedirect.url;
              const separator = authUrl.includes('?') ? '&' : '?';
              const redirectUrl = `${authUrl}${separator}returnUrl=${encodeURIComponent(returnUrl)}`;

              window.location.href = redirectUrl;
              return; // Don't logout, we're redirecting for re-auth
            }
          }
        } catch (error) {
          console.error('Failed to check auto-redirect on session expiry:', error);
        }

        // If we reach here, no auto-redirect is configured or it was attempted recently
        // Signal the auth gate to show its overlay for re-authentication
        window.dispatchEvent(
          new CustomEvent('showAuthGate', {
            detail: { reason: 'tokenExpired' }
          })
        );

        // Also dispatch sessionExpired for any other UI components listening
        window.dispatchEvent(new CustomEvent('sessionExpired'));

        // Logout the user
        dispatch({ type: AUTH_ACTIONS.LOGOUT });
      } finally {
        isHandlingTokenExpired.current = false;
      }
    };

    window.addEventListener('authTokenExpired', handleTokenExpired);

    // Listen for successful re-authentication from the auth gate overlay
    const handleAuthGateSuccess = async () => {
      console.log('🔓 Auth gate re-authentication successful - refreshing auth state');
      // The auth gate is a standalone script that logs in via its own fetch calls,
      // bypassing our cache module, so the pre-login auth-status entry (and any
      // data cached for the previous identity) must be cleared before refetching.
      try {
        const { clearApiCache } = await import('../../api/utils/cache');
        clearApiCache();
      } catch (error) {
        console.warn('Could not clear API cache on auth gate success:', error);
      }
      loadAuthStatus();
    };
    window.addEventListener('authGateSuccess', handleAuthGateSuccess);

    return () => {
      window.removeEventListener('authTokenExpired', handleTokenExpired);
      window.removeEventListener('authGateSuccess', handleAuthGateSuccess);
    };
  }, [handleOidcCallback, loadAuthStatus]);

  // Shared login flow for username/password based auth methods (local, LDAP)
  const loginWithCredentials = async (endpoint, requestBody, errorContext) => {
    try {
      dispatch({ type: AUTH_ACTIONS.SET_LOADING, payload: true });

      const response = await apiClient.post(endpoint, requestBody);

      const data = response.data;

      if (data.user) {
        // Token is set as HTTP-only cookie by the server for security (XSS protection)
        // Store token in localStorage only if provided (for backward compatibility)
        if (data.token) {
          localStorage.setItem(authTokenKey(), data.token);
        }

        // Clear any existing cached data to prevent permission leakage
        try {
          const { clearApiCache } = await import('../../api/utils/cache');
          clearApiCache();
        } catch (error) {
          // Cache clearing is optional, don't fail login
          console.warn('Could not clear API cache on login:', error);
        }

        // Set user
        dispatch({ type: AUTH_ACTIONS.SET_USER, payload: data.user });

        // Refresh auth status to ensure all components are updated
        await loadAuthStatus();

        // Check for stored return URL and redirect
        redirectToReturnUrl('login');

        return { success: true };
      } else {
        const error = data.detail || 'Login failed';
        dispatch({ type: AUTH_ACTIONS.SET_ERROR, payload: error });
        return { success: false, error };
      }
    } catch (error) {
      console.error(`${errorContext} error:`, error);
      // Extract the error message from the response
      const errorMessage =
        error.response?.data?.detail || error.message || `${errorContext} failed`;
      dispatch({ type: AUTH_ACTIONS.SET_ERROR, payload: errorMessage });
      return { success: false, error: errorMessage };
    }
  };

  // Login with username/password using local authentication only
  const loginLocal = async (username, password) =>
    loginWithCredentials('/auth/local/login', { username, password }, 'Local login');

  // Login with username/password using LDAP authentication only
  const loginLdap = async (username, password, provider = null) => {
    const requestBody = { username, password };

    // Add provider if specified (for LDAP provider selection)
    if (provider) {
      requestBody.provider = provider;
    }

    return loginWithCredentials('/auth/ldap/login', requestBody, 'LDAP login');
  };

  // OIDC login - redirect to provider
  const loginWithOidc = (providerName, returnUrl = window.location.href) => {
    try {
      // Store return URL for after authentication (generic for all auth methods)
      sessionStorage.setItem('authReturnUrl', returnUrl);

      // Redirect to OIDC provider
      const authUrl = buildApiUrl(
        `auth/oidc/${providerName}?returnUrl=${encodeURIComponent(returnUrl)}`
      );
      window.location.href = authUrl;
    } catch (error) {
      console.error('OIDC login error:', error);
      dispatch({ type: AUTH_ACTIONS.SET_ERROR, payload: error.message });
    }
  };

  // Logout with comprehensive cleanup
  const logout = async () => {
    let oidcLogoutRequired = false;
    try {
      console.log('🔒 LOGOUT: Redirecting to logout page to prevent auto-redirect');

      // Always call the logout API, even when this tab believes it is not
      // authenticated. The endpoint is idempotent, and it is the only thing
      // that can tell us whether the browser still holds an OIDC logout hint -
      // which outlives our own JWT, so skipping the call when `isAuthenticated`
      // has already flipped to false would leave the provider's SSO session
      // alive and silently sign the next person in as this user.
      const response = await apiClient.post(
        '/auth/logout',
        {},
        {
          headers: getAuthHeaders()
        }
      );
      oidcLogoutRequired = response?.data?.oidcLogoutRequired === true;
    } catch (error) {
      console.error('Logout API error:', error);
    } finally {
      // Comprehensive cleanup
      await performLogoutCleanup();
      dispatch({ type: AUTH_ACTIONS.LOGOUT });

      // If authenticated via OIDC, first end the session at the provider too
      // (RP-Initiated Logout) before landing back home - otherwise the IdP's
      // SSO session stays active and the next login silently re-authenticates
      // without a login prompt. See GET /api/auth/oidc-logout.
      //
      // Not in an embedded host, though: an iframe (Nextcloud/Office embed)
      // can't render an IdP logout page - most serve X-Frame-Options: DENY -
      // and in the browser-extension panel buildApiUrl() returns an absolute
      // iHub URL, which would navigate the panel off the extension entirely.
      // Those hosts fall back to a local logout, same as before this feature.
      const isEmbeddedHost =
        (typeof window !== 'undefined' && window.self !== window.top) || !!getApiBaseUrlOverride();

      // Embedded as <ihub-app>: the page is the host's. Back to the start,
      // with the sign-in dialog.
      if (isElementEmbed()) {
        window.location.hash = '#/';
        window.__authGate?.show();
      } else {
        // Redirect to apps home page with logout parameter to prevent auto redirect
        // This ensures users don't remain on admin or other protected pages after logout
        window.location.href =
          oidcLogoutRequired && !isEmbeddedHost
            ? buildApiUrl('auth/oidc-logout')
            : buildPath('/?logout=true');
      }
    }
  };

  // Comprehensive logout cleanup function
  const performLogoutCleanup = async () => {
    try {
      // Clear authentication token
      localStorage.removeItem(authTokenKey());

      // Clear all auth-related localStorage items
      const authKeys = [authTokenKey(), 'userPreferences', 'lastLoginTime'];
      authKeys.forEach(key => localStorage.removeItem(key));

      // Clear all sessionStorage (contains temporary session data). An embed keeps its own
      // flag and view settings: the frame reloads without ?embed=true and must stay an embed.
      clearSessionStorageKeepingEmbed();

      // Clear API cache if available
      try {
        const { clearApiCache } = await import('../../api/utils/cache');
        clearApiCache();
      } catch (error) {
        // Cache clearing is optional, don't fail logout
        console.warn('Could not clear API cache:', error);
      }

      // Clear any cached user data from various sources
      const cacheKeys = [
        'recentApps',
        'recentPrompts',
        'recentItems',
        'favoriteApps',
        'favoritePrompts',
        'chatHistory',
        'uploadHistory',
        'appSettings'
      ];
      cacheKeys.forEach(key => {
        localStorage.removeItem(key);
        sessionStorage.removeItem(key);
      });

      // Clear any IndexedDB or other persistent storage if used
      if ('indexedDB' in window) {
        // Clear common iHub Apps databases
        const dbNames = ['ihubApps', 'chatHistory', 'userFiles'];
        dbNames.forEach(dbName => {
          try {
            indexedDB.deleteDatabase(dbName);
          } catch (error) {
            console.warn(`Could not clear IndexedDB ${dbName}:`, error);
          }
        });
      }

      // Clear browser caches if possible (Service Worker)
      if ('serviceWorker' in navigator && 'caches' in window) {
        caches
          .keys()
          .then(cacheNames => {
            return Promise.all(
              cacheNames.map(cacheName => {
                if (cacheName.includes('ihubApps') || cacheName.includes('api')) {
                  return caches.delete(cacheName);
                }
              })
            );
          })
          .catch(error => {
            console.warn('Could not clear service worker caches:', error);
          });
      }

      // Dispatch custom event for other components to clean up
      window.dispatchEvent(
        new CustomEvent('userLoggedOut', {
          detail: { timestamp: new Date().toISOString() }
        })
      );

      console.log('🧹 Logout cleanup completed - all user data cleared');
    } catch (error) {
      console.error('Error during logout cleanup:', error);
      // Don't prevent logout if cleanup fails
    }
  };

  // Refresh user data
  const refreshUser = async () => {
    if (!state.isAuthenticated) return;

    try {
      const response = await apiClient.get('/auth/user', {
        headers: getAuthHeaders()
      });

      const data = response.data;

      if (data.user) {
        dispatch({ type: AUTH_ACTIONS.SET_USER, payload: data.user });
      } else {
        // Token might be expired, logout
        dispatch({ type: AUTH_ACTIONS.LOGOUT });
      }
    } catch (error) {
      console.error('Failed to refresh user:', error);
      // Token might be expired, logout
      dispatch({ type: AUTH_ACTIONS.LOGOUT });
    }
  };

  // Check if user has permission for a resource
  const hasPermission = (resourceType, resourceId) => {
    if (!state.user?.permissions) return false;

    const allowedResources = state.user.permissions[resourceType];
    if (!allowedResources) return false;

    return (
      allowedResources.has?.('*') ||
      allowedResources.has?.(resourceId) ||
      allowedResources.includes?.('*') ||
      allowedResources.includes?.(resourceId)
    );
  };

  // Context value
  const value = {
    // State
    ...state,

    // Actions
    loginLocal,
    loginLdap,
    loginWithToken,
    loginWithOidc,
    handleOidcCallback,
    logout,
    refreshUser,
    loadAuthStatus,
    hasPermission,
    getAuthHeaders
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// Hook to use auth context
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

export { useOptionalAuth } from './authContextValue';
