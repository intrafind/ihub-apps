// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The guardrail chain without its surroundings: runs given guardrails over
 * given parts with a given list of secrets, and gives one verdict.
 *
 * It reads no configuration and imports nothing that does, so the check
 * thread (`checkWorker.js`) runs exactly the code the event loop runs.
 * `GuardrailChain.checkText` is the entry for everything else.
 *
 * @module services/guardrails/runChain
 */
import { performance } from 'node:perf_hooks';
import { detectPatterns, countKinds } from '../../../shared/guardrails/detect.js';
import { stricterVerdict } from '../../../shared/guardrails/kinds.js';
import { runCustomRegex } from './detectors/customRegex.js';

/** Parts read whole, whatever the guardrail's input scope says. */
const WHOLE_PARTS = new Set(['answer', 'toolArguments', 'toolResult']);

/**
 * Whether a guardrail reads a part: the scope narrows a request; an answer
 * and a tool call are read whole.
 *
 * @param {{scope: string[]}} guardrail - Compiled
 * @param {string} part
 * @returns {boolean}
 */
export function readsPart(guardrail, part) {
  return WHOLE_PARTS.has(part) || guardrail.scope.includes(part);
}

/** Values shorter than this are never looked for as secrets. */
export const MIN_SECRET_LENGTH = 16;

/**
 * Find the given secrets in `text`.
 *
 * @param {string} text
 * @param {string[]} secrets
 * @returns {Array<{kind: 'secret', detector: 'secrets', start: number, end: number}>}
 */
export function findSecrets(text, secrets) {
  const findings = [];
  if (typeof text !== 'string' || text.length < MIN_SECRET_LENGTH) return findings;
  for (const secret of secrets || []) {
    let at = text.indexOf(secret);
    while (at !== -1) {
      findings.push({ kind: 'secret', detector: 'secrets', start: at, end: at + secret.length });
      at = text.indexOf(secret, at + secret.length);
    }
  }
  return findings;
}

/**
 * Run one guardrail over the parts it reads.
 *
 * @param {Object} guardrail - Compiled
 * @param {GuardrailPart[]} parts
 * @param {Object} deps
 * @returns {{findings: Array<Object>, failure: 'error'|'timeout'|null}}
 */
export function runGuardrail(guardrail, parts, { secrets, runRegex }) {
  const findings = [];
  let failure = null;
  const fail = error => {
    // A timeout is reported as such unless another detector already failed.
    const kind = error?.code === 'GUARDRAIL_TIMEOUT' ? 'timeout' : 'error';
    if (failure !== 'error') failure = kind;
  };
  // A custom pattern that fails or runs out of time costs only its own
  // findings: the built-in patterns, word lists and secrets of the same
  // guardrail still report theirs.
  const guardedRegex = (detector, text) => {
    try {
      return runRegex(detector, text);
    } catch (error) {
      fail(error);
      return [];
    }
  };
  const checksSecrets = guardrail.detectors.some(detector => detector.type === 'secrets');
  for (const { part, text } of parts) {
    if (typeof text !== 'string' || text.length === 0) continue;
    if (!readsPart(guardrail, part)) continue;
    if (checksSecrets) {
      try {
        for (const finding of findSecrets(text, secrets())) findings.push({ part, ...finding });
      } catch (error) {
        fail(error);
      }
    }
    try {
      const { findings: patternFindings } = detectPatterns(text, guardrail.detectors, {
        runRegex: guardedRegex,
        compiled: guardrail.compiled
      });
      for (const finding of patternFindings) findings.push({ part, ...finding });
    } catch (error) {
      fail(error);
    }
  }
  return { findings, failure };
}

/**
 * Run the given guardrails over the parts, in order; the strictest verdict wins.
 *
 * @param {Object[]} applicable - Compiled guardrails
 * @param {import('./GuardrailChain.js').GuardrailPart[]} parts
 * @param {Object} options
 * @param {boolean} [options.unattended=false] - Nobody can answer a warning
 * @param {boolean} [options.exhaustive=false] - Run every guardrail, also after a block
 * @param {() => string[]} options.secrets - This installation's secrets
 * @param {Function} [options.runRegex] - For tests
 * @returns {{verdict: string, results: Array<Object>}}
 */
export function runChain(
  applicable,
  parts,
  { unattended = false, exhaustive = false, secrets, runRegex = runCustomRegex }
) {
  const runDeps = { secrets, runRegex };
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
  return { verdict, results };
}
