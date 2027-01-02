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
 * - An **Agent step** reads every result above it as named values,
 *   which the model gets as data: the Start inputs, the documents found, the
 *   answers a For each collected, the answer or the approved text of an Ask a
 *   person step and the result of an Action. What a step in a Branch arm gives
 *   goes only to steps of the same arm: a reader is skipped with the step it
 *   reads. The answers of the Agent steps above it are
 *   already in its conversation, so they are not repeated. Inside a For each it
 *   also reads the current entry (`entry`) and the answers of the steps above
 *   it in the same entry.
 * - A **Write a report** step is an Agent step whose answer is a
 *   result of the run (`results.<name>` = `steps.<id>.output.text`).
 * - A For each collects the last text its body makes, an Agent step's answer or
 *   the text a person approved, so the step after it reads one per entry.
 *
 * The stored workflow is an ordinary version 2 definition: the engine, the run
 * view and the admin editors read it as they read any other.
 */

import { branchArms } from '../../../../../../shared/workflowBranches.js';
import {
  DRAFT_KINDS,
  turnedBranch,
  withDraftInputs,
  withDraftSettings,
  withDraftSources
} from './draftSettings';
import {
  addStep,
  defaultsOf,
  duplicateStep,
  listOf,
  newStepId,
  normalizeStepWorkflow,
  readsOf
} from './stepListModel';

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
  // A picked search or project is read by Find documents, not handed to the assistant.
  return Object.entries(start?.inputs || {})
    .filter(([, input]) => input?.type !== 'search' && input?.type !== 'project')
    .map(([name, input]) =>
      producer(name, `input.${name}`, input?.type === 'lines' || input?.type === 'files')
    );
}

/** Whether a person approves a text in a step, and may change it. */
const isApproval = step => step.kind === 'ask-person' && step.answer === 'review';

/** The value a step gives to the steps below it, or null. */
function outputOf(step) {
  const give = (name, field, isList = false) => ({
    ...producer(name, `steps.${step.id}.output.${field}`, isList),
    from: step.id
  });
  // Named as approved: the model also sees the text as it was before.
  if (isApproval(step)) return give(`approved_${step.id}`, 'text');
  if (step.kind === 'ask-person') return give(step.id, 'answer');
  if (step.kind === 'action') return give(step.id, 'result');
  const field = LIST_OUTPUTS[step.kind];
  return field ? give(step.id, field, true) : null;
}

/** Whether a step makes a text a For each can collect. */
const makesText = step => step.kind === 'agent-step' || isApproval(step);

/**
 * Whether a step may be given the value of another: that one is in no Branch
 * arm the step is not in itself. Else the step would be skipped with it.
 *
 * @param {Object[]} steps
 * @returns {(reader: Object, entry: {from?: string}) => boolean}
 */
