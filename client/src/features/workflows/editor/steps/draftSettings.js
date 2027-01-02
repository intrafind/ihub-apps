// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { missingActionInputs } from './stepCatalog';
import { missingFieldsOf } from './stepListModel';
import { knownValuesOf, schemaOfReference, typeOfSchema } from './stepValues';
import { storedName } from '../../../../../../shared/workflowNames.js';
import { fieldTypeOf } from './fieldSchemas';

/**
 * The settings of the steps a conversation writes
 * (`server/services/userWorkflows/workflowDraftFields.js`), put on the steps.
 * The model names what a step reads by the title or id of a step above it, or
 * by a Start input; this module finds that step and writes the reference. A
 * name that fits nothing above leaves the field empty, so the step says that it
 * is not finished.
 *
 * @module features/workflows/editor/steps/draftSettings
 */

/** The engine kinds of the steps a conversation may add besides the simple ones. */
export const DRAFT_KINDS = Object.freeze({
  extract: 'extract',
  check: 'check',
  ask: 'ask-person',
  branch: 'branch',
  action: 'action'
});

/** The schema of each type of field. */
const FIELD_SCHEMAS = Object.freeze({
  yesno: () => ({ type: 'boolean' }),
  text: () => ({ type: 'string' }),
  number: () => ({ type: 'number' }),
  choice: ({ options }) => ({ type: 'string', enum: options || [] }),
  list: () => ({ type: 'array', items: { type: 'string' } })
});

/** The name under which a question reads the text it shows. */
const TEXT = 'text';
const TEXT_PLACE = `{{${TEXT}}}`;

const without = (step, ...fields) => {
  const next = { ...step };
  for (const field of fields) delete next[field];
  return next;
};

/** A field or nothing: an empty list takes it away. */
const withList = (step, field, list) =>
  list.length ? { ...step, [field]: list } : without(step, field);

/**
 * The JSON schema of a list of fields. A field that keeps its type keeps what
 * else it says, and one that was optional stays so; the rest of the schema stays.
 */
function schemaOfFields(fields, old) {
  const before = old?.properties || {};
  const required = new Set(old?.required || []);
  return {
    ...old,
    type: 'object',
    properties: Object.fromEntries(
      fields.map(field => {
        const schema = FIELD_SCHEMAS[field.type](field);
        const same =
          Object.hasOwn(before, field.name) &&
          (fieldTypeOf(before[field.name]) === fieldTypeOf(schema) ||
            (field.type === 'number' && before[field.name].type === 'integer'));
        if (!same) return [field.name, schema];
        return [
          field.name,
          field.type === 'choice'
            ? { ...before[field.name], enum: schema.enum }
            : before[field.name]
        ];
      })
    ),
    required: fields
      .map(field => field.name)
      .filter(name => !Object.hasOwn(before, name) || required.has(name))
  };
}

/** The options of a question: one whose label or value is still there stays as it is. */
function optionsOf(texts, old, language) {
  return texts.map(
    text =>
      (old || []).find(
        option =>
          option.value === text ||
          option.label === text ||
          (option.label && Object.values(option.label).includes(text))
      ) || { value: text, label: { [language]: text } }
  );
}

/**
 * A step with the settings a draft entry writes that name no other step.
 *
 * @param {Object} step
 * @param {Object} item - The entry of the draft.
 * @param {string} language
 * @returns {Object} The same step when the entry changes nothing.
 */
export function withDraftSettings(step, item, language) {
  let next = step;
  if (step.kind === 'agent-step') {
    if (item.tools) next = withList(next, 'tools', item.tools);
    if (item.skills) next = withList(next, 'skills', item.skills);
    if (item.fields) {
      next = item.fields.length
        ? { ...next, outputSchema: schemaOfFields(item.fields, step.outputSchema) }
        : without(next, 'outputSchema');
    }
  }
  if (step.kind === 'extract') {
    if (item.task) next = { ...next, instructions: item.task };
    if (item.fields?.length) next = { ...next, schema: schemaOfFields(item.fields, step.schema) };
  }
  if (step.kind === 'check' && item.criteria) {
    const textOf = entry => (typeof entry === 'string' ? entry : entry.text);
    const criteria = item.criteria.map(
      text => (step.criteria || []).find(entry => textOf(entry) === text) ?? text
    );
    next = { ...next, criteria };
  }
  if (step.kind === 'ask-person') {
    if (item.question) {
      // The text the question shows stays in it.
      const shows = step.answer !== 'review' && step.question.includes(TEXT_PLACE);
      const question =
        shows && !item.question.includes(TEXT_PLACE)
          ? `${item.question}\n\n${TEXT_PLACE}`
          : item.question;
      next = { ...next, question };
    }
    if (item.answer && item.answer !== (step.answer || 'text')) {
      next = { ...next, answer: item.answer };
      if (item.answer === 'review') next = { ...next, draft: step.draft || '' };
      else next = without(next, 'draft');
      if (item.answer !== 'choice') next = without(next, 'options');
    }
    if (item.options) next = { ...next, options: optionsOf(item.options, step.options, language) };
  }
  if (step.kind === 'action' && item.action) {
    // The inputs belong to the action: another one has its own.
    next = without({ ...next, action: item.action }, 'with');
  }
  return JSON.stringify(next) === JSON.stringify(step) ? step : next;
}

