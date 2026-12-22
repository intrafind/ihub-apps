// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The webhook detector (#4434 slice 3): asks a check service the installation
 * runs, such as a company DLP service, whether a text may pass.
 *
 * The request is a JSON `POST` through `httpFetch()`, so the SSL whitelist and
 * the proxy apply (CLAUDE.md, "Outbound Connections"):
 *
 * ```json
 * { "version": 1, "requestId": "…", "stage": "toolResult", "guardrailId": "company-dlp",
 *   "toolId": "mcp:crm:get_customer", "appId": "support", "modelId": "gpt-cloud",
 *   "texts": [{ "id": "t1", "part": "toolResult", "text": "…" }] }
 * ```
 *
 * The service answers `{ "verdict": "allow" }`, or `"flag"` (`"block"` means
 * the same) with optional `categories` and `spans` (`textId`, `start`, `end`
 * in Unicode code points, optional `category`). A flag is a finding of kind
 * `flagged`: the guardrail's own action (observe, warn, block) decides what it
 * does, as for every other detector.
 *
 * - `credentialRef`: the Authorization header (bearer, basic, secret) or the
 *   API key header of a credential profile.
 * - `signingCredentialRef`: its secret signs the request like a tool hook:
 *   `X-iHub-Timestamp` and `X-iHub-Signature: sha256=<hex HMAC-SHA256 of
 *   "<timestamp>.<body>">`.
 * - `includeUser`: only then does the person's id go with the texts.
 *
 * A timeout, a redirect, an error status, an answer over 1 MB or one that is
 * not as above is a failure, which the guardrail's `onError` decides. After
 * {@link CIRCUIT.failures} outages ({@link isOutage}) of a service (its
 * address with its credentials) within {@link CIRCUIT.windowMs}, the
 * service is not called for {@link CIRCUIT.cooldownMs}: every check in that
 * time fails at once instead of waiting for the same timeout. The count is
 * per server process.
 *
 * The texts are never logged; spans and metrics carry closed codes only.
 *
 * @module services/guardrails/detectors/webhook
 */
import { z } from 'zod';
import { httpFetch } from '../../../utils/httpConfig.js';
import credentialService from '../../CredentialService.js';
import { signatureHeaders } from '../../tools/toolHooks.js';
import { startSpan, SpanKind } from '../../../telemetry/spans.js';
import { recordGuardrailWebhook } from '../../../telemetry/metrics.js';
import { WEBHOOK_TIMEOUT_MS } from '../../../validators/guardrailsConfigSchema.js';
import { isSecureHookUrl } from '../../../../shared/toolRules.js';
import { codePointOffsets } from './entities/nerService.js';

/** Largest answer a check service may send (bytes). */
export const MAX_WEBHOOK_RESPONSE_BYTES = 1024 * 1024;

/** Most findings one answer may give. */
const MAX_SPANS = 1000;

/** The break after repeated failures. */
export const CIRCUIT = Object.freeze({ failures: 5, windowMs: 60_000, cooldownMs: 30_000 });

const LABEL = /^[a-zA-Z][a-zA-Z0-9_]{0,40}$/u;

const answerSchema = z.object({
  verdict: z.enum(['allow', 'flag', 'block']),
  categories: z.array(z.string().max(100)).max(50).optional(),
  spans: z
    .array(
      z.object({
        textId: z.string().max(100),
        start: z.number().int().nonnegative(),
        end: z.number().int().positive(),
        category: z.string().max(100).optional()
      })
    )
    .max(MAX_SPANS)
    .optional()
});

/** A failure of the call, with a closed code. */
export class WebhookError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = code === 'WEBHOOK_TIMEOUT' ? 'TimeoutError' : 'WebhookError';
    this.code = code;
    Object.assign(this, extra);
  }
}

/**
 * Recent failures and open breaks, by service: its address with the
 * credentials it is asked with, so two guardrails that reach one address with
 * different credentials do not break each other.
 */
const circuits = new Map();

/** The failures that say a service is down, not that one request was wrong. */
const OUTAGE_CODES = new Set(['WEBHOOK_UNREACHABLE', 'WEBHOOK_TIMEOUT', 'WEBHOOK_FAILED']);

/**
 * Whether a failure counts toward the break: the service could not be
 * reached, did not answer in time, or answered 5xx or 429. A missing
 * credential, an insecure address, a redirect, a 4xx (a text too large) or an
 * answer the server could not use is about this request or the configuration:
 * one person's message must not switch the check off for everybody.
 */
export function isOutage(error) {
  if (OUTAGE_CODES.has(error?.code)) return true;
  return error?.code === 'WEBHOOK_HTTP_ERROR' && (error.status >= 500 || error.status === 429);
}

/** The key of a service's break. */
export function circuitKeyOf(detector) {
  return JSON.stringify([
    detector.url,
    detector.credentialRef || '',
    detector.signingCredentialRef || ''
  ]);
}

/** Forget every break (tests). */
export function resetWebhookCircuits() {
  circuits.clear();
}

