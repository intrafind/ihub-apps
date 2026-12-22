// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Sensitivity levels of automatic model routing (concept
 * `concepts/auto-model-routing-2026-12/`, issue #2900).
 *
 * Levels are an ordered list that the admin names in `modelRouting.json`; the
 * first is the lowest. A model's clearance (`dataHandling.maxSensitivity`) and
 * a turn's level are both level ids. Everything here fails closed: an unknown
 * clearance counts as the lowest level, an unknown turn level as the highest.
 *
 * Dependency-free and side-effect-free, so the client can use it too.
 *
 * @module shared/routing/levels
 */

/** The most levels a policy may define (also bounds the `level_rank` metric label). */
export const MAX_LEVELS = 8;

/**
 * The rollout states: `observe` counts what routing would do; `route` routes
 * the turns that ask for the router ("Automatisch"); `enforce` does the same
 * and also checks a model picked by hand against the chat's level
 * (`manualSelection`).
 */
export const ROUTING_MODES = Object.freeze(['off', 'observe', 'route', 'enforce']);

/**
 * Whether a rollout state offers the router ("Automatisch"): `route` and
 * `enforce`.
 *
 * @param {string} mode
 * @returns {boolean}
 */
export function offersRouter(mode) {
  return mode === 'route' || mode === 'enforce';
}

/**
 * The id of the router a person or an app picks instead of a model. A model
 * with this id makes routing unavailable (the model keeps working).
 */
export const ROUTER_ID = 'auto';

/**
 * Whether a model id names the router (in any casing, as model ids are matched).
 *
 * @param {unknown} id
 * @returns {boolean}
 */
export function isRouterId(id) {
  return typeof id === 'string' && id.toLowerCase() === ROUTER_ID;
}

/**
 * The position of a level in the list, from 0 (lowest).
 *
 * @param {Array<{id: string}>} levels
 * @param {string|null|undefined} id
 * @returns {number} -1 for an unknown id
 */
export function levelRank(levels, id) {
  if (!Array.isArray(levels) || typeof id !== 'string') return -1;
  return levels.findIndex(level => level?.id === id);
}

/**
 * The highest of the given levels. Unknown ids count as the highest level
 * (fail closed); with no ids the lowest level is returned.
 *
 * @param {Array<{id: string}>} levels
 * @param {Array<string|null|undefined>} ids
 * @returns {string|null} The level id, or null when no levels are defined
 */
export function highestLevel(levels, ids) {
  if (!Array.isArray(levels) || levels.length === 0) return null;
  let rank = 0;
  for (const id of ids || []) {
    if (id === null || id === undefined) continue;
    const found = levelRank(levels, id);
    rank = Math.max(rank, found === -1 ? levels.length - 1 : found);
  }
  return levels[rank].id;
}

/**
 * The rank of a model's clearance. Unset or unknown clearance is the lowest
 * level: a model is never trusted more than an admin said.
 *
 * @param {Array<{id: string}>} levels
 * @param {Object} model - A model config
 * @returns {number}
 */
export function clearanceRank(levels, model) {
  const rank = levelRank(levels, model?.dataHandling?.maxSensitivity);
  return rank === -1 ? 0 : rank;
}

/**
 * Whether a model is cleared for content of the given level.
 *
 * @param {Array<{id: string}>} levels
 * @param {Object} model - A model config
 * @param {string} level - The turn's level id; an unknown id counts as the highest
 * @returns {boolean}
 */
export function isClearedFor(levels, model, level) {
  if (!Array.isArray(levels) || levels.length === 0) return true;
  const needed = levelRank(levels, level);
  return clearanceRank(levels, model) >= (needed === -1 ? levels.length - 1 : needed);
}
