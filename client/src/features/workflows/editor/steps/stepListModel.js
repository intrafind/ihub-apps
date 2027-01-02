// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { STEP_KINDS } from '../../steps/stepLabels';
import { hasEmptyChoice } from './fieldSchemas';
import { followQuotes, followRename, followResults, renameOf } from './stepRenames';

/**
 * The step list of a version 2 workflow as the list editor sees it (#3774).
 *
 * The stored workflow is a flat list of steps; a step of a For each body has
 * `parent: <forEachId>`. The editor shows the top-level steps as a numbered
 * list and each For each body as an indented list under its For each. The list
 * order is the run order: {@link chainAfter} writes `after` so that each step
 * waits for the step above it, unless it already reads that step.
 *
 * Every function here is pure: it takes a workflow and returns a new one, or
 * `{ error: { key, fallback, params } }` when the change is refused (the
 * params name steps by id), so the editor shows why instead of saving a workflow the server refuses.
 *
 * @module features/workflows/editor/steps/stepListModel
 */

/** The kinds the Add step menu offers: all but Start, which every workflow has once. */
export const ADDABLE_KINDS = Object.freeze(STEP_KINDS.filter(kind => kind !== 'start'));

/** The kinds a For each body may hold: a For each cannot sit inside another. */
export const BODY_KINDS = Object.freeze(ADDABLE_KINDS.filter(kind => kind !== 'for-each'));

/** The outputs of each kind a later step can use, as reference paths after `output`. */
export const KIND_OUTPUTS = Object.freeze({
  'agent-step': ['text'],
  'find-documents': ['documents'],
  extract: ['records'],
  'for-each': ['items'],
  check: ['verdict', 'value'],
  'ask-person': ['answer'],
  action: ['result'],
  'write-result': ['artifact']
});

/** The outputs of one step: a text to approve also gives the text as approved. */
function outputFieldsOf(step) {
  const outputs = KIND_OUTPUTS[step.kind] || [];
  return step.kind === 'ask-person' && step.answer === 'review' ? [...outputs, 'text'] : outputs;
}

const STEP_REFERENCE = /^steps\.([A-Za-z_][A-Za-z0-9_-]*)\.output(?:\.|$)/;

/** What a step inside a repeating For each reads of the round before. */
const PREVIOUS_REFERENCE = /^previous\.([A-Za-z_][A-Za-z0-9_-]*)\.output(?:\.|$)/;

/** What exists only inside a repeating For each. */
const ROUND_REFERENCE = /^(round$|previous\.)/;

/** Fields whose text is free prose: never read as a reference. */
const PROSE_FIELDS = new Set([
  'title',
  'description',
  'instructions',
  'system',
  'template',
  'question',
  'draft',
  'criteria'
]);

/** A fresh step of a kind, with the fields its form starts from. */
export function defaultsOf(kind) {
  switch (kind) {
    case 'agent-step':
      return { instructions: '' };
    case 'find-documents':
      return { source: 'ifinder', queries: [''] };
    case 'extract':
      return {
        documents: '',
        instructions: '',
        schema: { type: 'object', properties: { summary: { type: 'string' } } }
      };
    case 'for-each':
      return { items: '', onItemError: 'skip' };
    case 'check':
      return { target: '', criteria: [''] };
    case 'ask-person':
      return { question: '', answer: 'text' };
    case 'branch':
      return { when: { exists: { ref: '' } }, ifTrue: [] };
    case 'action':
      return { action: '' };
    case 'write-result':
      return { name: 'result.md', template: '', format: 'markdown' };
    default:
      return {};
  }
}

/** Whether a step is at the top level. */
const isTopLevel = step => step.parent === undefined || step.parent === null;

/**
 * The steps of one list, in their stored order.
 *
 * @param {Object[]} steps
 * @param {string|null} [parent=null] - A For each id, or null for the top level.
 * @returns {Object[]}
 */
export function listOf(steps, parent = null) {
  return steps.filter(step => (parent === null ? isTopLevel(step) : step.parent === parent));
}

/**
 * The ids of the steps a step reads: every `steps.<id>.output…` reference in
 * its fields, outside prose.
 *
 * @param {Object} step
 * @returns {Set<string>}
 */
