// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The way of one model call through a model's `endpoints`: which server it
 * goes to, and which one takes over when that server cannot answer.
 *
 * - **Affinity:** the endpoints are ranked by a rendezvous hash of the chat, so
 *   all calls of a chat share one server and its prefix cache, every worker
 *   and pod computes the same ranking, and adding or removing a server moves
 *   only the chats of that server.
 * - **Bounded load:** a full server passes the call to the next one in the
 *   chat's ranking (`endpointLoad.js`).
 * - **Health:** a server that failed is skipped for 30 seconds, doubling up to
 *   five minutes while it keeps failing. Learned from real calls only.
 *
 * ponytail: health is per worker, so each worker pays one failed-over call to
 * learn of a dead server. Share it over the cluster bus if that shows up.
 *
 * @module services/loop/endpointRoute
 */
import crypto from 'node:crypto';
import { getConcurrency } from '../../requestThrottler.js';
import { endpointModel, hasEndpoints } from '../../../shared/modelEndpoints.js';
import { failoverReasonOf, FAILOVER_REASONS } from '../routing/failoverReasons.js';
import { recordEndpointCall, recordEndpointDown } from '../../telemetry/metrics.js';
import { LLM_ERROR_CODES } from './contracts/errors.js';
import { takeEndpoint } from './endpointLoad.js';
import logger from '../../utils/logger.js';

const FIRST_BREAK_MS = 30_000;
const LONGEST_BREAK_MS = 5 * 60_000;

/** Failing endpoints: `model\nurl` → { failures, failedAt, until }. */
const failing = new Map();

let now = () => Date.now();

/** The throttle id of one endpoint: its slots are counted apart from the others'. */
export function endpointThrottleId(model) {
  return model.endpoint ? `${model.id}@${model.endpoint.index}` : model.id;
}

/** Host and position of the endpoint a model view stands for, for the run journal. */
export function describeEndpoint(model) {
  if (!model?.endpoint) return undefined;
  let host = null;
  try {
    host = new URL(model.url).host;
  } catch {
    /* an unresolved ${ENV} reference: the call itself reports it */
  }
  return { index: model.endpoint.index, host };
}

/**
 * The endpoints in the order a chat prefers them (rendezvous hashing).
 *
 * @param {Array<{url: string}>} endpoints
 * @param {string} key - The chat or run
 * @returns {number[]} Positions in `endpoints`, best first
 */
export function rankEndpoints(endpoints, key) {
  const scoreOf = url => crypto.createHash('sha256').update(`${key}\n${url}`).digest('hex');
  return endpoints
    .map(({ url }, index) => ({ index, score: scoreOf(url) }))
    .sort((a, b) => (a.score < b.score ? 1 : -1))
    .map(({ index }) => index);
}

/**
 * Why a failed call says that its endpoint is in trouble, or null when it says
 * nothing about it (a bad request, a stop, the caller's own deadline).
 *
 * @param {import('./contracts/errors.js').LLMError} err
 * @param {boolean} [stopped=false] - Whether the caller or a deadline ended the call. Without
 *   that, an "aborted" error is a connection the server dropped while it answered
 * @returns {string|null} One of `FAILOVER_REASONS`
 */
export function endpointFailureOf(err, stopped = false) {
  if (err.code === LLM_ERROR_CODES.ABORTED) return stopped ? null : FAILOVER_REASONS.UNAVAILABLE;
  if (err.code === LLM_ERROR_CODES.CONTEXT_WINDOW_EXCEEDED) return null;
  const isUnreachable = err.status >= 500 || err.providerCode === 'DNS';
  return failoverReasonOf(err) ?? (isUnreachable ? FAILOVER_REASONS.UNAVAILABLE : null);
}

export class EndpointRoute {
  /**
   * @param {Object} model - A model with `endpoints`
   * @param {string} key - What keeps calls together: the chat, else the run
   * @param {Object} [options]
   * @param {boolean} [options.waits] - The call waits in iHub at each server until {@link started}
   */
  constructor(model, key, { waits = false } = {}) {
    this.waits = waits;
    this.model = model;
    this.key = key;
    this.ranking = rankEndpoints(model.endpoints, key);
    this.tried = new Set();
    /** The model as reached at the endpoint in use, or null between two. */
    this.current = null;
    this._start = null;
    this._release = null;
    this._outcome = null;
  }

