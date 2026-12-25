// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ServiceError } from './ServiceError.js';
import logger from './logger.js';
import { userLogFields } from '../telemetry/identity.js';
import configCache from '../configCache.js';
import { hasIdCaseInsensitive } from './resourceLookup.js';
import { effectiveDefaultModelId } from './resourceDependants.js';
import { GOVERNANCE_GROUP_ID } from '../../shared/governance.js';
import { DEFAULT_MODEL_TOKEN, resolveModelPermissionList } from '../../shared/modelPermissions.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Resolve group inheritance by merging permissions from parent groups
 * @param {Object} groupsConfig - Groups configuration object
 * @returns {Object} Groups configuration with resolved inheritance
 */
export function resolveGroupInheritance(groupsConfig) {
  if (!groupsConfig || !groupsConfig.groups) {
    return groupsConfig;
  }

  const groups = { ...groupsConfig.groups };
  const visited = new Set();
  const resolving = new Set();

  function resolveGroup(groupId) {
    // Prevent circular dependencies
    if (resolving.has(groupId)) {
      throw new Error(`Circular dependency detected in group inheritance: ${groupId}`);
    }

    // Skip if already resolved
    if (visited.has(groupId)) {
      return groups[groupId];
    }

    const group = groups[groupId];
    if (!group) {
      throw new Error(`Group not found: ${groupId}`);
    }

    // Mark as currently resolving to detect circular dependencies
    resolving.add(groupId);

    try {
      // If no inheritance, mark as resolved and return
      if (!group.inherits || !Array.isArray(group.inherits) || group.inherits.length === 0) {
        visited.add(groupId);
        resolving.delete(groupId);
        return group;
      }

      // Recursively resolve parent groups first
      const parentGroups = group.inherits.map(parentId => {
        if (!groups[parentId]) {
          throw new Error(`Parent group not found: ${parentId} (referenced by ${groupId})`);
        }
        return resolveGroup(parentId);
      });

      // Merge permissions from parent groups
      const mergedPermissions = {
        apps: new Set(),
        prompts: new Set(),
        models: new Set(),
        workflows: new Set(),
        skills: new Set(),
        integrations: new Set(),
        adminAccess: false,
        contentAdmin: false,
        scheduledTasks: false,
        projects: false,
        projectSharing: false,
        userApps: false,
        userAppSharing: false,
        userWorkflows: false,
        userWorkflowSharing: false,
        userWorkflowTriggers: false,
        agents: false,
        publishAgents: false,
        agentSharing: false
      };

      // Merge from parent groups first (in order)
      for (const parentGroup of parentGroups) {
        const parentPerms = parentGroup.permissions || {};

        // Merge apps
        if (Array.isArray(parentPerms.apps)) {
          parentPerms.apps.forEach(app => mergedPermissions.apps.add(app));
        }

        // Merge prompts
        if (Array.isArray(parentPerms.prompts)) {
          parentPerms.prompts.forEach(prompt => mergedPermissions.prompts.add(prompt));
        }

        // Merge models
        if (Array.isArray(parentPerms.models)) {
          parentPerms.models.forEach(model => mergedPermissions.models.add(model));
        }

        // Merge workflows
        if (Array.isArray(parentPerms.workflows)) {
          parentPerms.workflows.forEach(workflow => mergedPermissions.workflows.add(workflow));
        }

        // Merge skills
        if (Array.isArray(parentPerms.skills)) {
          parentPerms.skills.forEach(skill => mergedPermissions.skills.add(skill));
        }

        // Merge integrations (installation ids, definition ids, `type:<type>`, `*`)
        if (Array.isArray(parentPerms.integrations)) {
          parentPerms.integrations.forEach(key => mergedPermissions.integrations.add(key));
        }

        // Admin access: if any parent has admin access, inherit it
        if (parentPerms.adminAccess === true) {
          mergedPermissions.adminAccess = true;
        }

        // Content admin: if any parent has content admin, inherit it
        if (parentPerms.contentAdmin === true) {
          mergedPermissions.contentAdmin = true;
        }

        // Scheduled tasks: if any parent may create them, inherit it
        if (parentPerms.scheduledTasks === true) {
          mergedPermissions.scheduledTasks = true;
        }
        if (parentPerms.projects === true) {
          mergedPermissions.projects = true;
        }
        if (parentPerms.projectSharing === true) {
          mergedPermissions.projectSharing = true;
        }
        // Personal apps (feature `userApps`): create, and share or publish
        if (parentPerms.userApps === true) {
          mergedPermissions.userApps = true;
        }
        if (parentPerms.userAppSharing === true) {
          mergedPermissions.userAppSharing = true;
        }
        // Personal workflows (feature `userWorkflows`): create, and share
        if (parentPerms.userWorkflows === true) {
          mergedPermissions.userWorkflows = true;
        }
        if (parentPerms.userWorkflowSharing === true) {
          mergedPermissions.userWorkflowSharing = true;
        }
        if (parentPerms.userWorkflowTriggers === true) {
          mergedPermissions.userWorkflowTriggers = true;
        }
        // Agents (feature `agents`): use them, and publish them
        if (parentPerms.agents === true) {
          mergedPermissions.agents = true;
        }
        if (parentPerms.publishAgents === true) {
          mergedPermissions.publishAgents = true;
        }
        if (parentPerms.agentSharing === true) {
          mergedPermissions.agentSharing = true;
        }
      }

      // Merge own permissions on top (overrides parents)
      const ownPerms = group.permissions || {};
      if (Array.isArray(ownPerms.apps)) {
        ownPerms.apps.forEach(app => mergedPermissions.apps.add(app));
      }
      if (Array.isArray(ownPerms.prompts)) {
        ownPerms.prompts.forEach(prompt => mergedPermissions.prompts.add(prompt));
      }
      if (Array.isArray(ownPerms.models)) {
        ownPerms.models.forEach(model => mergedPermissions.models.add(model));
      }
      if (Array.isArray(ownPerms.workflows)) {
        ownPerms.workflows.forEach(workflow => mergedPermissions.workflows.add(workflow));
      }
      if (Array.isArray(ownPerms.skills)) {
        ownPerms.skills.forEach(skill => mergedPermissions.skills.add(skill));
      }
      if (Array.isArray(ownPerms.integrations)) {
        ownPerms.integrations.forEach(key => mergedPermissions.integrations.add(key));
      }
      if (ownPerms.adminAccess === true) {
        mergedPermissions.adminAccess = true;
      }
      if (ownPerms.contentAdmin === true) {
        mergedPermissions.contentAdmin = true;
      }
      if (ownPerms.scheduledTasks === true) {
        mergedPermissions.scheduledTasks = true;
      }
      if (ownPerms.projects === true) {
        mergedPermissions.projects = true;
      }
      if (ownPerms.projectSharing === true) {
        mergedPermissions.projectSharing = true;
      }
      if (ownPerms.userApps === true) {
        mergedPermissions.userApps = true;
      }
      if (ownPerms.userAppSharing === true) {
        mergedPermissions.userAppSharing = true;
      }
      if (ownPerms.userWorkflows === true) {
        mergedPermissions.userWorkflows = true;
      }
      if (ownPerms.userWorkflowSharing === true) {
        mergedPermissions.userWorkflowSharing = true;
      }
      if (ownPerms.userWorkflowTriggers === true) {
        mergedPermissions.userWorkflowTriggers = true;
      }
      if (ownPerms.agents === true) {
        mergedPermissions.agents = true;
      }
      if (ownPerms.publishAgents === true) {
        mergedPermissions.publishAgents = true;
      }
      if (ownPerms.agentSharing === true) {
        mergedPermissions.agentSharing = true;
      }

      // Update the group with resolved permissions
      groups[groupId] = {
        ...group,
        permissions: {
          apps: Array.from(mergedPermissions.apps),
          prompts: Array.from(mergedPermissions.prompts),
          models: Array.from(mergedPermissions.models),
          workflows: Array.from(mergedPermissions.workflows),
          skills: Array.from(mergedPermissions.skills),
          integrations: Array.from(mergedPermissions.integrations),
          adminAccess: mergedPermissions.adminAccess,
          contentAdmin: mergedPermissions.contentAdmin,
          scheduledTasks: mergedPermissions.scheduledTasks,
          projects: mergedPermissions.projects,
          projectSharing: mergedPermissions.projectSharing,
          userApps: mergedPermissions.userApps,
          userAppSharing: mergedPermissions.userAppSharing,
          userWorkflows: mergedPermissions.userWorkflows,
          userWorkflowSharing: mergedPermissions.userWorkflowSharing,
          userWorkflowTriggers: mergedPermissions.userWorkflowTriggers,
          agents: mergedPermissions.agents,
          publishAgents: mergedPermissions.publishAgents,
          agentSharing: mergedPermissions.agentSharing,
          // Reading other people's chats: only the governance group itself has it, and
          // nobody inherits it (see isGovernance).
          governance: groupId === GOVERNANCE_GROUP_ID && ownPerms.governance === true
        }
      };

      visited.add(groupId);
      resolving.delete(groupId);
      return groups[groupId];
    } catch (error) {
      resolving.delete(groupId);
      throw error;
    }
  }

  // Resolve all groups
  for (const groupId of Object.keys(groups)) {
    try {
      resolveGroup(groupId);
    } catch (error) {
      logger.error('Error resolving group inheritance', {
        component: 'Authorization',
        groupId,
        error
      });
      throw error;
    }
  }

  return {
    ...groupsConfig,
    groups
  };
}

