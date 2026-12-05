// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which iFinder search profile iHub takes as a user's default.
 *
 * The order, first match wins (decided by the product owner on 2026-12-05):
 *
 *   1. the app's pin (`integrations.ifinder.pinnedScope`), or the
 *      installation's default when users may not change the profile
 *      (`allowUserSearchProfileChange: false`): enforced, it always wins.
 *      An app whose picker is hidden (`scopePicker: 'hidden'`) without a pin
 *      starts in its start profile, else the installation's default, too: a
 *      fixed app never follows the user (the app editor saves a hidden picker
 *      without a pin when the installation's default was not loaded yet);
 *   2. the profile the user chose in iFinder (the `defaultSource` block of
 *      `getconfiguration`), when it names a profile the user may use in iHub:
 *      listed by iFinder and offered by the allow-list. The user's own choice
 *      beats every default an admin set; only a pin enforces;
 *   3. the app's default (`integrations.ifinder.defaultScope`, not pinned);
 *   4. the installation's default (`iFinder.defaultSearchProfile`), when it is
 *      offered;
 *   5. iFinder's administrator default: the first source marked `isDefault`,
 *      else the first marked `default`;
 *   6. the first offered profile.
 *
 * Steps 2 to 5 only take a profile that is offered. The installation's default
 * always has a value (`searchprofile-standard` when none is set), so step 5
 * applies only when that profile is not offered to the user.
 *
 * `parseSearchConfiguration` (`iFinderSearchProfiles.js`) marks `isDefault`
 * over the whole list in iFinder's own (the searchbar's) order, which knows
 * neither the app nor the installation's default. It remembers here, beside
 * the list rather than on its entries, what steps 2 and 5 need: the user's
 * choice and the administrator's defaults. A profile stays
 * `{ id, name, isDefault }` for every other reader.
 *
 * A module of its own, so a test that replaces `iFinderSearchProfiles.js`
 * still gets these functions.
 *
 * @module services/integrations/ifinder/defaultCandidates
 */
import { appScopeSettings } from '../scopes/common.js';

/** The integration id an app binds iFinder under (`app.integrations.ifinder`). */
const INTEGRATION_ID = 'ifinder';

/**
 * @typedef {Object} DefaultCandidates
 * @property {string|null} userChoice - the profile the user chose in iFinder,
 *   when iFinder lists it; null when the user chose none, or an unlisted,
 *   empty or undecodable one
 * @property {string[]} adminDefaults - the sources marked `isDefault`, then
 *   those marked `default`, each once
 */

/** @type {WeakMap<Array<Object>, DefaultCandidates>} */
const candidatesByList = new WeakMap();

/**
 * Remember the default candidates of a parsed profile list.
 *
 * @param {Array<Object>} profiles - the list the parser returns (the same array instance)
 * @param {DefaultCandidates} candidates - profile ids, each listed
 */
export function rememberDefaultCandidates(profiles, candidates) {
  candidatesByList.set(profiles, {
    userChoice: candidates.userChoice ?? null,
    adminDefaults: [...candidates.adminDefaults]
  });
}

/**
 * The profile the user chose in iFinder, of a profile list the parser
 * returned; null for a list it did not return (a stand-in's, a copy), which
 * cannot tell the user's choice from the administrator's.
 *
 * @param {Array<{id: string}>} profiles
 * @returns {string|null}
 */
export function userChoiceOf(profiles) {
  return candidatesByList.get(profiles)?.userChoice ?? null;
}

/**
 * iFinder's administrator defaults of a profile list, best first. A list the
 * parser did not return has its `isDefault` profiles as the administrator's.
 *
 * @param {Array<{id: string, isDefault?: boolean}>} profiles
 * @returns {string[]}
 */
export function adminDefaultsOf(profiles) {
  return (
    candidatesByList.get(profiles)?.adminDefaults ??
    profiles.filter(profile => profile.isDefault).map(profile => profile.id)
  );
}

/**
 * The installation's allow-list; empty when a settings object carries none.
 *
 * @param {{allowedSearchProfiles?: string[]}} cfg
 * @returns {string[]}
 */
function allowListOf(cfg) {
  return Array.isArray(cfg.allowedSearchProfiles) ? cfg.allowedSearchProfiles : [];
}

/**
 * Whether the installation's allow-list ("Offered search profiles") lets a
 * profile be offered. An empty list offers every profile; the installation's
 * default is always offered.
 *
 * @param {{allowedSearchProfiles: string[], defaultSearchProfile: string}} cfg - `getIFinderConfig()`
 * @param {string} profileId
 * @returns {boolean}
 */