function armCheck(steps) {
  const arms = branchArms(steps);
  const byId = new Map(steps.map(step => [step.id, step]));
  const around = id => {
    const found = new Set();
    const seen = new Set();
    let current = id;
    while (current && !seen.has(current)) {
      seen.add(current);
      const own = arms.get(current);
      if (own) found.add(`${own.branch}:${own.arm}`);
      current = own?.branch ?? byId.get(current)?.parent;
    }
    return found;
  };
  return (reader, entry) => {
    if (!entry.from) return true;
    const own = around(reader.id);
    return [...around(entry.from)].every(arm => own.has(arm));
  };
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

/** The value of the entry a For each is at, inside its body. */
const ENTRY = producer('entry', 'item', false);

/**
 * Every value the editor could ever name, by name: the Start inputs, the
 * lists steps give, the entry of a For each and the answers of the steps in
 * a For each body.
 */
function editorNames(steps) {
  const names = new Map([[ENTRY.name, ENTRY.ref]]);
  for (const entry of inputProducers(steps)) names.set(entry.name, entry.ref);
  for (const step of steps) {
    const output = outputOf(step);
    if (output) names.set(output.name, output.ref);
    if (step.kind === 'agent-step' && !isTopLevel(step)) {
      names.set(step.id, `steps.${step.id}.output.text`);
    }
  }
  return names;
}

/**
 * Whether the variables of an Agent step are ones the editor writes: each
 * names a value the editor could give, by the editor's name for it. A step
 * wired by hand (in the full editor, through the API, or in an older
 * workflow) keeps its own: the editor never rewires it.
 */
function variablesByEditor(step, names) {
  return Object.entries(step.variables || {}).every(
    ([name, value]) =>
      value && typeof value === 'object' && names.has(name) && value.ref === names.get(name)
  );
}

/**
 * The list each top-level For each goes through, in list order, and whether
 * the editor chose it: the nearest list above that no For each above went
 * through yet. A For each that goes through another one was set by hand and
 * keeps it.
 *
 * @returns {Map<string, {own: boolean, list: Object|undefined}>}
 */
function loopPlan(steps) {
  const plan = new Map();
  const above = inputProducers(steps);
  const gone = new Set();
  for (const step of listOf(steps)) {
    if (step.kind === 'for-each') {
      const pick = above.findLast(entry => entry.isList && !gone.has(entry.ref));
      const own = !step.items || step.items === pick?.ref;
      const list = own ? pick : above.find(entry => entry.ref === step.items);
      if (list) gone.add(list.ref);
      plan.set(step.id, { own, list, gone: new Set(gone) });
    }
    const output = outputOf(step);
    if (output) above.push(output);
  }
  return plan;
}

/**
 * Writes the references of the simple steps from the list order. Steps of the
 * other kinds, and simple steps wired by hand, keep their own; a step is
 * returned unchanged when nothing about it changed, so a re-render sees the
 * same object.
 *
 * What a step is given stays small: a list a For each went through is not
 * given again, neither to the steps in its body (they get the entry) nor to
 * the steps below it (they get what the For each collected). The values
 * closest to the step come first, so that a long block is cut at the far end.
 *
 * @param {Object} workflow
 * @returns {Object} The workflow with its simple steps wired.
 */
export function wireSimpleSteps(workflow) {
  const steps = workflow?.steps || [];
  const names = editorNames(steps);
  const plan = loopPlan(steps);
  const wired = new Map();
  const set = (step, next) => {
    if (JSON.stringify(next) !== JSON.stringify(step)) wired.set(step.id, next);
  };
  const setVariables = (step, producers) => {
    if (variablesByEditor(step, names))
      set(step, withField(step, 'variables', valuesOf(producers)));
  };
  const above = inputProducers(steps);
  let gone = new Set();
  const mayRead = armCheck(steps);
  const given = (step, list) =>
    list.filter(entry => !gone.has(entry.ref) && mayRead(step, entry)).reverse();

  for (const step of listOf(steps)) {
    if (step.kind === 'agent-step') {
      setVariables(step, given(step, above));
    } else if (step.kind === 'for-each') {
      const { own, list, gone: goneHere } = plan.get(step.id);
      gone = goneHere;
      let loop = own ? withField(step, 'items', list ? list.ref : '') : step;
      const body = listOf(steps, step.id);
      const inside = [...above, ENTRY];
      for (const bodyStep of body) {
        if (bodyStep.kind === 'agent-step') {
          setVariables(bodyStep, given(bodyStep, inside));
          inside.push({
            ...producer(bodyStep.id, `steps.${bodyStep.id}.output.text`, false),
            from: bodyStep.id
          });
        } else {
          const output = outputOf(bodyStep);
          if (output) inside.push(output);
        }
      }
      // What it collects: the last text made in its body, unless set by hand.
      const collected = /^steps\.([^.]+)\.output\.text$/.exec(loop.collect || '')?.[1];
      const collectOwn = !loop.collect || body.some(bodyStep => bodyStep.id === collected);
      const last = body.findLast(makesText);
      if (collectOwn && last) {
        loop = { ...loop, collect: `steps.${last.id}.output.text` };
      } else if (loop.collect && !body.some(bodyStep => bodyStep.id === collected) && collected) {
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
 * removal is not refused for a reference no person chose. A step wired by
 * hand keeps its own. The caller wires the result again ({@link wireSimpleSteps}).
 *
 * @param {Object} workflow
 * @returns {Object}
 */
export function unwireSimpleSteps(workflow) {
  const all = workflow?.steps || [];
  const names = editorNames(all);
  const plan = loopPlan(all);
  const steps = all.map(step => {
    if (step.kind === 'agent-step' && variablesByEditor(step, names)) {
      return withField(step, 'variables', undefined);
    }
    if (step.kind === 'for-each') {
      const own = plan.get(step.id)?.own ?? !step.items;
      const collected = /^steps\.([^.]+)\.output\.text$/.exec(step.collect || '')?.[1];
      const collectOwn =
        !step.collect || listOf(all, step.id).some(entry => entry.id === collected);
      let next = step;
      if (collectOwn) next = withField(next, 'collect', undefined);
      if (own) next = withField(next, 'items', '');
      return next;
    }
    return step;
  });
  return { ...workflow, steps };
}

/** How many documents a simple Find documents step reads for search words. */
export const SIMPLE_FIND_LIMIT = 20;

/**
 * How many documents it reads of a search picked at the start: the most a
 * For each goes through, since the steps below go through all of them.
 */
export const PICKED_SEARCH_LIMIT = 1000;

/**
 * Adds one simple step to a list, at its end or at `place`, and wires the workflow.
 *
 * @param {Object} workflow
 * @param {{kind: string, report?: boolean}} choice - One of {@link SIMPLE_CHOICES}.
 * @param {string|null} [parent=null] - The For each whose body gets the step.
 * @param {{ifinder: boolean, project: boolean}|null} [places=null] - Where documents can be
 *   searched here; null while it is not known.
 * @param {Object} [place] - Where in the list: `before` and `arm` of `addStep`.
 * @returns {{workflow: Object, id: string}|{error: Object}}
 */
export function addSimpleStep(workflow, choice, parent = null, places = null, place = {}) {
  const result = addStep(workflow, choice.kind, parent, place);
  if (result.error) return result;
  let next = result.workflow;
  if (choice.kind === 'find-documents') {
    // The steps below read what a document says, not only its title.
    next = {
      ...next,
      steps: next.steps.map(step =>
        step.id === result.id ? { ...step, content: 'full', limit: SIMPLE_FIND_LIMIT } : step
      )
    };
    if (searchesInProject(places)) {
      next = inProjectOfStart(next, result.id);
    }
  }
  if (choice.report) {
    const results = { ...next.results };
    results[reportName(results)] = reportReference(result.id);
    next = { ...next, results };
  }
  return { workflow: wireSimpleSteps(next), id: result.id };
}

/**
 * Copies a simple step right below it. The copy of a report is a report too:
 * its answer is one more result of the run.
 *
 * @param {Object} workflow
 * @param {string} id
 * @returns {{workflow: Object, id: string}|{error: Object}}
 */
export function duplicateSimpleStep(workflow, id) {
  const step = (workflow?.steps || []).find(entry => entry.id === id);
  const result = duplicateStep(workflow, id);
  if (result.error || !isReportStep(workflow, step)) return result;
  const results = { ...result.workflow.results };
  results[reportName(results)] = reportReference(result.id);
  return { ...result, workflow: { ...result.workflow, results } };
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

/** Whether a new Find documents step searches in a project: iFinder is not set up, projects are. */
const searchesInProject = places => Boolean(places && !places.ifinder && places.project);

/** What Start calls the project it asks for. */
const PROJECT_LABEL = Object.freeze({ en: 'Project', de: 'Projekt' });

/** The name of the first project Start asks for, or null. */
function projectInputOf(steps) {
  const inputs = steps.find(step => step.kind === 'start')?.inputs || {};
  return Object.keys(inputs).find(name => inputs[name]?.type === 'project') ?? null;
}

/**
 * Lets a Find documents step search in the project picked at the start. Start
 * asks for one when it does not yet.
 *
 * @param {Object} workflow
 * @param {string} id - The Find documents step.
 * @returns {Object} The workflow
 */
function inProjectOfStart(workflow, id) {
  const steps = workflow.steps || [];
  let name = projectInputOf(steps);
  const asks = name !== null;
  if (!asks) {
    const taken = steps.find(step => step.kind === 'start')?.inputs || {};
    name = 'project';
    for (let number = 2; Object.hasOwn(taken, name); number += 1) name = `project_${number}`;
  }
  return {
    ...workflow,
    steps: steps.map(step => {
      if (step.id === id) {
        const { search: _search, profile: _profile, ...rest } = step;
        return {
          ...rest,
          source: 'project',
          project: { ref: `input.${name}` },
          limit: PICKED_SEARCH_LIMIT
        };
      }
      if (step.kind !== 'start' || asks) return step;
      const project = { type: 'project', label: { ...PROJECT_LABEL }, required: true };
      return { ...step, inputs: { ...step.inputs, [name]: project } };
    })
  };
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
    if (draft.where === 'project') {
      next = inProjectOfStart(next, result.id);
    }
    ids.push(result.id);
    if (draft.kind === 'forEach') {
      const inner = applyDraftSteps(next, draft.inside, result.id, language);
      next = inner.workflow;
      ids.push(...inner.ids);
    }
  }
  return { workflow: wireSimpleSteps(next), ids };
}

/** The text of a localized value in a language, or ''. */
function textIn(value, language) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') return value[language] ?? '';
  return '';
}

/**
 * A step with the title, search words or task a draft entry changes; the
 * same object when it changes nothing.
 */
function withDraftChanges(old, item, language) {
  let step = old;
  if (item.title && item.title !== textIn(old.title, language)) {
    const titles = old.title && typeof old.title === 'object' ? old.title : {};
    step = { ...step, title: { ...titles, [language]: item.title } };
  }
  // The model sees several searches as one text: that text back changes nothing.
  const queries = Array.isArray(old.queries) ? old.queries : [];
  const sameQuery = queries.join('; ') === item.lookFor;
  if (item.lookFor && old.kind === 'find-documents' && !sameQuery) {
    step = { ...step, queries: [item.lookFor] };
  }
  if (item.task && old.kind === 'agent-step' && item.task !== old.instructions) {
    step = { ...step, instructions: item.task };
  }
  return withDraftSettings(step, item, language);
}

/** The ids of the steps a draft names, at every level. */
function idsInDraft(items, found = new Set()) {
  for (const item of items || []) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.id === 'string') found.add(item.id);
    for (const list of ['inside', 'yes', 'no']) idsInDraft(item[list], found);
  }
  return found;
}

/** The two ways of a Branch: the field of the draft, and the one that is stored. */
const WAYS = Object.freeze([
  ['yes', 'ifTrue'],
  ['no', 'ifFalse']
]);

/**
 * The Branch steps with the steps of each way. A way the draft lists holds what
 * it lists; one it does not list keeps its steps, but for those the draft put
 * into another Branch. A step that had to stay although the draft left it out,
 * or put it where it cannot go (`stayed`), stays in its way, so it never runs unasked.
 */
function withDraftWays(steps, ways, mentioned, stayed) {
  const present = new Set(steps.map(step => step.id));
  const chosen = new Set([...ways.values()].flatMap(way => Object.values(way).flat()));
  return steps.map(step => {
    if (step.kind !== 'branch') return step;
    const next = { ...step };
    for (const [, arm] of WAYS) {
      const listed = ways.get(step.id)?.[arm];
      const before = (step[arm] || []).filter(id => present.has(id) && !chosen.has(id));
      const ids = listed
        ? [...listed, ...before.filter(id => stayed.has(id) || !mentioned.has(id))]
        : before;
      if (ids.length || arm === 'ifTrue') next[arm] = ids;
      else delete next[arm];
    }
    return next;
  });
}

/**
 * The ids of the steps an answer that leaves them out must keep, in list
 * order: `mustKeep`, the steps the model never saw, the steps a kept step
 * reads, and the For each of each of them. Ids already placed are included
 * when another step needs them; the caller skips those.
 */
function stepsToKeep(all, byId, placed, mustKeep, sentSteps) {
  const keepIds = new Set(mustKeep);
  if (sentSteps) {
    const sentKinds = new Map(sentSteps.map(step => [step.id, step.kind]));
    for (const step of all) {
      if (sentKinds.get(step.id) !== step.kind) keepIds.add(step.id);
    }
  }
  const kept = id => placed.has(id) || keepIds.has(id);
  let grew = true;
  while (grew) {
    grew = false;
    for (const step of all) {
      if (!kept(step.id)) continue;
      const needs = [...readsOf(step), ...(step.parent ? [step.parent] : [])];
      for (const id of needs) {
        if (byId.has(id) && !kept(id)) {
          keepIds.add(id);
          grew = true;
        }
      }
    }
  }
  return all.filter(step => keepIds.has(step.id)).map(step => step.id);
}

/** The steps without some of them, also in the ways of the Branch steps. */
function withoutSteps(steps, ids) {
  if (!ids.size) return steps;
  return steps
    .filter(step => !ids.has(step.id))
    .map(step => {
      if (step.kind !== 'branch') return step;
      const ifFalse = (step.ifFalse || []).filter(id => !ids.has(id));
      return withField(
        { ...step, ifTrue: (step.ifTrue || []).filter(id => !ids.has(id)) },
        'ifFalse',
        ifFalse.length ? ifFalse : undefined
      );
    });
}

/** The fields that hold what a simple step reads and collects. */
const WIRED_FIELDS = Object.freeze(['variables', 'items', 'collect']);

/**
 * The steps whose connections someone chose: the editor's own wiring would
 * change them. A workflow of the full editor connects each step by hand.
 */
function handWiredSteps(workflow) {
  const wired = new Map((wireSimpleSteps(workflow).steps || []).map(step => [step.id, step]));
  return new Map(
    (workflow?.steps || []).filter(step => wired.get(step.id) !== step).map(step => [step.id, step])
  );
}

/** The workflow with the connections of `handWired` steps as they were. */
function withHandWiring(workflow, handWired) {
  if (!handWired.size) return workflow;
  const steps = (workflow.steps || []).map(step => {
    const original = handWired.get(step.id);
    if (!original) return step;
    return WIRED_FIELDS.reduce((next, field) => withField(next, field, original[field]), step);
  });
  return { ...workflow, steps };
}

/** A localized text with one language set: the others kept, or dropped with `alone`. */
function localizedWith(value, language, text, alone) {
  const others = !alone && value && typeof value === 'object' ? value : {};
  return { ...others, [language]: text };
}

/**
 * Applies a whole-workflow draft (`POST /api/user-workflows/_draft`) to the
 * workflow as the person has it now. The draft lists every step in order: an
 * entry with an `id` keeps that step (with the title, words and settings it
 * changes; for a For each, the `inside` it changes, and for a Branch the `yes`
 * and `no`, else its steps as they are), an entry with a `kind` adds a new
 * step, and a step the draft leaves out is removed. A draft without steps
 * changes only the name, the description and the Start inputs. The simple
 * steps are wired like steps added by hand; what the other steps read, the
 * draft names and {@link withDraftSources} finds.
 *
 * Only a step the request showed the model can be left out: a step the
 * person added while the answer was on its way stays, at the end of its list.
 * A step the answer put at another level stays where it was. A step that a
 * kept step still reads, and the For each of a kept step, stay too.
 *
 * @param {Object} workflow
 * @param {{steps: Object[]|null, inputs?: Object[], name?: string, description?: string}} draft
 * @param {string} [language='en'] - The language of the titles, the name and the description.
 * @param {Object[]} [sentSteps] - The steps sent with the request; all steps of the workflow
 *   when not given. A step with an id that was not sent, or that now names a step of another
 *   kind, is one the model never saw.
 * @param {Object} [options]
 * @param {boolean} [options.keepHandWiring=false] - Keep the connections of the steps the editor
 *   would wire in another way: for a workflow of the full editor, where a person chose them.
 * @param {boolean} [options.keepLanguages=false] - Keep the name and the description in the
 *   other languages: for a saved workflow, not for the placeholder name of a new one.
 * @returns {{workflow: Object, added: string[], changed: string[], removed: number,
 *   missed: string[]}} `missed`: the steps with a field left empty, because the draft names
 *   something for it that is not above the step.
 */
export function applyWorkflowDraft(
  workflow,
  draft,
  language = 'en',
  sentSteps = null,
  { keepHandWiring = false, keepLanguages = false } = {}
) {
  let next = workflow;
  for (const field of ['name', 'description']) {
    if (!draft?.[field]) continue;
    const text = localizedWith(next[field], language, draft[field], !keepLanguages);
    next = { ...next, [field]: text };
  }
  const handWired = keepHandWiring ? handWiredSteps(next) : new Map();
  if (!Array.isArray(draft?.steps)) {
    const ids = [];
    const steps = (next.steps || []).map(step => {
      if (step.kind !== 'start') return step;
      const start = withDraftInputs(step, draft?.inputs, language);
      if (start !== step) ids.push(step.id);
      return start;
    });
    if (ids.length) next = withHandWiring(wireSimpleSteps({ ...next, steps }), handWired);
    return { workflow: next, added: [], changed: ids, removed: 0, missed: [] };
  }

  const base = withHandWiring(unwireSimpleSteps(next), handWired);
  const all = base.steps || [];
  const byId = new Map(all.map(step => [step.id, step]));
  const out = all
    .filter(step => step.kind === 'start')
    .map(step => withDraftInputs(step, draft.inputs, language));
  const placed = new Set(out.map(step => step.id));
  const mentioned = idsInDraft(draft.steps);
  const added = [];
  // The draft entry of each step it adds or changes, and the ways of each Branch it lists.
  const items = new Map();
  const ways = new Map();
  const inProject = [];
  const results = { ...base.results };
  const push = step => {
    out.push(step);
    placed.add(step.id);
  };
  const listIn = (list, parent) => list.map(item => one(item, parent)).filter(Boolean);
  const placeWays = (id, item, parent) => {
    const listed = {};
    for (const [way, arm] of WAYS) {
      if (Array.isArray(item[way])) listed[arm] = listIn(item[way], parent);
    }
    ways.set(id, listed);
  };

  // Steps the answer cannot remove: ones it put at another level, ones it never saw.
  const mustKeep = new Set();
  /** A step as it is, with the steps in it that the draft names nowhere. */
  const keepWhole = step => {
    if (placed.has(step.id)) return;
    push(step);
    keepInside(step);
  };
  const keepInside = (step, item = {}) => {
    if (step.kind === 'for-each' && !Array.isArray(item.inside)) {
      listOf(all, step.id).forEach(keepWhole);
    }
    if (step.kind !== 'branch') return;
    for (const [way, arm] of WAYS) {
      if (Array.isArray(item[way])) continue;
      for (const id of step[arm] || []) {
        if (byId.has(id) && !mentioned.has(id)) keepWhole(byId.get(id));
      }
    }
  };
  const keep = (item, parent) => {
    const old = byId.get(item.id);
    if (!old || placed.has(old.id)) return null;
    if ((old.parent ?? null) !== parent) {
      mustKeep.add(old.id);
      return null;
    }
    push(withDraftChanges(old, item, language));
    items.set(old.id, item);
    if (old.kind === 'for-each' && Array.isArray(item.inside)) listIn(item.inside, old.id);
    if (old.kind === 'branch') placeWays(old.id, item, parent);
    keepInside(old, item);
    return old.id;
  };

  const create = (item, parent) => {
    const choice = SIMPLE_CHOICES.find(entry => entry.key === item?.kind);
    const kind = choice?.kind ?? DRAFT_KINDS[item?.kind];
    if (!kind || (parent && choice && !SIMPLE_BODY_CHOICES.includes(choice))) return null;
    const id = newStepId([...all, ...out], kind);
    let step = { id, kind, ...(parent ? { parent } : {}), ...defaultsOf(kind) };
    if (kind === 'find-documents') {
      step = { ...step, content: 'full', limit: SIMPLE_FIND_LIMIT };
    }
    push(withDraftSettings(draftFields(step, item, language), item, language));
    added.push(id);
    items.set(id, item);
    if (item.where === 'project') inProject.push(id);
    if (choice?.report) results[reportName(results)] = reportReference(id);
    if (kind === 'for-each') listIn(item.inside || [], id);
    if (kind === 'branch') placeWays(id, item, parent);
    return id;
  };

  const one = (item, parent) => {
    if (!item || typeof item !== 'object') return null;
    return typeof item.id === 'string' ? keep(item, parent) : create(item, parent);
  };

  listIn(draft.steps, null);
  const answered = new Set(placed);
  for (const id of stepsToKeep(all, byId, placed, mustKeep, sentSteps)) {
    if (!placed.has(id)) push(byId.get(id));
  }
  let steps = withDraftWays(out, ways, mentioned, mustKeep);
  const mayRead = armCheck(steps);
  const isNew = new Set(added);
  // What a For each goes through is wired last, but says what its entries hold.
  const lists = new Map(
    wireSimpleSteps({ ...base, steps })
      .steps.filter(step => step.kind === 'for-each')
      .map(step => [step.id, step.items])
  );
  const missed = new Set();
  for (const [id, item] of items) {
    if (lists.has(id)) continue;
    // One after the other: a step below may read a field that one above has only now.
    const known = steps.map(entry =>
      lists.has(entry.id) ? { ...entry, items: lists.get(entry.id) } : entry
    );
    const step = withDraftSources(known, id, item, mayRead, isNew.has(id), () => missed.add(id));
    steps = steps.map(entry => (entry.id === id ? step : entry));
  }
  // A step kept only for one that now reads something else is gone after all.
  const needed = new Set(stepsToKeep(steps, byId, answered, mustKeep, sentSteps));
  const spare = [...placed].filter(id => !answered.has(id) && !needed.has(id));
  steps = withoutSteps(steps, new Set(spare));
  const removed = all.filter(step => !placed.has(step.id)).length + spare.length;
  steps = steps.map(step => (step.kind === 'branch' ? turnedBranch(step) : step));
  const changed = steps
    .filter(
      step => !isNew.has(step.id) && JSON.stringify(step) !== JSON.stringify(byId.get(step.id))
    )
    .map(step => step.id);
  const placedInProjects = inProject.reduce((current, id) => inProjectOfStart(current, id), {
    ...base,
    steps,
    results
  });
  const normalized = normalizeStepWorkflow(placedInProjects, {
    keepAfter: false,
    chain: true
  });
  const wired = withHandWiring(wireSimpleSteps(normalized), handWired);
  return { workflow: wired, added, changed, removed, missed: [...missed] };
}
