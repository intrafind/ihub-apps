// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder search profiles a user may search with.
 *
 * iFinder's public API has no "my search profiles" endpoint: profile listing
 * lives on the admin API, which an end-user token cannot reach, and the
 * iAssistants list (`/public-api/v0/assistants`) only names the profiles some
 * iAssistant happens to be composed with. The searchbar learns the user's
 * profiles from the configuration action of the internal search API,
 * `GET /internal-api/v2/search?action=getconfiguration`, which answers with the
 * searchbar configuration as a list of blocks, one of them
 * `{ sources: [{ value, name, default, … }] }`:
 *
 *   - `value` is the profile id, Base64-encoded;
 *   - `name` is the display name;
 *   - `isDefault` marks the user's default profile, the one the user chose
 *     in iFinder; `default` (what older answers and stand-ins send) marks the
 *     first profile.
 *
 * Which profile is the default, in this order: the first source marked
 * `isDefault`; when no source carries `isDefault: true`, the first marked
 * `default`; when none is marked, the first. Exactly one profile is the
 * default, so an answer that marks the first `default` and the second
 * `isDefault` makes the second the default, not the first.
 *
 * iHub reads the same list, as the user (the iFinder JWT), so what it calls
 * "available" is exactly what the searchbar offers that user. iFinder still
 * checks the profile on every search; this list decides which profile iHub asks
 * for, not what the user may see.
 *
 * The list is per *application*: iFinder assigns search profiles to a user per
 * application (`searchProfilesApplication.<app>`), and the configuration
 * action answers for the one named in `searchprofile.applications`, `ifinder`
 * (the searchbar) unless told otherwise. A profile assigned to the user only
 * under another application is not in the list. Ragtime itself does not check
 * the assignment of a named profile, so the application asked here must be the
 * one the installation assigns its iAssistant profiles under
 * (`iFinder.searchProfileApplication`).
 *
 * The configuration action requires the feature `fi_ifinder_allow` (iFinder
 * 6.9, TCC-1868): a user without it is answered with 403. The caller treats
 * that, like any other failure, as "unknown" rather than "no profiles".
 */
import { throttledFetch } from '../../requestThrottler.js';
import iFinderTokenProvider from './iFinderTokenProvider.js';
import logger from '../../utils/logger.js';
import { IFinderError, fromFailure, fromResponse } from './ifinder/IFinderError.js';
import { untilAborted } from '../../utils/requestSignal.js';

export const CONFIGURATION_PATH = '/internal-api/v2/search';

/** How long a user's profile list is kept when the caller passes no TTL. */
export const DEFAULT_CACHE_TTL_MS = 300000;

/**
 * How long a refusal (403: a user without `fi_ifinder_allow`) is remembered
 * per user (control C12): a user who opens the picker repeatedly does not send
 * one refused request after another. Other failures are not remembered.
 */
export const NEGATIVE_CACHE_TTL_MS = 60000;

/** The deadline of the shared read when the caller passes no `timeout`. */
export const DEFAULT_TIMEOUT_MS = 30000;

/**
 * Wait for the shared read under one caller's signal: a caller that goes away
 * stops waiting without touching the read others wait for.
 *
 * @template T
 * @param {Promise<T>} promise
 * @param {AbortSignal} [signal]
 * @returns {Promise<T>}
 */
function waitUnder(promise, signal) {
  return untilAborted(promise, signal, aborted => fromFailure('profiles', aborted.reason, aborted));
}

/** The iFinder application whose profile list is read: the searchbar's. */
export const DEFAULT_APPLICATION = 'ifinder';

/**
 * Decode a Base64 profile id, or null for a value that is not one.
 * @param {*} value
 * @returns {string|null}
 */
function decodeProfileId(value) {
  if (typeof value !== 'string') return null;
  const encoded = value.trim();
  if (!encoded || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(encoded)) return null;
  const decoded = Buffer.from(encoded, 'base64').toString('utf8').trim();
  return decoded && !decoded.includes('�') ? decoded : null;
}

