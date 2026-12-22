// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { getLocalizedContent } from '../../../../utils/localizeContent';

/**
 * What a step form offers to pick from: the models, and the actions of the
 * installed integrations, in the notation a step stores (`jira` for a whole
 * integration, `jira:search` for one action).
 *
 * @module features/workflows/editor/steps/stepCatalog
 */

/** The entry of an Agent step's `tools` that gives it web search. */
export const WEB_SEARCH_TOOL = 'web-search';

/** The one action no integration provides (`docs/workflow-steps.md`). */
export const READ_NOTES_ACTION = 'memory.read-section';

/** Nothing loaded: a form shows what a step holds, and says nothing about it. */
export const EMPTY_STEP_CATALOG = Object.freeze({ models: null, tools: null });

/** An action's name without the integration's in front ("Jira: Search issues"). */
function actionName(name, integrationName) {
  const prefix = `${integrationName}: `;
  return name.startsWith(prefix) && name.length > prefix.length ? name.slice(prefix.length) : name;
}

const byName = (a, b) => a.name.localeCompare(b.name);

/**
 * The models as `[id, name]`, by name. Two models of one name also show their id.
 *
 * @param {Object[]|null} models
 * @param {string} language
 * @returns {Array<[string, string]>}
 */
export function modelOptions(models, language) {
  const entries = (models || []).map(model => ({
    id: model.id,
    name: getLocalizedContent(model.name, language) || model.id
  }));
  const count = new Map();
  for (const { name } of entries) count.set(name, (count.get(name) || 0) + 1);
  return entries
    .sort(byName)
    .map(({ id, name }) => [id, count.get(name) > 1 ? `${name} (${id})` : name]);
}

/**
 * The integrations of the tool catalog with their actions. A platform tool
 * belongs to no integration, and nobody can answer a tool that asks the person
 * (`interactive`) while a step runs: both are left out.
 *
 * @param {Object[]|null} tools - From `GET /api/admin/integrations/tools`.
 * @param {string} language
 * @returns {Array<{id: string, name: string, actions: Array<{value: string, name: string,
 *   description: string}>}>}
 */
export function integrationsOfCatalog(tools, language) {
  const integrations = new Map();
  for (const tool of tools || []) {
    const { instanceId, label, action } = tool.integration || {};
    if (!instanceId || !action || tool.interactive) continue;
    if (!integrations.has(instanceId)) {
      integrations.set(instanceId, {
        id: instanceId,
        name: getLocalizedContent(label, language) || instanceId,
        actions: []
      });
    }
    const integration = integrations.get(instanceId);
    integration.actions.push({
      value: `${instanceId}:${action}`,
      name: actionName(getLocalizedContent(tool.name, language) || action, integration.name),
      description: getLocalizedContent(tool.description, language) || ''
    });
  }
  const list = [...integrations.values()].sort(byName);
  for (const integration of list) integration.actions.sort(byName);
  return list;
}

/**
 * An action id with the colon the pickers use; `jira.search` is the same
 * action as `jira:search`. The built-in action keeps its dot.
 *
 * @param {string|undefined} action
 * @returns {string}
 */
export function normalizeActionId(action) {
  const text = String(action ?? '');
  if (text === READ_NOTES_ACTION) return text;
  return text.replace(/^([^:.]+)\./, '$1:');
}
