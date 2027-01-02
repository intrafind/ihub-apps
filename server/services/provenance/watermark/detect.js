// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * "Is this text ours?" for text with no matching record (#3331, RAG-1183).
 *
 * Runs after the hash lookup. iHub holds no watermark key: the vLLM server that
 * marks the text holds it, and detection goes where the model is served. The
 * candidates are the distinct routes of the `by: "ihub"` models, of two kinds:
 *
 * - `model`: the detection endpoint built into the model's if-vllm image
 *   (`/watermark/v1/detect` next to its chat API, or the model's `detectorUrl`),
 *   which answers with an uncorrected p-value per key file and algorithm. iHub
 *   decides as an iFinder Model Gateway does ({@link evaluateChecks}).
 * - `gateway`: a model whose chat goes through an iFinder Model Gateway's proxy
 *   (`…/v1/gateway/proxy/…`, as the gateway provider import writes it) is
 *   detected by that gateway (`…/v1/gateway/detections/text`), once per text, and
 *   iHub takes its verdict ({@link decideFromGateway}).
 *
 * Both get the model's own API key, and only on the model URL's origin. With
 * both kinds configured, any detection wins ({@link combineVerdicts}). Without a
 * detection, a route that did not answer makes the result "unavailable" rather
 * than "not detected", as for the gateway's `UNCLEAR`.
 *
 * Wording: a result never says "not watermarked" or "human-written". A negative
 * is "not detected" (evidence of nothing) or "too short to tell".
 *
 * @module services/provenance/watermark/detect
 */
import { isEuAiActEnabled } from '../../euAiAct/conformity.js';
import configCache from '../../../configCache.js';
import logger from '../../../utils/logger.js';
import { inspectModelApiKey } from '../../../utils.js';
import { primaryEndpointModel } from '../../../../shared/modelEndpoints.js';
import { recordWatermarkDetection } from '../../../telemetry/metrics.js';
import { callGatewayDetector, callModelDetector } from './DetectorClient.js';
import { watermarkSettings } from './watermarkSettings.js';

const COMPONENT = 'WatermarkDetect';
const CONCURRENCY = 3;

export const WATERMARK_STATUS = Object.freeze({
  DETECTED: 'detected',
  NOT_DETECTED: 'not_detected',
  TOO_SHORT: 'too_short',
  UNAVAILABLE: 'unavailable',
  NOT_CONFIGURED: 'not_configured'
});

/** Where a model's watermark is detected; see the module comment. */
export const DETECTOR_API = Object.freeze({
  MODEL: 'model',
  GATEWAY: 'gateway'
});

/** Path of the detection endpoint in iFinder's if-vllm image. */
export const MODEL_DETECT_PATH = '/watermark/v1/detect';
/** Path of an iFinder Model Gateway's detection endpoint. */
export const GATEWAY_DETECT_PATH = '/v1/gateway/detections/text';

/** A path without its trailing slashes (a loop: no backtracking regex). */
function trimTrailingSlashes(path) {
  let end = path.length;
  while (end > 0 && path[end - 1] === '/') end -= 1;
  return path.slice(0, end);
}

function parseUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/**
 * Whether a model URL goes through an iFinder Model Gateway's proxy routes
 * (`…/v1/gateway/proxy/…`, as the gateway provider import writes them).
 *
 * @param {string} [modelUrl]
 */
export function isGatewayProxyUrl(modelUrl) {
  const url = parseUrl(modelUrl);
  return Boolean(url) && /\/v1\/gateway\//.test(url.pathname);
}

/**
 * The detection endpoint of a model's if-vllm image: the server of its chat URL,
 * with any path before `/v1` kept (a reverse proxy prefix), plus
 * {@link MODEL_DETECT_PATH}. Null when the model has no usable URL.
 *
 * @param {Object} model
 * @returns {string|null}
 */
export function modelDetectorUrl(model) {
  const url = parseUrl(model?.url);
  if (!url) return null;
  const index = url.pathname.search(/\/v1(\/|$)/);
  const prefix = trimTrailingSlashes(index >= 0 ? url.pathname.slice(0, index) : '');
  return `${url.origin}${prefix}${MODEL_DETECT_PATH}`;
}

/**
 * The detection endpoint of the iFinder Model Gateway a model's chat goes
 * through: the gateway of its proxy URL (a path before `/v1/gateway/` kept) plus
 * {@link GATEWAY_DETECT_PATH}. Null when the model URL is not a gateway proxy URL.
 *
 * @param {Object} model
 * @returns {string|null}
 */
export function gatewayDetectorUrl(model) {
  const url = parseUrl(model?.url);
  if (!url || !isGatewayProxyUrl(model.url)) return null;
  const prefix = trimTrailingSlashes(url.pathname.slice(0, url.pathname.indexOf('/v1/gateway/')));
  return `${url.origin}${prefix}${GATEWAY_DETECT_PATH}`;
}

/** Same scheme, host and port. */
function sameOrigin(a, b) {
  const left = parseUrl(a);
  const right = parseUrl(b);
  return Boolean(left && right) && left.origin === right.origin;
}

/**
 * Where the API key a detector gets comes from, as the key resolution picks it:
 * the model's own key, its provider entry's, or an environment variable (also a
 * model-specific one). Detectors are asked once per route and key source. No
 * key value is part of it.
 */
function keySourceOf(model) {
  const key = inspectModelApiKey(model, { quiet: true });
  if (key.source === 'model') return `model:${model.id}`;
  if (key.source === 'env') return `env:${key.envVar || ''}`;
  // The provider entry's key, or none at all: the same for every model of the provider.
  return `provider:${key.providerId || model.providerId || model.provider || ''}`;
}

/**
 * The static detector settings of a model (no network, no keys), or null.
 *
 * `sendModelKey` says whether the model's own API key may go to the endpoint,
 * which is only the case on the model URL's own origin: a `detectorUrl` override
 * elsewhere gets no key.
 *
 * @param {Object} model
 */
export function detectorConfigOf(configured) {
  const model = primaryEndpointModel(configured);
  const marking = model?.contentMarking?.text;
  if (marking?.by !== 'ihub') return null;
  const base = {
    modelId: model.id,
    scheme: marking.scheme || 'vllm-gumbel',
    keySource: keySourceOf(model)
  };
  const gatewayUrl = marking.detectorUrl ? null : gatewayDetectorUrl(model);
  if (gatewayUrl) {
    return { ...base, api: DETECTOR_API.GATEWAY, detectorUrl: gatewayUrl, sendModelKey: true };
  }
  const detectorUrl = marking.detectorUrl || modelDetectorUrl(model);
  return {
    ...base,
    api: DETECTOR_API.MODEL,
    detectorUrl,
    sendModelKey: Boolean(detectorUrl) && sameOrigin(detectorUrl, model.url)
  };
}

/** Every enabled `by: "ihub"` model's detector settings. */
export function listDetectorConfigs({ includeDisabled = false } = {}) {
  const models = configCache.getModels(includeDisabled)?.data || [];
  return models.map(model => detectorConfigOf(model)).filter(Boolean);
}

/**
 * Distinct detectors by what the call depends on: the route, its address and the
 * key it gets. Models on one image or behind one gateway with the same provider
 * key are asked once.
 */
export function distinctDetectors(configs) {
  const seen = new Map();
  for (const config of configs) {
    if (!config.detectorUrl) continue;
    const id = JSON.stringify([
      config.api,
      config.detectorUrl,
      config.sendModelKey ? config.keySource : null
    ]);
    if (!seen.has(id)) seen.set(id, config);
  }
  return [...seen.values()];
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return out;
}

/** A stable text of a parameters object, for comparing checks. */
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (!value || typeof value !== 'object') return JSON.stringify(value ?? null);
  return `{${Object.keys(value)
    .sort((a, b) => a.localeCompare(b))
    .map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`)
    .join(',')}}`;
}

/** Buckets per unit of `ln p` for comparing checks, as the Model Gateway's `SchemeEvaluator`. */
const LOG_P_VALUE_BUCKETS_PER_UNIT = 1e6;

/** The bucket of `ln p`; a p-value of 0 (underflow) has a bucket of its own. */
function logPValueBucket(pValue) {
  return pValue === 0 ? 'zero' : Math.round(Math.log(pValue) * LOG_P_VALUE_BUCKETS_PER_UNIT);
}

/**
 * Decide from the uncorrected checks of if-vllm images' detection endpoints
 * (pure; exported for the tests) with the rule of an iFinder Model Gateway's
 * `SchemeEvaluator` (RAG-1190), applied with iHub's thresholds:
 *
 * - A check several detectors report with the same result counts once: same
 *   tokenizer, algorithm, parameters and number of scored tokens, and `ln p`
 *   equal after rounding to 1e-6 (hardware differences). The key file name and
 *   the vLLM version are not part of it: one key can carry two names, and
 *   different keys give different results anyway. A detector that reports no
 *   tokenizer shares no check with another one.
 * - Bonferroni: the strongest check's p-value times the number of distinct
 *   checks (at most 1) must be below `alpha`. A counted check carries the
 *   smallest p-value of the reports it stands for; of equal p-values the first
 *   detector's check wins.
 * - Otherwise "too short" when a check scored fewer than `minScoredTokens`
 *   tokens, "unavailable" when a detector did not answer or answered without
 *   results (the gateway's `UNCLEAR`), else "not detected".
 *
 * @param {Array<{detector: Object, checks?: Array<{keyLabel: string, algorithm: string,
 *   parameters?: Object, pValue: number, numScoredTokens: number}>, tokenizer?: string,
 *   vllmVersion?: string}>} outcomes - One per detector; without `checks` it did not answer
 * @param {{alpha: number, minScoredTokens: number}} settings
 */
export function evaluateChecks(outcomes, { alpha, minScoredTokens }) {
  const distinct = new Map();
  for (const outcome of outcomes) {
    for (const check of outcome.checks || []) {
      const id = stableJson([
        outcome.tokenizer
          ? { tokenizer: outcome.tokenizer }
          : { detector: outcome.detector.detectorUrl },
        check.algorithm,
        check.parameters || {},
        logPValueBucket(check.pValue),
        check.numScoredTokens
      ]);
      // Checks in one bucket may still differ in the last digits: the smallest
      // p-value represents them, so the verdict does not depend on their order.
      const seen = distinct.get(id);
      if (!seen || check.pValue < seen.pValue) {
        distinct.set(id, { ...check, detector: outcome.detector });
      }
    }
  }
  const checks = [...distinct.values()];
  const tests = checks.length;
  const best = checks.reduce(
    (min, check) => (!min || check.pValue < min.pValue ? check : min),
    null
  );
  const base = {
    scheme: outcomes[0]?.detector.scheme,
    checksMade: tests,
    detectorsChecked: outcomes.filter(outcome => outcome.checks?.length).length
  };
  const pValue = best ? Math.min(1, tests * best.pValue) : undefined;
  if (best && pValue < alpha) {
    return {
      ...base,
      status: WATERMARK_STATUS.DETECTED,
      technique: 'gumbel-max',
      keyLabel: best.keyLabel,
      algorithm: best.algorithm,
      pValue,
      scoredTokens: best.numScoredTokens
    };
  }
  const scoredTokens = checks.reduce((max, check) => Math.max(max, check.numScoredTokens), 0);
  let status = WATERMARK_STATUS.NOT_DETECTED;
  if (checks.some(check => check.numScoredTokens < minScoredTokens)) {
    status = WATERMARK_STATUS.TOO_SHORT;
  } else if (outcomes.some(outcome => !outcome.checks?.length)) {
    status = WATERMARK_STATUS.UNAVAILABLE;
  }
  return { ...base, status, scoredTokens, ...(best ? { pValue } : {}) };
}

/**
 * Turn an iFinder Model Gateway answer into iHub's result (pure; exported for the
 * tests and the self-test). The gateway's p-value is already corrected for the
 * checks it made.
 *
 * - `DETECTED`: `keyLabel` is the key file of the strongest detected result.
 * - `UNCLEAR`: `too_short` when a check scored too few tokens, otherwise
 *   (only detectors that did not answer) `unavailable`.
 * - `NOT_DETECTED`: `not_detected`.
 * - `checksMade`: the sum of the schemes' `evaluation.tests`, absent when the
 *   gateway does not report them.
 *
 * @param {Object} answer - {@link callGatewayDetector}'s result
 * @param {{detector: Object}} context
 */
export function decideFromGateway(answer, { detector }) {
  const gateway = {
    verdict: answer.verdict,
    alpha: answer.alpha,
    textSha256: answer.textSha256,
    detectedAt: answer.detectedAt,
    gatewayVersion: answer.gatewayVersion
  };
  const byPValue = (a, b) => a.pValue - b.pValue;
  const results = answer.schemes
    .map(scheme => scheme.strongestResult)
    .filter(Boolean)
    .sort(byPValue);
  const scoredTokens = results.reduce((max, result) => Math.max(max, result.numScoredTokens), 0);
  const counted = answer.schemes.filter(scheme => Number.isInteger(scheme.tests));
  const checksMade = counted.length
    ? counted.reduce((sum, scheme) => sum + scheme.tests, 0)
    : undefined;
  const base = {
    scheme: detector.scheme,
    scoredTokens,
    detectorsChecked: 1,
    ...(checksMade === undefined ? {} : { checksMade }),
    gateway
  };
  if (answer.verdict === 'DETECTED') {
    const detected = answer.schemes
      .filter(scheme => scheme.verdict === 'DETECTED' && scheme.strongestResult)
      .map(scheme => scheme.strongestResult)
      .sort(byPValue)[0];
    return {
      ...base,
      status: WATERMARK_STATUS.DETECTED,
      technique: 'gumbel-max',
      ...(detected
        ? {
            keyLabel: detected.keyLabel,
            algorithm: detected.algorithm,
            pValue: detected.pValue,
            scoredTokens: detected.numScoredTokens
          }
        : {})
    };
  }
  let status = WATERMARK_STATUS.NOT_DETECTED;
  if (answer.verdict === 'UNCLEAR') {
    const reasons = new Set(answer.schemes.flatMap(scheme => scheme.unclearReasons));
    status = reasons.has('TOO_FEW_SCORED_TOKENS')
      ? WATERMARK_STATUS.TOO_SHORT
      : WATERMARK_STATUS.UNAVAILABLE;
  }
  return { ...base, status, ...(results[0] ? { pValue: results[0].pValue } : {}) };
}

/** Which result wins when several kinds of detector answered. */
const STATUS_RANK = [
  WATERMARK_STATUS.DETECTED,
  WATERMARK_STATUS.TOO_SHORT,
  WATERMARK_STATUS.UNAVAILABLE,
  WATERMARK_STATUS.NOT_DETECTED
];

/**
 * One result from the results of several kinds of detector: a detection wins
 * (the smallest p-value among them), then "too short", then "unavailable", then
 * "not detected": a route that could not decide keeps a negative open. The
 * counts add up.
 *
 * @param {Object[]} verdicts
 */
export function combineVerdicts(verdicts) {
  if (verdicts.length === 1) return verdicts[0];
  const rank = verdict => STATUS_RANK.indexOf(verdict.status);
  const [winner] = [...verdicts].sort(
    (a, b) => rank(a) - rank(b) || (a.pValue ?? 1) - (b.pValue ?? 1)
  );
  return {
    ...winner,
    detectorsChecked: verdicts.reduce((sum, verdict) => sum + (verdict.detectorsChecked ?? 0), 0)
  };
}

function logUnavailable(api, error) {
  logger.warn('Watermark detector unavailable', {
    component: COMPONENT,
    api,
    code: error?.code,
    reason: error?.details?.reason
  });
}

/**
 * The API key a detection endpoint gets: the model's own, and only on the origin
 * of the model's URL as it is when the request starts ({@link detectorConfigOf}).
 * A disabled model counts too: an admin tests and self-tests a model before
 * enabling it.
 *
 * @param {Object} detector - {@link detectorConfigOf}
 * @returns {Promise<string|null>}
 */
export async function modelDetectorApiKey(detector) {
  if (!detector?.sendModelKey) return null;
  // Read the model again: its URL may have changed since the detector list was
  // built, and the key goes only to the origin the model uses now.
  const models = configCache.getModels(true)?.data || [];
  const model = primaryEndpointModel(models.find(item => item.id === detector.modelId));
  if (!model || !sameOrigin(detector.detectorUrl, model.url)) return null;
  return inspectModelApiKey(model, { quiet: true }).apiKey;
}

/**
 * At least this long for a Model Gateway's answer: the gateway waits up to 30 s
 * for each of its detectors (`watermark-detection.timeout`) and up to 5 s for the
 * discovery of built-in detectors, so a shorter wait turns one slow image behind
 * it into "unavailable" for every text.
 */
export const GATEWAY_MIN_TIMEOUT_MS = 40_000;

/** How long to wait for a Model Gateway. */
export function gatewayTimeoutMs(settings) {
  return Math.max(settings.detectorTimeoutMs, GATEWAY_MIN_TIMEOUT_MS);
}

/**
 * One if-vllm image's detection endpoint, as an outcome for {@link evaluateChecks}:
 * without `checks` when it did not answer.
 *
 * @throws {ServiceError} WATERMARK_DETECTOR_NOT_CONFIGURED (a misconfiguration, not an outage)
 */
export async function askModelDetector(detector, text, { timeoutMs, call = callModelDetector }) {
  try {
    const answer = await call({
      url: detector.detectorUrl,
      apiKey: await modelDetectorApiKey(detector),
      text,
      timeoutMs
    });
    // An image that answers without a result is unavailable, as for the gateway.
    if (answer.checks.length === 0) return { detector, error: new Error('no results') };
    return {
      detector,
      checks: answer.checks,
      tokenizer: answer.tokenizer,
      vllmVersion: answer.vllmVersion
    };
  } catch (error) {
    if (error?.code === 'WATERMARK_DETECTOR_NOT_CONFIGURED') throw error;
    logUnavailable(DETECTOR_API.MODEL, error);
    return { detector, error };
  }
}

/**
 * One Model Gateway's verdict on a text.
 *
 * @throws {ServiceError} As {@link callGatewayDetector}
 */
export async function askGatewayDetector(
  detector,
  text,
  { timeoutMs, call = callGatewayDetector }
) {
  const answer = await call({
    url: detector.detectorUrl,
    apiKey: await modelDetectorApiKey(detector),
    text,
    timeoutMs
  });
  return decideFromGateway(answer, { detector });
}

/** The detection endpoints of the if-vllm images. */
async function runModelDetectors(text, detectors, settings) {
  if (detectors.length === 0) return { verdicts: [], failures: 0 };
  const outcomes = await mapLimit(detectors, CONCURRENCY, async detector => {
    try {
      return await askModelDetector(detector, text, { timeoutMs: settings.detectorTimeoutMs });
    } catch (error) {
      logUnavailable(DETECTOR_API.MODEL, error);
      return { detector, error };
    }
  });
  const answered = outcomes.filter(outcome => outcome.checks?.length).length;
  return {
    verdicts: answered
      ? [{ ...evaluateChecks(outcomes, settings), source: DETECTOR_API.MODEL }]
      : [],
    failures: outcomes.length - answered
  };
}

/** The Model Gateways that models' chat goes through. */
async function runGatewayDetectors(text, detectors, settings) {
  const verdicts = [];
  let failures = 0;
  await mapLimit(detectors, CONCURRENCY, async detector => {
    try {
      const verdict = await askGatewayDetector(detector, text, {
        timeoutMs: gatewayTimeoutMs(settings)
      });
      verdicts.push({ ...verdict, source: DETECTOR_API.GATEWAY });
    } catch (error) {
      failures += 1;
      logUnavailable(DETECTOR_API.GATEWAY, error);
    }
  });
  return { verdicts, failures };
}

/**
 * Run the detector(s) over a text.
 *
 * @param {string} text - Sent as given: normalization changes tokens.
 * @param {{modelId?: string}} [options]
 * @returns {Promise<Object>} The additive `watermark` member of the verify response.
 *   Never throws for a detector problem: that is `unavailable`. `source` names the
 *   route of the deciding verdict (`model` or `gateway`), so counts summed over
 *   several routes do not suggest another one.
 */
export async function detectWatermark(text, { modelId } = {}) {
  // EU AI Act master switch off: nothing is sent to a detector (defence for callers
  // other than the gated `_verify` route).
  if (!isEuAiActEnabled()) return { status: WATERMARK_STATUS.NOT_CONFIGURED };
  const settings = watermarkSettings();
  let configs = listDetectorConfigs();
  if (modelId) configs = configs.filter(config => config.modelId === modelId);
  const detectors = distinctDetectors(configs);
  if (detectors.length === 0) {
    recordWatermarkDetection(null, WATERMARK_STATUS.NOT_CONFIGURED);
    return { status: WATERMARK_STATUS.NOT_CONFIGURED };
  }

  const of = api => detectors.filter(detector => detector.api === api);
  const runs = await Promise.all([
    runModelDetectors(text, of(DETECTOR_API.MODEL), settings),
    runGatewayDetectors(text, of(DETECTOR_API.GATEWAY), settings)
  ]);
  const verdicts = runs.flatMap(run => run.verdicts);
  const failures = runs.reduce((sum, run) => sum + run.failures, 0);
  if (verdicts.length === 0) {
    const status = failures ? WATERMARK_STATUS.UNAVAILABLE : WATERMARK_STATUS.NOT_CONFIGURED;
    recordWatermarkDetection(null, status);
    return { status };
  }
  const combined = combineVerdicts(verdicts);
  // A route that failed altogether may have held the watermark: no "not detected" then.
  const result =
    failures && combined.status === WATERMARK_STATUS.NOT_DETECTED
      ? { ...combined, status: WATERMARK_STATUS.UNAVAILABLE }
      : combined;
  recordWatermarkDetection(result.source, result.status);
  return result;
}
