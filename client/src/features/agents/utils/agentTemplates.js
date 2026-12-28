// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Agents a person can start from instead of an empty form (feature `agents`).
 * A template only fills the form: the agent is the person's own as soon as it
 * is saved, and a later change of a template changes no agent.
 *
 * The texts of a built-in template are translations (`agents.templates.<id>.*`),
 * so the agent is written in the language of the person who creates it. A
 * template an administrator installed from the marketplace brings its own
 * `texts`, already in that language (`GET /api/agents/templates`).
 */

/** The planning assistant: a planned agent for tasks of several steps. */
export const PLANNING_ASSISTANT = 'planning-assistant';

/** The query parameter of `/agents/new` that names a template. */
export const TEMPLATE_PARAM = 'template';

/**
 * The templates, in the order they are offered. `feature` is the feature a
 * template needs; one whose feature is off is not offered.
 */
export const AGENT_TEMPLATES = Object.freeze([
  Object.freeze({
    id: PLANNING_ASSISTANT,
    feature: 'agentPlannedMode',
    icon: 'clipboard',
    form: Object.freeze({
      mode: 'planned',
      webSearch: true,
      upload: true,
      planApproval: Object.freeze({ required: false, coversLaterChanges: true })
    })
  })
]);

/**
 * The templates offered with the given features on.
 *
 * @param {(feature: string) => boolean} isEnabled
 * @returns {ReadonlyArray<Object>}
 */
export function offeredTemplates(isEnabled) {
  return AGENT_TEMPLATES.filter(template => !template.feature || isEnabled(template.feature));
}

/**
 * A template from the marketplace, in the shape of a built-in one.
 *
 * @param {Object} item - an item of `GET /api/agents/templates`
 * @returns {Object} with `texts`, and `missing`: the connected systems the
 *   agent is made for that the person cannot use
 */
export function installedTemplate(item) {
  const { id, icon, mode, planApproval, tools = {} } = item;
  return {
    id,
    icon,
    texts: {
      name: item.name,
      goal: item.goal,
      description: item.description,
      instructions: item.instructions
    },
    missing: item.missingIntegrations || [],
    form: {
      mode,
      webSearch: tools.webSearch === true,
      upload: tools.upload === true,
      integrations: tools.integrations || [],
      ...(planApproval ? { planApproval } : {})
    }
  };
}

/**
 * One text of a template in the person's language.
 *
 * @param {Object} template
 * @param {'name'|'goal'|'description'|'instructions'} field
 * @param {(key: string) => string} t
 * @returns {string}
 */
export const templateText = (template, field, t) =>
  template.texts ? template.texts[field] || '' : t(`agents.templates.${template.id}.${field}`);

/**
 * The form a template fills, its texts in the person's language.
 *
 * @param {Object} template - an entry of {@link AGENT_TEMPLATES}, or an {@link installedTemplate}
 * @param {Object} empty - the empty form
 * @param {(key: string) => string} t
 * @returns {Object}
 */
export function formOfTemplate(template, empty, t) {
  return {
    ...empty,
    ...template.form,
    planApproval: { ...empty.planApproval, ...template.form.planApproval },
    name: templateText(template, 'name', t),
    goal: templateText(template, 'goal', t),
    description: templateText(template, 'description', t),
    instructions: templateText(template, 'instructions', t)
  };
}

/**
 * The address of the form for a new agent filled from a template.
 *
 * @param {string} templateId
 * @returns {string}
 */
export const newAgentFromTemplatePath = templateId =>
  `/agents/new?${new URLSearchParams({ [TEMPLATE_PARAM]: templateId })}`;
