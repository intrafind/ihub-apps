// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { getLocalizedContent } from './localize.js';

// Same placeholder syntax the server fills (PromptService.replaceTemplateVar).
const PLACEHOLDER = /\{\{([^{}]+)\}\}/g;

/**
 * The first message of a form-started chat.
 *
 * The app's `prompt` in `language`, with every `{{variable}}` filled from
 * `values` and `{{content}}` from `content` — the form's message field, which
 * text the chat was opened with (`?prefill=`) prefills; a template without
 * `{{content}}` gets it appended, as the server does. Uploaded files are not
 * part of it: the server wraps them around the text as it does for any message. Other placeholders,
 * such as `{{user_name}}` or `{{date}}`, are left for the server, which fills
 * global prompt variables in a message sent without a template. One pass, so a
 * `{{…}}` typed into an answer is never expanded.
 *
 * An app without a `prompt` in this language gets the answers as
 * "Label: value" lines instead, so the model still sees what was filled in.
 *
 * @param {Object|null} app
 * @param {Object} values - Variable name → value, defaults already applied
 * @param {string} language
 * @param {string} [content=''] - The message text, for `{{content}}`
 * @returns {string}
 */
export function renderStartFormPrompt(app, values, language, content = '') {
  const variables = Array.isArray(app?.variables) ? app.variables : [];
  const answers = {};
  for (const variable of variables) {
    const value = values?.[variable.name];
    answers[variable.name] = value === undefined || value === null ? '' : String(value);
  }

  const message = typeof content === 'string' ? content.trim() : '';
  const withMessage = text => [text, message].filter(Boolean).join('\n\n');

  const template = getLocalizedContent(app?.prompt, language);
  if (typeof template === 'string' && template.trim()) {
    const rendered = template
      .replace(PLACEHOLDER, (placeholder, key) => {
        if (key === 'content') return message;
        return Object.hasOwn(answers, key) ? answers[key] : placeholder;
      })
      .trim();
    return template.includes('{{content}}') ? rendered : withMessage(rendered);
  }

  return withMessage(
    variables
      .filter(variable => answers[variable.name].trim())
      .map(variable => {
        const label = getLocalizedContent(variable.label, language) || variable.name;
        const answer = answers[variable.name];
        const option = variable.predefinedValues?.find(o => o.value === answer);
        const value = option ? getLocalizedContent(option.label, language) || answer : answer;
        return `${label}: ${value}`;
      })
      .join('\n')
  );
}
