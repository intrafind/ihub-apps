// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Request throttling utility supporting per-model and per-tool limits.
 * Keeps an in-memory queue for each identifier so provider rate limits are not exceeded.
 *
 * In cluster mode the limits are enforced across all workers: the primary
 * process holds one slot counter and queue per identifier, and workers acquire
 * and release slots over the cluster bus. Counting per worker turned a
 * configured concurrency of 1 into one request per worker, and the provider
 * answered with 429s. Identifiers without a limit never leave the worker.
 */
import cluster from 'node:cluster';
import configCache from './configCache.js';
import { endpointModel } from '../shared/modelEndpoints.js';
import { httpFetch } from './utils/httpConfig.js';
import { recordLlmQueued, recordRateLimitHit } from './telemetry/metrics.js';
import { isClusterBusActive, request, respondInPrimary } from './clusterBus.js';
import logger from './utils/logger.js';
import { Histogram, registerGauge, statRecord } from './telemetry/waitDiagnostics.js';

/**
 * Per-id slot counters for the `diagnostics` of
 * `GET /api/admin/system/resources`: `requests` that needed a slot, how many
 * `queued` behind others, `fallbacks` to this worker's own limits when the
 * primary gave no slot, and `wait` from asking to running (incl. the delay).
 */
const throttleRecord = () => ({ requests: 0, queued: 0, fallbacks: 0, wait: new Histogram() });
const throttleStats = id => statRecord('throttle', id, throttleRecord);

/**
 * Throttle settings of ids that have no tool file any more (the built-in web
 * search tools): `id → { concurrency?, requestDelayMs? }`, registered by their
 * connector at import.
 */
const throttleHints = new Map();

/** Register the concurrency and delay of an id (a tool id or provider id). */
export function registerThrottleHints(id, hints) {
  if (typeof id === 'string' && id && hints && typeof hints === 'object') {
    throttleHints.set(id, hints);
  }
}

const lastCompleted = new Map(); // id -> timestamp when last request finished

const queues = new Map(); // id -> array of pending tasks
const actives = new Map(); // id -> number of active requests

// Any configured value below 1 disables throttling (treated as unlimited)

function normalizeLimit(value) {
  return typeof value === 'number' && value >= 1 ? value : Infinity;
}

/**
 * How many calls to an id may run at once, cluster-wide: a registered hint,
 * then the model's own `concurrency`, then the platform's `requestConcurrency`.
 *
 * @param {string} id - Model id, tool id or 'default'
 * @returns {number} The limit; Infinity for none
 */
/**
 * The model a throttle id stands for, or undefined for a tool or 'default'.
 * `<model>@<n>` is endpoint n of a model with several (`shared/modelEndpoints.js`;
 * a model id has no `@`): its slots are its own, with its own `concurrency` when it sets one.
 * `…#long` is the place for its very long prompts (`services/loop/longPrompts.js`).
 */
