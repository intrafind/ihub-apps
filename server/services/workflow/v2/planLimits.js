// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The limits of a plan that a run writes itself (`platform.workflows.plan`),
 * read at every change, so an admin's change applies without a restart.
 *
 * | Key | Default | Ceiling | Meaning |
 * | --- | --- | --- | --- |
 * | `maxSteps` | 30 | 100 | Steps in one plan, the steps of For each bodies included |
 * | `maxRevisions` | 20 | 50 | Revisions of one run's plan, the first included |
 * | `maxDepth` | 2 | 2 | 1: no For each bodies; 2: a For each may have a body |
 * | `maxForEachItems` | 200 | 1000 | Items one For each takes; its `limit` is set to this when it has none |
 * | `maxForEachWidth` | 4 | 8 | Items one For each runs at the same time (`parallel`) |
 *
 * A value above its ceiling is refused when the platform configuration is
 * saved; a value that is not a whole number of at least 1 falls back to the
 * default.
 *
 * @module services/workflow/v2/planLimits
 */
import configCache from '../../../configCache.js';
import { DEFAULT_PLAN_LIMITS, PLAN_LIMIT_CEILINGS } from './planLimitValues.js';

export { DEFAULT_PLAN_LIMITS, PLAN_LIMIT_CEILINGS };

/**
 * The plan limits from a platform configuration, each within 1 and its ceiling.
 *
 * @param {Object} [platform] - `platform.json`.
 * @returns {{maxSteps: number, maxRevisions: number, maxDepth: number,
 *   maxForEachItems: number, maxForEachWidth: number}}
 */
export function planLimits(platform = {}) {
  const block = platform?.workflows?.plan;
  const given = block && typeof block === 'object' && !Array.isArray(block) ? block : {};
  const limits = {};
  for (const [key, fallback] of Object.entries(DEFAULT_PLAN_LIMITS)) {
    const value = given[key];
    limits[key] =
      Number.isInteger(value) && value >= 1 ? Math.min(value, PLAN_LIMIT_CEILINGS[key]) : fallback;
  }
  return limits;
}

/**
 * The plan limits of this installation, read from the config cache.
 *
 * @returns {ReturnType<typeof planLimits>}
 */
export function currentPlanLimits() {
  return planLimits(configCache.getPlatform?.() || {});
}
