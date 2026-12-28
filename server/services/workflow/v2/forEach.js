// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * For each (#3774, #3788): the parts that need no engine. The engine runs the
 * body steps of a For each once per item (`engine.js`, `_runForEach`); this
 * module says in which order, what each item's steps read, how the state of
 * the items is kept and what the step returns.
 *
 * Per-item state lives in the For each's own step entry, so a restart or a
 * takeover reads it with the rest of the steps and redoes no finished item:
 *
 * ```json
 * { "status": "running", "startedAt": "…", "total": 3,
 *   "items": { "0": { "status": "completed", "steps": { "<bodyId>": { "status", "output", … } } },
 *              "1": { "status": "failed", "steps": { … }, "error": { "code", "message" }, "step": "<bodyId>", "tries": 2 } } }
 * ```
 *
 * The keys of `items` are the item positions from 0. An item without an entry
 * has not started.
 *
 * @module services/workflow/v2/forEach
 */
import {
  MAX_FOR_EACH_ITEMS,
  dependenciesOfStep
} from '../../../validators/workflowStepSchemaV2.js';
import { STEP_STATUS, branchMapOf } from './plan.js';
import { resolveReference } from './references.js';

/** The statuses of an item. */
export const ITEM_STATUS = Object.freeze({
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
  UNKNOWN: 'unknown',
  /** A body step asked a person and waits for the answer. */
  WAITING: 'waiting'
});

/** The default number of items that run at once. */
export const DEFAULT_PARALLEL = 1;

/** An error with a code, as the engine stores it. */
function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * The body of a For each, in the order its steps run for one item: every
 * step after the body steps it reads or waits for; the definition's order
 * breaks ties. The schema refuses a circle, so every step gets a place.
 *
 * @param {Object} definition
 * @param {string} loopId
 * @returns {Object[]} The body steps.
 */
export function bodyOf(definition, loopId) {
  const body = (definition?.steps || []).filter(step => step.parent === loopId);
  const ids = new Set(body.map(step => step.id));
  // A step in the arm of a Branch comes after the Branch.
  const branchOf = branchMapOf(body);
  const deps = new Map(
    body.map(step => [
      step.id,
      [...dependenciesOfStep(step, branchOf)].filter(id => ids.has(id) && id !== step.id)
    ])
  );
  const placed = new Set();
  const order = [];
  while (order.length < body.length) {
    const next = body.find(
      step => !placed.has(step.id) && deps.get(step.id).every(id => placed.has(id))
    );
    if (!next)
      throw codedError('STEP_ORDER_BLOCKED', 'The steps of a For each wait for each other');
    placed.add(next.id);
    order.push(next);
  }
  return order;
}

/**
 * The items a For each runs over: its `items` reference read in the scope of
 * the top-level steps. A list is taken as it is, any other value as a list of
 * one; nothing at all is an error. At most `limit` items run (and never more
 * than {@link MAX_FOR_EACH_ITEMS}); `cut` says how many were left out.
 *
 * @param {Object} step - The For each.
 * @param {Object} scope - The scope of the top-level steps.
 * @returns {{items: unknown[], total: number, cut: number}}
 */
export function itemsOf(step, scope) {
  const value = resolveReference(step.items, scope);
  if (value === undefined || value === null) {
    throw codedError(
      'STEP_INPUT_MISSING',
      `The For each found nothing to go through at "${step.items}"`
    );
  }
  const all = Array.isArray(value) ? value : [value];
  const limit = Math.min(step.limit ?? MAX_FOR_EACH_ITEMS, MAX_FOR_EACH_ITEMS);
  const items = all.slice(0, limit);
  return { items, total: items.length, cut: all.length - items.length };
}

/**
 * The outputs of the finished steps among some step entries, by id.
 *
 * @param {Object<string, Object>} steps
 * @returns {Object<string, {output: unknown}>}
 */
export function outputsOf(steps = {}) {
  const outputs = {};
  for (const [id, entry] of Object.entries(steps || {})) {
    if (entry?.status === STEP_STATUS.COMPLETED) outputs[id] = { output: entry.output ?? null };
  }
  return outputs;
}

/**
 * What a body step reads for one item: the inputs and the top-level outputs,
 * the outputs of the body steps this item finished, and the item itself. In
 * repeat mode also the round (from 1) and last round's outputs (`previous`).
 *
 * @param {Object} scope - The scope of the top-level steps.
 * @param {{item: unknown, index: number, total: number, steps: Object, round?: number, previous?: Object}} at
 * @returns {Object}
 */
export function itemScopeOf(scope, { item, index, total, steps = {}, round, previous }) {
  return {
    ...scope,
    steps: { ...scope.steps, ...outputsOf(steps) },
    item,
    index,
    number: index + 1,
    total,
    ...(round !== undefined ? { round, previous: previous || {} } : {})
  };
}

