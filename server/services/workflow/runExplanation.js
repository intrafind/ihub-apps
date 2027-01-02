// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a workflow run did, as a model reads it to answer questions about the
 * run ("which documents did you search?", "why was this step skipped?").
 *
 * It says what the run page shows (`/api/runs/{runId}/plan` and its steps),
 * from the same sources: the steps and their status (`v2/plan.js`), what each
 * step searched, opened and called (`v2/stepActivity.js`), what it read and
 * returned (`v2/runStepValues.js`). Two things are added for the "why": how a
 * step was set up, and for a skipped step the Branch that left it out.
 *
 * Everything here is the run's content, so every read asks for the `values`
 * right: only the person the run belongs to, never an admin or Governance.
 *
 * @module services/workflow/runExplanation
 */
import logger from '../../utils/logger.js';
import { authorizeRun } from '../loop/runAccess.js';
import defaultRunLog from '../loop/RunLog.js';
import { getDefinitionStore } from './v2/DefinitionStore.js';
import { getWorkflowEngineV2, isV2State } from './v2/engine.js';
import { STEP_STATUS, branchMapOf, planOf } from './v2/plan.js';
import { runStepValuesOf, shownValue } from './v2/runStepValues.js';
import { stepActivitiesOf } from './v2/stepActivity.js';
import { getLocalizedString } from '../../utils/localize.js';

/** The searches an overview names per step; the step itself lists all of them. */
const OVERVIEW_SEARCHES = 10;

/** The failed items an overview names per For each. */
const OVERVIEW_FAILED_ITEMS = 10;

/** The documents one call lists. */
const CALL_DOCUMENTS = 20;

/** Bytes of an overview of a run. */
export const OVERVIEW_BYTES = 48_000;

/** Characters of a title where many are listed; the step itself has it in full. */
const LISTED_TITLE_CHARS = 120;

/** Bytes of one part of an answer, so that a whole answer stays below the loop's spill size. */
const PART_BYTES = Object.freeze({ inputs: 12_000, output: 16_000, setup: 8_000, calls: 16_000 });

/** The fields of a step that say how it was set up, besides what it read. */
const SETUP_FIELDS = Object.freeze([
  'instructions',
  'criteria',
  'rounds',
  'question',
  'options',
  'when',
  'ifTrue',
  'ifFalse',
  'action',
  'source',
  'limit',
  'perQueryLimit',
  'refine',
  'repeat',
  'onItemError',
  'tools',
  'skills'
]);

/** How many bytes a value takes in an answer. */
export const bytesOf = value => Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');

const cutText = (text, chars) => (text?.length > chars ? `${text.slice(0, chars)}…` : text);

/** Below the fields of an entry itself, an object keeps at least this many of its fields. */
const MIN_FIELDS = 4;

/**
 * A value whose texts and field names are cut to `chars` characters, and its lists and the
 * objects in it to `items` entries. The fields of the value itself all stay.
 */
function cutDown(value, chars, items, nested = false) {
  if (typeof value === 'string') return cutText(value, chars);
  if (Array.isArray(value)) {
    return value.slice(0, items).map(entry => cutDown(entry, chars, items, true));
  }
  if (!value || typeof value !== 'object') return value;
  const fields = Object.entries(value).map(([key, entry]) => [
    nested ? cutText(key, chars) : key,
    cutDown(entry, chars, items, true)
  ]);
  return Object.fromEntries(nested ? fields.slice(0, Math.max(items, MIN_FIELDS)) : fields);
}

/** An entry that fits on its own: its fields stay, its long texts and lists are cut. */
function fittingEntry(entry, maxBytes) {
  let fitted = entry;
  for (let chars = 1_000, items = 20; bytesOf(fitted) > maxBytes && chars >= 1;) {
    fitted = { ...cutDown(entry, chars, items), shortened: true };
    chars = Math.floor(chars / 2);
    items = Math.max(1, Math.floor(items / 2));
  }
  return fitted;
}

/** Entries of a list as long as they fit, and how many were left out. */
function fitting(entries, maxBytes) {
  const kept = [];
  let used = 0;
  for (const whole of entries) {
    const entry = fittingEntry(whole, maxBytes);
    used += bytesOf(entry);
    if (used > maxBytes && kept.length > 0) break;
    kept.push(entry);
  }
  return { kept, more: entries.length - kept.length };
}

