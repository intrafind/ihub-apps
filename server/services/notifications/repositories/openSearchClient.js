// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The few OpenSearch REST calls the OpenSearch notification repository needs,
 * over `httpFetch` (SSL whitelist, proxy, outbound metrics as `storage`).
 * No client library: the repository speaks plain JSON to `_doc`, `_create`,
 * `_search`, `_mget` and `_delete_by_query`.
 *
 * @module services/notifications/repositories/openSearchClient
 */
import { httpFetch } from '../../../utils/httpConfig.js';

/** A request OpenSearch answered with a status the caller did not expect. */
export class OpenSearchError extends Error {
  /**
   * @param {number} status
   * @param {string} type - OpenSearch's error type, e.g. `version_conflict_engine_exception`
   */
  constructor(status, type) {
    super(type ? `OpenSearch answered ${status} (${type})` : `OpenSearch answered ${status}`);
    this.name = 'OpenSearchError';
    this.status = status;
    this.type = type || null;
  }
}

/**
 * @param {Object} options
 * @param {string} options.url - e.g. `https://opensearch.example:9200`
 * @param {string} [options.username] - Basic auth
 * @param {string} [options.password]
 * @param {string} [options.apiKey] - `Authorization: ApiKey <apiKey>` instead of basic auth
 * @param {number} [options.timeoutMs] - Per request, default 10 s
 * @param {Function} [options.fetch] - Default `httpFetch` (tests)
 */
export function createOpenSearchClient({
  url,
  username,
  password,
  apiKey,
  timeoutMs = 10_000,
  fetch = httpFetch
}) {
  if (typeof url !== 'string' || !/^https?:\/\//.test(url)) {
    throw new Error('The OpenSearch notification storage needs an http(s) url');
  }
  let base = url;
  while (base.endsWith('/')) base = base.slice(0, -1);
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (apiKey) headers.Authorization = `ApiKey ${apiKey}`;
  else if (username) {
    const credentials = Buffer.from(`${username}:${password ?? ''}`).toString('base64');
    headers.Authorization = `Basic ${credentials}`;
  }

  /**
   * One request. Answers `{ status, body }` for a status in `accept`, throws
   * {@link OpenSearchError} for any other.
   *
   * @param {string} method
   * @param {string} path - Starts with `/`; ids already encoded
   * @param {Object} [options]
   * @param {Object} [options.query]
   * @param {Object} [options.body]
   * @param {number[]} [options.accept] - Default `[200, 201]`
   */
  async function request(method, path, { query, body, accept = [200, 201] } = {}) {
    const search = query
      ? `?${new URLSearchParams(
          Object.entries(query)
            .filter(([, value]) => value !== undefined && value !== null)
            .map(([key, value]) => [key, String(value)])
        )}`
      : '';
    const response = await fetch(`${base}${path}${search}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      timeout: timeoutMs,
      dependency: 'storage'
    });
    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!accept.includes(response.status)) {
      // Only the error type: the reason can carry document ids and values.
      throw new OpenSearchError(response.status, parsed?.error?.type);
    }
    return { status: response.status, body: parsed };
  }

  return { request };
}

/** A path segment: index names and document ids are user-chosen. */
export function segment(value) {
  return encodeURIComponent(String(value));
}
