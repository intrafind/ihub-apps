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
 *   - `isDefault` marks the administrator's default, the first profile in
 *     iFinder's sort order (`SourcesHandler.java:70-85`); `default` (what
 *     older answers and stand-ins send) means the same.
 *
 * The profile the user chose is a separate block, `{ defaultSource: <value> }`
 * (`GetConfigurationAction.java:27`): the `value` of the source the user
 * stored, or `""` when the user stored none (`DefaultSourceProcessor.java:41-48`).
 *
 * Which profile `isDefault` marks is iFinder's own decision, in the
 * searchbar's order (`SearchProfiles.ts:218-244`,
 * `searchProfilesData.ts:33-39, 85-90`):
 *
 *   1. the user's `defaultSource`, when it names a listed source; an empty,
 *      undecodable or unlisted one is ignored;
 *   2. otherwise the administrator's default: the first source marked
 *      `isDefault`, else the first marked `default`;
 *   3. otherwise the first source.
 *
 * Exactly one profile is the default, so an answer that marks the first
 * `default` and the second `isDefault` makes the second the default, not the
 * first.
 *
 * That is not the default iHub searches: iHub also knows the app's pin and
 * default and the installation's `defaultSearchProfile`, and puts the user's
 * own choice before the installation's default, the administrator's after it
 * (`ifinder/defaultCandidates.js`, the order of 2026-12-05). The parser
 * remembers the user's choice and the administrator's defaults there for it.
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
 *
 * The same answer also describes each profile's facets and the custom labels
 * of the installation, and one read serves both (plan 4.8, S2):
 *
 *   - each source carries `facetConfig`, iFinder's `Facets` object: lists of
 *     `{ name }` per role (`standard`, `hierarchical`, `dateFilter`,
 *     `expanded`, `alphabetical`, `knowledgemap`, and `languageFilter`, whose
 *     entries add `hasMonolingual`). Gson writes the `Source` fields as they
 *     are named (`SourcesHandler.java:219-241`, `MiddlewareIntegrationTest.java:81-82`
 *     in the iFinder repository); `toMap()`'s `default`/`facetfields` form is
 *     only `toString()`'s;
 *   - a `{ translations: { <key>: { label_<lang>_<LANG>: text } } }` block
 *     holds the labels an administrator set (`ConfigurationHandler.java:115-161`);
 *     the searchbar reads a facet's under `ifs.filter.<field>`.
 *
 * {@link parseSearchConfiguration} reads all three; what a facet *is* (kind,
 * label, the fallback) is `ifinder/profileConfig.js`'s business.
 */
import { throttledFetch } from '../../requestThrottler.js';
import iFinderTokenProvider from './iFinderTokenProvider.js';
import logger from '../../utils/logger.js';
import { IFinderError, fromFailure, fromResponse } from './ifinder/IFinderError.js';
import { untilAborted } from '../../utils/requestSignal.js';
import { withRetrievalSpan } from '../../telemetry/traces.js';
import { rememberDefaultCandidates } from './ifinder/defaultCandidates.js';

export const CONFIGURATION_PATH = '/internal-api/v2/search';

/** How long a user's profile list is kept when the caller passes no TTL. */
export const DEFAULT_CACHE_TTL_MS = 300000;

/**
 * How long a refusal (403: a user without `fi_ifinder_allow`) is remembered
 * per user (control C12): a user who opens the picker repeatedly does not send
 * one refused request after another. Other failures are not remembered.
 */
export const NEGATIVE_CACHE_TTL_MS = 60000;

/**
 * How long a read that failed for a while (5xx, timeout, network) is
 * remembered for the calls that only want the user's default
 * (`iFinderService.defaultSearchProfileFor`): they fall back to the configured
 * default without a read, so sequential calls (a project's title batches) do
 * not each wait for a deadline. The picker and the browser still ask.
 */
export const TRANSIENT_FAILURE_TTL_MS = 30000;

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
 * The profile id the user chose as their default in iFinder, from the
 * `{ defaultSource }` block of a `getconfiguration` response.
 *
 * iFinder sends the `value` of the chosen source (the Base64 id), or `""`
 * when the user chose none. The id is only returned, never logged.
 *
 * @param {Array} blocks - the blocks of the response
 * @returns {string|null} the decoded profile id, or null when the block is
 *   missing, empty or not a Base64 id
 */
function readUserDefault(blocks) {
  const block = blocks.find(entry => isObject(entry) && 'defaultSource' in entry);
  return decodeProfileId(block?.defaultSource);
}

/** The blocks of a `getconfiguration` response, `{ results: [...] }` or a bare list. */
function blocksOf(payload) {
  if (Array.isArray(payload?.results)) return payload.results;
  return Array.isArray(payload) ? payload : [];
}