/**
 * Load unified groups configuration, with inheritance already resolved.
 *
 * The cache is the real source: `configCache` loads `config/groups.json`
 * through the `ConfigStore` — so through the storage provider — and stores it
 * with inheritance resolved, which is the same shape this returns. Reading it
 * from there is also what makes a group change take effect on every worker; a
 * disk read here would keep serving whatever this worker's filesystem said at
 * the moment it was asked.
 *
 * This function is synchronous and cannot become async: `adminAuth` and
 * `contentAdminAuth` call it in the middleware path of every admin request,
 * and every test in the tree stubs it as a sync function. The disk read below
 * is the fallback for a cache that has not been populated — before
 * `configCache.initialize()` finishes, and in tests that never boot it.
 *
 * `CONTENTS_DIR` is read from the environment rather than from
 * `server/config.js`, whose import pulls dotenv and envalid into every module
 * that touches this one; `group-handling.test.js` automocks `fs`, and an
 * env-validating module loaded under that mock does not survive it. The
 * default repeated here is the one `config.js` declares.
 *
 * @returns {Object} Groups configuration with permissions and mappings
 */
export function loadGroupsConfiguration() {
  const cached = configCache.getGroups();
  if (cached?.data) return cached.data;

  try {
    const contentsDir = process.env.CONTENTS_DIR || 'contents';
    // The same root as pathUtils.getRootDir(), spelled out for the same reason
    // as CONTENTS_DIR above: that module imports server/config.js.
    const isPackaged = process.pkg !== undefined || process.env.APP_ROOT_DIR !== undefined;
    const rootDir = isPackaged
      ? process.env.APP_ROOT_DIR || path.dirname(process.execPath)
      : path.resolve(__dirname, '../..');
    // resolve, not join: CONTENTS_DIR may be absolute (see utils/contentsPath.js)
    const configPath = path.resolve(rootDir, contentsDir, 'config/groups.json');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

    // Resolve group inheritance
    const resolvedConfig = resolveGroupInheritance(config);

    return resolvedConfig;
  } catch (error) {
    logger.warn('Could not load groups configuration', { component: 'Authorization', error });
    throw new Error('Groups configuration not found.', { cause: error });
  }
}

