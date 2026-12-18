// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Start inputs of type `search` that a Find documents step runs in. Such an
 * input is needed even when the workflow does not mark it required: without
 * it, Find documents has nothing to search in and the run fails there. The
 * start dialog asks for it and the Start step refuses to go on without it.
 *
 * @module shared/workflowSearchInputs
 */

const INPUT_REFERENCE = /^input\.([A-Za-z0-9_-]+)$/;

/**
 * The names of the Start inputs a Find documents step searches in.
 *
 * @param {{steps?: Array<Object>}|null|undefined} workflow - A version 2 definition.
 * @returns {Set<string>}
 */
export function searchInputsReadByFindDocuments(workflow) {
  const names = new Set();
  for (const step of Array.isArray(workflow?.steps) ? workflow.steps : []) {
    if (step?.kind !== 'find-documents') continue;
    const ref = step.search?.ref;
    const match = typeof ref === 'string' ? INPUT_REFERENCE.exec(ref.trim()) : null;
    if (match) names.add(match[1]);
  }
  return names;
}
