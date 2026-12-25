// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import configStore from '../../services/config/ConfigStore.js';
import configCache from '../../configCache.js';
import { contentAdminAuth } from '../../middleware/contentAdminAuth.js';
import {
  getDefaultAnonymousGroups,
  isAdmin,
  isAnonymousAccessAllowed
} from '../../utils/authorization.js';
import { buildServerPath } from '../../utils/basePath.js';
import { assertGovernanceGroupUnchanged } from '../../utils/governanceGuards.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { assertValidId, isValidId } from '../../utils/pathSecurity.js';
import { findByIdCaseInsensitive } from '../../utils/resourceLookup.js';
import logger from '../../utils/logger.js';
import { assertMayManageContent } from '../../utils/contentAdminScope.js';
import { logAudit } from '../../services/AuditLogService.js';
import { saveSnapshot } from '../../services/ChangeHistoryService.js';
import { assertGroupsResolvable } from '../../utils/adminGuards.js';
import {
  CONTENT_ACCESS_TYPES,
  applyContentAccessChanges,
  canonicalContentAccessType,
  describeAudience,
  describeContentAccess,
  resolveManageableGroups
} from '../../utils/contentAccess.js';

/** The group configuration, as a path relative to `contents/`. */
const GROUPS_FILE = 'config/groups.json';

/**
 * Find the configured content behind `type`/`id`, so the route can refuse an
 * id nobody configured and write the id exactly as it is configured (the lists
 * are matched case-insensitively at runtime, but the file should still read
 * the way the admin spelled it).
 *
 * Skills have no `id`; their permission entry is the skill `name`, which is
 * also what `getSkillsForUser` filters on.
 *
 * @param {string} type - One of CONTENT_ACCESS_TYPES
 * @param {string} id - Requested id, any casing
 * @returns {{ id: string } | undefined}
 */