/**
 * The call id of one attempt of a body step that may change something: the
 * For each, the item's number, the round after the first in repeat mode and
 * the body step, so two items or two rounds never share one.
 *
 * @param {string} loopId
 * @param {number} index - The item position, from 0.
 * @param {string} stepId
 * @param {number} attempt
 * @param {number} [round] - The round of a repeating For each, from 1.
 * @returns {string}
 */
export function itemCallIdOf(loopId, index, stepId, attempt, round = 1) {
  return `${loopId}.${index + 1}.${round > 1 ? `r${round}.` : ''}${stepId}.${attempt}`;
}

/** Add the numbers of one coverage object to a sum, field by field. */
function addCoverage(sum, coverage) {
  if (!coverage || typeof coverage !== 'object' || Array.isArray(coverage)) return;
  for (const [key, value] of Object.entries(coverage)) {
    if (typeof value === 'number' && Number.isFinite(value)) sum[key] = (sum[key] || 0) + value;
  }
}

/**
 * The output of a For each that ended:
 *
 * - `items`: with `collect`, the collected value of every finished item,
 *   lists flattened one level, in item order; without it, the output of the
 *   body's last step for every finished item, in item order;
 * - `failed`: `{ item, index, step, error }` of every item that failed;
 * - `count`: `{ total, processed, failed, skipped }` (`skipped`: items left
 *   out by `limit`);
 * - `coverage`: the sum of the numeric `coverage` fields of the body outputs,
 *   when there are any.
 *
 * @param {Object} step - The For each.
 * @param {Object[]} body - {@link bodyOf}.
 * @param {unknown[]} items
 * @param {Object} entries - The item entries by position.
 * @param {{scope: Object, cut: number}} options
 * @returns {Object}
 */
export function loopOutputOf(step, body, items, entries, { scope, cut = 0 }) {
  const out = [];
  const failed = [];
  const coverage = {};
  let coverageSeen = false;
  const rounds = [];
  const last = body.at(-1);
  items.forEach((item, index) => {
    const entry = entries[String(index)];
    if (entry?.status === ITEM_STATUS.FAILED) {
      failed.push({ item, index, step: entry.step ?? null, error: entry.error ?? null });
      return;
    }
    if (entry?.status !== ITEM_STATUS.COMPLETED) return;
    for (const bodyStep of body) {
      const output = entry.steps?.[bodyStep.id]?.output;
      if (output && typeof output === 'object' && output.coverage) {
        coverageSeen = true;
        addCoverage(coverage, output.coverage);
      }
    }
    if (step.repeat) rounds.push(entry.rounds ?? entry.round ?? 1);
    if (step.collect) {
      const value = resolveReference(
        step.collect,
        itemScopeOf(scope, {
          item,
          index,
          total: items.length,
          steps: entry.steps,
          ...(step.repeat ? { round: entry.round ?? 1, previous: entry.previous } : {})
        })
      );
      if (Array.isArray(value)) out.push(...value);
      else if (value !== undefined) out.push(value);
    } else if (last) {
      out.push(entry.steps?.[last.id]?.output ?? null);
    }
  });
  const processed = Object.values(entries).filter(
    entry => entry?.status === ITEM_STATUS.COMPLETED || entry?.status === ITEM_STATUS.FAILED
  ).length;
  return {
    items: out,
    failed,
    count: { total: items.length + cut, processed, failed: failed.length, skipped: cut },
    ...(step.repeat ? { rounds } : {}),
    ...(coverageSeen ? { coverage } : {})
  };
}

/**
 * The For each entry of an execution taken up after its server stopped: an
 * item whose body step was running starts that step again when that changes
 * nothing (`repeat.js`); when it may have changed something the item's outcome is unknown,
 * and so is the For each's. Finished items stay as they are.
 *
 * @param {Object} entry - The For each's step entry, `running`.
 * @param {Object[]} body - {@link bodyOf}.
 * @param {(step: Object|undefined) => boolean} isRepeatable
 * @param {string} loopId
 * @returns {{entry: Object, unknown: Array<{index: number, stepId: string, callId: string, kind: string}>, repeated: Array<{stepId: string, callId: string, startedAt?: string}>}}
 *   `repeated`: the recorded calls that were cut off and run again
 */
