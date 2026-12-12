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

export const CONFIGURATION_PATH = '/internal-api/v2/search';

/** How long a user's profile list is kept when the caller passes no TTL. */
export const DEFAULT_CACHE_TTL_MS = 300000;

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

class IFinderSearchProfiles {
  constructor() {
    /** @type {Map<string, { value: Array, expiresAt: number }>} */
    this.cache = new Map();
    /** @type {Map<string, Promise<Array>>} in-flight reads, keyed as the cache */
    this.inFlight = new Map();
    this.fetch = throttledFetch;
  }

  /** Drop every cached list. Called from the config reload hooks. */
  reset() {
    this.cache.clear();
    this.inFlight.clear();
  }

  /**
   * The search profiles the user may search with, cached per user.
   *
   * @param {Object} params
   * @param {Object} params.user - authenticated user; the request is made as them
   * @param {string} params.baseUrl - iFinder base URL
   * @param {string} [params.application] - iFinder application whose assignments are read
   * @param {number} [params.ttlMs] - how long the list is cached
   * @param {number} [params.timeout] - request timeout in ms
   * @param {AbortSignal} [params.signal]
   * @returns {Promise<Array<{id: string, name: string, isDefault: boolean}>>}
   * @throws when iFinder cannot be asked or answers with something unreadable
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

    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const lookup = this.fetchSearchProfiles({ user, baseUrl, application, timeout, signal })
      .then(profiles => {
        this.cache.set(key, { value: profiles, expiresAt: Date.now() + ttlMs });
        return profiles;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });

    this.inFlight.set(key, lookup);
    return lookup;
  }

  /**
   * One uncached read of the user's profiles.
   * @private
   */
  async fetchSearchProfiles({ user, baseUrl, application, timeout, signal }) {
    const url =
      `${baseUrl.replace(/\/+$/, '')}${CONFIGURATION_PATH}?` +
      new URLSearchParams({
        action: 'getconfiguration',
        'searchprofile.applications': application || DEFAULT_APPLICATION
      });

    const response = await this.fetch('iFinderSearchProfiles', url, {
      method: 'GET',
      headers: {
        Authorization: await iFinderTokenProvider.getAuthorizationHeader(user),
        Accept: 'application/json'
      },
      ...(timeout ? { timeout } : {}),
      ...(signal ? { signal } : {})
    });

    if (!response.ok) {
      // The body is read to free the connection and dropped: a raw upstream
      // body never goes into a message or a log line.
      await response.text().catch(() => '');
      const error = new Error(`Reading the iFinder search profiles failed (${response.status})`);
      // 403 is a user without `fi_ifinder_allow`; callers tell it apart.
      error.status = response.status;
      throw error;
    }

    const profiles = parseSearchProfiles(await response.json());
    if (!profiles) {
      throw new Error('The iFinder configuration response lists no search profiles block');
    }

    logger.debug('Read the iFinder search profiles of a user', {
      component: 'IFinderSearchProfiles',
      profileCount: profiles.length
    });
    return profiles;
  }
}

export default new IFinderSearchProfiles();