  /**
   * Choose the endpoint for the next attempt among those this call has not
   * tried. When none is left that is not in its break, null, and the next
   * `pick` starts over; the first pick always finds one.
   *
   * @returns {Promise<Object|null>} The model at the chosen endpoint
   */
  async pick() {
    const { endpoints } = this.model;
    let open = this.ranking.filter(index => !this.tried.has(index) && !this._isDown(index));
    if (open.length === 0) {
      const startsOver = this.tried.size === 0;
      this.tried.clear();
      if (!startsOver) return null;
      const failedAt = index => failing.get(this._id(index)).failedAt;
      open = [this.ranking.reduce((a, b) => (failedAt(b) < failedAt(a) ? b : a))];
    }
    const limitOf = index => {
      const limit = getConcurrency(`${this.model.id}@${index}`);
      return Number.isFinite(limit) ? limit : null;
    };
    const { url, start, release } = await takeEndpoint({
      waits: this.waits,
      modelId: this.model.id,
      key: this.key,
      home: endpoints[this.ranking[0]].url,
      candidates: open.map(index => ({ url: endpoints[index].url, limit: limitOf(index) }))
    });
    const index = open.find(candidate => endpoints[candidate].url === url);
    this.tried.add(index);
    this._start = this.waits ? start : null;
    this._release = release;
    this._outcome = null;
    this.current = endpointModel(this.model, index);
    return this.current;
  }

  /** The call no longer waits in iHub: it takes a place at its endpoint. */
  started() {
    this._start?.();
    this._start = null;
  }

  /** The endpoint in use started to answer: it is healthy. */
  answered() {
    if (!this.current) return;
    failing.delete(this._id(this.current.endpoint.index));
    this._outcome = 'answered';
  }

  /**
   * The endpoint in use failed: skip it for a while, for every call of this worker.
   *
   * @param {string} reason - From {@link endpointFailureOf}
   */
  failed(reason) {
    if (!this.current) return;
    const { index } = this.current.endpoint;
    const before = failing.get(this._id(index));
    // Calls that were already running when it broke are one failure, not many.
    if (!this._isDown(index)) {
      const failures = (before?.failures || 0) + 1;
      const breakMs = Math.min(FIRST_BREAK_MS * 2 ** (failures - 1), LONGEST_BREAK_MS);
      failing.set(this._id(index), { failures, failedAt: now(), until: now() + breakMs });
      recordEndpointDown({ modelId: this.model.id, index, reason });
      logger.warn('Model endpoint failed and is skipped for a while', {
        component: 'EndpointRoute',
        modelId: this.model.id,
        endpoint: index,
        host: describeEndpoint(this.current).host,
        reason,
        failures,
        breakMs
      });
    } else {
      before.failedAt = now();
    }
    this._outcome = 'failed';
    this.release();
  }

  /** The call no longer runs on its endpoint. Safe to call more than once. */
  release() {
    if (!this.current) return;
    recordEndpointCall({
      modelId: this.model.id,
      index: this.current.endpoint.index,
      outcome: this._outcome || 'other'
    });
    this._release();
    this.current = null;
  }

  _id(index) {
    return `${this.model.id}\n${this.model.endpoints[index].url}`;
  }

  _isDown(index) {
    return (failing.get(this._id(index))?.until ?? 0) > now();
  }
}

/**
 * The route of a call, or null for a model with a `url`.
 *
 * @param {Object} model
 * @param {string} key - The chat or run the call belongs to
 * @param {number} [onlyIndex] - Call this endpoint and no other (the admin's model test)
 * @param {{waits?: boolean}} [options] - See {@link EndpointRoute}
 * @returns {EndpointRoute|null}
 */
export function openEndpointRoute(model, key, onlyIndex, options) {
  if (!hasEndpoints(model)) return null;
  const route = new EndpointRoute(model, key, options);
  if (Number.isInteger(onlyIndex)) route.ranking = [onlyIndex];
  return route;
}

/** Tests only: forget every failure, and use another clock. */
export function resetEndpointHealthForTests({ clock } = {}) {
  failing.clear();
  now = clock || (() => Date.now());
}
