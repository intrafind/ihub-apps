// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * LLMClient — the ONE public way to call a language model.
 *
 * Every provider call in the server (chat, workflow/agent nodes, the OpenAI
 * inference API, admin utilities, title generation, OCR, …) goes through this
 * class. It owns what used to be scattered across WorkflowLLMHelper,
 * `simpleCompletion`, the inference proxy's private plumbing and the chat
 * the former chat ToolExecutor's stream edge handling:
 *
 *   - model lookup (`resolveModel`, `findModel`) over the live model catalog
 *   - API key resolution (`resolveApiKey`) via ApiKeyVerifier
 *   - request construction through the adapter registry (always awaited)
 *   - per-model throttling (`throttledRun`) with an injectable transport
 *   - transient retry with backoff / Retry-After (llmRetry.js)
 *   - the canonical `LLMError` taxonomy (contracts/errors.js)
 *   - streaming AND non-streaming responses normalized to GenericChunks,
 *     parsed with each adapter's own `parseResponseStream` (so Bedrock's
 *     binary EventStream and iAssistant's block protocol work everywhere)
 *   - usage normalization (llmUsage.js) and tool-call delta merging
 *     (toolCallMerge.js) in `collect()`
 *   - a `request/header` ledger event (+ `request/retry`, `error`) per call
 *     and one GenAI OTel span per call
 *   - operator diagnostics (`LLM_DEBUG_DUMP_ALL`, 4xx failure dumps)
 *
 * Usage:
 *
 *   const result = await llmClient.complete({ modelId, messages, options: { maxTokens: 256 } });
 *   result.content, result.toolCalls, result.usage, result.finishReason
 *
 *   const stream = await llmClient.execute({ model, messages, telemetry: { runId, step } });
 *   for await (const chunk of stream) { … }        // GenericChunk per provider event
 *   const result = stream.result();                // accumulated view
 *
 * @module services/loop/LLMClient
 */
import crypto from 'node:crypto';
import { getAdapter, createCompletionRequest } from '../../adapters/index.js';
import { resolvePromptCache } from '../../adapters/promptCaching.js';
import { convertResponseToGeneric, clearStreamingState } from '../../adapters/toolCalling/index.js';
import { throttledRun } from '../../requestThrottler.js';
import { httpFetch, redactUrlSecrets } from '../../utils/httpConfig.js';
import { isDnsFailure } from '../../utils/dnsGuard.js';
import configCache from '../../configCache.js';
import { isClearedFor } from '../../../shared/routing/levels.js';
import { chatLevelOf } from '../routing/chatLevels.js';
import { failoverReasonOf } from '../routing/failoverReasons.js';
import { isCircuitOpen, recordModelFailure } from '../routing/modelCircuit.js';
import { hasEndpoints } from '../../../shared/modelEndpoints.js';
import { resolveMaxOutputTokens } from '../../../shared/outputTokens.js';
import { recordGuardrailModelCheckWait, recordModelFailover } from '../../telemetry/metrics.js';
import config from '../../config.js';
import { findByIdCaseInsensitive } from '../../utils/resourceLookup.js';
import ApiKeyVerifier from '../../utils/ApiKeyVerifier.js';
import ErrorHandler from '../../utils/ErrorHandler.js';
import logger from '../../utils/logger.js';
import { recordGeneratedImage, stampGeneratedImage } from '../provenance/mediaMarking.js';
import { getGenAIInstrumentation } from '../../telemetry.js';
import { currentRootChat, currentRunScope } from '../../utils/runScope.js';
import { resolveProviderName, resolveOperation } from '../../telemetry/providerMap.js';
import runLogSingleton, { hashPayload } from './RunLog.js';
import { LLMError, LLM_ERROR_CODES, isLLMError } from './contracts/errors.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { findModelProvider } from '../../../shared/llmProviders.js';
import {
  runWithRetries,
  isTransientHttpStatus,
  isTransientLlmError,
  isAbortLike,
  parseRetryAfterMs,
  DEFAULT_TRANSIENT_RETRIES
} from './llmRetry.js';
import { normalizeUsage, mergeUsage, addUsage } from './llmUsage.js';
import { mergeToolCallDeltas } from './toolCallMerge.js';
import {
  describeEndpoint,
  endpointFailureOf,
  endpointThrottleId,
  openEndpointRoute
} from './endpointRoute.js';
import { longPromptPlace } from './longPrompts.js';
import { resolveSurface, outcomeOf, errorCodeOf } from '../usage/callRecord.js';
import { currentUsageAttribution } from '../usage/usageAttribution.js';
import { dumpRequest, summarizeRequestShape, isDumpAllEnabled } from './llmDebug.js';
import { raceAbort, abortError } from './abortRace.js';
import { ledgerMessages } from './ledgerMessages.js';
import { ledgerErrorMessage } from './llmFailureCause.js';
import { guardMessagesForModel, resolveGuardrailRule } from '../provenance/guardrail.js';
import {
  contentGuardrails as defaultContentGuardrails,
  createGuardrailSummary
} from '../guardrails/contentGuardrails.js';
import { turnCanWithdraw, turnPrecheckOf } from '../guardrails/turnPrechecks.js';
import { gateStream } from '../guardrails/modelCheckGate.js';
import { createUnmasker, unmaskToolCalls } from '../guardrails/pseudonymizer.js';

/** Upper bound on runs whose last request hash is kept for request/header dedupe. */
const MAX_TRACKED_RUN_HASHES = 5000;

const COMPONENT = 'LLMClient';

/** Marks an error whose failure was counted towards the circuit already. */
const COUNTED = Symbol('llm-circuit-counted');

/** Whether a failed call was stopped (the person, a cancelled run), not failed. */
function isStopError(err, signal) {
  if (signal?.aborted) return true;
  return err?.code === LLM_ERROR_CODES.ABORTED || err?.name === 'AbortError';
}

/** Whether a stream chunk shows the person text of the answer. */
function hasVisibleText(chunk) {
  const content = chunk?.content;
  if (typeof content === 'string') return content.length > 0;
  return (
    Array.isArray(content) && content.some(part => typeof part === 'string' && part.length > 0)
  );
}

/** Whether a raw chunk is the start of the answer, its end or its error, not only a preamble. */
function isAnswerStart(raw) {
  if (!raw) return false;
  const chunk = normalizeChunk(raw);
  return (
    chunk.complete ||
    chunk.error ||
    chunk.content.some(part => part !== '') ||
    chunk.thinking.length > 0 ||
    chunk.tool_calls.length > 0 ||
    chunk.images?.length > 0
  );
}

/**
 * The error a stream reports in a chunk instead of an answer.
 *
 * @param {Object} chunk - A normalized chunk with `error`
 * @param {Object} model
 * @param {number} [status] - The HTTP status the frame names, where the caller acts on it
 * @returns {LLMError}
 */
function streamErrorOf(chunk, model, status) {
  const code = status ? mapProviderCode(null, status) : LLM_ERROR_CODES.PROVIDER_ERROR;
  return new LLMError(chunk.errorMessage || 'Error processing LLM response', {
    code: looksLikeOverflow(chunk.errorMessage) ? LLM_ERROR_CODES.CONTEXT_WINDOW_EXCEEDED : code,
    providerCode: 'STREAM_ERROR',
    status,
    provider: model.provider,
    modelId: model.id,
    details: chunk.errorMessage
  });
}

/** Providers whose adapters only speak a streaming protocol. */
const STREAM_ONLY_PROVIDERS = new Set(['iassistant-conversation']);

/** Extra per-chunk fields some adapters emit that a collected result should keep (last value wins). */
const PASSTHROUGH_FIELDS = [
  'sources',
  'searchStatus',
  'conversationTitle',
  'conversationId',
  'responseMessageId',
  'requestMessageId',
  // The assistant turn as the provider sent it, where it must come back unchanged
  // (Gemini, when Google searched in it).
  'providerContent',
  // The notice of a content guardrail on the answer (`guardrail/notice`).
  'guardrail'
];

// The deadlines abort with a `TimeoutError`, so httpFetch records a request
// they cut short as a dependency timeout, not as the caller stopping.
const TIMEOUT_REASON = new DOMException('LLM whole-call deadline expired', 'TimeoutError');
const CONNECT_TIMEOUT_REASON = new DOMException('LLM connect deadline expired', 'TimeoutError');
const STREAM_IDLE_REASON = Symbol('llm-stream-idle');
// A content guardrail refused the answer: the provider call is stopped.
const GUARDRAIL_REASON = Symbol('llm-guardrail-block');

/**
 * Ceiling for establishing the connection of one provider attempt: DNS, TCP
 * and, for HTTPS, the TLS handshake (or the proxy handing over its tunnel).
 * Nothing after that: once the socket is connected, the wait for the response
 * headers and the streamed body belong to the whole-call deadline.
 *
 * The whole-call deadline (REQUEST_TIMEOUT, 5 minutes by default) is sized for
 * long generations, so on its own it also governs a host that never answers at
 * all. A VPN-only endpoint reached with the VPN down has its SYNs blackholed
 * rather than refused, so the call sat for the full five minutes; each hung
 * chat stream held one of the browser's ~6 connections per origin, and once
 * they were gone every other model looked broken too. Bounding the connection
 * separates "cannot reach the provider" from "the provider is slow".
 *
 * This ceiling used to run until the response headers arrived, and that does
 * not separate the two. Google withholds the headers of a streamed request
 * until its first chunk is ready, so time-to-first-byte there is the time the
 * model spends reading the prompt and thinking before its first thought
 * summary: over a minute for Gemini with a large prompt, and every image
 * model's whole render. Each such model needed its own raised
 * `connectTimeoutMs`, and the error blamed a reachable endpoint. The real
 * transport now reports the moment the socket is connected
 * (`ctx.onConnected`, see `httpFetch`'s `onConnect`), and the timer stops
 * there. A transport that does not report it (an embedder's own) is bounded up
 * to its response headers, as before.
 *
 * The time measured must be time on the network. Every attempt goes through
 * the per-model throttle queue (platform `requestConcurrency` defaults to 25),
 * and a request still queued behind others has not been sent yet, let alone
 * ignored. `_connect` arms the ceiling inside its throttle slot for that
 * reason.
 *
 * Operators can override the default per deployment (platform.json `llm` or
 * LLM_CONNECT_TIMEOUT_MS) and per model (`connectTimeoutMs`).
 */
const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;

/**
 * Ceiling for the gap between two chunks of a stream that has already started
 * producing.
 *
 * The connect ceiling above only covers the phase before the first byte, and
 * the whole-call deadline is five minutes, so a provider that emits some of
 * the answer and then goes silent without closing the stream or sending a
 * finish reason held the turn open for those five minutes: the answer sat on
 * screen with the stop button still lit and no source badge, because nothing
 * had ended the run. Some OpenAI-compatible servers do exactly this. Timing
 * only the gaps *after* the first chunk leaves a provider that thinks for a
 * long time before answering to the whole-call deadline, where it belongs.
 */
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 60_000;

/**
 * Resolve one transport ceiling, most specific source first: the model's own
 * override, then its provider entry's (`providers.json`), then the value the
 * client was constructed with (the embedding/test seam), then the platform
 * config, then the env default. Read per call rather than cached in the
 * constructor because the singleton below is built at module load, before
 * `configCache` has read platform.json, and so an admin's change applies to the
 * next request without a restart.
 *
 * @param {object|undefined} model - resolved model config
 * @param {number|undefined} constructed - value passed to the constructor
 * @param {'connectTimeoutMs'|'streamIdleTimeoutMs'} key
 * @param {number} envDefault
 * @returns {number} milliseconds; 0 (or negative) disables the ceiling
 */
function resolveTimeoutMs(model, constructed, key, envDefault) {
  if (Number.isFinite(model?.[key])) return model[key];
  const providerValue = findModelProvider(model, configCache.getProviders(true).data)?.[key];
  if (Number.isFinite(providerValue)) return providerValue;
  if (Number.isFinite(constructed)) return constructed;
  const platform = configCache.getPlatform() || {};
  if (Number.isFinite(platform.llm?.[key])) return platform.llm[key];
  return Number.isFinite(envDefault) ? envDefault : 0;
}

// ── Chunk normalization ─────────────────────────────────────────────────────

/**
 * Continuations of a turn the provider paused (`stop_reason: pause_turn`,
 * e.g. a long Anthropic web search). Each continuation is a new billable
 * request, so the count is bounded.
 */
const MAX_PAUSE_TURN_CONTINUATIONS = 3;

/**
 * The assistant content blocks of a paused turn, when a completing chunk
 * carries them (set by the provider converter), else null.
 * @param {Object} chunk - normalized chunk
 * @returns {Object[]|null}
 */
function pausedTurnContent(chunk) {
  if (!chunk.complete || chunk.finishReason !== 'pause_turn') return null;
  const blocks = chunk.metadata?.pausedAssistantContent;
  return Array.isArray(blocks) && blocks.length > 0 ? blocks : null;
}

/**
 * Bring any adapter's chunk to the canonical GenericChunk shape: array fields
 * always present, usage normalized and available both at `metadata.usage` and
 * top-level `usage`. Unknown fields pass through untouched.
 * @param {Object} raw
 * @returns {Object}
 */
export function normalizeChunk(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const usage = normalizeUsage(src.metadata?.usage || src.usage);
  const content = Array.isArray(src.content)
    ? src.content
    : src.content != null && src.content !== ''
      ? [src.content]
      : [];
  const chunk = {
    ...src,
    content,
    thinking: Array.isArray(src.thinking) ? src.thinking : [],
    tool_calls: Array.isArray(src.tool_calls) ? src.tool_calls : [],
    complete: src.complete === true,
    error: src.error === true,
    errorMessage: src.errorMessage ?? null,
    finishReason: src.finishReason ?? null,
    metadata: { ...src.metadata }
  };
  if (usage) {
    chunk.metadata.usage = usage;
    chunk.usage = usage;
  } else {
    delete chunk.usage;
    delete chunk.metadata.usage;
  }
  return chunk;
}

// ── Result accumulation ─────────────────────────────────────────────────────

/**
 * Accumulates GenericChunks into a CompletionResult. Used by `collect()` and
 * kept up to date on every `LLMStream` so streaming consumers get the same
 * final view without re-implementing the merge rules.
 */
