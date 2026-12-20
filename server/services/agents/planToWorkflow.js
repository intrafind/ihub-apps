// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A finished plan of a planned agent's run as a personal workflow: the steps
 * the run ran, in their order, with the plan's done criteria as its Check
 * step. What only the run needed goes: the approvals of the plan (a person
 * runs their own workflow), the agent's own prompt (the workflow is shared on
 * its own, without the agent), and the platform's web search becomes the
 * first web search engine the person may use, as a workflow step names one.
 */

import { isPlanApprovalStepId, WEB_SEARCH_STEP_TOOL } from './planMode.js';

/** The most characters of a workflow name. */
export const MAX_SAVED_NAME_CHARS = 120;

/**
 * Whether a step of the plan searches the web, so the caller needs to name an
 * engine (see {@link workflowOfPlan}).
 *
 * @param {Object} definition
 * @returns {boolean}
 */
export function planSearchesTheWeb(definition) {
  return (Array.isArray(definition?.steps) ? definition.steps : []).some(
    step => step.kind === 'agent-step' && step.tools?.includes(WEB_SEARCH_STEP_TOOL)
  );
}

/** The steps a step waits for, with each removed step replaced by what it waited for. */
function rewired(after, removed) {
  const out = [];
  const visit = (id, seen) => {
    if (!removed.has(id)) {
      if (!out.includes(id)) out.push(id);
      return;
    }
    if (seen.has(id)) return;
    seen.add(id);
    for (const earlier of removed.get(id)) visit(earlier, seen);
  };
  for (const id of after) visit(id, new Set());
  return out;
}

/**
 * The approval steps of a plan, each with what it waited for: its own `after`,
 * else the step listed before it (the first approval follows the start).
 *
 * @param {Object[]} steps
 * @returns {Map<string, string[]>}
 */
function approvalsOf(steps) {
  const removed = new Map();
  steps.forEach((step, index) => {
    if (step.kind !== 'ask-person' || !isPlanApprovalStepId(step.id)) return;
    const before = index > 0 ? [steps[index - 1].id] : [];
    removed.set(step.id, Array.isArray(step.after) && step.after.length ? step.after : before);
  });
  return removed;
}

/**
 * A plan step as a workflow step: `after` rewired past the approvals, and for
 * an agent step no prompt of the agent and the web search engine in place of
 * the plan's web search.
 *
 * @returns {{step: Object}|{error: string}}
 */
function workflowStepOf(step, removed, engine) {
  const copy = structuredClone(step);
  if (Array.isArray(copy.after)) {
    const after = rewired(copy.after, removed);
    if (after.length) copy.after = after;
    else delete copy.after;
  }
  if (copy.kind !== 'agent-step') return { step: copy };
  delete copy.system;
  if (!copy.tools?.includes(WEB_SEARCH_STEP_TOOL)) return { step: copy };
  if (!engine) {
    return {
      error: `Step "${copy.id}" searches the web, and no web search engine of this installation is available to you`
    };
  }
  copy.tools = [
    ...new Set(copy.tools.map(tool => (tool === WEB_SEARCH_STEP_TOOL ? engine : tool)))
  ];
  return { step: copy };
}

/**
 * The workflow of a finished plan.
 *
 * @param {Object} definition - The run's current definition (`record.definition`).
 * @param {Object} params
 * @param {string} [params.name] - The name the person gave; else the plan's own.
 * @param {string|null} [params.engine] - The installation id of the web search engine a
 *   step names in place of the plan's web search: the one the plan's own search
 *   took for this person (`resolveWebSearchEngine('auto', { user, tools })`).
 * @returns {{workflow: Object}|{error: string}}
 */
export function workflowOfPlan(definition, { name = '', engine = null } = {}) {
  const steps = Array.isArray(definition?.steps) ? definition.steps : [];
  const removed = approvalsOf(steps);
  const kept = [];
  for (const step of steps) {
    if (removed.has(step.id)) continue;
    const converted = workflowStepOf(step, removed, engine);
    if (converted.error) return { error: converted.error };
    kept.push(converted.step);
  }
  const own = typeof definition?.name === 'string' ? definition.name : '';
  const title = (String(name || '').trim() || own || 'Plan').slice(0, MAX_SAVED_NAME_CHARS);
  return {
    workflow: {
      name: { en: title },
      description: {},
      ...(definition?.config ? { config: structuredClone(definition.config) } : {}),
      steps: kept,
      ...(definition?.results ? { results: structuredClone(definition.results) } : {})
    }
  };
}