function circuitOf(key) {
  let circuit = circuits.get(key);
  if (!circuit) {
    circuit = { failures: [], openUntil: 0 };
    circuits.set(key, circuit);
  }
  return circuit;
}

function noteFailure(key, now) {
  const circuit = circuitOf(key);
  circuit.failures = circuit.failures.filter(at => now - at < CIRCUIT.windowMs);
  circuit.failures.push(now);
  if (circuit.failures.length >= CIRCUIT.failures) {
    circuit.openUntil = now + CIRCUIT.cooldownMs;
    circuit.failures = [];
  }
}

/** A category as a finding label, or undefined when it cannot be one. */
export function labelOf(category) {
  if (typeof category !== 'string') return undefined;
  const cleaned = category
    .trim()
    .replace(/[^a-zA-Z0-9_]+/gu, '_')
    .replace(/^[^a-zA-Z]+/u, '')
    .slice(0, 41);
  return LABEL.test(cleaned) ? cleaned : undefined;
}

/**
 * The headers of a credential profile.
 *
 * @param {Object} profile
 * @returns {Object}
 */
export function authHeadersOf(profile) {
  switch (profile?.type) {
    case 'bearer':
      return { Authorization: `Bearer ${profile.token}` };
    case 'secret':
      return { Authorization: `Bearer ${profile.value}` };
    case 'basic':
      return {
        Authorization: `Basic ${Buffer.from(`${profile.username}:${profile.password}`).toString('base64')}`
      };
    case 'apiKeyHeader':
      return { [profile.headerName]: profile.key };
    default:
      throw new WebhookError(
        'WEBHOOK_CREDENTIAL',
        'The credential type cannot be sent to a check service'
      );
  }
}

const timeoutOf = detector =>
  Number.isInteger(detector.timeoutMs)
    ? Math.min(Math.max(detector.timeoutMs, WEBHOOK_TIMEOUT_MS.min), WEBHOOK_TIMEOUT_MS.max)
    : WEBHOOK_TIMEOUT_MS.default;

/**
 * The findings of an answer.
 *
 * @param {Object} answer - Parsed and validated
 * @param {Array<{id: string, part: string, text: string}>} texts
 * @returns {Array<Object>}
 */
export function findingsOf(answer, texts) {
  if (answer.verdict === 'allow') return [];
  const byId = new Map(texts.map(text => [text.id, text]));
  const offsets = new Map();
  const findings = [];
  for (const span of answer.spans || []) {
    const text = byId.get(span.textId);
    if (!text) throw new WebhookError('WEBHOOK_INVALID', 'The answer names an unknown text');
    if (!offsets.has(text.id)) offsets.set(text.id, codePointOffsets(text.text));
    const points = offsets.get(text.id);
    // `points` has one entry per code point plus the end of the text.
    if (span.end <= span.start || span.end >= points.length) {
      throw new WebhookError('WEBHOOK_INVALID', 'A passage of the answer lies outside its text');
    }
    const label = labelOf(span.category);
    findings.push({
      part: text.part,
      kind: 'flagged',
      detector: 'webhook',
      start: points[span.start],
      end: points[span.end],
      ...(label ? { label } : {})
    });
  }
  if (findings.length > 0) return findings;
  // Flagged without saying where: one finding per category, on the first text.
  const first = texts[0];
  const labels = [...new Set((answer.categories || []).map(labelOf).filter(Boolean))].slice(0, 10);
  return (labels.length ? labels : [undefined]).map(label => ({
    part: first?.part,
    kind: 'flagged',
    detector: 'webhook',
    start: 0,
    end: 0,
    ...(label ? { label } : {})
  }));
}

const tooLarge = () => new WebhookError('WEBHOOK_TOO_LARGE', 'The check service answered too much');

/**
 * The body of an answer, read no further than the limit: an answer without a
 * length (chunked) is counted as it arrives, so a service that sends without
 * end costs at most the limit, not the memory of the process.
 */
export async function readLimited(response, limit = MAX_WEBHOOK_RESPONSE_BYTES) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > limit) throw tooLarge();
  const body = response.body;
  if (!body || typeof body[Symbol.asyncIterator] !== 'function') {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > limit) throw tooLarge();
    return text;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of body) {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) {
      body.destroy?.();
      throw tooLarge();
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readAnswer(response, signal) {
  let text;
  try {
    text = await readLimited(response);
  } catch (error) {
    if (error instanceof WebhookError || signal?.aborted) throw error;
    // The deadline of the call also covers the body: a service that sends its
    // headers and then stalls did not answer in time.
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
      throw new WebhookError('WEBHOOK_TIMEOUT', 'The check service did not answer in time');
    }
    throw new WebhookError('WEBHOOK_UNREACHABLE', 'The check service stopped answering');
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new WebhookError('WEBHOOK_INVALID', 'The check service did not answer JSON');
  }
  const result = answerSchema.safeParse(parsed);
  if (!result.success) {
    throw new WebhookError('WEBHOOK_INVALID', 'The check service did not answer a verdict');
  }
  return result.data;
}