/** Whether a value is a plain JSON object (not null, not a list). */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The facet roles iHub reads from a `facetConfig`, by their wire names. The
 * others (`alphabetical`, `knowledgemap`, `languageFilter`) describe how the
 * searchbar shows a facet, not which facets there are.
 */
export const FACET_ROLES = Object.freeze(['standard', 'hierarchical', 'dateFilter', 'expanded']);

/** Every key a `facetConfig` may carry (`Facets` in `SourcesHandler.java:105-141`). */
const FACET_CONFIG_KEYS = new Set([
  ...FACET_ROLES,
  'alphabetical',
  'knowledgemap',
  'languageFilter'
]);

/** Every key a source may carry (`Source` fields, and the older `default`). */
const SOURCE_KEYS = new Set([
  'value',
  'name',
  'filter',
  'isDefault',
  'default',
  'searchFieldConfig',
  'facetConfig'
]);

/** The keys of a whole response besides the blocks. */
const TOP_LEVEL_KEYS = new Set(['results', 'systemData']);

/**
 * The translation keys iHub keeps: the facet labels the searchbar reads
 * (`ifs.filter.<field>`). The rest of the block (every other searchbar text)
 * is not iHub's business and would only grow the per-user cache.
 */
export const FACET_TRANSLATION_PREFIX = 'ifs.filter.';

/** A label entry of a translation: `label_<lang>_<LANG>`, as `facetLabel` reads it. */
const LABEL_KEY = /^label_[a-z]{2}_[A-Z]{2}$/;

/** Most characters a profile name keeps. */
export const MAX_PROFILE_NAME_LENGTH = 200;

/**
 * Characters a text from iFinder never keeps: control characters, and the
 * bidirectional overrides and isolates (U+202A–U+202E, U+2066–U+2069), which
 * would make a name or label display as something other than it is.
 */
const UNSAFE_TEXT = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu;

/**
 * A text from iFinder as iHub shows it: without {@link UNSAFE_TEXT}, trimmed,
 * and at most `maxLength` characters (code points, never half of one).
 *
 * @param {string} text
 * @param {number} [maxLength]
 * @returns {string}
 */
function cleanText(text, maxLength = Infinity) {
  const clean = text.replace(UNSAFE_TEXT, '').trim();
  if (clean.length <= maxLength) return clean;
  return Array.from(clean).slice(0, maxLength).join('').trim();
}

/**
 * The name of one facet entry: `{ name }` as iFinder writes it, or a bare
 * string as older stand-ins do; null for anything else.
 */
function facetEntryName(entry) {
  if (typeof entry === 'string') return entry.trim() || null;
  if (isObject(entry) && typeof entry.name === 'string') return entry.name.trim() || null;
  return null;
}

/**
 * A profile's `facetConfig`, read tolerantly.
 *
 * @param {*} raw - the source's `facetConfig`
 * @returns {null|{malformed: true}|{malformed: false, entryCount: number,
 *   standard: string[], hierarchical: string[], dateFilter: string[], expanded: string[]}}
 *   null when the source has none; `malformed` when it is not an object or a
 *   role is not a list; otherwise the names per role, in iFinder's order, and
 *   how many entries the listing roles held before unreadable ones were dropped
 */
function readFacetConfig(raw) {
  if (raw === undefined || raw === null) return null;
  if (!isObject(raw)) return { malformed: true };
  const config = { malformed: false, entryCount: 0 };
  for (const role of FACET_ROLES) {
    const list = raw[role];
    if (list === undefined || list === null) {
      config[role] = [];
      continue;
    }
    if (!Array.isArray(list)) return { malformed: true };
    if (role !== 'expanded') config.entryCount += list.length;
    config[role] = list.map(facetEntryName).filter(Boolean);
  }
  return config;
}

/**
 * The administrator's facet labels of a `translations` block: key →
 * (`label_<lang>_<LANG>` → text). Only `ifs.filter.*` keys
 * ({@link FACET_TRANSLATION_PREFIX}) and `label_xx_XX` entries are kept, each
 * text without control or bidi characters ({@link cleanText}). Maps, not
 * objects, so a key such as `ifs.filter.__proto__` is only a key.
 *
 * A label is not cut: it is plain text the client shows as it is.
 *
 * @param {*} raw
 * @returns {Map<string, Map<string, string>>}
 */