/**
 * Load group permissions configuration (backwards compatibility)
 * @returns {Object} Group permissions configuration
 */
export function loadGroupPermissions() {
  const config = loadGroupsConfiguration();

  // Convert new format to legacy format for backwards compatibility
  const legacyFormat = { groups: {} };
  for (const [groupId, group] of Object.entries(config.groups || {})) {
    legacyFormat.groups[groupId] = {
      apps: group.permissions?.apps || [],
      prompts: group.permissions?.prompts || [],
      models: group.permissions?.models || [],
      workflows: group.permissions?.workflows || [],
      skills: group.permissions?.skills || [],
      integrations: group.permissions?.integrations || [],
      adminAccess: group.permissions?.adminAccess || false,
      contentAdmin: group.permissions?.contentAdmin || false,
      scheduledTasks: group.permissions?.scheduledTasks === true,
      projects: group.permissions?.projects === true,
      projectSharing: group.permissions?.projectSharing === true,
      userApps: group.permissions?.userApps === true,
      userAppSharing: group.permissions?.userAppSharing === true,
      userWorkflows: group.permissions?.userWorkflows === true,
      userWorkflowSharing: group.permissions?.userWorkflowSharing === true,
      userWorkflowTriggers: group.permissions?.userWorkflowTriggers === true,
      agents: group.permissions?.agents === true,
      publishAgents: group.permissions?.publishAgents === true,
      agentSharing: group.permissions?.agentSharing === true,
      description: group.description || ''
    };
  }

  return legacyFormat;
}

/**
 * Load group mapping configuration (backwards compatibility)
 * @returns {Object} Group mapping configuration
 */
export function loadGroupMapping() {
  const config = loadGroupsConfiguration();

  // Convert new format to legacy mapping format
  const mapping = {};
  for (const [groupId, group] of Object.entries(config.groups || {})) {
    if (group.mappings && Array.isArray(group.mappings)) {
      for (const externalGroup of group.mappings) {
        if (!mapping[externalGroup]) {
          mapping[externalGroup] = [];
        }
        mapping[externalGroup].push(groupId);
      }
    }
  }

  return mapping;
}

/**
 * Map external groups to internal groups
 * @param {string[]} externalGroups - Groups from external auth provider
 * @returns {string[]} Internal group names
 */
export function mapExternalGroups(externalGroups) {
  if (!Array.isArray(externalGroups)) {
    logger.debug('No external groups provided, returning anonymous', {
      component: 'Authorization'
    });
    return ['anonymous'];
  }

  logger.debug('Mapping external groups', { component: 'Authorization', externalGroups });
  const groupMapping = loadGroupMapping();
  const internalGroups = new Set();
  const unmappedGroups = [];

  for (const externalGroup of externalGroups) {
    const mappedGroups = groupMapping[externalGroup];
    if (Array.isArray(mappedGroups)) {
      logger.debug('External group mapped to internal groups', {
        component: 'Authorization',
        externalGroup,
        mappedGroups
      });
      mappedGroups.forEach(group => internalGroups.add(group));
    } else {
      logger.warn('External group has no mapping in groups configuration', {
        component: 'Authorization',
        externalGroup
      });
      unmappedGroups.push(externalGroup);
    }
  }

  // Log unmapped groups for troubleshooting
  if (unmappedGroups.length > 0) {
    logger.warn('External groups have no mapping', {
      component: 'Authorization',
      unmappedGroups,
      count: unmappedGroups.length
    });
    logger.warn(
      'To map these groups, add them to the "mappings" field in contents/config/groups.json',
      { component: 'Authorization' }
    );
  }

  // If no groups mapped, assign default anonymous group
  if (internalGroups.size === 0) {
    logger.debug('No groups mapped, assigning anonymous group', { component: 'Authorization' });
    internalGroups.add('anonymous');
  }

  const result = Array.from(internalGroups);
  logger.debug('Final mapped internal groups', {
    component: 'Authorization',
    count: result.length,
    result
  });
  return result;
}

/**
 * The id of the platform's current default model, as the config cache has it
 * now: the chat model flagged `default`, else the first enabled chat model
 * (see `effectiveDefaultModelId`). Disabled models are considered too, so the
 * answer matches the admin's model list and the access views.
 *
 * Read at every permission computation, so a `@default` grant
 * (`shared/modelPermissions.js`) follows the default when an admin changes it.
 *
 * @returns {string|null} The model id, or null when no model is configured
 */
