// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The search profile a request of the iFinder project browser runs in: one of
 * the caller's own list (`iFinderScopes.listScopes`), else
 * `403 INTEGRATION_SCOPE_NOT_ALLOWED` with `details.available` (plan 4.4).
 * The one helper of E2 (`GET /profiles/{profileId}`), E3
 * (`POST /documents/_search`) and E4 (`POST /facets/{facetId}/_search`), so
 * all refuse a profile in the same shape; E3 and E4 resolve the profile and
 * its configuration for a body through {@link resolveBrowserContext}.
 *
 * @module services/integrations/ifinder/browserProfile
 */
import iFinderScopes, { SEARCH_PROFILE_NOT_AVAILABLE_MESSAGE } from '../scopes/iFinderScopes.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import { isIFinderFailure, toServiceError } from './IFinderError.js';
import { interactiveTimeoutMs } from '../ifinderConfig.js';
import { getProfileConfig } from './profileConfig.js';
import { ifinderProfileIdSchema } from '../../../validators/ifinderBrowserSchema.js';

/**
 * The refusal of a profile the caller may not use: `403
 * INTEGRATION_SCOPE_NOT_ALLOWED`, `details.available` the ids of the caller's
 * own profiles. The detail never names the profile asked for (plan 4.8,
 * control C21).
 *
 * @param {{scopes: Array<{id: string}>}} listing - The caller's profile list.
 * @param {Object} [options]
 * @param {string} [options.message] - The `detail`; the scope check's own by default.
 * @param {unknown} [options.cause] - The failure behind the refusal (iFinder's 403).
 * @returns {ServiceError}
 *
 * @example
 * throw profileRefusal(listing); // 403, details.available: ['contracts', 'offers']
 */
export function profileRefusal(
  listing,
  { message = SEARCH_PROFILE_NOT_AVAILABLE_MESSAGE, cause } = {}
) {
  return new ServiceError('INTEGRATION_SCOPE_NOT_ALLOWED', message, {
    ...(cause ? { cause } : {}),
    details: { available: listing.scopes.map(scope => scope.id) }
  });
}

/**
 * The profile a browser request runs in: `requested`, or the caller's default
 * profile when it names none, and only one of the caller's own list. Unlike a
 * chat search, a profile that could not be checked is not answered either.
 *
 * @param {Object} params
 * @param {Object} params.user - `req.user`.
 * @param {string|undefined} params.requested - The profile id the request names.
 * @param {AbortSignal} [params.signal]
 * @returns {Promise<{profile: {id: string, name: string}, listing: Object}>} The
 *   profile and the caller's whole list (for `getProfileConfig` and a later
 *   {@link profileRefusal}).
 * @throws {ServiceError} `INTEGRATION_SCOPE_NOT_ALLOWED` (403) with `details.available`.
 *
 * @example
 * const { profile } = await resolveBrowserProfile({ user: req.user, requested: 'contracts', signal });
 */
export async function resolveBrowserProfile({ user, requested, signal }) {
  const listing = await iFinderScopes.listScopes({ user, app: null, signal });
  const wanted = requested ?? listing.defaultScope;
  const profile = listing.scopes.find(scope => scope.id === wanted);
  if (!profile) throw profileRefusal(listing);
  return { profile, listing };
}

/**
 * The profile a request of E3 or E4 runs in and, unless it needs none, the
 * profile's browser configuration (E2's facets), as both check a body:
 *
 * - a `requested` id that is no profile id resolves nothing (`null`): the
 *   schema has already reported it among `issues`, and the body's own
 *   issues are answered alone;
 * - the profile is resolved as {@link resolveBrowserProfile} does, the
 *   configuration read as E2 reads it, with the interactive deadline and
 *   without counting a fallback (E2 counts it; E3 and E4 read the same
 *   configuration on every call);
 * - when that fails (the profile refused, iFinder down) while the body has
 *   issues, the body's issues are answered, not the failure: `null`. A
 *   request the client left is never turned into a validation answer.
 *
 * E3 restoring a stored selection passes `withConfig: false`: a restore
 * takes no filters to judge and asks for no facets, so it reads no
 * configuration (`config: null`).
 *
 * @param {Object} params
 * @param {Object} params.user - `req.user`.
 * @param {unknown} params.requested - The body's `profileId` (checked or not).
 * @param {string|undefined} params.lang - The body's checked `lang`.
 * @param {AbortSignal} params.signal
 * @param {boolean} [params.withConfig=true] - Whether to read the profile's configuration.
 * @param {Array<Object>} [params.issues=[]] - The body's issues so far.
 * @returns {Promise<{profile: {id: string, name: string}, listing: Object, config: Object|null}|null>}
 *   `null` when nothing was resolved and the caller answers `issues`.
 * @throws {ServiceError} `INTEGRATION_SCOPE_NOT_ALLOWED` (403) with
 *   `details.available`, or iFinder's failure, when the body has no issues.
 *
 * @example
 * const context = await resolveBrowserContext({ user, requested, lang, signal, issues });
 * if (!context) throw new ServiceError('VALIDATION_FAILED', message, { details: issues });
 */
export async function resolveBrowserContext({
  user,
  requested,
  lang,
  signal,
  withConfig = true,
  issues = []
}) {
  if (requested !== undefined && !ifinderProfileIdSchema.safeParse(requested).success) {
    return null;
  }
  try {
    const { profile, listing } = await resolveBrowserProfile({ user, requested, signal });
    if (!withConfig) return { profile, listing, config: null };
    const config = await getProfileConfig({
      user,
      profile,
      listing,
      lang,
      signal,
      timeout: interactiveTimeoutMs(),
      // E2 counts a fallback; E3 and E4 read the same configuration on every call.
      countFallback: false
    });
    return { profile, listing, config };
  } catch (error) {
    if (issues.length === 0 || signal?.aborted) throw error;
    return null;
  }
}

/**
 * A failure of an iFinder call of E3 or E4 as the route should answer it:
 * iFinder refusing the profile (403 or 404 on the call, which `toServiceError`
 * maps to `INTEGRATION_SCOPE_NOT_ALLOWED`) becomes the same refusal as iHub's
 * own profile check, with `details.available` from the caller's list (plan
 * 4.4: "Profile not in the caller's list, or iFinder refuses it"). Any other
 * failure is passed on as it is, for the route to map.
 *
 * @param {unknown} error - What the iFinder call rejected with.
 * @param {{scopes: Array<{id: string}>}} listing - The caller's profile list.
 * @returns {unknown}
 *
 * @example
 * try {
 *   return await iFinderService.search(params);
 * } catch (error) {
 *   throw withAvailableProfiles(error, listing);
 * }
 */
export function withAvailableProfiles(error, listing) {
  if (error instanceof ServiceError || !isIFinderFailure(error)) return error;
  const mapped = toServiceError(error, { target: 'profile' });
  if (mapped.code !== 'INTEGRATION_SCOPE_NOT_ALLOWED') return error;
  return profileRefusal(listing, { message: mapped.message, cause: error });
}
