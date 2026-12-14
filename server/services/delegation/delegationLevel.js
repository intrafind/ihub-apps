// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What an app's `delegation` level allows a run (#3196): whether the run is
 * offered sub-agents at all, how many it may start, and the token budget of
 * each.
 *
 * The level never lifts a limit. The sub-agent limits of `platform.runs.subAgents`,
 * lowered by the run principal's groups (`services/run/limits.js`, origin
 * `subAgent`), are the ceiling for every level:
 *
 * | Level       | Sub-agents per run                           | Tokens per sub-agent        |
 * |-------------|----------------------------------------------|-----------------------------|
 * | `off`       | none: no sub-agent is offered                | -                           |
 * | `normal`    | up to {@link NORMAL_MAX_PER_RUN}             | half of `maxTokens`         |
 * | `extensive` | up to `maxPerRun` ({@link EXTENSIVE_MAX_PER_RUN} when unset) | `maxTokens` |
 *
 * `normal` is the level of an app that sets none (`shared/delegationLevels.js`).
 * A `maxPerRun` of 0 offers no sub-agent at any level.
 *
 * @module services/delegation/delegationLevel
 */
import { delegationLevelOf } from '../../../shared/delegationLevels.js';

/** Sub-agents per run at the level `normal`. */
export const NORMAL_MAX_PER_RUN = 3;

/** Sub-agents per run at the level `extensive` when `subAgents.maxPerRun` is not set. */
export const EXTENSIVE_MAX_PER_RUN = 10;

/** A limit that is set: a number of zero or more (`Infinity` is a group's `-1`). */
function isSet(value) {
  return typeof value === 'number' && value >= 0;
}

/**
 * What a level allows under the resolved sub-agent limits.
 *
 * @param {'off'|'normal'|'extensive'} level - The definition's level.
 * @param {Object} [limits] - `resolve('subAgent', principal)` of `services/run/limits.js`.
 * @returns {{level: string, offered: boolean, maxPerRun: number, maxTokens?: number}}
 *   `maxTokens` is absent when no token limit is set.
 */
export function delegationAllowance(level, limits = {}) {
  if (level === 'off') return { level, offered: false, maxPerRun: 0 };
  const ceiling = isSet(limits.maxPerRun) ? limits.maxPerRun : null;
  const wanted = level === 'extensive' ? EXTENSIVE_MAX_PER_RUN : NORMAL_MAX_PER_RUN;
  const maxPerRun =
    level === 'extensive' && ceiling !== null && Number.isFinite(ceiling)
      ? ceiling
      : Math.min(wanted, ceiling ?? wanted);
  const out = { level, offered: maxPerRun > 0, maxPerRun };
  if (isSet(limits.maxTokens) && Number.isFinite(limits.maxTokens)) {
    out.maxTokens =
      level === 'extensive' ? limits.maxTokens : Math.max(1, Math.floor(limits.maxTokens / 2));
  }
  return out;
}

/**
 * What an app's own level allows under the resolved sub-agent limits.
 *
 * @param {Object} app - App config.
 * @param {Object} [limits] - As {@link delegationAllowance}.
 * @returns {ReturnType<typeof delegationAllowance>}
 */
export function delegationAllowanceOfApp(app, limits = {}) {
  return delegationAllowance(delegationLevelOf(app), limits);
}