export class ResultAccumulator {
  constructor(meta = {}) {
    this.meta = meta;
    this.content = '';
    this.thinking = [];
    this.toolCalls = [];
    this.thoughtSignatures = [];
    this.images = [];
    this.groundingMetadata = null;
    this.finishReason = null;
    this.usage = null;
    this.complete = false;
    this.chunkCount = 0;
    this.extras = {};
    this.metadata = {};
    this._mediaRecords = [];
  }

  /**
   * The one funnel every generated image passes (chat, agents, workflows, MCP,
   * A2A). Stamps it with `provenance: { outputId, contentHash }` (synchronous,
   * the hash is over the decoded bytes) and starts its provenance record.
   *
   * Invariant (EU AI Act Art. 50(2), #3328): the image `data` is never decoded
   * to pixels or re-encoded here or anywhere after here. Provider marks (C2PA,
   * XMP, SynthID) live in those bytes; `server/tests/media-no-reencode-guard.test.js`
   * fails when an image library is imported on the generated-media path.
   */
  _stampImages(images) {
    for (const image of images) {
      const stamp = stampGeneratedImage(image, { model: this.meta.model });
      if (!stamp?.created || !this.meta.model) continue;
      // After the current chunk has been delivered: the manifest read must not
      // delay the stream. Awaited before the call ends (`settleMedia`).
      this._mediaRecords.push(
        new Promise(resolve => setImmediate(resolve)).then(() =>
          recordGeneratedImage(image, {
            model: this.meta.model,
            user: this.meta.user || null
          })
        )
      );
    }
  }

  /** Wait for the records started by {@link _stampImages}; they never throw. */
  async settleMedia() {
    if (this._mediaRecords.length === 0) return;
    const pending = this._mediaRecords;
    this._mediaRecords = [];
    await Promise.allSettled(pending);
  }

  push(chunk) {
    this.chunkCount += 1;
    if (chunk.content.length) this.content += chunk.content.join('');
    if (chunk.thinking.length) this.thinking.push(...chunk.thinking);
    if (chunk.tool_calls.length) mergeToolCallDeltas(this.toolCalls, chunk.tool_calls);
    if (Array.isArray(chunk.thoughtSignatures) && chunk.thoughtSignatures.length) {
      this.thoughtSignatures.push(...chunk.thoughtSignatures);
    }
    if (Array.isArray(chunk.images) && chunk.images.length) {
      this._stampImages(chunk.images);
      this.images.push(...chunk.images);
    }
    if (chunk.groundingMetadata) this._mergeGrounding(chunk.groundingMetadata);
    if (chunk.usage) this.usage = mergeUsage(this.usage, chunk.usage);
    if (chunk.finishReason) this.finishReason = chunk.finishReason;
    if (chunk.complete) this.complete = true;
    for (const key of PASSTHROUGH_FIELDS) {
      if (chunk[key] != null) this.extras[key] = chunk[key];
    }
    if (chunk.metadata) {
      const { usage: _u, ...rest } = chunk.metadata;
      Object.assign(this.metadata, rest);
    }
  }

  _mergeGrounding(incoming) {
    if (!this.groundingMetadata) {
      this.groundingMetadata = { ...incoming };
      return;
    }
    for (const key of Object.keys(incoming)) {
      const value = incoming[key];
      if (Array.isArray(value)) {
        this.groundingMetadata[key] = [...(this.groundingMetadata[key] || []), ...value];
      } else if (value !== undefined) {
        this.groundingMetadata[key] = value;
      }
    }
  }

  snapshot() {
    return {
      requestId: this.meta.requestId,
      runId: this.meta.runId ?? null,
      model: this.meta.model
        ? {
            id: this.meta.model.id,
            provider: this.meta.model.provider,
            modelId: this.meta.model.modelId
          }
        : null,
      content: this.content,
      marking: this.meta.marking ?? null,
      thinking: [...this.thinking],
      toolCalls: this.toolCalls.map(c => ({ ...c, function: { ...c.function } })),
      thoughtSignatures: [...this.thoughtSignatures],
      images: [...this.images],
      groundingMetadata: this.groundingMetadata,
      finishReason: this.finishReason,
      usage: this.usage ? { ...this.usage } : null,
      complete: this.complete,
      chunkCount: this.chunkCount,
      metadata: { ...this.metadata },
      durationMs: this.meta.startedAt ? Date.now() - this.meta.startedAt : undefined,
      ...this.extras
    };
  }
}

/**
 * Async-iterable handle returned by `LLMClient.execute()`. Iterates normalized
 * GenericChunks; `result()` returns the accumulated CompletionResult.
 */
export class LLMStream {
  constructor({ meta, iterate, accumulator }) {
    this.meta = meta;
    this._iterate = iterate;
    this._accumulator = accumulator;
    this._gen = null;
  }

  [Symbol.asyncIterator]() {
    if (!this._gen) this._gen = this._iterate();
    return this._gen;
  }

  /** Accumulated view of everything iterated so far (final after completion). */
  result() {
    return this._accumulator.snapshot();
  }
}

// ── Error mapping ───────────────────────────────────────────────────────────

/** The provider's own words about a failure, short enough for a log line. */
function shortDetails(details) {
  return typeof details === 'string' ? details.slice(0, 2000) : details;
}

/** Whether a provider response is a refusal rather than the start of an answer. */
function isFailedResponse(res) {
  return !res || res.ok === false || (typeof res.status === 'number' && res.status >= 400);
}

function mapProviderCode(providerCode, status) {
  switch (providerCode) {
    case 'AUTH_FAILED':
      return LLM_ERROR_CODES.AUTH_FAILED;
    case 'MODEL_NOT_FOUND':
      return LLM_ERROR_CODES.MODEL_NOT_FOUND;
    case 'CONTEXT_WINDOW_EXCEEDED':
      return LLM_ERROR_CODES.CONTEXT_WINDOW_EXCEEDED;
    case 'INVALID_REQUEST':
      return LLM_ERROR_CODES.INVALID_REQUEST;
    case 'RATE_LIMIT':
      return LLM_ERROR_CODES.RATE_LIMITED;
    default:
      break;
  }
  if (status === 401 || status === 403) return LLM_ERROR_CODES.AUTH_FAILED;
  if (status === 404) return LLM_ERROR_CODES.MODEL_NOT_FOUND;
  if (status === 408 || status === 504) return LLM_ERROR_CODES.TIMEOUT;
  if (status === 429) return LLM_ERROR_CODES.RATE_LIMITED;
  if (status === 400 || status === 413 || status === 422) return LLM_ERROR_CODES.INVALID_REQUEST;
  return LLM_ERROR_CODES.PROVIDER_ERROR;
}

const OVERFLOW_PATTERNS = [
  'context length',
  'context window',
  'maximum context',
  'too long',
  'prompt is too long',
  'context_length_exceeded',
  'reduce the length',
  'too many tokens',
  'exceeds the maximum'
];

function looksLikeOverflow(text) {
  const lower = String(text || '').toLowerCase();
  return OVERFLOW_PATTERNS.some(p => lower.includes(p));
}

/**
 * Wrap any thrown error into an LLMError (idempotent for LLMErrors).
 * @param {*} err
 * @param {Object} ctx - { model, timedOut }
 * @returns {LLMError}
 */
export function toLLMError(err, ctx = {}) {
  if (isLLMError(err)) return err;
  const model = ctx.model || {};
  const base = { provider: model.provider, modelId: model.id, cause: err };
  if (ctx.streamIdleTimedOut) {
    return new LLMError(
      `Provider ${model.provider} stopped sending stream chunks for ${ctx.streamIdleTimeoutMs} ms`,
      {
        ...base,
        code: LLM_ERROR_CODES.TIMEOUT,
        providerCode: 'STREAM_IDLE_TIMEOUT'
      }
    );
  }
  if (ctx.timedOut) {
    return new LLMError(`LLM request timed out after ${ctx.timeoutMs} ms`, {
      ...base,
      code: LLM_ERROR_CODES.TIMEOUT,
      providerCode: 'TIMEOUT'
    });
  }
  if (isAbortLike(err)) {
    return new LLMError(err?.message || 'LLM request aborted', {
      ...base,
      code: LLM_ERROR_CODES.ABORTED,
      providerCode: 'ABORTED'
    });
  }
  const code = String(err?.code || err?.cause?.code || '');
  const message = String(err?.message || '');
  if (isDnsFailure(err)) {
    // Checked before the timeout patterns: the DNS guard's own timeout is a
    // resolution failure, not a slow model, and is never retried.
    return new LLMError(message || 'Hostname of the model endpoint could not be resolved', {
      ...base,
      code: LLM_ERROR_CODES.NETWORK,
      providerCode: 'DNS',
      details: err?.cause?.message
    });
  }
  if (
    /ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT/i.test(code) ||
    /timed? ?out/i.test(message)
  ) {
    return new LLMError(message || 'LLM request timed out', {
      ...base,
      code: LLM_ERROR_CODES.TIMEOUT,
      providerCode: code || 'TIMEOUT',
      details: err?.cause?.message
    });
  }
  if (
    isTransientLlmError(err) ||
    /fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|EPIPE|socket/i.test(`${code} ${message}`)
  ) {
    return new LLMError(message || 'Network error while calling the model provider', {
      ...base,
      code: LLM_ERROR_CODES.NETWORK,
      providerCode: code || 'NETWORK',
      details: err?.cause?.message
    });
  }
  return new LLMError(message || 'LLM request failed', {
    ...base,
    code: LLM_ERROR_CODES.PROVIDER_ERROR,
    providerCode: code || null,
    status: typeof err?.status === 'number' ? err.status : undefined,
    details: err?.details
  });
}

// ── The client ──────────────────────────────────────────────────────────────

/** Failed calls this client wrote to a run's ledger: error → run id. */
const ledgeredErrors = new WeakMap();

/**
 * Whether this error is a model call's failure the client already wrote to
 * the given run's ledger, so a caller that catches it does not write it twice.
 *
 * @param {unknown} err
 * @param {string|null} runId
 * @returns {boolean}
 */
export function isErrorLedgered(err, runId) {
  return (
    Boolean(runId) && err !== null && typeof err === 'object' && ledgeredErrors.get(err) === runId
  );
}

/** Whether a model-visible message carries `fileData` (uploaded documents). */
function carriesFileData(message) {
  return Boolean(message) && typeof message === 'object' && message.fileData !== undefined;
}

/** A message without its `fileData`, as the run ledger keeps it (`ledgerMessages.js`). */
function withoutFileData(message) {
  if (!carriesFileData(message)) return message;
  const { fileData: _fileData, ...rest } = message;
  return rest;
}

export class LLMClient {
  /**
   * @param {Object} [opts]
   * @param {(request, ctx:{signal, model, onConnected}) => Promise<Response>} [opts.transport] -
   *   defaults to `httpFetch`; called inside the model's throttle slot (see `_connect`). It
   *   should call `ctx.onConnected()` once its socket is connected, which stops the connect
   *   ceiling; one that does not is bounded up to its response headers instead.
   * @param {Function} [opts.createRequest] - defaults to the adapter registry's createCompletionRequest
   * @param {ApiKeyVerifier} [opts.apiKeyVerifier]
   * @param {ErrorHandler} [opts.errorHandler]
   * @param {number} [opts.maxRetries] - default transient retry budget
   * @param {import('./RunLog.js').RunLog} [opts.runLog]
   * @param {(ms:number)=>Promise<void>} [opts.sleep] - retry sleep (tests stub it)
   * @param {(includeDisabled?:boolean)=>{data:Array}} [opts.getModels] - model catalog seam
   * @param {number} [opts.connectTimeoutMs] - connection ceiling per attempt (DNS + TCP + TLS);
   *   <=0 disables. Overrides platform.json `llm.connectTimeoutMs` and
   *   LLM_CONNECT_TIMEOUT_MS, and is itself overridden by a model's own `connectTimeoutMs`.
   * @param {number} [opts.streamIdleTimeoutMs] - ceiling for the gap between two chunks of a
   *   stream that has already produced one; <=0 disables. Same precedence as above.
   * @param {() => (import('../../telemetry/GenAIInstrumentation.js').GenAIInstrumentation|null)}
   *   [opts.getInstrumentation] - the call telemetry seam; defaults to the process-wide one
   */
  constructor(opts = {}) {
    this.getInstrumentation = opts.getInstrumentation || getGenAIInstrumentation;
    this.transport = opts.transport || defaultTransport;
    this.createRequest = opts.createRequest || createCompletionRequest;
    this.apiKeyVerifier = opts.apiKeyVerifier || new ApiKeyVerifier();
    this.errorHandler = opts.errorHandler || new ErrorHandler();
    this.maxRetries = Number.isFinite(opts.maxRetries)
      ? opts.maxRetries
      : DEFAULT_TRANSIENT_RETRIES;
    this.runLog = opts.runLog || runLogSingleton;
    this.sleep = opts.sleep;
    this.getModels = opts.getModels || (includeDisabled => configCache.getModels(includeDisabled));
    // Usage limits (services/quota): `{ assert(user, model) }`, or null to
    // turn the check off. Every model call passes through `execute`, so this is
    // the one place they are enforced.
    this.quota = opts.quota !== undefined ? opts.quota : defaultQuota;
    // Usage capture (services/usage): `{ record(call) }`, or null to turn it
    // off. The one place a model call is captured: one call record per call,
    // whatever the surface, which the recorder counts against the user's
    // limits and stores for the usage reports — so both show the same numbers.
    this.usage = opts.usage !== undefined ? opts.usage : defaultUsage;
    // AI disclosure guardrail (EU AI Act Art. 50(1)): `(messages, model) => messages`,
    // applied to every call here. An admin can reword the rule globally (read per call,
    // so a change applies at once); only the audited EU AI Act master switch turns it off
    // (`guardMessagesForModel` checks it); only tests pass `null` to keep unrelated message
    // snapshots stable.
    this.guardrail =
      opts.guardrail !== undefined
        ? opts.guardrail
        : (messages, model) =>
            guardMessagesForModel(messages, model, resolveGuardrailRule(configCache.getPlatform()));
    // Content guardrails (services/guardrails, #4432): `{ checkInput, createOutputFilter }`,
    // applied to every call here; the request before anything is sent or recorded, the
    // answer while it streams. Tests pass `null` to keep unrelated calls untouched.
    this.contentGuardrails =
      opts.contentGuardrails !== undefined ? opts.contentGuardrails : defaultContentGuardrails;
    // Kept as the constructed values only; the effective ceilings are
    // resolved per call so platform.json and per-model overrides apply to the
    // module-level singleton too (see resolveTimeoutMs).
    this._connectTimeoutMsOpt = opts.connectTimeoutMs;
    this._streamIdleTimeoutMsOpt = opts.streamIdleTimeoutMs;
    // Operator diagnostics (request/failure dumps under contents/data/debug); tests turn them off.
    this.debugDumps = opts.debugDumps !== false;
    this._lastMessagesHash = new Map(); // runId -> { hash, count } of the last messages (request/header dedupe), LRU-bounded
    this._lastSchemaHash = new Map(); // runId -> responseSchema hash (recorded on change), LRU-bounded
    this._lastToolsHash = new Map(); // runId -> tool schemas hash (recorded on change), LRU-bounded
    this._lastConfigHash = new Map(); // runId -> model/options snapshot hash (recorded on change), LRU-bounded
  }

