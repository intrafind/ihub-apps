// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin checks of a model's watermark chain (#3331, RAG-1183).
 *
 * - {@link pingDetector}: reaches the model's detection endpoint (its if-vllm
 *   image, or the iFinder Model Gateway its chat goes through) with a fixed
 *   sentence. Proves URL, TLS, API key and response contract.
 * - {@link runSelfTest}: generates about 350 words through the model and asks
 *   the same endpoint whether it finds the watermark, and with which key file.
 *   iHub holds no key, so there is nothing to compare: the vLLM server and its
 *   detector must agree on it.
 *
 * @module services/provenance/watermark/selfTest
 */
import { ServiceError } from '../../../utils/ServiceError.js';
import { callGatewayDetector, callModelDetector } from './DetectorClient.js';
import {
  askGatewayDetector,
  askModelDetector,
  detectorConfigOf,
  DETECTOR_API,
  evaluateChecks,
  gatewayTimeoutMs,
  modelDetectorApiKey,
  WATERMARK_STATUS
} from './detect.js';
import { watermarkSettings } from './watermarkSettings.js';

/** Outcomes of {@link runSelfTest}. */
export const SELF_TEST_DIAGNOSIS = Object.freeze({
  WATERMARK_FOUND: 'watermark_found',
  NO_WATERMARK_FOUND: 'no_watermark_found',
  TOO_SHORT: 'too_short',
  DETECTOR_UNREACHABLE: 'detector_unreachable',
  NOT_APPLIED: 'not_applied'
});

const PING_TEXT = 'The quick brown fox jumps over the lazy dog while the river runs quietly by.';
const SELF_TEST_PROMPT =
  'Write a flowing essay of about 350 words on how rivers shape the landscapes they cross. ' +
  'Use plain prose without lists or headings.';
export const SELF_TEST_MAX_TOKENS = 400;

function requireDetector(model) {
  const config = detectorConfigOf(model);
  if (!config) {
    throw new ServiceError(
      'WATERMARK_DETECTOR_NOT_CONFIGURED',
      'This model is not marked by iHub (contentMarking.text.by is not "ihub")'
    );
  }
  if (!config.detectorUrl) {
    throw new ServiceError(
      'WATERMARK_DETECTOR_NOT_CONFIGURED',
      'The detection endpoint cannot be derived from the model URL; set detectorUrl'
    );
  }
  return config;
}

/**
 * @param {Object} model
 * @param {Object} [options]
 * @param {number} [options.timeoutMs] - Overrides the configured wait (the status page's short
 *   probe); without it a gateway gets at least {@link gatewayTimeoutMs}
 * @returns {Promise<{reachable: boolean, authenticated: boolean, contractValid: boolean, keySent: boolean, latencyMs: number, error?: string}>}
 *   `keySent` says whether the call carried the model's API key: a 401 without one is not a
 *   rejected key
 * @throws {ServiceError} WATERMARK_DETECTOR_NOT_CONFIGURED
 */
export async function pingDetector(
  model,
  { callModel = callModelDetector, callGateway = callGatewayDetector, timeoutMs } = {}
) {
  const config = requireDetector(model);
  const started = Date.now();
  const settings = watermarkSettings();
  let keySent = false;
  try {
    const call = config.api === DETECTOR_API.GATEWAY ? callGateway : callModel;
    const apiKey = await modelDetectorApiKey(config);
    keySent = Boolean(apiKey);
    const answer = await call({
      url: config.detectorUrl,
      apiKey,
      text: PING_TEXT,
      timeoutMs:
        timeoutMs ??
        (config.api === DETECTOR_API.GATEWAY
          ? gatewayTimeoutMs(settings)
          : settings.detectorTimeoutMs)
    });
    return {
      reachable: true,
      authenticated: true,
      contractValid: true,
      keySent,
      latencyMs: answer.latencyMs ?? Date.now() - started
    };
  } catch (error) {
    if (error?.code === 'WATERMARK_DETECTOR_NOT_CONFIGURED') throw error;
    const reason = error?.details?.reason;
    const result = {
      reachable: false,
      authenticated: false,
      contractValid: false,
      keySent,
      latencyMs: Date.now() - started,
      error: reason || 'network'
    };
    if (reason === 'unauthorized') return { ...result, reachable: true };
    if (reason === 'bad_response' || reason === 'too_large' || reason === 'http_error') {
      return { ...result, reachable: true, authenticated: true };
    }
    return result;
  }
}

