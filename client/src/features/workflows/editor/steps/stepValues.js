// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { bodyReferencesFor, listOf, referencesFor } from './stepListModel';

/**
 * What the values of a workflow look like: the type of each result a step can
 * read, as a small JSON schema. The forms use it to offer the fields of a
 * result by name, only lists where a list is needed, and the possible answers
 * where they are known.
 *
 * @module features/workflows/editor/steps/stepValues
 */

const TEXT = Object.freeze({ type: 'string' });
const NUMBER = Object.freeze({ type: 'number' });

const objectOf = properties => ({ type: 'object', properties });
const listOfSchema = items => ({ type: 'array', items });

/** What a workflow started from a chat reads of it. */
const CHAT_SCHEMAS = Object.freeze({
  messages: listOfSchema(objectOf({ role: TEXT, text: TEXT })),
  sources: listOfSchema(objectOf({ title: TEXT, url: TEXT })),
  artifacts: listOfSchema(objectOf({ name: TEXT, text: TEXT }))
});

/** How deep the fields of a result are offered. */
const MAX_FIELD_DEPTH = 3;

/** A field name a reference can hold. */
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** The type of a schema, `null` left out: `['string', 'null']` is a string. */
export function typeOfSchema(schema) {
  const types = (Array.isArray(schema?.type) ? schema.type : [schema?.type]).filter(
    type => type && type !== 'null'
  );
  return types.length === 1 ? types[0] : null;
}

/** Whether a stored value is a reference: `{ ref }`, or a plain string where only references are stored. */
export function isRefValue(value, plain = false) {
  return plain ? typeof value === 'string' : !!value && typeof value === 'object' && 'ref' in value;
}

/** The shape of a value, as deep as its fields are offered. */
function schemaOfValue(value, depth = MAX_FIELD_DEPTH + 1) {
  if (Array.isArray(value)) {
    return listOfSchema(value.length ? schemaOfValue(value[0], depth) : null);
  }
  if (value && typeof value === 'object') {
    return objectOf(
      depth > 0
        ? Object.fromEntries(
            Object.entries(value).map(([name, field]) => [name, schemaOfValue(field, depth - 1)])
          )
        : {}
    );
  }
  return ['string', 'number', 'boolean'].includes(typeof value) ? { type: typeof value } : null;
}

/** The parsed example of a structured input, or undefined when it is not JSON. */
export function parsedExample(example) {
  try {
    return JSON.parse(example);
  } catch {
    return undefined;
  }
}

/** The shape of a structured input, taken from its example. */
function schemaOfExample(example) {
  const value = example ? parsedExample(example) : undefined;
  return value && typeof value === 'object' ? schemaOfValue(value) : null;
}

/** What a Start input gives, or null when its shape is not known here. */
function inputSchema(input) {
  switch (input?.type) {
    case 'text':
      return TEXT;
    case 'number':
      return NUMBER;
    case 'boolean':
      return { type: 'boolean' };
    case 'select':
      return { enum: (input.options || []).filter(option => option !== '') };
    case 'lines':
      return listOfSchema(TEXT);
    case 'files':
      return listOfSchema(null);
    case 'data':
      return schemaOfExample(input.example);
    default:
      return null;
  }
}

/** A document as Find documents returns it: its text only when the step reads it. */
function documentSchema(step) {
  return objectOf({
    title: TEXT,
    url: TEXT,
    ...(['full', 'on-demand'].includes(step.content) ? { text: TEXT } : {}),
    ...(step.content === undefined || step.content === 'snippet' ? { snippet: TEXT } : {})
  });
}

/** The two answers to a text to approve, in words. */
const REVIEW_LABELS = Object.freeze({
  approve: { en: 'Approve', de: 'Freigeben' },
  reject: { en: 'Reject', de: 'Ablehnen' }
});

/** What an Ask a person step gives as `answer`. */
function answerSchema(step) {
  if (step.answer === 'confirm') return { type: 'boolean' };
  if (step.answer === 'review') return { enum: ['approve', 'reject'], labels: REVIEW_LABELS };
  if (step.answer !== 'choice') return TEXT;
  return {
    enum: (step.options || []).map(option => option.value),
    labels: Object.fromEntries((step.options || []).map(option => [option.value, option.label]))
  };
}

