// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The defaults and ceilings of `platform.workflows.plan`, without imports, so
 * the platform schema can name the ceilings (`planLimits.js` reads them).
 *
 * @module services/workflow/v2/planLimitValues
 */

/** Built-in `platform.workflows.plan` values. */
export const DEFAULT_PLAN_LIMITS = Object.freeze({
  maxSteps: 30,
  maxRevisions: 20,
  maxDepth: 2,
  maxForEachItems: 200,
  maxForEachWidth: 4
});

/** The highest value each limit can be configured to. */
export const PLAN_LIMIT_CEILINGS = Object.freeze({
  maxSteps: 100,
  maxRevisions: 50,
  maxDepth: 2,
  maxForEachItems: 1000,
  maxForEachWidth: 8
});