function readTranslations(raw) {
  const translations = new Map();
  if (!isObject(raw)) return translations;
  for (const [key, labels] of Object.entries(raw)) {
    if (!key.startsWith(FACET_TRANSLATION_PREFIX) || !isObject(labels)) continue;
    const byLanguage = new Map();
    for (const [labelKey, text] of Object.entries(labels)) {
      if (!LABEL_KEY.test(labelKey) || typeof text !== 'string') continue;
      const clean = cleanText(text);
      if (clean) byLanguage.set(labelKey, clean);
    }
    if (byLanguage.size > 0) translations.set(key, byLanguage);
  }
  return translations;
}

/**
 * Check a response against the shape iHub was written for, and throw on the
 * first key or entry it does not know. Only the tests call it (strict mode of
 * {@link parseSearchConfiguration}): production reads tolerantly, because an
 * iFinder that adds a field must not break the browser.
 *
 * @param {Object} payload
 * @throws {TypeError} naming the path of the first difference
 */
function assertKnownShape(payload) {
  if (!isObject(payload)) failShape('$', 'not an object');
  assertKnownKeys(payload, TOP_LEVEL_KEYS, '$');
  if (!Array.isArray(payload.results)) failShape('$.results', 'not a list');
  payload.results.forEach((block, index) => assertKnownBlock(block, `$.results[${index}]`));
}

/**
 * Throw the strict check's error for one path.
 * @param {string} path
 * @param {string} what
 * @throws {TypeError}
 */
function failShape(path, what) {
  throw new TypeError(`getconfiguration: ${what} at ${path}`);
}

/** Throw on the first key of `value` that `allowed` does not hold. */
function assertKnownKeys(value, allowed, path) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) failShape(`${path}.${key}`, 'unknown key');
  }
}

/** One block of the response, strictly ({@link assertKnownShape}). */
function assertKnownBlock(block, path) {
  if (!isObject(block)) failShape(path, 'not an object');
  if ('sources' in block) {
    if (!Array.isArray(block.sources)) failShape(`${path}.sources`, 'not a list');
    block.sources.forEach((source, n) => assertKnownSource(source, `${path}.sources[${n}]`));
  }
  if ('translations' in block) assertKnownTranslations(block.translations, `${path}.translations`);
}

/** One source of a `sources` block, strictly. */
function assertKnownSource(source, at) {
  if (!isObject(source)) failShape(at, 'not an object');
  assertKnownKeys(source, SOURCE_KEYS, at);
  if (typeof source.value !== 'string') failShape(`${at}.value`, 'not a string');
  if (!isObject(source.facetConfig)) failShape(`${at}.facetConfig`, 'missing');
  assertKnownFacetConfig(source.facetConfig, `${at}.facetConfig`);
}

/** A source's `facetConfig`, strictly: every role iHub reads, each a list of `{ name }`. */
function assertKnownFacetConfig(facets, path) {
  assertKnownKeys(facets, FACET_CONFIG_KEYS, path);
  for (const role of FACET_ROLES) {
    if (!Array.isArray(facets[role])) failShape(`${path}.${role}`, 'missing list');
  }
  for (const [role, list] of Object.entries(facets)) {
    if (!Array.isArray(list)) failShape(`${path}.${role}`, 'not a list');
    const allowed = new Set(role === 'languageFilter' ? ['name', 'hasMonolingual'] : ['name']);
    list.forEach((entry, i) => {
      const entryPath = `${path}.${role}[${i}]`;
      if (!isObject(entry) || typeof entry.name !== 'string') failShape(entryPath, 'not { name }');
      assertKnownKeys(entry, allowed, entryPath);
    });
  }
}

/** A `translations` block, strictly: key → (label key → text). */
function assertKnownTranslations(translations, path) {
  if (!isObject(translations)) failShape(path, 'not an object');
  for (const [key, labels] of Object.entries(translations)) {
    if (!isObject(labels)) failShape(`${path}.${key}`, 'not an object');
    for (const [labelKey, text] of Object.entries(labels)) {
      if (typeof text !== 'string') failShape(`${path}.${key}.${labelKey}`, 'not a string');
    }
  }
}

/**
 * Everything iHub reads from a `getconfiguration` response: the user's search
 * profiles, each profile's facets, and the administrator's labels.
 *
 * @param {Object|Array} payload - the response body, `{ results: [...] }`
 * @param {Object} [options]
 * @param {boolean} [options.strict=false] - throw on any key or entry iHub
 *   does not know (the fixture tests); off, unknown parts are ignored
 * @returns {{
 *   profiles: Array<{id: string, name: string, isDefault: boolean}>,
 *   facetConfigs: Map<string, ReturnType<typeof readFacetConfig>>,
 *   translations: Map<string, Map<string, string>>
 * }|null} null when the response has no `sources` block at all (an unknown
 *   shape is not the same as "no profiles")
 * @throws {TypeError} in strict mode only, naming the first unknown part
 *
 * @example
 * const configuration = parseSearchConfiguration(await response.json());
 * configuration.facetConfigs.get('searchprofile-standard')?.standard; // ['sourceName.keyword', …]
 */