export function currentDefaultModelId() {
  try {
    if (typeof configCache?.getModels !== 'function') return null;
    const { data = [] } = configCache.getModels(true) || {};
    return effectiveDefaultModelId(Array.isArray(data) ? data : []);
  } catch (error) {
    logger.warn('Could not determine the default model for permission checks', {
      component: 'Authorization',
      error
    });
    return null;
  }
}

/**
 * Get permissions for a user based on their groups.
 *
 * A group's model list may hold the default-model token (`@default`, see
 * `shared/modelPermissions.js`): it is replaced here by the id of the model
 * that is the default right now, so every check downstream (`/api/models`,
 * the chat request, the OpenAI-compatible proxy, …) sees a plain model id.
 *
 * @param {string[]} userGroups - User's internal group names
 * @param {Object} groupPermissions - Group permissions configuration
 * @param {Object} [options]
 * @param {string|null} [options.defaultModelId] - The current default model's
 *   id; read from the config cache when not given
 * @returns {Object} User permissions object
 */
export function getPermissionsForUser(userGroups, groupPermissions = null, options = {}) {
  if (!groupPermissions) {
    groupPermissions = loadGroupPermissions();
  }
  let defaultModelId = options.defaultModelId;
  const resolveDefaultModelId = () => {
    if (defaultModelId === undefined) defaultModelId = currentDefaultModelId();
    return defaultModelId;
  };

  const permissions = {
    apps: new Set(),
    prompts: new Set(),
    models: new Set(),
    workflows: new Set(),
    skills: new Set(),
    integrations: new Set(),
    adminAccess: false,
    contentAdmin: false,
    scheduledTasks: false,
    projects: false,
    projectSharing: false,
    userApps: false,
    userAppSharing: false,
    userWorkflows: false,
    userWorkflowSharing: false,
    userWorkflowTriggers: false,
    agents: false,
    publishAgents: false,
    agentSharing: false
  };

  if (!Array.isArray(userGroups)) {
    userGroups = ['anonymous'];
  }

  for (const group of userGroups) {
    const groupPerms = groupPermissions.groups[group];
    if (!groupPerms) {
      logger.debug('No permissions found for group', { component: 'Authorization', group });
      continue;
    }

    // Handle wildcards and specific permissions for apps
    if (groupPerms.apps?.includes('*')) {
      permissions.apps.add('*');
    } else if (Array.isArray(groupPerms.apps)) {
      groupPerms.apps.forEach(app => permissions.apps.add(app));
    }

    // Handle wildcards and specific permissions for prompts
    if (groupPerms.prompts?.includes('*')) {
      permissions.prompts.add('*');
    } else if (Array.isArray(groupPerms.prompts)) {
      groupPerms.prompts.forEach(prompt => permissions.prompts.add(prompt));
    }

    // Handle wildcards and specific permissions for models
    if (groupPerms.models?.includes('*')) {
      permissions.models.add('*');
    } else if (Array.isArray(groupPerms.models)) {
      const list = groupPerms.models.includes(DEFAULT_MODEL_TOKEN)
        ? resolveModelPermissionList(groupPerms.models, resolveDefaultModelId())
        : groupPerms.models;
      list.forEach(model => permissions.models.add(model));
    }

    // Handle wildcards and specific permissions for workflows
    if (groupPerms.workflows?.includes('*')) {
      permissions.workflows.add('*');
    } else if (Array.isArray(groupPerms.workflows)) {
      groupPerms.workflows.forEach(workflow => permissions.workflows.add(workflow));
    }

    // Handle wildcards and specific permissions for skills
    if (groupPerms.skills?.includes('*')) {
      permissions.skills.add('*');
    } else if (Array.isArray(groupPerms.skills)) {
      groupPerms.skills.forEach(skill => permissions.skills.add(skill));
    }

    // Integrations the group may use: `*`, installation ids, definition ids
    // and type keys (`type:people-directory`). Checked on top of every app
    // binding and tool grant (`services/integrations/integrationAccess.js`).
    if (groupPerms.integrations?.includes('*')) {
      permissions.integrations.add('*');
    } else if (Array.isArray(groupPerms.integrations)) {
      groupPerms.integrations.forEach(key => permissions.integrations.add(key));
    }

    // Admin access
    if (groupPerms.adminAccess) {
      permissions.adminAccess = true;
    }

    // Content admin access
    if (groupPerms.contentAdmin) {
      permissions.contentAdmin = true;
    }

    // Projects of their own, and sharing them (#1036)
    if (groupPerms.projects === true) {
      permissions.projects = true;
    }
    if (groupPerms.projectSharing === true) {
      permissions.projectSharing = true;
    }

    // Personal apps: create, and share or publish (feature `userApps`)
    if (groupPerms.userApps === true) {
      permissions.userApps = true;
    }
    if (groupPerms.userAppSharing === true) {
      permissions.userAppSharing = true;
    }

    // Personal workflows: create, and share (feature `userWorkflows`)
    if (groupPerms.userWorkflows === true) {
      permissions.userWorkflows = true;
    }
    if (groupPerms.userWorkflowSharing === true) {
      permissions.userWorkflowSharing = true;
    }
    // May let a personal workflow run on a schedule or from a webhook
    if (groupPerms.userWorkflowTriggers === true) {
      permissions.userWorkflowTriggers = true;
    }

    // May create and run scheduled tasks
    if (groupPerms.scheduledTasks === true) {
      permissions.scheduledTasks = true;
    }

    // Agents: use them, and publish them for others (feature `agents`).
    // Admin access implies publishing.
    if (groupPerms.agents === true) {
      permissions.agents = true;
    }
    if (groupPerms.publishAgents === true || groupPerms.adminAccess === true) {
      permissions.publishAgents = true;
    }
    if (groupPerms.agentSharing === true) {
      permissions.agentSharing = true;
    }
  }

  logger.debug('Final calculated permissions', {
    component: 'Authorization',
    apps: Array.from(permissions.apps),
    prompts: Array.from(permissions.prompts),
    models: Array.from(permissions.models),
    workflows: Array.from(permissions.workflows),
    skills: Array.from(permissions.skills),
    integrations: Array.from(permissions.integrations),
    adminAccess: permissions.adminAccess
  });

  return permissions;
}

