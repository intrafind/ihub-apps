// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin tool hooks (intrafind/ihub-apps#3195): an HTTP call to a company
 * policy service before a model's tool call runs (`preTool`) or after it
 * returned (`postTool`).
 *
 * Configured in `platform.json` → `toolApproval.hooks`:
 *
 * ```json
 * { "id": "dlp", "event": "postTool", "match": "mcp:**", "url": "https://policy.example/hook",
 *   "timeoutMs": 3000, "failMode": "closed", "credentialRef": "policy-hmac" }
 * ```
 *
 * The request is a JSON `POST` sent through `httpFetch()` (SSL whitelist,
 * proxy). With a `credentialRef`, its secret signs the request:
 * `X-iHub-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<body>">`, with
 * the timestamp (Unix seconds) in `X-iHub-Timestamp`.
 *
 * - `preTool` answers `{ "decision": "allow" | "deny" | "ask", "reason"?: "…" }`.
 *   Hooks are called in order; the first `deny` ends it, an `ask` makes a
 *   person approve the call. `allow` only means "no objection": the approval
 *   modes still apply.
 * - `postTool` answers `{}` to leave the result, or `{ "result": … }` to
 *   replace what the model gets.
 *
 * A hook that fails, answers with an error status or something that is not
 * one of the above, or does not answer within `timeoutMs`, follows its
 * `failMode`: `closed` (the default) refuses the call, or withholds the
 * result; `open` goes on as if the hook had not been called.
 *
 * @module services/tools/toolHooks
 */
import crypto from 'node:crypto';
import { httpFetch } from '../../utils/httpConfig.js';
import credentialService from '../CredentialService.js';
import logger from '../../utils/logger.js';
import { isAbortError } from '../loop/contracts/errors.js';
import { startSpan, SpanKind } from '../../telemetry/spans.js';
import { recordToolPolicyDecision } from '../../telemetry/metrics.js';
import {
  DEFAULT_TOOL_HOOK_TIMEOUT_MS,
  MAX_TOOL_HOOK_TIMEOUT_MS,
  TOOL_HOOK_DECISIONS,
  isSecureHookUrl,
  toolPatternMatches
} from '../../../shared/toolRules.js';

const COMPONENT = 'ToolHooks';

/** Most characters of a result a `postTool` hook is sent. */
export const MAX_HOOK_RESULT_CHARS = 64 * 1024;

/** Largest answer a hook may send (bytes). */
const MAX_HOOK_RESPONSE_BYTES = 1024 * 1024;

/**
 * The enabled hooks of an event whose `match` names the tool.
 *
 * @param {Object|null} platform
 * @param {'preTool'|'postTool'} event
 * @param {string} ruleId
 * @returns {Object[]}
 */
export function hooksFor(platform, event, ruleId) {
  const hooks = platform?.toolApproval?.hooks;
  if (!Array.isArray(hooks)) return [];
  return hooks.filter(
    hook =>
      hook &&
      hook.enabled !== false &&
      hook.event === event &&
      typeof hook.url === 'string' &&
      toolPatternMatches(hook.match ?? '**', ruleId)
  );
}

/**
 * The signature headers of a hook request, empty without a secret.
 *
 * @param {string|undefined} secret
 * @param {string} body
 * @param {number} [now] - Unix seconds (tests)
 * @returns {Object}
 */
export function signatureHeaders(secret, body, now = Math.floor(Date.now() / 1000)) {
  if (!secret) return {};
  const timestamp = String(now);
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');
  return { 'X-iHub-Timestamp': timestamp, 'X-iHub-Signature': `sha256=${signature}` };
}

/** A hook's timeout, bounded. */
function timeoutOf(hook) {
  return Number.isInteger(hook.timeoutMs)
    ? Math.min(Math.max(hook.timeoutMs, 100), MAX_TOOL_HOOK_TIMEOUT_MS)
    : DEFAULT_TOOL_HOOK_TIMEOUT_MS;
}