/**
 * The Start step with the inputs a draft adds or changes.
 *
 * @param {Object} start
 * @param {Object[]} [inputs]
 * @param {string} language
 * @returns {Object} The same step when nothing changes.
 */
export function withDraftInputs(start, inputs, language) {
  if (!start || !inputs?.length) return start;
  const next = { ...start.inputs };
  for (const { name, type, label, required, options } of inputs) {
    const old = Object.hasOwn(next, name) ? next[name] : null;
    if (!old && !type) continue;
    const input = old ? { ...old } : { type };
    if (label) {
      const others = old?.label && typeof old.label === 'object' ? old.label : {};
      input.label = { ...others, [language]: label };
    }
    if (required !== undefined) input.required = required;
    if (options) {
      input.options = options;
      // A default that is no longer a choice would be refused.
      if (input.default !== undefined && !options.includes(input.default)) delete input.default;
    }
    next[name] = input;
  }
  return JSON.stringify(next) === JSON.stringify(start.inputs || {})
    ? start
    : { ...start, inputs: next };
}

const sameText = (one, other) =>
  typeof one === 'string' && one.trim().toLowerCase() === other.trim().toLowerCase();

const isNamed = (value, name) =>
  sameText(value, name) ||
  (Boolean(value) &&
    typeof value === 'object' &&
    Object.values(value).some(text => sameText(text, name)));

/** The output each kind gives when no field of it is named. */
const MAIN_OUTPUTS = Object.freeze({
  'find-documents': 'documents',
  'for-each': 'items',
  extract: 'records',
  'ask-person': 'answer',
  check: 'verdict',
  action: 'result',
  'write-result': 'artifact'
});

/** The text a step gives that can be graded, shown or approved, or null. */
function textReferenceOf(step) {
  if (step.kind === 'agent-step' || (step.kind === 'ask-person' && step.answer === 'review')) {
    return `steps.${step.id}.output.text`;
  }
  return step.kind === 'check' ? `steps.${step.id}.output.value` : null;
}

/**
 * The reference of a step's result, or of a field of it. Null for a field the
 * result does not have, and for a step that gives none (a Branch).
 */
function referenceOfStep(step, field) {
  const output = `steps.${step.id}.output`;
  if (step.kind === 'agent-step') {
    const schema = step.outputSchema;
    const root = field?.split('.')[0];
    // A schema written by hand may not say which fields there are.
    if (root && schema && (!schema.properties || Object.hasOwn(schema.properties, root))) {
      return `${output}.data.${field}`;
    }
    return !field || field === 'text' ? `${output}.text` : null;
  }
  const main = MAIN_OUTPUTS[step.kind];
  if (!main) return null;
  if (!field || field === main) return `${output}.${main}`;
  switch (step.kind) {
    // One value, whatever the draft calls it, and the text it is about.
    case 'ask-person':
    case 'check':
      return (['text', 'value'].includes(field) && textReferenceOf(step)) || `${output}.${main}`;
    case 'action':
      return `${output}.${main}.${field}`;
    case 'write-result':
      return ['name', 'text'].includes(field) ? `${output}.${main}.${field}` : null;
    default:
      // A list has no fields, only entries by their place.
      return /^\d+(\.|$)/.test(field) ? `${output}.${main}.${field}` : null;
  }
}

/** Where a step of the list stands, for finding what it may read. */
function readerOf(steps, id, mayRead) {
  const at = steps.findIndex(step => step.id === id);
  const reader = steps[at];
  const own = reader.parent ?? null;
  const above = steps
    .slice(0, at)
    .filter(step => step.kind !== 'start' && mayRead(reader, { from: step.id }));
  return {
    reader,
    /** The steps whose result it may read, the nearest first. */
    near: above.filter(step => !step.parent || step.parent === own).reverse(),
    above: [...above].reverse(),
    inputs: steps.find(step => step.kind === 'start')?.inputs || {}
  };
}