/**
 * Intersect a set of user-permitted IDs with a client-level allow-list.
 *
 * Semantics (matches issue #1299):
 *   - An empty/undefined clientAllowed list means "no client-level restriction" → return userAllowed unchanged.
 *   - A list containing '*' has the same effect (wildcard, no restriction).
 *   - Otherwise, return the intersection of userAllowed ∩ clientAllowed.
 *   - If the user has wildcard access ('*'), the result is the client's list.
 *
 * @param {Set<string>} userAllowed - Set of IDs the user may access (may contain '*').
 * @param {Array<string>|undefined} clientAllowed - OAuth client's allow-list.
 * @returns {Set<string>} Intersected set of allowed IDs.
 */
export function intersectWithClientAllowList(userAllowed, clientAllowed) {
  if (!Array.isArray(clientAllowed) || clientAllowed.length === 0 || clientAllowed.includes('*')) {
    // No client-level restriction configured → user keeps their full permissions
    return userAllowed;
  }

  // User has wildcard → collapse to the client's explicit list
  if (userAllowed && userAllowed.has && userAllowed.has('*')) {
    return new Set(clientAllowed);
  }

  // Intersection
  const result = new Set();
  const clientSet = new Set(clientAllowed);
  for (const id of userAllowed || []) {
    if (hasIdCaseInsensitive(clientSet, id)) {
      result.add(id);
    }
  }
  return result;
}

/**
 * Apply an OAuth client's allow-list as a filter on top of the user's group permissions.
 *
 * Used for user-delegated tokens (`oauth_authorization_code` and the personal API
 * keys users mint for themselves): the token acts as a specific user, and the OAuth
 * client (e.g. the Outlook add-in) may define additional restrictions. If the client
 * configures no restrictions, the user keeps their full group-granted permissions.
 * Clients have no integration allow-list, so `permissions.integrations` stays the
 * owner's.
 *
 * @param {Object} permissions - User permissions object with apps/models/prompts Sets.
 * @param {Object} user - User object carrying clientAllowedApps/clientAllowedModels/clientAllowedPrompts.
 * @returns {Object} Filtered permissions object.
 */
export function applyOAuthClientFilter(permissions, user) {
  return {
    ...permissions,
    apps: intersectWithClientAllowList(permissions.apps, user.clientAllowedApps),
    models: intersectWithClientAllowList(permissions.models, user.clientAllowedModels),
    prompts: intersectWithClientAllowList(permissions.prompts, user.clientAllowedPrompts)
  };
}

/**
 * Filter resources based on user permissions
 * @param {Array} resources - Array of resources to filter
 * @param {Set} allowedResources - Set of allowed resource IDs
 * @param {string} resourceType - Type of resource (apps, models, prompts)
 * @returns {Array} Filtered resources
 */
export function filterResourcesByPermissions(resources, allowedResources) {
  if (!Array.isArray(resources)) return [];

  // If user has wildcard access, return all resources
  if (allowedResources.has('*')) {
    return resources;
  }

  // Filter resources based on allowed IDs
  return resources.filter(resource => {
    const resourceId = resource.id || resource.modelId || resource.name;
    return hasIdCaseInsensitive(allowedResources, resourceId);
  });
}

/**
 * Auth modes whose tokens never carry administrative rights, whatever groups
 * the underlying user belongs to: machine tokens (client credentials, static
 * API keys) and tokens that merely act on a user's behalf (authorization-code
 * delegation, personal API keys).
 */
const NON_ADMIN_AUTH_MODES = new Set([
  'oauth_client_credentials',
  'oauth_static_api_key',
  'oauth_authorization_code',
  'oauth_personal_key'
]);

/**
 * Whether a principal may hold admin rights at all.
 *
 * `enhanceUserWithPermissions` already forces `isAdmin` to false for delegated
 * and machine principals, but the admin middlewares gate on raw group
 * membership, so they need the same rule stated somewhere they can reach it.
 * Without it, an administrator could mint a long-lived bearer token from the
 * integrations page and use it to drive the admin API.
 *
 * @param {Object} user - Request user
 * @returns {boolean} True when the principal is allowed to be an admin
 */
export function isAdminEligiblePrincipal(user) {
  if (!user) return false;
  if (user.isOAuthClient || user.isAgent === true) return false;
  return !NON_ADMIN_AUTH_MODES.has(user.authMode);
}

/**
 * Whether the request principal is a full administrator.
 *
 * The one admin rule of the application. It is decided once per request, in
 * {@link enhanceUserWithPermissions}, and read here: an interactive,
 * non-anonymous principal in a group with `adminAccess`. The anonymous
 * principal, OAuth clients, delegated tokens (including personal API keys) and
 * agents are never administrators, whatever groups they carry.
 *
 * A user that did not pass through `enhanceUserWithPermissions` is not an admin.
 *
 * @param {Object} [user] - Request user
 * @returns {boolean}
 */
