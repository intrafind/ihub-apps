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

import { mayUseIntegration } from '../integrations/integrationAccess.js';
import { isWebSearchEngine, sortWebSearchEngines } from '../search/webSearchEngines.js';
import { isPlanApprovalStepId, WEB_SEARCH_STEP_TOOL } from './planMode.js';

/** The most characters of a workflow name. */
export const MAX_SAVED_NAME_CHARS = 120;

/**
 * The installation id a step names for web search: the engine the plan's web
 * search took (`provider: auto`), the first enabled engine the person may use
 * in the order of {@link sortWebSearchEngines}; null when there is none.
 *
 * @param {{installations?: Array<{id: string, definition?: string, enabled?: boolean}>}} catalog
 * @param {Object} [user] - The person who saves the plan; without one, any engine.
 * @returns {string|null}
 */
export function webSearchEngineOf(catalog, user = null) {
  const engines = (catalog?.installations || []).filter(
    instance => instance.enabled !== false && isWebSearchEngine(instance)
  );
  const engine = sortWebSearchEngines(engines).find(
    instance => !user || mayUseIntegration(instance, user)
  );
  return engine?.id ?? null;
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
 * @param {Object} [params.catalog] - The installations (`userWorkflowCatalog()`).
 * @param {Object} [params.user] - The person who saves it: web search becomes an engine they may use.
 * @returns {{workflow: Object}|{error: string}}
 */
export function workflowOfPlan(definition, { name = '', catalog = null, user = null } = {}) {
  const steps = Array.isArray(definition?.steps) ? definition.steps : [];
  const removed = approvalsOf(steps);
  const engine = webSearchEngineOf(catalog, user);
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