function modelOfThrottleId(throttleId) {
  const id = String(throttleId).replace(/#long$/, '');
  const { data: models = [] } = configCache.getModels() || {};
  const model = models.find(m => m.id === id);
  const endpoint = model ? null : /^(.+)@(\d+)$/.exec(id);
  if (!endpoint) return model;
  const owner = models.find(m => m.id === endpoint[1]);
  return owner?.endpoints?.[endpoint[2]] ? endpointModel(owner, Number(endpoint[2])) : undefined;
}

export function getConcurrency(id = 'default') {
  const platform = configCache.getPlatform() || {};
  const model = modelOfThrottleId(id);
  const hint = throttleHints.get(id);
  if (hint && typeof hint.concurrency === 'number') return normalizeLimit(hint.concurrency);
  if (model && typeof model.concurrency === 'number') return normalizeLimit(model.concurrency);
  return normalizeLimit(platform.requestConcurrency);
}

/** A call that waited at least this long for a slot is reported. */
export const SLOW_SLOT_WAIT_MS = 2000;

/** At most one warning per id in this interval; the count covers the rest. */
const SLOW_SLOT_WAIT_LOG_INTERVAL_MS = 60 * 1000;

/** id → { count, unlogged, loggedAt }, in this process. */
const slowSlotWaits = new Map();

/**
 * Count, and log at most once a minute per id, a call that waited long for a
 * slot: the sign that the model's concurrency is lower than the demand, so
 * admins can raise it (or the backend's capacity).
 *
 * @param {string} id - Model or tool id
 * @param {number} waitedMs - Time from asking for a slot to getting one
 */
function noteSlotWait(id, waitedMs) {
  if (!(waitedMs >= SLOW_SLOT_WAIT_MS)) return;
  const entry = slowSlotWaits.get(id) || { count: 0, unlogged: 0, loggedAt: 0 };
  entry.count += 1;
  entry.unlogged += 1;
  slowSlotWaits.set(id, entry);
  const now = Date.now();
  if (now - entry.loggedAt < SLOW_SLOT_WAIT_LOG_INTERVAL_MS) return;
  logger.warn(
    'Request throttle: calls waited for a free slot; raise the concurrency if the backend can take more',
    {
      component: 'RequestThrottler',
      id,
      slowWaits: entry.unlogged,
      lastWaitMs: Math.round(waitedMs),
      thresholdMs: SLOW_SLOT_WAIT_MS
    }
  );
  entry.loggedAt = now;
  entry.unlogged = 0;
}

/**
 * Calls of this process that waited at least SLOW_SLOT_WAIT_MS for a slot,
 * per id, since start.
 *
 * @returns {Record<string, number>}
 */
export function getSlowSlotWaits() {
  return Object.fromEntries([...slowSlotWaits].map(([id, entry]) => [id, entry.count]));
}

function getDelay(id = 'default') {
  const platform = configCache.getPlatform() || {};
  const model = modelOfThrottleId(id);
  const hint = throttleHints.get(id);
  if (hint && typeof hint.requestDelayMs === 'number') return hint.requestDelayMs;
  if (model && typeof model.requestDelayMs === 'number') return model.requestDelayMs;
  return typeof platform.requestDelayMs === 'number' ? platform.requestDelayMs : 0;
}

/**
 * Run an arbitrary async function through the per-id concurrency + delay queue.
 * This is the throttling primitive; `throttledFetch` is a thin wrapper around it.
 *
 * Use this (instead of `throttledFetch`) when the outbound call must go through
 * a different transport than `httpFetch` — e.g. the SSRF-guarded `safeFetch`
 * used by the OpenAPI tool runner — while still honoring per-tool
 * concurrency/requestDelayMs limits.
 *
 * Limits come from the model or tool config of that id. A caller whose limits
 * live elsewhere (a people directory's `concurrency` and `requestDelayMs`)
 * passes them explicitly; they then apply instead of the config lookup.
 *
 * @param {string} id - Resource identifier (model id, tool id, or 'default')
 * @param {() => Promise<any>} fn - Work to run inside the throttle slot
 * @param {{concurrency?: number, delayMs?: number, clusterWaitMs?: number}} [limits] -
 *   Explicit limits for this id; `clusterWaitMs`: how long to wait in the cluster queue
 *   before running on this worker's own limits
 * @returns {Promise<any>} Resolves/rejects with fn's result
 */
export function throttledRun(id = 'default', fn, limits = null) {
  const concurrencyOf = limits ? () => normalizeLimit(limits.concurrency) : getConcurrency;
  const delayOf = limits
    ? () => (typeof limits.delayMs === 'number' && limits.delayMs > 0 ? limits.delayMs : 0)
    : getDelay;
  const limit = concurrencyOf(id);
  const delayMs = delayOf(id);
  // Nothing to enforce: no queue, no bookkeeping, no round trip.
  if (limit === Infinity && !(delayMs > 0)) return Promise.resolve().then(fn);
  if (isClusterBusActive() && !cluster.isPrimary) {
    return clusterThrottledRun(
      id,
      limit,
      delayMs,
      fn,
      concurrencyOf,
      delayOf,
      limits?.clusterWaitMs
    );
  }
  return localThrottledRun(id, fn, concurrencyOf, delayOf);
}

function localThrottledRun(
  id,
  fn,
  concurrencyOf = getConcurrency,
  delayOf = getDelay,
  diag = throttleStats(id),
  startedAt = performance.now()
) {
  if (!queues.has(id)) {
    queues.set(id, []);
    actives.set(id, 0);
  }

  const queue = queues.get(id);
  diag.requests += 1;
  const askedAt = Date.now();

  return new Promise((resolve, reject) => {
    const execute = async () => {
      noteSlotWait(id, Date.now() - askedAt);
      actives.set(id, actives.get(id) + 1);
      try {
        const delay = delayOf(id);
        const lastTime = lastCompleted.get(id) || 0;
        const wait = Math.max(0, delay - (Date.now() - lastTime));
        if (wait > 0) {
          await new Promise(r => setTimeout(r, wait));
        }
        diag.wait.record(performance.now() - startedAt);

        const res = await fn();
        resolve(res);
      } catch (error) {
        reject(error);
      } finally {
        actives.set(id, actives.get(id) - 1);
        lastCompleted.set(id, Date.now());
        if (queue.length > 0) {
          const next = queue.shift();
          next();
        }
      }
    };

    if (actives.get(id) < concurrencyOf(id)) {
      void execute();
    } else {
      // The request had to wait for a slot - that's a throttler hit. We use
      // the "llm" scope because all current callers are LLM/tool calls.
      // Pass id as the "route" so dashboards can group by model id.
      const modelId = modelOfThrottleId(id)?.id;
      recordRateLimitHit('llm', modelId ?? id);
      diag.queued += 1;
      // Saturation before the provider's 429s: a model call waiting for a slot.
      if (modelId) recordLlmQueued(1, modelId);
      queue.push(
        modelId
          ? () => {
              recordLlmQueued(-1, modelId);
              return execute();
            }
          : execute
      );
    }
  });
}

// ---------------------------------------------------------------------------
// Cluster-wide slots, held by the primary
// ---------------------------------------------------------------------------

const ACQUIRE_CHANNEL = 'throttle:acquire';
const RELEASE_CHANNEL = 'throttle:release';
const CANCEL_CHANNEL = 'throttle:cancel';

/**
 * How long a worker waits in the cluster queue before running on its own
 * worker's limits instead. Generous: a queue behind slow LLM calls is normal.
 */
const CLUSTER_ACQUIRE_TIMEOUT_MS = 10 * 60 * 1000;
const RELEASE_TIMEOUT_MS = 1500;

let nextTicket = 1;

async function clusterThrottledRun(
  id,
  limit,
  delayMs,
  fn,
  concurrencyOf,
  delayOf,
  waitMs = CLUSTER_ACQUIRE_TIMEOUT_MS
) {
  const ticket = `${process.pid}:${nextTicket++}`;
  const diag = throttleStats(id);
  const startedAt = performance.now();
  const askedAt = Date.now();
  // Waiting for the primary's slot counts as queued (the ask itself is a
  // round trip of about a millisecond).
  const modelId = modelOfThrottleId(id)?.id;
  if (modelId) recordLlmQueued(1, modelId);
  let grant;
  try {
    grant = await request(
      ACQUIRE_CHANNEL,
      { id, limit, delayMs, ticket, pid: process.pid },
      { timeoutMs: waitMs, primaryOnly: true }
    );
  } finally {
    if (modelId) recordLlmQueued(-1, modelId);
  }
  if (!grant?.granted) {
    // No answer from the primary. Withdraw the ticket, in case a slot is
    // granted to it after all, and fall back to this worker's own limits.
    void request(
      CANCEL_CHANNEL,
      { id, ticket },
      { timeoutMs: RELEASE_TIMEOUT_MS, primaryOnly: true }
    );
    logger.warn('Request throttle: no slot from the primary process; using this worker only', {
      component: 'RequestThrottler',
      id
    });
    diag.fallbacks += 1;
    // Counted as a local request; its wait includes the unanswered ask.
    return localThrottledRun(id, fn, concurrencyOf, delayOf, diag, startedAt);
  }
  diag.requests += 1;
  if (grant.queued) {
    recordRateLimitHit('llm', modelId ?? id);
    diag.queued += 1;
  }
  noteSlotWait(id, Date.now() - askedAt);
  try {
    if (grant.waitMs > 0) await new Promise(r => setTimeout(r, grant.waitMs));
    diag.wait.record(performance.now() - startedAt);
    return await fn();
  } finally {
    void request(
      RELEASE_CHANNEL,
      { id, ticket },
      { timeoutMs: RELEASE_TIMEOUT_MS, primaryOnly: true }
    );
  }
}

/** Primary-side state: id → { active: Map<ticket, pid>, queue, lastCompleted }. */
const slots = new Map();

function sumOverIds(map, size) {
  let total = 0;
  for (const value of map.values()) total += size(value);
  return total;
}

// Queue lengths right now: the primary's cluster-wide queue and slots in use,
// and a worker's (or standalone process's) own queue.
registerGauge('throttlePrimaryQueued', () => sumOverIds(slots, entry => entry.queue.length));
registerGauge('throttlePrimaryActive', () => sumOverIds(slots, entry => entry.active.size));
registerGauge('throttleLocalQueued', () => sumOverIds(queues, queue => queue.length));

function slotsFor(id) {
  let entry = slots.get(id);
  if (!entry) {
    entry = { active: new Map(), queue: [], lastCompleted: 0 };
    slots.set(id, entry);
  }
  return entry;
}

function grantWaiting(id) {
  const entry = slots.get(id);
  if (!entry) return;
  while (entry.queue.length > 0 && entry.active.size < entry.queue[0].limit) {
    const next = entry.queue.shift();
    entry.active.set(next.ticket, next.pid);
    const waitMs = Math.max(0, next.delayMs - (Date.now() - entry.lastCompleted));
    next.resolve({ granted: true, waitMs, queued: next.queued });
  }
  if (entry.active.size === 0 && entry.queue.length === 0 && !entry.lastCompleted) {
    slots.delete(id);
  }
}

function releaseSlot(id, ticket) {
  const entry = slots.get(id);
  if (!entry || !entry.active.delete(ticket)) return false;
  entry.lastCompleted = Date.now();
  grantWaiting(id);
  return true;
}

if (cluster.isPrimary) {
  respondInPrimary(ACQUIRE_CHANNEL, ({ id, limit, delayMs, ticket, pid } = {}) => {
    if (typeof id !== 'string' || typeof ticket !== 'string') return undefined;
    const entry = slotsFor(id);
    const effectiveLimit = Number.isFinite(limit) && limit >= 1 ? limit : Infinity;
    const queued = entry.queue.length > 0 || entry.active.size >= effectiveLimit;
    return new Promise(resolve => {
      entry.queue.push({
        ticket,
        pid,
        limit: effectiveLimit,
        delayMs: Number(delayMs) || 0,
        queued,
        resolve
      });
      grantWaiting(id);
    });
  });
  respondInPrimary(RELEASE_CHANNEL, ({ id, ticket } = {}) => ({
    released: releaseSlot(id, ticket)
  }));
  respondInPrimary(CANCEL_CHANNEL, ({ id, ticket } = {}) => {
    const entry = slots.get(id);
    if (!entry) return { cancelled: false };
    const index = entry.queue.findIndex(waiting => waiting.ticket === ticket);
    if (index >= 0) {
      const [waiting] = entry.queue.splice(index, 1);
      waiting.resolve({ granted: false });
      return { cancelled: true };
    }
    return { cancelled: releaseSlot(id, ticket) };
  });
  // A worker that died holding slots never releases them.
  cluster.on('exit', worker => {
    const pid = worker.process?.pid;
    for (const [id, entry] of slots) {
      entry.queue = entry.queue.filter(waiting => waiting.pid !== pid);
      for (const [ticket, holder] of entry.active) {
        if (holder === pid) entry.active.delete(ticket);
      }
      grantWaiting(id);
    }
  });
}

export function throttledFetch(id, url, options = {}) {
  if (typeof url === 'undefined') {
    // called as throttledFetch(url)
    url = id;
    id = 'default';
  }
  return throttledRun(id, () =>
    httpFetch(url, { dependency: dependencyOfThrottleId(id), ...options })
  );
}

/**
 * The dependency kind of a throttle id, for the outbound metrics; a caller's
 * own `options.dependency` wins.
 *
 * @param {string} id
 * @returns {string}
 */
function dependencyOfThrottleId(id) {
  if (/^iFinder/i.test(id)) return 'ifinder';
  if (/^iAssistant/i.test(id)) return 'iassistant';
  if (/search$/i.test(id) || /^(brave|searx|staan)/i.test(id)) return 'search';
  return 'other';
}
