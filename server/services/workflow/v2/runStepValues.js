// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a step of a run read and returned, for the person the run belongs to
 * (`GET /api/runs/{runId}/plan/steps/{stepId}`).
 *
 * Nothing is stored for it: the values a step reads follow from the
 * definition the run executes and the outputs of the steps before it, which
 * never change once written. They are looked up again when somebody asks.
 *
 * A step inside a For each has values per item. While the For each runs, and
 * after a test run, the run keeps them; any other finished For each keeps its
 * own output only (`itemsKept: false`).
 *
 * @module services/workflow/v2/runStepValues
 */
import { referencesOfStep } from '../../../validators/workflowStepSchemaV2.js';
import { scopeOf } from './engine.js';
import { itemScopeOf, itemsOf } from './forEach.js';
import { STEP_STATUS, itemLabelOf, stepTitleOf } from './plan.js';
import { parseReference, resolveReference, resolveValue } from './references.js';
import { chatValuesOf, transcriptOf } from './steps/AgentStep.js';

/** The longest text shown of one value. */
export const MAX_VALUE_CHARS = 5_000;
/** The most entries shown of one list or object. */
export const MAX_VALUE_ENTRIES = 50;
/** How deep a value is shown. */
export const MAX_VALUE_DEPTH = 8;
/** The most characters one value shows in total. */
export const MAX_VALUE_TOTAL_CHARS = 40_000;

/** Fields that hold a value the step reads; `collect` and `repeat` shape a For each's output. */
const READ_FIELDS = [
  'documents',
  'content',
  'items',
  'target',
  'profile',
  'search',
  'filters',
  'project',
  'queries'
];

/** The bytes of an embedded file say nothing to a reader. */
const EMBEDDED_FILE = /^data:[^,]{0,200};base64,/;

/**
 * A value small enough to show: long texts, long lists and deep objects are
 * cut, and `shortened` says that something was.
 *
 * @param {unknown} value
 * @returns {{value: unknown, shortened: boolean}}
 */
export function shownValue(value) {
  let shortened = false;
  let left = MAX_VALUE_TOTAL_CHARS;
  const text = source => {
    const limit = Math.max(0, Math.min(EMBEDDED_FILE.test(source) ? 60 : MAX_VALUE_CHARS, left));
    left -= Math.min(source.length, limit);
    if (source.length <= limit) return source;
    shortened = true;
    return `${source.slice(0, limit)}…`;
  };
  const visit = (current, depth) => {
    if (typeof current === 'string') return text(current);
    if (current === null || typeof current !== 'object') return current ?? null;
    if (depth >= MAX_VALUE_DEPTH || left <= 0) {
      shortened = true;
      return '…';
    }
    const entries = Array.isArray(current) ? current : Object.entries(current);
    if (entries.length > MAX_VALUE_ENTRIES) shortened = true;
    const kept = entries.slice(0, MAX_VALUE_ENTRIES);
    if (Array.isArray(current)) return kept.map(entry => visit(entry, depth + 1));
    return Object.fromEntries(
      kept.map(([key, entry]) => {
        left -= key.length;
        return [key, visit(entry, depth + 1)];
      })
    );
  };
  const shown = visit(value, 0);
  return { value: shown, shortened };
}

/** Where a reference reads from, with the name a person knows it by. */
function originOf(ref, stepsById, language) {
  const parsed = parseReference(ref);
  if (!parsed) return { kind: 'fixed' };
  if (parsed.root === 'steps' || parsed.root === 'previous') {
    const step = stepsById.get(parsed.name);
    return { kind: 'step', title: step ? stepTitleOf(step, language) : parsed.name };
  }
  if (parsed.root === 'input') return { kind: 'input', title: parsed.name };
  if (parsed.root === 'chat') return { kind: 'chat' };
  return { kind: 'item' };
}

/** The label a person gave an input of the Start step, or its name. */
function inputLabelOf(name, input, language) {
  const label = input?.label;
  if (typeof label === 'string') return label || name;
  return label?.[language] || label?.en || name;
}

/** What the Start step was given. */
function startValuesOf(step, scope, language) {
  return Object.entries(step.inputs || {}).map(([name, input]) => ({
    name: inputLabelOf(name, input, language),
    from: [{ kind: 'person' }],
    ...shownValue(scope.input?.[name])
  }));
}

/** Everything a step reads, in the order the step names it. */
function inputsOf(definition, step, scope, language) {
  if (step.kind === 'start') return startValuesOf(step, scope, language);
  const stepsById = new Map(definition.steps.map(entry => [entry.id, entry]));
  const references = referencesOfStep(step);
  const fromOf = path => {
    const refs = references
      .filter(({ path: at }) => path.every((part, index) => at[index] === part))
      .map(({ ref }) => originOf(ref, stepsById, language));
    const seen = new Set();
    const unique = refs.filter(origin => {
      const key = `${origin.kind}:${origin.title ?? ''}`;
      return seen.has(key) ? false : seen.add(key);
    });
    return unique.length > 0 ? unique : [{ kind: 'fixed' }];
  };
  const inputs = [];
  const add = (name, from, value) => inputs.push({ name, from, ...shownValue(value) });

  for (const field of READ_FIELDS) {
    if (step[field] === undefined) continue;
    // `content` of Find documents is a choice, not a value it reads.
    if (field === 'content' && step.kind !== 'extract') continue;
    const plain = typeof step[field] === 'string' && parseReference(step[field]);
    const reads = plain && references.some(({ path }) => path[0] === field);
    const value = reads ? resolveReference(step[field], scope) : resolveDeep(step[field], scope);
    add(field, fromOf([field]), value);
  }
  for (const field of ['variables', 'with']) {
    for (const [name, value] of Object.entries(step[field] || {})) {
      // Write result names a plain reference; elsewhere a text is a fixed value.
      const read =
        step.kind === 'write-result' && typeof value === 'string'
          ? resolveReference(value, scope)
          : resolveDeep(value, scope);
      add(name, fromOf([field, name]), read);
    }
  }
  if (step.when) {
    const refs = new Set(references.filter(({ path }) => path[0] === 'when').map(({ ref }) => ref));
    for (const ref of refs) {
      add(ref, [originOf(ref, stepsById, language)], resolveReference(ref, scope));
    }
  }
  if (step.kind === 'agent-step') {
    for (const [name, value] of Object.entries(chatValuesOf(definition, scope, step))) {
      add(name, [{ kind: 'chat' }], value);
    }
    if (step.freshContext !== true && !step.parent) {
      const earlier = transcriptOf(definition, scope, step);
      if (earlier.length > 0) {
        inputs.push({
          name: 'earlierSteps',
          from: [{ kind: 'conversation' }],
          ...shownValue(earlier.map(({ text }) => text))
        });
      }
    }
  }
  return inputs;
}