/** The output of a step as a schema; a part whose shape is not known is null. */
function outputSchemaOf(workflow, step, seen) {
  switch (step.kind) {
    case 'agent-step':
      return objectOf({ text: TEXT, ...(step.outputSchema ? { data: step.outputSchema } : {}) });
    case 'find-documents':
      return objectOf({ documents: listOfSchema(documentSchema(step)) });
    case 'extract':
      return objectOf({
        records: listOfSchema(
          objectOf({ data: step.schema || null, document: objectOf({ title: TEXT, url: TEXT }) })
        )
      });
    case 'for-each':
      return objectOf({ items: listOfSchema(collectedSchema(workflow, step, seen)) });
    case 'check':
      return objectOf({ verdict: { enum: ['pass', 'fail'], check: true }, value: null });
    case 'ask-person':
      return objectOf({
        answer: answerSchema(step),
        ...(step.answer === 'review' ? { text: TEXT } : {})
      });
    case 'action':
      return objectOf({ result: null });
    case 'write-result':
      return objectOf({ artifact: objectOf({ name: TEXT, text: TEXT }) });
    default:
      return null;
  }
}

/** One entry of what a For each gives: its `collect`, or the output of its last step. */
function collectedSchema(workflow, loop, seen) {
  if (seen.has(loop.id)) return null;
  const next = new Set([...seen, loop.id]);
  if (loop.collect) {
    const collected = schemaOfReference(workflow, loop.collect, loop, next);
    return typeOfSchema(collected) === 'array' ? collected.items || null : collected;
  }
  const last = listOf(workflow.steps, loop.id).at(-1);
  return last ? outputSchemaOf(workflow, last, next) : null;
}

/** The schema at a path below a schema, or null. */
function schemaAt(schema, path) {
  let current = schema;
  for (const segment of path) {
    if (!current) return null;
    if (typeOfSchema(current) === 'array') {
      current = /^\d+$/.test(segment) ? current.items : null;
    } else {
      const { properties } = current;
      current = properties && Object.hasOwn(properties, segment) ? properties[segment] : null;
    }
  }
  return current || null;
}

/** The schema of one entry of a list; a single value is a list of one. */
function entrySchemaOf(schema) {
  return typeOfSchema(schema) === 'array' ? schema.items : schema;
}

/**
 * The schema of what a reference reads, or null when it is not known.
 *
 * @param {Object} workflow
 * @param {string} reference - Such as `steps.find.output.documents`.
 * @param {Object} [step] - The step that reads it, for `item`: a body step or its For each.
 * @param {Set<string>} [seen] - The For each steps being looked at, against a circle.
 * @returns {Object|null}
 */
export function schemaOfReference(workflow, reference, step = null, seen = new Set()) {
  if (typeof reference !== 'string') return null;
  const steps = workflow?.steps || [];
  const [root, ...path] = reference.split('.');
  const [name, ...rest] = path;
  if (root === 'input') {
    const start = steps.find(entry => entry.kind === 'start');
    return schemaAt(inputSchema(start?.inputs?.[name]), rest);
  }
  if (root === 'steps' || root === 'previous') {
    const source = steps.find(entry => entry.id === name);
    return source ? schemaAt(outputSchemaOf(workflow, source, seen), rest.slice(1)) : null;
  }
  if (root === 'item') {
    const loopId = step?.kind === 'for-each' ? step.id : step?.parent;
    const loop = steps.find(entry => entry.id === loopId);
    if (!loop || seen.has(`item:${loop.id}`)) return null;
    const list = schemaOfReference(
      workflow,
      loop.items,
      null,
      new Set([...seen, `item:${loop.id}`])
    );
    return schemaAt(entrySchemaOf(list), path);
  }
  if (root === 'chat') return schemaAt(CHAT_SCHEMAS[name], rest);
  if (['index', 'number', 'total', 'round'].includes(root)) return NUMBER;
  return null;
}

