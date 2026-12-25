// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The rules around who is in the governance group, whose members may read other people's
 * chats (`isGovernance` in utils/authorization.js).
 *
 * An admin adds and removes single people, themselves included. Every such change has an
 * audit entry of its own, so it is not hidden in "Updated user".
 */
import { GOVERNANCE_GROUP_ID, isGovernanceMember } from '../../shared/governance.js';
import { logAudit } from '../services/AuditLogService.js';
import { isGovernance } from './authorization.js';
import { ServiceError } from './ServiceError.js';

/**
 * Refuse a new password for a governance member set by an admin who is none: signing in as
 * that person would put their name on the reads in the audit log. An admin who needs it can
 * join the group first, which is on record.
 *
 * @param {Object} actor - `req.user`
 * @param {string} userId - The account that gets the password
 * @param {Object} record - Its stored record, before the change
 * @throws {ServiceError} `FORBIDDEN`
 */
export function assertMaySetPassword(actor, userId, record) {
  if (!isGovernanceMember(record) || isGovernance(actor) || String(actor?.id) === userId) return;
  throw new ServiceError(
    'FORBIDDEN',
    'Only a member of the Governance group can set the password of another member. Join the group first, or remove this person from it.'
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