/**
 * The search profiles in a `getconfiguration` response.
 *
 * @param {Object|Array} payload - the response body, `{ results: [...] }`
 * @returns {Array<{id: string, name: string, isDefault: boolean}>|null} the
 *   profiles in the order iFinder sorts them, or null when the response has no
 *   `sources` block at all (an unknown shape is not the same as "none")
 */
export function parseSearchProfiles(payload) {
  const blocks = Array.isArray(payload?.results)
    ? payload.results
    : Array.isArray(payload)
      ? payload
      : [];
  const block = blocks.find(entry => entry && Array.isArray(entry.sources));
  if (!block) return null;

  const profiles = [];
  const seen = new Set();
  for (const source of block.sources) {
    const id = decodeProfileId(source?.value);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof source.name === 'string' && source.name.trim() ? source.name.trim() : id;
    profiles.push({
      id,
      name,
      isDefault: false,
      explicit: source.isDefault === true,
      legacy: source.default === true
    });
  }
  // The precedence of the module comment: `isDefault`, then `default`, then the first.
  const chosen =
    profiles.find(profile => profile.explicit) ||
    profiles.find(profile => profile.legacy) ||
    profiles[0];
  return profiles.map(({ id, name }) => ({ id, name, isDefault: chosen?.id === id }));
}

/** Whether a failed read is iFinder's refusal (403), the one failure that is remembered. */
function isRefusal(error) {
  return error instanceof IFinderError && error.kind === 'http' && error.status === 403;
}

class IFinderSearchProfiles {
  constructor() {
    /** @type {Map<string, { value: Array, expiresAt: number }>} */
    this.cache = new Map();
    /** @type {Map<string, Promise<Array>>} in-flight reads, keyed as the cache */
    this.inFlight = new Map();
    /**
     * Refusals (403), keyed as the cache. Every caller of one user is answered
     * with the same `Error` instance for the TTL: never attach anything of one
     * request to it (a request id, a signal, a caller's message).
     * @type {Map<string, { error: Error, expiresAt: number }>}
     */
    this.failures = new Map();
    /**
     * Counts the resets. A read writes its answer, its refusal and its end
     * only while the count is the one it started under: a read that was in
     * flight when the config was reloaded must not write into the state
     * after it.
     */
    this.generation = 0;
    this.fetch = throttledFetch;
  }

  /** Drop every cached list and refusal. Called from the config reload hooks. */
  reset() {
    this.generation += 1;
    this.cache.clear();
    this.inFlight.clear();
    this.failures.clear();
  }

  /**
   * The search profiles the user may search with, cached per user.
   *
   * Concurrent reads for one user share one request (single flight). That
   * request runs with its own deadline (`timeout`) only, never with a
   * caller's signal: each caller waits for it under its own `signal`, so a
   * caller that goes away stops waiting without failing the others (finding
   * K7). A 403 is remembered for {@link NEGATIVE_CACHE_TTL_MS} (control C12);
   * other failures are not.
   *
   * @param {Object} params
   * @param {Object} params.user - authenticated user; the request is made as them
   * @param {string} params.baseUrl - iFinder base URL
   * @param {string} [params.application] - iFinder application whose assignments are read
   * @param {number} [params.ttlMs] - how long the list is cached
   * @param {number} [params.timeout] - deadline of the shared request in ms
   * @param {AbortSignal} [params.signal] - this caller's signal; it ends this caller's wait only
   * @returns {Promise<Array<{id: string, name: string, isDefault: boolean}>>}
   * @throws {IFinderError} when iFinder cannot be asked, refuses, or answers with
   *   something unreadable (`kind: 'shape'`); `kind: 'aborted'` or `'timeout'`
   *   when this caller's signal fired
   */
  getUserSearchProfiles({
    user,
    baseUrl,
    application = DEFAULT_APPLICATION,
    ttlMs = DEFAULT_CACHE_TTL_MS,
    timeout,
    signal
  }) {
    if (!user?.id || user.id === 'anonymous') {
      return Promise.reject(new Error('Search profiles can only be listed for a signed-in user'));
    }
    if (!baseUrl) return Promise.reject(new Error('No iFinder base URL configured'));

    const key = `${baseUrl}::${application}::${user.id}`;
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.value);

