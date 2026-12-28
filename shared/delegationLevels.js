// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The levels of an app's `delegation` setting (#3196): how much a chat of the
 * app may hand to sub-agents, and what a level allows under the sub-agent
 * limits. Shared by the app schema, the server (which enforces it, through
 * `server/services/delegation/delegationLevel.js`) and the app editor (which
 * shows the numbers).
 *
 * @module shared/delegationLevels
 */

/** The levels, from none to most. */
export const DELEGATION_LEVELS = Object.freeze(['off', 'normal', 'extensive']);

/** The level of a definition that sets none. */
export const DEFAULT_DELEGATION_LEVEL = 'normal';

/**
 * A definition's level: its own when it is a known one, else the default.
 *
 * @param {Object|null|undefined} definition - An app (later also an agent or a workflow).
 * @returns {'off'|'normal'|'extensive'}
 */
export function delegationLevelOf(definition) {
  const level = definition?.delegation;
  return DELEGATION_LEVELS.includes(level) ? level : DEFAULT_DELEGATION_LEVEL;
}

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
 * @param {Object} [limits] - The sub-agent limits in force: on the server
 *   `resolve('subAgent', principal)` of `services/run/limits.js`, in the app editor the
 *   installation's values.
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
