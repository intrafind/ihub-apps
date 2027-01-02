// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The inputs of a version 2 workflow started from a chat (#3774): what the
 * model may pass when it calls the workflow as a tool, and how a chat turn
 * fills the Start step's inputs. A legacy workflow declares its inputs on the
 * start node instead (`appTools.js`, `workflowRunner.js`).
 *
 * - Every Start input but a `files` one is a tool parameter of its own, typed
 *   as declared: the model fills it from the conversation.
 * - The message of the turn (`input`) fills the first text input the model
 *   left empty, a required one first (without a text input, the first list
 *   input, one entry a line), so a workflow whose only input is a text
 *   runs from a plain mention.
 * - The files attached to the message fill the first `files` input.
 * - The chat's project fills the first `project` input the model left empty.
 *
 * A workflow started with its form in a chat takes the form's answers instead
 * ({@link formStartData}).
 *
 * Nothing else reaches the Start step: it keeps only the inputs it declares.
 */

/** The Start inputs of a version 2 workflow, or none. */
export function startInputsOf(workflow) {
  if (workflow?.schemaVersion !== 2) return {};
  const start = (workflow.steps || []).find(step => step?.kind === 'start');
  return start?.inputs && typeof start.inputs === 'object' ? start.inputs : {};
}

/** A localized text in one language, or the first there is. */
function localized(value, language) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  return value[language] ?? value.en ?? Object.values(value).find(v => typeof v === 'string') ?? '';
}

/** The JSON schema of one Start input as a tool parameter. */
function parameterOf(name, input, language) {
  const description =
    [localized(input.label, language), localized(input.description, language)]
      .filter(Boolean)
      .join(': ') || name;
  switch (input.type) {
    case 'number':
      return { type: 'number', description };
    case 'boolean':
      return { type: 'boolean', description };
    case 'select':
      return {
        type: 'string',
        description,
        enum: (input.options || []).map(option => String(option))
      };
    case 'lines':
      return { type: 'array', items: { type: 'string' }, description };
    case 'data':
      return { type: 'string', description: `${description} (JSON)` };
    default:
      return { type: 'string', description };
  }
}

/**
 * The tool parameters of a version 2 workflow: the message and every Start
 * input but files and projects. An input named `input` is the message itself.
 *
 * @param {Object} workflow
 * @param {string} [language='en']
 * @returns {{type: 'object', properties: Object, required: string[]}}
 */
export function chatToolParameters(workflow, language = 'en') {
  const properties = {
    input: { type: 'string', description: 'The user message or primary input for the workflow' }
  };
  const required = ['input'];
  for (const [name, input] of Object.entries(startInputsOf(workflow))) {
    // Files come with the message and a project from the chat: the model
    // knows neither, and a name it guesses would fail the start.
    if (name === 'input' || input?.type === 'files' || input?.type === 'project') continue;
    properties[name] = parameterOf(name, input, language);
    // Required only when nothing else can fill it: the message fills a text input.
    if (input.required && input.default === undefined && input.type !== 'text') {
      required.push(name);
    }
  }
  return { type: 'object', properties, required };
}

/**
 * The start data of a workflow started with its filled-in form: the inputs the
 * Start step declares, as they were given, and nothing else. An input left
 * empty stays empty, for the message beside it only repeats the answers.
 *
 * @param {Object} workflow
 * @param {Object} inputs - What the person filled in, by input name.
 * @returns {Object}
 */
export function formStartData(workflow, inputs) {
  const declared = Object.keys(startInputsOf(workflow));
  return Object.fromEntries(
    declared
      .filter(name => inputs && Object.hasOwn(inputs, name) && !isEmpty(inputs[name]))
      .map(name => [name, inputs[name]])
  );
}

/** Whether a version 2 workflow takes the project of the chat it starts from. */
export function takesChatProject(workflow) {
  return Object.values(startInputsOf(workflow)).some(input => input?.type === 'project');
}

/** Whether a version 2 workflow takes the files attached to a chat message. */
export function takesChatFiles(workflow) {
  return Object.values(startInputsOf(workflow)).some(input => input?.type === 'files');
}

const isEmpty = value =>
  value === undefined ||
  value === null ||
  (typeof value === 'string' && value.trim() === '') ||
  (Array.isArray(value) && value.length === 0);

/**
 * The start data of a version 2 workflow started from a chat.
 *
 * @param {Object} params
 * @param {Object} params.workflow
 * @param {string} [params.input] - The message of the turn.
 * @param {Object} [params.values] - What the model passed, by input name.
 * @param {string} [params.typed] - What the person typed, without the host
 *   item (email, page) the message carries. A list input is split from it;
 *   defaults to `input`.
 * @param {Array|Object} [params.files] - The files attached to the message.
 * @param {string} [params.project] - The id of the chat's project.
 * @returns {Object} One entry per declared input that has a value.
 */
export function chatStartData({ workflow, input, typed, values = {}, files, project }) {
  const inputs = startInputsOf(workflow);
  const data = {};
  for (const name of Object.keys(inputs)) {
    if (Object.hasOwn(values, name) && !isEmpty(values[name])) data[name] = values[name];
  }
  if (typeof input === 'string' && input.trim()) {
    // A text input with a default is set on purpose (a search profile, a
    // language): the message never takes its place.
    const texts = Object.entries(inputs).filter(
      ([, declared]) => declared?.type === 'text' && declared.default === undefined
    );
    const open = ([name]) => isEmpty(data[name]);
    const target =
      texts.find(([name, declared]) => open([name]) && declared.required) ?? texts.find(open);
    if (target) {
      data[target[0]] = input;
    } else if (texts.length === 0) {
      // A workflow without a text input: a list input takes what was typed,
      // one entry a line. With text inputs the model fills those already.
      const lists = Object.entries(inputs).filter(
        ([, declared]) => declared?.type === 'lines' && declared.default === undefined
      );
      const list =
        lists.find(([name, declared]) => open([name]) && declared.required) ?? lists.find(open);
      if (list) {
        data[list[0]] = (typeof typed === 'string' ? typed : input)
          .split('\n')
          .map(line => line.trim())
          .filter(Boolean);
      }
    }
  }
  const list = Array.isArray(files) ? files : files ? [files] : [];
  if (list.length) {
    const fileInput = Object.entries(inputs).find(([, declared]) => declared?.type === 'files');
    if (fileInput && isEmpty(data[fileInput[0]])) data[fileInput[0]] = list;
  }
  if (typeof project === 'string' && project) {
    // Checked at the start like a picked one: the person must be able to use it.
    const projectInput = Object.entries(inputs).find(
      ([name, declared]) => declared?.type === 'project' && isEmpty(data[name])
    );
    if (projectInput) data[projectInput[0]] = project;
  }
  return data;
}
