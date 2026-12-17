// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Personal workflows — the policy half: whether this installation offers
 * them, the limits, whom a user may share a workflow with, and what a
 * personal workflow may use at all.
 *
 * Two feature flags sit above the `platform.userWorkflows` block:
 * `workflows`, and `userWorkflows`, a preview that ships off. The block is
 * read on every request, so a change by an admin applies without a restart.
 * The parts follow `platform.userApps` (`services/userApps/userAppSettings.js`)
 * so an admin finds the same switches in the same places.
 *
 * @module services/userWorkflows/userWorkflowSettings
 */
import configCache from '../../configCache.js';
import { isFeatureEnabled } from '../../featureRegistry.js';

/** Feature flag gating personal workflows. */
export const USER_WORKFLOWS_FEATURE = 'userWorkflows';

/** Feature flag gating workflows of every kind. */
export const WORKFLOWS_FEATURE = 'workflows';

/** The installation that holds iHub's own tools: never allowed for a personal workflow. */
export const FORBIDDEN_INSTALLATION_ID = 'ihub';

/** Built-in `platform.userWorkflows` values. */
export const DEFAULT_USER_WORKFLOW_SETTINGS = Object.freeze({
  limits: Object.freeze({
    maxWorkflowsPerUser: 20,
    maxVersions: 20,
    ownerSnapshotMaxAgeDays: 30
  }),
  sharing: Object.freeze({
    allowUsers: true,
    allowGroups: true,
    allowEveryone: false
  }),
  capabilities: Object.freeze({
    modelChoice: true,
    webSearch: false,
    integrations: Object.freeze([])
  }),
  // When a personal workflow may run without a person: the shortest time
  // between two scheduled runs, and the runs one webhook may start in an hour.
  triggers: Object.freeze({
    minIntervalMinutes: 60,
    webhookRunsPerHour: 20
  })
});

const readBoolean = (value, fallback) => (typeof value === 'boolean' ? value : fallback);

/**
 * A whole number of at least `min`, or the fallback. A limit of zero means
 * "no limit"; a negative one reads as zero.
 */
function readWhole(value, fallback, min) {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed)) return fallback;
  if (min === 0) return Math.max(0, parsed);
  return parsed >= min ? parsed : fallback;
}

const readLimit = (value, fallback) => readWhole(value, fallback, 0);
const readPositive = (value, fallback) => readWhole(value, fallback, 1);

/** The action names of one entry: strings, each once, never `*`. */
const actionsOf = entry =>
  Array.isArray(entry?.actions)
    ? [...new Set(entry.actions.filter(name => typeof name === 'string' && name && name !== '*'))]
    : [];

/**
 * The installations personal workflows may use, each with its named actions.
 * An entry without an id, without actions, for the installation `ihub`, or a
 * repeated one is left out: what the stored block says wrongly grants nothing.
 */
function readInstallations(value) {
  const byId = new Map();
  for (const entry of Array.isArray(value) ? value : []) {
    const id = typeof entry?.id === 'string' ? entry.id : '';
    const actions = actionsOf(entry);
    if (id && id !== FORBIDDEN_INSTALLATION_ID && !byId.has(id) && actions.length) {
      byId.set(id, { id, actions });
    }
  }
  return [...byId.values()];
}

/**
 * The effective `platform.userWorkflows` block, every key present.
 *
 * `limits.maxWorkflowsPerUser` of zero means no limit.
 * `limits.ownerSnapshotMaxAgeDays` of zero never distrusts an owner's stored
 * groups. `limits.maxVersions` always applies.
 *
 * @param {Object} [platformConfig] - Platform configuration.
 * @returns {{limits: {maxWorkflowsPerUser: number, maxVersions: number,
 *   ownerSnapshotMaxAgeDays: number}, sharing: {allowUsers: boolean, allowGroups: boolean,
 *   allowEveryone: boolean}, capabilities: {modelChoice: boolean, webSearch: boolean,
 *   integrations: Array<{id: string, actions: string[]}>}, triggers: {minIntervalMinutes: number,
 *   webhookRunsPerHour: number}}}
 */