export function readsOf(step) {
  const found = new Set(
    textsOf(step)
      .map(text => STEP_REFERENCE.exec(text)?.[1])
      .filter(Boolean)
  );
  found.delete(step.id);
  return found;
}

/** Every text in a step's fields that can be a reference: all but prose. */
function textsOf(step) {
  const found = [];
  const walk = (value, field) => {
    if (PROSE_FIELDS.has(field)) return;
    if (typeof value === 'string') found.push(value);
    else if (Array.isArray(value)) value.forEach(entry => walk(entry, field));
    else if (value && typeof value === 'object') {
      for (const [key, entry] of Object.entries(value)) walk(entry, field === null ? key : field);
    }
  };
  for (const [field, value] of Object.entries(step)) {
    if (field !== 'id' && field !== 'after' && field !== 'parent') walk(value, field);
  }
  return found;
}

/**
 * The steps whose result a step uses, also that of the round before. Unlike
 * {@link readsOf}, this says nothing about the order.
 */
function usesOf(step) {
  return [
    ...readsOf(step),
    ...textsOf(step)
      .map(text => PREVIOUS_REFERENCE.exec(text)?.[1])
      .filter(Boolean)
  ];
}

/**
 * Whether a step inside a For each uses the round or the round before, which
 * exist only while the For each repeats.
 *
 * @param {Object[]} steps
 * @param {string} loopId
 * @returns {boolean}
 */
export function usesRounds(steps, loopId) {
  return listOf(steps, loopId).some(step => textsOf(step).some(text => ROUND_REFERENCE.test(text)));
}

/** Step id → the id of the Branch whose arm holds it. */
function branchOwners(steps) {
  const owners = new Map();
  for (const step of steps) {
    if (step.kind !== 'branch') continue;
    for (const id of [...(step.ifTrue || []), ...(step.ifFalse || [])]) owners.set(id, step.id);
  }
  return owners;
}

/**
 * What a step needs before it can run, within the whole workflow: the steps
 * it and its body read, its `after`, and the Branch that routes to it.
 *
 * @param {Object[]} steps
 * @param {Object} step
 * @param {boolean} [withAfter=true] - Count `after`; false asks what the step uses.
 * @returns {Set<string>}
 */
function needsOf(steps, step, withAfter = true) {
  const owners = branchOwners(steps);
  const members = [step, ...(step.kind === 'for-each' ? listOf(steps, step.id) : [])];
  const needs = new Set();
  for (const member of members) {
    readsOf(member).forEach(id => needs.add(id));
    if (withAfter) (member.after || []).forEach(id => needs.add(id));
    if (owners.has(member.id)) needs.add(owners.get(member.id));
  }
  members.forEach(member => needs.delete(member.id));
  return needs;
}

/**
 * The step of a list that holds a step: the step itself, or the For each
 * around it when the list is the top level.
 *
 * @param {Map<string, Object>} byId
 * @param {string} id
 * @param {string|null} parent - The list: a For each id, or null for the top level.
 * @returns {string|undefined}
 */
export function holderOf(byId, id, parent) {
  let current = byId.get(id);
  while (current && (current.parent ?? null) !== parent) {
    current = current.parent ? byId.get(current.parent) : null;
  }
  return current?.id;
}

/**
 * The steps in an order the list can show: every list (the top level and each
 * For each body) in dependency order, ties kept in stored order; Start first;
 * each body right after its For each.
 *
 * @param {Object[]} steps
 * @returns {Object[]}
 */
export function orderSteps(steps) {
  const byId = new Map(steps.map(step => [step.id, step]));
  // A need on a body step from outside it counts as a need on its For each.
  const holderIn = (id, parent) => holderOf(byId, id, parent);
  const sortList = (list, parent) => {
    const ids = new Set(list.map(step => step.id));
    const placed = new Set();
    const result = [];
    const remaining = [...list];
    while (remaining.length) {
      const index = remaining.findIndex(step =>
        [...needsOf(steps, step)].every(id => {
          const holder = holderIn(id, parent);
          return !holder || !ids.has(holder) || holder === step.id || placed.has(holder);
        })
      );
      // A circle the server refuses anyway: keep the rest in stored order.
      const [next] = remaining.splice(index === -1 ? 0 : index, 1);
      placed.add(next.id);
      result.push(next);
    }
    return result;
  };
  const top = sortList(listOf(steps), null);
  const start = top.filter(step => step.kind === 'start');
  const ordered = [];
  for (const step of [...start, ...top.filter(entry => entry.kind !== 'start')]) {
    ordered.push(step);
    if (step.kind === 'for-each') ordered.push(...sortList(listOf(steps, step.id), step.id));
  }
  // Steps whose parent names no For each stay at the end, as stored.
  return [...ordered, ...steps.filter(step => !ordered.includes(step))];
}

