// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the steps of a personal workflow may use — the rule of four of
 * personal apps (`services/userApps/ceiling.js`): a capability is used only
 * when
 *
 *  1. a step asks for it,
 *  2. this installation allows it for personal workflows
 *     (`platform.userWorkflows.capabilities`),
 *  3. the owner may use it, and
 *  4. the person the check is made for may use it: the person saving at a
 *     save, the person starting at a run start.
 *
 * The capabilities are a step's model, the integration actions an Agent step
 * or an Action step names, and web search (an Agent step that names a web
 * search engine). Some things a personal workflow never holds, whoever saves
 * or runs it ({@link structuralProblems}): iHub's own tools, an Action that
 * is not an integration action (a free URL or a built-in), and an Agent step
 * that names an integration without naming its actions.
 *
 * The check runs at every save and again at every run start: rights change
 * after a save. A run whose check fails does not start.
 *
 * Pure apart from {@link userWorkflowCatalog}, which reads the config cache.
 *
 * @module services/userWorkflows/userWorkflowCapabilities
 */
import configCache from '../../configCache.js';
import { canUserAccessResource } from '../../utils/authorization.js';
import { mayUseIntegration } from '../integrations/integrationAccess.js';
import { isWebSearchEngine } from '../search/webSearchEngines.js';
import { FORBIDDEN_INSTALLATION_ID, allowedInstallationActions } from './userWorkflowSettings.js';

/** Why a capability was withheld. */
export const CAPABILITY_REASONS = Object.freeze({
  offOnInstallation: 'offOnInstallation',
  ownerMayNot: 'ownerMayNot',
  youMayNot: 'youMayNot',
  ownerInactive: 'ownerInactive',
  ownerStale: 'ownerStale'
});

/** Step kinds that call a model and may name one. */
const MODEL_STEP_KINDS = Object.freeze(['agent-step', 'find-documents', 'extract', 'check']);

const REASON_TEXT = Object.freeze({
  offOnInstallation: 'is not allowed for personal workflows on this installation',
  ownerMayNot: 'is not available to the owner of the workflow',
  youMayNot: 'is not available to you',
  ownerInactive: 'cannot be used: the owner of the workflow is no longer active',
  ownerStale: 'cannot be used until the owner of the workflow signs in again'
});

function stepsOf(definition) {
  return Array.isArray(definition?.steps) ? definition.steps : [];
}

function sameId(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
}

/** `jira:search` or `jira.search` → `{ installation: 'jira', action: 'search' }`. */
function splitActionId(value) {
  const text = String(value || '');
  const match = /^([^:.]+)[:.](.+)$/.exec(text);
  return match ? { installation: match[1], action: match[2] } : { installation: text, action: '' };
}

function installationOf(catalog, id) {
  return (catalog?.installations || []).find(entry => entry.id === id) || null;
}

/** Why one tool of an Agent step can never be in a personal workflow, or null. */
function toolProblem(tool, catalog) {
  const { installation, action } = splitActionId(tool);
  if (installation === FORBIDDEN_INSTALLATION_ID) {
    return "iHub's own tools are not available in personal workflows";
  }
  if (action) return null;
  const instance = installationOf(catalog, installation);
  if (!instance) return `"${installation}" is not a connected system`;
  if (isWebSearchEngine(instance)) return null;
  return `name the actions of "${installation}" the step may use, such as ${installation}:search`;
}

/** Whether an Action step names an action of a connected system. */
function isIntegrationAction(actionId, catalog) {
  const { installation, action } = splitActionId(actionId);
  const instance = installationOf(catalog, installation);
  return (
    Boolean(action) &&
    Boolean(instance) &&
    installation !== FORBIDDEN_INSTALLATION_ID &&
    !isWebSearchEngine(instance)
  );
}

/** The problems of one step that no owner or runner can fix. */
function stepProblems(step, catalog) {
  const problems = [];
  if (step?.kind === 'agent-step') {
    for (const tool of step.tools || []) {
      const message = toolProblem(tool, catalog);
      if (message)
        problems.push({
          stepId: step.id,
          field: 'tools',
          message: `Step "${step.id}": ${message}`
        });
    }
  }
  if (step?.kind === 'action' && !isIntegrationAction(step.action, catalog)) {
    problems.push({
      stepId: step.id,
      field: 'action',
      message: `Step "${step.id}": a personal workflow can only call an action of a connected system`
    });
  }
  return problems;
}

