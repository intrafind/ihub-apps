// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the Workflows page and its start dialog read from a workflow, for both
 * formats: a legacy workflow has `nodes` and the input variables of its start
 * node; a version 2 workflow (`schemaVersion: 2`) has `steps`, and its Start
 * step declares `inputs` by name (`server/validators/workflowStepSchemaV2.js`).
 *
 * @module features/workflows/utils/workflowStart
 */

import { mimeTypeOfExtension } from '../../upload/utils/uploadFormats.js';
import { SKILL_FILE_TYPES, workflowUsesSkills } from '../../../../../shared/workflowFiles.js';
import { searchInputsReadByFindDocuments } from '../../../../../shared/workflowSearchInputs.js';

/** Whether a workflow is in the format of the new engine. */
export function isStepWorkflow(workflow) {
  return workflow?.schemaVersion === 2 && Array.isArray(workflow.steps);
}

/**
 * How many steps the workflow has, as a person reads them: the top-level
 * steps of a version 2 workflow (the steps inside a For each are part of it),
 * the nodes of a legacy one.
 *
 * @param {Object} workflow
 * @returns {number}
 */
export function stepCountOf(workflow) {
  if (isStepWorkflow(workflow)) return workflow.steps.filter(step => !step.parent).length;
  return workflow?.nodes?.length || 0;
}

/**
 * Whether a value counts as not given, by the rule of the Start step
 * (`server/services/workflow/v2/steps/StartStep.js`): nothing, a blank text or
 * an empty list.
 */
function isEmpty(value) {
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0)
  );
}

/**
 * The formats the uploader takes for the file kinds of a `files` input: a kind
 * such as `pdf` becomes its MIME type and its extension (`application/pdf`,
 * `.pdf`), so the uploader matches a file by either; a MIME type stays as it is.
 *
 * @param {string[]} kinds - The input's `accept`.
 * @returns {string[]}
 */
export function uploadFormatsOf(kinds) {
  const formats = new Set();
  for (const kind of kinds) {
    if (kind.includes('/')) {
      formats.add(kind);
      continue;
    }
    const extension = kind.replace(/^\./, '').toLowerCase();
    const mimeType = mimeTypeOfExtension(extension);
    if (mimeType) formats.add(mimeType);
    formats.add(`.${extension}`);
  }
  return [...formats];
}

/** What a file input takes when it names nothing itself and a step works with skills. */
const SKILL_INPUT_KINDS = Object.freeze([...Object.keys(SKILL_FILE_TYPES), 'pdf', 'txt', 'md']);
const SKILL_INPUT_MAX_MB = 25;

/** The field type of the start dialog for an input type of a Start step. */
const FIELD_TYPE = {
  text: 'text',
  number: 'number',
  boolean: 'boolean',
  select: 'select',
  files: 'file',
  lines: 'textarea',
  search: 'search',
  project: 'project',
  data: 'textarea'
};

/**
 * The fields of the start dialog, in the shape of a legacy start node's
 * `inputVariables`: `{ name, type, label, description, required,
 * placeholder, options, multiple, accept, maxSizeMB }`.
 *
 * @param {Object} workflow
 * @returns {Array<Object>}
 */
export function startFieldsOf(workflow) {
  if (!isStepWorkflow(workflow)) {
    const startNode = workflow?.nodes?.find(node => node.type === 'start');
    return startNode?.config?.inputVariables || [];
  }
  const start = workflow.steps.find(step => step.kind === 'start');
  // A search a Find documents step runs in is needed even when not marked so.
  const searched = searchInputsReadByFindDocuments(workflow);
  return Object.entries(start?.inputs || {}).map(([name, input]) => {
    const needed =
      input.required === true ||
      ((input.type === 'search' || input.type === 'project') && searched.has(name));
    const field = {
      name,
      type: FIELD_TYPE[input.type] || 'text',
      label: input.label,
      description: input.description,
      // An empty field takes the default (`StartStep.js`): a required input
      // can be left empty only when its default is not empty itself.
      required: needed && isEmpty(input.default),
      inputType: input.type
    };
    if (input.default !== undefined && !Array.isArray(input.default)) {
      field.placeholder = String(input.default);
    }
    if (input.type === 'select') {
      field.options = (input.options || []).map(option => ({
        value: String(option),
        label: String(option)
      }));
    }
    if (input.type === 'files') {
      field.multiple = true;
      // A step with a skill works on Office files as they are, and those are larger than texts.
      const skills = workflowUsesSkills(workflow);
      const accept = input.accept || (skills ? SKILL_INPUT_KINDS : null);
      const maxSizeMB = input.maxSizeMB || (skills ? SKILL_INPUT_MAX_MB : null);
      if (accept) field.accept = uploadFormatsOf(accept);
      if (maxSizeMB) field.maxSizeMB = maxSizeMB;
    }
    if (input.type === 'lines' && Array.isArray(input.default)) {
      field.placeholder = input.default.join('\n');
    }
    if (input.type === 'data' && input.example) field.placeholder = input.example;
    return field;
  });
}