/** The fields below a schema as `[path, schema]`, the nearest first. */
function fieldsBelow(schema, depth = MAX_FIELD_DEPTH) {
  if (!depth || !schema?.properties) return [];
  return Object.entries(schema.properties)
    .filter(([name]) => FIELD_NAME.test(name))
    .flatMap(([name, field]) => [
      [[name], field],
      ...fieldsBelow(field, depth - 1).map(([path, inner]) => [[name, ...path], inner])
    ]);
}

/** References with what they hold, and below a result whose shape is known one choice per field. */
function choicesOf(workflow, references, reader) {
  const choices = [];
  const add = (choice, schema) => {
    choices.push({ ...choice, schema });
    for (const [path, field] of fieldsBelow(schema)) {
      choices.push({ ...choice, ref: [choice.ref, ...path].join('.'), path, schema: field });
    }
  };
  for (const choice of references) {
    add(choice, schemaOfReference(workflow, choice.ref, reader));
    // The structured answer of an Agent step stands beside its text.
    const source = choice.stepId && workflow.steps.find(entry => entry.id === choice.stepId);
    if (source?.kind === 'agent-step' && source.outputSchema) {
      const data = choice.ref.replace(/\.text$/, '.data');
      add({ ...choice, ref: data }, schemaOfReference(workflow, data, reader));
    }
  }
  return choices;
}

/** The number of the entry and how many there are. */
const ENTRY_NUMBERS = Object.freeze(
  ['number', 'total'].map(ref => ({ ref, kind: 'item', schema: NUMBER }))
);

/**
 * What a step can use, with the fields of each result: `referencesFor`, and
 * below a result whose shape is known one choice per field.
 *
 * @param {Object} workflow
 * @param {string} id - The step that reads.
 * @returns {Array<{ref: string, kind: string, stepId?: string, path?: string[],
 *   schema: Object|null}>} `path`: the field below the result, for its label.
 */
export function valueChoicesFor(workflow, id) {
  const step = (workflow.steps || []).find(entry => entry.id === id);
  const choices = choicesOf(workflow, referencesFor(workflow, id), step);
  return step?.parent ? [...choices, ...ENTRY_NUMBERS] : choices;
}

/**
 * What a For each can read of its own body, with the fields of each result.
 *
 * @param {Object} workflow
 * @param {Object} loop - The For each.
 * @returns {ReturnType<typeof valueChoicesFor>}
 */
export function bodyChoicesFor(workflow, loop) {
  return choicesOf(workflow, bodyReferencesFor(workflow, loop.id), loop);
}

/** What the condition that ends the repeating of a For each can compare. */
export function untilChoicesFor(workflow, loop) {
  return [
    ...bodyChoicesFor(workflow, loop),
    ...choicesOf(workflow, [{ ref: 'item', kind: 'item' }], loop),
    { ref: 'round', kind: 'item', schema: NUMBER },
    ...ENTRY_NUMBERS
  ];
}

/** Whether a value can be gone through: a list, or a shape not known here. */
export function isListChoice(choice) {
  return !choice.schema || typeOfSchema(choice.schema) === 'array';
}

/** Whether a value can hold documents: not a number, an answer or a single field. */
export function isDocumentsChoice(choice) {
  const type = typeOfSchema(choice.schema);
  return (
    !choice.schema || type === 'array' || (!choice.path && ['string', 'object'].includes(type))
  );
}

/** Whether a value is a Start input of one type, such as `project`. */
export function isInputOfType(workflow, choice, type) {
  if (choice.kind !== 'input') return false;
  const start = (workflow?.steps || []).find(entry => entry.kind === 'start');
  return start?.inputs?.[choice.ref.slice('input.'.length)]?.type === type;
}

/**
 * The values a result can have, when they are known: the choices of a
 * question or of a Start input, the verdict of a Check, yes and no.
 *
 * @param {Object|null} schema - From {@link schemaOfReference}.
 * @returns {Array<{value: string|number|boolean, label?: string|Object}>|null}
 */