/**
 * Problems no owner or runner can fix: what a personal workflow may never
 * hold. Each is `{ stepId, field, message }`; the save answers 400.
 *
 * @param {Object} definition - `{ steps, ... }` of the workflow.
 * @param {{installations: Array<{id: string, definition?: string}>}} catalog
 * @returns {Array<{stepId: string, field: string, message: string}>}
 */
export function structuralProblems(definition, catalog) {
  return stepsOf(definition).flatMap(step => stepProblems(step, catalog));
}

/** The action ids a step names: an Agent step's tools, an Action step's action. */
function actionIdsOf(step) {
  if (step?.kind === 'agent-step') return step.tools || [];
  if (step?.kind === 'action' && step.action) return [step.action];
  return [];
}

/** The capability one action id asks for, or null for one that asks for nothing checkable. */
function capabilityOfAction(entry, catalog) {
  const { installation, action } = splitActionId(entry);
  const instance = installationOf(catalog, installation);
  if (instance && isWebSearchEngine(instance)) {
    return { key: `webSearch:${installation}`, kind: 'webSearch', installation };
  }
  if (!action) return null;
  return {
    key: `integration:${installation}:${action}`,
    kind: 'integration',
    installation,
    action
  };
}

/** The capabilities the steps ask for, each once, with the steps that ask. */
function requestedCapabilities(definition, catalog) {
  const wanted = new Map();
  const add = (capability, stepId) => {
    const { key, ...entry } = capability;
    if (!wanted.has(key)) wanted.set(key, { ...entry, key, steps: [] });
    const steps = wanted.get(key).steps;
    if (!steps.includes(stepId)) steps.push(stepId);
  };
  for (const step of stepsOf(definition)) {
    if (MODEL_STEP_KINDS.includes(step?.kind) && typeof step.model === 'string' && step.model) {
      add({ key: `model:${step.model.toLowerCase()}`, kind: 'model', id: step.model }, step.id);
    }
    for (const entry of actionIdsOf(step)) {
      const capability = capabilityOfAction(entry, catalog);
      if (capability) add(capability, step.id);
    }
  }
  return [...wanted.values()];
}

function decide({ installation, ownerState, owner, runner }) {
  if (!installation) return CAPABILITY_REASONS.offOnInstallation;
  if (ownerState) return ownerState;
  if (!owner) return CAPABILITY_REASONS.ownerMayNot;
  if (!runner) return CAPABILITY_REASONS.youMayNot;
  return null;
}

function nameOf(capability) {
  if (capability.kind === 'model') return `The model "${capability.id}"`;
  if (capability.kind === 'webSearch') return `Web search ("${capability.installation}")`;
  return `The action "${capability.installation}:${capability.action}"`;
}

/**
 * Every capability the steps ask for that is withheld, decided for one owner
 * and one person (saver or runner).
 *
 * @param {Object} definition - `{ steps, ... }` of the workflow.
 * @param {Object} params
 * @param {Object|null} params.owner - The owner's principal; null when inactive.
 * @param {boolean} [params.ownerStale] - The owner's stored groups are too old to trust.
 * @param {Object} params.runner - The person the check is made for.
 * @param {ReturnType<typeof import('./userWorkflowSettings.js').userWorkflowSettings>} params.settings
 * @param {Awaited<ReturnType<typeof userWorkflowCatalog>>} params.catalog
 * @returns {Array<{capability: string, kind: string, reason: string, steps: string[],
 *   message: string}>} Empty when everything asked for is granted.
 *
 * @example
 * deniedCapabilities(definition, { owner, runner: req.user, settings, catalog });
 * // → [{ capability: 'integration:jira:create_issue', reason: 'youMayNot', steps: ['file'], … }]
 */
export function deniedCapabilities(
  definition,
  { owner, ownerStale = false, runner, settings, catalog }
) {
  let ownerState = null;
  if (!owner) ownerState = CAPABILITY_REASONS.ownerInactive;
  else if (ownerStale) ownerState = CAPABILITY_REASONS.ownerStale;
  const denied = [];
  for (const capability of requestedCapabilities(definition, catalog)) {
    const reason = decide({
      ...sidesOf(capability, { owner, runner, settings, catalog }),
      ownerState
    });
    if (!reason) continue;
    const steps = capability.steps.map(id => `"${id}"`).join(', ');
    denied.push({
      capability: capability.kind === 'model' ? `model:${capability.id}` : capability.key,
      kind: capability.kind,
      reason,
      steps: capability.steps,
      message: `${nameOf(capability)} ${REASON_TEXT[reason]} (step ${steps})`
    });
  }
  return denied;
}

