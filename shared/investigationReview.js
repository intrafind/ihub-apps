// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The longest texts a person can write in the review of a case, in characters. The server refuses
 * a review with a longer one, so the fields of the page stop there.
 *
 * @module shared/investigationReview
 */
export const INVESTIGATION_REVIEW_LIMITS = Object.freeze({
  /** A changed sentence or one of the person's own. */
  sentence: 20_000,
  /** The explanation of a conflict. */
  note: 20_000,
  conclusion: 100_000
});
