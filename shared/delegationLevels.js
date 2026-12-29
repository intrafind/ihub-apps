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

/**
 * The level of an app that sets none: no sub-agents. Switching the feature on
 * changes the cost of no app; an admin sets the level of the apps that should
 * hand work to sub-agents.
 */
export const DEFAULT_DELEGATION_LEVEL = 'off';

/** The level of a workflow that sets none: its author placed the agent steps on purpose. */
export const DEFAULT_WORKFLOW_DELEGATION_LEVEL = 'normal';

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

/**
 * What a model's setting **Sub-agents** (`subAgents` in its config) can be:
 * `allowed` (the app's level counts), `normal` (never more than Normal) and
 * `off` (no sub-agents on this model). A model that sets none is `allowed`.
 */
export const MODEL_SUB_AGENT_SETTINGS = Object.freeze(['allowed', 'normal', 'off']);

/** The setting of a model that sets none. */
export const DEFAULT_MODEL_SUB_AGENT_SETTING = 'allowed';

/**
 * A model's setting: its own when it is a known one, else `allowed`.
 *
 * @param {Object|null|undefined} model - A model config.
 * @returns {'allowed'|'normal'|'off'}
 */
export function modelSubAgentSettingOf(model) {
  const setting = model?.subAgents;
  return MODEL_SUB_AGENT_SETTINGS.includes(setting) ? setting : DEFAULT_MODEL_SUB_AGENT_SETTING;
}

/** The highest level a model's setting lets through. */
const MODEL_CEILING = Object.freeze({ allowed: 'extensive', normal: 'normal', off: 'off' });

/**
 * The level of a run: the lower of the definition's level and what the run's
 * model lets through. The model decides whether to delegate and every
 * sub-agent runs on it, so a model can lower the level of every app that uses
 * it; it never raises one. The sub-agent limits of the installation and of the
 * person's groups then cap the numbers ({@link delegationAllowance}).
 *
 * @param {'off'|'normal'|'extensive'} level - The level of the app, agent or workflow.
 * @param {Object|null|undefined} [model] - The model the run uses; without one only `level` counts.
 * @returns {'off'|'normal'|'extensive'}
 */
export function resolveDelegationLevel(level, model = null) {
  const own = DELEGATION_LEVELS.includes(level) ? level : DEFAULT_DELEGATION_LEVEL;
  const ceiling = MODEL_CEILING[modelSubAgentSettingOf(model)];
  return DELEGATION_LEVELS.indexOf(own) <= DELEGATION_LEVELS.indexOf(ceiling) ? own : ceiling;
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
