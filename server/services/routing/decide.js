// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which models may take a turn of a given level (concept
 * `concepts/auto-model-routing-2026-12/`, "How a turn is routed", steps 2
 * and 3), and what routing would do with the model the turn is about to use.
 *
 * A pure function: no I/O, no config reads, no clock. This release uses it
 * for the observe mode only; later releases add routes and stickiness here.
 *
 * @module services/routing/decide
 */
import { isClearedFor, levelRank } from '../../../shared/routing/levels.js';

/** What routing would do with the turn's model, in observe mode. */
export const OBSERVE_OUTCOMES = Object.freeze(['would_pass', 'would_reroute', 'would_refuse']);

/**
 * The models cleared for a level, and what routing would do.
 *
 * @param {Object} input
 * @param {Array<{id: string}>} input.levels - The policy's levels
 * @param {string} input.level - The turn's level
 * @param {Array<Object>} input.candidates - Models the turn may use (app filter and permissions applied)
 * @param {string|null} [input.modelId] - The model the turn is about to use
 * @returns {{eligible: string[], dropped: {clearance: number}, outcome: string}}
 */
export function assessEligibility({ levels, level, candidates, modelId = null }) {
  if (!Array.isArray(levels) || levels.length === 0 || levelRank(levels, level) === -1) {
    // Without a known level nothing can be judged cleared.
    return {
      eligible: [],
      dropped: { clearance: candidates?.length || 0 },
      outcome: 'would_refuse'
    };
  }
  const eligible = [];
  let clearance = 0;
  for (const model of Array.isArray(candidates) ? candidates : []) {
    if (!model || model.enabled === false) continue;
    if (isClearedFor(levels, model, level)) eligible.push(model.id);
    else clearance += 1;
  }
  let outcome;
  if (eligible.length === 0) outcome = 'would_refuse';
  else if (modelId && eligible.includes(modelId)) outcome = 'would_pass';
  else outcome = 'would_reroute';
  return { eligible, dropped: { clearance }, outcome };
}