/**
 * The steps of an overview within a size. All of them stay, with their status and a title that
 * takes half of the size at most; what else is told of them is cut where it is longest.
 */
function fittingSteps(steps, maxBytes) {
  const basesOf = chars =>
    steps.map(({ step, title, kind, status }) => ({
      step,
      title: cutText(title, chars),
      kind,
      status
    }));
  let bases = basesOf(LISTED_TITLE_CHARS);
  for (let chars = LISTED_TITLE_CHARS / 2; bytesOf(bases) > maxBytes / 2 && chars >= 1;) {
    bases = basesOf(chars);
    chars = Math.floor(chars / 2);
  }
  const parts = steps.map(({ step: _s, title: _t, kind: _k, status: _u, ...rest }, index) => ({
    base: bases[index],
    rest,
    size: bytesOf(rest)
  }));
  let left = Math.max(0, maxBytes - bytesOf(bases));
  let share = 0;
  for (const [index, { size }] of [...parts].sort((a, b) => a.size - b.size).entries()) {
    share = Math.floor(left / (parts.length - index));
    if (size > share) break;
    left -= size;
    share = size;
  }
  return parts.map(({ base, rest, size }) => ({
    ...base,
    ...(size <= share ? rest : fittingEntry(rest, share))
  }));
}

/** A value cut to a size: as it is when it fits, else the start of its text. */
function fittingValue({ value, shortened }, maxBytes) {
  if (bytesOf(value) <= maxBytes) return { value, ...(shortened ? { shortened: true } : {}) };
  let text = typeof value === 'string' ? value : JSON.stringify(value);
  while (Buffer.byteLength(text, 'utf8') > maxBytes) {
    text = text.slice(0, Math.floor(text.length * 0.8));
  }
  return { value: `${text}…`, shortened: true };
}

/** One row of a step's activity: what was asked, where, and what came back. */
function callOf(item) {
  const queries = item.queries?.length ? item.queries : item.query ? [item.query] : [];
  const places = (item.places || []).map(place => place?.name).filter(Boolean);
  const documents = (item.sources || []).slice(0, CALL_DOCUMENTS).map(source => ({
    ...(source.title ? { title: source.title } : {}),
    ...(source.url ? { url: source.url } : {}),
    ...(source.read ? { opened: source.read.ok === true } : {})
  }));
  return {
    kind: item.kind,
    ...(item.integration || item.name ? { with: item.integration || item.name } : {}),
    status: item.status,
    ...(queries.length ? { queries } : {}),
    ...(places.length ? { places } : {}),
    ...(Number.isInteger(item.resultCount) ? { results: item.resultCount } : {}),
    ...(item.title ? { title: item.title } : {}),
    ...(item.url ? { url: item.url } : {}),
    ...(documents.length ? { documents } : {}),
    ...(item.details?.length
      ? {
          arguments: Object.fromEntries(
            item.details.map(({ name, values }) => [
              name,
              values.map(({ text }) => text).join(', ')
            ])
          )
        }
      : {}),
    ...(item.error ? { error: item.error } : {})
  };
}

/** What an overview says of a step's activity. */
function activitySummaryOf(activity) {
  const items = activity?.items || [];
  const searches = items.filter(item => item.kind === 'search').map(callOf);
  const opened = items.filter(item => item.kind === 'fetch').length;
  const others = items.length - searches.length - opened;
  return {
    ...(searches.length
      ? {
          searches: searches
            .slice(0, OVERVIEW_SEARCHES)
            .map(({ with: system, queries, results }) => ({ with: system, queries, results })),
          ...(searches.length > OVERVIEW_SEARCHES
            ? { moreSearches: searches.length - OVERVIEW_SEARCHES }
            : {})
        }
      : {}),
    ...(opened ? { documentsOpened: opened } : {}),
    ...(others > 0 ? { otherCalls: others } : {})
  };
}

