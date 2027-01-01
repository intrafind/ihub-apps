// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Starting a workflow in a chat with its filled-in form: which apps can take
 * it, and what the chat shows as the person's message.
 *
 * @module features/workflows/utils/workflowChatStart
 */

import { getLocalizedContent } from '../../../utils/localizeContent';
import { startFieldsOf } from './workflowStart';

/** Types of a field a chat message can fill as well as a form does. */
const MESSAGE_TYPES = new Set(['text', 'textarea', 'string', undefined]);

/** On a start: the names of its file fields. A symbol, so it stays in this page. */
export const FILE_FIELDS = Symbol.for('ihub.workflowFileFields');

/** The most characters of one answer the chat message repeats; the run gets all of it. */
const MAX_ANSWER_CHARS = 4000;

/**
 * Whether a workflow picked in the chat should ask for its inputs in a form:
 * it has more than the one text a message gives.
 *
 * @param {Object} workflow
 * @returns {boolean}
 */
export function needsForm(workflow) {
  const fields = startFieldsOf(workflow);
  if (fields.length !== 1) return fields.length > 1;
  return !MESSAGE_TYPES.has(fields[0].type) || fields[0].inputType === 'data';
}

/**
 * The apps in whose chat a workflow can start. The server decides again when
 * the message arrives (`services/workflow/workflowAccess.js`).
 *
 * @param {Array<Object>} apps - The apps the person may use.
 * @param {Object} workflow
 * @param {boolean} personal - A personal workflow starts in every app that offers workflows.
 * @returns {Array<Object>}
 */
export function appsForWorkflow(apps, workflow, personal) {
  if (!workflow || (!personal && workflow.chatIntegration?.enabled !== true)) return [];
  // Ids are compared without their case, as the server does.
  const id = String(workflow.id).toLowerCase();
  return apps.filter(
    app =>
      (!app.type || app.type === 'chat') &&
      Array.isArray(app.workflows) &&
      (personal
        ? app.workflows.length > 0
        : app.workflows.some(listed => String(listed).toLowerCase() === id))
  );
}

/** One answer as text, or an empty text for what a reader has no use for (a project's id). */
function answerText(field, value, language, t) {
  if (field.type === 'project') return '';
  if (typeof value === 'boolean') return value ? t('common.yes', 'Yes') : t('common.no', 'No');
  if (field.type === 'select') {
    const option = field.options?.find(choice => String(choice.value) === String(value));
    return getLocalizedContent(option?.label, language) || String(value);
  }
  if (field.type === 'file' || field.type === 'image' || field.type === 'search') {
    return [value]
      .flat()
      .map(
        entry =>
          entry?.fileName || entry?.name || entry?.label || entry?.source?.ref?.documentId || ''
      )
      .filter(Boolean)
      .join(', ');
  }
  if (Array.isArray(value) && value.every(item => typeof item !== 'object')) {
    return value.join(', ');
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/**
 * The chat message of a filled-in form: the workflow's name and one line per
 * answer. A workflow without inputs is a mention with the text that was typed.
 *
 * @param {Object} workflow
 * @param {Object} inputs - The start data the run gets.
 * @param {string} language
 * @param {Function} t
 * @returns {string}
 */
export function formMessageOf(workflow, inputs, language, t) {
  const fields = startFieldsOf(workflow);
  if (fields.length === 0) return `@${workflow.id} ${inputs.input || ''}`.trim();
  const lines = fields
    .filter(field => inputs[field.name] !== undefined && inputs[field.name] !== null)
    .map(field => {
      const text = answerText(field, inputs[field.name], language, t).trim();
      if (!text) return null;
      const label = getLocalizedContent(field.label, language) || field.name;
      const answer = text.length > MAX_ANSWER_CHARS ? `${text.slice(0, MAX_ANSWER_CHARS)}…` : text;
      return `${label}: ${answer}`;
    })
    .filter(Boolean);
  const name = getLocalizedContent(workflow.name, language) || workflow.id;
  return [name, ...lines].join('\n');
}

/**
 * What the chat sends for a filled-in form: the text it shows and, for a
 * workflow with inputs, the answers beside it.
 *
 * @returns {{text: string, workflowStart?: {workflowId: string, inputs: Object}}}
 */
export function chatStartOf(workflow, inputs, language, t) {
  const text = formMessageOf(workflow, inputs, language, t);
  const fields = startFieldsOf(workflow);
  if (fields.length === 0) return { text };
  const files = fields.filter(field => field.type === 'file' || field.type === 'image');
  return {
    text,
    workflowStart: {
      workflowId: workflow.id,
      inputs,
      [FILE_FIELDS]: files.map(field => field.name)
    }
  };
}

/**
 * The form of a message that is sent again, or null for a message that was not
 * one. Only this page has its answers (`inputs`); a stored message only names
 * the workflow, and the server then takes the answers of the earlier run.
 *
 * @param {Array<Object>} messages
 * @param {string} messageId - The question, or the answer to it.
 * @returns {{workflowId: string, inputs?: Object}|null}
 */
export function resentFormOf(messages, messageId) {
  const index = messages.findIndex(message => message.id === messageId);
  const question = messages.slice(0, index + 1).findLast(message => message.role === 'user');
  return question?.workflowStart?.workflowId ? question.workflowStart : null;
}
