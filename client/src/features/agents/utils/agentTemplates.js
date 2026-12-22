// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Agents a person can start from instead of an empty form (feature `agents`).
 * A template only fills the form: the agent is the person's own as soon as it
 * is saved, and a later change of a template changes no agent.
 *
 * The texts are translations (`agents.templates.<id>.*`), so the agent is
 * written in the language of the person who creates it.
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
 * The form a template fills, its texts in the person's language.
 *
 * @param {Object} template - an entry of {@link AGENT_TEMPLATES}
 * @param {Object} empty - the empty form
 * @param {(key: string) => string} t
 * @returns {Object}
 */
export function formOfTemplate(template, empty, t) {
  const key = field => `agents.templates.${template.id}.${field}`;
  return {
    ...empty,
    ...template.form,
    planApproval: { ...template.form.planApproval },
    name: t(key('name')),
    goal: t(key('goal')),
    description: t(key('description')),
    instructions: t(key('instructions'))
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