/** Why a step was skipped: the Branch that leads to it, with its condition and the way it took. */
function skippedByOf(definition, steps, stepId, titles) {
  const branchId = branchMapOf(definition.steps).get(stepId);
  const branch = definition.steps.find(step => step.id === branchId);
  const arm = steps?.[branchId]?.output?.arm;
  if (!branch || !arm || branch[arm]?.includes(stepId)) return null;
  return {
    step: branchId,
    title: titles.get(branchId),
    condition: branch.when,
    conditionHeld: arm === 'ifTrue'
  };
}

/**
 * The run a person may ask about: its state, its steps and the definition it
 * executes.
 *
 * @returns {Promise<{state: Object, steps: Object, record: Object}|{error: string}>}
 *   `FORBIDDEN` also for a run nobody kept a record of, `GONE` for one whose
 *   details are no longer kept
 */
async function loadRun(runId, user, deps) {
  const access = await (deps.authorize || authorizeRun)(runId, user, { intent: 'values' });
  if (access?.ok !== true) return { error: access?.status === 404 ? 'GONE' : 'FORBIDDEN' };
  const engine = deps.engine || getWorkflowEngineV2();
  const state = await engine.getState(runId);
  if (!state || !isV2State(state)) return { error: 'GONE' };
  try {
    const record = await (deps.definitions || getDefinitionStore()).get(runId, { cache: false });
    return { state, record, steps: (await engine.stepsOf?.(runId)) ?? state.steps ?? {} };
  } catch (error) {
    if (error.code === 'WORKFLOW_DEFINITION_MISSING') return { error: 'GONE' };
    throw error;
  }
}

/** What the steps searched and called; without it the rest is still told. */
async function activitiesOf(runId, steps, deps) {
  try {
    return await stepActivitiesOf({ runId, steps, runLog: deps.runLog || defaultRunLog });
  } catch (error) {
    logger.warn('What the steps of a run did could not be read', {
      component: 'RunExplanation',
      runId,
      error: error?.name || 'Error'
    });
    return new Map();
  }
}

const isSkipped = step => step.status === STEP_STATUS.SKIPPED;

/**
 * A run at a glance: its workflow, its inputs, and its steps with their status
 * and what each searched.
 *
 * @param {Object} params
 * @param {string} params.runId
 * @param {Object} params.user
 * @param {string} [params.language]
 * @param {number} [params.maxBytes] - How large the overview may be.
 * @param {Object} [deps] - `authorize`, `engine`, `definitions`, `runLog` (tests).
 * @returns {Promise<Object>} the run, or `{ error: 'FORBIDDEN'|'GONE' }`
 */
export async function explainRun(
  { runId, user, language = 'en', maxBytes = OVERVIEW_BYTES },
  deps = {}
) {
  const loaded = await loadRun(runId, user, deps);
  if (loaded.error) return loaded;
  const { state, steps, record } = loaded;
  const { definition } = record;
  const plan = planOf(record, { ...state, steps }, { language });
  const titles = new Map(plan.steps.map(step => [step.id, step.title]));
  const activities = await activitiesOf(runId, plan.steps, deps);
  const start = definition.steps.find(step => step.kind === 'start');
  const inputs = start ? runStepValuesOf(definition, state, steps, start.id, { language }) : null;
  const told = fitting(
    (inputs?.inputs || []).map(({ name, value, shortened }) => ({
      name,
      ...fittingValue({ value, shortened }, 1_000)
    })),
    Math.floor(maxBytes / 4)
  );
  return {
    workflow: getLocalizedString(definition.name, language) || state.workflowId || definition.id,
    status: state.status,
    ...(state.createdAt ? { startedAt: state.createdAt } : {}),
    ...(state.completedAt ? { completedAt: state.completedAt } : {}),
    ...(plan.leftOut ? { leftOut: plan.leftOut } : {}),
    inputs: told.kept,
    ...(told.more ? { moreInputs: told.more } : {}),
    steps: fittingSteps(
      plan.steps
        .filter(step => step.kind !== 'start')
        .map(step => {
          const entry = steps[step.id];
          const skippedBy = isSkipped(step)
            ? skippedByOf(definition, steps, step.id, titles)
            : null;
          return {
            step: step.id,
            title: step.title,
            kind: step.kind,
            status: step.status,
            ...(step.parent ? { inLoop: step.parent } : {}),
            ...(entry?.error && !step.parent
              ? { error: { code: entry.error.code, message: entry.error.message } }
              : {}),
            ...(step.progress ? { items: step.progress } : {}),
            ...(step.failedItems?.length
              ? {
                  failedItems: step.failedItems
                    .slice(0, OVERVIEW_FAILED_ITEMS)
                    .map(({ number, label, step: at, message }) => ({
                      number,
                      label,
                      step: at,
                      message
                    }))
                }
              : {}),
            ...(skippedBy ? { skippedBy } : {}),
            ...activitySummaryOf(activities.get(step.id))
          };
        }),
      Math.floor((maxBytes * 3) / 4)
    )
  };
}