/** Each step's id → the steps of its list that come before it, in list order. */
function stepsAbove(steps) {
  const above = new Map();
  for (const parent of [null, ...steps.filter(s => s.kind === 'for-each').map(s => s.id)]) {
    const list = listOf(steps, parent);
    list.forEach((step, index) => above.set(step.id, list.slice(0, index)));
  }
  return above;
}

/**
 * Drops each `after` entry that no longer names a step above the step in its
 * own list: the step it waited for moved below it, left the list or is gone.
 *
 * @param {Object[]} steps - In list order.
 * @returns {Object[]}
 */
export function pruneAfter(steps) {
  const above = stepsAbove(steps);
  return steps.map(step => {
    if (!Array.isArray(step.after)) return step;
    const ids = new Set((above.get(step.id) || []).map(entry => entry.id));
    const kept = step.after.filter(id => ids.has(id));
    const { after: _after, ...rest } = step;
    return kept.length ? { ...rest, after: kept } : rest;
  });
}

/**
 * Writes `after` so that the list order is the run order: each step waits for
 * the step above it in its list, unless it already depends on it (it reads
 * it, is in its Branch arm, or waits for a step that does). Other `after`
 * entries stay, such as a connection drawn in the flow editor, unless another
 * dependency already implies them. The first step of a list, and the first
 * after Start, wait for nothing.
 *
 * @param {Object[]} steps - In list order, `after` pruned ({@link pruneAfter}).
 * @returns {Object[]}
 */
export function chainAfter(steps) {
  const byId = new Map(steps.map(step => [step.id, step]));
  const above = stepsAbove(steps);
  const holderIn = (id, parent) => holderOf(byId, id, parent);
  // The steps of its own list a step depends on directly, `after` as given.
  const directIn = (step, after) => {
    const parent = step.parent ?? null;
    const own = { ...step, after };
    const found = new Set();
    for (const id of needsOf(steps, own)) {
      const holder = holderIn(id, parent);
      if (holder && holder !== step.id) found.add(holder);
    }
    return found;
  };
  const next = new Map();
  const depsOf = id => next.get(id)?.deps || new Set();
  const reaches = (from, target) => {
    const seen = new Set();
    const queue = [...from];
    while (queue.length) {
      const id = queue.shift();
      if (id === target) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(...depsOf(id));
    }
    return false;
  };
  // In list order, so every step above already has its final dependencies.
  for (const step of steps) {
    const list = above.get(step.id) || [];
    const previous = list.at(-1);
    // Every step runs after Start: waiting for it says nothing.
    const startIds = new Set(steps.filter(entry => entry.kind === 'start').map(entry => entry.id));
    let after = (step.after || []).filter(id => !startIds.has(id));
    if (previous && previous.kind !== 'start' && !reaches(directIn(step, after), previous.id)) {
      after.push(previous.id);
    }
    // An entry another dependency already implies says nothing new.
    after = after.filter(
      id =>
        !reaches(
          directIn(
            step,
            after.filter(other => other !== id)
          ),
          id
        )
    );
    const deps = directIn(step, after);
    next.set(step.id, { after, deps });
  }
  return steps.map(step => {
    const { after: _after, ...rest } = step;
    const { after } = next.get(step.id);
    return after.length ? { ...rest, after } : rest;
  });
}

/**
 * The results of the workflow: one per top-level Write result (its file);
 * an entry that reads a step that is gone is dropped, others are kept.
 *
 * @param {Object|undefined} results
 * @param {Object[]} steps
 * @returns {Object|undefined}
 */