/** Whether the installation offers one capability, and whether the owner and the runner may use it. */
function sidesOf(capability, { owner, runner, settings, catalog }) {
  const allowed = settings?.capabilities || {};
  if (capability.kind === 'model') {
    const entry = (catalog?.models || []).find(model => sameId(model.id, capability.id));
    const usable =
      Boolean(entry) && entry.enabled !== false && (entry.modelType || 'chat') === 'chat';
    return {
      installation: allowed.modelChoice === true && usable,
      owner: canUserAccessResource(owner, 'models', capability.id),
      runner: canUserAccessResource(runner, 'models', capability.id)
    };
  }
  const instance = installationOf(catalog, capability.installation);
  const offered =
    capability.kind === 'webSearch'
      ? allowed.webSearch === true
      : (allowedInstallationActions(settings, capability.installation) || []).includes(
          capability.action
        );
  return {
    installation: Boolean(instance) && instance.enabled !== false && offered,
    owner: Boolean(owner) && mayUseIntegration(instance, owner),
    runner: mayUseIntegration(instance, runner)
  };
}

/**
 * What the check needs to know about this installation's models and
 * integrations. Every model and installation, disabled ones included: a
 * disabled one is withheld by the check, not left out.
 *
 * @returns {{models: Array<{id: string, enabled: boolean, modelType: string}>,
 *   installations: Array<{id: string, definition: string, enabled: boolean}>}}
 */
export function userWorkflowCatalog() {
  return {
    models: (configCache.getModels(true)?.data || []).map(model => ({
      id: model.id,
      enabled: model.enabled !== false,
      modelType: model.modelType || 'chat'
    })),
    installations: (configCache.getIntegrations()?.data?.installed || []).map(instance => ({
      id: instance.id,
      definition: instance.definition,
      enabled: instance.enabled !== false
    }))
  };
}

/**
 * The actions a person may name in an Action step, or among the tools of an
 * Agent step, of a personal workflow: those of enabled installations that this installation allows for personal
 * workflows and the person's groups grant.
 *
 * @param {Object[]} tools - From `loadTools`.
 * @param {Object} params
 * @param {Object} params.user
 * @param {ReturnType<typeof import('./userWorkflowSettings.js').userWorkflowSettings>} params.settings
 * @param {ReturnType<typeof userWorkflowCatalog>} params.catalog
 * @returns {Object[]} The tools of those actions.
 */
export function actionToolsFor(tools, { user, settings, catalog }) {
  return (tools || []).filter(tool => {
    const { instanceId: installation, action } = tool?._integration || {};
    if (!isIntegrationAction(`${installation}:${action}`, catalog)) return false;
    const sides = sidesOf(
      { kind: 'integration', installation, action },
      { owner: user, runner: user, settings, catalog }
    );
    return sides.installation && sides.runner;
  });
}

/**
 * The web search engines a person may name among the tools of an Agent step of
 * a personal workflow: those with a loaded action, and none unless this
 * installation allows web search there.
 *
 * @param {Object[]} tools - From `loadTools`, for the engines' names.
 * @param {Parameters<typeof actionToolsFor>[1]} params
 * @returns {Array<{id: string, name: string}>} Each `id` is the entry a step stores.
 */
export function webSearchEnginesFor(tools, { user, settings, catalog }) {
  const labels = new Map(
    (tools || [])
      .filter(tool => tool?._integration)
      .map(({ _integration: { instanceId, instanceLabel } }) => [instanceId, instanceLabel])
  );
  return (catalog?.installations || [])
    .filter(instance => labels.has(instance.id) && isWebSearchEngine(instance))
    .filter(({ id }) => {
      const sides = sidesOf(
        { kind: 'webSearch', installation: id },
        { owner: user, runner: user, settings, catalog }
      );
      return sides.installation && sides.runner;
    })
    .map(({ id }) => ({ id, name: labels.get(id) || id }));
}
