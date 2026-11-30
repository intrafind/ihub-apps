// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One call to a watermark detection endpoint (#3331, RAG-1183). iHub holds no
 * watermark key and sends only the text. Two contracts:
 *
 * {@link callModelDetector}: the detection endpoint built into iFinder's if-vllm
 * model image (`POST /watermark/v1/detect`, next to the chat API), or a
 * standalone `if-vllm-detector`. It answers with an uncorrected p-value per key
 * file and algorithm:
 *
 *   request  { text }
 *   response { tokenizer, vllm_version, results: [{ key_label, algorithm, parameters,
 *              p_value, score, num_scored_tokens }] }
 *
 * {@link callGatewayDetector}: the detection endpoint of an iFinder Model Gateway
 * (`POST /v1/gateway/detections/text`), which asks the installation's detectors
 * and answers with a verdict:
 *
 *   request  { text }
 *   response { detection: { verdict, alpha, text_sha256, detected_at, gateway_version,
 *              schemes: [{ scheme, verdict, unclear_reasons, strongest_result?: {
 *              reported_by: [{ detector, key_label }], algorithm, p_value,
 *              num_scored_tokens }, evaluation?: { tests } }] } }
 *
 * `reported_by` names every detector that reported the strongest check (the gateway
 * counts a check several detectors report identically once); iHub names the key
 * file of the first.
 *
 * Both carry the text and the model's own API key (a bearer token, as for the
 * chat API), so: redirects are refused (one would forward both to another
 * host), the target passes {@link checkDetectorUrl} at call time, DNS is pinned
 * to the addresses that passed, the response is size-capped and schema-checked,
 * and nothing but counts and the URL is ever logged. The calls go through
 * `httpFetch`, so `ssl.ignoreInvalidCertificates` + `ssl.domainWhitelist` and the
 * proxy apply.
 *
 * @module services/provenance/watermark/DetectorClient
 */
import { z } from 'zod';
import { httpFetch } from '../../../utils/httpConfig.js';
import { readBoundedBody } from '../../../utils/boundedBodyReader.js';
import { redactUrl, scrubSecrets } from '../../../utils/secretRedaction.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import logger from '../../../utils/logger.js';
import { checkDetectorUrl, pinnedDetectorLookup } from './detectorUrlPolicy.js';

/**
 * The detector URL as log lines may carry it: credentials redacted, query and
 * fragment dropped (no URL query on a log line).
 */
function loggableUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.search = '';
    parsed.hash = '';
    return redactUrl(parsed.toString());
  } catch {
    return redactUrl(String(url).split(/[?#]/)[0]);
  }
}

const COMPONENT = 'WatermarkDetector';

export const MAX_RESPONSE_BYTES = 64 * 1024;
export const DEFAULT_TIMEOUT_MS = 15_000;

/** The answer of the if-vllm image's `/watermark/v1/detect`; more fields may follow. */
const modelDetectorResponseSchema = z.object({
  // null as well as absent: a missing detail must not discard the results.
  tokenizer: z.string().max(300).nullish(),
  vllm_version: z.string().max(100).nullish(),
  results: z
    .array(
      z.object({
        key_label: z.string().max(255),
        algorithm: z.string().max(64),
        parameters: z.record(z.string(), z.unknown()),
        p_value: z.number().min(0).max(1),
        score: z.number().nullish(),
        num_scored_tokens: z.number().int().min(0)
      })
    )
    .max(1000)
});

const GATEWAY_VERDICTS = ['DETECTED', 'NOT_DETECTED', 'UNCLEAR'];

/** The part of the Model Gateway's `DetectTextResponseBody` iHub reads; more fields may follow. */
const gatewayResponseSchema = z.object({
  detection: z.object({
    verdict: z.enum(GATEWAY_VERDICTS),
    alpha: z.number().min(0).max(1),
    text_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    detected_at: z.string().max(64),
    gateway_version: z.string().max(100),
    schemes: z
      .array(
        z.object({
          scheme: z.string().max(64),
          verdict: z.enum(GATEWAY_VERDICTS),
          unclear_reasons: z.array(z.string().max(64)).max(10),
          strongest_result: z
            .object({
              reported_by: z
                .array(z.object({ detector: z.string().max(200), key_label: z.string().max(255) }))
                .min(1)
                .max(100),
              algorithm: z.string().max(64),
              p_value: z.number().min(0).max(1),
              num_scored_tokens: z.number().int().min(0)
            })
            .nullish(),
          // iHub shows no number of checks without it.
          evaluation: z.object({ tests: z.number().int().min(0) }).nullish()
        })
      )
      .max(20)
  })
});

function unreachable(message, details) {
  return new ServiceError('WATERMARK_DETECTOR_UNREACHABLE', message, details ? { details } : {});
}

function notConfigured(message) {
  return new ServiceError('WATERMARK_DETECTOR_NOT_CONFIGURED', message);
}

/**
 * A detector's answer, checked: status, size and contract.
 *
 * @param {Response} res
 * @param {import('zod').ZodType} schema
 * @throws {ServiceError} WATERMARK_DETECTOR_UNREACHABLE (`unauthorized`, `http_error`,
 *   `too_large`, `bad_response`)
 */
async function readDetectorAnswer(res, schema) {
  if (res.status === 401 || res.status === 403) {
    throw unreachable('The watermark detector refused the API key', {
      reason: 'unauthorized',
      status: res.status
    });
  }
  if (!res.ok) {
    throw unreachable(`The watermark detector answered ${res.status}`, {
      reason: 'http_error',
      status: res.status
    });
  }
  let parsed;
  try {
    const raw = await readBoundedBody(res, MAX_RESPONSE_BYTES, 'Watermark detector response');
    parsed = schema.safeParse(JSON.parse(raw.toString('utf8')));
  } catch (error) {
    const tooLarge = /limit/.test(String(error?.message));
    throw unreachable(
      tooLarge
        ? 'The watermark detector response is too large'
        : 'The watermark detector answered with invalid JSON',
      { reason: tooLarge ? 'too_large' : 'bad_response' }
    );
  }
  if (!parsed.success) {
    throw unreachable('The watermark detector response does not match the contract', {
      reason: 'bad_response'
    });
  }
  return parsed.data;
}

/**
 * POST a JSON body to a detector and parse the answer against a schema.
 *
 * @returns {Promise<{data: Object, status: number, latencyMs: number}>}
 */
async function postJson({
  url,
  apiKey,
  body,
  schema,
  logFields = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal,
  resolve
}) {
  if (!url) throw notConfigured('No detector URL is configured');
  // Already stopped: nothing is sent (node-fetch would fail on the request body).
  if (signal?.aborted)
    throw unreachable('The watermark detector call was stopped', { reason: 'timeout' });
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  const safeUrl = loggableUrl(url);
  const secrets = apiKey ? [apiKey] : [];
  try {
    const check = await checkDetectorUrl(url, { resolve });
    if (!check.ok) throw unreachable(check.reason, { reason: 'url_refused' });
    let res;
    try {
      res = await httpFetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
        },
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: 'error',
        lookup: pinnedDetectorLookup(check.addresses),
        dependency: 'watermark'
      });
    } catch (error) {
      const message = scrubSecrets(String(error?.message || error), secrets);
      let reason = 'network';
      if (controller.signal.aborted) reason = 'timeout';
      else if (error?.type === 'no-redirect' || /redirect/i.test(message)) reason = 'redirect';
      logger.warn('Watermark detector call failed', {
        component: COMPONENT,
        url: safeUrl,
        reason,
        ...logFields
      });
      throw unreachable(`The watermark detector call failed (${reason})`, { reason });
    }
    const data = await readDetectorAnswer(res, schema);
    return { data, status: res.status, latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  }
}

/**
 * Call the detection endpoint built into an if-vllm model image
 * (or a standalone `if-vllm-detector`). No key leaves iHub; the image holds its keys.
 *
 * @param {Object} params
 * @param {string} params.url - `https://<vllm>/watermark/v1/detect`
 * @param {string|null} [params.apiKey] - The model's API key (the image checks
 *   `VLLM_API_KEY` on this endpoint as on its chat API)
 * @param {string} params.text - Sent as given (no normalization: that changes tokens)
 * @param {number} [params.timeoutMs]
 * @param {AbortSignal} [params.signal]
 * @param {Function} [params.resolve] - DNS override for tests
 * @returns {Promise<{tokenizer: string, vllmVersion: string, latencyMs: number,
 *   checks: Array<{keyLabel: string, algorithm: string, parameters: Object, pValue: number,
 *   numScoredTokens: number}>}>} One uncorrected check per key file and algorithm
 * @throws {ServiceError} WATERMARK_DETECTOR_NOT_CONFIGURED | WATERMARK_DETECTOR_UNREACHABLE
 *   (`details.reason`: `url_refused`, `unauthorized`, `http_error`, `timeout`, `network`,
 *   `redirect`, `too_large`, `bad_response`)
 */
