// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which workflows still use the old node types, and what points at them.
 *
 * A workflow file is in one of three formats:
 *
 * - `steps`: a `schemaVersion: 2` file. It runs on the new engine.
 * - `legacy`: a file of nodes and edges. The engine it ran on was removed, so
 *   it no longer starts. The file stays where it is until an admin acts.
 * - `broken`: a file this server cannot run at all (not an object, an unknown
 *   format version, steps mixed with nodes). It is listed so an admin can fix
 *   or delete it.
 *
 * The inventory lists every legacy and broken file with what an admin needs to
 * replace it: its id and name, where it came from (shipped with iHub,
 * installed from the marketplace, or built on this installation), the old node
 * types it uses, and what starts it or points at it (schedules, webhooks, the
 * chat tool, apps that list it). It is admin information only: nothing here
 * changes a file or stops a run.
 *
 * Pure: the caller reads the files, the apps and the manifests.
 *
 * @module services/workflow/legacyInventory
 */

import { workflowFormatProblem } from '../../validators/workflowConfigSchema.js';

/** The format version of a steps workflow (as `v2/engine.js` reads it). */
const STEPS_SCHEMA_VERSION = 2;

/** Whether a definition is a steps workflow. */
function isV2Workflow(workflow) {
  return workflow?.schemaVersion === STEPS_SCHEMA_VERSION;
}

/** The formats a workflow file can be in. */
export const WORKFLOW_FORMATS = Object.freeze({
  STEPS: 'steps',
  LEGACY: 'legacy',
  BROKEN: 'broken'
});

/** Where a workflow file came from. */
export const WORKFLOW_ORIGINS = Object.freeze({
  DEFAULT: 'default',
  MARKETPLACE: 'marketplace',
  CUSTOM: 'custom'
});

/**
 * The format of one workflow file.
 *
 * @param {unknown} data - The parsed file.
 * @returns {'steps'|'legacy'|'broken'}
 */
export function workflowFormatOf(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return WORKFLOW_FORMATS.BROKEN;
  if (workflowFormatProblem(data)) return WORKFLOW_FORMATS.BROKEN;
  if (isV2Workflow(data)) return WORKFLOW_FORMATS.STEPS;
  return WORKFLOW_FORMATS.LEGACY;
}

/**
 * Whether a workflow is written for the removed engine.
 *
 * @param {unknown} data
 * @returns {boolean}
 */
export function isLegacyWorkflow(data) {
  return workflowFormatOf(data) === WORKFLOW_FORMATS.LEGACY;
}

/**
 * Whether a workflow can be offered and started: switched on, and in the
 * format this server runs. A legacy file counts as switched off everywhere a
 * workflow is offered, scheduled or started.
 *
 * @param {unknown} data
 * @returns {boolean}
 */
export function isRunnableWorkflow(data) {
  return data?.enabled !== false && workflowFormatOf(data) === WORKFLOW_FORMATS.STEPS;
}

/**
 * The workflows of a list, each with the label the admin pages show:
 * `legacy: true` for one written for the removed engine. A copy: the definitions
 * are not changed.
 *
 * @param {Object[]} workflows
 * @returns {Object[]}
 */
export function withLegacyLabel(workflows) {
  return (Array.isArray(workflows) ? workflows : []).map(workflow => ({
    ...workflow,
    legacy: isLegacyWorkflow(workflow)
  }));
}

/**
 * Whether an execution ran on the old engine.
 *
 * An execution the new engine started names the definition it runs
 * (`engine: 'v2'` on the registry record, from the run's definition hash).
 * Without that mark, the execution is legacy unless its workflow is a steps
 * workflow now: a run whose workflow was deleted is counted as legacy, since
 * only the old engine ran runs without a definition hash.
 *
 * @param {Object} execution - Registry record.
 * @param {Map<string, Object>} workflowsById - Current definitions, by lower-case id.
 * @returns {boolean}
 */
