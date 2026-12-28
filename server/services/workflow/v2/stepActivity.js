// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What each step of a workflow run does and did: its searches, the documents
 * and pages it opened, the connected systems it called, its sub-agents, and
 * whether it waits for the model. The plan route sends it with each step
 * (`steps[].activity`), and the run page and a planned agent's chat draw it
 * with the activity list of a chat answer.
 *
 * It is read from the run's ledger, so it is the same for a client that comes
 * back later. The events of a step carry its id (`loop/segmentScope.js`). A
 * step with a fresh context works in a run of its own, which the ledger names
 * (`segment/start.childRunId`); its calls are read from that run's ledger.
 *
 * The rows are those of a chat (`shared/run/toolActivity.js`), bounded as a
 * stored answer's are (`chat/runActivity.js`).
 *
 * @module services/workflow/v2/stepActivity
 */
import { RUN_LOG_EVENTS, SSE_V2_EVENTS } from '../../../../shared/runEvents.js';
import { createStreamState, reduceRunEvents } from '../../../../shared/run/runReducer.js';
import { buildToolActivity } from '../../../../shared/run/toolActivity.js';
import { boundStoredActivity } from '../../chat/runActivity.js';
import { projectLedgerEvent } from '../../loop/RunStream.js';
import {
  recordStepActivityCacheEvent,
  registerStepActivityCacheObserver
} from '../../../telemetry/metrics.js';

/** The most rows of a step; a loop over many items shows its newest. */
export const MAX_STEP_ROWS = 50;

/** The most runs of their own that are read for one step, the newest ones. */
export const MAX_CHILD_RUNS = 10;

/** A step in one of these statuses does nothing more. */
// `pending` with recorded work: a body step of a For each that repeats its one
// item, whose turn in this round has not come yet; its earlier rounds ended.
const SETTLED = new Set(['completed', 'failed', 'skipped', 'unknown', 'pending']);

/** How a run ended, for the rows of a step in a settled status. */
const RUN_STATUS_OF_STEP = Object.freeze({
  completed: 'completed',
  pending: 'completed',
  failed: 'error'
});

/** The frames a row is made of; a result's text is not one of them. */
function framesOf(events) {
  return events.flatMap(event => {
    if (event.type === RUN_LOG_EVENTS.MESSAGE_ASSISTANT && !event.data?.groundingMetadata) {
      return [];
    }
    return projectLedgerEvent(event)
      .filter(frame => frame.type !== SSE_V2_EVENTS.STREAM_ERROR)
      .map(({ seq: _seq, ...frame }) =>
        frame.type === SSE_V2_EVENTS.STEP_COMPLETED
          ? { ...frame, data: { ...frame.data, content: '', toolCalls: [] } }
          : frame
      );
  });
}

/** Whether the model of a segment gave its last answer: one that calls no tool. */
function answered(events) {
  const last = events.findLast(event => event.type === RUN_LOG_EVENTS.MESSAGE_ASSISTANT);
  return Boolean(last) && !last.data?.toolCalls?.length;
}

/**
 * The rows of one segment, folded on their own: two steps can use the same
 * call ids.
 */
function segmentActivity(runId, segment, events, stepStatus) {
  const started = {
    v: 2,
    runId,
    ts: events[0]?.ts,
    type: SSE_V2_EVENTS.RUN_STARTED,
    data: { kind: 'workflow', refs: {} }
  };
  const settled = SETTLED.has(stepStatus);
  const done = settled || answered(events);
  const frames = [started, ...framesOf(events)];
  if (done) {
    frames.push({
      ...started,
      ts: events.at(-1)?.ts,
      type: SSE_V2_EVENTS.RUN_ENDED,
      data: { status: settled ? RUN_STATUS_OF_STEP[stepStatus] || 'aborted' : 'completed' }
    });
  }
  const run = reduceRunEvents(createStreamState(runId), frames).runs[runId];
  const items = (buildToolActivity(run)?.items || []).map(item => ({
    ...item,
    // Unique within the step, whatever ids its model gave the calls.
    id: `${segment}/${item.id}`
  }));
  const busy = items.some(item => item.status === 'running');
  return { items, since: !done && !busy ? (events.at(-1)?.ts ?? null) : null };
}

/** The events of a run, by step and then by segment, in the order they started. */
function segmentsByStep(events) {
  const steps = new Map();
  for (const event of events) {
    const { stepId, segment } = event.data || {};
    if (typeof stepId !== 'string' || typeof segment !== 'string') continue;
    if (!steps.has(stepId)) steps.set(stepId, { segments: new Map(), childRunIds: [] });
    const step = steps.get(stepId);
    if (event.data.childRunId) {
      step.childRunIds.push(event.data.childRunId);
      continue;
    }
    if (!step.segments.has(segment)) step.segments.set(segment, []);
    step.segments.get(segment).push(event);
  }
  return steps;
}

