// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The simple steps of a personal workflow (#3774, #3780): a person writes
 * what each step should do, in words, and the editor does the wiring. No
 * step shows a reference, a template or a variable; this module writes them
 * from the list order after every change ({@link wireSimpleSteps}):
 *
 * - A **For each** goes through the nearest list above it: the documents a
 *   Find documents step found, the entries of a For each, the records of an
 *   Extract, or a Start input of type list or files.
 * - An **Ask the assistant** step reads every result above it as named values,
 *   which the model gets as data: the Start inputs, the documents found, the
 *   answers a For each collected. The answers of the Agent steps above it are
 *   already in its conversation, so they are not repeated. Inside a For each it
 *   also reads the current entry (`entry`) and the answers of the steps above
 *   it in the same entry.
 * - A **Write a report** step is an Ask the assistant step whose answer is a
 *   result of the run (`results.<name>` = `steps.<id>.output.text`).
 * - A For each whose last step is an Agent step collects that step's answers,
 *   so the step after it reads one answer per entry.
 *
 * The stored workflow is an ordinary version 2 definition: the engine, the run
 * view and the admin editors read it as they read any other.
 */

import { addStep, listOf } from './stepListModel';

/** The choices of the simple Add step menu, in their order. */
export const SIMPLE_CHOICES = Object.freeze([
  { key: 'find', kind: 'find-documents' },
  { key: 'forEach', kind: 'for-each' },
  { key: 'assistant', kind: 'agent-step' },
  { key: 'report', kind: 'agent-step', report: true }
]);

/** The simple choices a For each body offers: no For each inside a For each, no report. */
export const SIMPLE_BODY_CHOICES = Object.freeze(
  SIMPLE_CHOICES.filter(choice => choice.kind !== 'for-each' && !choice.report)
);

/** The kinds the simple view shows in words; the others keep their full forms. */
export const SIMPLE_KINDS = Object.freeze(['start', 'find-documents', 'for-each', 'agent-step']);

/** The list a step gives to the steps below it, as a reference, or null. */
const LIST_OUTPUTS = Object.freeze({
  'find-documents': 'documents',
  'for-each': 'items',
  extract: 'records'
});

const isTopLevel = step => step.parent === undefined || step.parent === null;

/** The reference of a report answer. */
const reportReference = id => `steps.${id}.output.text`;

/**
 * Whether a step is a Write a report step: a top-level Agent step whose answer
 * is a result of the run.
 *
 * @param {Object} workflow
 * @param {Object} step
 * @returns {boolean}
 */
export function isReportStep(workflow, step) {
  if (step?.kind !== 'agent-step' || !isTopLevel(step)) return false;
  return Object.values(workflow?.results || {}).includes(reportReference(step.id));
}

/** The simple name of a step's kind, as a key under `workflows.simpleSteps.kinds`. */
export function simpleKindKey(workflow, step) {
  switch (step?.kind) {
    case 'find-documents':
      return 'find';
    case 'for-each':
      return 'forEach';
    case 'agent-step':
      return isReportStep(workflow, step) ? 'report' : 'assistant';
    case 'start':
      return 'start';
    default:
      return null;
  }
}

/** A free result name for a new report: `report`, `report_2`, … */
function reportName(results) {
  if (!Object.hasOwn(results, 'report')) return 'report';
  let number = 2;
  while (Object.hasOwn(results, `report_${number}`)) number += 1;
  return `report_${number}`;
}

/** A step from a Start input, a step's list or a step's answer, that later steps read. */
function producer(name, ref, isList) {
  return { name, ref, isList };
}

/** The Start inputs as values later steps read. */
function inputProducers(steps) {
  const start = steps.find(step => step.kind === 'start');
  return Object.entries(start?.inputs || {}).map(([name, input]) =>
    producer(name, `input.${name}`, input?.type === 'lines' || input?.type === 'files')
  );
}

/** The value a step gives to the steps below it, or null. */
function outputOf(step) {
  const field = LIST_OUTPUTS[step.kind];
  return field ? producer(step.id, `steps.${step.id}.output.${field}`, true) : null;
}

/** Named values from producers: `{ name: { ref } }`, undefined when there are none. */
function valuesOf(producers) {
  if (!producers.length) return undefined;
  return Object.fromEntries(producers.map(entry => [entry.name, { ref: entry.ref }]));
}

/** A step with `field` set, or without it when the value is undefined. */
function withField(step, field, value) {
  const next = { ...step };
  if (value === undefined) delete next[field];
  else next[field] = value;
  return next;
}

/**
 * Writes the references of the simple steps from the list order. Steps of the
 * other kinds keep their own; a step is returned unchanged when nothing about
 * it changed, so a re-render sees the same object.
 *
 * @param {Object} workflow
 * @returns {Object} The workflow with its simple steps wired.
 */