export function isLegacyExecution(execution, workflowsById) {
  if (execution?.engine === 'v2') return false;
  const id = typeof execution?.workflowId === 'string' ? execution.workflowId.toLowerCase() : '';
  const workflow = workflowsById?.get(id);
  return !(workflow && isV2Workflow(workflow));
}

/**
 * The executions of a list, each with `legacy: true|false`. A copy.
 *
 * @param {Object[]} executions
 * @param {Object[]} workflows - Current definitions, disabled ones included.
 * @returns {Object[]}
 */
export function withLegacyRunLabel(executions, workflows) {
  const byId = new Map(
    (Array.isArray(workflows) ? workflows : [])
      .filter(w => typeof w?.id === 'string')
      .map(w => [w.id.toLowerCase(), w])
  );
  return (Array.isArray(executions) ? executions : []).map(execution => ({
    ...execution,
    legacy: isLegacyExecution(execution, byId)
  }));
}

/**
 * The old node types a legacy workflow uses, sorted, each once.
 *
 * @param {Object} workflow
 * @returns {string[]}
 */
export function legacyNodeTypesOf(workflow) {
  const nodes = Array.isArray(workflow?.nodes) ? workflow.nodes : [];
  return [
    ...new Set(nodes.map(node => node?.type).filter(type => typeof type === 'string' && type))
  ].sort((a, b) => a.localeCompare(b));
}

/** Unique, sorted strings of a list. */
function uniqueSorted(values) {
  return [...new Set(values.filter(value => typeof value === 'string' && value))].sort((a, b) =>
    a.localeCompare(b)
  );
}

/**
 * What a workflow does outside itself: the actions and tools it calls, the
 * places it searches, and the results it writes. Shown before an install, so
 * an admin sees what the workflow will reach. It lists names only; installing
 * a workflow never grants an integration, and an action of an integration that
 * is not installed fails when the step runs.
 *
 * @param {Object} workflow - A steps or a legacy workflow.
 * @returns {{ format: string, actions: string[], sources: string[], results: string[], nodeTypes: string[] }}
 */
export function workflowUsesOf(workflow) {
  const format = workflowFormatOf(workflow);
  if (format === WORKFLOW_FORMATS.STEPS) {
    const steps = workflow.steps.filter(step => step && typeof step === 'object');
    return {
      format,
      actions: uniqueSorted(
        steps.flatMap(step => {
          if (step.kind === 'action') return [step.action];
          if (step.kind === 'agent-step') return Array.isArray(step.tools) ? step.tools : [];
          return [];
        })
      ),
      sources: uniqueSorted(
        steps.filter(step => step.kind === 'find-documents').map(step => step.source)
      ),
      results: uniqueSorted(
        steps.filter(step => step.kind === 'write-result').map(step => step.name)
      ),
      nodeTypes: []
    };
  }
  if (format === WORKFLOW_FORMATS.LEGACY) {
    const nodes = (Array.isArray(workflow.nodes) ? workflow.nodes : []).filter(
      node => node && typeof node === 'object'
    );
    return {
      format,
      actions: uniqueSorted(
        nodes.flatMap(node => [
          ...(node.type === 'tool' ? [node.config?.toolId] : []),
          ...(Array.isArray(node.config?.tools) ? node.config.tools : [])
        ])
      ),
      sources: [],
      results: [],
      nodeTypes: legacyNodeTypesOf(workflow)
    };
  }
  return { format, actions: [], sources: [], results: [], nodeTypes: [] };
}

/** Whether an app lists `id` among `values`, case ignored. */
function listsId(values, id) {
  const needle = id.toLowerCase();
  return (Array.isArray(values) ? values : []).some(
    value => typeof value === 'string' && value.toLowerCase() === needle
  );
}

