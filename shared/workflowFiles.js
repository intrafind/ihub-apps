// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The files of a workflow run that are more than their text: a skill of a
 * step (translate a presentation, change a Word file) needs the original of
 * an uploaded file, and gives a file back.
 *
 * @module shared/workflowFiles
 */

/** The files a skill works on as they are. Every other file reaches a step as its text. */
export const SKILL_FILE_TYPES = Object.freeze({
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
});

/**
 * The media type of a file a skill works on, by its name, or null.
 *
 * @param {string} name
 * @returns {string|null}
 */
export function skillFileTypeOf(name) {
  const extension = String(name || '')
    .split('.')
    .pop()
    .toLowerCase();
  return Object.hasOwn(SKILL_FILE_TYPES, extension) ? SKILL_FILE_TYPES[extension] : null;
}

/**
 * Whether a step of the workflow works with skills, so its run keeps the
 * originals of the uploaded files.
 *
 * @param {Object|null|undefined} workflow - A version 2 definition.
 * @returns {boolean}
 */
export function workflowUsesSkills(workflow) {
  const steps = Array.isArray(workflow?.steps) ? workflow.steps : [];
  return steps.some(step => step?.kind === 'agent-step' && step.skills?.length > 0);
}

/**
 * Whether a value is a file a step made with a skill: kept with the run and
 * named by its `artifactId`. Such a file has no `text`.
 *
 * @param {*} value
 * @returns {boolean}
 */
export function isRunFile(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value.name === 'string' &&
    typeof value.artifactId === 'string' &&
    typeof value.text !== 'string'
  );
}