export function wireSimpleSteps(workflow) {
  const steps = workflow?.steps || [];
  const wired = new Map();
  const set = (step, next) => {
    if (JSON.stringify(next) !== JSON.stringify(step)) wired.set(step.id, next);
  };
  const above = inputProducers(steps);

  for (const step of listOf(steps)) {
    if (step.kind === 'agent-step') {
      set(step, withField(step, 'variables', valuesOf(above)));
    } else if (step.kind === 'for-each') {
      const list = above.findLast(entry => entry.isList);
      let loop = withField(step, 'items', list ? list.ref : '');
      const body = listOf(steps, step.id);
      const inside = [...above, producer('entry', 'item', false)];
      for (const bodyStep of body) {
        if (bodyStep.kind === 'agent-step') {
          set(bodyStep, withField(bodyStep, 'variables', valuesOf(inside)));
          inside.push(producer(bodyStep.id, `steps.${bodyStep.id}.output.text`, false));
        } else {
          const output = outputOf(bodyStep);
          if (output) inside.push(output);
        }
      }
      const last = body.at(-1);
      const collected = /^steps\.([^.]+)\./.exec(loop.collect || '')?.[1];
      if (last?.kind === 'agent-step') loop = { ...loop, collect: `steps.${last.id}.output.text` };
      else if (loop.collect && !body.some(bodyStep => bodyStep.id === collected)) {
        loop = withField(loop, 'collect', undefined);
      }
      set(step, loop);
    }
    const output = outputOf(step);
    if (output) above.push(output);
  }

  if (!wired.size) return workflow;
  return { ...workflow, steps: steps.map(step => wired.get(step.id) ?? step) };
}

/**
 * The workflow without the references the editor wrote, so that a move or a
 * removal is not refused for a reference no person chose. The caller wires the
 * result again ({@link wireSimpleSteps}).
 *
 * @param {Object} workflow
 * @returns {Object}
 */
export function unwireSimpleSteps(workflow) {
  const steps = (workflow?.steps || []).map(step => {
    if (step.kind === 'agent-step') return withField(step, 'variables', undefined);
    if (step.kind === 'for-each') {
      return withField(withField(step, 'collect', undefined), 'items', '');
    }
    return step;
  });
  return { ...workflow, steps };
}

/**
 * Adds one simple step at the end of a list and wires the workflow.
 *
 * @param {Object} workflow
 * @param {{kind: string, report?: boolean}} choice - One of {@link SIMPLE_CHOICES}.
 * @param {string|null} [parent=null] - The For each whose body gets the step.
 * @returns {{workflow: Object, id: string}|{error: Object}}
 */
export function addSimpleStep(workflow, choice, parent = null) {
  const result = addStep(workflow, choice.kind, parent);
  if (result.error) return result;
  let next = result.workflow;
  if (choice.kind === 'find-documents') {
    // The steps below read what a document says, not only its title.
    next = {
      ...next,
      steps: next.steps.map(step =>
        step.id === result.id ? { ...step, content: 'full', limit: 20 } : step
      )
    };
  }
  if (choice.report) {
    const results = { ...next.results };
    results[reportName(results)] = reportReference(result.id);
    next = { ...next, results };
  }
  return { workflow: wireSimpleSteps(next), id: result.id };
}

/**
 * What a simple step reads, as the references it was wired with.
 *
 * @param {Object} step
 * @returns {string[]}
 */
export function readsOfSimpleStep(step) {
  if (step?.kind === 'for-each') return step.items ? [step.items] : [];
  return Object.values(step?.variables || {})
    .map(value => (value && typeof value === 'object' ? value.ref : null))
    .filter(Boolean);
}

/** The fields of a drafted step (`POST /api/user-workflows/_draft-steps`) on the step it adds. */
function draftFields(step, draft, language) {
  const next = { ...step };
  if (draft.title) next.title = { [language]: draft.title };
  if (draft.kind === 'find') next.queries = [draft.lookFor];
  if (draft.kind === 'assistant' || draft.kind === 'report') next.instructions = draft.task;
  return next;
}

/**
 * Adds drafted steps at the end of a list, wired like steps added by hand. A
 * For each brings the steps inside it.
 *
 * @param {Object} workflow
 * @param {Array<Object>} drafts - `steps` of the draft: `{ kind, title, lookFor|task|inside }`.
 * @param {string|null} [parent=null] - The For each whose body gets the steps.
 * @param {string} [language='en'] - The language of the titles.
 * @returns {{workflow: Object, ids: string[]}} The workflow and the ids of the steps added.
 */
export function applyDraftSteps(workflow, drafts, parent = null, language = 'en') {
  let next = workflow;
  const ids = [];
  for (const draft of drafts || []) {
    const choice = SIMPLE_CHOICES.find(entry => entry.key === draft?.kind);
    if (!choice || (parent && !SIMPLE_BODY_CHOICES.includes(choice))) continue;
    const result = addSimpleStep(next, choice, parent);
    if (result.error) continue;
    const added = result.workflow.steps.find(step => step.id === result.id);
    next = {
      ...result.workflow,
      steps: result.workflow.steps.map(step =>
        step.id === result.id ? draftFields(added, draft, language) : step
      )
    };
    ids.push(result.id);
    if (draft.kind === 'forEach') {
      const inner = applyDraftSteps(next, draft.inside, result.id, language);
      next = inner.workflow;
      ids.push(...inner.ids);
    }
  }
  return { workflow: wireSimpleSteps(next), ids };
}