/**
 * Ask one check service about some texts.
 *
 * @param {Object} detector - The webhook detector of a guardrail
 * @param {Object} request
 * @param {Array<{part: string, text: string}>} request.parts - The parts the guardrail reads
 * @param {string} request.stage
 * @param {string} request.guardrailId
 * @param {Object} [request.context] - `requestId`, `toolId`, `appId`, `modelId`, `user`
 * @param {Object} [options]
 * @param {AbortSignal} [options.signal]
 * @param {Function} [options.fetch] - `httpFetch` (tests)
 * @param {() => number} [options.now] - Milliseconds (tests)
 * @param {boolean} [options.circuit=true] - Honour and feed the break; the
 *   admin's Try it does neither, so it can show a fixed service at once and
 *   its failures do not switch the check off for everybody
 * @returns {Promise<Array<Object>>} Findings of kind `flagged`
 * @throws {WebhookError} On any failure; a stop of the caller rethrows its abort
 */
export async function callWebhook(
  detector,
  { parts, stage, guardrailId, context = {} },
  { signal, fetch = httpFetch, now = Date.now, circuit: useCircuit = true } = {}
) {
  const texts = parts
    .filter(part => typeof part.text === 'string' && part.text.length > 0)
    .map((part, index) => ({ id: `t${index + 1}`, part: part.part, text: part.text }));
  if (texts.length === 0) return [];

  const span = startSpan('guardrail_webhook', {
    kind: SpanKind.CLIENT,
    attributes: { 'ihub.guardrail.stage': stage }
  });
  const url = detector.url;
  const circuitKey = circuitKeyOf(detector);
  try {
    const circuit = useCircuit ? circuitOf(circuitKey) : null;
    if (circuit && circuit.openUntil > now()) {
      throw new WebhookError('WEBHOOK_CIRCUIT_OPEN', 'The check service failed repeatedly');
    }
    // A detector saved before addresses had to be secure is not called in clear text.
    if (!isSecureHookUrl(url)) {
      throw new WebhookError('WEBHOOK_INSECURE_URL', 'The check service has no https address');
    }
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (detector.credentialRef) {
      const profile = credentialService.tryResolve(detector.credentialRef);
      if (!profile) throw new WebhookError('WEBHOOK_CREDENTIAL', 'The credential is missing');
      Object.assign(headers, authHeadersOf(profile));
    }
    let signingSecret = null;
    if (detector.signingCredentialRef) {
      // Only a secret signs: a sign-in profile would sign with its password.
      const signing = credentialService.tryResolve(detector.signingCredentialRef);
      signingSecret = signing?.type === 'secret' ? signing.value : null;
      if (!signingSecret) {
        throw new WebhookError('WEBHOOK_CREDENTIAL', 'The signing credential is missing');
      }
    }
    const user = detector.includeUser && context.user?.id ? String(context.user.id) : undefined;
    const body = JSON.stringify({
      version: 1,
      requestId: context.requestId || null,
      stage,
      guardrailId,
      ...(context.toolId ? { toolId: context.toolId } : {}),
      appId: context.appId || null,
      modelId: context.modelId || null,
      ...(user ? { user } : {}),
      texts
    });
    Object.assign(headers, signatureHeaders(signingSecret, body));

    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body,
        signal,
        // A redirect could send the texts elsewhere, or over http: a failure.
        redirect: 'manual',
        timeout: timeoutOf(detector),
        dependency: 'guardrail'
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT') {
        throw new WebhookError('WEBHOOK_TIMEOUT', 'The check service did not answer in time');
      }
      throw new WebhookError('WEBHOOK_UNREACHABLE', 'The check service could not be reached', {
        cause: error
      });
    }
    if (response.status >= 300 && response.status < 400) {
      throw new WebhookError('WEBHOOK_REDIRECT', 'The check service answered with a redirect', {
        status: response.status
      });
    }
    if (!response.ok) {
      throw new WebhookError(
        'WEBHOOK_HTTP_ERROR',
        `The check service answered ${response.status}`,
        {
          status: response.status
        }
      );
    }
    const answer = await readAnswer(response, signal);
    const findings = findingsOf(answer, texts);
    if (circuit) circuit.failures = [];
    const outcome = findings.length > 0 ? 'flag' : 'allow';
    span.setAttributes({ 'ihub.guardrail.outcome': outcome });
    recordGuardrailWebhook(outcome);
    return findings;
  } catch (error) {
    if (signal?.aborted) {
      span.abort();
      throw error;
    }
    const failure =
      error instanceof WebhookError
        ? error
        : new WebhookError('WEBHOOK_FAILED', 'The check failed');
    if (useCircuit && isOutage(failure)) noteFailure(circuitKey, now());
    span.fail(failure);
    recordGuardrailWebhook(
      failure.code === 'WEBHOOK_TIMEOUT'
        ? 'timeout'
        : failure.code === 'WEBHOOK_CIRCUIT_OPEN'
          ? 'circuit_open'
          : 'error'
    );
    throw failure;
  } finally {
    span.end();
  }
}