/**
 * The activity of each step of a run.
 *
 * @param {Object} params
 * @param {string} params.runId - The execution id.
 * @param {Array<{id: string, status: string}>} params.steps - The plan's steps (`plan.js`).
 * @param {{readEvents: Function}} params.runLog
 * @param {number} [params.now]
 * @returns {Promise<Map<string, {items: Object[], more?: number, moreRuns?: number,
 *   waitingMs?: number}>>}
 *   By step id. `items` are the rows, oldest first; `more` how many older rows
 *   were left out of the runs that were read; `moreRuns` how many older runs of
 *   the step (the items of a For each) were not read, so their rows are not
 *   counted; `waitingMs` how long the step has waited for the model. A
 *   step with nothing to show has no entry.
 */
export async function stepActivitiesOf({ runId, steps, runLog, now = Date.now() }) {
  const byStep = segmentsByStep(await runLog.readEvents(runId, { dropLate: true }));
  const activities = new Map();
  for (const { id, status } of steps) {
    const recorded = byStep.get(id);
    if (!recorded) continue;
    const parts = [...recorded.segments].map(([segment, events]) =>
      segmentActivity(runId, segment, events, status)
    );
    const moreRuns = Math.max(0, recorded.childRunIds.length - MAX_CHILD_RUNS);
    const children = await Promise.all(
      recorded.childRunIds.slice(-MAX_CHILD_RUNS).map(async childRunId => {
        const events = await runLog.readEvents(childRunId, { dropLate: true });
        return events.length > 0 ? segmentActivity(childRunId, childRunId, events, status) : null;
      })
    );
    parts.push(...children.filter(Boolean));
    const all = parts.flatMap(part => part.items);
    const items =
      boundStoredActivity({ toolActivity: { items: all.slice(-MAX_STEP_ROWS) } })?.toolActivity
        ?.items || [];
    const since = parts
      .map(part => Date.parse(part.since))
      .filter(Number.isFinite)
      .sort((a, b) => a - b)
      .at(-1);
    const waiting = !SETTLED.has(status) && status !== 'waiting' && since !== undefined;
    if (items.length === 0 && !waiting) continue;
    activities.set(id, {
      items,
      ...(all.length > items.length ? { more: all.length - items.length } : {}),
      ...(moreRuns > 0 ? { moreRuns } : {}),
      ...(waiting ? { waitingMs: Math.max(0, now - since) } : {})
    });
  }
  return activities;
}

/** A read is not repeated before this many times its own duration has passed. */
const REUSE_FACTOR = 20;
const MAX_REUSE_MS = 30_000;
const MAX_CACHED_RUNS = 200;

/**
 * {@link stepActivitiesOf} for clients that ask every few seconds: a ledger
 * is read whole, and the one of a loop over many documents is large. What a
 * read found is given again until twenty times its duration has passed, or
 * until a step changes its status.
 *
 * @param {{read?: Function, clock?: () => number}} [deps]
 * @returns {(params: Object) => Promise<Map<string, Object>>}
 */
export function createStepActivityReader({
  read = stepActivitiesOf,
  clock = () => performance.now()
} = {}) {
  const cache = new Map();
  registerStepActivityCacheObserver({ getSize: () => cache.size });
  return async function readStepActivities(params) {
    const key = params.steps.map(step => `${step.id}=${step.status}`).join('|');
    const known = cache.get(params.runId);
    if (known && known.key === key && (known.until === null || clock() < known.until)) {
      recordStepActivityCacheEvent('hit');
      return known.result;
    }
    recordStepActivityCacheEvent('miss');
    const startedAt = clock();
    const entry = { key, until: null, result: null };
    entry.result = Promise.resolve(read(params)).then(
      result => {
        const now = clock();
        entry.until = now + Math.min(MAX_REUSE_MS, (now - startedAt) * REUSE_FACTOR);
        return result;
      },
      error => {
        if (cache.get(params.runId) === entry) cache.delete(params.runId);
        throw error;
      }
    );
    cache.delete(params.runId);
    cache.set(params.runId, entry);
    while (cache.size > MAX_CACHED_RUNS) {
      cache.delete(cache.keys().next().value);
      recordStepActivityCacheEvent('eviction');
    }
    return entry.result;
  };
}