export function userWorkflowSettings(platformConfig) {
  const block = platformConfig?.userWorkflows || {};
  const limits = block.limits || {};
  const sharing = block.sharing || {};
  const capabilities = block.capabilities || {};
  const triggers = block.triggers || {};
  const defaults = DEFAULT_USER_WORKFLOW_SETTINGS;
  return {
    limits: {
      maxWorkflowsPerUser: readLimit(
        limits.maxWorkflowsPerUser,
        defaults.limits.maxWorkflowsPerUser
      ),
      maxVersions: readPositive(limits.maxVersions, defaults.limits.maxVersions),
      ownerSnapshotMaxAgeDays: readLimit(
        limits.ownerSnapshotMaxAgeDays,
        defaults.limits.ownerSnapshotMaxAgeDays
      )
    },
    sharing: {
      allowUsers: readBoolean(sharing.allowUsers, defaults.sharing.allowUsers),
      allowGroups: readBoolean(sharing.allowGroups, defaults.sharing.allowGroups),
      allowEveryone: readBoolean(sharing.allowEveryone, defaults.sharing.allowEveryone)
    },
    capabilities: {
      modelChoice: readBoolean(capabilities.modelChoice, defaults.capabilities.modelChoice),
      webSearch: readBoolean(capabilities.webSearch, defaults.capabilities.webSearch),
      integrations: readInstallations(capabilities.integrations)
    },
    triggers: {
      minIntervalMinutes: readPositive(
        triggers.minIntervalMinutes,
        defaults.triggers.minIntervalMinutes
      ),
      // `0` means no limit, as for the other limits.
      webhookRunsPerHour: readLimit(
        triggers.webhookRunsPerHour,
        defaults.triggers.webhookRunsPerHour
      )
    }
  };
}

/**
 * The settings of this installation, read from the config cache.
 *
 * @returns {ReturnType<typeof userWorkflowSettings>}
 */
export function currentUserWorkflowSettings() {
  return userWorkflowSettings(configCache.getPlatform() || {});
}

/**
 * Whether personal workflows are switched on: `workflows` and
 * `userWorkflows` both. Storage availability is the repository's to answer.
 *
 * @param {Object} [featureConfig] - Saved feature flags; the cached ones when omitted.
 * @returns {boolean}
 */
export function isUserWorkflowsEnabled(featureConfig) {
  const features = featureConfig ?? configCache.getFeatures() ?? {};
  return (
    isFeatureEnabled(WORKFLOWS_FEATURE, features) &&
    isFeatureEnabled(USER_WORKFLOWS_FEATURE, features)
  );
}

/**
 * The audiences a share list may name, in the shape `resolveShares` of the
 * prompt library takes.
 *
 * @param {ReturnType<typeof userWorkflowSettings>} settings
 * @returns {{user: boolean, group: boolean, everyone: boolean}}
 */
export function allowedUserWorkflowShareTargets(settings) {
  return {
    user: settings?.sharing?.allowUsers === true,
    group: settings?.sharing?.allowGroups === true,
    everyone: settings?.sharing?.allowEveryone === true
  };
}

/**
 * The actions personal workflows may call on one installation.
 *
 * @param {ReturnType<typeof userWorkflowSettings>} settings
 * @param {string} installationId
 * @returns {string[]|null} The action names, or null when the installation is not allowed.
 */
export function allowedInstallationActions(settings, installationId) {
  const entry = (settings?.capabilities?.integrations || []).find(
    installation => installation.id === installationId
  );
  return entry ? [...entry.actions] : null;
}

/**
 * What the client needs to show or hide controls. The server enforces the same.
 *
 * @param {ReturnType<typeof userWorkflowSettings>} settings
 * @returns {{maxWorkflows: number, sharing: Object, capabilities: Object}}
 */
export function userWorkflowsClientSettings(settings) {
  return {
    maxWorkflows: settings.limits.maxWorkflowsPerUser,
    sharing: { ...settings.sharing },
    triggers: { ...settings.triggers },
    capabilities: {
      modelChoice: settings.capabilities.modelChoice,
      webSearch: settings.capabilities.webSearch,
      integrations: settings.capabilities.integrations.map(entry => ({
        id: entry.id,
        actions: [...entry.actions]
      }))
    }
  };
}