export function parseSearchConfiguration(payload, { strict = false } = {}) {
  if (strict) assertKnownShape(payload);
  const blocks = blocksOf(payload);
  const block = blocks.find(entry => entry && Array.isArray(entry.sources));
  if (!block) return null;

  const profiles = [];
  const facetConfigs = new Map();
  for (const source of block.sources) {
    const id = decodeProfileId(source?.value);
    if (!id || facetConfigs.has(id)) continue;
    facetConfigs.set(id, readFacetConfig(source.facetConfig));
    const name =
      (typeof source.name === 'string' && cleanText(source.name, MAX_PROFILE_NAME_LENGTH)) || id;
    profiles.push({
      id,
      name,
      isDefault: false,
      explicit: source.isDefault === true,
      legacy: source.default === true
    });
  }
  // iFinder's precedence of the module comment: the user's `defaultSource`
  // (only when listed), then `isDefault`, then `default`, then the first.
  const userDefault = readUserDefault(blocks);
  const userChoice = profiles.some(profile => profile.id === userDefault) ? userDefault : null;
  const adminDefaults = [
    ...new Set([
      ...profiles.filter(profile => profile.explicit),
      ...profiles.filter(profile => profile.legacy)
    ])
  ].map(profile => profile.id);
  const chosen = userChoice ?? adminDefaults[0] ?? profiles[0]?.id;

  const translationBlock = blocks.find(entry => isObject(entry?.translations));
  const listed = profiles.map(({ id, name }) => ({ id, name, isDefault: chosen === id }));
  // For iHub's own order (`ifinder/defaultCandidates.js`), which tells the
  // user's choice from the administrator's and decides over what it offers.
  rememberDefaultCandidates(listed, { userChoice, adminDefaults });
  return {
    profiles: listed,
    facetConfigs,
    translations: readTranslations(translationBlock?.translations)
  };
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
  return parseSearchConfiguration(payload)?.profiles ?? null;
}

/** Whether a failed read is iFinder's refusal (403), the one failure that is remembered. */
function isRefusal(error) {
  return error instanceof IFinderError && error.kind === 'http' && error.status === 403;
}

/** The key of one user's list, for every per-user map. */
function userKey({ baseUrl, application = DEFAULT_APPLICATION, user }) {
  return `${baseUrl}::${application}::${user.id}`;
}

class IFinderSearchProfiles {
  constructor() {
    /**
     * The user's whole configuration (profiles, facets, labels), keyed
     * `${baseUrl}::${application}::${user.id}`.
     * @type {Map<string, { value: SearchConfiguration, expiresAt: number }>}
     */
    this.cache = new Map();
    /** @type {Map<string, Promise<SearchConfiguration>>} in-flight reads, keyed as the cache */
    this.inFlight = new Map();
    /**
     * Refusals (403), keyed as the cache. Every caller of one user is answered
     * with the same `Error` instance for the TTL: never attach anything of one
     * request to it (a request id, a signal, a caller's message).
     * @type {Map<string, { error: Error, expiresAt: number }>}
     */
    this.failures = new Map();
    /**
     * Reads that failed for a while ({@link TRANSIENT_FAILURE_TTL_MS}), keyed
     * as the cache; only {@link IFinderSearchProfiles#hasTransientFailure}
     * reads it.
     * @type {Map<string, { expiresAt: number }>}
     */
    this.transientFailures = new Map();
    /**
     * Counts the resets. A read writes its answer, its refusal and its end
     * only while the count is the one it started under: a read that was in
     * flight when the config was reloaded must not write into the state
     * after it.
     */
    this.generation = 0;
    this.fetch = throttledFetch;
    /** @type {Set<() => void>} what else is dropped with the lists ({@link IFinderSearchProfiles#onReset}) */
    this.resetListeners = new Set();
  }

  /**
   * Drop every cached list and refusal, and whatever registered with
   * {@link IFinderSearchProfiles#onReset}. Called from the config reload hooks.
   */
  reset() {
    this.generation += 1;
    this.cache.clear();
    this.inFlight.clear();
    this.failures.clear();
    this.transientFailures.clear();
    for (const listener of this.resetListeners) listener();
  }

