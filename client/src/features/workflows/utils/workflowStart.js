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

/** The field type of the start dialog for an input type of a Start step. */
const FIELD_TYPE = {
  text: 'text',
  number: 'number',
  boolean: 'boolean',
  select: 'select',
  files: 'file',
  lines: 'textarea'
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
  return Object.entries(start?.inputs || {}).map(([name, input]) => {
    const field = {
      name,
      type: FIELD_TYPE[input.type] || 'text',
      label: input.label,
      description: input.description,
      // An empty field takes the default (`StartStep.js`): a required input
      // with a default can be left empty.
      required: input.required === true && input.default === undefined,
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
      if (input.accept) field.accept = input.accept;
      if (input.maxSizeMB) field.maxSizeMB = input.maxSizeMB;
    }
    if (input.type === 'lines' && Array.isArray(input.default)) {
      field.placeholder = input.default.join('\n');
    }
    return field;
  });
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
