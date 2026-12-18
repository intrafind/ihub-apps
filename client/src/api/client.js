// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import axios, { CanceledError } from 'axios';
import { getSessionId, shouldRenewSession, renewSession } from '../utils/sessionManager';
import { buildApiUrl } from '../utils/runtimeBasePath';
import { expireSession } from './utils/apiErrors';
import { shouldRetryOnce } from './utils/retryPolicy';
import { authTokenKey } from '../utils/authTokenKey';

// Use dynamic API URL based on runtime base path detection
const API_URL = import.meta.env.VITE_API_URL || buildApiUrl('');
const API_REQUEST_TIMEOUT = 30000; // 30 seconds timeout

/**
 * Whether this is a development build. Read here, where `import.meta` is already read, so that
 * the endpoint modules stay free of it: jest loads them as CommonJS, and the client tests mock
 * this module. A production build replaces `import.meta.env.DEV` with `false`.
 */
const IS_DEV_BUILD = import.meta.env.DEV;
const STREAMING_REQUEST_TIMEOUT = 300000; // 5 minutes for streaming requests
/** How long a GET that got no response waits before its one retry. */
const GET_RETRY_DELAY_MS = 1000;

/**
 * Wait before the one GET retry, unless the request's `AbortSignal` aborts
 * first: the caller no longer wants the answer (a newer search replaced it,
 * the dialog closed), so the retry must not run.
 *
 * Settles exactly once. On abort it rejects with axios' `CanceledError`,
 * which `isAbort` (`utils/apiErrors.js`) recognises, so the caller shows
 * nothing; the timer is cleared. When the time is up it resolves and removes
 * its abort listener, so a long-lived signal collects none.
 *
 * @param {number} ms - Milliseconds to wait.
 * @param {AbortSignal|undefined} signal - The request's signal, if any.
 * @param {Object} config - The axios request config, for the cancellation error.
 * @returns {Promise<void>}
 */
function waitBeforeRetry(ms, signal, config) {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CanceledError(undefined, config));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// Create axios instance with request timeout
const apiClient = axios.create({
  baseURL: API_URL,
  headers: {
    'Content-Type': 'application/json'
  },
  timeout: API_REQUEST_TIMEOUT,
  withCredentials: true, // Include cookies in requests
  // Configure axios to not treat 304 as an error
  validateStatus: function (status) {
    return (status >= 200 && status < 300) || status === 304;
  }
});

// Create axios instance for streaming requests with longer timeout
const streamingApiClient = axios.create({
  baseURL: API_URL,
  headers: {
    'Content-Type': 'application/json'
  },
  timeout: STREAMING_REQUEST_TIMEOUT,
  withCredentials: true, // Include cookies in requests
  // Configure axios to not treat 304 as an error
  validateStatus: function (status) {
    return (status >= 200 && status < 300) || status === 304;
  }
});

// Shared request interceptor function
const addRequestInterceptor = client => {
  client.interceptors.request.use(config => {
    // Get session ID (creates a new one if needed)
    const sessionId = getSessionId();

    // Renew session if it's close to expiry
    if (shouldRenewSession()) {
      renewSession();
    }

    // Add session ID to request headers
    config.headers['X-Session-ID'] = sessionId;

    // Add authentication header as fallback if token exists in localStorage
    // (for backward compatibility - cookies are preferred)
    const authToken = localStorage.getItem(authTokenKey());
    if (authToken) {
      config.headers['Authorization'] = `Bearer ${authToken}`;
    }

    return config;
  });
};

// Add request interceptor to both clients
addRequestInterceptor(apiClient);
addRequestInterceptor(streamingApiClient);

// Shared response interceptor function
const addResponseInterceptor = client => {
  client.interceptors.response.use(
    response => {
      // Handle 304 Not Modified responses properly
      if (response.status === 304) {
        response.isNotModified = true;
      }
      return response;
    },
    async error => {
      const originalRequest = error.config;

      // Handle authentication errors
      if (error.response?.status === 401) {
        // Office add-in requests are tagged with _isOfficeRequest and handled
        // by the Office interceptor in officeAuthBridge.js (which does a silent
        // token refresh + retry). Skip all main-app 401 logic for them to avoid
        // clearing the wrong localStorage key and dispatching stale events.
        if (originalRequest?._isOfficeRequest) {
          return Promise.reject(error);
        }
        // A request that expects a 401 as an answer — a shared chat asking
        // whether this link needs a sign-in — handles it itself. Treating it
        // as an expired session would clear a token that was never there and
        // raise the sign-in overlay over a page that already says "sign in".
        if (originalRequest?._suppressAuthExpired) {
          return Promise.reject(error);
        }

        // Don't trigger token-expired handling for /auth/status — it's called by
        // the handler itself, so re-dispatching would cause an infinite loop
        expireSession({ notify: !originalRequest.url?.includes('/auth/status') });

        // Don't retry auth requests to avoid infinite loops
        return Promise.reject(error);
      }

      // Only retry GET requests without a response, and only once; never a
      // timed-out interactive iFinder request, never a request its caller
      // cancelled (see retryPolicy.js).
      if (shouldRetryOnce(error)) {
        // Aborted between the failure and here: no wait, no retry.
        if (originalRequest.signal?.aborted) {
          throw new CanceledError(undefined, originalRequest);
        }
        originalRequest._retry = true;
        console.log('Network error, retrying request once:', originalRequest.url);

        // Wait a moment before retrying; an abort during the wait ends the request.
        await waitBeforeRetry(GET_RETRY_DELAY_MS, originalRequest.signal, originalRequest);
        return client(originalRequest);
      }

      return Promise.reject(error);
    }
  );
};

// Add response interceptor to both clients
addResponseInterceptor(apiClient);
addResponseInterceptor(streamingApiClient);

export {
  apiClient,
  streamingApiClient,
  API_REQUEST_TIMEOUT,
  STREAMING_REQUEST_TIMEOUT,
  IS_DEV_BUILD
};
