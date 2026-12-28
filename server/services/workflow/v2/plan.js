// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The plan of a new-engine execution (#3788): the steps of the definition the
 * run executes, each with its title, its place and its status. The plan route
 * (`GET /api/runs/{runId}/plan`) and the execution page show it.
 *
 * @module services/workflow/v2/plan
 */
import { dependenciesOfStep } from '../../../validators/workflowStepSchemaV2.js';
import { isUnused, sumWorkUsage } from '../../usage/workUsage.js';
import { getStepKind } from './steps/index.js';

/** The statuses a step can have in the state of an execution. */
export const STEP_STATUS = Object.freeze({
  PENDING: 'pending',
  RUNNING: 'running',
  WAITING: 'waiting',
  COMPLETED: 'completed',
  FAILED: 'failed',
  SKIPPED: 'skipped',
  /**
   * A step that may change something was in flight when its server stopped:
   * whether it took effect is not known, and the engine does not run it again.
   */
  UNKNOWN: 'unknown'
});

/**
 * Step id to the id of the Branch that routes to it.
 *
 * @param {Object[]} steps
 * @returns {Map<string, string>}
 */
export function branchMapOf(steps = []) {
  const branchOf = new Map();
  for (const step of steps) {
    if (step.kind !== 'branch') continue;
    for (const target of [...(step.ifTrue || []), ...(step.ifFalse || [])]) {
      if (!branchOf.has(target)) branchOf.set(target, step.id);
    }
  }
  return branchOf;
}

/** A localized text in the reader's language, else English, else the first one. */
function localized(text, language) {
  if (typeof text === 'string') return text;
  if (!text || typeof text !== 'object') return null;
  return text[language] || text.en || Object.values(text)[0] || null;
}

/**
 * The title of a step: its own, else the title of its kind.
 *
 * @param {Object} step
 * @param {string} [language]
 * @returns {string}
 */
export function stepTitleOf(step, language = 'en') {
  return (
    localized(step.title, language) || localized(getStepKind(step.kind)?.title, language) || step.id
  );
}

/** The longest label of an item that a run keeps for its failed-items list. */
export const MAX_ITEM_LABEL_CHARS = 120;

/** The fields that name an item, in the order they are tried. */
const ITEM_LABEL_FIELDS = ['title', 'name', 'fileName', 'filename', 'label', 'id', 'url'];

/**
 * A short label of an item for the failed-items list of the run view: the
 * item itself when it is a short text or a number, else its first naming
 * field. `null` when nothing names it; the view then shows its number only.
 *
 * @param {unknown} item
 * @returns {string|null}
 */
export function itemLabelOf(item) {
  const cut = text => {
    const flat = String(text).replace(/\s+/g, ' ').trim();
    if (!flat) return null;
    return flat.length > MAX_ITEM_LABEL_CHARS
      ? `${flat.slice(0, MAX_ITEM_LABEL_CHARS - 1)}…`
      : flat;
  };
  if (typeof item === 'string') return cut(item);
  if (typeof item === 'number' && Number.isFinite(item)) return String(item);
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  for (const field of ITEM_LABEL_FIELDS) {
    const value = item[field];
    if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) {
      const label = cut(value);
      if (label) return label;
    }
  }
  return null;
}

/** The most failed items a plan lists; the rest are counted in `failedItemsMore`. */
export const MAX_PLAN_FAILED_ITEMS = 100;

/** The statuses of a For each item (`forEach.js`, `ITEM_STATUS`). */
const ITEM_FAILED = 'failed';
const ITEM_SETTLED = new Set(['completed', ITEM_FAILED]);

/** One failed item of the plan. */
function failedItemOf({ number, label, step, error }, stepsById, language) {
  const at = stepsById.get(step);
  return {
    number,
    label: typeof label === 'string' ? label : null,
    step: step ?? null,
    stepTitle: at ? stepTitleOf(at, language) : null,
    code: error?.code ?? null,
    message: typeof error?.message === 'string' ? error.message.slice(0, 500) : null
  };
}