function findContent(type, id) {
  switch (type) {
    case 'apps':
      return findByIdCaseInsensitive(configCache.getApps(true)?.data, id);
    case 'prompts':
      return findByIdCaseInsensitive(configCache.getPrompts(true)?.data, id);
    case 'workflows':
      return findByIdCaseInsensitive(configCache.getWorkflows(true)?.data, id);
    case 'skills': {
      const target = id.toLowerCase();
      const skill = (configCache.getSkills()?.data || []).find(
        entry => typeof entry?.name === 'string' && entry.name.toLowerCase() === target
      );
      return skill ? { id: skill.name } : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * Validate `:type` and `:id` and resolve the content; throws a ServiceError
 * when something is wrong.
 */
function resolveTarget(req) {
  const { id } = req.params;
  // The allowlist's own constant, never the URL's string, names the permission
  // list from here on — see canonicalContentAccessType.
  const type = canonicalContentAccessType(req.params.type);
  if (type === undefined) {
    throw new ServiceError(
      'BAD_REQUEST',
      `Unknown content type '${req.params.type}'. Expected one of: ${CONTENT_ACCESS_TYPES.join(', ')}`
    );
  }
  assertValidId(id, type.slice(0, -1));
  // A content admin changes access only to content their groups grant (#4339).
  // Checked before the lookup, so they cannot tell other content from none.
  assertMayManageContent(req.user, type, id);
  const content = findContent(type, id);
  if (!content) {
    throw new ServiceError('NOT_FOUND', `${type.slice(0, -1)} '${id}' not found`);
  }
  return { type, contentId: content.id };
}

/**
 * The groups every signed-in user carries without being a member of them.
 * `enhanceUserGroups` adds the configured authenticated group to everyone;
 * anonymous defaults come from `anonymousAuth`. Neither is membership in the
 * sense of "the groups a content admin is part of".
 */
function implicitGroups() {
  const authenticatedGroup = configCache.getPlatform()?.auth?.authenticatedGroup || 'authenticated';
  return Array.from(new Set([authenticatedGroup, 'authenticated', 'anonymous']));
}

/**
 * Which groups the caller may change, and the view of them for this content.
 *
 * @returns {{ manageableIds: string[], view: object }} The ids the caller may
 *   change, and the response body describing them
 */
function buildView(req, groupsData, type, contentId) {
  const groups = groupsData.groups || {};
  const implicit = implicitGroups();
  const { scope, groupIds } = resolveManageableGroups({
    groups,
    user: req.user,
    // The same rule adminAuth applies: adminAccess through a group, and an
    // eligible principal (no API keys, OAuth clients or agents).
    fullAdmin: isAdmin(req.user),
    implicitGroups: implicit
  });
  const platform = configCache.getPlatform() || {};
  return {
    manageableIds: groupIds,
    view: {
      type,
      id: contentId,
      scope,
      groups: describeContentAccess({
        groups,
        type,
        contentId,
        groupIds,
        implicitGroups: implicit
      }),
      // Over all groups, for both scopes: a content admin does not get the row
      // of the group every signed-in user carries, but has to know whether it
      // grants the content before publishing.
      audience: describeAudience({
        groups,
        type,
        contentId,
        authenticatedGroup: platform.auth?.authenticatedGroup || 'authenticated',
        anonymousGroups: isAnonymousAccessAllowed(platform)
          ? getDefaultAnonymousGroups(platform)
          : []
      })
    }
  };
}

/**
 * @swagger
 * components:
 *   schemas:
 *     ContentAccessGroup:
 *       type: object
 *       description: How one group stands towards one piece of content
 *       properties:
 *         id:
 *           type: string
 *           example: "sales"
 *         name:
 *           type: string
 *           example: "Sales"
 *         description:
 *           type: string
 *         granted:
 *           type: boolean
 *           description: The group's own permission list names this content
 *         wildcard:
 *           type: boolean
 *           description: The group's own list grants every item of this type (`*`)
 *         inheritedFrom:
 *           type: array
 *           description: Parent groups whose own lists grant this content
 *           items:
 *             type: string
 *         effective:
 *           type: boolean
 *           description: Members of the group can use the content, by any of the above
 *         via:
 *           type: array
 *           description: >
 *             Every route by which members of the group get the content: the
 *             group whose own list grants it, whether that list names it or
 *             holds `*`, and the inheritance chain from this group to it.
 *           items:
 *             type: object
 *             properties:
 *               groupId:
 *                 type: string
 *               kind:
 *                 type: string
 *                 enum: [explicit, wildcard]
 *               path:
 *                 type: array
 *                 items:
 *                   type: string
 *         implicit:
 *           type: boolean
 *           description: >
 *             Present and `true` on the rows of groups people carry without
 *             being a member: the group of every signed-in user and the
 *             anonymous group. Who such a group stands for is said by
 *             `audience`; its name is not the name of a team.
 *     ContentAccessAudience:
 *       type: object
 *       description: >
 *         Who gets the content without being in any particular group. Computed
 *         over all groups, also for a content admin who does not see the rows
 *         of those groups.
 *       required: [allSignedIn, anonymous]
 *       properties:
 *         allSignedIn:
 *           type: boolean
 *           description: The group every signed-in user carries grants the content (by name, wildcard or inheritance)
 *         anonymous:
 *           type: boolean
 *           description: Anonymous access is on and the groups of the anonymous principal grant the content
 *     ContentAccess:
 *       type: object
 *       properties:
 *         type:
 *           type: string
 *           enum: [apps, prompts, skills, workflows]
 *         id:
 *           type: string
 *           description: The content id as configured
 *         scope:
 *           type: string
 *           enum: [all, membership]
 *           description: >
 *             `all` for a full admin (every group is listed), `membership` for a
 *             content admin (only the groups they belong to and the groups
 *             inheriting from those are listed).
 *         groups:
 *           type: array
 *           items:
 *             $ref: '#/components/schemas/ContentAccessGroup'
 *         audience:
 *           $ref: '#/components/schemas/ContentAccessAudience'
 */
export default function registerAdminContentAccessRoutes(app) {
  /**
   * @swagger
   * /api/admin/content-access/{type}/{id}:
   *   get:
   *     summary: Which groups can use an app, prompt, skill, tool or workflow
   *     description: |
   *       The content-first view of the group permission lists in `groups.json`.
   *
   *       A full admin sees every group. A content admin sees only the groups
   *       they are a member of plus the groups that inherit from those — the
   *       groups whose access they may change. The `authenticated` and
   *       `anonymous` groups every user carries implicitly do not count as
   *       membership.
   *     tags:
   *       - Admin
   *       - Groups
   *     security:
   *       - contentAdminAuth: []
   *     parameters:
   *       - in: path
   *         name: type
   *         required: true
   *         schema:
   *           type: string
   *           enum: [apps, prompts, skills, workflows]
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *         example: "chat"
   *     responses:
   *       200:
   *         description: The groups the caller may manage, with their access to this content
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ContentAccess'
   *       400:
   *         description: Unknown content type or invalid id
   *       403:
   *         description: Content admin access required
   *       404:
   *         description: No such content
   */
  app.get(
    buildServerPath('/api/admin/content-access/:type/:id'),
    contentAdminAuth,
    async (req, res) => {
      const target = resolveTarget(req);

      const groupsData = await configStore.readJsonStrict(GROUPS_FILE);
      if (!groupsData?.groups) {
        throw new ServiceError('NOT_FOUND', 'Groups file not found');
      }

      const { view } = buildView(req, groupsData, target.type, target.contentId);
      res.json(view);
    }
  );

  /**
   * @swagger
   * /api/admin/content-access/{type}/{id}:
   *   put:
   *     summary: Grant or revoke an app, prompt, skill, tool or workflow for groups
   *     description: |
   *       Adds the content to, or removes it from, the named groups' own
   *       permission lists. The request is checked as a whole before anything
   *       is written: a group outside the caller's scope (403), an unknown
   *       group (404) or a revoke from a group that holds a wildcard (400)
   *       leaves every group untouched.
   *
   *       Each changed group gets a change-history snapshot and an audit entry,
   *       exactly as an edit in the group editor would.
   *     tags:
   *       - Admin
   *       - Groups
   *     security:
   *       - contentAdminAuth: []
   *     parameters:
   *       - in: path
   *         name: type
   *         required: true
   *         schema:
   *           type: string
   *           enum: [apps, prompts, skills, workflows]
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               grant:
   *                 type: array
   *                 description: Group ids that should be able to use the content
   *                 items:
   *                   type: string
   *               revoke:
   *                 type: array
   *                 description: Group ids that should no longer be able to
   *                 items:
   *                   type: string
   *           example:
   *             grant: ["sales"]
   *             revoke: ["marketing"]
   *     responses:
   *       200:
   *         description: The updated view, plus the ids of the groups that changed
   *         content:
   *           application/json:
   *             schema:
   *               allOf:
   *                 - $ref: '#/components/schemas/ContentAccess'
   *                 - type: object
   *                   properties:
   *                     changed:
   *                       type: array
   *                       items:
   *                         type: string
   *       400:
   *         description: Malformed request, or a revoke from a wildcard group
   *       403:
   *         description: A named group is not one the caller may change
   *       404:
   *         description: No such content or group
   */
  app.put(
    buildServerPath('/api/admin/content-access/:type/:id'),
    contentAdminAuth,
    async (req, res) => {
      const target = resolveTarget(req);

      const { grant = [], revoke = [] } = req.body || {};
      if (!Array.isArray(grant) || !Array.isArray(revoke)) {
        throw new ServiceError('BAD_REQUEST', "'grant' and 'revoke' must be arrays of group ids");
      }
      const invalid = [...grant, ...revoke].find(groupId => !isValidId(groupId));
      if (invalid !== undefined) {
        throw new ServiceError(
          'BAD_REQUEST',
          'Invalid group ID. Only alphanumeric characters, dots, underscores, and hyphens are allowed.'
        );
      }

      // The view, the change and the write all use the body read under the
      // lock: a group edit landing in between would otherwise revert the
      // grant (or this write would revert the edit).
      let changes = [];
      const { data: groupsData } = await configStore.updateJson(GROUPS_FILE, groupsData => {
        if (!groupsData?.groups) {
          throw new ServiceError('NOT_FOUND', 'Groups file not found');
        }

        const groupsBefore = structuredClone(groupsData);
        const { manageableIds } = buildView(req, groupsData, target.type, target.contentId);

        changes = applyContentAccessChanges({
          groups: groupsData.groups,
          type: target.type,
          contentId: target.contentId,
          grant,
          revoke,
          manageableIds
        });

        if (changes.length === 0) return undefined;
        // Like every groups.json writer: never store a body that does not resolve.
        assertGroupsResolvable(groupsData, groupsBefore);
        assertGovernanceGroupUnchanged(groupsBefore, groupsData);
        groupsData.metadata = {
          ...groupsData.metadata,
          lastModified: new Date().toISOString()
        };
        return groupsData;
      });

      if (changes.length > 0) {
        await configCache.refreshCacheEntry(GROUPS_FILE);

        const admin = req.user?.username ?? req.user?.name ?? req.user?.id ?? 'unknown';
        const noun = target.type.slice(0, -1);
        for (const change of changes) {
          await saveSnapshot({
            resource: 'group',
            id: change.groupId,
            before: change.before,
            after: change.after,
            admin
          });
          await logAudit({
            req,
            action: 'update',
            resource: 'group',
            resourceId: change.groupId,
            summary:
              change.action === 'grant'
                ? `Granted ${noun} ${target.contentId} to group ${change.groupId}`
                : `Revoked ${noun} ${target.contentId} from group ${change.groupId}`
          });
        }

        logger.info('Updated content access', {
          component: 'AdminContentAccess',
          type: target.type,
          contentId: target.contentId,
          changed: changes.map(change => `${change.action}:${change.groupId}`)
        });
      }

      // Re-read the view from the (possibly updated) data so the response
      // reflects exactly what was written.
      const { view } = buildView(req, groupsData, target.type, target.contentId);
      res.json({ ...view, changed: changes.map(change => change.groupId) });
    }
  );
}
