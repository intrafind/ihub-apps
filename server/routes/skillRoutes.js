// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { authRequired } from '../middleware/authRequired.js';
import configCache from '../configCache.js';
import {
  canUserAccessResource,
  isAnonymousAccessAllowed,
  enhanceUserWithPermissions
} from '../utils/authorization.js';
import { buildServerPath } from '../utils/basePath.js';
import { responseEtag } from '../utils/etag.js';
import { ServiceError } from '../utils/ServiceError.js';
import { getSkillContent, getSkillResource } from '../services/skillLoader.js';
import { SAFE_ID_PATTERN, assertValidId } from '../utils/pathSecurity.js';
import { requireFeature } from '../featureRegistry.js';
import { resolveAgentForChat } from '../services/agents/agentResolution.js';
import { isAgentId } from '../../shared/agentDefinition.js';
import { getUsablePersonalSkills, getUsableServerSkills } from '../services/skillAccess.js';

/**
 * Give the request's user its permissions, as the skill lookups need them.
 *
 * @param {import('express').Request} req - Express request; `req.user` is set when missing
 * @param {Object} [options]
 * @param {boolean} [options.anonymous=false] - Also resolve an anonymous caller when anonymous access is on
 * @returns {Object} The platform configuration
 */
function resolveCaller(req, { anonymous = false } = {}) {
  const platformConfig = configCache.getPlatform() || {};
  const authConfig = platformConfig.auth || {};

  if (req.user && !req.user.permissions) {
    req.user = enhanceUserWithPermissions(req.user, authConfig, platformConfig);
  }

  if (anonymous && !req.user && isAnonymousAccessAllowed(platformConfig)) {
    req.user = enhanceUserWithPermissions(null, authConfig, platformConfig);
  }
  return platformConfig;
}

/**
 * Find a skill the caller may use.
 *
 * @param {import('express').Request} req - Express request
 * @param {string} name - Skill name from the path
 * @returns {Promise<Object>} The skill's metadata
 * @throws {ServiceError} `NOT_FOUND` when no such skill is available to the caller
 */
async function requireUsableSkill(req, name) {
  const platformConfig = resolveCaller(req);
  const { data: skills } = await configCache.getSkillsForUser(req.user, platformConfig);
  const skill = skills.find(s => s.name === name);
  if (!skill) throw new ServiceError('NOT_FOUND', 'Skill not found');
  return skill;
}

/** Most installations one `integrationIds` query names. */
const MAX_INTEGRATION_IDS = 50;

/** The installation ids of a comma-separated query value; anything else in it is left out. */
function integrationIdsOf(value) {
  if (typeof value !== 'string') return [];
  return value
    .split(',')
    .filter(id => SAFE_ID_PATTERN.test(id))
    .slice(0, MAX_INTEGRATION_IDS);
}

/**
 * The app whose server skills the request may list, or null. An agent's id
 * gives the app its chat runs with, which carries the systems and the skills
 * chosen for the agent. Any other id is the app this request may run (a content
 * admin's unpublished test app too), only when the caller's groups grant it.
 */
async function appForSkills(appId, req) {
  if (isAgentId(appId)) return (await resolveAgentForChat(appId, req.user, { req }))?.app || null;
  const app = configCache.getAppForRequest(appId, req.user);
  return app && canUserAccessResource(req.user, 'apps', app.id) ? app : null;
}

/** What names these installations as the source of server skills, or null for none. */
function skillSourceOf(integrationIds) {
  if (integrationIds.length === 0) return null;
  return {
    skillSettings: { enabled: true },
    integrations: Object.fromEntries(integrationIds.map(id => [id, {}]))
  };
}

