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
 * | `attention.waitingHours` | 4 | Hours a run may wait for a person before it is a problem |
 * | `attention.failedRuns` | 3 | Failed runs in a row that make a problem |
 * | `attention.sameCallTimes` | 5 | Times a run may make the same call before it goes in circles |
 * | `attention.adminNoticeHours` | 24 | Hours until administrators hear of a shared agent's problem |
 *
 * `0` switches the check of an `attention` key off.
 *
 * @module services/agents/agentSettings
 */
import configCache from '../../configCache.js';

/** Built-in `platform.agents` values. */
export const DEFAULT_AGENT_SETTINGS = Object.freeze({
  maxAgentsPerUser: 20,
  maxVersions: 50,
  changeRetentionDays: 365,
  attention: Object.freeze({
    waitingHours: 4,
    failedRuns: 3,
    sameCallTimes: 5,
    adminNoticeHours: 24
  })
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
 * @returns {{maxAgentsPerUser: number, maxVersions: number, changeRetentionDays: number,
 *   attention: {waitingHours: number, failedRuns: number, sameCallTimes: number,
 *   adminNoticeHours: number}}}
 */
export function agentSettings(platform = {}) {
  const block =
    platform?.agents && typeof platform.agents === 'object' && !Array.isArray(platform.agents)
      ? platform.agents
      : {};
  const attention = block.attention && typeof block.attention === 'object' ? block.attention : {};
  return {
    maxAgentsPerUser: readWhole(block.maxAgentsPerUser, DEFAULT_AGENT_SETTINGS.maxAgentsPerUser),
    maxVersions: readWhole(block.maxVersions, DEFAULT_AGENT_SETTINGS.maxVersions),
    changeRetentionDays: readWhole(
      block.changeRetentionDays,
      DEFAULT_AGENT_SETTINGS.changeRetentionDays
    ),
    attention: Object.fromEntries(
      Object.entries(DEFAULT_AGENT_SETTINGS.attention).map(([key, fallback]) => [
        key,
        readWhole(attention[key], fallback)
      ])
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
