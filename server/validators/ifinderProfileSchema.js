// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The `profileId` path parameter of the iFinder browser routes
 * (`GET /api/integrations/ifinder/profiles/{profileId}`, plan 4.2, S2).
 *
 * A profile id is what iFinder names a search profile (`searchprofile-standard`,
 * `contracts`, `ifall`): the decoded id, as `getconfiguration` lists it after
 * Base64-decoding its `value`. iHub only checks that it can be one; whether the
 * caller may use it is the scope check's question.
 *
 * @module validators/ifinderProfileSchema
 */
import { z } from 'zod';
import { ServiceError } from '../utils/ServiceError.js';

/** Longest profile id, in characters. */
export const PROFILE_ID_MAX_LENGTH = 200;

/** A control character (`\p{Cc}`: C0, DEL, C1), which no profile id holds. */
const CONTROL = /\p{Cc}/u;

/**
 * A decoded profile id: 1 to {@link PROFILE_ID_MAX_LENGTH} characters, none of
 * them a control character.
 */
export const ifinderProfileIdSchema = z
  .string()
  .min(1, 'A search profile id is required')
  .max(PROFILE_ID_MAX_LENGTH, `A search profile id has at most ${PROFILE_ID_MAX_LENGTH} characters`)
  .refine(value => !CONTROL.test(value), 'A search profile id holds no control characters');

/**
 * The profile id of a request's path parameters, or a 400.
 *
 * Express has decoded the parameter already (`%2F` is `/`); the rule applies to
 * the decoded id.
 *
 * @param {Object} params - `req.params`
 * @returns {string} the profile id
 * @throws {ServiceError} `VALIDATION_FAILED` with one issue at `/profileId`
 *
 * @example
 * const profileId = parseProfileIdParam(req.params); // 'contracts'
 */
export function parseProfileIdParam(params) {
  const parsed = ifinderProfileIdSchema.safeParse(params?.profileId);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new ServiceError('VALIDATION_FAILED', issue.message, {
    details: { issues: [{ path: ['profileId'], code: issue.code, message: issue.message }] }
  });
}