export function isAllowed(cfg, profileId) {
  const allowList = allowListOf(cfg);
  return (
    allowList.length === 0 ||
    allowList.includes(profileId) ||
    profileId === cfg.defaultSearchProfile
  );
}

/**
 * The profile every chat of the app searches, or null (step 1): the app's pin,
 * else the installation's default when users may not change the profile.
 *
 * @param {{allowUserSearchProfileChange: boolean, defaultSearchProfile: string}} cfg
 * @param {Object|null} app
 * @returns {string|null}
 */
export function enforcedProfile(cfg, app) {
  const { pinnedScope } = appScopeSettings(app, INTEGRATION_ID);
  if (pinnedScope) return pinnedScope;
  return cfg.allowUserSearchProfileChange ? null : cfg.defaultSearchProfile;
}

/**
 * The profile the default is fixed to, or null: the enforced profile
 * ({@link enforcedProfile}), else, for an app whose picker is hidden without a
 * pin, its start profile or the installation's default. Unlike a pin, the
 * hidden picker fixes only the default: the model may still name another
 * profile the user may use (`apps.md`, `scopePicker: hidden`).
 *
 * @param {Object} cfg - `getIFinderConfig()`
 * @param {Object|null} app
 * @returns {string|null}
 */
export function fixedDefaultProfile(cfg, app) {
  const enforced = enforcedProfile(cfg, app);
  if (enforced) return enforced;
  const { scopePicker, defaultScope } = appScopeSettings(app, INTEGRATION_ID);
  return scopePicker === 'hidden' ? defaultScope || cfg.defaultSearchProfile : null;
}

/**
 * The profiles a user is offered: the user's own list narrowed to the
 * allow-list; when the list is unknown (`null`: not read, refused, not
 * cached), the installation's default and the allow-list; when nothing of the
 * user's list is offered, the installation's default alone.
 *
 * @param {Object} cfg - `getIFinderConfig()`
 * @param {Array<{id: string}>|null} profiles - the user's list, as iFinder sends it
 * @returns {string[]} profile ids, never empty
 */
export function offeredProfileIds(cfg, profiles) {
  if (!profiles) return [...new Set([cfg.defaultSearchProfile, ...allowListOf(cfg)])];
  const offered = profiles.filter(profile => isAllowed(cfg, profile.id)).map(p => p.id);
  return offered.length > 0 ? offered : [cfg.defaultSearchProfile];
}

/**
 * The default profile, in the order of the module comment, over ids already
 * known. Pure: every input is passed in.
 *
 * @param {Object} params
 * @param {string[]} params.offered - the profiles the user is offered, never empty
 * @param {string|null} [params.enforced] - step 1
 * @param {string|null} [params.userChoice] - step 2
 * @param {string|null} [params.appDefault] - step 3
 * @param {string|null} [params.configuredDefault] - step 4
 * @param {string[]} [params.adminDefaults] - step 5, best first
 * @returns {string}
 *
 * @example
 * chooseDefaultProfile({
 *   offered: ['contracts', 'intranet'],
 *   userChoice: 'intranet',
 *   configuredDefault: 'contracts'
 * }); // 'intranet': the user's own choice comes before the installation's
 */
export function chooseDefaultProfile({
  offered,
  enforced = null,
  userChoice = null,
  appDefault = null,
  configuredDefault = null,
  adminDefaults = []
}) {
  if (enforced) return enforced;
  const isOffered = id => typeof id === 'string' && id !== '' && offered.includes(id);
  return (
    [userChoice, appDefault, configuredDefault, ...adminDefaults].find(isOffered) ?? offered[0]
  );
}

/**
 * The user's default profile for an app: {@link chooseDefaultProfile} with
 * every step read from the installation's settings, the app and the user's
 * profile list.
 *
 * @param {Object} params
 * @param {Object} params.cfg - `getIFinderConfig()`
 * @param {Object|null} [params.app] - the app (or workflow settings); null for none
 * @param {Array<{id: string, isDefault?: boolean}>|null} [params.profiles] - the
 *   user's list as `iFinderSearchProfiles` returns it; null when it is unknown,
 *   which skips steps 2 and 5
 * @returns {string}
 *
 * @example
 * defaultProfileFor({ cfg, app: null, profiles: null }); // cfg.defaultSearchProfile
 */
export function defaultProfileFor({ cfg, app = null, profiles = null }) {
  return chooseDefaultProfile({
    offered: offeredProfileIds(cfg, profiles),
    enforced: fixedDefaultProfile(cfg, app),
    userChoice: profiles ? userChoiceOf(profiles) : null,
    appDefault: appScopeSettings(app, INTEGRATION_ID).defaultScope,
    configuredDefault: cfg.defaultSearchProfile,
    adminDefaults: profiles ? adminDefaultsOf(profiles) : []
  });
}
