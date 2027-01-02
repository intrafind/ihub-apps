// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { getLocalizedContent } from '../../../utils/localizeContent';

/**
 * Form-based start (issue #2581).
 *
 * An app with `startForm.enabled` opens a new chat with its variables, a
 * message field — the composer's text — and a drop zone when uploads are on, as
 * a form instead of the composer. Submitting renders the app's `prompt` with
 * the answers once (`shared/startFormPrompt.js`), on the client, and sends the result as the first user
 * message. The chat then continues without the template: follow-up messages
 * go out as typed, as in an app without a `prompt`, so the template is never
 * rendered into the conversation again.
 */

/**
 * @param {Object|null} app
 * @returns {boolean} Whether the app starts its chats with a form of its variables.
 */
export function isStartFormEnabled(app) {
  return app?.startForm?.enabled === true && !startFormWorkflowIdOf(app);
}

/**
 * The workflow whose form the app starts its chats with instead of its own
 * variables (`startForm.workflow`). One the app does not offer counts as not set.
 *
 * @param {Object|null} app
 * @returns {string|null}
 */
export function startFormWorkflowIdOf(app) {
  const { enabled, workflow } = app?.startForm || {};
  return enabled === true && workflow && app.workflows?.includes(workflow) ? workflow : null;
}

/**
 * The app's variables with their texts in `language`, the shape
 * `InputVariables` renders.
 *
 * @param {Array<Object>|undefined} variables - `app.variables`
 * @param {string} language
 * @returns {Array<Object>}
 */
export function localizeVariables(variables, language) {
  if (!Array.isArray(variables)) return [];
  return variables.map(variable => ({
    ...variable,
    localizedLabel: getLocalizedContent(variable.label, language) || variable.name,
    localizedDescription: getLocalizedContent(variable.description, language),
    localizedDefaultValue: getLocalizedContent(variable.defaultValue, language),
    localizedPlaceholder: getLocalizedContent(variable.placeholder, language),
    predefinedValues: variable.predefinedValues
      ? variable.predefinedValues.map(option => ({
          ...option,
          localizedLabel: getLocalizedContent(option.label, language) || option.value
        }))
      : undefined
  }));
}

/**
 * The value each of the app's variables is sent with: what was entered, or the
 * variable's default when that is empty or whitespace — the same fallback the
 * composer applies on send.
 *
 * @param {Object|null} app
 * @param {Object} values - Variable name → entered value
 * @param {string} language
 * @returns {Object} Variable name → value
 */
export function resolveVariableValues(app, values, language) {
  const resolved = {};
  for (const variable of Array.isArray(app?.variables) ? app.variables : []) {
    const value = values?.[variable.name];
    const isEmpty =
      value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
    resolved[variable.name] = isEmpty
      ? getLocalizedContent(variable.defaultValue, language) || ''
      : value;
  }
  return resolved;
}

/**
 * The required variables that have no value yet.
 *
 * @param {Object|null} app
 * @param {Object} values - Variable name → entered value
 * @returns {Array<Object>} The variable definitions
 */
export function getMissingRequiredVariables(app, values) {
  return (Array.isArray(app?.variables) ? app.variables : []).filter(variable => {
    if (!variable.required) return false;
    const value = values?.[variable.name];
    return value === undefined || value === null || String(value).trim() === '';
  });
}
