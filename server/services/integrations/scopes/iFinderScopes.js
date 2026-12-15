// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * iFinder scopes: the search profiles a user may search in ("search in …").
 *
 * The list is the user's own, as iFinder's searchbar offers it
 * (`iFinderSearchProfiles`, read as the user), narrowed to the admin's
 * allow-list (the iFinder installation's "Offered search profiles"). When it cannot be read — a
 * user without the feature `fi_ifinder_allow` gets 403, or iFinder is down —
 * the configured default and the allow-list are offered instead, never an
 * empty list.
 *
 * A scope is fixed when the app pins one (`integrations.ifinder.pinnedScope`)
 * or the installation does not let users change the profile ("Users may
 * change the search profile" off, which pins the default).
 *
 * The default scope follows iHub's order (`ifinder/defaultCandidates.js`):
 * the pin, the user's own iFinder choice, the app's default, the
 * installation's default, iFinder's administrator default, the first offered.
 *
 * {@link resolveToolSearchProfile} is what binds the `iFinder_*` tools: the
 * chat's scope wins over whatever `searchProfile` the model passes.
 * {@link searchProfileNames} names the profiles the sources were found in.
 */
import iFinderService from '../iFinderService.js';
import iFinderSearchProfiles from '../iFinderSearchProfiles.js';
import { defaultProfileFor, enforcedProfile, isAllowed } from '../ifinder/defaultCandidates.js';
import logger from '../../../utils/logger.js';
import { isCoveredByAllIntegrations } from '../../../../shared/appWildcards.js';
import { mayUseIntegration } from '../integrationAccess.js';
import { chatSearchSchema, describeChatSearchForModel } from '../ifinder/chatSearch.js';

export const INTEGRATION_ID = 'ifinder';
/** The definition of the built-in iFinder installation. */
const DEFINITION_ID = 'com.intrafind/ifinder';

/** Prefix of the tools that belong to the iFinder integration. */
const TOOL_PREFIX = 'iFinder_';

/**
 * What an answer to a client says about a search profile the caller may not
 * use: it does not name the profile. An answer's `detail` is logged and
 * forwarded, and a profile id goes on no log line (plan 4.8, control C21).
 */
export const SEARCH_PROFILE_NOT_AVAILABLE_MESSAGE =
  'This iFinder search profile is not available to you';

/**
 * A scope the user may not search in. Its message names the profile: it goes
 * to the model of the user who asked (a tool result) and to their own chat
 * input, never into an HTTP answer's `detail`
 * ({@link SEARCH_PROFILE_NOT_AVAILABLE_MESSAGE}).
 */
export class SearchProfileNotAllowedError extends Error {
  constructor(searchProfile, available = []) {
    super(
      `The iFinder search profile "${searchProfile}" is not available to you.` +
        (available.length ? ` Available profiles: ${available.join(', ')}.` : '')
    );
    this.name = 'SearchProfileNotAllowedError';
    this.code = 'INTEGRATION_SCOPE_NOT_ALLOWED';
    this.searchProfile = searchProfile;
  }
}

function isSignedIn(user) {
  return Boolean(user?.id) && user.id !== 'anonymous';
}

/** Whether the admin allow-list lets a profile be offered (`defaultCandidates.js`). */
export { isAllowed };

/** The scope pinned for every chat of the app, or null. */
const pinnedScope = enforcedProfile;

/**
 * The user's default search profile for an app, for a search that names no
 * profile: the order of `ifinder/defaultCandidates.js` over the user's profile
 * list, read through the picker's cached loader (one read on a cold cache,
 * shared by concurrent callers; none on a warm one). When the list cannot be
 * read, the order runs without it; never throws
 * (`iFinderService.defaultSearchProfileFor`).
 *
 * @param {Object} params
 * @param {Object|null} [params.user] - without a signed-in user, the installation's order only
 * @param {Object|null} [params.app]
 * @param {AbortSignal} [params.signal]
 * @returns {Promise<string>}
 */
export function cachedDefaultSearchProfile({ user, app = null, signal } = {}) {
  return iFinderService.defaultSearchProfileFor(user, { app, signal });
}

/**
 * The user's own profile list for {@link iFinderScopes.listScopes}, or why
 * there is none.
 *
 * @param {Object} params
 * @param {Object} params.cfg - `iFinderService.getConfig()`
 * @param {Object} params.user
 * @param {AbortSignal} [params.signal] - When it fires during the read, the
 *   read's error is thrown instead of falling back.
 * @returns {Promise<{ profiles: Array|null, hint?: 'forbidden'|'unavailable' }>}
 */
async function readUserProfiles({ cfg, user, signal }) {
  if (!isSignedIn(user) || !cfg.baseUrl) return { profiles: null, hint: 'unavailable' };
  try {
    const profiles = await iFinderSearchProfiles.getUserSearchProfiles({
      user,
      baseUrl: cfg.baseUrl,
      application: cfg.searchProfileApplication,
      timeout: cfg.timeout,
      signal
    });
    return { profiles };
  } catch (error) {
    // The caller went away or its own deadline ran out: there is nobody
    // to offer a default to, and a caller that goes on (a picker search)
    // must not take the default for the user's list and search on.
    // Only iFinder's own failures fall back.
    if (signal?.aborted) throw error;
    logger.debug('Could not read the search profiles of the user; offering the defaults', {
      component: 'IFinderScopes',
      status: error?.status,
      error: error?.message
    });
    return { profiles: null, hint: error?.status === 403 ? 'forbidden' : 'unavailable' };
  }
}

/**
 * The scopes offered before a pin applies: the user's list narrowed to the
 * allow-list; when the list is unknown, the configured default and the
 * allow-list; when nothing of the list is offered, the configured default.
 *
 * @param {Object} cfg
 * @param {Array<{id: string, name: string}>|null} profiles
 * @returns {{ scopes: Array<{id: string, name: string}>, source: string, hint?: string }}
 */
function offeredScopes(cfg, profiles) {
  if (!profiles) {
    const ids = [...new Set([cfg.defaultSearchProfile, ...cfg.allowedSearchProfiles])];
    return { scopes: ids.map(id => ({ id, name: id })), source: 'configured-default' };
  }
  const scopes = profiles
    .filter(profile => isAllowed(cfg, profile.id))
    .map(profile => ({ id: profile.id, name: profile.name }));
  if (scopes.length > 0) return { scopes, source: 'ifinder' };
  // A user with none of the allowed profiles still gets the default; the
  // search itself then reports what iFinder thinks of it.
  return {
    scopes: [{ id: cfg.defaultSearchProfile, name: cfg.defaultSearchProfile }],
    source: 'configured-default',
    hint: 'no-profiles'
  };
}

/**
 * The offered scopes narrowed to the pinned one.
 *
 * @param {{ scopes: Array, source: string, hint?: string }} offered - {@link offeredScopes}
 * @param {Array<{id: string}>|null} profiles - the user's list
 * @param {string} pinned
 * @returns {{ scopes: Array, source: string, hint?: string }}
 */
function pinScopes(offered, profiles, pinned) {
  const known = offered.scopes.find(scope => scope.id === pinned);
  const scopes = [{ id: pinned, name: known?.name || pinned }];
  // Still offered, but iFinder does not list it for the user: the list is
  // then the configured one, not the user's own.
  if (offered.source === 'ifinder' && !profiles.some(profile => profile.id === pinned)) {
    return { scopes, source: 'configured-default', hint: 'no-profiles' };
  }
  return { ...offered, scopes };
}

const iFinderScopes = {
  id: INTEGRATION_ID,
  name: { en: 'iFinder', de: 'iFinder' },
  // A scope is where the integration searches ("search in …").
  action: 'search',

  // With a scope set there is no other profile to switch to.
  hiddenToolsWhenScoped: Object.freeze([`${TOOL_PREFIX}listProfiles`]),

  /** What the model is told about a chat bound to one search profile. */
  describeForModel(scopeId) {
    return (
      `iFinder search profile: every iFinder tool call in this conversation searches the ` +
      `search profile "${scopeId}", which is fixed for this chat. Do not pass another ` +
      '`searchProfile` and do not look for other search profiles; when a search finds ' +
      'nothing, refine the query or the filters instead.'
    );
  },

  /** What the model is told about a chat that searches inside an attached search. */
  describeSearchForModel(search) {
    return describeChatSearchForModel(search);
  },

  appliesTo({ app, user }) {
    if (!iFinderService.getConfig().enabled) return false;
    // The app binds the iFinder installation (its actions come from there):
    // by its id, its definition or through "every integration" (`"*"`).
    const bindings = app?.integrations;
    const instance = { id: INTEGRATION_ID, definition: DEFINITION_ID };
    const bound =
      Boolean(bindings?.[INTEGRATION_ID]) ||
      Boolean(bindings?.[DEFINITION_ID]) ||
      isCoveredByAllIntegrations(bindings, instance);
    // A user whose groups do not grant iFinder gets none of its tools, so the
    // search profile picker and the "searches the profile" note would be
    // about nothing (and cost an iFinder request per turn).
    return bound && mayUseIntegration(instance, user);
  },

  /**
   * The user's search profiles, narrowed to the allow-list. When iFinder
   * cannot say, the configured default and the allow-list are offered.
   *
   * @param {Object} params
   * @param {Object} params.user
   * @param {Object|null} params.app
   * @param {AbortSignal} [params.signal] - The caller's signal. When it fires
   *   during the read, the read's error is thrown (an `IFinderError` of kind
   *   `aborted` or `timeout`) instead of offering the defaults.
   * @returns {Promise<{ scopes: Array, defaultScope: string, fixed: boolean,
   *   source: 'ifinder'|'configured-default', hint?: string }>}
   */
  async listScopes({ user, app, signal }) {
    const cfg = iFinderService.getConfig();
    const { profiles, hint: readHint } = await readUserProfiles({ cfg, user, signal });
    const offered = offeredScopes(cfg, profiles);
    const pinned = pinnedScope(cfg, app);
    const {
      scopes,
      source,
      hint = readHint
    } = pinned ? pinScopes(offered, profiles, pinned) : offered;

    // Decided after the allow-list, in iHub's order (`defaultCandidates.js`):
    // the pin, the user's own choice, the app's default, the installation's
    // default, iFinder's administrator default, the first offered.
    const defaultScope = defaultProfileFor({ cfg, app, profiles });
    return {
      scopes: scopes.map(({ id, name }) => ({ id, name, isDefault: id === defaultScope })),
      defaultScope,
      fixed: Boolean(pinned),
      // Whether the list is the user's own: a list that could not be read is
      // only the configured default, so a scope outside it cannot be judged.
      verified: source === 'ifinder',
      source,
      ...(hint ? { hint } : {})
    };
  },

  async validateScope({ scopeId, user, app, signal }) {
    // Nothing picked and nothing pinned: no list to check against.
    if (!scopeId && !pinnedScope(iFinderService.getConfig(), app)) {
      return { ok: true, scopeId: null, fixed: false };
    }
    const listing = await this.listScopes({ user, app, signal });
    if (listing.fixed) return { ok: true, scopeId: listing.defaultScope, fixed: true };
    if (!scopeId) return { ok: true, scopeId: null, fixed: false };
    // The configured default is the admin's own choice and always allowed,
    // as it was before scopes existed, even for a user who lacks it.
    const cfg = iFinderService.getConfig();
    if (
      scopeId === cfg.defaultSearchProfile ||
      listing.scopes.some(scope => scope.id === scopeId)
    ) {
      return { ok: true, scopeId, fixed: false };
    }
    // The list could not be read and no allow-list narrows it: whether the
    // user has the profile is unknown, so it is passed on as is — the same
    // soft check iAssistant applies (`verifySearchProfileAccess`).
    if (!listing.verified && cfg.allowedSearchProfiles.length === 0) {
      return { ok: true, scopeId, fixed: false };
    }
    return {
      ok: false,
      code: 'INTEGRATION_SCOPE_NOT_ALLOWED',
      message: new SearchProfileNotAllowedError(scopeId).message,
      available: listing.scopes.map(scope => scope.id)
    };
  },

  /**
   * A search attached to the chat (`chatSearch.js`): its shape, and its
   * profile checked like a picked scope. A profile the app pins is the only
   * one a search may name.
   *
   * @param {Object} params
   * @param {unknown} params.search - As the turn sent it.
   * @param {Object} params.user
   * @param {Object|null} params.app
   * @param {AbortSignal} [params.signal]
   * @returns {Promise<{ ok: true, search: Object, scopeId: string } |
   *   { ok: false, code: string, message: string }>}
   */
  async validateSearch({ search, user, app, signal }) {
    const parsed = chatSearchSchema.safeParse(search);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_INTEGRATION_SCOPE',
        message: 'Invalid iFinder search for this chat'
      };
    }
    const scopeId = parsed.data.searchProfile;
    const result = await this.validateScope({ scopeId, user, app, signal });
    if (!result.ok) return result;
    if (result.scopeId !== scopeId) {
      return {
        ok: false,
        code: 'INTEGRATION_SCOPE_NOT_ALLOWED',
        message: new SearchProfileNotAllowedError(scopeId).message
      };
    }
    return { ok: true, search: parsed.data, scopeId };
  }
};