export function syncResults(results, steps) {
  const ids = new Set(steps.filter(isTopLevel).map(step => step.id));
  const next = {};
  for (const [name, reference] of Object.entries(results || {})) {
    const match = STEP_REFERENCE.exec(reference);
    if (!match || ids.has(match[1])) next[name] = reference;
  }
  const bound = new Set(Object.values(next).map(reference => STEP_REFERENCE.exec(reference)?.[1]));
  for (const step of steps) {
    if (step.kind === 'write-result' && isTopLevel(step) && !bound.has(step.id)) {
      next[step.id] = `steps.${step.id}.output.artifact`;
    }
  }
  return Object.keys(next).length ? next : undefined;
}

/**
 * A workflow as the editors keep it: steps in dependency order (stored order
 * breaks ties), results in step with the Write result steps, and for the list
 * editor `after` chained so that the list order is the run order.
 *
 * @param {Object} workflow
 * @param {Object} [options]
 * @param {boolean} [options.keepAfter=true] - Keep every stored `after`: true for a workflow as
 *   loaded, false after an edit, which drops the entries that no longer name a step above.
 * @param {boolean} [options.chain=false] - Chain `after` to the step above ({@link chainAfter}):
 *   true for an edit in the list, false on load and in the flow editor.
 * @returns {Object}
 */
export function normalizeStepWorkflow(workflow, { keepAfter = true, chain = false } = {}) {
  let steps = Array.isArray(workflow?.steps) ? workflow.steps : [];
  if (!keepAfter) steps = pruneAfter(steps);
  steps = orderSteps(steps);
  if (chain) steps = chainAfter(pruneAfter(steps));
  const { results: _results, layout, ...rest } = workflow || {};
  const results = syncResults(workflow?.results, steps);
  const kept = layoutOf(layout, steps);
  return { ...rest, steps, ...(results ? { results } : {}), ...(kept ? { layout: kept } : {}) };
}

/** The layout entries of the steps that still exist, or undefined. */
function layoutOf(layout, steps) {
  if (!layout || typeof layout !== 'object') return undefined;
  const ids = new Set(steps.map(step => step.id));
  const kept = Object.fromEntries(Object.entries(layout).filter(([id]) => ids.has(id)));
  return Object.keys(kept).length ? kept : undefined;
}

/**
 * The workflow with new steps, normalised. `chain: false` keeps `after` as it
 * is (the flow editor); every edit function below passes its `options` here.
 */
function withSteps(workflow, steps, { chain = true } = {}) {
  return normalizeStepWorkflow({ ...workflow, steps }, { keepAfter: false, chain });
}

/** An id for a new step of a kind that no step has yet: `extract`, `extract_2`, … */
export function newStepId(steps, kind) {
  const base = kind.replaceAll('-', '_');
  const taken = new Set(steps.map(step => step.id));
  if (!taken.has(base)) return base;
  let number = 2;
  while (taken.has(`${base}_${number}`)) number += 1;
  return `${base}_${number}`;
}

/** A refusal the editor shows. */
const refuse = (key, fallback, params = {}) => ({ error: { key, fallback, params } });

/** A refusal names a step by its id; the editor shows its title. */
const nameOf = step => step?.id;

/**
 * Adds a step of a kind to a list: at its end, or where `options` says.
 *
 * @param {Object} workflow
 * @param {string} kind
 * @param {string|null} [parent=null] - The For each whose body gets the step.
 * @param {Object} [options] - Also those of `normalizeStepWorkflow`.
 * @param {string|null} [options.before] - The step of the same list that comes after the new one.
 * @param {{branch: string, arm: 'ifTrue'|'ifFalse'}|null} [options.arm] - The way a Branch must
 *   go for the new step to run.
 * @returns {{workflow: Object, id: string}|{error: Object}}
 */
