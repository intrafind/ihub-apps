// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One agent, paused by an administrator (or, for a provided agent, by its
 * publisher): it starts no run until it is resumed, whoever or whatever asks
 * for one. A run that works already goes on, unless the pause also stops it.
 *
 * The pause is a field of the agent record beside its content (`pause`), so a
 * new version, a restored version and a restart keep it
 * (`AgentRepository.setPause`). It is read from the stored record at every
 * start; nothing caches it.
 *
 * Where it is checked: a chat turn, also one rebuilt from a stored job
 * (`chat/chatTurnStart.js`), a scheduled run (`scheduler/tasks/taskExecution.js`),
 * "Run now" and a webhook call (`scheduler/tasks/taskService.js`), a follow-up, a
 * goal that goes on and a sub-agent's report (`followups/followUpFire.js`,
 * `delegation/reportWake.js`), and every run on the run service
 * (`run/RunService.js`), which also stops a sub-agent.
 *
 * An agent whose owner's account was deleted is paused as well (`ownerLeft`),
 * until it gets a new owner or is deleted (`agentOwnership.js`). That is kept
 * apart from the pause of an administrator, which goes on under a new owner.
 *
 * @module services/agents/agentPause
 */
import { isAgentId } from '../../../shared/agentDefinition.js';

/** The code of everything a paused agent refuses (`shared/apiErrors.js`). */
export const AGENT_PAUSED = 'AGENT_PAUSED';

/** The longest reason of a pause. */
export const MAX_PAUSE_REASON_CHARS = 500;

/** How long an agent without an owner is kept, in days. */
export const OWNERLESS_DAYS = 30;

/** Whether the owner's account was deleted and nobody took the agent over. */
export function hasNoOwner(agent) {
  return Boolean(agent?.ownerLeft?.at);
}

/** When an agent without an owner is deleted; null for every other agent. */
export function deletionTimeOf(agent) {
  if (!hasNoOwner(agent)) return null;
  const left = Date.parse(agent.ownerLeft.at);
  return new Date(left + OWNERLESS_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

/** Whether the stored agent is paused. */
export function isAgentPaused(agent) {
  return Boolean(agent?.pause?.pausedAt) || hasNoOwner(agent);
}

/**
 * Why a paused agent starts nothing, or null for an agent that is not paused.
 *
 * @param {Object|null} agent - The stored agent.
 * @returns {{code: string, message: string}|null}
 */
export function pauseRefusal(agent) {
  if (!isAgentPaused(agent)) return null;
  if (hasNoOwner(agent)) {
    return {
      code: AGENT_PAUSED,
      message: 'This agent has no owner any more and is paused until somebody takes it over'
    };
  }
  const { reason } = agent.pause;
  return {
    code: AGENT_PAUSED,
    message: reason
      ? `An administrator paused this agent: ${reason}`
      : 'An administrator paused this agent'
  };
}

/**
 * {@link pauseRefusal} for an agent known by its id, read now. Null for an id
 * that is no agent's, an agent that is gone, and a store that is not set up:
 * those are refused, or not, by whoever resolves the agent.
 *
 * @param {string|null|undefined} agentId
 * @param {Object} [deps]
 * @param {Object} [deps.repository]
 * @returns {Promise<{code: string, message: string}|null>}
 */
export async function pauseRefusalOf(agentId, { repository } = {}) {
  if (!isAgentId(agentId)) return null;
  // Loaded when needed: the run service is loaded by what the store builds on.
  const repo = repository || (await import('./AgentRepository.js')).getAgentRepository();
  if (!repo?.isAvailable?.()) return null;
  try {
    return pauseRefusal(await repo.get(agentId));
  } catch {
    return {
      code: 'AGENTS_UNAVAILABLE',
      message: 'The agent of this run could not be read, so it did not start'
    };
  }
}

/**
 * The pause as the people who use the agent see it: since when and why, not by
 * whom. `noOwner` when it is paused because nobody owns it, with `deletesAt`.
 */
export function pauseView(agent) {
  if (hasNoOwner(agent)) {
    return {
      pausedAt: agent.ownerLeft.at,
      reason: '',
      noOwner: true,
      deletesAt: deletionTimeOf(agent)
    };
  }
  return isAgentPaused(agent)
    ? { pausedAt: agent.pause.pausedAt, reason: agent.pause.reason || '' }
    : null;
}

/** The pause as an admin sees it: also by whom. */
export function adminPauseView(agent) {
  const view = pauseView(agent);
  return view && { ...view, pausedBy: view.noOwner ? null : agent.pause.pausedBy?.name || null };
}