/** The reference a draft's `{ from, field }` names, or null. */
function resolve(place, source) {
  if (!source?.from) return null;
  const { reader, near, above, inputs } = place;
  const { from, field } = source;
  const entry = () => ['item', field].filter(Boolean).join('.');
  const step =
    above.find(({ id }) => id === from) || above.find(({ title }) => isNamed(title, from));
  if (step) {
    // A step cannot wait for the For each it is in: of that it reads the current entry.
    if (step.id === reader.parent) return entry();
    if (near.includes(step)) return referenceOfStep(step, field);
    // Inside a For each only its own steps are read: outside, what it collected.
    const loop = near.find(({ id }) => id === step.parent);
    const whole = !field || field === 'text' || field === MAIN_OUTPUTS[step.kind];
    return loop && whole ? referenceOfStep(loop) : null;
  }
  // By its name, its label, or the name the draft gave it before it was stored.
  const names = Object.keys(inputs);
  const input =
    names.find(name => sameText(name, from) || isNamed(inputs[name]?.label, from)) ??
    names.find(name => sameText(name, storedName(from)));
  if (input) return [`input.${input}`, field].filter(Boolean).join('.');
  if (reader.parent && sameText('entry', from)) return entry();
  return null;
}

/** The text a question or a Check is about: the one named, else the nearest above. */
function textAbout(place, named) {
  if (named) {
    const reference = resolve(place, { from: named });
    const id = /^steps\.([^.]+)\./.exec(reference || '')?.[1];
    const step = place.near.find(entry => entry.id === id);
    return (step && textReferenceOf(step)) || reference;
  }
  const { reader, near, inputs } = place;
  const candidates = near.filter(step => step.kind !== 'check' && textReferenceOf(step));
  if (reader.parent) {
    const inBody = candidates.find(step => step.parent === reader.parent);
    return inBody ? textReferenceOf(inBody) : reader.kind === 'check' ? 'item' : null;
  }
  if (candidates.length) return textReferenceOf(candidates[0]);
  const input = Object.keys(inputs).find(name => inputs[name]?.type === 'text');
  return input ? `input.${input}` : null;
}

/** The documents an Extract reads: the entry of its For each, else the nearest found or uploaded. */
function documentsAbout({ reader, near, inputs }) {
  if (reader.parent) return 'item';
  const found = near.find(step => step.kind === 'find-documents');
  if (found) return `steps.${found.id}.output.documents`;
  const files = Object.keys(inputs).find(name => inputs[name]?.type === 'files');
  return files ? `input.${files}` : '';
}

const YES = new Set(['true', 'yes', 'ja', 'approve', 'approved', 'pass', 'passed']);
const NO = new Set(['false', 'no', 'nein', 'reject', 'rejected', 'fail', 'failed']);

/**
 * A compared value as the result has it: one of its known values by value or
 * label (for a yes or no of two values, the first or the second), a number for
 * a number.
 */
function comparedValue(schema, value) {
  const known = knownValuesOf(schema);
  if (known) {
    const text = String(value);
    const match = known.find(
      entry => sameText(String(entry.value), text) || isNamed(entry.label, text)
    );
    if (match) return match.value;
    const word = text.trim().toLowerCase();
    if (known.length === 2 && YES.has(word)) return known[0].value;
    if (known.length === 2 && NO.has(word)) return known[1].value;
    return value;
  }
  const number = ['number', 'integer'].includes(typeOfSchema(schema));
  return number && value !== '' && Number.isFinite(Number(value)) ? Number(value) : value;
}

/** The stored condition of a draft's `if`, or null when it names nothing above. */
function conditionOf(steps, place, condition) {
  const ref = resolve(place, condition);
  if (!ref) return null;
  const schema = schemaOfReference({ steps }, ref, place.reader);
  const { is, isNot, contains, over, under } = condition;
  if (over !== undefined) return { greater: [{ ref }, over] };
  if (under !== undefined) return { less: [{ ref }, under] };
  if (contains !== undefined) return { contains: [{ ref }, contains] };
  const compared = is ?? isNot;
  if (compared === undefined) {
    // "If the check" alone: that it passed, that the person said yes.
    const known = knownValuesOf(schema);
    const decides =
      known?.length === 2 &&
      (schema.check || known[0].value === true || known[0].value === 'approve');
    return decides ? { equals: [{ ref }, known[0].value] } : { exists: { ref } };
  }
  const value = comparedValue(schema, compared);
  if (is !== undefined && typeOfSchema(schema) === 'array') return { contains: [{ ref }, value] };
  return { [is !== undefined ? 'equals' : 'notEquals']: [{ ref }, value] };
}

