// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Usage call records (event schema v2): one record per model call, written by
 * `LLMClient` for every surface. Pure functions only — the identity and I/O
 * live in usageRecorder.js.
 *
 * Keys: `v` schema version, `ts` end time, `type` (`llm_call` | `feedback` |
 * `agent_run` | `agent_rejection`),
 * `surf` surface, `uid` user (by tracking mode), `grp` groups at call time,
 * `app`, `model`, `prov`, `cid` conversation / run, `rid` request id,
 * `pt`/`ct` prompt/completion tokens (`pt` includes cached tokens),
 * `cr`/`cw` cache read/write, `rt` reasoning, `ws` provider web searches,
 * `src` provider|estimate, `st` outcome, `err` normalized error code,
 * `lat`/`ttft` total ms and time to first token, `tc` tool calls,
 * `orig` where the work came from (`interactive`, `sub-agent`, `scheduled`,
 * `trigger`, `follow-up`; `usage/usageAttribution.js`), `agt` the agent,
 * `task` the scheduled task, `trg` what started a scheduled run (`schedule`,
 * `manual`, `catch-up`), `bk` 1 when a backup model answered. The last five
 * are left out where they do not apply and on records written before they
 * existed.
 *
 * `agent_run` is a run of an agent that ended: `agt`, `end` (how, {@link
 * AGENT_RUN_ENDS}) and `why` (the category of a failure). `agent_rejection` is
 * an approval an agent asked for and a person refused: `agt`. Both name no
 * person, run or task.
 *
 * @module services/usage/callRecord
 */

import { FAILURE_CATEGORIES } from '../run/failureCategory.js';
import { USAGE_ORIGINS, USAGE_TRIGGERS } from './usageAttribution.js';

export { USAGE_ORIGINS, USAGE_TRIGGERS };

export const USAGE_SCHEMA_VERSION = 2;

/**
 * Where a call came from. No run of kind `agent` is started since the Agent
 * Factory was removed; `agent` stays a surface because records written before
 * carry it and the usage report still filters and labels them.
 */
export const SURFACES = Object.freeze([
  'chat',
  'agent',
  'workflow',
  'task',
  'api',
  'magic',
  // The translation of an uploaded file.
  'translation',
  // A run over a case file.
  'investigation',
  // A guardrail's model check (#4435): its own call, never counted against
  // the person's usage limit.
  'guardrail',
  // The AI search of the redaction app (#4436).
  'redaction',
  'system'
]);

/** How a call ended. */
export const OUTCOMES = Object.freeze([
  'ok',
  'error',
  'aborted',
  'quota',
  'rate_limited',
  'blocked'
]);

/**
 * How a run of an agent ended: the agent says it is done, or that nothing was
 * to do; it needs a person; it failed; a person stopped it; it reached a limit
 * and its goal went on in a new run.
 */
export const AGENT_RUN_ENDS = Object.freeze([
  'done',
  'nothing',
  'person',
  'failed',
  'stopped',
  'continued'
]);

/** The actions a call record's `gr.a` can name. */
const GUARDRAIL_ACTIONS = new Set(['pass', 'observe', 'warn', 'block']);

/** Groups every signed-in (or every) user has; they say nothing about a department. */
const IMPLICIT_GROUPS = new Set(['authenticated', 'anonymous']);

/** Run-ledger kind → surface. */
const KIND_SURFACE = {
  chat: 'chat',
  subagent: 'chat',
  workflow: 'workflow',
  inference: 'api',
  translation: 'translation',
  investigation: 'investigation'
};

/**
 * The surface of a call: what the caller said, otherwise what its run on the
 * ledger is (a scheduled run is a task whatever ran it), otherwise `system`.
 *
 * @param {Object} [telemetry] - the call's telemetry (`surface`, `purpose`, `kind`)
 * @param {Object|null} [runMeta] - `runLog.getRunMeta(runId)`
 * @returns {string}
 */