/** The verdict of the model's detection endpoint on a text, or null when it did not answer. */
async function detectOnce(config, text, { callModel, callGateway }) {
  const settings = watermarkSettings();
  if (config.api === DETECTOR_API.GATEWAY) {
    try {
      return await askGatewayDetector(config, text, {
        timeoutMs: gatewayTimeoutMs(settings),
        call: callGateway
      });
    } catch (error) {
      if (error?.code === 'WATERMARK_DETECTOR_NOT_CONFIGURED') throw error;
      return null;
    }
  }
  const outcome = await askModelDetector(config, text, {
    timeoutMs: settings.detectorTimeoutMs,
    call: callModel
  });
  return outcome.checks ? evaluateChecks([outcome], settings) : null;
}

/**
 * Generate through the model and detect at its detection endpoint.
 *
 * @param {Object} model - A `by: "ihub"` model with a detection endpoint
 * @param {Object} deps
 * @param {{complete: Function}} deps.llmClient
 * @param {Object} [deps.user] - For the run telemetry
 * @returns {Promise<{ok: boolean, diagnosis: string, status: string, matchedKeyLabel?: string,
 *   scoredTokens: number, pValue?: number, reason?: string}>}
 */
export async function runSelfTest(
  model,
  { llmClient, user, callModel = callModelDetector, callGateway = callGatewayDetector }
) {
  const config = requireDetector(model);
  // Sampling at temperature 1 whatever the model sets: a greedy model cannot be marked,
  // and the test is about the key, not about the model's own sampling.
  const probeModel = { ...model, sampling: { temperature: 1 } };
  const generated = await llmClient.complete({
    model: probeModel,
    messages: [{ role: 'user', content: SELF_TEST_PROMPT }],
    options: { maxTokens: SELF_TEST_MAX_TOKENS },
    retries: 0,
    telemetry: { kind: 'diagnostic', purpose: 'watermark-self-test', user }
  });
  const plan = generated.marking?.text;
  if (!plan?.applied) {
    return {
      ok: false,
      scoredTokens: 0,
      status: WATERMARK_STATUS.NOT_CONFIGURED,
      diagnosis: SELF_TEST_DIAGNOSIS.NOT_APPLIED,
      reason: plan?.reason
    };
  }
  // The raw answer: any post-processing would lower the score.
  const verdict = await detectOnce(config, generated.content || '', { callModel, callGateway });
  if (!verdict) {
    return {
      ok: false,
      scoredTokens: 0,
      status: WATERMARK_STATUS.UNAVAILABLE,
      diagnosis: SELF_TEST_DIAGNOSIS.DETECTOR_UNREACHABLE
    };
  }
  const base = {
    status: verdict.status,
    scoredTokens: verdict.scoredTokens,
    ...(verdict.pValue !== undefined ? { pValue: verdict.pValue } : {})
  };
  if (verdict.status === WATERMARK_STATUS.DETECTED) {
    return {
      ...base,
      ok: true,
      diagnosis: SELF_TEST_DIAGNOSIS.WATERMARK_FOUND,
      ...(verdict.keyLabel ? { matchedKeyLabel: verdict.keyLabel } : {})
    };
  }
  let diagnosis = SELF_TEST_DIAGNOSIS.NO_WATERMARK_FOUND;
  if (verdict.status === WATERMARK_STATUS.TOO_SHORT) diagnosis = SELF_TEST_DIAGNOSIS.TOO_SHORT;
  if (verdict.status === WATERMARK_STATUS.UNAVAILABLE) {
    diagnosis = SELF_TEST_DIAGNOSIS.DETECTOR_UNREACHABLE;
  }
  return { ...base, ok: false, diagnosis };
}