/**
 * The inputs of an action with the values a draft gives. A name that fits
 * nothing above leaves its input empty: the value before it was to be replaced.
 */
function valuesOf(place, old, values, miss) {
  const one = value => {
    if (!value || typeof value !== 'object') return value;
    const ref = resolve(place, value);
    if (!ref) miss();
    return ref ? { ref } : undefined;
  };
  const next = { ...old };
  for (const [name, value] of Object.entries(values)) {
    const taken = Array.isArray(value)
      ? value.map(one).filter(entry => entry !== undefined)
      : one(value);
    if (taken === undefined || (Array.isArray(taken) && !taken.length)) delete next[name];
    else next[name] = taken;
  }
  return next;
}

/** A question that no longer shows a text: the one it was to show is not above it. */
function withoutText(step) {
  const { [TEXT]: _, ...variables } = step.variables || {};
  const plain = text => text.replaceAll(TEXT_PLACE, '').trim();
  return {
    ...(Object.keys(variables).length ? { ...step, variables } : without(step, 'variables')),
    question: plain(step.question),
    ...(step.answer === 'review' ? { draft: plain(step.draft || '') } : {})
  };
}

/**
 * A step with what its draft entry says it reads.
 *
 * @param {Object[]} steps - All steps, in list order, with their Branch arms.
 * @param {string} id
 * @param {Object} item - The entry of the draft.
 * @param {(reader: Object, entry: {from: string}) => boolean} mayRead
 * @param {boolean} isNew
 * @param {() => void} [miss] - Called when the entry names something that is not above the step.
 *   The field is then empty, also when it had a value: the draft was to replace it.
 * @returns {Object} The same step when nothing changes.
 */
export function withDraftSources(steps, id, item, mayRead, isNew, miss = () => {}) {
  const place = readerOf(steps, id, mayRead);
  const step = place.reader;
  switch (step.kind) {
    case 'extract':
      return isNew ? { ...step, documents: documentsAbout(place) } : step;
    case 'check': {
      if (!isNew && !item.of) return step;
      const target = textAbout(place, item.of);
      if (item.of && !target) miss();
      return target || item.of ? { ...step, target: target || '' } : step;
    }
    case 'ask-person': {
      const approves = step.answer === 'review' && !step.draft;
      if (!item.of && !approves) return step;
      const ref = textAbout(place, item.of);
      if (!ref && !item.of) return step;
      if (!ref) {
        miss();
        return withoutText(step);
      }
      const next = { ...step, variables: { ...step.variables, [TEXT]: { ref } } };
      if (step.answer === 'review') return { ...next, draft: step.draft || TEXT_PLACE };
      return step.question.includes(TEXT_PLACE)
        ? next
        : { ...next, question: `${step.question}\n\n${TEXT_PLACE}` };
    }
    case 'branch': {
      if (!item.if) return step;
      const when = conditionOf(steps, place, item.if);
      if (!when) miss();
      return { ...step, when: when || { exists: { ref: '' } } };
    }
    case 'action': {
      if (!item.with) return step;
      const values = valuesOf(place, step.with, item.with, miss);
      return Object.keys(values).length ? { ...step, with: values } : without(step, 'with');
    }
    default:
      return step;
  }
}

/** The condition that holds when another one does not. */
function opposite(when) {
  const [operator] = Object.keys(when);
  if (operator === 'equals') return { notEquals: when.equals };
  if (operator === 'notEquals') return { equals: when.notEquals };
  return operator === 'not' ? when.not : { not: when };
}

/** A Branch with steps only for "no", turned round: a Branch needs a step for "yes". */
export function turnedBranch(step) {
  if (step.ifTrue?.length || !step.ifFalse?.length) return step;
  const isSet = Object.keys(step.when)[0] !== 'exists' || step.when.exists?.ref;
  return {
    ...without(step, 'ifFalse'),
    when: isSet ? opposite(step.when) : step.when,
    ifTrue: step.ifFalse
  };
}

/**
 * The steps among `ids` that cannot run yet: a field or an input of their
 * action is empty.
 *
 * @param {Object} workflow
 * @param {string[]} ids
 * @param {Object[]|null} [tools=null] - The catalog's tools, for the inputs of an action.
 * @param {string[]} [missed=[]] - The steps an answer left a field of empty, also one they can
 *   run without (`applyWorkflowDraft`).
 * @returns {Object[]}
 */
export function unfinishedSteps(workflow, ids, tools = null, missed = []) {
  const asked = new Set(ids);
  return (workflow?.steps || []).filter(
    step =>
      missed.includes(step.id) ||
      (asked.has(step.id) &&
        (missingFieldsOf(step).length > 0 || missingActionInputs(step, tools).length > 0))
  );
}
