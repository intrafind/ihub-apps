// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The rules around who is in the governance group, whose members may read other people's
 * chats (`isGovernance` in utils/authorization.js).
 *
 * An admin adds and removes single people, themselves included, on **Admin → Governance**
 * only (`routes/admin/governance.js`). The group stays an ordinary entry in `groups.json`,
 * so everything that checks a group sees it, but no other route changes it or its members.
 * Every change of the members has an audit entry of its own.
 */
import { GOVERNANCE_GROUP_ID, isGovernanceMember } from '../../shared/governance.js';
import { logAudit } from '../services/AuditLogService.js';
import { isGovernance } from './authorization.js';
import { ServiceError } from './ServiceError.js';

/** Where an admin changes the group, named in every refusal. */
const MANAGED_THERE = 'It is managed on the page Admin → Governance only.';

/**
 * Refuse a change of the governance group through a route that changes groups.
 *
 * @param {string} groupId - The group the request names
 * @throws {ServiceError} `FORBIDDEN`
 */
export function assertNotGovernanceGroup(groupId) {
  if (groupId !== GOVERNANCE_GROUP_ID) return;
  throw new ServiceError(
    'FORBIDDEN',
    `The Governance group cannot be changed here. ${MANAGED_THERE}`
  );
}

/**
 * Refuse a `groups.json` body that changes the governance group, for the routes that change
 * several groups at once or bring an older version back.
 *
 * @param {Object|null} before - The body as read under the lock (unchanged copy)
 * @param {Object} after - The body about to be stored
 * @throws {ServiceError} `FORBIDDEN`
 */
export function assertGovernanceGroupUnchanged(before, after) {
  const stored = data => JSON.stringify(data?.groups?.[GOVERNANCE_GROUP_ID]);
  if (stored(before) !== stored(after)) {
    assertNotGovernanceGroup(GOVERNANCE_GROUP_ID);
  }
}

/**
 * Refuse a change of a user that adds them to the governance group or takes them out.
 * A body that sends the membership back as it is passes.
 *
 * @param {Object|null} before - The stored record, or null for a new user
 * @param {Object} after - The record about to be stored
 * @throws {ServiceError} `FORBIDDEN`
 */
export function assertGovernanceMembershipUnchanged(before, after) {
  if (isGovernanceMember(before) === isGovernanceMember(after)) return;
  throw new ServiceError(
    'FORBIDDEN',
    `Who is in the Governance group cannot be changed here. ${MANAGED_THERE}`
  );
}

/** What decides which sign-in lands on an account (`findUserByIdentifier` in userManager.js). */
function signInOf(record) {
  const subjects = ['oidcData', 'proxyData', 'teamsData', 'ntlmData', 'ldapData'].map(
    data => record?.[data]?.subject ?? null
  );
  const text = value => (value ? String(value).toLowerCase() : null);
  return JSON.stringify([
    record?.passwordHash || null,
    text(record?.username),
    text(record?.email),
    ...subjects
  ]);
}

/**
 * Refuse a change of how a governance member signs in (password, email, login name, account
 * at an identity provider) by an admin who is no member: signing in as that person would put
 * their name on the reads in the audit log. An admin who needs it can join the group first,
 * which is on record.
 *
 * @param {Object} actor - `req.user`
 * @param {string} userId - The account that changes
 * @param {Object} before - Its stored record
 * @param {Object|undefined} after - The record about to be stored; an account that goes away
 *   can no longer sign in and passes
 * @throws {ServiceError} `FORBIDDEN`
 */
export function assertMayChangeSignIn(actor, userId, before, after) {
  if (!isGovernanceMember(before) || isGovernance(actor) || String(actor?.id) === userId) return;
  if (!after || signInOf(before) === signInOf(after)) return;
  throw new ServiceError(
    'FORBIDDEN',
    `Only a member of the Governance group can change how another member signs in (password, email, account): ${before.username || userId}. Join the group first, or remove this person from it.`
  );
}

/**
 * Write who came into the governance group, and who left it.
 *
 * @param {import('express').Request} req
 * @param {Object<string, Object>} before - Users by id, before the change
 * @param {Object<string, Object>} after - Users by id, after the change
 * @param {string} [how] - How it happened, when not by hand (`Backup import`)
 * @returns {{added: string[], removed: string[]}} User ids
 */
export function auditGovernanceMembers(req, before = {}, after = {}, how = null) {
  const membersOf = users => Object.keys(users).filter(id => isGovernanceMember(users[id]));
  const [was, is] = [membersOf(before), membersOf(after)];
  const added = is.filter(id => !was.includes(id));
  const removed = was.filter(id => !is.includes(id));
  const names = (ids, users) => ids.map(id => users[id].username || id).join(', ');
  const write = summary =>
    logAudit({
      req,
      action: 'update',
      resource: 'governance',
      resourceId: GOVERNANCE_GROUP_ID,
      summary: how ? `${how}: ${summary}` : summary
    });
  if (added.length > 0) {
    write(`May now read other people's chats (Governance): ${names(added, after)}`);
  }
  if (removed.length > 0) {
    write(`May no longer read other people's chats (Governance): ${names(removed, before)}`);
  }
  return { added, removed };
}
