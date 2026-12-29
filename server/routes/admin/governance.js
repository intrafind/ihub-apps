// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The members of the governance group, who may read other people's chats
 * (**Admin → Governance**, `docs/governance.md`), the accesses they open to the chats of a
 * person, the exports of chats they make, and whether people may export the chats of their own
 * (`docs/chat-export.md`).
 *
 * The only routes that change who is in it. Everywhere else the group is read-only
 * (`utils/governanceGuards.js`).
 *
 * Open to admins and to members without admin rights (`governancePageAuth`), who reach this
 * page of the admin area and no other. So the page gets all it shows from here: the user list
 * and the audit log have admin routes only. Accesses and exports are for members alone
 * (`governanceAuth`).
 */
import { GOVERNANCE_GROUP_ID } from '../../../shared/governance.js';
import { governanceAuth } from '../../middleware/governanceAuth.js';
import { governancePageAuth } from '../../middleware/governancePageAuth.js';
import configCache from '../../configCache.js';
import { isOwnChatExportAllowed } from '../../services/chat/chatPersistence.js';
import { logAudit, queryAuditLog } from '../../services/AuditLogService.js';
import chatExports from '../../services/chatExport/ChatExportService.js';
import {
  chatsOfAccess,
  createAccess,
  endAccess,
  endAccessesOfMember,
  listAccesses
} from '../../services/governance/GovernanceAccessService.js';
import { buildServerPath } from '../../utils/basePath.js';
import { sendCreated } from '../../utils/created.js';
import { limitFrom, nextOffsetCursor, offsetFromCursor } from '../../utils/pagination.js';
import { PLATFORM_FILE, SKIP, updatePlatform } from '../../utils/platformConfigStore.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { sendChatExportFile } from '../chatExports.js';
import {
  addGroupMembers,
  listGroupCandidates,
  listGroupMembers,
  removeGroupMember
} from './groupMembers.js';

const MEMBERS_PATH = '/api/admin/governance/members';
const EXPORTS_PATH = '/api/admin/governance/exports';
const SETTINGS_PATH = '/api/admin/governance/settings';
const ACCESSES_PATH = '/api/admin/governance/accesses';

/**
 * The parts of the audit log the page shows. A closed list: the rest of the log stays with
 * admins.
 */
const RECORDS = Object.freeze({
  accesses: { resource: 'chatAccess' },
  changes: { resource: 'governance' },
  reads: {
    action: 'read',
    resource: ['chat', 'run', 'interaction', 'chatEvidence', 'runEvidence', 'chatLessonCheck']
  },
  exports: { resource: 'chatExport' }
});

/** How far back the page looks: as long as the audit log keeps entries by default. */
const RECORD_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

const settingsNow = () => ({ ownChatExport: isOwnChatExportAllowed(configCache.getPlatform()) });

