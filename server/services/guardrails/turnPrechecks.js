// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the chat's pre-check decided for the turn a run answers, for the model
 * calls of that run (`LLMClient` → `contentGuardrails.checkInput`).
 *
 * A chat turn passes through several layers before its model calls (request
 * assembly, the run service, the agent loop); the pre-check's result is held
 * here under the run's id while the turn runs, in the process that runs it,
 * and let go when the turn ends. A run without an entry (a sub-agent, a
 * workflow, a scheduled task) is checked as nobody can answer it.
 *
 * @module services/guardrails/turnPrechecks
 */

const held = new Map();

/**
 * Hold a pre-check result for a run while its turn runs.
 *
 * @param {string} runId
 * @param {{confirmed: string[], text: string}|null} precheck
 * @returns {() => void} Lets go of it
 */
export function holdTurnPrecheck(runId, precheck) {
  if (typeof runId !== 'string' || !runId || !precheck) return () => {};
  const entry = { precheck };
  held.set(runId, entry);
  return () => {
    if (held.get(runId) === entry) held.delete(runId);
  };
}

/**
 * The pre-check result of a run's turn, or null.
 *
 * @param {string|null|undefined} runId
 * @returns {{confirmed: string[], text: string}|null}
 */
export function turnPrecheckOf(runId) {
  if (typeof runId !== 'string' || !runId) return null;
  return held.get(runId)?.precheck || null;
}