export function knownValuesOf(schema) {
  if (Array.isArray(schema?.enum) && schema.enum.length) {
    return schema.enum
      .filter(value => ['string', 'number', 'boolean'].includes(typeof value))
      .map(value => ({ value, label: schema.labels?.[value] }));
  }
  if (typeOfSchema(schema) === 'boolean') return [{ value: true }, { value: false }];
  return null;
}

/** Names a template reads as its own words, so no value can have them. */
export const TEMPLATE_WORDS = Object.freeze(['this', 'else']);

/** `{{name}}` and `{{#each name}}` in a text: the first segment of each path. */
const PLACEHOLDER = /(\{\{\s*(?:#(?:each|if|unless)\s+)?)([A-Za-z_][A-Za-z0-9_-]*)[^{}]*\}\}/g;

/**
 * The names a text uses that no value has.
 *
 * @param {string} text
 * @param {Object} [values] - The step's named values.
 * @returns {string[]}
 */
export function missingValuesOf(text, values = {}) {
  const names = [...String(text || '').matchAll(PLACEHOLDER)].map(match => match[2]);
  return [...new Set(names)].filter(
    name => !TEMPLATE_WORDS.includes(name) && !Object.hasOwn(values, name)
  );
}

/** A text with every use of a value's name replaced by its new name. */
export function renameInText(text, from, to) {
  return String(text ?? '').replace(PLACEHOLDER, (match, opening, name) =>
    name === from ? `${opening}${to}${match.slice(opening.length + name.length)}` : match
  );
}

/** A name out of any text: letters, digits and `_`, not starting with a digit. */
export function nameFromText(text, fallback = 'value') {
  const clean = String(text || '')
    .replace(/ß/g, 'ss')
    .replace(/[äÄ]/g, 'ae')
    .replace(/[öÖ]/g, 'oe')
    .replace(/[üÜ]/g, 'ue')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  if (!clean) return fallback;
  return /^\d/.test(clean) ? `_${clean}` : clean;
}

/** A name no other entry has: itself, or with a number behind it. */
export function uniqueName(name, taken) {
  const used = new Set(taken);
  if (!used.has(name)) return name;
  for (let number = 2; ; number += 1) {
    if (!used.has(`${name}_${number}`)) return `${name}_${number}`;
  }
}

/**
 * The name a value gets when it is inserted into a text: the field, the input
 * or the step it comes from.
 */
export function nameOfReference(reference) {
  const parts = String(reference).split('.');
  if (parts[0] === 'input') return parts.at(-1);
  if (parts[0] === 'item') return parts.length > 1 ? parts.at(-1) : 'entry';
  if (parts[0] === 'steps' || parts[0] === 'previous') {
    const field = parts.slice(3);
    // The plain result of a step is named after the step, a field after itself.
    const name = field.length > 1 ? field.at(-1) : parts[1];
    return parts[0] === 'previous' ? `previous_${name}` : name;
  }
  return parts.at(-1);
}

/** What a template writes for one entry of a list: its text, or its single values in a row. */
function entryTemplate(schema) {
  const values = fieldsBelow(schema)
    .filter(([, field]) => field && !['array', 'object'].includes(typeOfSchema(field)))
    .map(([path]) => path.join('.'));
  const text = ['text', 'artifact.text'].find(path => values.includes(path));
  if (text) return `{{this.${text}}}\n`;
  return `- ${values.length ? values.map(path => `{{this.${path}}}`).join(' · ') : '{{this}}'}`;
}

/**
 * What "Insert a value" writes into a template that is filled without a model
 * (Write result, the question of Ask a person): a list becomes one line or
 * paragraph per entry instead of raw data.
 *
 * @param {string} name - The name the value has in the text.
 * @param {Object|null} schema - What the value looks like.
 * @returns {string}
 */
export function templateOfValue(name, schema) {
  if (typeOfSchema(schema) !== 'array') return `{{${name}}}`;
  return `{{#each ${name}}}\n${entryTemplate(schema.items)}\n{{/each}}\n`;
}