/**
 * The display names of the user's search profiles, by id, for the sources a
 * search or an iAssistant answer reports (#3056): "Contracts" rather than
 * `contracts_v2`.
 *
 * Read from the same per-user list as the scope picker
 * (`iFinderSearchProfiles`, cached), so naming the profiles costs no iFinder
 * request per hit, and none at all while the list is cached. Not narrowed to
 * the allow-list: a document found in a profile is named whatever offered it.
 *
 * @param {Object} params
 * @param {Object} params.user
 * @param {string} [params.baseUrl] - iFinder base URL; the iFinder connection's by default
 * @param {string} [params.application] - iFinder application whose profiles are read
 * @param {number} [params.ttlMs] - how long the list is cached
 * @param {AbortSignal} [params.signal]
 * @returns {Promise<Map<string, string>>} empty when the list cannot be read;
 *   never rejects, since a missing name only means the id is shown
 */
export async function searchProfileNames({ user, baseUrl, application, ttlMs, signal }) {
  if (!isSignedIn(user)) return new Map();
  try {
    const cfg = iFinderService.getConfig();
    const url = baseUrl || cfg.baseUrl;
    if (!url) return new Map();
    const profiles = await iFinderSearchProfiles.getUserSearchProfiles({
      user,
      baseUrl: url,
      application: application || cfg.searchProfileApplication,
      timeout: cfg.timeout,
      ...(ttlMs ? { ttlMs } : {}),
      signal
    });
    return new Map(profiles.map(profile => [profile.id, profile.name]));
  } catch (error) {
    logger.debug('Could not read the search profile names of the user; showing the ids', {
      component: 'IFinderScopes',
      status: error?.status,
      error: error?.message
    });
    return new Map();
  }
}

