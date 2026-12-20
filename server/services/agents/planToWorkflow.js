// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A finished plan of a planned agent's run as a personal workflow: the steps
 * the run ran, in their order, with the plan's done criteria as its Check
 * step. What only the run needed goes: the approvals of the plan (a person
 * runs their own workflow), the agent's own prompt (the workflow is shared on
 * its own, without the agent), and the platform's web search becomes the
 * first web search engine of the installation, as a workflow step names one.
 */

import { isWebSearchEngine } from '../search/webSearchEngines.js';
import { isPlanApprovalStepId, WEB_SEARCH_STEP_TOOL } from './planMode.js';

/** The most characters of a workflow name. */
export const MAX_SAVED_NAME_CHARS = 120;

/**
 * The installation id a step names for web search: the first enabled web
 * search engine, or null when the installation has none.
 *
 * @param {{installations?: Array<{id: string, definition?: string, enabled?: boolean}>}} catalog
 * @returns {string|null}
 */
export function webSearchEngineOf(catalog) {
  const engine = (catalog?.installations || []).find(
    instance => instance.enabled !== false && isWebSearchEngine(instance)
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
 * The workflow of a finished plan.
 *
 * @param {Object} definition - The run's current definition (`record.definition`).
 * @param {Object} params
 * @param {string} [params.name] - The name the person gave; else the plan's own.
 * @param {Object} [params.catalog] - The installations (`userWorkflowCatalog()`).
 * @returns {{workflow: Object}|{error: string}}
 */
export function workflowOfPlan(definition, { name = '', catalog = null } = {}) {
  const steps = Array.isArray(definition?.steps) ? definition.steps : [];
  // Each approval left out, with what it waited for: its own `after`, else the
  // step listed before it (the first approval follows the start).
  const removed = new Map();
  steps.forEach((step, index) => {
    if (step.kind !== 'ask-person' || !isPlanApprovalStepId(step.id)) return;
    const before = index > 0 ? [steps[index - 1].id] : [];
    removed.set(step.id, Array.isArray(step.after) && step.after.length ? step.after : before);
  });
  const engine = webSearchEngineOf(catalog);
  const kept = [];
  for (const step of steps) {
    if (removed.has(step.id)) continue;
    const copy = structuredClone(step);
    if (Array.isArray(copy.after)) {
      const after = rewired(copy.after, removed);
      if (after.length) copy.after = after;
      else delete copy.after;
    }
    if (copy.kind === 'agent-step') {
      delete copy.system;
      if (copy.tools?.includes(WEB_SEARCH_STEP_TOOL)) {
        if (!engine) {
          return {
            error: `Step "${copy.id}" searches the web, and this installation has no web search engine for workflows`
          };
        }
        copy.tools = [
          ...new Set(copy.tools.map(tool => (tool === WEB_SEARCH_STEP_TOOL ? engine : tool)))
        ];
      }
    }
    kept.push(copy);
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