export default function registerAdminGovernanceRoutes(app) {
  /**
   * @swagger
   * /api/admin/governance/settings:
   *   get:
   *     summary: Get the settings of the Governance page
   *     description: Whether people may export the chats of their own. For admins and members.
   *     tags:
   *       - Admin
   *       - Governance
   *     security:
   *       - adminAuth: []
   *     responses:
   *       200:
   *         description: The settings, as `{ ownChatExport }`
   *       403:
   *         description: The caller is neither an administrator nor a member
   */
  app.get(buildServerPath(SETTINGS_PATH), governancePageAuth, (_req, res) => {
    res.json(settingsNow());
  });

  /**
   * @swagger
   * /api/admin/governance/settings:
   *   patch:
   *     summary: Change the settings of the Governance page
   *     description: |
   *       Allows or forbids that people export the chats of their own. It applies at once, also
   *       to exports that wait or are finished. The change is written to the audit log. For
   *       admins and members.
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
   *             required: [ownChatExport]
   *             properties:
   *               ownChatExport:
   *                 type: boolean
   *     responses:
   *       200:
   *         description: The settings, as `{ ownChatExport }`
   *       400:
   *         description: '`ownChatExport` is no boolean'
   *       403:
   *         description: The caller is neither an administrator nor a member
   */
  app.patch(buildServerPath(SETTINGS_PATH), governancePageAuth, async (req, res) => {
    const { ownChatExport } = req.body || {};
    if (typeof ownChatExport !== 'boolean') {
      throw new ServiceError('BAD_REQUEST', 'ownChatExport must be true or false');
    }
    const { written } = await updatePlatform(platform => {
      if (isOwnChatExportAllowed(platform) === ownChatExport) return SKIP;
      platform.chats = {
        ...platform.chats,
        ownExport: { ...platform.chats?.ownExport, enabled: ownChatExport }
      };
      return platform;
    });
    if (written) {
      await configCache.refreshCacheEntry(PLATFORM_FILE);
      logAudit({
        req,
        action: 'update',
        resource: 'governance',
        resourceId: 'settings',
        summary: ownChatExport
          ? 'Allowed people to export the chats of their own'
          : 'No longer allows people to export the chats of their own',
        details: { ownChatExport }
      });
    } else {
      // Nothing changed: the general entry of the request would say otherwise.
      req._auditLogged = true;
    }
    res.json(settingsNow());
  });

  /**
   * @swagger
   * /api/admin/governance/members:
   *   get:
   *     summary: List who may read other people's chats
   *     description: The members of the Governance group, sorted by display name. For admins and members.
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
  app.get(buildServerPath(MEMBERS_PATH), governancePageAuth, async (_req, res) => {
    res.json({ items: await listGroupMembers(GOVERNANCE_GROUP_ID) });
  });

  /**
   * @swagger
   * /api/admin/governance/candidates:
   *   get:
   *     summary: List who could join the Governance group
   *     description: The users who are no members yet, sorted by display name. For admins and members.
   *     tags:
   *       - Admin
   *       - Governance
   *     security:
   *       - adminAuth: []
   *     responses:
   *       200:
   *         description: The users, as `{ items }`
   *       403:
   *         description: The caller is neither an administrator nor a member
   */
  app.get(
    buildServerPath('/api/admin/governance/candidates'),
    governancePageAuth,
    async (_req, res) => {
      res.json({ items: await listGroupCandidates(GOVERNANCE_GROUP_ID) });
    }
  );

  /**
   * @swagger
   * /api/admin/governance/record:
   *   get:
   *     summary: What the audit log holds about Governance
   *     description: |
   *       The entries of the last year, newest first: who joined or left the group (`changes`),
   *       who opened or ended an access to a person's chats, with the reason (`accesses`),
   *       who read a chat or run of another person (`reads`), or who exported chats (`exports`). For admins and members; the
   *       rest of the audit log is for admins.
   *     tags:
   *       - Admin
   *       - Governance
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: query
   *         name: kind
   *         schema:
   *           type: string
   *           enum: [changes, accesses, reads, exports]
   *           default: changes
   *       - in: query
   *         name: limit
   *         schema:
   *           type: integer
   *           default: 20
   *           maximum: 100
   *       - in: query
   *         name: cursor
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The entries, as `{ items, nextCursor }`
   *       400:
   *         description: Unknown `kind`, or a cursor this server did not hand out
   *       403:
   *         description: The caller is neither an administrator nor a member
   */
  app.get(buildServerPath('/api/admin/governance/record'), governancePageAuth, async (req, res) => {
    const kind = req.query.kind ?? 'changes';
    if (typeof kind !== 'string' || !Object.hasOwn(RECORDS, kind)) {
      throw new ServiceError(
        'BAD_REQUEST',
        "kind must be 'changes', 'accesses', 'reads' or 'exports'"
      );
    }
    const limit = limitFrom(req.query.limit, { fallback: 20, max: 100 });
    const offset = offsetFromCursor(req.query.cursor);
    const { entries, total } = await queryAuditLog({
      ...RECORDS[kind],
      from: new Date(Date.now() - RECORD_DAYS * DAY_MS).toISOString().slice(0, 10),
      limit,
      offset
    });
    res.json({
      // Who, when and what; not the IP address and the request the audit log adds.
      items: entries.map(entry => ({
        ts: entry.ts,
        actor: { name: entry.actor?.displayName || entry.actor?.username || entry.admin || '' },
        resource: entry.resource,
        resourceId: entry.resourceId,
        summary: entry.summary,
        ...(entry.details?.reason ? { reason: entry.details.reason } : {})
      })),
      nextCursor: nextOffsetCursor({ offset, limit, total })
    });
  });

  /**
   * @swagger
   * /api/admin/governance/members:
   *   post:
   *     summary: Allow people to read other people's chats
   *     description: |
   *       Adds the users to the Governance group. Users that already are members are left
   *       alone. All users are checked first: if one does not exist, none is added. The
   *       change is written to the audit log. For admins and members.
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
  app.post(buildServerPath(MEMBERS_PATH), governancePageAuth, async (req, res) => {
    sendCreated(res, MEMBERS_PATH, { items: await addGroupMembers(req, GOVERNANCE_GROUP_ID) });
  });

  /**
   * @swagger
   * /api/admin/governance/members/{userId}:
   *   delete:
   *     summary: Take the right to read other people's chats from a person
   *     description: Removes the user from the Governance group. The change is written to the audit log. For admins and members.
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
  app.delete(buildServerPath(`${MEMBERS_PATH}/:userId`), governancePageAuth, async (req, res) => {
    await removeGroupMember(req, GOVERNANCE_GROUP_ID, req.params.userId);
    await endAccessesOfMember(req.params.userId);
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/admin/governance/accesses:
   *   get:
   *     summary: List the open accesses to chats
   *     description: The open accesses of all members, newest first. For members only.
   *     tags:
   *       - Admin
   *       - Governance
   *     security:
   *       - adminAuth: []
   *     responses:
   *       200:
   *         description: The accesses, as `{ items }`
   *       403:
   *         description: The caller is no member of the Governance group
   */
  app.get(buildServerPath(ACCESSES_PATH), governanceAuth, async (req, res) => {
    res.json({ items: await listAccesses(req.user) });
  });

  /**
   * @swagger
   * /api/admin/governance/accesses:
   *   post:
   *     summary: Open an access to the chats of a person
   *     description: |
   *       Until the access ends, the caller can read the chats, files and runs of this person.
   *       The access and its reason are written to the audit log first. For members only.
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
   *             required: [userId, reason]
   *             properties:
   *               userId:
   *                 type: string
   *               reason:
   *                 type: string
   *                 minLength: 5
   *                 maxLength: 500
   *               from:
   *                 type: string
   *                 format: date
   *                 description: Only chats that were active on this day (UTC) or later
   *               to:
   *                 type: string
   *                 format: date
   *                 description: Only chats that were started on this day (UTC) or earlier
   *               days:
   *                 type: integer
   *                 minimum: 1
   *                 maximum: 30
   *                 default: 7
   *                 description: After how many days the access ends by itself
   *     responses:
   *       201:
   *         description: The access; `Location` is the access
   *       400:
   *         description: The reason, a day or `days` is missing or malformed
   *       403:
   *         description: The caller is no member of the Governance group
   *       404:
   *         description: The user does not exist
   *       503:
   *         description: The access could not be written to the audit log, so there is none
   */
  app.post(buildServerPath(ACCESSES_PATH), governanceAuth, async (req, res) => {
    const { userId, reason, from, to, days } = req.body || {};
    const access = await createAccess(req, { userId, reason, from, to, days });
    sendCreated(res, `${ACCESSES_PATH}/${access.id}`, access);
  });

  /**
   * @swagger
   * /api/admin/governance/accesses/{accessId}:
   *   delete:
   *     summary: End an access to chats
   *     description: Every member can end every access. It takes effect at once.
   *     tags:
   *       - Admin
   *       - Governance
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: accessId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       204:
   *         description: The access has ended
   *       403:
   *         description: The caller is no member of the Governance group
   *       404:
   *         description: There is no such open access
   */
  app.delete(buildServerPath(`${ACCESSES_PATH}/:accessId`), governanceAuth, async (req, res) => {
    await endAccess(req, req.params.accessId);
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/admin/governance/accesses/{accessId}/chats:
   *   get:
   *     summary: List the chats an access covers
   *     description: |
   *       Latest first, also temporary chats and the chats of sub-agents. Only for the member
   *       who opened the access. The chat itself is read with `GET /api/chats/{chatId}`, and
   *       each read is written to the audit log.
   *     tags:
   *       - Admin
   *       - Governance
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: accessId
   *         required: true
   *         schema:
   *           type: string
   *       - in: query
   *         name: limit
   *         schema:
   *           type: integer
   *           default: 20
   *           maximum: 100
   *       - in: query
   *         name: cursor
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The chats, as `{ items, nextCursor }`
   *       403:
   *         description: The caller did not open this access
   *       404:
   *         description: There is no such open access
   */
  app.get(buildServerPath(`${ACCESSES_PATH}/:accessId/chats`), governanceAuth, async (req, res) => {
    const limit = limitFrom(req.query.limit, { fallback: 20, max: 100 });
    const { cursor } = req.query;
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await chatsOfAccess(req.user, req.params.accessId, { limit, cursor }));
  });

  /**
   * @swagger
   * /api/admin/governance/exports:
   *   get:
   *     summary: List the exports of chats
   *     description: |
   *       The exports of all members, newest first, until they are deleted a day after they
   *       ended. For members only.
   *     tags:
   *       - Admin
   *       - Governance
   *     security:
   *       - adminAuth: []
   *     responses:
   *       200:
   *         description: The exports, as `{ items }`
   *       403:
   *         description: The caller is no member of the Governance group
   */
  app.get(buildServerPath(EXPORTS_PATH), governanceAuth, async (req, res) => {
    res.json({ items: await chatExports.list(req.user) });
  });

  /**
   * @swagger
   * /api/admin/governance/exports:
   *   post:
   *     summary: Export the chats of one person or of everybody
   *     description: |
   *       Starts a background job that writes the chats and their files into encrypted ZIP
   *       files. The answer holds the password; iHub does not show it again. For members only.
   *     tags:
   *       - Admin
   *       - Governance
   *     security:
   *       - adminAuth: []
   *     requestBody:
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               userId:
   *                 type: string
   *                 description: Whose chats; everybody's when left out
   *               from:
   *                 type: string
   *                 format: date
   *                 description: Only chats that were active on this day (UTC) or later
   *               to:
   *                 type: string
   *                 format: date
   *                 description: Only chats that were started on this day (UTC) or earlier
   *     responses:
   *       201:
   *         description: The export with its `password`; `Location` is the export
   *       400:
   *         description: A day is malformed, or `from` is after `to`
   *       403:
   *         description: The caller is no member of the Governance group
   *       404:
   *         description: The user does not exist
   *       409:
   *         description: An earlier export of the caller is not finished yet
   */
  app.post(buildServerPath(EXPORTS_PATH), governanceAuth, async (req, res) => {
    const { userId, from, to } = req.body || {};
    const started = await chatExports.start(req, { userId, from, to });
    res.setHeader('Cache-Control', 'private, no-store');
    sendCreated(res, `${EXPORTS_PATH}/${started.id}`, started);
  });

  /**
   * @swagger
   * /api/admin/governance/exports/{exportId}:
   *   get:
   *     summary: Get one export of chats
   *     description: How far the export is and how many files it has. For members only.
   *     tags:
   *       - Admin
   *       - Governance
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: exportId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The export
   *       403:
   *         description: The caller is no member of the Governance group
   *       404:
   *         description: There is no such export
   */
  app.get(buildServerPath(`${EXPORTS_PATH}/:exportId`), governanceAuth, async (req, res) => {
    res.json(await chatExports.get(req.user, req.params.exportId));
  });

  /**
   * @swagger
   * /api/admin/governance/exports/{exportId}:
   *   delete:
   *     summary: Stop or delete an export of chats
   *     description: Every member can stop and delete every export. The files are deleted at once.
   *     tags:
   *       - Admin
   *       - Governance
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: exportId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       204:
   *         description: The export is deleted
   *       403:
   *         description: The caller is no member of the Governance group
   *       404:
   *         description: There is no such export
   */
  app.delete(buildServerPath(`${EXPORTS_PATH}/:exportId`), governanceAuth, async (req, res) => {
    await chatExports.remove(req, req.params.exportId);
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/admin/governance/exports/{exportId}/files/{number}:
   *   get:
   *     summary: Download a file of an export of chats
   *     description: |
   *       One of the encrypted ZIP files. Only the member who started the export can download
   *       it. Each download is written to the audit log.
   *     tags:
   *       - Admin
   *       - Governance
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: exportId
   *         required: true
   *         schema:
   *           type: string
   *       - in: path
   *         name: number
   *         required: true
   *         description: The number of the file, from 1
   *         schema:
   *           type: integer
   *     responses:
   *       200:
   *         description: The ZIP file
   *         content:
   *           application/zip:
   *             schema:
   *               type: string
   *               format: binary
   *       403:
   *         description: The caller did not start this export
   *       404:
   *         description: There is no such export or file
   */
  app.get(buildServerPath(`${EXPORTS_PATH}/:exportId/files/:number`), governanceAuth, (req, res) =>
    sendChatExportFile(chatExports, req, res)
  );
}
