// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An open access of a member of Governance to a person, as the Governance page stores it. The
 * server modules are loaded on the call: a test file may have to set `CONTENTS_DIR` first.
 *
 * @param {{id: string}} member
 * @param {{id: string}} person
 * @param {Object} [access] - Other fields: `from`, `to`, `expiresAt`
 * @returns {Promise<Object>} The stored access
 */
export async function openGovernanceAccess(member, person, access = {}) {
  const [{ governanceAccesses, newAccessId }, { pseudonymOf }] = await Promise.all([
    import('../../services/governance/governanceAccess.js'),
    import('../../services/chatExport/chatSelection.js')
  ]);
  return governanceAccesses.create(member.id, {
    id: newAccessId(),
    memberName: member.name || member.id,
    userId: person.id,
    personName: person.name || person.id,
    ownerIds: [person.id, await pseudonymOf(person.id)],
    reason: 'Ticket 4711',
    from: null,
    to: null,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    ...access
  });
}