export function addStep(workflow, kind, parent = null, options = {}) {
  const allowed = parent ? BODY_KINDS : ADDABLE_KINDS;
  if (!allowed.includes(kind)) {
    return refuse('kindNotHere', 'A {{kind}} step cannot be added here', { kind });
  }
  const steps = workflow.steps || [];
  const id = newStepId(steps, kind);
  const step = { id, kind, ...(parent ? { parent } : {}), ...defaultsOf(kind) };
  // At the end of its list: after the last top-level step and its body, or the last body step.
  let at = steps.length;
  if (parent) {
    const body = listOf(steps, parent);
    const last = body.length ? body.at(-1).id : parent;
    at = steps.findIndex(entry => entry.id === last) + 1;
  }
  const { before = null, arm = null, ...rest } = options;
  const next = before ? steps.findIndex(entry => entry.id === before) : -1;
  if (next >= 0) at = next;
  const routed = steps.map(entry =>
    entry.id === arm?.branch ? { ...entry, [arm.arm]: [...(entry[arm.arm] || []), id] } : entry
  );
  return {
    workflow: withSteps(workflow, [...routed.slice(0, at), step, ...routed.slice(at)], rest),
    id
  };
}

/**
 * Moves a step one place up or down in its list. Refused when the step would
 * come before a step it uses, or after a step that uses it. For a workflow
 * with a `layout` (arranged in the flow editor), `removed` names the
 * connection the move took away.
 *
 * @param {Object} workflow
 * @param {string} id
 * @param {-1|1} direction
 * @returns {{workflow: Object, removed?: {from: string, to: string}}|{error: Object}}
 */
export function moveStep(workflow, id, direction) {
  const steps = workflow.steps || [];
  const step = steps.find(entry => entry.id === id);
  if (!step || step.kind === 'start') return refuse('cannotMove', 'This step cannot move');
  const list = listOf(steps, step.parent ?? null);
  const index = list.indexOf(step);
  const neighbour = list[index + direction];
  if (!neighbour || neighbour.kind === 'start')
    return refuse('cannotMove', 'This step cannot move');
  const [first, second] = direction < 0 ? [neighbour, step] : [step, neighbour];
  // `second` comes first after the move: refused when it uses `first`.
  if (needsOf(steps, second, false).has(first.id)) {
    return refuse('moveUses', '“{{step}}” uses the result of “{{other}}” and must stay below it', {
      step: nameOf(second),
      other: nameOf(first)
    });
  }
  const block = entry =>
    entry.kind === 'for-each' ? [entry, ...listOf(steps, entry.id)] : [entry];
  const before = steps.slice(0, steps.indexOf(first));
  const moved = [...block(second), ...block(first)];
  const ids = new Set(moved.map(entry => entry.id));
  const after = steps.slice(steps.indexOf(first)).filter(entry => !ids.has(entry.id));
  const next = withSteps(workflow, [...before, ...moved, ...after]);
  // A workflow arranged in the flow editor may have this connection drawn on
  // purpose: the editor says that the move removed it.
  const removed =
    workflow.layout && (second.after || []).includes(first.id)
      ? { from: first.id, to: second.id }
      : null;
  return { workflow: next, ...(removed ? { removed } : {}) };
}

/**
 * Removes a step, and the body of a For each. Refused while another step uses
 * its result; a Branch arm that names it drops the name.
 *
 * @param {Object} workflow
 * @param {string} id
 * @returns {{workflow: Object}|{error: Object}}
 */
export function removeStep(workflow, id, options = {}) {
  const steps = workflow.steps || [];
  const step = steps.find(entry => entry.id === id);
  if (!step || step.kind === 'start') return refuse('cannotRemove', 'The Start step stays');
  const gone = new Set([id, ...listOf(steps, id).map(entry => entry.id)]);
  const user = steps.find(
    entry => !gone.has(entry.id) && usesOf(entry).some(read => gone.has(read))
  );
  if (user) {
    return refuse(
      'removeUsed',
      '“{{other}}” uses the result of “{{step}}”. Change that step first.',
      {
        step: nameOf(step),
        other: nameOf(user)
      }
    );
  }
  const kept = steps
    .filter(entry => !gone.has(entry.id))
    .map(entry => {
      if (entry.kind !== 'branch') return entry;
      const next = { ...entry, ifTrue: (entry.ifTrue || []).filter(target => !gone.has(target)) };
      if (entry.ifFalse) next.ifFalse = entry.ifFalse.filter(target => !gone.has(target));
      return next;
    });
  return { workflow: withSteps(workflow, kept, options) };
}

/**
 * Copies a step below itself under a new id; a For each with its body, whose
 * references to its own body steps follow the copies.
 *
 * @param {Object} workflow
 * @param {string} id
 * @returns {{workflow: Object, id: string}|{error: Object}}
 */
