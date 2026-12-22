// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The guardrail chain: runs the guardrails that apply to a call over the parts
 * of a request or an answer and gives one verdict.
 *
 * - Every applicable guardrail runs its detectors over the parts in its scope.
 * - The strictest verdict wins (`block` over `warn` over `observe`); each
 *   guardrail still reports its own result, so each gets its own event.
 * - A guardrail that blocks ends the chain: the call will not start.
 * - A detector that fails or runs out of time follows the guardrail's
 *   `onError`: `open` lets the text through, `closed` refuses it.
 * - Where nobody can answer a warning (`unattended`), `warn` becomes the
 *   guardrail's `unattended` action.
 *
 * Pure: it reads the guardrails it is given and returns results. Writing
 * events, metrics and the audit log is the caller's job
 * (`guardrailEvents.js`), and the caller decides what a verdict does to the
 * call. Results never hold the matched text, only kinds and offsets.
 *
 * @module services/guardrails/GuardrailChain
 */
import { performance } from 'node:perf_hooks';
import { getInstallationSecrets } from './detectors/secrets.js';
import { runChain } from './runChain.js';
import { runCustomRegex } from './detectors/customRegex.js';
import { resolveApplicable } from './guardrailConfig.js';
import { withEntities } from './detectors/entities/entityDetection.js';

/**
 * @typedef {Object} GuardrailPart
 * @property {string} part - `userMessage`, `attachments`, `systemPrompt`, `history` or `answer`
 * @property {string} text
 */

/**
 * @typedef {Object} GuardrailResult
 * @property {string} guardrailId
 * @property {string} configured - The action the admin set (`observe`, `warn`, `block`)
 * @property {string} action - What it does on this call: `pass` when nothing fired
 * @property {Record<string, number>} kinds - Findings by kind
 * @property {Array<{part: string, kind: string, detector: string, start: number, end: number, label?: string}>} findings
 * @property {string[]} detectors - Detector types that fired
 * @property {'error'|'timeout'|null} failure
 * @property {boolean} unconfirmed - A warning turned into the `unattended` action
 * @property {number} ms
 */

/**
 * Check text against the guardrails that apply.
 *
 * @param {Object} params
 * @param {'input'|'output'} params.stage
 * @param {GuardrailPart[]} params.parts
 * @param {Object|null} [params.user]
 * @param {string|null} [params.appId]
 * @param {string|null} [params.modelId]
 * @param {boolean} [params.unattended=false] - Nobody can answer a warning
 * @param {Object[]} [params.guardrails] - Applicable guardrails; resolved when omitted
 * @param {boolean} [params.exhaustive=false] - Run every guardrail, also after a block
 * @param {Object} [deps] - `entities` (`EntityLookup#find`); for tests `secrets()`, `runRegex()`
 * @returns {{verdict: string, results: GuardrailResult[], durationMs: number}}
 */
export function checkText(
  {
    stage,
    parts,
    user = null,
    appId = null,
    modelId = null,
    unattended = false,
    guardrails,
    exhaustive = false
  },
  deps = {}
) {
  const started = performance.now();
  const applicable = guardrails ?? resolveApplicable({ stage, user, appId, modelId });
  const { verdict, results } = runChain(applicable, parts, {
    unattended,
    exhaustive,
    secrets: deps.secrets ?? getInstallationSecrets,
    runRegex: deps.runRegex ?? runCustomRegex,
    entities: deps.entities ?? null
  });
  return { verdict, results, durationMs: performance.now() - started };
}

/**
 * {@link checkText} with what entity models find (#4434): the models read the
 * texts first, then the chain runs. Without a guardrail that reads with an
 * entity model it is {@link checkText} in a promise.
 *
 * @param {Object} params - As {@link checkText}
 * @param {Object} [deps] - As {@link checkText}
 * @param {{signal?: AbortSignal}} [options]
 * @returns {Promise<{verdict: string, results: GuardrailResult[], durationMs: number}>}
 */
export function checkTextWithEntities(params, deps = {}, { signal } = {}) {
  const { stage, user = null, appId = null, modelId = null } = params;
  const guardrails = params.guardrails ?? resolveApplicable({ stage, user, appId, modelId });
  return withEntities(
    guardrails,
    lookup => checkText({ ...params, guardrails }, { ...deps, entities: lookup?.find ?? null }),
    { signal }
  );
}
