// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The built-in group whose members may read other people's chats and runs.
 *
 * Administrators are not members of it by default, and no other group carries the
 * right: it is held by single people an admin added (`server/utils/authorization.js`,
 * `isGovernance`). The id is longer than its name ("Governance") so that it does not
 * meet a group a customer already has.
 */
export const GOVERNANCE_GROUP_ID = 'chat-governance';

/** Whether a stored user is a member of the governance group. */
export function isGovernanceMember(record) {
  return (
    Array.isArray(record?.internalGroups) && record.internalGroups.includes(GOVERNANCE_GROUP_ID)
  );
}