export function duplicateStep(workflow, id, options = {}) {
  const steps = workflow.steps || [];
  const step = steps.find(entry => entry.id === id);
  if (!step || step.kind === 'start') return refuse('cannotDuplicate', 'The Start step stays');
  const originals = [step, ...(step.kind === 'for-each' ? listOf(steps, id) : [])];
  const renames = new Map();
  const taken = [...steps];
  for (const original of originals) {
    const copyId = newStepId(taken, original.kind);
    renames.set(original.id, copyId);
    taken.push({ id: copyId });
  }
  const rename = text =>
    text.replace(/\b(steps|previous)\.([A-Za-z_][A-Za-z0-9_-]*)\.output/g, (whole, root, name) =>
      renames.has(name) && name !== id ? `${root}.${renames.get(name)}.output` : whole
    );
  const copies = originals.map(original => {
    const copy = JSON.parse(rename(JSON.stringify(original)));
    copy.id = renames.get(original.id);
    if (original.parent === id) copy.parent = renames.get(id);
    if (copy.kind === 'branch') {
      // A Branch routes each step from one Branch only: the copy routes the
      // copies made with it, and no step that the original routes.
      const armOf = arm =>
        (arm || []).filter(target => renames.has(target)).map(target => renames.get(target));
      copy.ifTrue = armOf(original.ifTrue);
      const ifFalse = armOf(original.ifFalse);
      if (ifFalse.length) copy.ifFalse = ifFalse;
      else delete copy.ifFalse;
    }
    return copy;
  });
  const last = originals.at(-1);
  const at = steps.indexOf(last) + 1;
  return {
    workflow: withSteps(workflow, [...steps.slice(0, at), ...copies, ...steps.slice(at)], options),
    id: renames.get(id)
  };
}

/**
 * Replaces one step's fields; the id stays. When the change renames an input
 * of Start or a field a step returns, the steps and results that read it follow.
 *
 * @param {Object} workflow
 * @param {string} id
 * @param {Object} next - The step as its form wrote it.
 * @returns {Object}
 */
export function updateStep(workflow, id, next, options = {}) {
  const steps = workflow.steps || [];
  const before = steps.find(step => step.id === id);
  const renamed = renameOf(before, next);
  const changed = { ...(renamed ? followQuotes(before, next) : next), id };
  return withSteps(
    renamed && workflow.results
      ? { ...workflow, results: followResults(workflow, renamed) }
      : workflow,
    steps.map(step => {
      const current = step.id === id ? changed : step;
      return renamed ? followRename(workflow, current, renamed) : current;
    }),
    options
  );
}

/**
 * What a step can use: the inputs of Start, the results of the steps above it
 * (for a body step: above it in its body, and above its For each), and the
 * item of its For each. In a For each that repeats, also the round and what
 * each step of its body gave in the round before.
 *
 * @param {Object} workflow
 * @param {string} id
 * @returns {Array<{ref: string, kind: 'input'|'step'|'previous'|'item'|'chat', stepId?: string}>}
 */
export function referencesFor(workflow, id) {
  const steps = workflow.steps || [];
  const step = steps.find(entry => entry.id === id);
  if (!step) return [];
  const found = [];
  const start = steps.find(entry => entry.kind === 'start');
  for (const name of Object.keys(start?.inputs || {})) {
    found.push({ ref: `input.${name}`, kind: 'input' });
  }
  const addAbove = (list, before) => {
    found.push(...outputsOf(list.slice(0, list.indexOf(before))));
  };
  if (step.parent) {
    const loop = steps.find(entry => entry.id === step.parent);
    if (loop) addAbove(listOf(steps), loop);
    found.push({ ref: 'item', kind: 'item' });
    const body = listOf(steps, step.parent);
    addAbove(body, step);
    if (loop?.repeat) {
      found.push({ ref: 'round', kind: 'item' });
      found.push(...outputsOf(body, 'previous'));
    }
  } else {
    addAbove(listOf(steps), step);
  }
  // The chat the run starts from: empty lists when it starts elsewhere.
  for (const part of CHAT_PARTS) found.push({ ref: `chat.${part}`, kind: 'chat' });
  return found;
}

