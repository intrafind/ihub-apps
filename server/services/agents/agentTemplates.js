// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The agent templates an admin installed from the marketplace, as one person
 * can use them (`GET /api/agents/templates`): the texts in their language, and
 * the connected systems bound to the installations their groups allow.
 *
 * A system the person cannot use is left out of the agent and named in
 * `missingIntegrations`, so the form can say what the agent lacks.
 *
 * @module services/agents/agentTemplates
 */
import configCache from '../../configCache.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import { agentTemplateSchema } from '../../validators/agentTemplateSchema.js';
import { listUserIntegrations } from '../integrations/userIntegrations.js';
import { PLANNED_MODE_FEATURE } from './planToolIds.js';

/** A localized text in `language`, its base language or English. */
const textIn = (value, language) =>
  value[language] || value[String(language).split('-')[0]] || value.en;

/**
 * The person's installation of a definition with the actions of it that the
 * template names and that exist here. With several installations, the one that
 * offers the most of them. Null when none offers any.
 */
function bindingFor({ definition, actions }, integrations) {
  let best = null;
  for (const entry of integrations) {
    if (entry.definition !== definition) continue;
    const offered = new Set((entry.actions || []).map(action => action.name));
    const usable = actions.filter(name => offered.has(name));
    if (usable.length > (best?.actions.length || 0)) best = { id: entry.id, actions: usable };
  }
  return best;
}

/**
 * @param {Object} params
 * @param {Object} params.user - who asks
 * @param {string} [params.language='en']
 * @param {Object} [deps] - for tests
 * @returns {Promise<Array<Object>>}
 */
export async function listAgentTemplates({ user, language = 'en' }, deps = {}) {
  const {
    templates = configCache.getAgentTemplates().data,
    features = configCache.getFeatures?.() || {},
    integrationsOf = listUserIntegrations
  } = deps;
  // The loader skips a file that fails its schema; checked again for what a caller passes in.
  const valid = (templates || [])
    .map(template => agentTemplateSchema.safeParse(template))
    .filter(result => result.success && result.data.enabled)
    .map(result => result.data)
    .filter(
      template => template.mode !== 'planned' || isFeatureEnabled(PLANNED_MODE_FEATURE, features)
    );
  const integrations = valid.some(template => template.tools.integrations.length > 0)
    ? await integrationsOf({ user, language })
    : [];
  return valid.map(template => {
    const { webSearch, upload, integrations: wanted } = template.tools;
    const bound = wanted.map(entry => ({ entry, binding: bindingFor(entry, integrations) }));
    return {
      id: template.id,
      icon: template.icon || 'cpu-chip',
      name: textIn(template.name, language),
      description: textIn(template.description, language),
      goal: textIn(template.goal, language),
      instructions: textIn(template.instructions, language),
      mode: template.mode,
      ...(template.planApproval ? { planApproval: template.planApproval } : {}),
      tools: {
        webSearch,
        upload,
        integrations: bound.filter(({ binding }) => binding).map(({ binding }) => binding)
      },
      missingIntegrations: bound.filter(({ binding }) => !binding).map(({ entry }) => entry.name)
    };
  });
}