export function resolveSurface(telemetry = {}, runMeta = null) {
  if (SURFACES.includes(telemetry.surface)) return telemetry.surface;
  if (telemetry.purpose === 'magic-prompt') return 'magic';
  const trigger = runMeta?.trigger || telemetry.trigger;
  if (trigger?.type === 'schedule') return 'task';
  const kind = runMeta?.kind || telemetry.kind;
  return KIND_SURFACE[kind] || 'system';
}

/**
 * The outcome of a call from the error it ended with (none: `ok`).
 * @param {Error|null} err - an LLMError (or anything with a `code`)
 * @param {{aborted?: boolean}} [opts]
 * @returns {string}
 */
export function outcomeOf(err, { aborted = false } = {}) {
  if (!err) return aborted ? 'aborted' : 'ok';
  switch (err.code) {
    case 'QUOTA_EXCEEDED':
      return 'quota';
    case 'GUARDRAIL_BLOCKED':
      return 'blocked';
    case 'RATE_LIMITED':
      return 'rate_limited';
    case 'ABORTED':
      return 'aborted';
    default:
      return err.name === 'AbortError' ? 'aborted' : 'error';
  }
}

/**
 * A normalized error code: the LLMError code, never a message.
 * @param {Error|null} err
 * @returns {string|null}
 */
export function errorCodeOf(err) {
  if (!err) return null;
  const code = typeof err.code === 'string' ? err.code : null;
  if (code && /^[A-Z][A-Z0-9_]{0,63}$/.test(code)) return code;
  return err.name === 'AbortError' ? 'ABORTED' : 'UNKNOWN';
}

/**
 * The groups a call is reported under: the user's groups as they are now,
 * without the implicit ones.
 * @param {Object|null} user
 * @returns {string[]}
 */
export function reportGroupsOf(user) {
  const groups = Array.isArray(user?.groups) ? user.groups : [];
  return [...new Set(groups.filter(g => typeof g === 'string' && g && !IMPLICIT_GROUPS.has(g)))];
}

function count(value) {
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
}

/**
 * Build one `llm_call` record. `uid` and `cid` are passed in already resolved
 * for the tracking mode.
 *
 * @param {Object} call
 * @param {string} [call.ts]
 * @param {string} call.surface
 * @param {string|null} call.uid
 * @param {string[]} [call.groups]
 * @param {string|null} call.appId
 * @param {string} call.modelId
 * @param {string|null} call.provider
 * @param {string|null} [call.conversationId]
 * @param {string|null} [call.requestId]
 * @param {Object|null} call.usage - normalized usage (`source` provider|estimate)
 * @param {string} call.outcome
 * @param {string|null} [call.errorCode]
 * @param {number} [call.latencyMs]
 * @param {number|null} [call.ttftMs]
 * @param {number} [call.toolCalls]
 * @param {string} [call.origin] - one of {@link USAGE_ORIGINS}
 * @param {string|null} [call.agentId] - already resolved for the tracking mode
 * @param {string|null} [call.taskId] - already resolved for the tracking mode
 * @param {string} [call.trigger] - one of {@link USAGE_TRIGGERS}
 * @param {boolean} [call.backup] - a backup answered in place of the chosen model
 * @param {{c: number, h: number, a: string}|null} [call.guardrail] - content guardrails of the call
 * @returns {Object}
 */