export function recoverLoopEntry(entry, body, isRepeatable, loopId) {
  const byId = new Map(body.map(step => [step.id, step]));
  const items = {};
  const unknown = [];
  const repeated = [];
  for (const [key, item] of Object.entries(entry.items || {})) {
    if (item?.status !== ITEM_STATUS.RUNNING) {
      items[key] = item;
      continue;
    }
    const steps = {};
    let itemUnknown = false;
    for (const [id, stepEntry] of Object.entries(item.steps || {})) {
      if (stepEntry?.status !== STEP_STATUS.RUNNING) {
        steps[id] = stepEntry;
      } else if (isRepeatable(byId.get(id))) {
        if (stepEntry.callId) {
          repeated.push({ stepId: id, callId: stepEntry.callId, startedAt: stepEntry.startedAt });
        }
        steps[id] = {
          status: STEP_STATUS.PENDING,
          ...(stepEntry.attempt ? { attempt: stepEntry.attempt } : {})
        };
      } else {
        steps[id] = { ...stepEntry, status: STEP_STATUS.UNKNOWN };
        itemUnknown = true;
        const attempt = stepEntry.attempt || 1;
        unknown.push({
          index: Number(key),
          stepId: id,
          kind: byId.get(id)?.kind || 'unknown',
          callId:
            stepEntry.callId || itemCallIdOf(loopId, Number(key), id, attempt, item.round ?? 1)
        });
      }
    }
    items[key] = { ...item, status: itemUnknown ? ITEM_STATUS.UNKNOWN : item.status, steps };
  }
  const { status: _status, ...rest } = entry;
  return {
    entry: {
      ...rest,
      status: unknown.length > 0 ? STEP_STATUS.UNKNOWN : STEP_STATUS.PENDING,
      items
    },
    unknown,
    repeated
  };
}

/**
 * The body steps of a For each whose outcome is still unknown. "Run again"
 * resets one of them; while another is left, the loop does not go on, so no
 * second write runs again without its owner's choice.
 * @param {Object} entry - The For each's step entry.
 * @param {string} loopId
 * @returns {Array<{index: number, stepId: string, callId: string}>}
 */
export function unknownItemSteps(entry, loopId) {
  const out = [];
  for (const [key, item] of Object.entries(entry?.items || {})) {
    for (const [id, stepEntry] of Object.entries(item?.steps || {})) {
      if (stepEntry?.status !== STEP_STATUS.UNKNOWN) continue;
      const attempt = stepEntry.attempt || 1;
      out.push({
        index: Number(key),
        stepId: id,
        callId: stepEntry.callId || itemCallIdOf(loopId, Number(key), id, attempt)
      });
    }
  }
  return out;
}

/**
 * How often each body step of an item was tried, over its rounds. Each try has
 * its own number, so none sends another system the key of an earlier one.
 * @param {Object} item
 * @returns {Object<string, number>} By step id; empty for steps that change nothing.
 */
export function triesOf(item) {
  const tried = { ...item?.tried };
  for (const [id, entry] of Object.entries(item?.steps || {})) {
    if (entry?.attempt) tried[id] = Math.max(tried[id] || 0, entry.attempt);
  }
  return tried;
}

/**
 * The For each entry kept when a failed or ended run is restarted: the items
 * that finished stay, so they never run again; the others start over, with new
 * attempts (`attemptsBefore`), as a restarted plain step does.
 * @param {Object} entry
 * @returns {Object} The entry, pending, with its finished items and what was tried of the others.
 */
export function restartLoopEntry(entry) {
  const items = {};
  for (const [key, item] of Object.entries(entry?.items || {})) {
    if (item?.status === ITEM_STATUS.COMPLETED) {
      items[key] = item;
      continue;
    }
    const tried = triesOf(item);
    if (Object.keys(tried).length > 0) items[key] = { tried, attemptsBefore: tried };
  }
  return {
    status: STEP_STATUS.PENDING,
    ...(entry?.attempt ? { attempt: entry.attempt } : {}),
    ...(entry?.startedAt ? { startedAt: entry.startedAt } : {}),
    // The approval of a loop of a model-written plan stays: the person
    // approved these items, and asking again would list the finished ones.
    ...(entry?.loopApproval ? { loopApproval: entry.loopApproval } : {}),
    items
  };
}

/**
 * The For each entry when "Run again" was chosen for the body step of one of
 * its items: that step runs again with a new attempt, the rest stays.
 *
 * @param {Object} entry
 * @param {string} callId - The call id the run needed a decision for.
 * @returns {Object|null} The entry, or null when no item step has that call id.
 */
export function rerunLoopEntry(entry, callId) {
  for (const [key, item] of Object.entries(entry?.items || {})) {
    for (const [id, stepEntry] of Object.entries(item?.steps || {})) {
      if (stepEntry?.status !== STEP_STATUS.UNKNOWN || stepEntry.callId !== callId) continue;
      return {
        ...entry,
        status: STEP_STATUS.PENDING,
        items: {
          ...entry.items,
          [key]: {
            ...item,
            status: ITEM_STATUS.RUNNING,
            steps: {
              ...item.steps,
              [id]: {
                status: STEP_STATUS.PENDING,
                attempt: stepEntry.attempt || 1,
                // The same change once more: the other system sees the first call's key.
                keyCallId: stepEntry.keyCallId || callId
              }
            }
          }
        }
      };
    }
  }
  return null;
}
