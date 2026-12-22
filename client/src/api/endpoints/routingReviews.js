// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A person's own approval requests of automatic model routing
 * (`/api/routing-reviews`). A request is filed with the blocked message
 * itself; these calls read and withdraw it.
 *
 * @module api/endpoints/routingReviews
 */
import { apiClient } from '../client';

/**
 * Withdraw an open request; the copy of the chat shared with it is deleted.
 *
 * @param {string} reviewId
 * @returns {Promise<Object>} The withdrawn request
 */
export async function withdrawRoutingReview(reviewId) {
  const { data } = await apiClient.post(
    `/routing-reviews/${encodeURIComponent(reviewId)}/_withdraw`,
    {}
  );
  return data;
}
