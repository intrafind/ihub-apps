// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a workflow built in a conversation may use besides the model and the
 * document search: web search, the actions of connected systems and skills.
 * Only what is set up here and what this person may use is named to the model,
 * and only that is taken from its answer.
 *
 * @module services/userWorkflows/draftCapabilities
 */
import configCache from '../../configCache.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import { isInteractiveTool } from '../../utils/toolSelection.js';
import { filterIntegrationToolsForUser, loadTools } from '../tools/catalog.js';
import { resolveWebSearchEngine } from '../tools/webSearchResolver.js';
import { AUTO_ENGINE, isWebSearchEngine } from '../search/webSearchEngines.js';
import {
  actionToolsFor,
  userWorkflowCatalog,
  webSearchEnginesFor
} from './userWorkflowCapabilities.js';
import { INPUT_NAME, clean, localText } from './draftText.js';

/** The entry of an Agent step's `tools` for the platform's web search, and the model's word for any. */
export const WEB_SEARCH = 'web-search';

/** Nothing set up: the model is told so. */
export const NO_CAPABILITIES = Object.freeze({
  webSearch: null,
  webSearchIds: Object.freeze([]),
  actions: Object.freeze([]),
  skills: Object.freeze([])
});

const DESCRIPTION_MAX = 200;
const OPTION_MAX = 200;
const OPTIONS_SHOWN_MAX = 30;

/** Whether a text of a schema can be told as it is: on one line, and short. */
const isPlain = (text, max) => typeof text === 'string' && text !== '' && clean(text, max) === text;

/**
 * One input of an action, as the model is told it. The schema may come from
 * another server, and each text of it goes into the prompt: none breaks its line.
 */
function inputOf(name, property, required, language) {
  const type = Array.isArray(property?.type)
    ? property.type.find(entry => entry !== 'null')
    : property?.type;
  return {
    name,
    type: isPlain(type, 20) ? type : 'text',
    required: required.has(name),
    description: clean(localText(property?.description, language), DESCRIPTION_MAX),
    ...(Array.isArray(property?.enum)
      ? {
          options: property.enum
            .filter(entry => isPlain(entry, OPTION_MAX))
            .slice(0, OPTIONS_SHOWN_MAX)
        }
      : {})
  };
}

/** An action of a connected system: its id as a step stores it, its words and its inputs. */
function actionOf(tool, language) {
  const { instanceId, action } = tool._integration;
  const { properties, required } = tool.parameters || {};
  const needed = new Set(Array.isArray(required) ? required : []);
  return {
    id: `${instanceId}:${action}`,
    name: clean(localText(tool.name, language), DESCRIPTION_MAX),
    description: clean(localText(tool.description, language), DESCRIPTION_MAX),
    // Without a schema any input is taken: nothing says which there are.
    inputs:
      properties && typeof properties === 'object'
        ? Object.entries(properties)
            .filter(([name]) => INPUT_NAME.test(name))
            .map(([name, property]) => inputOf(name, property, needed, language))
        : null
  };
}

/** The actions of these tools, without one whose name would break its line in the prompt. */
const actionsOf = (tools, language) =>
  tools.map(tool => actionOf(tool, language)).filter(({ id }) => isPlain(id, 200));

/** The skills this person may use, when skills are on. */
async function skillsOf(user, language) {
  if (!isFeatureEnabled('skills', configCache.getFeatures() || {})) return [];
  const { data } = await configCache.getSkillsForUser(user);
  return (data || []).map(skill => ({
    name: skill.name,
    description: clean(localText(skill.description, language), DESCRIPTION_MAX)
  }));
}

/**
 * What a draft for this person may use.
 *
 * @param {Object} params
 * @param {Object} params.user
 * @param {string} params.language
 * @param {Object|null} [params.settings=null] - The settings of personal workflows, which limit
 *   what one may use; null for a workflow an admin edits.
 * @param {(language: string) => Promise<Object[]>} [params.load] - Loads the tools.
 * @returns {Promise<{webSearch: string|null, webSearchIds: string[], actions: Object[],
 *   skills: Object[]}>} `webSearch`: the entry a step stores; `webSearchIds`: every entry that
 *   means web search.
 */
export async function draftCapabilitiesFor({ user, language, settings = null, load = loadTools }) {
  const [tools, skills] = await Promise.all([load(language), skillsOf(user, language)]);
  const usable = (tools || []).filter(tool => tool?._integration && !isInteractiveTool(tool));
  const catalog = userWorkflowCatalog();
  if (settings) {
    const who = { user, settings, catalog };
    const engines = webSearchEnginesFor(tools, who).map(({ id }) => id);
    return {
      webSearch: engines[0] ?? null,
      webSearchIds: engines,
      actions: actionsOf(actionToolsFor(usable, who), language),
      skills
    };
  }
  const engines = new Set(
    catalog.installations.filter(instance => isWebSearchEngine(instance)).map(({ id }) => id)
  );
  // A step runs as the person: an installation their groups do not grant would be refused.
  const granted = await filterIntegrationToolsForUser(usable, user);
  return {
    webSearch: resolveWebSearchEngine(AUTO_ENGINE, { user, tools }) ? WEB_SEARCH : null,
    webSearchIds: [WEB_SEARCH],
    actions: actionsOf(
      granted.filter(tool => !engines.has(tool._integration.instanceId)),
      language
    ),
    skills
  };
}
