// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { GOVERNANCE_GROUP_ID } from '../../shared/governance.js';

/**
 * Built-in groups the permission model depends on. They cannot be deleted and
 * are restored by migration V215 if they were removed from groups.json.
 */
export const PROTECTED_GROUP_IDS = Object.freeze(['admins', 'users', 'anonymous', 'authenticated']);

/**
 * Every group an admin cannot delete. The governance group is not in the list above: it
 * came later, and migration V215, which reads that list, must keep doing what it did.
 */
export const UNDELETABLE_GROUP_IDS = Object.freeze([...PROTECTED_GROUP_IDS, GOVERNANCE_GROUP_ID]);