function failModeOf(hook) {
  return hook.failMode === 'open' ? 'open' : 'closed';
}

function isTimeout(error) {
  return error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT';
}

/**
 * Call one hook. Resolves the parsed JSON answer; rejects on a network error,
 * a timeout, a status other than 2xx, or an answer that is not a JSON object.
 *
 * @param {Object} hook
 * @param {Object} payload
 * @param {Object} [options]
 * @param {AbortSignal} [options.signal]
 * @param {Function} [options.fetch] - `httpFetch` (tests)
 * @returns {Promise<Object>}
 */
export async function callToolHook(hook, payload, { signal, fetch = httpFetch } = {}) {
  const body = JSON.stringify(payload);
  const secret = hook.credentialRef ? credentialService.tryResolveSecret(hook.credentialRef) : null;
  if (hook.credentialRef && !secret) {
    throw Object.assign(new Error(`The credential of hook "${hook.id}" is missing`), {
      code: 'HOOK_CREDENTIAL_MISSING'
    });
  }
  // A hook saved before addresses had to be secure is not called over a network in clear text.
  if (!isSecureHookUrl(hook.url)) {
    throw Object.assign(new Error(`Hook "${hook.id}" has no https address`), {
      code: 'insecure_url'
    });
  }
  const response = await fetch(hook.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-iHub-Hook-Id': hook.id,
      'X-iHub-Hook-Event': payload.event,
      ...signatureHeaders(secret, body)
    },
    body,
    signal,
    // A redirect could send the call elsewhere, or downgrade it to http: it counts as a failure.
    redirect: 'manual',
    timeout: timeoutOf(hook),
    dependency: 'tool_hook'
  });
  if (!response.ok) {
    throw Object.assign(new Error(`Hook "${hook.id}" answered ${response.status}`), {
      code: `http_${response.status}`
    });
  }
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > MAX_HOOK_RESPONSE_BYTES) {
    throw Object.assign(new Error(`Hook "${hook.id}" answered too much`), { code: 'too_large' });
  }
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_HOOK_RESPONSE_BYTES) {
    throw Object.assign(new Error(`Hook "${hook.id}" answered too much`), { code: 'too_large' });
  }
  let parsed;
  try {
    parsed = text.trim() ? JSON.parse(text) : {};
  } catch {
    throw Object.assign(new Error(`Hook "${hook.id}" did not answer JSON`), { code: 'bad_json' });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error(`Hook "${hook.id}" did not answer an object`), {
      code: 'bad_answer'
    });
  }
  return parsed;
}

/**
 * Run one hook inside a CLIENT span, and count its outcome.
 *
 * @param {Object} hook
 * @param {Object} payload
 * @param {Object} options
 * @param {'pre_tool_hook'|'post_tool_hook'} options.source
 * @param {(answer: Object) => string} options.outcomeOf - the outcome of a good answer
 * @returns {Promise<{answer?: Object, error?: Error, outcome: string}>}
 */
async function runHook(hook, payload, { source, outcomeOf, signal, fetch }) {
  const span = startSpan(`tool_hook ${payload.event}`, {
    kind: SpanKind.CLIENT,
    attributes: { 'ihub.tool_policy.source': source }
  });
  try {
    const answer = await callToolHook(hook, payload, { signal, fetch });
    const outcome = outcomeOf(answer);
    span.setAttributes({ 'ihub.tool_policy.outcome': outcome });
    recordToolPolicyDecision(source, outcome);
    return { answer, outcome };
  } catch (error) {
    // A person stopped the answer: not a hook failure, and no fail mode
    // applies. The stop goes on to the loop, which ends the run. Only the
    // caller's signal says so: the hook's own deadline can also end the
    // body read with an AbortError, and that is a timeout.
    if (signal?.aborted) throw error;
    const outcome = isTimeout(error) || isAbortError(error) ? 'timeout' : 'error';
    span.fail(error);
    span.setAttributes({
      'ihub.tool_policy.outcome': outcome,
      ...(typeof error?.code === 'string' ? { 'error.type': error.code.slice(0, 32) } : {})
    });
    recordToolPolicyDecision(source, outcome);
    logger.warn('Tool hook failed', {
      component: COMPONENT,
      hookId: hook.id,
      event: payload.event,
      outcome,
      failMode: failModeOf(hook),
      errorType: error?.code || error?.name
    });
    return { error, outcome };
  } finally {
    span.end();
  }
}