  // ── Model catalog ──────────────────────────────────────────────────────

  /**
   * Live list of models.
   * @param {boolean} [includeDisabled=false]
   * @returns {Array}
   */
  listModels(includeDisabled = false) {
    const result = this.getModels(includeDisabled);
    const list = Array.isArray(result) ? result : result?.data;
    return Array.isArray(list) ? list : [];
  }

  /**
   * Look a model up by its iHub id.
   * @param {string} modelId
   * @param {{includeDisabled?: boolean}} [opts]
   * @returns {Object|null}
   */
  findModel(modelId, { includeDisabled = false } = {}) {
    if (!modelId) return null;
    return findByIdCaseInsensitive(this.listModels(includeDisabled), modelId) || null;
  }

  /**
   * Resolve a model from an ordered list of candidates with the shared
   * fallback chain: first existing candidate → platform default → first model.
   *
   * @param {Object} [opts]
   * @param {string} [opts.modelId] - highest-priority candidate
   * @param {Array<string|null|undefined>} [opts.preferredIds] - further candidates in order
   * @param {boolean} [opts.includeDisabled=false]
   * @param {boolean} [opts.requireTextCapable=false] - exclude image-generation / transcription models
   * @param {boolean} [opts.fallbackToDefault=true]
   * @returns {Object|null}
   */
  resolveModel({
    modelId,
    preferredIds = [],
    includeDisabled = false,
    requireTextCapable = false,
    fallbackToDefault = true
  } = {}) {
    let pool = this.listModels(includeDisabled);
    if (requireTextCapable) {
      pool = pool.filter(
        m => m.enabled !== false && !m.supportsImageGeneration && (m.modelType || 'chat') === 'chat'
      );
    }
    if (pool.length === 0) return null;
    for (const id of [modelId, ...preferredIds]) {
      if (!id) continue;
      const found = findByIdCaseInsensitive(pool, id);
      if (found) return found;
    }
    if (!fallbackToDefault) return null;
    return pool.find(m => m.default) || pool[0] || null;
  }

  // ── API keys ───────────────────────────────────────────────────────────

  /**
   * Resolve the API key for a model. Never writes HTTP responses.
   * @param {Object} model
   * @param {{language?: string, apiKey?: string|null}} [opts]
   * @returns {Promise<{success: boolean, apiKey: string|null, error?: Error}>}
   */
  async resolveApiKey(model, { language, apiKey } = {}) {
    if (apiKey !== undefined && apiKey !== null) return { success: true, apiKey };
    const result = await this.apiKeyVerifier.verifyApiKey(model, language || undefined);
    return result.success
      ? { success: true, apiKey: result.apiKey ?? null }
      : { success: false, apiKey: null, error: result.error };
  }

  // ── Execution ──────────────────────────────────────────────────────────

  /**
   * Execute one model call and return an async-iterable stream of
   * GenericChunks. Resolves after the HTTP response headers arrived (retries
   * already applied); the body is parsed lazily as you iterate.
   *
   * @param {Object} params
   * @param {Object} [params.model] - resolved model object (preferred)
   * @param {string} [params.modelId] - iHub model id (looked up when `model` is absent)
   * @param {boolean} [params.includeDisabled=false] - allow disabled models on lookup
   * @param {Array} params.messages - generic messages
   * @param {Object} [params.options] - adapter options (maxTokens, tools, toolChoice,
   *   responseFormat, responseSchema, nativeWebSearch, thinking*, user, chatId, appConfig, …)
   * @param {string|null} [params.apiKey] - explicit key; resolved via ApiKeyVerifier when omitted
   * @param {boolean} [params.stream=true] - false → single JSON body (one chunk)
   * @param {AbortSignal} [params.signal]
   * @param {number} [params.timeoutMs] - hard timeout for the whole call
   * @param {string} [params.language]
   * @param {number} [params.retries] - transient retry budget for this call
   * @param {Object} [params.telemetry] - { runId, step, segment, purpose, toolExecution,
   *   appId, userId, chatId, reportUser }; `reportUser` names the user on the
   *   usage record when the call carries no `options.user` (workflows, agents)
   * @param {string} [params.contentLevel] - How sensitive the chat is (automatic model
   *   routing): the call is refused when the model is not cleared for that level. Left
   *   out, the level a routed turn of `telemetry.chatId` holds (`routing/chatLevels.js`)
   * @param {Object|false} [params.guardrails] - What the chat's pre-check checked
   *   already (`{ checkedHashes }`); `false` skips the content guardrails (none do today)
   * @param {number} [params.endpointIndex] - Call only this one of the model's `endpoints`
   *   (the admin's model test)
   * @returns {Promise<LLMStream>}
   */
  /**
   * Whether a model is cleared for a chat's level under the routing policy as
   * configured now. Without levels configured every model is.
   *
   * @private
   */
  _clearedForLevel(model, level) {
    let levels = null;
    try {
      levels = configCache.getModelRouting?.()?.levels || null;
    } catch {
      levels = null;
    }
    return isClearedFor(levels, model, level);
  }

  /**
   * Run one model call. With a failover plan (`params.failover`, from
   * `services/routing/failover.js`), a call that fails for load or an outage
   * before the model wrote anything moves to another model: at once in
   * `auto`, or as an offer the person accepts in `ask` (the error then carries
   * `failover: { model, reason }`). "Before anything was written" reaches up
   * to the first chunk of the answer, not just the response headers; once the
   * person saw text, the turn stays on its model. Every such failure counts
   * towards the model's circuit, with or without a plan.
   *
   * @param {Object} params - See {@link LLMClient#_executeOn}
   * @returns {Promise<AsyncIterable<Object> & {result: Function}>}
   */
  async execute(params) {
    const plan = params?.failover || null;
    plan?.observe?.(params);
    let model =
      plan?.current ||
      params?.model ||
      this.findModel(params?.modelId, { includeDisabled: params?.includeDisabled === true });
    const tried = new Set();
    let firstError = null;
    let firstReason = null;
    // The model passed over because its circuit was open: if every backup
    // then refuses the call, the turn goes back to it rather than failing.
    let skippedFrom = null;
    let bypassCircuit = false;
    const circuit = () => plan?.circuit ?? this._circuit();
    for (;;) {
      if (model?.id) tried.add(model.id);
      // A model in its break is skipped when another can take over.
      const skipTo =
        !bypassCircuit && plan?.mode === 'auto' && model?.id && isCircuitOpen(model.id)
          ? await this._nextCandidate(plan, model, tried, params)
          : null;
      if (skipTo) {
        recordModelFailover({ modelId: model.id, reason: 'circuit', outcome: 'switched' });
        plan.switchTo(skipTo, { from: model, reason: 'circuit' });
        skippedFrom = skippedFrom || model;
        model = skipTo;
        continue;
      }
      try {
        const callParams = model ? this._paramsFor(params, model, tried) : params;
        const stream = await this._executeOn(callParams);
        return await this._watchStream(stream, { plan, model, circuit });
      } catch (err) {
        // A stop is a stop: never passed over, never replaced by an earlier error.
        if (isStopError(err, params?.signal)) throw err;
        const reason = failoverReasonOf(err);
        if (reason && model?.id && !err[COUNTED]) recordModelFailure(model.id, circuit());
        // A candidate that cannot take the turn (its own guardrail, the
        // person's usage limit for it) is passed over; the first failure stays
        // what the person is told.
        const candidateRefused = (firstError || skippedFrom) && !reason;
        if (!plan || plan.answerStarted || (!reason && !candidateRefused)) {
          throw firstError || err;
        }
        if (!firstError && !reason) {
          // A backup taken over a model in its break refused the call at
          // send time (a check service, say): try the next one, else go back
          // to the model in its break, as a call without a plan would.
          const after = await this._nextCandidate(plan, model, tried, params);
          if (after) {
            plan.switchTo(after, { from: skippedFrom, reason: 'circuit' });
            model = after;
          } else {
            recordModelFailover({
              modelId: skippedFrom.id,
              reason: 'circuit',
              outcome: 'no_candidate'
            });
            plan.returnTo(skippedFrom);
            model = skippedFrom;
            skippedFrom = null;
            bypassCircuit = true;
          }
          continue;
        }
        if (!firstError) {
          firstError = err;
          firstReason = reason;
        }
        const next = await this._nextCandidate(plan, model, tried, params);
        if (!next) {
          recordModelFailover({
            modelId: plan.current?.id || firstError.modelId || model?.id,
            reason: firstReason,
            outcome: 'no_candidate'
          });
          throw firstError;
        }
        if (plan.mode !== 'auto') {
          recordModelFailover({ modelId: model?.id, reason: firstReason, outcome: 'offered' });
          firstError.failover = { model: next.id, reason: firstReason };
          throw firstError;
        }
        recordModelFailover({
          modelId: model?.id,
          reason: reason || firstReason,
          outcome: 'switched'
        });
        plan.switchTo(next, { from: model, reason: reason || firstReason });
        model = next;
      }
    }
  }

  /**
   * The next model of the plan that can take this call: before a candidate is
   * offered or switched to, the person's usage limit for it and the
   * guardrails that apply to it are checked on what the call sends, without
   * recording anything. A candidate they refuse is passed over (concept
   * "Where it may go", rules 3 and 4), so the person is never offered a model
   * that would refuse the message.
   *
   * @private
   * @param {Object} plan
   * @param {Object} failed - The model that could not answer
   * @param {Set<string>} tried - Changed: refused candidates are added
   * @param {Object} params - The params of `execute`
   * @returns {Promise<Object|null>}
   */
  async _nextCandidate(plan, failed, tried, params) {
    for (;;) {
      const candidate = plan.next(failed, tried);
      if (!candidate) return null;
      if (await this._mayTakeCall(candidate, params)) return candidate;
      tried.add(candidate.id);
    }
  }

  /**
   * Whether `candidate` would accept this call: the usage limit and the input
   * guardrails, checked as `_executeOn` checks them, but recording nothing.
   * A check that fails for another reason refuses the candidate too.
   *
   * @private
   */
  async _mayTakeCall(candidate, params) {
    const options = params?.options || {};
    const telemetry = params?.telemetry || {};
    const user = options.user || telemetry.user || null;
    if (this.quota && user && params?.quota !== false) {
      try {
        await this.quota.assert(user, candidate);
      } catch {
        return false;
      }
    }
    if (this.contentGuardrails && params?.guardrails !== false) {
      try {
        // What the call would send to the candidate: with its AI disclosure.
        const raw = Array.isArray(params?.messages) ? params.messages : [];
        const messages = this.guardrail ? this.guardrail(raw, candidate) : raw;
        await this.contentGuardrails.checkInput({
          model: candidate,
          messages,
          user: user || telemetry.reportUser || null,
          appId: telemetry.appId || options.appConfig?.id || null,
          chatId: telemetry.chatId || null,
          runId: telemetry.runId || null,
          language: params?.language,
          precheck: params?.guardrails || turnPrecheckOf(telemetry.runId || null),
          signal: params?.signal || undefined,
          record: false
        });
      } catch (err) {
        if (isStopError(err, params?.signal)) throw err;
        return false;
      }
    }
    return true;
  }

  /**
   * The params of one attempt on `model`: a model that took over keeps the
   * call's output cap only up to what it can write.
   *
   * @private
   */
  _paramsFor(params, model, tried) {
    const out = { ...params, model, failoverTried: tried };
    const cap = params?.options?.maxTokens;
    const own = params?.model?.id || params?.modelId;
    if (Number.isInteger(cap) && model.id !== own) {
      out.options = { ...params.options, maxTokens: Math.min(cap, resolveMaxOutputTokens(model)) };
    }
    return out;
  }

