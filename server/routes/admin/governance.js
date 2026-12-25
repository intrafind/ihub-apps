// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The members of the governance group, who may read other people's chats
 * (**Admin → Governance**, `docs/governance.md`).
 *
 * The only routes that change who is in it. Everywhere else the group is read-only
 * (`utils/governanceGuards.js`).
 */
import { GOVERNANCE_GROUP_ID } from '../../../shared/governance.js';
import { adminAuth } from '../../middleware/adminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { sendCreated } from '../../utils/created.js';
import { addGroupMembers, listGroupMembers, removeGroupMember } from './groupMembers.js';

const MEMBERS_PATH = '/api/admin/governance/members';

export default function registerAdminGovernanceRoutes(app) {
  /**
   * @swagger
   * /api/admin/governance/members:
   *   get:
   *     summary: List who may read other people's chats
   *     description: The members of the Governance group, sorted by display name.
   *     tags:
   *       - Admin
   *       - Governance
   *     security:
   *       - adminAuth: []
   *     responses:
   *       200:
   *         description: The members, as `{ items }`
   *       404:
   *         description: The Governance group is missing from `groups.json`
   */
  app.get(buildServerPath(MEMBERS_PATH), adminAuth, async (_req, res) => {
    res.json({ items: await listGroupMembers(GOVERNANCE_GROUP_ID) });
  });

  /**
   * @swagger
   * /api/admin/governance/members:
   *   post:
   *     summary: Allow people to read other people's chats
   *     description: |
   *       Adds the users to the Governance group. Users that already are members are left
   *       alone. All users are checked first: if one does not exist, none is added. The
   *       change is written to the audit log.
   *     tags:
   *       - Admin
   *       - Governance
   *     security:
   *       - adminAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [userIds]
   *             properties:
   *               userIds:
   *                 type: array
   *                 items:
   *                   type: string
   *     responses:
   *       201:
   *         description: The users that were added, as `{ items }`; `Location` is the member list
   *       400:
   *         description: The `userIds` list is missing, empty or malformed
   *       404:
   *         description: The group, or one of the users, does not exist
   */
  app.post(buildServerPath(MEMBERS_PATH), adminAuth, async (req, res) => {
    sendCreated(res, MEMBERS_PATH, { items: await addGroupMembers(req, GOVERNANCE_GROUP_ID) });
  });

  /**
   * @swagger
   * /api/admin/governance/members/{userId}:
   *   delete:
   *     summary: Take the right to read other people's chats from a person
   *     description: Removes the user from the Governance group. The change is written to the audit log.
   *     tags:
   *       - Admin
   *       - Governance
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: userId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       204:
   *         description: The user is no longer a member
   *       404:
   *         description: The user does not exist or is not a member
   */
  app.delete(buildServerPath(`${MEMBERS_PATH}/:userId`), adminAuth, async (req, res) => {
    await removeGroupMember(req, GOVERNANCE_GROUP_ID, req.params.userId);
    res.status(204).end();
  });
}
