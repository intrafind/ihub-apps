// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { GOVERNANCE_GROUP_ID } from '../../../../../shared/governance.js';

/**
 * The groups a picker can assign or change: all but the Governance group, which is managed on
 * **Admin → Governance** only.
 *
 * @param {Object<string, Object>} [groups] - `groups` of `GET /admin/groups`
 * @returns {Object<string, Object>}
 */
export function assignableGroups(groups) {
  const { [GOVERNANCE_GROUP_ID]: _governance, ...rest } = groups || {};
  return rest;
}
