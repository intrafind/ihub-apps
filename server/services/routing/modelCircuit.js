// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A short break for a model that keeps failing (#4516, concept "When a model
 * is busy or down"): after `failures` failures for load or an outage within
 * `windowSeconds`, the model is skipped for `cooldownSeconds`, so people do not
 * each wait for the same timeout. Every failure is told to the other worker
 * processes over the cluster bus, so they count the same failures and open
 * the same break: three failures on three workers open it everywhere.
 *
 * Only failures that say nothing about the question count (see
 * `failoverReasonOf`); a bad request or a refusal never opens the circuit.
 *
 * @module services/routing/modelCircuit
 */
import { publish, subscribe } from '../../clusterBus.js';
import { setCircuitOpenSource } from '../../telemetry/metrics.js';

const BUS_TYPE = 'model-circuit:failure';

/** Recent failures per model: timestamps in ms. */
const failures = new Map();
/** Models skipped now: model id → time (ms) the break ends. */
const openUntil = new Map();

let now = () => Date.now();

const DEFAULTS = Object.freeze({ failures: 3, windowSeconds: 60, cooldownSeconds: 60 });

function settingsOf(circuit) {
  return { ...DEFAULTS, ...(circuit && typeof circuit === 'object' ? circuit : {}) };
}

/**
 * Whether a model is skipped now.
 *
 * @param {string} modelId
 * @returns {boolean}
 */
export function isCircuitOpen(modelId) {
  const until = openUntil.get(modelId);
  if (until === undefined) return false;
  if (until > now()) return true;
  openUntil.delete(modelId);
  return false;
}

function open(modelId, until) {
  const current = openUntil.get(modelId) || 0;
  if (until > current) openUntil.set(modelId, until);
}

/**
 * Add one failure at `at` to the count of a model and open the circuit when
 * the count within the window reaches the limit.
 *
 * @returns {boolean} Whether this failure opened the circuit
 */
function countFailure(modelId, at, circuit) {
  const settings = settingsOf(circuit);
  const since = Math.max(at, now()) - settings.windowSeconds * 1000;
  // A failure reported late by another worker may already be out of the window.
  if (at <= since) return false;
  const recent = (failures.get(modelId) || []).filter(time => time > since);
  recent.push(at);
  failures.set(modelId, recent);
  if (recent.length < settings.failures || isCircuitOpen(modelId)) return false;
  open(modelId, at + settings.cooldownSeconds * 1000);
  failures.delete(modelId);
  return true;
}

/**
 * Count one failure of a model for load or an outage. The circuit opens when
 * the count within the window reaches the limit. A success in between does
 * not reset the count: only the window lets old failures go.
 *
 * @param {string} modelId
 * @param {Object} [circuit] - `failover.circuit` of the routing policy
 * @returns {boolean} Whether this failure opened the circuit
 */
export function recordModelFailure(modelId, circuit) {
  if (typeof modelId !== 'string' || !modelId) return false;
  const at = now();
  // The other workers count it too; outside cluster mode this does nothing.
  publish(BUS_TYPE, {
    modelId,
    at,
    circuit: circuit && typeof circuit === 'object' ? circuit : null
  });
  return countFailure(modelId, at, circuit);
}

/**
 * The models skipped now, for the `ihub.model.circuit_open` gauge.
 *
 * @returns {string[]}
 */
export function openCircuits() {
  return [...openUntil.keys()].filter(isCircuitOpen);
}

/** A failure another worker counted: counted here too. */
function onRemoteFailure(payload) {
  if (typeof payload?.modelId === 'string' && payload.modelId && Number.isFinite(payload.at)) {
    countFailure(payload.modelId, payload.at, payload.circuit || undefined);
  }
}

subscribe(BUS_TYPE, onRemoteFailure);
setCircuitOpenSource(openCircuits);

/** Tests only: a failure as another worker reports it over the bus. */
export const receiveRemoteFailureForTests = onRemoteFailure;

/** Tests only: forget every failure and break, and use another clock. */
export function resetModelCircuitsForTests({ clock } = {}) {
  failures.clear();
  openUntil.clear();
  now = typeof clock === 'function' ? clock : () => Date.now();
}