/** A fixed value or references, also inside an object (`with` and `filters` may nest them). */
function resolveDeep(value, scope) {
  const resolved = resolveValue(value, scope);
  if (resolved !== value || !value || typeof value !== 'object') return resolved;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, resolveValue(entry, scope)])
  );
}

/** Only the outputs a step could read when it started: an answer that came later is none. */
function stepsBefore(steps, startedAt) {
  if (!startedAt) return steps;
  return Object.fromEntries(
    Object.entries(steps).filter(
      ([, entry]) => !entry?.completedAt || entry.completedAt <= startedAt
    )
  );
}

/** Whether a step began, so there is something it read. */
function hasBegun(entry) {
  return Boolean(
    entry && entry.status !== STEP_STATUS.PENDING && entry.status !== STEP_STATUS.SKIPPED
  );
}

/** The part of the answer every step has. */
function outcomeOf(step, entry, language) {
  const start = step.kind === 'start';
  return {
    id: step.id,
    kind: step.kind,
    title: stepTitleOf(step, language),
    status: entry?.status || STEP_STATUS.PENDING,
    startedAt: entry?.startedAt ?? null,
    completedAt: entry?.completedAt ?? null,
    model: typeof entry?.evidence?.model === 'string' ? entry.evidence.model : null,
    // What the Start step returns is what it was given.
    output:
      entry?.status === STEP_STATUS.COMPLETED && !start ? shownValue(entry.output ?? null) : null,
    error: entry?.error
      ? { code: String(entry.error.code || ''), message: String(entry.error.message || '') }
      : null
  };
}

/**
 * What a step of a run read and returned.
 *
 * @param {Object} definition - The definition the run executes.
 * @param {Object} state - The execution state.
 * @param {Object<string, Object>} steps - The newest step states (`engine.stepsOf`).
 * @param {string} stepId
 * @param {Object} [options]
 * @param {number|null} [options.item] - For a step inside a For each: the item, from 1.
 *   Default: the first one that failed, else the first.
 * @param {string} [options.language]
 * @returns {Object|null} null when the definition has no such step
 */
export function runStepValuesOf(
  definition,
  state,
  steps,
  stepId,
  { item = null, language = 'en' } = {}
) {
  const step = (definition?.steps || []).find(entry => entry.id === stepId);
  if (!step) return null;
  if (!step.parent) {
    const entry = steps?.[stepId];
    const scope = scopeOf(definition, state, stepsBefore(steps || {}, entry?.startedAt));
    return {
      ...outcomeOf(step, entry, language),
      inputs: hasBegun(entry) ? inputsOf(definition, step, scope, language) : [],
      loop: null
    };
  }

  const loopStep = definition.steps.find(entry => entry.id === step.parent);
  const loopEntry = steps?.[step.parent];
  const entries = loopEntry?.items;
  if (!entries) {
    return {
      ...outcomeOf(step, null, language),
      // Without items the step ran for none, whatever became of the For each.
      status: [STEP_STATUS.COMPLETED, STEP_STATUS.SKIPPED].includes(loopEntry?.status)
        ? loopEntry.status
        : STEP_STATUS.PENDING,
      inputs: [],
      loop: {
        title: stepTitleOf(loopStep, language),
        itemsKept: loopEntry?.status !== STEP_STATUS.COMPLETED,
        item: null,
        total: 0,
        label: null
      }
    };
  }
  const scope = scopeOf(definition, state, steps);
  const listing = itemsOf(loopStep, scope);
  const failedAt = Object.entries(entries).find(([, entry]) => entry?.status === 'failed');
  const wanted = item ?? (failedAt ? Number(failedAt[0]) + 1 : 1);
  const number = Math.min(Math.max(wanted, 1), Math.max(listing.total, 1));
  const itemEntry = entries[String(number - 1)];
  const entry = itemEntry?.steps?.[stepId];
  const itemScope = itemScopeOf(scope, {
    item: listing.items[number - 1],
    index: number - 1,
    total: listing.total,
    steps: itemEntry?.steps || {},
    ...(loopStep.repeat ? { round: itemEntry?.round ?? 1, previous: itemEntry?.previous } : {})
  });
  return {
    ...outcomeOf(step, entry, language),
    inputs: hasBegun(entry) ? inputsOf(definition, step, itemScope, language) : [],
    loop: {
      title: stepTitleOf(loopStep, language),
      itemsKept: true,
      item: number,
      total: listing.total,
      label: itemLabelOf(listing.items[number - 1])
    }
  };
}
