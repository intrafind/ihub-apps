// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Detectors that call out of the process (#4434 slice 3): a guardrail's check
 * services (`webhook`). The chain (`runChain.js`) runs in process and can run
 * in the check thread; these run afterwards, on the event loop, and add their
 * findings to the chain's result.
 *
 * - They run only when the chain did not refuse already: a refused request is
 *   not sent anywhere else. Where every guardrail has to run (`exhaustive`,
 *   when a person overruled one), they run anyway.
 * - The check services of all guardrails, and of each guardrail, are asked at
 *   the same time: a turn waits for the slowest, not for their sum.
 * - A failure counts like a failing pattern: the guardrail's `onError`.
 * - The result is the chain's, with each guardrail's action and the verdict
 *   worked out again by the chain's rules.
 *
 * @module services/guardrails/remoteDetectors
 */
import crypto from 'node:crypto';
import { countKinds } from '../../../shared/guardrails/detect.js';
import { stricterVerdict } from '../../../shared/guardrails/kinds.js';
import { readsPart } from './runChain.js';
import { callWebhook } from './detectors/webhook.js';
import logger from '../../utils/logger.js';

const COMPONENT = 'GuardrailRemoteDetectors';

/** One warning per guardrail and failure code a minute: an open break fails every message. */
const WARN_EVERY_MS = 60_000;
const warned = new Map();

function warnOnce(guardrailId, code, now = Date.now()) {
  const key = `${guardrailId}\u0000${code}`;
  if ((warned.get(key) || 0) > now) return;
  if (warned.size > MAX_ANSWERS) warned.clear();
  warned.set(key, now + WARN_EVERY_MS);
  logger.warn('A guardrail check service failed', {
    component: COMPONENT,
    guardrailId,
    code
  });
}

/**
 * Answers kept for a short while, by a hash of what was asked: the chat's
 * check before a turn and the model call's check send the same message, and
 * so do the steps of an agent run. Only hashes and findings (kinds, offsets,
 * labels) are kept, never a text.
 */
const ANSWER_TTL_MS = 60_000;
const MAX_ANSWERS = 500;
const answers = new Map();

/** Forget the kept answers (tests). */
export function resetRemoteAnswers() {
  answers.clear();
  warned.clear();
}

function answerKey(detector, request) {
  const hash = crypto.createHash('sha256');
  hash.update(
    JSON.stringify([
      detector.url,
      detector.credentialRef || '',
      detector.signingCredentialRef || '',
      detector.includeUser ? String(request.context?.user?.id ?? '') : '',
      request.stage,
      request.guardrailId,
      request.context?.toolId || '',
      // The service is told both and may decide by them (allow for an
      // internal model, flag for a cloud one).
      request.context?.appId || '',
      request.context?.modelId || ''
    ])
  );
  for (const part of request.parts) {
    hash.update('\u0000');
    hash.update(part.part);
    hash.update('\u0000');
    hash.update(part.text);
  }
  return hash.digest('hex');
}

/** Ask a check service, or take its answer to the same question a moment ago. */
async function ask(call, detector, request, options, fresh, now = Date.now()) {
  const key = answerKey(detector, request);
  const kept = fresh ? null : answers.get(key);
  if (kept && kept.until > now) return kept.findings.map(finding => ({ ...finding }));
  const findings = await call(detector, request, options);
  answers.delete(key);
  answers.set(key, { until: now + ANSWER_TTL_MS, findings });
  if (answers.size > MAX_ANSWERS) answers.delete(answers.keys().next().value);
  return findings.map(finding => ({ ...finding }));
}

/** Whether a guardrail asks a check service. */
export function hasRemoteDetectors(guardrail) {
  return Boolean(guardrail?.detectors?.some(detector => detector.type === 'webhook'));
}

/**
 * The action of a guardrail on this call, by the chain's rules.
 *
 * @param {Object} guardrail - Compiled
 * @param {number} findings
 * @param {string|null} failure
 * @param {boolean} unattended
 * @returns {{action: string, unconfirmed: boolean}}
 */