/**
 * Ask the `preTool` hooks that match a call.
 *
 * @param {Object} params
 * @param {Object[]} params.hooks - from {@link hooksFor}
 * @param {Object} params.payload - what the hooks are sent
 * @param {AbortSignal} [params.signal]
 * @param {Function} [params.fetch]
 * @returns {Promise<{decision: 'allow'|'deny'|'ask', hookId?: string, reason?: string, failed?: boolean}>}
 */
export async function runPreToolHooks({ hooks, payload, signal, fetch }) {
  let ask = null;
  for (const hook of hooks) {
    const { answer, error } = await runHook(hook, payload, {
      source: 'pre_tool_hook',
      outcomeOf: a => (TOOL_HOOK_DECISIONS.includes(a.decision) ? a.decision : 'error'),
      signal,
      fetch
    });
    const decision =
      answer && TOOL_HOOK_DECISIONS.includes(answer.decision) ? answer.decision : null;
    if (error || !decision) {
      if (failModeOf(hook) === 'closed') {
        return { decision: 'deny', hookId: hook.id, failed: true };
      }
      continue;
    }
    const reason =
      typeof answer.reason === 'string' && answer.reason.trim()
        ? answer.reason.trim().slice(0, 500)
        : undefined;
    if (decision === 'deny') return { decision, hookId: hook.id, ...(reason ? { reason } : {}) };
    if (decision === 'ask' && !ask)
      ask = { decision, hookId: hook.id, ...(reason ? { reason } : {}) };
  }
  return ask || { decision: 'allow' };
}

/**
 * The result text a post hook is sent: the tool message's content, cut to
 * {@link MAX_HOOK_RESULT_CHARS}.
 *
 * @param {unknown} content
 * @returns {{text: string, truncated: boolean}}
 */
export function hookResultOf(content) {
  const text = typeof content === 'string' ? content : JSON.stringify(content ?? null);
  return text.length > MAX_HOOK_RESULT_CHARS
    ? { text: text.slice(0, MAX_HOOK_RESULT_CHARS), truncated: true }
    : { text, truncated: false };
}

/**
 * Run the `postTool` hooks that match a call over its result. Each hook sees
 * the result as the one before it left it.
 *
 * @param {Object} params
 * @param {Object[]} params.hooks
 * @param {Object} params.payload - without `result`
 * @param {string} params.content - the tool message's content
 * @param {AbortSignal} [params.signal]
 * @param {Function} [params.fetch]
 * @returns {Promise<{content: string, changedBy: string[], withheldBy?: string}>}
 */
export async function runPostToolHooks({ hooks, payload, content, signal, fetch }) {
  let current = content;
  const changedBy = [];
  for (const hook of hooks) {
    const { text, truncated } = hookResultOf(current);
    const { answer, error } = await runHook(
      hook,
      { ...payload, result: text, resultTruncated: truncated },
      {
        source: 'post_tool_hook',
        outcomeOf: a => (a.result !== undefined ? 'replace' : 'pass'),
        signal,
        fetch
      }
    );
    if (error) {
      if (failModeOf(hook) === 'closed') {
        recordToolPolicyDecision('post_tool_hook', 'withheld');
        return { content: current, changedBy, withheldBy: hook.id };
      }
      continue;
    }
    if (answer.result !== undefined) {
      current =
        typeof answer.result === 'string' ? answer.result : JSON.stringify(answer.result ?? null);
      changedBy.push(hook.id);
    }
  }
  return { content: current, changedBy };
}