/** The progress of a For each that ended, from its output (`loopOutputOf`). */
function endedLoopProgressOf(output, stepsById, language) {
  const count = output?.count;
  if (!count || typeof count.total !== 'number') return null;
  const skipped = count.skipped || 0;
  const failed = (Array.isArray(output.failed) ? output.failed : []).map(entry =>
    failedItemOf(
      {
        number: entry.index + 1,
        label: itemLabelOf(entry.item),
        step: entry.step,
        error: entry.error
      },
      stepsById,
      language
    )
  );
  return {
    progress: {
      total: count.total - skipped,
      done: count.processed ?? 0,
      failed: count.failed ?? failed.length,
      running: 0,
      waiting: 0,
      skipped
    },
    failedItems: failed.slice(0, MAX_PLAN_FAILED_ITEMS),
    failedItemsMore: Math.max(0, failed.length - MAX_PLAN_FAILED_ITEMS)
  };
}

/**
 * The progress of a For each from its step entry: how many items there are,
 * how many finished, failed, run or wait, how many its `limit` left out, and
 * the items that failed, each with its number from 1, the label the engine
 * kept, the body step it failed at and that step's error. `null` before the
 * For each listed its items.
 *
 * @param {Object|undefined} entry - The For each's step entry.
 * @param {Map<string, Object>} stepsById - The definition's steps.
 * @param {string} language
 * @returns {Object|null}
 */
export function loopProgressOf(entry, stepsById, language = 'en') {
  if (!entry) return null;
  // A finished For each keeps its output only: the counts and failures are there.
  if (typeof entry.total !== 'number')
    return entry.output ? endedLoopProgressOf(entry.output, stepsById, language) : null;
  const counts = { total: entry.total, done: 0, failed: 0, running: 0, waiting: 0 };
  const failed = [];
  for (const [key, item] of Object.entries(entry.items || {})) {
    const status = item?.status;
    if (ITEM_SETTLED.has(status)) counts.done += 1;
    if (status === ITEM_FAILED) {
      counts.failed += 1;
      failed.push(
        failedItemOf(
          { number: Number(key) + 1, label: item.label, step: item.step, error: item.error },
          stepsById,
          language
        )
      );
    } else if (status === 'running') counts.running += 1;
    else if (status === 'waiting') counts.waiting += 1;
  }
  failed.sort((a, b) => a.number - b.number);
  return {
    progress: { ...counts, skipped: typeof entry.cut === 'number' ? entry.cut : 0 },
    failedItems: failed.slice(0, MAX_PLAN_FAILED_ITEMS),
    failedItemsMore: Math.max(0, failed.length - MAX_PLAN_FAILED_ITEMS)
  };
}

/**
 * What the For each steps of a run did not work through: the items that
 * failed, and the items over a step's own limit. A finished run with any is
 * shown as partly done, so nobody takes its result for a complete one.
 *
 * @param {Object|null} definition - The definition the run executes.
 * @param {Object|null} steps - The step entries of the run.
 * @returns {{failed: number, overLimit: number, total: number}|null} `total`
 *   counts every item, also those over the limit; null when nothing is missing
 */
export function leftOutOf(definition, steps) {
  const leftOut = { failed: 0, overLimit: 0, total: 0 };
  for (const step of definition?.steps || []) {
    if (step.kind !== 'for-each' || step.parent) continue;
    const progress = loopProgressOf(steps?.[step.id], new Map())?.progress;
    if (!progress) continue;
    leftOut.failed += progress.failed;
    leftOut.overLimit += progress.skipped;
    leftOut.total += progress.total + progress.skipped;
  }
  return leftOut.failed > 0 || leftOut.overLimit > 0 ? leftOut : null;
}

/**
 * Whether a step shows in a chat's list of workflow steps: every step but the
 * Start, which only takes the inputs. The chat shows what the server says
 * (`chatVisible`); it never decides by the kind of a step.
 *
 * @param {Object} step
 * @returns {boolean}
 */
export function isChatVisibleStep(step) {
  return step?.kind !== 'start';
}