function actionOf(guardrail, findings, failure, unattended) {
  let action = 'pass';
  let unconfirmed = false;
  if (findings > 0) action = guardrail.action;
  if (failure && guardrail.onError === 'closed') action = 'block';
  if (action === 'warn' && unattended) {
    action = guardrail.unattended;
    unconfirmed = true;
  }
  return { action, unconfirmed };
}

/**
 * Ask the check services of the guardrails and add what they found.
 *
 * @param {{verdict: string, results: Array<Object>}} checked - The chain's result
 * @param {Object} request
 * @param {Object[]} request.guardrails - The guardrails the chain ran, compiled
 * @param {Array<{part: string, text: string}>} request.parts
 * @param {string} request.stage
 * @param {boolean} [request.unattended=false]
 * @param {boolean} [request.exhaustive=false]
 * @param {Object} [request.context] - `requestId`, `toolId`, `appId`, `modelId`, `user`
 * @param {AbortSignal} [request.signal]
 * @param {boolean} [request.fresh=false] - Ask even when an answer to the same question is
 *   kept, and leave the break of a failing service alone (the admin's Try it)
 * @param {Object} [deps] - `call` (tests)
 * @returns {Promise<{verdict: string, results: Array<Object>}>} `checked` itself when nothing was asked
 */
export async function addRemoteFindings(checked, request, deps = {}) {
  const {
    guardrails,
    parts,
    stage,
    unattended = false,
    exhaustive = false,
    context = {},
    signal,
    fresh = false
  } = request;
  const call = deps.call || callWebhook;
  if (checked.verdict === 'block' && !exhaustive) return checked;
  const asking = (guardrails || []).filter(hasRemoteDetectors);
  if (asking.length === 0) return checked;
  const byId = new Map(checked.results.map(result => [result.guardrailId, result]));

  const answers = await Promise.all(
    asking.map(async guardrail => {
      // A guardrail the chain did not reach (after a refusal) is not asked.
      if (!byId.has(guardrail.id)) return null;
      const read = parts.filter(
        part => typeof part.text === 'string' && part.text && readsPart(guardrail, part.part)
      );
      if (read.length === 0) return null;
      const started = performance.now();
      const findings = [];
      const codes = [];
      let failure = null;
      const settled = await Promise.allSettled(
        guardrail.detectors
          .filter(detector => detector.type === 'webhook')
          .map(detector =>
            ask(
              call,
              detector,
              { parts: read, stage, guardrailId: guardrail.id, context },
              fresh ? { signal, circuit: false } : { signal },
              fresh
            )
          )
      );
      for (const outcome of settled) {
        if (outcome.status === 'fulfilled') {
          findings.push(...outcome.value);
          continue;
        }
        const error = outcome.reason;
        if (signal?.aborted) throw error;
        const kind = error?.code === 'WEBHOOK_TIMEOUT' ? 'timeout' : 'error';
        if (failure !== 'error') failure = kind;
        codes.push(typeof error?.code === 'string' ? error.code : 'WEBHOOK_FAILED');
        warnOnce(guardrail.id, error?.code || error?.name);
      }
      return { guardrail, findings, failure, codes, ms: performance.now() - started };
    })
  );

  const results = checked.results.map(result => {
    const answer = answers.find(entry => entry?.guardrail.id === result.guardrailId);
    if (!answer || (answer.findings.length === 0 && !answer.failure)) return result;
    const findings = [...result.findings, ...answer.findings];
    const failure =
      result.failure === 'error' || answer.failure === 'error'
        ? 'error'
        : result.failure || answer.failure;
    const { action, unconfirmed } = actionOf(
      answer.guardrail,
      findings.length,
      failure,
      unattended
    );
    return {
      ...result,
      action,
      unconfirmed,
      kinds: countKinds(findings),
      findings,
      detectors: [...new Set(findings.map(finding => finding.detector))],
      failure,
      // Closed codes of the services that failed, for the admin's Try it.
      ...(answer.codes.length ? { serviceErrors: answer.codes } : {}),
      ms: (result.ms || 0) + answer.ms
    };
  });
  const verdict = results.reduce((worst, result) => stricterVerdict(worst, result.action), 'pass');
  return { ...checked, verdict, results };
}