export function isAdmin(user) {
  return user?.isAdmin === true;
}

/**
 * Whether the request principal may edit content (apps, prompts, projects,
 * skills, workflows, marketplace installs of those): a
 * full administrator or a content admin (`contentAdmin`), under the same
 * principal rules as {@link isAdmin}. Decided in {@link enhanceUserWithPermissions}.
 *
 * @param {Object} [user] - Request user
 * @returns {boolean}
 */
export function isContentAdmin(user) {
  return user?.isContentAdmin === true;
}

/**
 * Whether the request principal may read other people's chats and runs.
 *
 * The one rule for it. Admin rights do not include it: an administrator holds it
 * only as a member of the governance group, and only a membership an admin gave
 * to this one person counts (`manualGroups`, taken from the user's record on every
 * request). A group from the identity provider, a default group or an inherited
 * group never leads here. Like admin rights, it is never held by the anonymous
 * principal, an OAuth client, a delegated token (personal API keys included) or
 * an agent. Decided in {@link enhanceUserWithPermissions}.
 *
 * @param {Object} [user] - Request user
 * @returns {boolean}
 */
export function isGovernance(user) {
  return user?.isGovernance === true;
}

/** Whether the principal's own, hand-assigned groups include the governance group. */
function holdsGovernance(user) {
  return (
    Array.isArray(user.manualGroups) &&
    user.manualGroups.includes(GOVERNANCE_GROUP_ID) &&
    loadGroupsConfiguration().groups?.[GOVERNANCE_GROUP_ID]?.permissions?.governance === true
  );
}

/**
 * Check if user has admin access
 * @param {string[]} userGroups - User's internal group names
 * @returns {boolean} True if user has admin access
 */
export function hasAdminAccess(userGroups) {
  if (!Array.isArray(userGroups)) {
    return false;
  }

  try {
    const groupsConfig = loadGroupsConfiguration();
    return userGroups.some(groupName => {
      const group = groupsConfig.groups?.[groupName];
      return group?.permissions?.adminAccess === true;
    });
  } catch (error) {
    logger.error('Failed to load groups configuration for admin check', {
      component: 'Authorization',
      error
    });
    throw new Error('Groups configuration required for admin access check');
  }
}

/**
 * Check if anonymous access is allowed
 * @param {Object} platform - Platform configuration
 * @returns {boolean} True if anonymous access is allowed
 */
export function isAnonymousAccessAllowed(platform) {
  return platform?.anonymousAuth?.enabled === true;
}

/**
 * Get default groups for anonymous users
 * @param {Object} platform - Platform configuration
 * @returns {string[]} Default group names
 */
export function getDefaultAnonymousGroups(platform) {
  const anonymousAuth = platform?.anonymousAuth;
  if (!anonymousAuth) return ['anonymous'];

  if (Array.isArray(anonymousAuth.defaultGroups)) {
    return anonymousAuth.defaultGroups;
  }

  return ['anonymous'];
}

/** The id of the principal built for requests without a signed-in user. */
export const ANONYMOUS_PRINCIPAL_ID = 'anonymous';

/**
 * Enhance user object with permissions
 * @param {Object} user - User object from request
 * @param {Object} authConfig - Authorization configuration
 * @param {Object} platform - Platform configuration
 * @returns {Object} Enhanced user object with permissions
 */
