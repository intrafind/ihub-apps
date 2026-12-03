// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which of a user's iFinder search profiles may be the default, best first.
 *
 * `parseSearchConfiguration` (`iFinderSearchProfiles.js`) decides `isDefault`
 * over the whole list iFinder sends, in the searchbar's order: the user's
 * `defaultSource`, then the administrator's `isDefault`, then the legacy
 * `default`, then the first. A caller that offers only part of the list (the
 * installation's allow-list, `iFinderScopes.listScopes`) must decide again
 * over what it offers, so the parser remembers the candidates here, beside
 * the list rather than on its entries: a profile stays `{ id, name, isDefault }`
 * for every other reader.
 *
 * A module of its own, so a test that replaces `iFinderSearchProfiles.js`
 * still gets these two functions.
 *
 * @module services/integrations/ifinder/defaultCandidates
 */

/** @type {WeakMap<Array<Object>, string[]>} */
const candidatesByList = new WeakMap();

/**
 * Remember the default candidates of a parsed profile list.
 *
 * @param {Array<Object>} profiles - the list the parser returns (the same array instance)
 * @param {string[]} candidates - profile ids, best first, each listed
 */
export function rememberDefaultCandidates(profiles, candidates) {
  candidatesByList.set(profiles, candidates);
}

/**
 * The ids that may be a profile list's default, best first: the user's
 * `defaultSource`, then the sources marked `isDefault`, then those marked
 * `default`. A caller that offers part of the list picks the first candidate
 * it offers, and its first offered profile when it offers none.
 *
 * A list the parser did not return (a stand-in's, a copy) has its `isDefault`
 * profiles as the only candidates.
 *
 * @param {Array<{id: string, isDefault?: boolean}>} profiles
 * @returns {string[]}
 *
 * @example
 * // defaultSource names `intranet`; `contracts` is marked isDefault
 * defaultCandidatesOf(profiles); // ['intranet', 'contracts']
 */
export function defaultCandidatesOf(profiles) {
  return (
    candidatesByList.get(profiles) ??
    profiles.filter(profile => profile.isDefault).map(profile => profile.id)
  );
}