/** The results of some steps, as references; `previous` for those of the round before. */
function outputsOf(steps, root = 'steps') {
  const kind = root === 'previous' ? 'previous' : 'step';
  return steps.flatMap(step =>
    outputFieldsOf(step).map(field => ({
      ref: `${root}.${step.id}.output.${field}`,
      kind,
      stepId: step.id
    }))
  );
}

/**
 * What a For each reads of its own body: the results of the steps inside it,
 * for what it collects and for when it stops repeating.
 *
 * @param {Object} workflow
 * @param {string} loopId
 * @returns {ReturnType<typeof referencesFor>}
 */
export function bodyReferencesFor(workflow, loopId) {
  return outputsOf(listOf(workflow.steps || [], loopId));
}

/** What a workflow started from a chat reads of it (`chat.<part>`). */
export const CHAT_PARTS = Object.freeze(['messages', 'sources', 'artifacts']);

/** The fields each kind cannot run without, for the "needs" note of a row. */
const REQUIRED_FIELDS = Object.freeze({
  'agent-step': ['instructions'],
  'find-documents': ['source', 'queries'],
  extract: ['documents', 'instructions', 'schema'],
  'for-each': ['items'],
  check: ['target', 'criteria'],
  'ask-person': ['question'],
  branch: ['when', 'ifTrue'],
  action: ['action'],
  'write-result': ['name', 'template']
});

/** Whether a field value is empty: '', [], a list of only empty texts, or a missing ref. */
function isEmptyValue(value) {
  if (value === undefined || value === null || value === '') return true;
  if (Array.isArray(value)) return value.every(isEmptyValue);
  if (typeof value === 'object') {
    if ('ref' in value) return !value.ref;
    if ('exists' in value) return isEmptyValue(value.exists);
    return Object.keys(value).length === 0;
  }
  return false;
}

/**
 * The fields of a step that are still empty, by name.
 *
 * @param {Object} step
 * @returns {string[]}
 */
export function missingFieldsOf(step) {
  const inProject = step?.kind === 'find-documents' && step.source === 'project';
  const toApprove = step?.kind === 'ask-person' && step.answer === 'review';
  const fields = [
    ...(REQUIRED_FIELDS[step?.kind] || []),
    ...(inProject ? ['project'] : []),
    ...(toApprove ? ['draft'] : [])
  ];
  const missing = fields.filter(
    field =>
      isEmptyValue(step[field]) &&
      // A Find documents step in a picked search, or in a project, needs no
      // words of its own: a project without them gives every document.
      !(
        step.kind === 'find-documents' &&
        field === 'queries' &&
        (!isEmptyValue(step.search) || inProject)
      )
  );
  const choices =
    [step?.schema, step?.outputSchema].some(schema => hasEmptyChoice(schema)) ||
    (step?.kind === 'start' &&
      Object.values(step.inputs || {}).some(
        input => input?.type === 'select' && isEmptyValue(input.options)
      ));
  if (step?.repeat) {
    if (!step.repeat.maxRounds) missing.push('maxRounds');
    if (isEmptyValue(step.repeat.until)) missing.push('until');
  }
  if (step?.refine) {
    if (!step.refine.maxRounds) missing.push('maxRounds');
    if (isEmptyValue(step.refine.judge)) missing.push('judge');
  }
  return choices ? [...missing, 'choices'] : missing;
}

/**
 * A new version 2 workflow: Start only, not offered in chat until switched on.
 *
 * @param {Object} [overrides]
 * @returns {Object}
 */
export function createStepWorkflowStarter(overrides = {}) {
  return {
    id: '',
    name: { en: 'New workflow' },
    description: { en: 'Describe what this workflow does.' },
    version: '1.0.0',
    enabled: true,
    schemaVersion: 2,
    chatIntegration: { enabled: false },
    steps: [{ id: 'start', kind: 'start' }],
    ...overrides
  };
}

/**
 * The step a server validation error points at (`/steps/3/instructions`).
 *
 * @param {string} pointer
 * @param {Object[]} steps - As sent.
 * @returns {string|null} The step id.
 */
export function stepIdOfPointer(pointer, steps) {
  const match = /^\/steps\/(\d+)(?:\/|$)/.exec(pointer || '');
  return match ? (steps[Number(match[1])]?.id ?? null) : null;
}