    const refused = this.failures.get(key);
    if (refused && refused.expiresAt > Date.now()) return Promise.reject(refused.error);
    if (refused) this.failures.delete(key);

    const lookup = this.inFlight.get(key);
    if (lookup) return waitUnder(lookup, signal);
    // A caller that has gone already starts no read nobody waits for.
    if (signal?.aborted) return Promise.reject(fromFailure('profiles', signal.reason, signal));
    return waitUnder(this.startLookup(key, { user, baseUrl, application, ttlMs, timeout }), signal);
  }

  /**
   * Start the shared read of one key and register it as in flight. Its
   * answer, its refusal and its end are written only while no reset() ran
   * since it started ({@link IFinderSearchProfiles#generation}).
   *
   * @private
   * @returns {Promise<Array>}
   */
  startLookup(key, { user, baseUrl, application, ttlMs, timeout }) {
    const generation = this.generation;
    const current = () => this.generation === generation;
    const lookup = this.fetchSearchProfiles({
      user,
      baseUrl,
      application,
      timeout: timeout || DEFAULT_TIMEOUT_MS
    })
      .then(profiles => {
        if (current()) this.cache.set(key, { value: profiles, expiresAt: Date.now() + ttlMs });
        return profiles;
      })
      .catch(error => {
        // iFinder's own refusal only, not a token exchange that wants a new sign-in.
        if (current() && isRefusal(error)) {
          this.failures.set(key, { error, expiresAt: Date.now() + NEGATIVE_CACHE_TTL_MS });
        }
        throw error;
      })
      .finally(() => {
        // Only its own entry: after a reset the key holds the next read.
        if (this.inFlight.get(key) === lookup) this.inFlight.delete(key);
      });
    // Every waiter may have left; the shared request still settles quietly.
    lookup.catch(() => {});
    this.inFlight.set(key, lookup);
    return lookup;
  }

  /**
   * One uncached read of the user's profiles, with its own deadline.
   * @private
   */
  async fetchSearchProfiles({ user, baseUrl, application, timeout }) {
    const url =
      `${baseUrl.replace(/\/+$/, '')}${CONFIGURATION_PATH}?` +
      new URLSearchParams({
        action: 'getconfiguration',
        'searchprofile.applications': application || DEFAULT_APPLICATION
      });

    const authorization = await iFinderTokenProvider.getAuthorizationHeader(user);
    let response;
    try {
      response = await this.fetch('iFinderSearchProfiles', url, {
        method: 'GET',
        headers: { Authorization: authorization, Accept: 'application/json' },
        ...(timeout ? { timeout } : {})
      });
    } catch (error) {
      throw fromFailure('profiles', error);
    }

    if (!response.ok) {
      // The body is read to free the connection and dropped: a raw upstream
      // body never goes into a message or a log line. 403 is a user without
      // `fi_ifinder_allow`; callers tell it apart by `status`.
      await response.text().catch(() => '');
      throw fromResponse('profiles', response, 'Reading the iFinder search profiles');
    }

    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      throw fromFailure('profiles', error);
    }
    const profiles = parseSearchProfiles(payload);
    if (!profiles) {
      throw new IFinderError('The iFinder configuration response lists no search profiles block', {
        kind: 'shape',
        operation: 'profiles'
      });
    }

    logger.debug('Read the iFinder search profiles of a user', {
      component: 'IFinderSearchProfiles',
      profileCount: profiles.length
    });
    return profiles;
  }
}

export default new IFinderSearchProfiles();
