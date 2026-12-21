// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A short break for a model that keeps failing (#4516, concept "When a model
 * is busy or down"): after `failures` failures for load or an outage within
 * `windowSeconds`, the model is skipped for `cooldownSeconds`, so people do not
 * each wait for the same timeout. Other worker processes are told over the
 * cluster bus and skip it too.
 *
 * Only failures that say nothing about the question count (see
 * `failoverReasonOf`); a bad request or a refusal never opens the circuit.
 *
 * @module services/routing/modelCircuit
 */
import { publish, subscribe } from '../../clusterBus.js';
import { setCircuitOpenSource } from '../../telemetry/metrics.js';

const BUS_TYPE = 'model-circuit:open';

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
 * Count one failure of a model for load or an outage. The circuit opens when
 * the count within the window reaches the limit.
 *
 * @param {string} modelId
 * @param {Object} [circuit] - `failover.circuit` of the routing policy
 * @returns {boolean} Whether this failure opened the circuit
 */
export function recordModelFailure(modelId, circuit) {
  if (typeof modelId !== 'string' || !modelId) return false;
  const settings = settingsOf(circuit);
  const at = now();
  const since = at - settings.windowSeconds * 1000;
  const recent = (failures.get(modelId) || []).filter(time => time > since);
  recent.push(at);
  failures.set(modelId, recent);
  if (recent.length < settings.failures || isCircuitOpen(modelId)) return false;
  const until = at + settings.cooldownSeconds * 1000;
  open(modelId, until);
  failures.delete(modelId);
  // The other workers skip it too; outside cluster mode this does nothing.
  publish(BUS_TYPE, { modelId, until });
  return true;
}

/**
 * A model answered: its failure count starts again.
 *
 * @param {string} modelId
 */
export function recordModelSuccess(modelId) {
  failures.delete(modelId);
}

/**
 * The models skipped now, for the `ihub.model.circuit_open` gauge.
 *
 * @returns {string[]}
 */
export function openCircuits() {
  return [...openUntil.keys()].filter(isCircuitOpen);
}

subscribe(BUS_TYPE, payload => {
  if (typeof payload?.modelId === 'string' && Number.isFinite(payload.until)) {
    open(payload.modelId, payload.until);
  }
});
setCircuitOpenSource(openCircuits);

/** Tests only: forget every failure and break, and use another clock. */
export function resetModelCircuitsForTests({ clock } = {}) {
  failures.clear();
  openUntil.clear();
  now = typeof clock === 'function' ? clock : () => Date.now();
}
