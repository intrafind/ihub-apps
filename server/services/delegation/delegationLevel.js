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
 * `off` is the level of an app that sets none (`shared/delegationLevels.js`).
 * The model of the run can lower the level (`subAgents` in its config: `normal`
 * lets nothing above Normal through, `off` nothing at all); it never raises one.
 * A `maxPerRun` of 0 offers no sub-agent at any level.
 *
 * @module services/delegation/delegationLevel
 */
import {
  delegationAllowance,
  delegationLevelOf,
  EXTENSIVE_MAX_PER_RUN,
  NORMAL_MAX_PER_RUN,
  resolveDelegationLevel
} from '../../../shared/delegationLevels.js';

export { delegationAllowance, EXTENSIVE_MAX_PER_RUN, NORMAL_MAX_PER_RUN };

/**
 * What a run of an app may hand to sub-agents: the app's own level, lowered by
 * the model the run uses (`subAgents` in the model's config), under the
 * resolved sub-agent limits.
 *
 * @param {Object} app - App config.
 * @param {Object} [limits] - As {@link delegationAllowance}.
 * @param {Object|null} [model] - The model of the run; without one only the app's level counts.
 * @returns {ReturnType<typeof delegationAllowance>}
 */
export function delegationAllowanceOfApp(app, limits = {}, model = null) {
  return delegationAllowance(resolveDelegationLevel(delegationLevelOf(app), model), limits);
}