/**
 * The values the dialog starts with: a checkbox shows what the run would take
 * when it is left alone, the default of its input or `false`. Start data that is
 * edited again goes back into the texts its fields show (the reverse of `startDataOf`).
 *
 * @param {Object} workflow
 * @param {Object} [data] - Start data from `startDataOf`.
 * @returns {Object} Values by field name.
 */
export function startValuesOf(workflow, data = {}) {
  if (!isStepWorkflow(workflow)) return { ...data };
  const start = workflow.steps.find(step => step.kind === 'start');
  const values = {};
  for (const [name, input] of Object.entries(start?.inputs || {})) {
    if (input.type === 'boolean') values[name] = input.default === true;
    const given = data[name];
    if (given === undefined || given === null) continue;
    if (input.type === 'lines' && Array.isArray(given)) values[name] = given.join('\n');
    else if (input.type === 'select') values[name] = String(given);
    else if (input.type === 'data' && typeof given !== 'string') {
      values[name] = JSON.stringify(given, null, 2);
    } else values[name] = given;
  }
  return values;
}

/**
 * The fields that are required and have no value in the start data, judged
 * after the data is put in the form the Start step reads (`startDataOf`): a
 * blank text or a list of blank lines is missing.
 *
 * @param {Array<Object>} fields - From `startFieldsOf`.
 * @param {Object} data - From `startDataOf`.
 * @returns {Array<Object>}
 */
export function missingFieldsOf(fields, data) {
  return fields.filter(field => field.required && isEmpty(data[field.name]));
}

/**
 * The structured fields whose text is not JSON of an object or a list.
 *
 * @param {Array<Object>} fields - From `startFieldsOf`.
 * @param {Object} data - From `startDataOf`.
 * @returns {Array<Object>}
 */
export function invalidFieldsOf(fields, data) {
  return fields.filter(
    field =>
      field.inputType === 'data' &&
      !isEmpty(data[field.name]) &&
      (data[field.name] === null || typeof data[field.name] !== 'object')
  );
}

/** The value of a text of JSON; a text that is not JSON stays as it is. */
function jsonOrText(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * The start data the dialog sends, as the Start step reads it: a `lines`
 * input is a list of its non-empty lines, a number from a `select` stays a
 * number. Fields of a legacy workflow are sent as they are.
 *
 * @param {Object} workflow
 * @param {Object} values - The dialog's values by field name.
 * @returns {Object}
 */
export function startDataOf(workflow, values) {
  if (!isStepWorkflow(workflow)) return values;
  const start = workflow.steps.find(step => step.kind === 'start');
  const inputs = start?.inputs || {};
  const data = {};
  for (const [name, value] of Object.entries(values)) {
    const input = inputs[name];
    if (input?.type === 'lines' && typeof value === 'string') {
      data[name] = value
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);
    } else if (input?.type === 'select' && typeof value === 'string') {
      const option = (input.options || []).find(choice => String(choice) === value);
      data[name] = option === undefined ? value : option;
    } else if (input?.type === 'data' && typeof value === 'string' && value.trim()) {
      data[name] = jsonOrText(value);
    } else {
      data[name] = value;
    }
  }
  return data;
}

/**
 * Whether the dialog offers a choice of model: only a legacy workflow with a
 * prompt node reads the chosen model. The steps of a version 2 workflow name
 * their model themselves.
 *
 * @param {Object} workflow
 * @returns {boolean}
 */
export function offersModelChoice(workflow) {
  if (isStepWorkflow(workflow)) return false;
  return Boolean(workflow?.nodes?.some(node => node.type === 'prompt'));
}