/**
 * The search profile an `iFinder_*` tool call searches.
 *
 * The chat's scope (`integrationScopes.ifinder`, set by iHub after the model's
 * arguments) wins over the model's `searchProfile`; a fixed scope wins over
 * both. A profile the model picks itself is checked like a picked scope.
 *
 * @param {Object} params - the tool call's params
 * @param {string} [params.searchProfile] - what the model asked for
 * @param {Object} [params.integrationScopes] - the chat's scopes
 * @param {Object} params.user
 * @param {Object} [params.appConfig]
 * @param {AbortSignal} [params.signal]
 * @returns {Promise<{ searchProfile: string, fixed: boolean }>}
 * @throws {SearchProfileNotAllowedError}
 */
export async function resolveToolSearchProfile({
  searchProfile,
  integrationScopes,
  user,
  appConfig,
  signal
}) {
  const cfg = iFinderService.getConfig();
  const chosen =
    typeof integrationScopes?.[INTEGRATION_ID] === 'string'
      ? integrationScopes[INTEGRATION_ID]
      : null;
  const requested = chosen || (typeof searchProfile === 'string' ? searchProfile : null);

  // Nothing asked for and nothing pinned: the user's default, from the
  // user's list (cached; read once when it is not).
  if (!requested && !pinnedScope(cfg, appConfig)) {
    return {
      searchProfile: await cachedDefaultSearchProfile({ user, app: appConfig, signal }),
      fixed: false
    };
  }

  const result = await iFinderScopes.validateScope({
    scopeId: requested,
    user,
    app: appConfig,
    signal
  });
  if (!result.ok) throw new SearchProfileNotAllowedError(requested, result.available);
  if (chosen && searchProfile && searchProfile !== result.scopeId) {
    // Neither profile is named: a profile id goes on no log line (plan 4.8, C21).
    logger.debug('The model named another search profile than the chat; using the chat scope', {
      component: 'IFinderScopes'
    });
  }
  return {
    searchProfile:
      result.scopeId || (await cachedDefaultSearchProfile({ user, app: appConfig, signal })),
    fixed: Boolean(chosen) || result.fixed
  };
}

export default iFinderScopes;