export async function callModelDetector({ url, apiKey, text, timeoutMs, signal, resolve }) {
  const { data, status, latencyMs } = await postJson({
    url,
    apiKey,
    body: { text },
    schema: modelDetectorResponseSchema,
    timeoutMs,
    signal,
    resolve
  });
  logger.info('Watermark detector call', {
    component: COMPONENT,
    url: loggableUrl(url),
    status,
    latencyMs,
    api: 'model',
    checks: data.results.length
  });
  return {
    tokenizer: data.tokenizer,
    vllmVersion: data.vllm_version,
    latencyMs,
    checks: data.results.map(result => ({
      keyLabel: result.key_label,
      algorithm: result.algorithm,
      parameters: result.parameters,
      pValue: result.p_value,
      numScoredTokens: result.num_scored_tokens
    }))
  };
}

/**
 * Call the detection endpoint of the iFinder Model Gateway a model's chat goes
 * through. No watermark key leaves iHub.
 *
 * @param {Object} params
 * @param {string} params.url - `https://<gateway>/v1/gateway/detections/text`
 * @param {string|null} [params.apiKey] - The model's API key (the gateway provider's key)
 * @param {string} params.text - Sent as given
 * @param {number} [params.timeoutMs]
 * @param {AbortSignal} [params.signal]
 * @param {Function} [params.resolve] - DNS override for tests
 * @returns {Promise<{verdict: string, alpha: number, textSha256: string, detectedAt: string,
 *   gatewayVersion: string, schemes: Array<{scheme: string, verdict: string, unclearReasons: string[],
 *   strongestResult?: {detector: string, keyLabel: string, reportedBy: Array<{detector: string,
 *   keyLabel: string}>, algorithm: string, pValue: number, numScoredTokens: number}}>,
 *   latencyMs: number}>} `detector` and `keyLabel` are those of the first reporter.
 * @throws {ServiceError} As {@link callModelDetector}; a gateway whose detectors all failed answers
 *   `503` (`http_error`).
 */
export async function callGatewayDetector({ url, apiKey, text, timeoutMs, signal, resolve }) {
  const { data, status, latencyMs } = await postJson({
    url,
    apiKey,
    body: { text },
    schema: gatewayResponseSchema,
    timeoutMs,
    signal,
    resolve
  });
  const detection = data.detection;
  logger.info('Watermark detector call', {
    component: COMPONENT,
    url: loggableUrl(url),
    status,
    latencyMs,
    api: 'ifinder-model-gateway',
    verdict: detection.verdict
  });
  return {
    verdict: detection.verdict,
    alpha: detection.alpha,
    textSha256: detection.text_sha256,
    detectedAt: detection.detected_at,
    gatewayVersion: detection.gateway_version,
    latencyMs,
    schemes: detection.schemes.map(scheme => ({
      scheme: scheme.scheme,
      verdict: scheme.verdict,
      unclearReasons: scheme.unclear_reasons,
      ...(scheme.evaluation ? { tests: scheme.evaluation.tests } : {}),
      ...(scheme.strongest_result
        ? {
            strongestResult: {
              detector: scheme.strongest_result.reported_by[0].detector,
              keyLabel: scheme.strongest_result.reported_by[0].key_label,
              reportedBy: scheme.strongest_result.reported_by.map(reporter => ({
                detector: reporter.detector,
                keyLabel: reporter.key_label
              })),
              algorithm: scheme.strongest_result.algorithm,
              pValue: scheme.strongest_result.p_value,
              numScoredTokens: scheme.strongest_result.num_scored_tokens
            }
          }
        : {})
    }))
  };
}
