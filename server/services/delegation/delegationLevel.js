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
import {
  delegationAllowance,
  delegationLevelOf,
  EXTENSIVE_MAX_PER_RUN,
  NORMAL_MAX_PER_RUN
} from '../../../shared/delegationLevels.js';

export { delegationAllowance, EXTENSIVE_MAX_PER_RUN, NORMAL_MAX_PER_RUN };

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