export default function registerSkillRoutes(app) {
  /**
   * GET /api/skills - List available skills filtered by user permissions.
   * With `appId` (an app the caller may open), also the skills MCP servers the
   * app binds ship and an admin approved (`scope: 'server'`, `id`
   * `<installation>:<name>`), for that app's `/` picker. With `integrationIds`
   * (comma-separated installations), those skills of the installations the
   * caller may use, for choosing the skills of an agent.
   */
  app.get(
    buildServerPath('/api/skills'),
    authRequired,
    requireFeature('skills'),
    async (req, res) => {
      const platformConfig = resolveCaller(req, { anonymous: true });

      const { data: skills, etag } = await configCache.getSkillsForUser(req.user, platformConfig);

      // Return only safe metadata (no paths). Global skills go by name.
      // `availableInAllApps`: offered in every app that turned skills on, listed or not.
      const safeSkills = skills.map(
        ({ name, displayName, description, metadata, isSystem, availableInAllApps }) => ({
          id: name,
          name,
          displayName,
          description,
          metadata,
          scope: 'global',
          isSystem: isSystem === true,
          availableInAllApps: availableInAllApps === true
        })
      );

      // The skills the MCP servers of the app ship, once approved.
      const appId = typeof req.query.appId === 'string' ? req.query.appId : '';
      const app = appId && req.user ? await appForSkills(appId, req) : null;
      const integrationIds = integrationIdsOf(req.query.integrationIds);
      const source = app || (req.user ? skillSourceOf(integrationIds) : null);
      const server = source ? await getUsableServerSkills({ app: source, user: req.user }) : [];
      for (const skill of server) {
        safeSkills.push({
          id: skill.id,
          name: skill.name,
          displayName: skill.name,
          description: skill.description,
          scope: 'server',
          server: { id: skill.instanceId, name: skill.serverName }
        });
      }

      // The caller's own and shared user skills, for the `/` picker. They
      // change with every save, so the list is not cached when it has any.
      const personal = await getUsablePersonalSkills({ user: req.user });
      if (personal.length > 0 || server.length > 0) {
        res.setHeader('Cache-Control', 'private, no-store');
        for (const skill of personal) {
          safeSkills.push({
            id: skill.id,
            name: skill.name,
            displayName: skill.name,
            description: skill.description || '',
            scope: String(skill.ownerId) === String(req.user.id) ? 'mine' : 'shared',
            owner: { name: skill.ownerName || '' }
          });
        }
      } else if (etag) {
        res.setHeader('ETag', responseEtag(etag));
      }

      res.json(safeSkills);
    }
  );

  /**
   * GET /api/skills/:name - Get skill metadata
   */
  app.get(
    buildServerPath('/api/skills/:name'),
    authRequired,
    requireFeature('skills'),
    async (req, res) => {
      assertValidId(req.params.name, 'skill');

      const skill = await requireUsableSkill(req, req.params.name);

      const { name, displayName, description, license, compatibility, metadata } = skill;
      res.json({ name, displayName, description, license, compatibility, metadata });
    }
  );

  /**
   * GET /api/skills/:name/content - Get full SKILL.md body
   */
  app.get(
    buildServerPath('/api/skills/:name/content'),
    authRequired,
    requireFeature('skills'),
    async (req, res) => {
      assertValidId(req.params.name, 'skill');

      // Verify user has access to this skill
      await requireUsableSkill(req, req.params.name);

      const content = await getSkillContent(req.params.name);
      if (!content) {
        throw new ServiceError('NOT_FOUND', 'Skill content not found');
      }

      res.json({
        name: req.params.name,
        body: content.body,
        frontmatter: content.frontmatter,
        references: content.references,
        scripts: content.scripts,
        assets: content.assets
      });
    }
  );

  /**
   * GET /api/skills/:name/files/* - Read a skill resource file
   */
  app.get(
    buildServerPath('/api/skills/:name/files/*filePath'),
    authRequired,
    requireFeature('skills'),
    async (req, res) => {
      assertValidId(req.params.name, 'skill');

      // Express 5 named wildcards arrive as an array of path segments
      const filePath = Array.isArray(req.params.filePath)
        ? req.params.filePath.join('/')
        : req.params.filePath;
      if (!filePath) {
        throw new ServiceError('BAD_REQUEST', 'File path is required');
      }

      // Verify user has access to this skill
      await requireUsableSkill(req, req.params.name);

      const content = await getSkillResource(req.params.name, filePath);
      if (content === null) {
        throw new ServiceError('NOT_FOUND', 'Resource not found');
      }

      res.type('text/plain').send(content);
    }
  );
}