export function buildCallRecord(call) {
  const usage = call.usage || {};
  const record = {
    v: USAGE_SCHEMA_VERSION,
    ts: call.ts || new Date().toISOString(),
    type: 'llm_call',
    surf: SURFACES.includes(call.surface) ? call.surface : 'system',
    st: OUTCOMES.includes(call.outcome) ? call.outcome : 'error',
    pt: count(usage.promptTokens) || 0,
    ct: count(usage.completionTokens) || 0,
    src: usage.source === 'estimate' || !call.usage ? 'estimate' : 'provider'
  };
  if (call.uid) record.uid = String(call.uid);
  const groups = (call.groups || []).filter(Boolean);
  if (groups.length) record.grp = groups;
  if (call.appId) record.app = String(call.appId);
  if (call.modelId) record.model = String(call.modelId);
  if (call.provider) record.prov = String(call.provider);
  if (call.conversationId) record.cid = String(call.conversationId);
  if (call.requestId) record.rid = String(call.requestId);
  for (const [key, field] of [
    ['cr', 'cacheReadTokens'],
    ['cw', 'cacheWriteTokens'],
    ['rt', 'reasoningTokens'],
    ['ws', 'webSearchRequests']
  ]) {
    const value = count(usage[field]);
    if (value !== undefined) record[key] = value;
  }
  if (call.errorCode) record.err = call.errorCode;
  const lat = count(call.latencyMs);
  if (lat !== undefined) record.lat = lat;
  const ttft = count(call.ttftMs);
  if (ttft !== undefined) record.ttft = ttft;
  record.tc = count(call.toolCalls) || 0;
  if (USAGE_ORIGINS.includes(call.origin)) record.orig = call.origin;
  if (call.agentId) record.agt = String(call.agentId);
  if (call.taskId) record.task = String(call.taskId);
  if (USAGE_TRIGGERS.includes(call.trigger)) record.trg = call.trigger;
  if (call.backup === true) record.bk = 1;
  // Content guardrails of the call: checked, with findings, strongest action.
  const gr = call.guardrail;
  if (gr && count(gr.c) > 0) {
    record.gr = {
      c: count(gr.c),
      h: count(gr.h) || 0,
      a: GUARDRAIL_ACTIONS.has(gr.a) ? gr.a : 'pass'
    };
  }
  return record;
}

/**
 * Build one `feedback` record.
 * @param {{uid: string|null, groups?: string[], appId?: string, modelId?: string,
 *   conversationId?: string, messageKey?: string, agentId?: string|null,
 *   rating: number|string}} fb - `agentId` already resolved for the tracking mode
 * @returns {Object}
 */
export function buildFeedbackRecord(fb) {
  const record = {
    v: USAGE_SCHEMA_VERSION,
    ts: fb.ts || new Date().toISOString(),
    type: 'feedback'
  };
  if (fb.uid) record.uid = String(fb.uid);
  const groups = (fb.groups || []).filter(Boolean);
  if (groups.length) record.grp = groups;
  if (fb.appId) record.app = String(fb.appId);
  if (fb.modelId) record.model = String(fb.modelId);
  if (fb.conversationId) record.cid = String(fb.conversationId);
  // The rated message (a hash of chat and message id): a later rating of the
  // same message replaces this one in the reports (rollup.js).
  if (fb.messageKey) record.mk = String(fb.messageKey);
  if (fb.agentId) record.agt = String(fb.agentId);
  record.rating = fb.rating;
  return record;
}

/**
 * Build the record of a run of an agent that ended.
 * @param {{ts?: string, agentId: string, end: string, cause?: string|null}} run - `agentId`
 *   already resolved for the tracking mode
 * @returns {Object}
 */
export function buildAgentRunRecord(run) {
  const record = {
    v: USAGE_SCHEMA_VERSION,
    ts: run.ts || new Date().toISOString(),
    type: 'agent_run',
    agt: String(run.agentId),
    end: AGENT_RUN_ENDS.includes(run.end) ? run.end : 'failed'
  };
  if (record.end === 'failed') {
    record.why = FAILURE_CATEGORIES.includes(run.cause) ? run.cause : 'step';
  }
  return record;
}

/**
 * Build the record of an approval of an agent that a person refused.
 * @param {{ts?: string, agentId: string}} rejection
 * @returns {Object}
 */
export function buildAgentRejectionRecord(rejection) {
  return {
    v: USAGE_SCHEMA_VERSION,
    ts: rejection.ts || new Date().toISOString(),
    type: 'agent_rejection',
    agt: String(rejection.agentId)
  };
}