  /**
   * Hand the stream on, reading its first chunk first when a failover plan
   * could still move the turn: a stream that fails before its first chunk
   * failed before anything was written. Failures while the stream is read
   * count towards the model's circuit; a stop does not.
   *
   * @private
   */
  async _watchStream(stream, { plan, model, circuit }) {
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
      plan?.confirm?.();
      return stream;
    }
    const source = stream[Symbol.asyncIterator]();
    const noteFailure = err => {
      if (!model?.id || isStopError(err) || !failoverReasonOf(err)) return;
      // An answer that broke off says that one endpoint failed, not the model.
      if (hasEndpoints(model)) return;
      recordModelFailure(model.id, circuit());
      err[COUNTED] = true;
    };
    const noteChunk = chunk => {
      if (plan && !plan.answerStarted && hasVisibleText(chunk)) plan.started();
    };
    let first = null;
    if (plan && !plan.answerStarted) {
      try {
        first = await source.next();
      } catch (err) {
        noteFailure(err);
        throw err;
      }
      plan.confirm();
      if (!first.done) noteChunk(first.value);
    } else {
      plan?.confirm?.();
    }
    const watched = async function* () {
      try {
        if (first) {
          if (first.done) return first.value;
          yield first.value;
        }
        for (;;) {
          const next = await source.next();
          if (next.done) return next.value;
          noteChunk(next.value);
          yield next.value;
        }
      } catch (err) {
        noteFailure(err);
        throw err;
      } finally {
        // A consumer that stops early ends the provider stream too.
        await source.return?.();
      }
    };
    let gen = null;
    stream[Symbol.asyncIterator] = () => (gen ||= watched());
    return stream;
  }

  /** The circuit settings of the routing policy as configured now. */
  _circuit() {
    try {
      return configCache.getModelRouting?.()?.failover?.circuit;
    } catch {
      return undefined;
    }
  }

  /**
   * One model call on one model (see {@link LLMClient#execute}).
   *
   * @private
   */
  async _executeOn(params) {
    const {
      messages: callerMessages,
      options = {},
      stream = true,
      signal,
      timeoutMs,
      language,
      retries,
      telemetry = {},
      includeDisabled = false
    } = params;
    const callStartedAt = Date.now();
    if (!Array.isArray(callerMessages)) {
      throw new LLMError('messages must be an array', {
        code: LLM_ERROR_CODES.INVALID_REQUEST,
        providerCode: 'INVALID_MESSAGES'
      });
    }

    const model = params.model || this.findModel(params.modelId, { includeDisabled });
    if (!model) {
      throw new LLMError(`Model ${params.modelId || params.model?.id || '(none)'} not found`, {
        code: LLM_ERROR_CODES.MODEL_NOT_FOUND,
        providerCode: 'MODEL_NOT_CONFIGURED',
        modelId: params.modelId || null
      });
    }

    // Automatic model routing: a call that carries the chat's level goes only
    // to a model cleared for it. A helper call (a title, a summary) that would
    // reach a model below the level is refused here, never sent.
    const contentLevel =
      params.contentLevel || chatLevelOf(telemetry.chatId || options.chatId || null);
    if (contentLevel && !this._clearedForLevel(model, contentLevel)) {
      throw new LLMError(`Model ${model.id} is not cleared for this chat`, {
        code: LLM_ERROR_CODES.INVALID_REQUEST,
        providerCode: 'MODEL_NOT_CLEARED',
        modelId: model.id
      });
    }

    // AI disclosure guardrail: a guarded copy is what every later step sees
    // (request, run log, usage estimate); the caller's array is never mutated.
    const messages = this.guardrail ? this.guardrail(callerMessages, model) : callerMessages;

    // Usage limits: refuse a call over the caller's budget before anything is
    // sent. `quota: false` on the params exempts a call (none do today).
    const quotaUser = options.user || telemetry.user || null;
    const quota = params.quota === false ? null : this.quota;

    // Content guardrails: what they checked and did goes on the call record.
    const guardrailSummary = createGuardrailSummary();
    const guardrailsOn = !!this.contentGuardrails && params.guardrails !== false;
    let guardrailBlocked = false;
    // The deadline that ended a model check's wait after the answer was
    // complete (`gateStream`): the call timed out, it did not succeed.
    let gateExpired = null;

    // Usage reporting: exactly one call record per call, however it ends.
    let usageRecorded = false;
    let firstChunkAt = null;
    const recordUsage = ({
      err = null,
      usage = null,
      aborted = false,
      requestId = null,
      toolCalls = 0
    } = {}) => {
      if (usageRecorded || !this.usage) return;
      usageRecorded = true;
      try {
        let runMeta = null;
        try {
          runMeta = telemetry.runId ? this.runLog?.getRunMeta?.(telemetry.runId) || null : null;
        } catch {
          runMeta = null;
        }
        this.usage.record({
          // Calls that carry no `options.user` (workflows, agents) name theirs
          // in the telemetry; the budget counts them like any other call.
          // `quota: false` exempts a call from the budget, not from reporting.
          countQuota: quota !== null,
          user: quotaUser || telemetry.reportUser || null,
          surface: resolveSurface(telemetry, runMeta),
          appId:
            telemetry.appId ||
            options.appConfig?.id ||
            telemetry.refs?.appId ||
            runMeta?.refs?.appId ||
            null,
          modelId: model.id,
          provider: model.provider,
          conversationId:
            telemetry.chatId ||
            telemetry.executionId ||
            runMeta?.refs?.chatId ||
            runMeta?.refs?.executionId ||
            telemetry.runId ||
            null,
          requestId,
          // For the tokens the chat itself shows (`chat/chatTokenUsage.js`). The scope
          // below names the chat too, and wins: a workflow's calls name only their run.
          chatId: telemetry.chatId || runMeta?.refs?.chatId || null,
          runId: currentRunScope()?.runId || telemetry.runId || null,
          helper: telemetry.kind === 'utility',
          backup: Boolean(params.failover?.original) && params.failover.original !== model.id,
          usage,
          outcome: guardrailBlocked ? 'blocked' : outcomeOf(err, { aborted }),
          errorCode: guardrailBlocked ? LLM_ERROR_CODES.GUARDRAIL_BLOCKED : errorCodeOf(err),
          guardrail: guardrailSummary.toRecord(),
          latencyMs: Date.now() - callStartedAt,
          ttftMs: firstChunkAt ? firstChunkAt - callStartedAt : null,
          toolCalls,
          // Where the work came from: the scope the call was made in
          // (`usage/usageAttribution.js`), set by the run service and the scheduler.
          ...currentUsageAttribution()
        });
      } catch {
        /* reporting must never break a call */
      }
    };

    if (quota && quotaUser) {
      try {
        await quota.assert(quotaUser, model);
      } catch (err) {
        recordUsage({ err });
        throw err;
      }
    }

    // The id of this one model call (run ledger, usage record, result, and
    // the guardrail events of the call, so the Safety tab can link a hit to
    // its request). Log lines carry it as `llmRequestId`: `requestId` on a log
    // line is the HTTP request's id (`X-Request-Id`), which the logger adds
    // from the request context only when the line has none of its own.
    const llmRequestId = `req-${crypto.randomUUID()}`;

    const guardrailRunMeta = () => {
      try {
        return telemetry.runId ? this.runLog?.getRunMeta?.(telemetry.runId) || null : null;
      } catch {
        return null;
      }
    };

    // Content guardrails on the request: a refused request is never built,
    // sent, written to the run ledger or dumped.
    const guardrailCall = {
      model,
      user: quotaUser || telemetry.reportUser || null,
      appId: telemetry.appId || options.appConfig?.id || null,
      chatId: telemetry.chatId || null,
      runId: telemetry.runId || null,
      // Like the usage record: the run says whether this is a chat, an agent
      // or a scheduled task when the telemetry does not.
      surface: resolveSurface(telemetry, guardrailRunMeta()),
      language,
      summary: guardrailSummary,
      requestId: llmRequestId,
      // `guardrailMode: 'observe'`: the guardrails record what they find on
      // this call but neither mask, warn nor refuse (the redaction app, #4436).
      observeOnly: params.guardrailMode === 'observe'
    };
    // The advertised whole-call deadline starts here, before the input
    // check: a check that waits for the check thread counts against it.
    let timedOut = false;
    let timer = null;
    let timeoutSignal = null;
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      const controller = new AbortController();
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort(TIMEOUT_REASON);
      }, timeoutMs);
      timeoutSignal = controller.signal;
    }

    let outputFilter = null;
    // Model checks of the request and of the answer (#4435).
    let inputModelChecks = null;
    let answerModelChecks = null;
    // Guardrails that mask (#4434): what the provider gets instead of `messages`.
    let masking = null;
    if (guardrailsOn) {
      const checkSignal =
        signal && timeoutSignal
          ? AbortSignal.any([signal, timeoutSignal])
          : signal || timeoutSignal;
      try {
        // The input check and the masking read the guardrails at the same
        // revision: when an admin changes them while a long check runs in the
        // thread, both run again, so a rule that turned from mask to block
        // does not let the original text through.
        const revision = () => this.contentGuardrails.revision?.() ?? null;
        for (let attempt = 0; ; attempt++) {
          const before = revision();
          // A long request is checked off the event loop: then a promise. A
          // caller that gives up (or whose deadline passes) stops waiting.
          await raceAbort(
            () =>
              this.contentGuardrails.checkInput({
                ...guardrailCall,
                messages,
                precheck: params.guardrails || turnPrecheckOf(guardrailCall.runId),
                signal: checkSignal || undefined,
                // A guardrail's own model check (#4435): its text was checked
                // and recorded with the call it checks. Here it is only refused
                // where a guardrail of the checking model blocks it.
                ...(params.guardrailCall ? { record: false } : {})
              }),
            checkSignal || undefined,
            () => abortError('Aborted while the guardrails checked the request')
          );
          // Its notice is recorded once the provider answers (below): only then
          // did the placeholders go out.
          masking =
            (await raceAbort(
              () =>
                this.contentGuardrails.prepareMasking?.({
                  ...guardrailCall,
                  messages,
                  signal: checkSignal || undefined
                }),
              checkSignal || undefined,
              () => abortError('Aborted while the guardrails masked the request')
            )) || null;
          if (revision() === before) break;
          if (attempt >= 2) {
            throw new LLMError('The guardrails changed while the request was checked', {
              code: LLM_ERROR_CODES.GUARDRAIL_BLOCKED,
              providerCode: 'GUARDRAIL_CHANGED',
              modelId: model.id
            });
          }
        }
        // A model check's answer is a verdict nobody reads: no answer filter.
        outputFilter = params.guardrailCall
          ? null
          : this.contentGuardrails.createOutputFilter(guardrailCall);
        // Model checks (#4435) read the request beside this call, as it is
        // sent, and the answer once it is complete. One that may refuse the
        // call gates the answer (`modelCheckGate.js`); a stop of the caller
        // ends them.
        // Utility calls (title, routing judge, goal check, compaction) carry
        // the person's text again: the conversation's own call checks it.
        if (!params.guardrailCall && telemetry.kind !== 'utility') {
          try {
            inputModelChecks =
              this.contentGuardrails.startModelChecks?.({
                ...guardrailCall,
                messages: masking?.messages || messages,
                sentMessages: messages,
                precheck: params.guardrails || turnPrecheckOf(guardrailCall.runId),
                signal: signal || undefined
              }) || null;
            answerModelChecks =
              this.contentGuardrails.startAnswerModelChecks?.({
                ...guardrailCall,
                signal: signal || undefined
              }) || null;
          } catch (error) {
            logger.warn('Could not start the model checks', {
              component: 'LLMClient',
              error: error?.code || error?.name
            });
          }
        }
      } catch (caught) {
        if (timer) clearTimeout(timer);
        // The deadline passed during the check: a timeout, not a user stop.
        const err = timedOut ? toLLMError(caught, { model, timedOut, timeoutMs }) : caught;
        recordUsage({ err, requestId: llmRequestId });
        // The chat says which guardrail refused the message and what it found.
        if (err?.code === LLM_ERROR_CODES.GUARDRAIL_BLOCKED && err.details?.notice) {
          // The step goes with it, so the chat (ChatHost) and a reattach agree.
          err.details.notice = {
            step: Number.isInteger(telemetry.step) ? telemetry.step : 0,
            ...err.details.notice
          };
          this._ledger(
            telemetry.runId || null,
            RUN_LOG_EVENTS.GUARDRAIL_NOTICE,
            err.details.notice
          );
        }
        throw err;
      }
    }

    // Abort/timeout plumbing: one signal for key resolution, request
    // construction (model discovery may hit the network), the transport and
    // the body reader, with the whole-call deadline started above.
    let streamIdleTimedOut = false;
    let idleTimer = null;
    const signals = signal ? [signal] : [];
    if (timeoutSignal) signals.push(timeoutSignal);
    const streamIdleTimeoutMs = this._streamIdleTimeoutMsFor(model);
    const streamIdleEnabled = Number.isFinite(streamIdleTimeoutMs) && streamIdleTimeoutMs > 0;
    const idleController = streamIdleEnabled ? new AbortController() : null;
    if (idleController) signals.push(idleController.signal);
    // Stops the provider call when an output guardrail refuses the answer.
    const modelGated = Boolean(inputModelChecks?.acting || answerModelChecks);
    const guardController = outputFilter || modelGated ? new AbortController() : null;
    if (guardController) signals.push(guardController.signal);
    const callSignal =
      signals.length === 0
        ? undefined
        : signals.length === 1
          ? signals[0]
          : AbortSignal.any(signals);
    const errCtx = () => ({
      model,
      timedOut,
      timeoutMs,
      streamIdleTimedOut,
      streamIdleTimeoutMs
    });
    const clearStreamIdle = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };
    /**
     * Race one pending chunk read against the idle deadline. The streaming
     * loop below drives its iterator by hand rather than with `for await`
     * precisely so this can settle first: aborting the request is not enough
     * on its own, because a body that ignores the signal would leave the read
     * pending forever. The abort still fires, so the socket is released even
     * though we have stopped reading from it.
     *
     * Only used from the second read onwards — see the loop.
     *
     * With `attempt`, only that attempt ends: another endpoint can still answer the call.
     */
    const raceStreamIdle = (pending, attempt = null) => {
      if (!streamIdleEnabled) return pending;
      return new Promise((resolve, reject) => {
        clearStreamIdle();
        // Its own handle: the read of an aborted attempt may settle late, and
        // must not end the deadline of the read that replaced it.
        const own = setTimeout(() => {
          if (idleTimer === own) idleTimer = null;
          if (!attempt) streamIdleTimedOut = true;
          (attempt || idleController).abort(STREAM_IDLE_REASON);
          const idle = new Error('LLM stream went idle');
          reject(toLLMError(idle, { ...errCtx(), streamIdleTimedOut: true }));
        }, streamIdleTimeoutMs);
        idleTimer = own;
        const settled = () => {
          clearTimeout(own);
          if (idleTimer === own) idleTimer = null;
        };
        pending.then(
          value => {
            settled();
            resolve(value);
          },
          err => {
            settled();
            reject(err);
          }
        );
      });
    };
    const failEarly = err => {
      if (timer) clearTimeout(timer);
      clearStreamIdle();
      route?.release();
      outputFilter?.close();
      // With the id, so the Safety tab's link from a guardrail event finds the call.
      recordUsage({ err, requestId: llmRequestId });
      throw err;
    };

    // A guardrail's own model check needs no place: the call it checks may hold it.
    const longPlace = params.guardrailCall ? null : longPromptPlace(model, messages);
    // A model with several endpoints: which server this call goes to
    // (`endpointRoute.js`). Null for a model with a `url`. `target` is the model
    // as it is reached there, and changes when another endpoint takes over.
    const route = openEndpointRoute(
      model,
      currentRootChat() ||
        telemetry.chatId ||
        options.chatId ||
        telemetry.refs?.chatId ||
        telemetry.runId ||
        llmRequestId,
      params.endpointIndex,
      { waits: longPlace !== null }
    );
    let target = route ? await route.pick() : model;
    const resolveTargetKey = () =>
      this.resolveApiKey(target, {
        language,
        // An endpoint's own key wins over one the caller resolved for the model.
        apiKey: target.endpoint?.ownKey ? undefined : params.apiKey
      });

    const keyResult = await resolveTargetKey();
    if (!keyResult.success) {
      const err = keyResult.error;
      failEarly(
        new LLMError(err?.message || `API key for ${model.provider} not found`, {
          code: LLM_ERROR_CODES.AUTH_FAILED,
          providerCode: err?.code || 'API_KEY_MISSING',
          provider: model.provider,
          modelId: model.id,
          cause: err
        })
      );
    }
    let apiKey = keyResult.apiKey;

    const effectiveStream = STREAM_ONLY_PROVIDERS.has(model.provider) ? true : stream !== false;
    const adapterOptions = buildAdapterOptions(options, model, effectiveStream);
    // Prompt-cache hints (cache key, breakpoints) when the model has caching on.
    const promptCache = resolvePromptCache(model, { appId: telemetry.appId });
    if (promptCache) adapterOptions.promptCache = promptCache;

    // The copy that leaves iHub: masked when a guardrail masks. The ledger,
    // the usage estimate and the transcript keep `messages`.
    const wireMessages = masking ? masking.messages : messages;
    let request;
    try {
      // A builder that talks to the network (model discovery, a lazily created
      // conversation) gets the signal — and is raced against it, so a builder
      // that ignores the signal still cannot outlive the deadline.
      request = await raceAbort(
        () =>
          this.createRequest(target, wireMessages, apiKey, adapterOptions, { signal: callSignal }),
        callSignal,
        () => abortError('Aborted while the request was built')
      );
    } catch (err) {
      failEarly(toLLMError(err, errCtx()));
    }
    if (!request || typeof request.url !== 'string') {
      failEarly(
        new LLMError(`Adapter for ${model.provider} produced no request URL`, {
          code: LLM_ERROR_CODES.INVALID_REQUEST,
          providerCode: 'ADAPTER_REQUEST_INVALID',
          provider: model.provider,
          modelId: model.id
        })
      );
    }

    const startedAt = Date.now();
    const runId = telemetry.runId || null;
    const step = Number.isInteger(telemetry.step) ? telemetry.step : 0;
    // `marking` is the adapter's non-wire statement of how this output is
    // watermarked (#3331); provenance reads it from the result.
    const meta = {
      requestId: llmRequestId,
      runId,
      step,
      model,
      request,
      startedAt,
      stream: effectiveStream,
      marking: request.marking ?? null,
      // Who a generated image's provenance record may name (`provenance.recordUser`).
      user: options.user || telemetry.user || telemetry.reportUser || null
    };

    this._recordRequestHeader({
      runId,
      step,
      requestId: llmRequestId,
      model: target,
      request,
      messages,
      adapterOptions,
      telemetry,
      language
    });

    if (this.debugDumps && !telemetry.confidential && isDumpAllEnabled()) {
      await dumpRequest(request, model, 'request').catch(() => {});
    }

    const callTelemetry = this._beginCallTelemetry({
      model: target,
      messages,
      request,
      telemetry,
      effectiveStream,
      startedAt
    });

    logger.debug('Executing LLM request', {
      component: COMPONENT,
      llmRequestId,
      runId,
      modelId: model.id,
      provider: model.provider,
      messageCount: messages.length,
      hasTools: Array.isArray(adapterOptions.tools) && adapterOptions.tools.length > 0,
      stream: effectiveStream
    });

    // Moves and retries in one sequence: how many attempts were made before.
    let failedAttempts = 0;
    let lastEndpointError = null;
    /** Send the request to the endpoint picked last instead of the one before. */
    const moveTo = async (next, err) => {
      const from = target.endpoint.index;
      target = next;
      const key = await resolveTargetKey();
      if (!key.success) throw key.error;
      apiKey = key.apiKey;
      request = await raceAbort(
        () =>
          this.createRequest(target, wireMessages, apiKey, adapterOptions, { signal: callSignal }),
        callSignal,
        () => abortError('Aborted while the request was built')
      );
      meta.request = request;
      if (target.endpoint.index === from) return;
      callTelemetry?.movedTo?.(target);
      this._ledger(runId, RUN_LOG_EVENTS.REQUEST_RETRY, {
        step,
        requestId: llmRequestId,
        attempt: ++failedAttempts,
        code: String(err?.code || 'NETWORK'),
        status: typeof err?.status === 'number' ? err.status : null,
        delayMs: 0,
        endpoint: describeEndpoint(target)
      });
    };
    /**
     * After a failed attempt: mark its endpoint when the failure is the
     * endpoint's, and move to the next one. True when the call can go on there.
     */
    const failOver = async rawErr => {
      if (!route) return false;
      const err = toLLMError(rawErr, errCtx());
      const reason = endpointFailureOf(err, callSignal?.aborted);
      if (!reason) return false;
      lastEndpointError = err;
      route.failed(reason);
      if (callSignal?.aborted) return false;
      const next = await route.pick();
      if (!next) return false;
      await moveTo(next, err);
      return true;
    };

    let response;
    // The start of the answer, read ahead (a model with several endpoints).
    let answerStart = null;
    try {
      response = await runWithRetries(
        async () => {
          if (callSignal?.aborted) {
            const abortErr = new Error('The operation was aborted');
            abortErr.name = 'AbortError';
            throw abortErr;
          }
          // Every endpoint failed and the retry budget grants another round.
          if (route && !route.current) await moveTo(await route.pick(), lastEndpointError);
          for (;;) {
            // Ends one endpoint's attempt without ending the call.
            const attempt = route ? new AbortController() : null;
            const attemptSignal =
              attempt && callSignal
                ? AbortSignal.any([callSignal, attempt.signal])
                : (attempt?.signal ?? callSignal);
            try {
              await longPlace?.take(target, callSignal);
              route?.started();
              // The LLM span is active around the request, so the HTTP client
              // span (auto-instrumentation) becomes its child.
              let res = await inCallContext(callTelemetry, () =>
                this._connect(request, attemptSignal, target)
              );
              if (isFailedResponse(res) && (await this._reviseAfterError(res, request, target))) {
                res = await inCallContext(callTelemetry, () =>
                  this._connect(request, attemptSignal, target)
                );
              }
              if (isFailedResponse(res)) {
                throw await this._httpError(res, target, language, request, telemetry);
              }
              // vLLM sends its headers before it works on the answer, so only
              // the first token says that this endpoint answers.
              if (route) {
                answerStart = await this._readAnswerStart(res, {
                  model: target,
                  request,
                  llmRequestId,
                  stream: effectiveStream,
                  raceStreamIdle: pending => raceStreamIdle(pending, attempt)
                });
                route.answered();
              }
              return res;
            } catch (err) {
              // Whatever this server still sends is not read any more.
              attempt?.abort();
              if (!(await failOver(err))) throw err;
            }
          }
        },
        {
          signal: callSignal,
          maxRetries: Number.isFinite(retries) ? retries : this.maxRetries,
          sleep: this.sleep,
          // A failover plan with a model to switch to does not sit out a long
          // `Retry-After`: the other model answers sooner.
          giveUpAfterMs: params.failover?.hasCandidate?.(model, params.failoverTried)
            ? params.failover.maxWaitMs
            : undefined,
          giveUpOn: err => failoverReasonOf(err) !== null,
          onRetry: ({ attempt, err, delayMs }) => {
            callTelemetry?.retried(attempt + 1, err);
            logger.warn('Transient LLM error — retrying', {
              component: COMPONENT,
              llmRequestId,
              modelId: model.id,
              status: err?.status ?? 'network',
              errorCode: err?.code,
              attempt: attempt + 1,
              maxRetries: Number.isFinite(retries) ? retries : this.maxRetries,
              delayMs
            });
            this._ledger(runId, RUN_LOG_EVENTS.REQUEST_RETRY, {
              step,
              requestId: llmRequestId,
              attempt: ++failedAttempts,
              code: String(err?.code || 'NETWORK'),
              status: typeof err?.status === 'number' ? err.status : null,
              delayMs
            });
          }
        }
      );
    } catch (rawErr) {
      if (timer) clearTimeout(timer);
      const err = toLLMError(rawErr, errCtx());
      if (err.code !== LLM_ERROR_CODES.ABORTED && isTransientLlmError(rawErr)) {
        logger.error('LLM request failed after exhausting transient retries', {
          component: COMPONENT,
          llmRequestId,
          modelId: model.id,
          status: err.status ?? 'network',
          errorCode: err.code
        });
      }
      if (route) {
        // For the admin's error text: the server that failed, not the first of the list.
        Object.defineProperty(err, 'endpointUrl', { value: target.url, configurable: true });
        route.release();
      }
      longPlace?.release();
      this._recordError({ runId, step, err, callTelemetry });
      outputFilter?.close();
      recordUsage({ err, requestId: llmRequestId });
      throw err;
    }

    const accumulator = new ResultAccumulator(meta);
    // The output guardrails between the provider and the consumer: what is
    // shown is what passed them, and a refused answer ends with the admin's
    // message instead (the accumulator then holds only that message).
    let filterDone = !outputFilter;
    // While the output guardrails are on, tool-call deltas are held here and
    // released whole with the complete chunk, once their arguments passed:
    // a streamed `/v1` client would otherwise get them unchecked, and so would
    // a structured answer lifted from the `json` tool after this filter.
    const heldToolCalls = [];
    // Images of the answer no guardrail can read (`nonTextAnswers`): counted,
    // and held until the end when a guardrail may refuse an answer with them.
    const heldImages = [];
    const refuseAnswer = (notice, source = null) => {
      guardrailBlocked = true;
      filterDone = true;
      // What the model generated still counts: the provider's usage when the
      // refusing chunk carries it, otherwise an estimate from what it wrote.
      accumulator.withdrawnChars =
        outputFilter.answer.length +
        heldToolCalls.reduce((sum, call) => sum + (call.function?.arguments?.length || 0), 0);
      accumulator.content = '';
      accumulator.toolCalls.length = 0;
      accumulator.images.length = 0;
      heldToolCalls.length = 0;
      heldImages.length = 0;
      this._ledger(runId, RUN_LOG_EVENTS.GUARDRAIL_NOTICE, { step, ...notice });
      guardController.abort(GUARDRAIL_REASON);
      return normalizeChunk({
        content: [notice.message],
        complete: true,
        finishReason: 'guardrail',
        guardrail: notice,
        ...(source?.usage ? { usage: source.usage } : {})
      });
    };
    const filterChunk = chunk => {
      if (filterDone) return chunk;
      if (chunk.tool_calls.length) mergeToolCallDeltas(heldToolCalls, chunk.tool_calls);
      let images = Array.isArray(chunk.images) ? chunk.images : [];
      if (images.length) {
        outputFilter.addNonText(images.length);
        if (outputFilter.holdsNonText) {
          heldImages.push(...images);
          images = [];
        }
      }
      const pushed = outputFilter.push(chunk.content.join(''));
      let release = pushed.release;
      if (pushed.blocked) return refuseAnswer(pushed.blocked, chunk);
      let notice = null;
      let toolCalls = [];
      if (chunk.complete) {
        filterDone = true;
        // Tool calls only run once the turn is complete, so their whole
        // arguments are checked here, with the answer.
        const toolText = heldToolCalls
          .map(call => call.function?.arguments)
          .filter(args => typeof args === 'string' && args)
          .join('\n');
        const end = outputFilter.flush(toolText);
        if (end.blocked) return refuseAnswer(end.blocked, chunk);
        release += end.release;
        notice = end.notice;
        toolCalls = heldToolCalls.map(call => ({ ...call, function: { ...call.function } }));
        images = [...heldImages, ...images];
        heldImages.length = 0;
      }
      if (notice) this._ledger(runId, RUN_LOG_EVENTS.GUARDRAIL_NOTICE, { step, ...notice });
      return {
        ...chunk,
        content: release ? [release] : [],
        tool_calls: toolCalls,
        ...(Array.isArray(chunk.images) ? { images } : {}),
        ...(notice ? { guardrail: notice } : {})
      };
    };
    // Values back in place of the placeholders of a masked request (#4434),
    // before the output guardrails: they check what the person will read.
    // Text is held back only while a placeholder may still be open; tool
    // calls are held whole and released with the complete chunk. Tools always
    // get the values; `restore: false` keeps the placeholders in the text only.
    const unmasker = masking?.restore ? createUnmasker(masking.map) : null;
    let unmaskDone = !masking;
    const maskedToolCalls = [];
    const unmaskChunk = chunk => {
      if (unmaskDone) return chunk;
      if (chunk.tool_calls.length) mergeToolCallDeltas(maskedToolCalls, chunk.tool_calls);
      const content = chunk.content.join('');
      let text = unmasker ? unmasker.push(content) : content;
      let toolCalls = [];
      if (chunk.complete) {
        unmaskDone = true;
        if (unmasker) text += unmasker.flush();
        try {
          toolCalls = unmaskToolCalls(
            maskedToolCalls.map(call => ({ ...call, function: { ...call.function } })),
            masking.map
          );
        } catch (error) {
          // The tool would get placeholders instead of the values: refused.
          throw new LLMError(error.message, {
            code: LLM_ERROR_CODES.GUARDRAIL_BLOCKED,
            providerCode: error.code,
            modelId: model?.id,
            cause: error
          });
        }
      }
      return { ...chunk, content: text ? [text] : [], tool_calls: toolCalls };
    };
    // The chat says once, on the first chunk, that values went out as
    // placeholders: the provider answered, so the request was sent. Recorded
    // in the run log too, so a reattached chat says it.
    let maskNotice = masking ? masking.notice : null;
    const processChunk = chunk => {
      const shown = filterChunk(unmaskChunk(chunk));
      if (!maskNotice) return shown;
      const notice = { step, ...maskNotice };
      maskNotice = null;
      masking.onSent?.();
      this._ledger(runId, RUN_LOG_EVENTS.GUARDRAIL_NOTICE, notice);
      return shown.guardrail ? shown : { ...shown, guardrail: notice };
    };
    // A stream that ended without a `complete` chunk: release the held tail.
    const finishFilter = () => {
      if (filterDone && unmaskDone) return null;
      return processChunk(normalizeChunk({ content: [], complete: true }));
    };
    const client = this;
    // A stream that is stopped before anyone reads it never gets to the
    // `finally` below, and would hold its place at the server.
    const releaseUnread = () => {
      route?.release();
      longPlace?.release();
      Promise.resolve(answerStart?.chunks?.return()).catch(() => {});
    };
    const rawIterate = async function* () {
      callSignal?.removeEventListener('abort', releaseUnread);
      let failure = null;
      // A provider can pause a server-tool turn (`stop_reason: pause_turn`,
      // e.g. a long Anthropic web search). The turn is continued on a fresh
      // request that replays the paused assistant message verbatim; to the
      // consumer it stays one uninterrupted stream.
      let continuations = 0;
      let priorUsage = null;
      let currentResponse = response;
      let currentRequest = request;
      let currentMessages = wireMessages;
      try {
        for (;;) {
          let paused = null;
          if (effectiveStream) {
            const adapter = getAdapter(model.provider);
            const ctx = { model: target, chatId: llmRequestId, request: currentRequest };
            const chunks =
              answerStart?.chunks ??
              adapter.parseResponseStream(currentResponse, ctx)[Symbol.asyncIterator]();
            answerStart = null;
            // The first read is left to the whole-call deadline: a reasoning
            // model can be silent for a long time before its first token, and
            // that is not the same failure as a stream that stops mid-answer.
            let produced = false;
            try {
              for (;;) {
                const next = produced ? await raceStreamIdle(chunks.next()) : await chunks.next();
                if (next.done) break;
                produced = true;
                const raw = next.value;
                if (callSignal?.aborted) {
                  const abortErr = new Error('The operation was aborted');
                  abortErr.name = 'AbortError';
                  throw abortErr;
                }
                if (!raw) continue;
                const chunk = normalizeChunk(raw);
                if (chunk.error) {
                  throw streamErrorOf(chunk, model);
                }
                const pausedBlocks = pausedTurnContent(chunk);
                if (pausedBlocks && continuations < MAX_PAUSE_TURN_CONTINUATIONS) {
                  // The pause marker carries no content of its own; the
                  // continuation delivers the real end of the turn.
                  paused = pausedBlocks;
                  break;
                }
                if (pausedBlocks) {
                  logger.warn(
                    'pause_turn continuation limit reached — returning the partial turn',
                    {
                      component: COMPONENT,
                      llmRequestId,
                      modelId: model.id,
                      continuations
                    }
                  );
                }
                if (!firstChunkAt) firstChunkAt = Date.now();
                // Streamed calls only: time to the first output chunk (metric and span).
                callTelemetry?.firstChunk();
                const shown = processChunk(chunk);
                accumulator.push(shown);
                yield shown;
                if (shown.complete) break;
              }
            } finally {
              clearStreamIdle();
              // `for await` released the parser on break/throw; do it by hand
              // now that the iterator is driven by hand — but never await it.
              // The generator is suspended inside `reader.read()`, so `return()`
              // only settles once that read does, which on the very stall this
              // deadline exists for is never. Its own `finally` releases the
              // reader whenever the aborted body errors, and the outer
              // `finally` below clears the converter state either way.
              try {
                Promise.resolve(chunks.return?.()).catch(() => {});
              } catch {
                /* the parser is already finished */
              }
            }
          } else {
            const text = answerStart?.text ?? (await currentResponse.text());
            answerStart = null;
            const raw = await convertResponseToGeneric(text, model.provider, llmRequestId);
            const chunk = normalizeChunk({ ...raw, complete: true });
            if (chunk.error) {
              throw new LLMError(chunk.errorMessage || 'Error processing LLM response', {
                code: LLM_ERROR_CODES.PROVIDER_ERROR,
                providerCode: 'RESPONSE_PARSE_ERROR',
                provider: model.provider,
                modelId: model.id,
                details: chunk.errorMessage
              });
            }
            const pausedBlocks = pausedTurnContent(chunk);
            if (pausedBlocks && continuations < MAX_PAUSE_TURN_CONTINUATIONS) {
              // Everything produced before the pause is part of the answer;
              // only the completion marker is withheld.
              const { pausedAssistantContent: _paused, ...metadata } = chunk.metadata;
              const partial = normalizeChunk({
                ...chunk,
                metadata,
                complete: false,
                finishReason: null
              });
              if (!firstChunkAt) firstChunkAt = Date.now();
              const shown = processChunk(partial);
              accumulator.push(shown);
              yield shown;
              paused = guardrailBlocked ? null : pausedBlocks;
            } else {
              if (!firstChunkAt) firstChunkAt = Date.now();
              const shown = processChunk(chunk);
              accumulator.push(shown);
              yield shown;
            }
          }
          if (guardrailBlocked) break;
          if (!paused) {
            const tail = finishFilter();
            if (tail) {
              accumulator.push(tail);
              yield tail;
            }
            break;
          }

          continuations++;
          // Each continuation is its own billable request: add, never merge.
          priorUsage = addUsage(priorUsage, accumulator.usage);
          accumulator.usage = null;
          currentMessages = [
            ...currentMessages,
            {
              role: 'assistant',
              // What was shown has the values back: the provider gets placeholders.
              content: masking
                ? masking.map.replaceKnown(accumulator.content)
                : accumulator.content,
              providerContent: { provider: model.provider, blocks: paused }
            }
          ];
          logger.info('Provider paused the turn (pause_turn) — continuing on a new request', {
            component: COMPONENT,
            llmRequestId,
            runId,
            modelId: model.id,
            continuation: continuations
          });
          callTelemetry?.continued(continuations);
          client._ledger(runId, RUN_LOG_EVENTS.REQUEST_RETRY, {
            step,
            requestId: llmRequestId,
            attempt: continuations,
            code: 'PAUSE_TURN',
            status: null,
            delayMs: 0
          });
          try {
            clearStreamingState(model.provider, llmRequestId);
          } catch {
            /* providers without converter state */
          }
          currentRequest = await raceAbort(
            () =>
              client.createRequest(target, currentMessages, apiKey, adapterOptions, {
                signal: callSignal
              }),
            callSignal,
            () => abortError('Aborted while the continuation request was built')
          );
          const res = await inCallContext(callTelemetry, () =>
            client._connect(currentRequest, callSignal, target)
          );
          if (!res || res.ok === false || (typeof res.status === 'number' && res.status >= 400)) {
            throw await client._httpError(res, model, language, currentRequest, telemetry);
          }
          currentResponse = res;
        }
      } catch (rawErr) {
        failure = toLLMError(rawErr, errCtx());
        const reason = route && endpointFailureOf(failure, callSignal?.aborted);
        if (reason) route.failed(reason);
        throw failure;
      } finally {
        route?.release();
        longPlace?.release();
        outputFilter?.close();
        // Requests before a `pause_turn` reported their own usage: it counts
        // however the call ends, a failed or stopped continuation included.
        if (priorUsage) {
          accumulator.usage = addUsage(priorUsage, accumulator.usage);
          priorUsage = null;
        }
        if (timer) clearTimeout(timer);
        clearStreamIdle();
        try {
          clearStreamingState(model.provider, llmRequestId);
        } catch {
          /* providers without converter state */
        }
        // Provenance records of generated images (best effort, #3328).
        await accumulator.settleMedia();
        const toolCalls = accumulator.toolCalls.length;
        if (failure) {
          client._recordError({
            runId,
            step,
            err: failure,
            callTelemetry,
            usage: telemetryUsage(accumulator.usage)
          });
          // A call that failed or was stopped after the answer started still
          // used tokens: the provider's count when it sent one, an estimate
          // otherwise (most providers report usage only in the last chunk, so
          // stopping an answer must not keep it off the budget).
          const started = accumulator.usage || accumulator.chunkCount > 0;
          recordUsage({
            err: failure,
            usage: started ? accumulator.usage || estimateCallUsage(messages, accumulator) : null,
            requestId: llmRequestId,
            toolCalls
          });
        } else {
          const stopped = !accumulator.complete && callSignal?.aborted === true;
          // The deadline ran out while the consumer held a chunk, so no read
          // threw: a timeout all the same, not the user's stop. The reason
          // that aborted the signal first decides: a user stop stays a stop
          // even when a timer fires after it.
          const deadlineWon =
            callSignal?.reason === TIMEOUT_REASON || callSignal?.reason === STREAM_IDLE_REASON;
          const expired =
            gateExpired ||
            (stopped && deadlineWon
              ? toLLMError(callSignal.reason, {
                  ...errCtx(),
                  timedOut: callSignal.reason === TIMEOUT_REASON,
                  streamIdleTimedOut: callSignal.reason === STREAM_IDLE_REASON
                })
              : null);
          if (expired) {
            callTelemetry?.fail(expired, { usage: telemetryUsage(accumulator.usage) });
          } else {
            client._endCallTelemetry(callTelemetry, { model, accumulator, aborted: stopped });
          }
          // A consumer that stopped reading before the end (a stop button
          // that broke out of the loop) ended the call early.
          recordUsage({
            ...(expired ? { err: expired } : { aborted: stopped }),
            usage: accumulator.usage || estimateCallUsage(messages, accumulator),
            requestId: llmRequestId,
            toolCalls
          });
        }
      }
    };

    // A model check that may refuse the call stands between the answer and
    // its reader (#4435). Shown text can be taken back only in a chat in the
    // browser: everywhere else the check holds the answer.
    const canWithdraw =
      typeof params.canWithdraw === 'boolean'
        ? params.canWithdraw
        : turnCanWithdraw(guardrailCall.runId);
    const iterate = modelGated
      ? () =>
          gateStream(rawIterate(), {
            input: inputModelChecks,
            answer: answerModelChecks,
            canWithdraw,
            signal: callSignal,
            // A deadline that ends the wait is a timeout, as in the stream
            // itself; the caller's stop stays an abort.
            stoppedError: () => {
              const reason = callSignal?.reason;
              if (reason !== TIMEOUT_REASON && reason !== STREAM_IDLE_REASON) return null;
              gateExpired = toLLMError(reason, {
                ...errCtx(),
                timedOut: reason === TIMEOUT_REASON,
                streamIdleTimedOut: reason === STREAM_IDLE_REASON
              });
              return gateExpired;
            },
            refused: () => guardrailBlocked,
            answerText: () => ({
              answer: accumulator.content,
              toolText: accumulator.toolCalls
                .map(call => call.function?.arguments)
                .filter(args => typeof args === 'string' && args)
                .join('\n')
            }),
            refuse: (notice, { withdrawn }) => {
              guardrailBlocked = true;
              accumulator.withdrawnChars =
                accumulator.content.length +
                accumulator.toolCalls.reduce(
                  (sum, call) => sum + (call.function?.arguments?.length || 0),
                  0
                );
              accumulator.content = '';
              accumulator.thinking.length = 0;
              accumulator.toolCalls.length = 0;
              // Pictures and sources of the refused answer must not be stored with it.
              accumulator.images.length = 0;
              accumulator.groundingMetadata = null;
              accumulator.thoughtSignatures.length = 0;
              delete accumulator.extras.sources;
              delete accumulator.extras.providerContent;
              // The reader saw part of the answer: it is taken back.
              const shown = { ...notice, ...(withdrawn ? { withdrawn: true } : {}) };
              this._ledger(runId, RUN_LOG_EVENTS.GUARDRAIL_NOTICE, { step, ...shown });
              guardController.abort(GUARDRAIL_REASON);
              const chunk = normalizeChunk({
                content: [notice.message],
                complete: true,
                finishReason: 'guardrail',
                guardrail: shown
              });
              accumulator.push(chunk);
              return chunk;
            },
            warn: notice => {
              this._ledger(runId, RUN_LOG_EVENTS.GUARDRAIL_NOTICE, { step, ...notice });
              return normalizeChunk({ content: [], guardrail: notice });
            },
            onWait: (stage, timing, seconds) =>
              recordGuardrailModelCheckWait({ stage, timing, seconds })
          })
      : rawIterate;
    const llmStream = new LLMStream({ meta, iterate, accumulator });
    // A stream nobody iterates never reaches the `finally` above, and its span
    // would stay open forever. When it is collected, end the span as abandoned.
    if (callTelemetry) abandonedStreams.register(llmStream, callTelemetry, callTelemetry);
    if (route) abandonedPlaces.register(llmStream, route);
    if (longPlace) abandonedPlaces.register(llmStream, longPlace);
    if (route || longPlace) {
      if (callSignal?.aborted) releaseUnread();
      else callSignal?.addEventListener('abort', releaseUnread, { once: true });
    }
    return llmStream;
  }

  /**
   * Drain a stream (or any async iterable of chunks) into a CompletionResult.
   * @param {LLMStream|AsyncIterable} stream
   * @param {{onChunk?: (chunk) => void|Promise<void>}} [opts]
   * @returns {Promise<Object>} CompletionResult
   */
  async collect(stream, { onChunk } = {}) {
    if (stream instanceof LLMStream) {
      for await (const chunk of stream) {
        if (onChunk) await onChunk(chunk);
      }
      return stream.result();
    }
    const acc = new ResultAccumulator({});
    for await (const raw of stream) {
      const chunk = normalizeChunk(raw);
      acc.push(chunk);
      if (onChunk) await onChunk(chunk);
    }
    return acc.snapshot();
  }

  /**
   * Single-shot convenience: execute + collect. When no `telemetry.runId` is
   * given, the call is recorded as its own small run in the ledger (kind
   * `telemetry.kind || 'utility'`) so every model call is attributable.
   *
   * @param {Object} params - see execute(); plus `telemetry.kind`, `telemetry.user`,
   *   `telemetry.refs`, `telemetry.autoRun` (false disables the envelope),
   *   `telemetry.confidential` (nothing of the request or of a refusal goes to disk or the log)
   * @returns {Promise<Object>} CompletionResult
   */
  async complete(params) {
    const telemetry = params.telemetry || {};
    const run = await this.openRun(params);
    try {
      const stream = await this.execute({
        ...params,
        telemetry: { ...telemetry, runId: run.runId }
      });
      const result = await this.collect(stream, { onChunk: params.onChunk });
      run.finish(result);
      return result;
    } catch (err) {
      run.fail(err, params.model);
      throw err;
    }
  }

  /**
   * Open the ledger envelope for a call that has no run of its own yet. When
   * `telemetry.runId` is already set (the call belongs to a loop/workflow run)
   * this is a no-op handle. Returns `{ runId, finish(result), fail(err) }`;
   * `finish` records the assistant message and closes the run, `fail` closes it
   * with the error. Both are safe to call once and never throw.
   *
   * @param {Object} params - the execute()/complete() params
   * @returns {Promise<{runId: string|null, owned: boolean, finish: Function, fail: Function}>}
   */
  async openRun(params) {
    const telemetry = params.telemetry || {};
    const startedAt = Date.now();
    let runId = telemetry.runId || null;
    let owned = false;
    if (!runId && telemetry.autoRun !== false) {
      try {
        const started = await this.runLog.startRun({
          kind: telemetry.kind || 'utility',
          user: telemetry.user || null,
          parentRunId: telemetry.parentRunId,
          trigger: telemetry.trigger || { type: 'system', source: telemetry.purpose || 'llm' },
          refs: telemetry.refs || {},
          model: params.model?.id || params.modelId,
          language: params.language
        });
        runId = started.runId;
        owned = true;
      } catch (err) {
        logger.warn('Could not open ledger run for LLM call', {
          component: COMPONENT,
          error: err.message
        });
      }
    }
    let closed = false;
    const finish = result => {
      if (!owned || closed) return;
      closed = true;
      try {
        this._ledger(runId, RUN_LOG_EVENTS.MESSAGE_ASSISTANT, {
          step: 0,
          requestId: result.requestId,
          content: result.content,
          toolCalls: result.toolCalls.map(c => ({
            id: c.id || `${c.index}`,
            index: c.index,
            type: c.type || 'function',
            name: c.function?.name || '',
            arguments: c.function?.arguments || '',
            metadata: c.metadata
          })),
          thinkingChars: result.thinking.reduce(
            (n, t) => n + (typeof t === 'string' ? t.length : String(t?.content || '').length),
            0
          ),
          usage: result.usage || undefined,
          finishReason: result.finishReason,
          hasImages: result.images.length > 0
        });
        this.runLog.endRun(runId, {
          status: 'completed',
          finishReason: result.finishReason,
          usage: result.usage || undefined,
          durationMs: Date.now() - startedAt
        });
      } catch {
        /* best effort */
      }
    };
    const fail = (err, model) => {
      if (!owned || closed) return;
      closed = true;
      const llmErr = toLLMError(err, { model });
      try {
        this.runLog.endRun(runId, {
          status: llmErr.code === LLM_ERROR_CODES.ABORTED ? 'aborted' : 'error',
          durationMs: Date.now() - startedAt,
          error: { code: llmErr.code, message: llmErr.message, providerCode: llmErr.providerCode }
        });
      } catch {
        /* best effort */
      }
    };
    return { runId, owned, finish, fail };
  }

  // ── Internals ──────────────────────────────────────────────────────────

  /** Build an LLMError for a non-2xx provider response (with diagnostics). */
  /**
   * The connection ceiling that applies to one attempt, or 0 for none.
   * @param {object} model - resolved model config
   * @returns {number} milliseconds; 0 disables the ceiling
   */
  _connectTimeoutMsFor(model) {
    return resolveTimeoutMs(
      model,
      this._connectTimeoutMsOpt,
      'connectTimeoutMs',
      config.LLM_CONNECT_TIMEOUT_MS ?? DEFAULT_CONNECT_TIMEOUT_MS
    );
  }

  /**
   * The idle ceiling between two chunks of an already-producing stream, or 0
   * for none.
   * @param {object} model - resolved model config
   * @returns {number} milliseconds; 0 disables the ceiling
   */
  _streamIdleTimeoutMsFor(model) {
    return resolveTimeoutMs(
      model,
      this._streamIdleTimeoutMsOpt,
      'streamIdleTimeoutMs',
      config.LLM_STREAM_IDLE_TIMEOUT_MS ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS
    );
  }

  /**
   * One transport attempt: the per-model throttle slot on the outside, the
   * connect ceiling on the inside.
   *
   * The order matters. Every attempt queues behind the model's own
   * `concurrency` (or the platform's `requestConcurrency`, 25 by default), and
   * queued time is not network time: arming the ceiling before the slot was
   * granted reported the sixth request of a batch as an unreachable endpoint
   * while the first five were still generating. So the timer starts once the
   * request is actually about to be sent, and the queue wait is left to the
   * whole-call deadline.
   *
   * Inside the slot the timer runs until the transport reports a connected
   * socket (`ctx.onConnected`), so it bounds DNS + TCP + TLS and leaves the
   * wait for headers and the streamed body to the whole-call deadline. (It
   * also stops when the response headers arrive, which is the bound for a
   * transport that never reports the connection.) On expiry the attempt's own
   * signal is aborted so the socket is not left dangling, and the failure is
   * reported as a timeout with providerCode CONNECT_TIMEOUT, which the retry
   * budget does not retry: a host that ignored the SYN for the whole ceiling
   * will not answer the next attempt either.
   *
   * @param {{url: string}} request - built provider request
   * @param {AbortSignal|undefined} callSignal - whole-call signal
   * @param {object} model - resolved model config
   * @returns {Promise<Response>}
   */
  async _connect(request, callSignal, model) {
    const ms = this._connectTimeoutMsFor(model);
    return throttledRun(endpointThrottleId(model), () => {
      if (!Number.isFinite(ms) || ms <= 0) {
        return this.transport(request, { signal: callSignal, model });
      }
      return this._connectWithin(ms, request, callSignal, model);
    });
  }

  /**
   * Read a response up to the start of its answer, so a call whose endpoint
   * dies before the first token can still move to another one. Nothing read
   * here is lost: `chunks` hands it out again before it reads on.
   *
   * @private
   * @returns {Promise<{chunks: AsyncIterator}|{text: string}>}
   */
  async _readAnswerStart(response, { model, request, llmRequestId, stream, raceStreamIdle }) {
    if (!stream) return { text: await response.text() };
    const source = getAdapter(model.provider)
      .parseResponseStream(response, { model, chatId: llmRequestId, request })
      [Symbol.asyncIterator]();
    const read = [];
    try {
      for (;;) {
        // As in the stream itself, only a pause after the first chunk is timed.
        const next = await (read.length ? raceStreamIdle(source.next()) : source.next());
        if (!next.done && next.value?.error) {
          // A server in trouble says so in the stream too, after an HTTP 200.
          const err = streamErrorOf(normalizeChunk(next.value), model, next.value.errorStatus);
          if (endpointFailureOf(err)) throw err;
        }
        read.push(next);
        if (next.done || isAnswerStart(next.value)) break;
      }
    } catch (err) {
      // Not awaited: a read that is still pending ends with the attempt's signal.
      Promise.resolve(source.return?.()).catch(() => {});
      try {
        clearStreamingState(model.provider, llmRequestId);
      } catch {
        /* providers without converter state */
      }
      throw err;
    }
    return {
      chunks: {
        next: () => (read.length ? Promise.resolve(read.shift()) : source.next()),
        return: () => source.return?.()
      }
    };
  }

  /** `_connect`'s timed inner half; runs inside the throttle slot. */
  async _connectWithin(ms, request, callSignal, model) {
    const attempt = new AbortController();
    const signal = callSignal ? AbortSignal.any([callSignal, attempt.signal]) : attempt.signal;

    let timer = null;
    let expired = false;
    const onConnected = () => {
      if (timer && !expired) clearTimeout(timer);
      timer = null;
    };
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          expired = true;
          attempt.abort(CONNECT_TIMEOUT_REASON);
        }, ms);
        this.transport(request, { signal, model, onConnected }).then(resolve, reject);
      });
    } catch (err) {
      if (expired && !callSignal?.aborted) {
        // The endpoint goes to the log, not to the message: the message
        // travels to API clients (the inference API puts it in its error
        // envelope) and an internal provider URL is not theirs to see.
        logger.warn('Provider connection not established within the connect ceiling', {
          component: COMPONENT,
          provider: model.provider,
          modelId: model.id,
          connectTimeoutMs: ms,
          url: redactUrlSecrets(request.url)
        });
        throw new LLMError(
          `Could not connect to provider ${model.provider} within ${ms} ms — ` +
            `endpoint unreachable. Raise llm.connectTimeoutMs in platform.json, or ` +
            `connectTimeoutMs on model ${model.id} or its provider, if this endpoint is ` +
            `reachable but slow to accept connections.`,
          {
            code: LLM_ERROR_CODES.TIMEOUT,
            providerCode: 'CONNECT_TIMEOUT',
            provider: model.provider,
            modelId: model.id,
            cause: err
          }
        );
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Give the provider's adapter one chance to repair a request the provider
   * refused (`adapter.reviseRequestAfterError(response, request)`), for
   * refusals that name their own fix — the iAssistant's 409 says which message
   * the conversation now ends with. The adapter revises `request` in place and
   * answers true to have it sent again; it must answer false for a request it
   * has already revised, so this can never loop.
   *
   * @returns {Promise<boolean>} true when the revised request should be sent
   */
  async _reviseAfterError(response, request, model) {
    let adapter;
    try {
      adapter = getAdapter(model.provider);
    } catch {
      return false;
    }
    if (typeof adapter?.reviseRequestAfterError !== 'function') return false;
    try {
      return (await adapter.reviseRequestAfterError(response, request)) === true;
    } catch (err) {
      logger.warn('Adapter could not revise a refused request', {
        component: COMPONENT,
        provider: model.provider,
        error: err?.message
      });
      return false;
    }
  }

  /**
   * The error of a refused request. A `confidential` call leaves neither its body on disk nor
   * the provider's words in the log: providers repeat parts of the request in them.
   */
  async _httpError(response, model, language, request, { confidential = false } = {}) {
    if (!response) {
      return new LLMError('No response from model provider', {
        code: LLM_ERROR_CODES.NETWORK,
        providerCode: 'NO_RESPONSE',
        provider: model.provider,
        modelId: model.id
      });
    }
    const status = typeof response.status === 'number' ? response.status : 500;
    let info;
    try {
      info = await this.errorHandler.createEnhancedLLMApiError(response, model, language);
    } catch (err) {
      info = {
        message: `LLM API request failed with status ${status}`,
        code: String(status),
        httpStatus: status,
        details: err?.message || null
      };
    }
    const retryAfterMs = parseRetryAfterMs(
      typeof response.headers?.get === 'function' ? response.headers.get('retry-after') : null
    );
    const transient = isTransientHttpStatus(status);
    let dumpPath = null;
    let requestShape = null;
    if (!transient && status >= 400 && status < 500) {
      requestShape = summarizeRequestShape(request?.body || {});
      if (!this.debugDumps || confidential) dumpPath = 'disabled';
      else
        try {
          dumpPath = await dumpRequest(request, model, 'failures', {
            response: { status, body: info.details }
          });
        } catch (dumpErr) {
          dumpPath = `dump-failed: ${dumpErr.message}`;
        }
    }
    if (!transient) {
      logger.error('LLM request failed', {
        component: COMPONENT,
        modelId: model.id,
        provider: model.provider,
        status,
        errorCode: info.code,
        errorMessage: confidential ? undefined : info.message,
        errorDetails: confidential ? undefined : shortDetails(info.details),
        requestShape,
        dumpPath
      });
    }
    const code =
      info.isContextWindowError || looksLikeOverflow(info.details)
        ? LLM_ERROR_CODES.CONTEXT_WINDOW_EXCEEDED
        : mapProviderCode(info.code, status);
    return new LLMError(info.message, {
      code,
      providerCode: info.code,
      status,
      provider: model.provider,
      modelId: model.id,
      retryAfterMs,
      details: info.details
    });
  }

  _ledger(runId, type, data) {
    if (!runId) return;
    try {
      this.runLog.append(runId, type, data);
    } catch (err) {
      logger.warn('RunLog append failed', {
        component: COMPONENT,
        runId,
        type,
        error: err.message
      });
    }
  }

  _recordRequestHeader({
    runId,
    step,
    requestId,
    model,
    request,
    messages,
    adapterOptions,
    telemetry,
    language
  }) {
    if (!runId) return;
    // Nothing to hash or validate when neither persistence nor a subscriber
    // would see the event (the default install has the ledger off).
    if (typeof this.runLog.isRecording === 'function' && !this.runLog.isRecording(runId)) return;
    const messagesHash = hashPayload(messages);
    // The hash a resume after a restart checks the rebuilt transcript against
    // (`services/run/jobs/resume.js`): the ledger copy leaves `fileData` out,
    // so `messagesHash` cannot be rebuilt for a transcript that carried it.
    // Recorded only then; otherwise it is `messagesHash`.
    const contentHash = messages.some(carriesFileData)
      ? hashPayload(messages.map(withoutFileData))
      : null;
    const previous = this._lastMessagesHash.get(runId) || null;
    // A tool loop grows the context by appending: when the previous messages
    // are a prefix of the new ones only the delta is recorded (`append`);
    // reconstruction replays the deltas. Compaction or a rewritten history is
    // a `change` and records the whole array again.
    let reason;
    let messagesDelta;
    if (!previous) reason = 'initial';
    else if (previous.hash === messagesHash) reason = 'same';
    else if (
      messages.length > previous.count &&
      hashPayload(messages.slice(0, previous.count)) === previous.hash
    ) {
      reason = 'append';
      messagesDelta = messages.slice(previous.count);
    } else reason = 'change';
    // Re-insert to keep Map order as LRU order; evict the oldest past the cap so
    // a long-lived process does not keep one hash per run it ever served.
    this._lastMessagesHash.delete(runId);
    this._lastMessagesHash.set(runId, { hash: messagesHash, count: messages.length });
    while (this._lastMessagesHash.size > MAX_TRACKED_RUN_HASHES) {
      this._lastMessagesHash.delete(this._lastMessagesHash.keys().next().value);
    }
    // The structured-output schema follows the same change-based dedupe as the
    // messages: recorded in full the first time and whenever it changes, so a
    // schema-constrained request stays reconstructable from the ledger.
    const responseSchema = adapterOptions.responseSchema || null;
    const responseSchemaHash = responseSchema ? hashPayload(responseSchema) : null;
    const schemaChanged = responseSchemaHash !== (this._lastSchemaHash.get(runId) ?? null);
    this._lastSchemaHash.delete(runId);
    this._lastSchemaHash.set(runId, responseSchemaHash);
    while (this._lastSchemaHash.size > MAX_TRACKED_RUN_HASHES) {
      this._lastSchemaHash.delete(this._lastSchemaHash.keys().next().value);
    }
    const tools = Array.isArray(adapterOptions.tools) ? adapterOptions.tools : null;
    // Tool schemas follow their own change-based dedupe: a caller that repeats
    // identical messages with a different tool set still records the schemas
    // the model saw, so the request stays reconstructable from the ledger.
    const toolSchemasHash = tools ? hashPayload(tools) : null;
    const toolsChanged = toolSchemasHash !== (this._lastToolsHash.get(runId) ?? null);
    this._lastToolsHash.delete(runId);
    this._lastToolsHash.set(runId, toolSchemasHash);
    while (this._lastToolsHash.size > MAX_TRACKED_RUN_HASHES) {
      this._lastToolsHash.delete(this._lastToolsHash.keys().next().value);
    }
    // The request-shaping model fields and adapter options are snapshotted
    // (secrets stripped) so the request can be rebuilt from the ledger even
    // after the model catalog changed; recorded in full when they change.
    const modelSnapshot = snapshotModel(model);
    const optionsSnapshot = snapshotOptions(adapterOptions, {
      principalId: this.runLog.getRunMeta(runId)?.principalId ?? null
    });
    const configHash = hashPayload({ modelSnapshot, optionsSnapshot });
    const configChanged = configHash !== (this._lastConfigHash.get(runId) ?? null);
    this._lastConfigHash.delete(runId);
    this._lastConfigHash.set(runId, configHash);
    while (this._lastConfigHash.size > MAX_TRACKED_RUN_HASHES) {
      this._lastConfigHash.delete(this._lastConfigHash.keys().next().value);
    }
    const callConfig = {
      maxTokens: Number.isInteger(adapterOptions.maxTokens) ? adapterOptions.maxTokens : undefined,
      responseFormat: adapterOptions.responseFormat ?? null,
      responseSchemaHash,
      ...(responseSchema && schemaChanged ? { responseSchema } : {}),
      thinking: pickThinking(adapterOptions),
      nativeWebSearch: adapterOptions.nativeWebSearch ?? null,
      toolChoice: adapterOptions.toolChoice,
      stream: adapterOptions.stream !== false
    };
    this._ledger(runId, RUN_LOG_EVENTS.REQUEST_HEADER, {
      step,
      segment: telemetry.segment,
      purpose: telemetry.purpose,
      requestId,
      model: model.id,
      provider: model.provider,
      modelId: model.modelId,
      ...(model.endpoint ? { endpoint: describeEndpoint(model) } : {}),
      requestHash: hashPayload(request.body ?? {}),
      messagesHash,
      ...(contentHash ? { contentHash } : {}),
      messageCount: messages.length,
      reason,
      ...(reason === 'initial' || reason === 'change'
        ? { messages: ledgerMessages(messages) }
        : {}),
      ...(reason === 'append' ? { messagesDelta: ledgerMessages(messagesDelta) } : {}),
      toolSchemasHash,
      ...(tools && (reason === 'initial' || toolsChanged) ? { toolSchemas: tools } : {}),
      toolExecution: telemetry.toolExecution || (tools ? 'caller' : 'none'),
      callConfig,
      configHash,
      ...(reason === 'initial' || configChanged ? { modelSnapshot, optionsSnapshot } : {}),
      language
    });
  }

  /**
   * Write a failed model call to the run's ledger and end its span. The
   * ledger keeps a safe sentence ({@link ledgerErrorMessage}), never the raw
   * failure text, because the ledger is replayed to the run's owner
   * (`GET /api/runs/:runId/events`); the raw text goes to the server log.
   * `usage` is what the provider reported before the failure, for the token
   * metrics.
   * @private
   */
  _recordError({ runId, step, err, callTelemetry, usage = null }) {
    if (runId && err && typeof err === 'object') ledgeredErrors.set(err, runId);
    if (runId && err?.code !== LLM_ERROR_CODES.ABORTED) {
      logger.warn('Model call failed', {
        component: COMPONENT,
        runId,
        step,
        modelId: err?.modelId,
        errorCode: err?.code,
        providerCode: err?.providerCode ?? null,
        status: err?.status ?? null,
        error: err?.message,
        details: typeof err?.details === 'string' ? err.details.slice(0, 2000) : undefined
      });
    }
    this._ledger(runId, RUN_LOG_EVENTS.ERROR, {
      step,
      code: err.code,
      message: ledgerErrorMessage(err),
      providerCode: err.providerCode ?? null,
      status: err.status ?? null,
      recoverable: err.retryable === true || err.code === LLM_ERROR_CODES.CONTEXT_WINDOW_EXCEEDED
    });
    // A stop is not a failure: the call telemetry records it as aborted.
    callTelemetry?.fail(err, { usage });
  }

  /**
   * Start the telemetry of one model call: the GenAI span (when spans are on)
   * and the GenAI metrics (whenever metrics are on). Null when telemetry is not
   * initialised.
   * @private
   */
  _beginCallTelemetry({ model, messages, request, telemetry, effectiveStream, startedAt }) {
    try {
      const instrumentation = this.getInstrumentation();
      if (!instrumentation) return null;
      let runMeta = null;
      try {
        runMeta = telemetry.runId ? this.runLog?.getRunMeta?.(telemetry.runId) || null : null;
      } catch {
        runMeta = null;
      }
      const call = instrumentation.startCall({
        operation: resolveOperation(model.provider),
        surface: resolveSurface(telemetry, runMeta),
        model,
        provider: resolveProviderName(model.provider),
        appId: telemetry.appId,
        userId: telemetry.userId,
        conversationId: telemetry.chatId || telemetry.runId,
        messageCount: messages.length,
        isFollowUp: messages.length > 2,
        startedAt,
        // The run the call belongs to, when it runs on the run service.
        run: currentRunScope()
      });
      call.recordRequest(messages, {
        temperature:
          request.body?.temperature ??
          request.body?.generationConfig?.temperature ??
          request.body?.inferenceConfig?.temperature,
        maxTokens:
          request.body?.max_tokens ||
          request.body?.max_output_tokens ||
          request.body?.generationConfig?.maxOutputTokens,
        topP:
          request.body?.top_p ??
          request.body?.generationConfig?.topP ??
          request.body?.inferenceConfig?.topP,
        topK: request.body?.top_k ?? request.body?.generationConfig?.topK,
        stream: effectiveStream
      });
      return call;
    } catch {
      return null;
    }
  }

  /**
   * End a call's telemetry after it completed.
   * @private
   */
  _endCallTelemetry(callTelemetry, { model, accumulator, aborted = false }) {
    if (!callTelemetry) return;
    try {
      const usage = telemetryUsage(accumulator.usage) ?? undefined;
      callTelemetry.succeed({
        // A user stop after the answer started: tokens count, the call is not
        // an error and its duration says nothing about latency.
        aborted,
        usage,
        finishReasons: accumulator.finishReason ? [accumulator.finishReason] : undefined,
        responseModel: model.modelId,
        // Captured only when an admin turned completion capture on.
        outputText: accumulator.content,
        toolCalls: accumulator.toolCalls
      });
    } catch {
      /* telemetry must never break a call */
    }
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────

/**
 * A call's usage (`promptTokens`, `completionTokens`, …) in the field names
 * of the call telemetry (`inputTokens`, `outputTokens`, …).
 * @param {Object|null} usage
 * @returns {Object|null}
 */
function telemetryUsage(usage) {
  if (!usage) return null;
  return {
    inputTokens: usage.promptTokens,
    outputTokens: usage.completionTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    reasoningTokens: usage.reasoningTokens
  };
}

/**
 * Run `fn` with a call's LLM span active, or just run it without telemetry.
 * @template T
 * @param {import('../../telemetry/GenAIInstrumentation.js').LLMCallTelemetry|null} callTelemetry
 * @param {() => T} fn
 * @returns {T}
 */
function inCallContext(callTelemetry, fn) {
  return callTelemetry ? callTelemetry.span.run(fn) : fn();
}

/** Ends the span of a stream that was dropped without being iterated (see execute()). */
const abandonedStreams = new FinalizationRegistry(callTelemetry => callTelemetry.abandon());

/** Gives back the places such a stream holds at its server. */
const abandonedPlaces = new FinalizationRegistry(place => place.release());

/** The quota service, loaded on first use (it reads config this module must not import early). */
let quotaModule = null;
async function loadQuota() {
  if (!quotaModule) quotaModule = await import('../quota/quotaService.js');
  return quotaModule;
}

const defaultQuota = {
  async assert(user, model) {
    const { assertWithinQuota } = await loadQuota();
    await assertWithinQuota(user, model);
  }
};

/** The usage recorder, loaded on first use (it reads config). */
let usageModule = null;
const defaultUsage = {
  record(call) {
    if (!usageModule) usageModule = import('../usage/usageRecorder.js');
    usageModule.then(({ recordLlmCall }) => recordLlmCall(call)).catch(() => {});
  }
};

/**
 * Usage of a call whose provider reported none: an estimate from the text
 * sent and received (about four characters a token).
 */
function estimateCallUsage(messages, accumulator) {
  let chars = 0;
  for (const message of messages || []) {
    const content = message?.content;
    if (typeof content === 'string') chars += content.length;
    else if (Array.isArray(content)) {
      for (const part of content) if (typeof part?.text === 'string') chars += part.text.length;
    }
  }
  const promptTokens = Math.ceil(chars / 4);
  // A withdrawn answer holds only the guardrail's message: count what the
  // model wrote before it was withdrawn.
  const completionChars = Math.max(
    accumulator?.content?.length || 0,
    accumulator?.withdrawnChars || 0
  );
  const completionTokens = Math.ceil(completionChars / 4);
  return { promptTokens, completionTokens, source: 'estimate' };
}

/**
 * The real transport: proxy/SSL-aware fetch, nothing else. Per-model
 * throttling deliberately lives one level up, in `_connect`, so that queue
 * time stays outside the connect ceiling; `onConnected` stops that ceiling
 * once the socket is connected.
 */
function defaultTransport(request, { signal, onConnected }) {
  return httpFetch(request.url, {
    method: request.method || 'POST',
    headers: request.headers,
    body: request.body !== undefined ? JSON.stringify(request.body) : undefined,
    signal,
    onConnect: onConnected,
    dependency: 'llm'
  });
}

/**
 * Prepare the options handed to the adapter: drop undefined values, pin
 * `stream`, and default the output cap to the model's own `maxOutputTokens`
 * (the adapters' hard-coded 1024/2048 fallbacks only apply when the model
 * config declares no cap either).
 */
function buildAdapterOptions(options, model, stream) {
  const out = {};
  for (const [key, value] of Object.entries(options || {})) {
    if (value !== undefined) out[key] = value;
  }
  delete out.signal;
  delete out.telemetry;
  out.stream = stream;
  if (
    out.maxTokens === undefined &&
    Number.isInteger(model.maxOutputTokens) &&
    model.maxOutputTokens > 0
  ) {
    out.maxTokens = model.maxOutputTokens;
  }
  return out;
}

/**
 * Keys that may carry a secret: API keys, passwords, credentials, bearer /
 * access / refresh tokens, raw header maps. Deliberately not "anything with
 * `token` in it" — `maxTokens`, `maxOutputTokens` and `tokenLimit` shape the
 * request and must stay in the snapshot.
 */
const SECRET_KEY_PATTERN =
  /(api[-_]?key|apikey|secret|password|passwd|credential|authorization|bearer|token$|^key$|^headers$)/i;

function isPlainValue(value) {
  return value !== undefined && typeof value !== 'function';
}

/** Recorded in place of the acting user when the run has no principal on record. */
const REDACTED_USER_ID = '[redacted]';
/** Bounds the recursive redaction; option objects are shallow, this only guards pathological input. */
const SNAPSHOT_MAX_DEPTH = 8;

/**
 * Copy a value for the ledger with every secret-like key dropped at any depth
 * (a nested header map, a credential inside an integration config).
 */
function redactDeep(value, depth = 0) {
  if (Array.isArray(value)) {
    return depth >= SNAPSHOT_MAX_DEPTH ? [] : value.map(v => redactDeep(v, depth + 1));
  }
  if (value && typeof value === 'object') {
    if (depth >= SNAPSHOT_MAX_DEPTH) return {};
    const out = {};
    for (const [key, v] of Object.entries(value)) {
      if (!isPlainValue(v) || SECRET_KEY_PATTERN.test(key)) continue;
      out[key] = redactDeep(v, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * The request-shaping fields of a model config, without secrets or localized
 * display blobs. Reconstruction rebuilds the request from this snapshot, not
 * from the current (mutable) catalog.
 */
export function snapshotModel(model) {
  const out = {};
  for (const [key, value] of Object.entries(model || {})) {
    if (!isPlainValue(value) || SECRET_KEY_PATTERN.test(key)) continue;
    if (key === 'name' || key === 'description') continue;
    out[key] = redactDeep(value);
  }
  return out;
}

/**
 * The adapter options as the adapter saw them, minus the parts recorded
 * separately (tools, responseSchema) and anything secret-like.
 */
export function snapshotOptions(adapterOptions, { principalId = null } = {}) {
  const out = {};
  for (const [key, value] of Object.entries(adapterOptions || {})) {
    if (!isPlainValue(value) || SECRET_KEY_PATTERN.test(key)) continue;
    if (key === 'tools' || key === 'responseSchema' || key === 'signal' || key === 'telemetry')
      continue;
    if (key === 'user') {
      // The acting user reaches adapters for authentication only, never the
      // request body: the ledger keeps the run's principal (in its identity
      // mode) and nothing else about the person.
      if (value) out.user = { id: principalId || REDACTED_USER_ID };
      continue;
    }
    out[key] = redactDeep(value);
  }
  return out;
}

function pickThinking(options) {
  const keys = ['thinkingEnabled', 'thinkingLevel', 'thinkingThoughts'];
  const out = {};
  let any = false;
  for (const k of keys) {
    if (options[k] !== undefined) {
      out[k] = options[k];
      any = true;
    }
  }
  return any ? out : null;
}

export { isTransientHttpStatus, isTransientLlmError, parseRetryAfterMs } from './llmRetry.js';
export { normalizeUsage, mergeUsage, addUsage, usageToBudget, usageToOpenAI } from './llmUsage.js';
export {
  mergeToolCallDelta,
  mergeToolCallDeltas,
  parseToolCallArguments
} from './toolCallMerge.js';
export { extractJson } from './extractJson.js';
export { LLMError, LLM_ERROR_CODES, isLLMError, isAbortError } from './contracts/errors.js';

const llmClient = new LLMClient();
export default llmClient;
