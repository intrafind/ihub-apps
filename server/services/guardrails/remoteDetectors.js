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
 * - Model checks (#4435) run here too, where the caller asks for them
 *   (`modelChecks`): the chain skips their guardrails, so each adds a result
 *   of its own. A run that is not sampled adds none.
 *
 * @module services/guardrails/remoteDetectors
 */
import crypto from 'node:crypto';
import { countKinds } from '../../../shared/guardrails/detect.js';
import {
  MAX_MODEL_CHECKS_PER_CALL,
  isModelCheckGuardrail,
  stricterVerdict
} from '../../../shared/guardrails/kinds.js';
import { readsPart } from './runChain.js';
import { callWebhook } from './detectors/webhook.js';
import { callModelCheck, isSampled, modelCheckSettings } from './detectors/modelCheck.js';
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

/**
 * The key of a model check's verdict: the rule, the model and the texts. Not
 * the run: the chat's check before a turn, the model call and a retry ask
 * the same; a verdict does not depend on who asked.
 */
function modelCheckKey(detector, request) {
  const hash = crypto.createHash('sha256');
  hash.update(
    JSON.stringify([
      'modelCheck',
      detector.model,
      detector.policy,
      detector.categories,
      modelCheckSettings(detector),
      detector.includeAppContext === false ? '' : request.context?.appId || '',
      request.stage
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

const copyFindings = (findings, extra) =>
  Object.assign(
    findings.map(finding => ({ ...finding })),
    extra ? { modelCheck: extra } : {}
  );

/** Ask a check service, or take its answer to the same question a moment ago. */
async function ask(call, detector, request, options, fresh, now = Date.now()) {
  const key =
    detector.type === 'modelCheck'
      ? modelCheckKey(detector, request)
      : answerKey(detector, request);
  const kept = fresh ? null : answers.get(key);
  if (kept && kept.until > now) return copyFindings(kept.findings, kept.modelCheck);
  const findings = await call(detector, request, options);
  answers.delete(key);
  answers.set(key, {
    until: now + ANSWER_TTL_MS,
    findings,
    ...(findings.modelCheck ? { modelCheck: findings.modelCheck } : {})
  });
  if (answers.size > MAX_ANSWERS) answers.delete(answers.keys().next().value);
  return copyFindings(findings, findings.modelCheck);
}

/**
 * Whether a guardrail asks a check service, or with `modelChecks` also a
 * model (#4435).
 *
 * @param {Object} guardrail
 * @param {{modelChecks?: boolean}} [options]
 * @returns {boolean}
 */
export function hasRemoteDetectors(guardrail, { modelChecks = false } = {}) {
  return Boolean(
    guardrail?.detectors?.some(
      detector => detector.type === 'webhook' || (modelChecks && detector.type === 'modelCheck')
    )
  );
}

const REMOTE_TYPES = new Set(['webhook', 'modelCheck']);

/** The closed code of a failed remote detector. */
function failureCodeOf(error, type) {
  if (typeof error?.code === 'string') return error.code;
  return type === 'modelCheck' ? 'MODEL_CHECK_FAILED' : 'WEBHOOK_FAILED';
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
 * @param {boolean} [request.modelChecks=false] - Run the model checks among the guardrails
 *   (#4435); the input stage runs them beside the model call instead
 * @param {boolean} [request.sample=true] - Honour a model check's `sampleRate` (by
 *   `context.runId`, else `context.requestId`); the admin's Try it checks always
 * @param {Object} [deps] - `call`, `callModelCheck` (tests)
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
    fresh = false,
    modelChecks = false,
    sample = true
  } = request;
  const callers = {
    webhook: deps.call || callWebhook,
    modelCheck: deps.callModelCheck || callModelCheck
  };
  if (checked.verdict === 'block' && !exhaustive) return checked;
  const sampleKey = context.runId || context.requestId || null;
  // At most this many model checks for one call: each is a model call. The
  // ones that may refuse the call go first, so an observing check never
  // takes the place of one that blocks.
  const weight = guardrail =>
    guardrail.action === 'block' ||
    guardrail.onError === 'closed' ||
    (unattended && guardrail.action === 'warn' && guardrail.unattended === 'block')
      ? 0
      : guardrail.action === 'warn'
        ? 1
        : 2;
  const allowedModelChecks = new Set(
    (guardrails || [])
      .filter(
        guardrail =>
          hasRemoteDetectors(guardrail, { modelChecks }) && isModelCheckGuardrail(guardrail)
      )
      .map((guardrail, index) => ({ guardrail, index }))
      .sort((a, b) => weight(a.guardrail) - weight(b.guardrail) || a.index - b.index)
      .slice(0, MAX_MODEL_CHECKS_PER_CALL)
      .map(entry => entry.guardrail)
  );
  const asking = (guardrails || []).filter(guardrail => {
    if (!hasRemoteDetectors(guardrail, { modelChecks })) return false;
    if (!isModelCheckGuardrail(guardrail)) return true;
    if (!allowedModelChecks.has(guardrail)) return false;
    if (!sample) return true;
    const rate = Math.min(
      ...guardrail.detectors.map(detector => modelCheckSettings(detector).sampleRate)
    );
    return isSampled(sampleKey, guardrail.id, rate);
  });
  if (asking.length === 0) return checked;
  const byId = new Map(checked.results.map(result => [result.guardrailId, result]));

  const answers = await Promise.all(
    asking.map(async guardrail => {
      const modelCheck = isModelCheckGuardrail(guardrail);
      // A guardrail the chain did not reach (after a refusal) is not asked.
      // The chain skips model checks: they add a result of their own.
      if (!modelCheck && !byId.has(guardrail.id)) return null;
      const read = parts.filter(
        part => typeof part.text === 'string' && part.text && readsPart(guardrail, part.part)
      );
      if (read.length === 0) return null;
      const started = performance.now();
      const findings = [];
      const codes = [];
      let failure = null;
      let verdict = null;
      const remote = guardrail.detectors.filter(detector => REMOTE_TYPES.has(detector.type));
      const settled = await Promise.allSettled(
        remote.map(detector =>
          ask(
            callers[detector.type],
            detector,
            { parts: read, stage, guardrailId: guardrail.id, context },
            fresh ? { signal, circuit: false } : { signal },
            fresh
          )
        )
      );
      settled.forEach((outcome, index) => {
        if (outcome.status === 'fulfilled') {
          findings.push(...outcome.value);
          if (outcome.value.modelCheck) verdict = outcome.value.modelCheck;
          return;
        }
        const error = outcome.reason;
        if (signal?.aborted) throw error;
        const kind =
          error?.code === 'WEBHOOK_TIMEOUT' || error?.code === 'MODEL_CHECK_TIMEOUT'
            ? 'timeout'
            : 'error';
        if (failure !== 'error') failure = kind;
        const code = failureCodeOf(error, remote[index].type);
        codes.push(code);
        warnOnce(guardrail.id, code);
      });
      return {
        guardrail,
        modelCheck,
        findings,
        failure,
        codes,
        verdict,
        ms: performance.now() - started
      };
    })
  );

  // A model check's own result, as the chain would have written it.
  const added = answers
    .filter(answer => answer?.modelCheck)
    .map(answer => {
      const { action, unconfirmed } = actionOf(
        answer.guardrail,
        answer.findings.length,
        answer.failure,
        unattended
      );
      return {
        guardrailId: answer.guardrail.id,
        configured: answer.guardrail.action,
        action,
        kinds: countKinds(answer.findings),
        findings: answer.findings,
        detectors: [...new Set(answer.findings.map(finding => finding.detector))],
        // Which detector ran, also when it found nothing: the metric's label.
        checkedBy: 'modelCheck',
        failure: answer.failure,
        unconfirmed,
        ...(answer.codes.length ? { serviceErrors: answer.codes } : {}),
        ...(answer.verdict ? { modelCheck: answer.verdict } : {}),
        ms: answer.ms
      };
    });

  const results = checked.results.map(result => {
    const answer = answers.find(
      entry => entry && !entry.modelCheck && entry.guardrail.id === result.guardrailId
    );
    if (!answer || (answer.findings.length === 0 && !answer.failure)) return result;
    const findings = [...result.findings, ...answer.findings];
    const failure = [result.failure, answer.failure].includes('error')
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
  results.push(...added);
  const verdict = results.reduce((worst, result) => stricterVerdict(worst, result.action), 'pass');
  return { ...checked, verdict, results };
}
