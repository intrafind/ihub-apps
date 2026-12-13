// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import cache, { DEFAULT_CACHE_TTL } from '../../utils/cache';
import { API_REQUEST_TIMEOUT } from '../client';
import { enhanceApiError, isAbort } from './apiErrors';
import { isApiErrorCode } from '../../../../shared/apiErrors.js';

export { isTimeoutError } from './apiErrors';

// Keep track of pending requests for deduplication
const pendingRequests = new Map();

/**
 * Writes a failed request to the console. Only a fixed classification reaches
 * it: the response body, the server's message and the query string can carry
 * what the user typed (a proxy in front of iFinder may echo it), so they stay
 * out. The code too, unless it is one of iHub's registry codes.
 */
function logApiError(error, enhancedError) {
  const path = String(error.config?.url ?? '').split(/[?#]/)[0];
  console.error(`API Error: ${enhancedError.status ?? 'network'} ${path}`, {
    status: enhancedError.status,
    code: isApiErrorCode(enhancedError.code) ? enhancedError.code : undefined,
    method: error.config?.method,
    path
  });
}

// Handle API responses with in-memory caching and optional ETag support
// Cache entries live only for the lifetime of the page. Data is kept in memory
// and not persisted to sessionStorage.
export const handleApiResponse = async (
  apiCall,
  cacheKey = null,
  ttl = DEFAULT_CACHE_TTL.MEDIUM,
  deduplicate = true,
  handleETag = false
) => {
  try {
    // Check cache first if cacheKey is provided
    if (cacheKey) {
      const cachedData = cache.get(cacheKey);
      if (cachedData && !handleETag) {
        console.log(`Cache hit for: ${cacheKey}`);
        // Support both old format (direct data) and new format (with data/etag)
        return cachedData.data !== undefined ? cachedData.data : cachedData;
      }
    }

    // Request deduplication - if we're already making this exact same request, reuse the promise
    // This prevents sending multiple identical requests simultaneously
    if (deduplicate && cacheKey) {
      const pendingRequest = pendingRequests.get(cacheKey);
      if (pendingRequest) {
        console.log(`Deduplicating request for: ${cacheKey}`);
        return pendingRequest;
      }
    }

    // Create a promise for the API call
    const requestPromise = (async () => {
      try {
        // Make the API call
        const response = await apiCall();

        // Handle 304 Not Modified response
        if (response.status === 304 || response.isNotModified) {
          console.log(`304 Not Modified for: ${cacheKey}`);
          const cachedData = cache.get(cacheKey);
          if (cachedData) {
            // Support both old format (direct data) and new format (with data/etag)
            return cachedData.data !== undefined ? cachedData.data : cachedData;
          }
          // If no cached data, this is an error condition
          throw new Error('304 Not Modified but no cached data available');
        }

        const data = response.data;

        // Cache the response if cacheKey is provided
        if (cacheKey && data) {
          const cacheEntry = { data, timestamp: Date.now() };

          // Store ETag if present
          if (handleETag && response.headers.etag) {
            cacheEntry.etag = response.headers.etag;
          }

          cache.set(cacheKey, cacheEntry, ttl);
        }

        return data;
      } catch (error) {
        const enhancedError = enhanceApiError(error);

        // Add request details to error for better debugging
        enhancedError.requestDetails = {
          url: error.config?.url,
          method: error.config?.method,
          timestamp: new Date().toISOString()
        };

        // An aborted request (its caller cancelled it, a newer one replaced it,
        // the view closed) is no error: nothing to report, and nothing a reader
        // of the console should chase.
        if (enhancedError.isCancelled || isAbort(error)) throw enhancedError;

        logApiError(error, enhancedError);
        throw enhancedError;
      } finally {
        // Always clear the pending request reference when done
        if (cacheKey) {
          pendingRequests.delete(cacheKey);
        }
      }
    })();

    // Store the promise for deduplication
    if (deduplicate && cacheKey) {
      pendingRequests.set(cacheKey, requestPromise);

      // Set a timeout to remove the pending request if it takes too long
      setTimeout(() => {
        if (pendingRequests.get(cacheKey) === requestPromise) {
          pendingRequests.delete(cacheKey);
        }
      }, API_REQUEST_TIMEOUT + 1000); // Slightly longer than the actual timeout
    }

    return requestPromise;
  } catch (error) {
    console.error('Error in handleApiResponse wrapper:', error);
    throw error;
  }
};
