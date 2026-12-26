// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { isGovernance } from '../utils/authorization.js';
import { ServiceError } from '../utils/ServiceError.js';

/**
 * Only members of the governance group pass: the routes behind it hand out what other
 * people wrote. Admin rights are neither needed nor enough.
 *
 * Fails closed, like `adminAuth`.
 */
export function governanceAuth(req, res, next) {
  if (isGovernance(req.user)) return next();
  throw new ServiceError(
    'FORBIDDEN',
    'Only members of the Governance group may read what other people wrote.'
  );
}