export function enhanceUserWithPermissions(user, authConfig, platform) {
  if (!user) {
    // Anonymous user
    const defaultGroups = getDefaultAnonymousGroups(platform);
    logger.debug('Creating anonymous user with groups', {
      component: 'Authorization',
      defaultGroups
    });
    user = {
      id: ANONYMOUS_PRINCIPAL_ID,
      name: 'Anonymous',
      email: null,
      // A copy, so nothing downstream can change the platform config's array.
      groups: [...defaultGroups]
    };
  }

  // Ensure user has groups array
  if (!Array.isArray(user.groups)) {
    const defaultGroups = getDefaultAnonymousGroups(platform);
    logger.debug('User has no groups, assigning default groups', {
      component: 'Authorization',
      defaultGroups
    });
    user.groups = [...defaultGroups];
  }

  // Handle external groups mapping and merging with internal groups
  if (user.externalGroups && Array.isArray(user.externalGroups)) {
    logger.debug('User has external groups', {
      component: 'Authorization',
      externalGroups: user.externalGroups
    });
    // Map external groups to internal groups
    const mappedExternalGroups = mapExternalGroups(user.externalGroups);

    // Merge with any internal groups (from users.json)
    const internalGroups = user.internalGroups || [];
    logger.debug('Merging mapped external groups with internal groups', {
      component: 'Authorization',
      mappedExternalGroups,
      internalGroups
    });
    const allGroups = new Set([...mappedExternalGroups, ...internalGroups]);

    user.groups = Array.from(allGroups);
    logger.debug('Merged groups', { component: 'Authorization', groups: user.groups });
  }

  // Get permissions for user
  // For OAuth clients (client_credentials / static API keys), use their allowedApps /
  // allowedModels / allowedPrompts directly instead of group permissions — the token
  // represents the client itself, so the listed resources are the full permission set.
  if (user.isOAuthClient) {
    logger.debug('OAuth client detected, using client-specific permissions', {
      component: 'Authorization'
    });
    user.permissions = {
      apps: new Set(user.allowedApps || []),
      prompts: new Set(user.allowedPrompts || []),
      models: new Set(user.allowedModels || []),
      workflows: new Set(), // OAuth clients don't have workflow permissions
      skills: new Set(), // OAuth clients don't have skill permissions
      // A machine client holds no group grants and has no integration
      // allow-list of its own: what it may reach is bounded by `allowedApps`,
      // and an integration reaches it only through the bindings of those apps.
      integrations: new Set(['*']),
      adminAccess: false, // OAuth clients never have admin access
      scheduledTasks: false, // nor may they plant recurring work
      projects: false, // nor hold projects
      projectSharing: false,
      userApps: false, // nor personal apps
      userAppSharing: false,
      userWorkflows: false, // nor personal workflows
      userWorkflowSharing: false,
      userWorkflowTriggers: false,
      agents: false, // nor agents: an agent runs as a person
      publishAgents: false,
      agentSharing: false
    };
  } else {
    user.permissions = getPermissionsForUser(user.groups);

    // For OAuth authorization_code (user-delegated) tokens, the client's allowedApps/
    // allowedModels/allowedPrompts act as an additional filter on top of the user's group
    // permissions. An empty or undefined list means "no client-level restriction" so the
    // user keeps their full group-granted permissions. A list containing '*' has the same
    // effect. Any non-wildcard list narrows the user's permissions by intersection.
    // Personal API keys are delegated in exactly the same sense: the token acts
    // as its owner, bounded by that owner's group permissions.
    if (user.authMode === 'oauth_authorization_code' || user.authMode === 'oauth_personal_key') {
      user.permissions = applyOAuthClientFilter(user.permissions, user);
      // OAuth-delegated tokens must never grant admin access regardless of the user's groups
      user.permissions.adminAccess = false;
      // Nor create scheduled tasks: a leaked token must not be able to plant
      // work that keeps running as the user after the token is revoked.
      user.permissions.scheduledTasks = false;
      // The same for the triggers of personal workflows: recurring runs as the user.
      user.permissions.userWorkflowTriggers = false;
      // Nor publish agents for others: that is an administrative act.
      user.permissions.publishAgents = false;
      // A third-party app acting for the user neither creates nor shares
      // projects: a project outlives the token. A personal API key is the
      // user's own hand (projectAccess.js) and keeps the owner's grants.
      if (user.authMode === 'oauth_authorization_code') {
        user.permissions.projects = false;
        user.permissions.projectSharing = false;
        // The same holds for personal apps (userAppAccess.js).
        user.permissions.userApps = false;
        user.permissions.userAppSharing = false;
        // And for personal workflows (userWorkflowAccess.js).
        user.permissions.userWorkflows = false;
        user.permissions.userWorkflowSharing = false;
        // And for agents: an agent outlives the token and works as the user.
        user.permissions.agents = false;
        user.permissions.agentSharing = false;
      }
    }
  }

  // Admin rights. The single place the rule is applied (see isAdmin): the
  // anonymous principal and delegated or machine principals (OAuth clients,
  // authorization-code and personal API key tokens, agents) never administer,
  // whatever groups they carry; everyone else does through a group with
  // `adminAccess` (content admins: or `contentAdmin`).
  const mayAdminister = user.id !== ANONYMOUS_PRINCIPAL_ID && isAdminEligiblePrincipal(user);
  user.isAdmin = Boolean(
    mayAdminister && (hasAdminAccess(user.groups) || user.permissions.adminAccess)
  );
  user.isContentAdmin = user.isAdmin || (mayAdminister && user.permissions.contentAdmin === true);
  user.isGovernance = mayAdminister && holdsGovernance(user);

  // The anonymous principal's permission flags agree with its flags above.
  if (user.id === ANONYMOUS_PRINCIPAL_ID) {
    user.permissions.adminAccess = false;
    user.permissions.contentAdmin = false;
  }

  logger.debug('User enhancement complete', {
    component: 'Authorization',
    ...userLogFields(user.id),
    groups: user.groups,
    isAdmin: user.isAdmin,
    isOAuthClient: user.isOAuthClient || false,
    hasWildcardApps: user.permissions.apps.has('*'),
    appCount: user.permissions.apps.size,
    modelCount: user.permissions.models.size
  });

  return user;
}

/**
 * Create authorization middleware
 * @param {Object} options - Middleware options
 * @returns {Function} Express middleware function
 */
export function createAuthorizationMiddleware(options = {}) {
  const { requireAuth = false, requireAdmin = false, allowedGroups = [] } = options;

  return (req, res, next) => {
    const authConfig = req.app.get('authConfig') || {};
    const platform = configCache.getPlatform() || req.app.get('platform') || {};

    // Enhance user with permissions if not already done
    if (req.user && !req.user.permissions) {
      req.user = enhanceUserWithPermissions(req.user, authConfig, platform);
    }

    // Check if authentication is required
    if (requireAuth && (!req.user || req.user.id === 'anonymous')) {
      if (!isAnonymousAccessAllowed(platform)) {
        return next(new ServiceError('AUTH_REQUIRED', 'Authentication required'));
      }
    }

    // Check admin access
    if (requireAdmin && !req.user?.isAdmin) {
      return next(new ServiceError('FORBIDDEN', 'Insufficient permissions: Admin access required'));
    }

    // Check group-based access
    if (allowedGroups.length > 0 && req.user?.groups) {
      const hasAllowedGroup = req.user.groups.some(group => allowedGroups.includes(group));
      if (!hasAllowedGroup) {
        return next(new ServiceError('FORBIDDEN', 'Insufficient permissions'));
      }
    }

    next();
  };
}