/** The `usage` field of a plan or a step; none when nothing was used. */
const usageField = usage => (isUnused(usage) ? {} : { usage });

/**
 * The one item of a For each that repeats it until a check holds (`repeat`,
 * "Work and review until it holds"), while it runs: what the run view shows
 * instead of "0 of 1", the round and its body steps one by one.
 *
 * @param {Object} step - The For each.
 * @param {Object|undefined} entry - Its step entry.
 * @returns {Object|null} The item's entry, or null
 */
function soleRepeatingItemOf(step, entry) {
  if (step?.kind !== 'for-each' || !step.repeat || entry?.total !== 1) return null;
  const item = entry.items?.['0'];
  // Waiting counts: a round that asks a person is still the round it is in.
  return item && (item.status === STEP_STATUS.RUNNING || item.status === STEP_STATUS.WAITING)
    ? item
    : null;
}

/** The status a body step shows: its own in a repeating For each of one item, else its loop's. */
function bodyStatusOf(step, state, stepsById) {
  const loopStatus = state?.steps?.[step.parent]?.status || STEP_STATUS.PENDING;
  const item = soleRepeatingItemOf(stepsById.get(step.parent), state?.steps?.[step.parent]);
  return item ? item.steps?.[step.id]?.status || STEP_STATUS.PENDING : loopStatus;
}

/**
 * The plan of an execution.
 *
 * @param {Object} record - The definition record (`DefinitionStore.get`).
 * @param {Object|null} state - The execution state.
 * @param {Object} [options]
 * @param {string} [options.language]
 * @param {Object|null} [options.usage] - What each step used, by step id (`engine.usageOf`).
 * @returns {{revision: number, definitionHash: string, locked: boolean, usage?: Object,
 *   leftOut: Object|null, steps: Object[]}} `leftOut` is what {@link leftOutOf} counts. `usage` (`{ inputTokens, outputTokens, toolCalls }`) is what the run used in
 *   all, and on a step what it used; a For each includes its body. Left out where nothing was.
 */
export function planOf(record, state, { language = 'en', usage = null } = {}) {
  const steps = record.definition?.steps || [];
  const branchOf = branchMapOf(steps);
  const known = new Set(steps.map(step => step.id));
  const stepsById = new Map(steps.map(step => [step.id, step]));
  return {
    revision: record.revision,
    definitionHash: record.definitionHash,
    locked: record.source?.locked !== false,
    ...usageField(sumWorkUsage(...Object.values(usage || {}))),
    leftOut: leftOutOf(record.definition, state?.steps),
    steps: steps.map(step => {
      const entry = state?.steps?.[step.id];
      const loop = step.kind === 'for-each' ? loopProgressOf(entry, stepsById, language) : null;
      const item = soleRepeatingItemOf(step, entry);
      if (loop?.progress && Number.isInteger(item?.round)) {
        loop.progress = { ...loop.progress, round: item.round, maxRounds: step.repeat.maxRounds };
      }
      return {
        id: step.id,
        kind: step.kind,
        title: stepTitleOf(step, language),
        // A body step runs once per item: it shows the status of its For each,
        // or its own when the For each repeats one item round by round.
        status: step.parent
          ? bodyStatusOf(step, state, stepsById)
          : entry?.status || STEP_STATUS.PENDING,
        parent: step.parent ?? null,
        after: [...dependenciesOfStep(step, branchOf)].filter(id => known.has(id)),
        chatVisible: isChatVisibleStep(step),
        // What the author wrote to show while the step runs (`progress`).
        ...(entry?.status === STEP_STATUS.RUNNING && entry.note ? { note: entry.note } : {}),
        ...(loop || {}),
        // Finished, but some items failed or were over the limit.
        ...(entry?.status === STEP_STATUS.COMPLETED &&
        (loop?.progress?.failed > 0 || loop?.progress?.skipped > 0)
          ? { partial: true }
          : {}),
        ...usageField(
          sumWorkUsage(
            ...steps
              .filter(({ id, parent }) => id === step.id || parent === step.id)
              .map(({ id }) => usage?.[id])
          )
        )
      };
    })
  };
}
