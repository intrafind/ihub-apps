// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { isAdmin, isGovernance } from '../utils/authorization.js';
import { ServiceError } from '../utils/ServiceError.js';

/**
 * The page **Admin → Governance**: admins, and members of the governance group without
 * admin rights. Behind it is who holds the right and what is on record about it, never what
 * other people wrote: that takes `governanceAuth`.
 *
 * Fails closed, like `adminAuth`.
 */
export function governancePageAuth(req, res, next) {
  if (isAdmin(req.user) || isGovernance(req.user)) return next();
  throw new ServiceError(
    'FORBIDDEN',
    'The Governance page is for administrators and members of the Governance group.'
  );
}