/**
 * Utility to check if user can access a specific resource
 * @param {Object} user - User object with permissions
 * @param {string} resourceType - Type of resource (apps, models, prompts)
 * @param {string} resourceId - ID of the resource
 * @returns {boolean} True if user can access the resource
 */
export function canUserAccessResource(user, resourceType, resourceId) {
  if (!user?.permissions) return false;

  const allowedResources = user.permissions[resourceType];
  if (!allowedResources) return false;

  return allowedResources.has('*') || hasIdCaseInsensitive(allowedResources, resourceId);
}

/**
 * Add authenticated group to user groups
 * @param {string[]} userGroups - Current user groups
 * @param {Object} authConfig - Authentication configuration
 * @returns {string[]} User groups with authenticated group added
 */
export function addAuthenticatedGroup(userGroups, authConfig) {
  if (!Array.isArray(userGroups)) {
    userGroups = [];
  }

  const authenticatedGroup = authConfig?.authenticatedGroup || 'authenticated';

  // Add authenticated group if not already present
  if (!userGroups.includes(authenticatedGroup)) {
    userGroups.push(authenticatedGroup);
  }

  return userGroups;
}

/**
 * Add provider-specific default groups to user groups
 * @param {string[]} userGroups - Current user groups
 * @param {string} providerName - Name of the authentication provider
 * @param {Object} providerConfig - Provider configuration
 * @returns {string[]} User groups with provider groups added
 */
export function addProviderGroups(userGroups, providerName, providerConfig) {
  if (!Array.isArray(userGroups)) {
    userGroups = [];
  }

  // Add provider-specific default groups
  if (providerConfig?.defaultGroups && Array.isArray(providerConfig.defaultGroups)) {
    for (const group of providerConfig.defaultGroups) {
      if (!userGroups.includes(group)) {
        userGroups.push(group);
      }
    }
  }

  return userGroups;
}

/**
 * Enhance user groups with authentication and provider-specific groups
 * @param {Object} user - User object
 * @param {Object} authConfig - Authentication configuration
 * @param {Object} providerConfig - Provider configuration (optional)
 * @returns {Object} User object with enhanced groups
 */
export function enhanceUserGroups(user, authConfig, providerConfig = null) {
  if (!user || user.id === 'anonymous') {
    logger.debug('Skipping group enhancement for anonymous user', { component: 'Authorization' });
    return user; // Don't modify anonymous users
  }

  logger.debug('Enhancing user groups', {
    component: 'Authorization',
    ...userLogFields(user.id),
    provider: user.provider,
    initialGroups: user.groups
  });

  // Start with existing groups or empty array
  let groups = Array.isArray(user.groups) ? [...user.groups] : [];

  // Add authenticated group to all logged-in users
  groups = addAuthenticatedGroup(groups, authConfig);
  logger.debug('After adding authenticated group', { component: 'Authorization', groups });

  // Add provider-specific groups if provider config is provided
  if (providerConfig && user.provider) {
    groups = addProviderGroups(groups, user.provider, providerConfig);
    logger.debug('After adding provider groups', { component: 'Authorization', groups });
  }

  // Update user groups
  user.groups = groups;

  logger.debug('Group enhancement complete for user', {
    component: 'Authorization',
    ...userLogFields(user.id),
    finalGroups: user.groups
  });

  return user;
}

/**
 * Get authenticated group name from configuration
 * @param {Object} authConfig - Authentication configuration
 * @returns {string} Authenticated group name
 */
export function getAuthenticatedGroup(authConfig) {
  return authConfig?.authenticatedGroup || 'authenticated';
}

/**
 * Build a service-account principal for an agent run.
 *
 * The principal's id is `agent:<profileId>`. The configured
 * `serviceAccount.groups` determine what apps/tools/models the agent can access
 * via the normal group permission system. `isAgent: true` forces `isAdmin =
 * false` in `enhanceUserWithPermissions`.
 *
 * @param {Object} profile - Resolved AgentProfile
 * @param {Object} [triggeredBy] - `{ userId, kind }` describing the trigger
 * @returns {Object} bare principal (call enhanceUserWithPermissions to expand)
 */
export function buildAgentPrincipal(profile, triggeredBy = null) {
  if (!profile || !profile.id) {
    throw new Error('buildAgentPrincipal requires a profile with an id');
  }
  const localizedName =
    typeof profile.name === 'string' ? profile.name : profile.name?.en || profile.id;
  const groups = Array.from(new Set(profile.serviceAccount?.groups || ['agents', 'authenticated']));
  return {
    id: `agent:${profile.id}`,
    name: localizedName,
    email: null,
    groups,
    isAgent: true,
    profileId: profile.id,
    // Carry the bound inbox so the deterministic inbox nodes
    // (InboxLoadNodeExecutor) can resolve it via `context.user.inboxId` when the
    // run uses an EXTERNAL workflow that wasn't built by the inbox-worker
    // serializer (which would otherwise set `config.inboxId` on the node).
    inboxId:
      typeof profile.inboxId === 'string' && profile.inboxId.length > 0 ? profile.inboxId : null,
    triggeredBy: triggeredBy || null
  };
}
