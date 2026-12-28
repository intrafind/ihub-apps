// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a workflow needs from the installation, and whether the caller has it:
 * the card of a workflow says so before anybody starts a run that must fail.
 *
 * @module services/workflow/workflowRequirements
 */
import configCache from '../../configCache.js';
import { currentDefaultModelId } from '../../utils/authorization.js';
import { isIFinderConfigured } from '../integrations/ifinderConfig.js';
import { isWebSearchEngineConfigured } from '../search/websearchConfig.js';
import { isNativeWebSearchProvider, resolveWebSearchEngine } from '../tools/webSearchResolver.js';
import { WEB_SEARCH_TOOL } from '../run/assemble/fromStep.js';

/** The provider of a model of the configuration, or undefined. */
function providerOf(modelId) {
  const models = configCache.getModels()?.data || [];
  return models.find(model => model.id === (modelId || currentDefaultModelId()))?.provider;
}

/** Whether a step's web search works for the user: an engine they may use, or a model that searches itself. */
function webSearchWorks(step, user) {
  const engine = resolveWebSearchEngine(undefined, { user });
  if (engine && isWebSearchEngineConfigured(engine)) return true;
  return isNativeWebSearchProvider(providerOf(step.model));
}

/**
 * @param {Object} workflow - A version 2 workflow
 * @param {Object} [user] - The caller
 * @returns {Array<{kind: 'webSearch'|'ifinder', available: boolean}>} Empty when it needs nothing
 */
export function workflowRequirements(workflow, user) {
  const steps = Array.isArray(workflow?.steps) ? workflow.steps : [];
  const requirements = [];
  const searching = steps.filter(step => step?.tools?.includes?.(WEB_SEARCH_TOOL));
  if (searching.length > 0) {
    requirements.push({
      kind: 'webSearch',
      available: searching.every(step => webSearchWorks(step, user))
    });
  }
  if (steps.some(step => step?.kind === 'find-documents' && step.source === 'ifinder')) {
    requirements.push({ kind: 'ifinder', available: isIFinderConfigured() });
  }
  return requirements;
}
