// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Ask a person step (#3774): the run asks the person it runs for a
 * question and waits for the answer. The step itself only says what to ask;
 * the engine raises the question as an interaction of the run (answered on
 * the run's page through the one answer endpoint), pauses the execution and
 * continues it with the answer, which becomes the step's output `{ answer }`.
 *
 * The question is a template: it sees only the step's `variables`, and a
 * value that holds `{{…}}` is shown as it is. The owner of the run answers,
 * unless the step names `approvers`: then the interaction carries them as its
 * approver groups, and only their members answer (from the approvals queue).
 *
 * With `answer: 'review'` the person gets a `draft` to approve: they may change
 * it first. The output is `{ answer, text }`: `approve` with the text as they
 * approved it, or `reject` with no text.
 *
 * @module services/workflow/v2/steps/AskPersonStep
 */
import { renderTemplate } from '../../../templating/renderTemplate.js';
import { valuesOf } from './AgentStep.js';

/** How the answer is given, as the interaction names its input. */
const INPUT_TYPES = Object.freeze({
  text: 'text',
  choice: 'single_select',
  confirm: 'confirm',
  review: 'review'
});

/** A label in the run's language: the text itself, or the entry of a language map. */
export function labelOf(label, language = 'en') {
  if (typeof label === 'string') return label;
  if (!label || typeof label !== 'object') return '';
  return label[language] ?? label.en ?? Object.values(label)[0] ?? '';
}

/**
 * What the person is asked: the interaction prompt of the step.
 *
 * @param {Object} step - The Ask a person step.
 * @param {import('../references.js').ReferenceScope} scope
 * @param {string} [language]
 * @returns {{message: string, inputType: string, draft?: string, options?: Array<{value: string, label: string, confirm?: boolean}>}}
 */
export function promptOf(step, scope, language = 'en') {
  const values = valuesOf(step.variables, scope);
  const message = renderTemplate(step.question, values, { opaqueValues: true });
  const answer = step.answer || 'text';
  return {
    message,
    inputType: INPUT_TYPES[answer] || 'text',
    ...(answer === 'review'
      ? { draft: renderTemplate(step.draft || '', values, { opaqueValues: true }) }
      : {}),
    ...(answer === 'choice'
      ? {
          options: (step.options || []).map(option => ({
            value: option.value,
            label: labelOf(option.label, language) || option.value,
            ...(option.confirm ? { confirm: true } : {})
          }))
        }
      : {})
  };
}

/**
 * @param {Object} params
 * @param {Object} params.step
 * @param {import('../references.js').ReferenceScope} params.scope
 * @param {string} [params.language]
 * @returns {Promise<{wait: {kind: 'question', prompt: Object, policy?: {approverGroups: string[]}}}>}
 */
export async function runAskPersonStep({ step, scope, language = 'en' }) {
  const approverGroups = approverGroupsOf(step);
  return {
    wait: {
      kind: 'question',
      prompt: promptOf(step, scope, language),
      ...(approverGroups.length > 0 ? { policy: { approverGroups } } : {})
    }
  };
}

/**
 * The groups that answer the step's question, without blanks and repeats.
 * Empty: the person the run runs for answers.
 *
 * @param {Object} step
 * @returns {string[]}
 */
export function approverGroupsOf(step) {
  if (!Array.isArray(step?.approvers)) return [];
  return [
    ...new Set(step.approvers.filter(g => typeof g === 'string' && g.trim()).map(g => g.trim()))
  ];
}