/**
 * What starts a workflow or points at it.
 *
 * - `schedules` / `webhooks`: its own triggers of that type.
 * - `chatTool`: it offers itself to chat apps as a tool (`chatIntegration`).
 * - `apps`: each app that lists it in `workflows`, with how it reaches the
 *   workflow: as a tool its model calls and by `@mention` while the workflow
 *   has chat integration on (`['tool', 'mention']`), else not at all
 *   (`['listed']`).
 *
 * @param {Object} workflow
 * @param {Object[]} apps - Every app, disabled ones included.
 * @returns {{ schedules: number, webhooks: number, chatTool: boolean, apps: Array<{ id: string, via: string[] }> }}
 */
export function referencesTo(workflow, apps) {
  const triggers = Array.isArray(workflow?.triggers) ? workflow.triggers : [];
  const id = typeof workflow?.id === 'string' ? workflow.id : '';
  const chatTool = workflow?.chatIntegration?.enabled === true;
  const pointing = [];
  if (id) {
    for (const app of Array.isArray(apps) ? apps : []) {
      if (typeof app?.id !== 'string') continue;
      // An app reaches a workflow only through `workflows`: its model gets the
      // workflow as a tool, and a person can @mention it, while the workflow
      // has chat integration on (appTools.js, mentionWorkflow.js).
      if (!listsId(app.workflows, id)) continue;
      pointing.push({ id: app.id, via: chatTool ? ['tool', 'mention'] : ['listed'] });
    }
  }
  pointing.sort((a, b) => a.id.localeCompare(b.id));
  return {
    schedules: triggers.filter(t => t?.type === 'schedule').length,
    webhooks: triggers.filter(t => t?.type === 'webhook').length,
    chatTool,
    apps: pointing
  };
}

/**
 * The inventory of the workflow files of an installation.
 *
 * @param {Object} params
 * @param {Array<{ key: string, data: unknown }>} params.entries - Every file of
 *   `contents/workflows/`, by file key, as the config store lists them.
 * @param {Object[]} [params.apps] - Every app, disabled ones included.
 * @param {Iterable<string>} [params.defaultIds] - Ids of the workflows iHub ships.
 * @param {Iterable<string>} [params.marketplaceIds] - Ids of the workflows installed
 *   from a marketplace.
 * @returns {{ items: Object[], totals: { steps: number, legacy: number, broken: number } }}
 */
export function buildLegacyInventory({ entries, apps = [], defaultIds = [], marketplaceIds = [] }) {
  const defaults = new Set([...defaultIds].map(id => String(id).toLowerCase()));
  const installed = new Set([...marketplaceIds].map(id => String(id).toLowerCase()));
  const totals = { steps: 0, legacy: 0, broken: 0 };
  const items = [];

  for (const entry of Array.isArray(entries) ? entries : []) {
    const data = entry?.data;
    const format = workflowFormatOf(data);
    totals[format] += 1;
    if (format === WORKFLOW_FORMATS.STEPS) continue;

    const object = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    const id = typeof object.id === 'string' && object.id ? object.id : null;
    const lowerId = (id || '').toLowerCase();
    const origin = installed.has(lowerId)
      ? WORKFLOW_ORIGINS.MARKETPLACE
      : defaults.has(lowerId)
        ? WORKFLOW_ORIGINS.DEFAULT
        : WORKFLOW_ORIGINS.CUSTOM;

    items.push({
      file: entry.key,
      id,
      name: object.name ?? null,
      format,
      origin,
      enabled: object.enabled !== false,
      nodeTypes: format === WORKFLOW_FORMATS.LEGACY ? legacyNodeTypesOf(object) : [],
      ...(format === WORKFLOW_FORMATS.BROKEN
        ? { problem: workflowFormatProblem(object) || 'The file does not hold a workflow' }
        : {}),
      references: referencesTo(object, apps)
    });
  }

  items.sort((a, b) =>
    a.format === b.format
      ? String(a.id ?? a.file).localeCompare(String(b.id ?? b.file))
      : a.format === WORKFLOW_FORMATS.BROKEN
        ? 1
        : -1
  );
  return { items, totals };
}