/** A step of the plan by its id, else by its title as a person writes it. */
function findStep(plan, wanted) {
  const needle = String(wanted || '').trim();
  return (
    plan.steps.find(step => step.id === needle) ||
    plan.steps.find(step => step.title.toLowerCase() === needle.toLowerCase()) ||
    null
  );
}

/**
 * One step of a run in full: how it was set up, what it read, every search,
 * document and call, and what it returned or why it failed.
 *
 * @param {Object} params
 * @param {string} params.runId
 * @param {Object} params.user
 * @param {string} params.step - The step's id, or its title.
 * @param {number|null} [params.item] - The item, for a step inside a For each.
 * @param {string} [params.language]
 * @param {Object} [deps] - As {@link explainRun}.
 * @returns {Promise<Object>} the step, or `{ error: 'FORBIDDEN'|'GONE'|'NO_STEP', steps? }`
 */
export async function explainStep(
  { runId, user, step: wanted, item = null, language = 'en' },
  deps = {}
) {
  const loaded = await loadRun(runId, user, deps);
  if (loaded.error) return loaded;
  const { state, steps, record } = loaded;
  const { definition } = record;
  const plan = planOf(record, { ...state, steps }, { language });
  const planned = findStep(plan, wanted);
  if (!planned) {
    return {
      error: 'NO_STEP',
      steps: plan.steps.map(({ id, title }) => ({
        step: id,
        title: cutText(title, LISTED_TITLE_CHARS)
      }))
    };
  }
  const values = runStepValuesOf(definition, state, steps, planned.id, { item, language });
  const activity = (await activitiesOf(runId, [planned], deps)).get(planned.id);
  const calls = fitting((activity?.items || []).map(callOf), PART_BYTES.calls);
  const moreCalls = calls.more + (activity?.more || 0);
  const inputs = fitting(
    values.inputs.map(({ name, from, value, shortened }) => ({
      name,
      from: from.map(({ kind, title }) => (title ? `${kind}: ${title}` : kind)),
      ...fittingValue({ value, shortened }, PART_BYTES.inputs / 2)
    })),
    PART_BYTES.inputs
  );
  const configured = definition.steps.find(entry => entry.id === planned.id);
  const setup = Object.fromEntries(
    SETUP_FIELDS.filter(field => configured[field] !== undefined).map(field => [
      field,
      configured[field]
    ])
  );
  const titles = new Map(plan.steps.map(step => [step.id, step.title]));
  const skippedBy = isSkipped(planned) ? skippedByOf(definition, steps, planned.id, titles) : null;
  return {
    step: planned.id,
    title: planned.title,
    kind: planned.kind,
    status: values.status,
    ...(values.startedAt ? { startedAt: values.startedAt } : {}),
    ...(values.completedAt ? { completedAt: values.completedAt } : {}),
    ...(values.model ? { model: values.model } : {}),
    ...(values.loop ? { loop: values.loop } : {}),
    ...(skippedBy ? { skippedBy } : {}),
    ...(Object.keys(setup).length
      ? { setup: fittingValue(shownValue(setup), PART_BYTES.setup).value }
      : {}),
    inputs: inputs.kept,
    ...(calls.kept.length ? { calls: calls.kept } : {}),
    ...(moreCalls > 0 ? { moreCalls } : {}),
    // The record of a For each does not say which item a call was made for.
    ...(planned.parent && calls.kept.length ? { callsCoverAllItems: true } : {}),
    ...(values.output ? { output: fittingValue(values.output, PART_BYTES.output) } : {}),
    // Not `error`: that would say the lookup itself failed.
    ...(values.error ? { stepError: values.error } : {})
  };
}
