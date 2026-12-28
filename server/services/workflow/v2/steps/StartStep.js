// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Start step (#3774): its output is the workflow inputs it declares,
 * read from the start data, each in the type it declares. A default also
 * applies to an empty value. A required input without a value, or a value of
 * the wrong type, fails the step with `STEP_INPUT_MISSING` or
 * `STEP_INPUT_INVALID`; nothing the start data holds besides the declared
 * inputs reaches the steps.
 *
 * - `text`: a string (a number is written as text).
 * - `number`: a finite number; a numeric string is read as one.
 * - `boolean`: `true`/`false`, also as the strings `"true"`/`"false"`.
 * - `select`: one of its options; `"2"` picks the option `2`.
 * - `files`: always a list, at most `maxFiles` long.
 * - `lines`: a list of non-empty trimmed lines; a text is split at line breaks.
 * - `search`: an iFinder search, `{query, searchProfile?, filters?, sort?, name?}`; a text is
 *   its query. Its filters are compiled for the reader when Find documents runs it.
 * - `data`: an object or a list, such as the payload of a webhook; a text is read as JSON.
 *
 * @module services/workflow/v2/steps/StartStep
 */

import { searchInputsReadByFindDocuments } from '../../../../../shared/workflowSearchInputs.js';

/** Whether a value counts as empty, so a default applies. */
function isEmpty(value) {
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** An error with a code. */
function stepError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/** The value of one input in its declared type. */
function typed(name, input, value) {
  const invalid = what => stepError('STEP_INPUT_INVALID', `The input "${name}" must be ${what}`);
  switch (input.type) {
    case 'text':
      if (typeof value === 'string') return value;
      if (typeof value === 'number' && Number.isFinite(value)) return String(value);
      throw invalid('text');
    case 'number': {
      const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      if (typeof number === 'number' && Number.isFinite(number)) return number;
      throw invalid('a number');
    }
    case 'boolean':
      if (typeof value === 'boolean') return value;
      if (value === 'true' || value === 'false') return value === 'true';
      throw invalid('true or false');
    case 'select': {
      const match = (input.options || []).find(option => String(option) === String(value));
      if (match === undefined) throw invalid('one of its options');
      return match;
    }
    case 'files': {
      const list = Array.isArray(value) ? value : [value];
      if (input.maxFiles && list.length > input.maxFiles) {
        throw invalid(`at most ${input.maxFiles} files`);
      }
      return list;
    }
    case 'lines': {
      const list = typeof value === 'string' ? value.split(/\r?\n/) : value;
      if (!Array.isArray(list)) throw invalid('a list of lines');
      return list
        .filter(line => typeof line === 'string' || typeof line === 'number')
        .map(line => String(line).trim())
        .filter(Boolean);
    }
    case 'search':
      return searchValueOf(value, invalid);
    case 'project':
      return projectValueOf(value, invalid);
    case 'data':
      return structuredValueOf(value, invalid);
    default:
      return value;
  }
}

/** An object or a list; a text is read as JSON. */
function structuredValueOf(value, invalid) {
  let data = value;
  if (typeof value === 'string') {
    try {
      data = JSON.parse(value);
    } catch {
      throw invalid('valid JSON');
    }
  }
  if (!data || typeof data !== 'object') throw invalid('an object or a list');
  return data;
}

/**
 * A picked project: its id, and its name once the start checked that the
 * person may use it (`inputSources.js`).
 */
function projectValueOf(value, invalid) {
  const id = typeof value === 'string' ? value : value?.id;
  if (typeof id !== 'string' || !id.trim()) throw invalid('a project');
  const project = { id: id.trim().slice(0, 200) };
  if (typeof value?.name === 'string' && value.name.trim()) {
    project.name = value.name.trim().slice(0, 200);
  }
  return project;
}

/** The most filters a picked search keeps, as the iFinder browser's schema. */
const MAX_SEARCH_FILTERS = 20;

/** A picked search with only what Find documents reads. */
function searchValueOf(value, invalid) {
  if (typeof value === 'string') return { query: value.trim() };
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('a search');
  const search = { query: typeof value.query === 'string' ? value.query.trim() : '' };
  if (value.query !== undefined && typeof value.query !== 'string') throw invalid('a search');
  if (typeof value.searchProfile === 'string' && value.searchProfile.trim()) {
    search.searchProfile = value.searchProfile.trim().slice(0, 200);
  }
  if (value.filters !== undefined) {
    if (!Array.isArray(value.filters) || value.filters.length > MAX_SEARCH_FILTERS) {
      throw invalid('a search with at most 20 filters');
    }
    if (value.filters.length > 0) search.filters = value.filters;
  }
  if (typeof value.sort === 'string' && value.sort) search.sort = value.sort.slice(0, 100);
  if (typeof value.name === 'string' && value.name.trim()) {
    search.name = value.name.trim().slice(0, 200);
  }
  return search;
}

/**
 * @param {Object} params
 * @param {Object} params.step - The Start step of the definition.
 * @param {Object} params.startData - What the run was started with.
 * @param {Object} [params.definition] - The definition the run executes.
 * @returns {Promise<{output: Object}>}
 */
export async function runStartStep({ step, startData = {}, definition = null }) {
  const output = {};
  // A search a Find documents step runs in is needed even when not marked so.
  const searched = searchInputsReadByFindDocuments(definition);
  for (const [name, input] of Object.entries(step.inputs || {})) {
    let value = Object.hasOwn(startData, name) ? startData[name] : undefined;
    if (isEmpty(value) && input.default !== undefined) value = structuredClone(input.default);
    if (isEmpty(value)) {
      const searchedIn =
        (input.type === 'search' || input.type === 'project') && searched.has(name);
      if (input.required || searchedIn) {
        throw stepError('STEP_INPUT_MISSING', `The input "${name}" is required`);
      }
      output[name] = input.type === 'files' || input.type === 'lines' ? [] : null;
      continue;
    }
    output[name] = typed(name, input, value);
    if (input.required && isEmpty(output[name])) {
      throw stepError('STEP_INPUT_MISSING', `The input "${name}" is required`);
    }
  }
  return { output };
}
