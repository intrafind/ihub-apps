// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import configCache from '../configCache.js';
import { reviewerScopesOf } from '../services/routing/reviewers.js';
import { ServiceError } from '../utils/ServiceError.js';

/**
 * Approval requests of automatic model routing: admins, and the members of a
 * reviewer group (`review.reviewers` in the routing settings, #4515). Sets
 * `req.reviewerScopes` ('all' for an admin) so the route shows a reviewer only
 * the requests in their scope. Anonymous, delegated and machine principals
 * never pass, as with {@link module:middleware/adminAuth}.
 *
 * Fails closed: it calls `next()` only for an admin or a reviewer.
 */
export function routingReviewerAuth(req, res, next) {
  if (!req.user || req.user.id === 'anonymous') {
    throw new ServiceError('AUTH_REQUIRED', 'You must be logged in to access this resource.');
  }
  const scopes = reviewerScopesOf(req.user, configCache.getModelRouting?.() || null);
  if (!scopes) {
    throw new ServiceError(
      'FORBIDDEN',
      'Reviewing approval requests needs admin or reviewer rights.'
    );
  }
  req.reviewerScopes = scopes;
  next();
}