  /**
   * Drop every expired list and refusal, of every user. Runs whenever an
   * entry is written, so the per-user maps hold the users of the last TTL,
   * not every user who ever opened the browser.
   *
   * @param {number} [now]
   */
  sweepExpired(now = Date.now()) {
    for (const map of [this.cache, this.failures, this.transientFailures]) {
      for (const [key, entry] of map) {
        if (entry.expiresAt <= now) map.delete(key);
      }
    }
  }

  /**
   * Drop another cache of the iFinder installation whenever the profile lists
   * are dropped, so it follows the same config reload path (the browser's
   * field catalog).
   *
   * @param {() => void} listener
   */
  onReset(listener) {
    this.resetListeners.add(listener);
  }

  /**
   * The search profiles the user may search with, cached per user: the
   * `profiles` of {@link IFinderSearchProfiles#getUserSearchConfiguration},
   * which takes the same parameters and shares its cache and its reads.
   *
   * @param {Object} params - see {@link IFinderSearchProfiles#getUserSearchConfiguration}
   * @returns {Promise<Array<{id: string, name: string, isDefault: boolean}>>}
   * @throws {IFinderError} as getUserSearchConfiguration
   */
  getUserSearchProfiles(params) {
    return this.getUserSearchConfiguration(params).then(configuration => configuration.profiles);
  }

  /**
   * Remember that a read of the user's list failed for a while
   * (`isTransientFailure` in `ifinder/IFinderError.js`), for {@link TRANSIENT_FAILURE_TTL_MS}.
   *
   * @param {{ user: Object, baseUrl: string, application?: string }} params
   */
  rememberTransientFailure(params) {
    this.sweepExpired();
    this.transientFailures.set(userKey(params), {
      expiresAt: Date.now() + TRANSIENT_FAILURE_TTL_MS
    });
  }

  /**
   * Whether a read of the user's list failed for a while within the last
   * {@link TRANSIENT_FAILURE_TTL_MS}.
   *
   * @param {{ user: Object, baseUrl: string, application?: string }} params
   * @returns {boolean}
   */
  hasTransientFailure(params) {
    const entry = this.transientFailures.get(userKey(params));
    return Boolean(entry) && entry.expiresAt > Date.now();
  }

  /**
   * The user's searchbar configuration, cached per user: the search profiles
   * they may search with, each profile's `facetConfig`, and the
   * administrator's labels ({@link parseSearchConfiguration}).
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
   * @returns {Promise<SearchConfiguration>}
   * @throws {IFinderError} when iFinder cannot be asked, refuses, or answers with
   *   something unreadable (`kind: 'shape'`); `kind: 'aborted'` or `'timeout'`
   *   when this caller's signal fired
   */
  getUserSearchConfiguration({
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
   * The read runs inside a retrieval span (`retrieval ifinder`,
   * `ihub.retrieval.operation=profile_config`), one per request to iFinder,
   * not one per waiting caller.
   *
   * @private
   * @returns {Promise<SearchConfiguration>}
   */
  startLookup(key, { user, baseUrl, application, ttlMs, timeout }) {
    const generation = this.generation;
    const current = () => this.generation === generation;
    const lookup = withRetrievalSpan(
      'ifinder',
      () =>
        this.fetchSearchConfiguration({
          user,
          baseUrl,
          application,
          timeout: timeout || DEFAULT_TIMEOUT_MS
        }),
      configuration => configuration.profiles.length,
      { operation: 'profile_config' }
    )
      .then(configuration => {
        if (current()) {
          this.sweepExpired();
          this.cache.set(key, { value: configuration, expiresAt: Date.now() + ttlMs });
        }
        return configuration;
      })
      .catch(error => {
        // iFinder's own refusal only, not a token exchange that wants a new sign-in.
        if (current() && isRefusal(error)) {
          this.sweepExpired();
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
   * One uncached read of the user's configuration, with its own deadline.
   * @private
   * @returns {Promise<SearchConfiguration>}
   */
  async fetchSearchConfiguration({ user, baseUrl, application, timeout }) {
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
    const configuration = parseSearchConfiguration(payload);
    if (!configuration) {
      throw new IFinderError('The iFinder configuration response lists no search profiles block', {
        kind: 'shape',
        operation: 'profiles'
      });
    }

    logger.debug('Read the iFinder search profiles of a user', {
      component: 'IFinderSearchProfiles',
      profileCount: configuration.profiles.length
    });
    return configuration;
  }
}

/**
 * @typedef {Object} SearchConfiguration
 * @property {Array<{id: string, name: string, isDefault: boolean}>} profiles
 * @property {Map<string, Object|null>} facetConfigs - per profile id, see {@link parseSearchConfiguration}
 * @property {Map<string, Map<string, string>>} translations - the administrator's labels
 */

export default new IFinderSearchProfiles();
