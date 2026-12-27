// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The limits of agents (`platform.agents`), read on every request, so a
 * change by an admin applies without a restart.
 *
 * | Key | Default | Meaning |
 * | --- | --- | --- |
 * | `maxAgentsPerUser` | 20 | Agents one person may have; 0 means no limit |
 * | `maxVersions` | 50 | Versions kept per agent, the oldest go first; 0 keeps all |
 * | `changeRetentionDays` | 365 | Days the change record of agents is kept; 0 keeps it |
 *
 * @module services/agents/agentSettings
 */
import configCache from '../../configCache.js';

/** Built-in `platform.agents` values. */
export const DEFAULT_AGENT_SETTINGS = Object.freeze({
  maxAgentsPerUser: 20,
  maxVersions: 50,
  changeRetentionDays: 365
});

/** A whole number of at least zero, or the fallback. */
function readWhole(value, fallback) {
  if (!Number.isInteger(value)) return fallback;
  return Math.max(0, value);
}

/**
 * The settings of agents from a platform configuration.
 *
 * @param {Object} [platform] - `platform.json`.
 * @returns {{maxAgentsPerUser: number, maxVersions: number, changeRetentionDays: number}}
 */
export function agentSettings(platform = {}) {
  const block =
    platform?.agents && typeof platform.agents === 'object' && !Array.isArray(platform.agents)
      ? platform.agents
      : {};
  return {
    maxAgentsPerUser: readWhole(block.maxAgentsPerUser, DEFAULT_AGENT_SETTINGS.maxAgentsPerUser),
    maxVersions: readWhole(block.maxVersions, DEFAULT_AGENT_SETTINGS.maxVersions),
    changeRetentionDays: readWhole(
      block.changeRetentionDays,
      DEFAULT_AGENT_SETTINGS.changeRetentionDays
    )
  };
}

/**
 * The settings of this installation, read from the config cache.
 *
 * @returns {ReturnType<typeof agentSettings>}
 */
export function currentAgentSettings() {
  return agentSettings(configCache.getPlatform?.() || {});
}
