// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The language a version 2 run speaks in (its questions, an approval, its
 * step titles): the language the person started it in, unless the workflow
 * takes a `language` input of its own. Used by the start route and by a
 * workflow started from a chat (`tools/workflowRunner.js`).
 */

/** A run language a caller asks for (`de`, `en-GB`), or null. */
export function runLanguageOf(value) {
  return typeof value === 'string' && /^[a-z]{2}(?:-[A-Z]{2})?$/.test(value) ? value : null;
}

/**
 * Whether a version 2 workflow's Start step takes a `language` input of its
 * own: then the UI language is not written into it, and its default holds.
 */
export function declaresLanguageInput(workflow) {
  const start = (workflow?.steps || []).find(step => step?.kind === 'start');
  return Boolean(start?.inputs && Object.hasOwn(start.inputs, 'language'));
}

/**
 * The start data of a version 2 run with the run's language written in,
 * where the workflow does not take one of its own and none was given.
 *
 * @param {Object} workflow
 * @param {Object} initialData
 * @param {string} [language]
 * @returns {Object}
 */
export function withRunLanguage(workflow, initialData, language) {
  const runLanguage = runLanguageOf(language);
  return runLanguage && initialData.language === undefined && !declaresLanguageInput(workflow)
    ? { ...initialData, language: runLanguage }
    : initialData;
}
