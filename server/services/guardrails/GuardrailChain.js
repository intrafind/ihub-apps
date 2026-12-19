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
import { detectPatterns, countKinds } from '../../../shared/guardrails/detect.js';
import { stricterVerdict } from '../../../shared/guardrails/kinds.js';
import { detectSecrets, getInstallationSecrets } from './detectors/secrets.js';
import { runCustomRegex } from './detectors/customRegex.js';
import { resolveApplicable } from './guardrailConfig.js';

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
 * Run one guardrail over the parts it reads.
 *
 * @param {Object} guardrail - Compiled
 * @param {GuardrailPart[]} parts
 * @param {Object} deps
 * @returns {{findings: Array<Object>, failure: 'error'|'timeout'|null}}
 */
function runGuardrail(guardrail, parts, { secrets, runRegex }) {
  const findings = [];
  let failure = null;
  for (const { part, text } of parts) {
    if (typeof text !== 'string' || text.length === 0) continue;
    if (part !== 'answer' && !guardrail.scope.includes(part)) continue;
    try {
      if (guardrail.detectors.some(detector => detector.type === 'secrets')) {
        for (const finding of detectSecrets(text, secrets())) findings.push({ part, ...finding });
      }
      const { findings: patternFindings } = detectPatterns(text, guardrail.detectors, {
        runRegex,
        compiled: guardrail.compiled
      });
      for (const finding of patternFindings) findings.push({ part, ...finding });
    } catch (error) {
      failure = error?.code === 'GUARDRAIL_TIMEOUT' ? 'timeout' : 'error';
    }
  }
  return { findings, failure };
}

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
 * @param {Object} [deps] - For tests: `secrets()`, `runRegex()`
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
  const runDeps = {
    secrets: deps.secrets ?? getInstallationSecrets,
    runRegex: deps.runRegex ?? runCustomRegex
  };
  const results = [];
  let verdict = 'pass';
  for (const guardrail of applicable) {
    const t0 = performance.now();
    const { findings, failure } = runGuardrail(guardrail, parts, runDeps);
    let action = 'pass';
    let unconfirmed = false;
    if (findings.length > 0) action = guardrail.action;
    if (failure && guardrail.onError === 'closed') action = 'block';
    if (action === 'warn' && unattended) {
      action = guardrail.unattended;
      unconfirmed = true;
    }
    results.push({
      guardrailId: guardrail.id,
      configured: guardrail.action,
      action,
      kinds: countKinds(findings),
      findings,
      detectors: [...new Set(findings.map(finding => finding.detector))],
      failure,
      unconfirmed,
      ms: performance.now() - t0
    });
    verdict = stricterVerdict(verdict, action);
    // A streamed answer checks a piece whose findings at the end may still
    // change: every guardrail has to run there (`exhaustive`).
    if (verdict === 'block' && !exhaustive) break;
  }
  return { verdict, results, durationMs: performance.now() - started };
}
