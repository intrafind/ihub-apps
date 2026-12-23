// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the guardrails did, for the Safety tab: one JSONL file per UTC day,
 * `contents/data/guardrail-events/YYYY-MM-DD.jsonl`, written like the usage
 * events (`services/UsageEventLog.js`) and deleted with them
 * (`usageTracking.eventRetentionDays`).
 *
 * An event says which guardrail fired, where (stage, part, app, model,
 * surface), what kinds it found and how many, and what it did. It never holds
 * the matched text, a word of a word list, a regex source or a secret; the
 * offsets of the user's own message are kept (capped) so an admin can see
 * where in a message a pattern fires without seeing the message.
 *
 * Identities follow the usage tracking mode, like the usage records:
 * pseudonymous by default, and no events at all while usage tracking is off
 * (metrics and security events stay).
 *
 * Every check also counts in `ihub.guardrail.checks`, events or not.
 *
 * @module services/guardrails/guardrailEvents
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import logger from '../../utils/logger.js';
import { createJsonlAppender } from '../../utils/jsonlAppender.js';
import { getContentsPath } from '../../utils/contentsPath.js';
import { recordGuardrailCheck } from '../../telemetry/metrics.js';
import { logAudit } from '../AuditLogService.js';
import {
  getUsageTrackingMode,
  isUsageTrackingEnabled,
  resolveIdentity
} from '../usage/usageRecorder.js';

/** Schema version of an event line. */
export const GUARDRAIL_EVENT_VERSION = 1;
/** Most offsets one event keeps. */
export const MAX_EVENT_SPANS = 50;

/** The event types. */
export const GUARDRAIL_EVENT_TYPES = Object.freeze([
  'hit',
  'error',
  'timeout',
  'overridden',
  'unconfirmed',
  'masked_in_browser',
  'edited',
  'browser_would_warn',
  'browser_model',
  // A model check that ran and allowed the text (#4435): only the Safety tab's
  // model check panel counts it, as the base of its flag rate.
  'checked'
]);

const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Directory of the daily event files. */
export function getGuardrailEventsDir() {
  return getContentsPath('data', 'guardrail-events');
}

function fileFor(day) {
  if (!DATE.test(day)) throw new Error(`Invalid guardrail event date: ${day}`);
  return path.join(getGuardrailEventsDir(), `${day}.jsonl`);
}

const appender = createJsonlAppender({
  getFilePath: entry => fileFor(entry.ts.slice(0, 10)),
  component: 'GuardrailEvents'
});

/** Write everything still buffered to disk. */
export function flushGuardrailEvents() {
  return appender.flush();
}

function detectorLabel(detectors) {
  if (!detectors || detectors.length === 0) return 'none';
  return detectors.length === 1 ? detectors[0] : 'mixed';
}

/** The detector label of a result: what fired, else what ran alone (a model check). */
function resultDetectorLabel(result) {
  if (result.detectors?.length) return detectorLabel(result.detectors);
  return result.checkedBy ? result.checkedBy : 'none';
}

/**
 * What a model check flagged (#4435): the admin's categories with how often,
 * and the checking model's confidence. Never what the model wrote.
 */
function modelCheckFields(result) {
  if (result.checkedBy !== 'modelCheck') return {};
  const cats = {};
  for (const finding of result.findings) {
    if (finding.detector === 'modelCheck' && finding.label) {
      cats[finding.label] = (cats[finding.label] || 0) + 1;
    }
  }
  const confidence = result.modelCheck?.confidence;
  return {
    ...(Object.keys(cats).length ? { cats } : {}),
    ...(Number.isFinite(confidence) ? { conf: Math.round(confidence * 100) / 100 } : {}),
    ...(result.modelCheck?.truncated ? { trunc: true } : {})
  };
}

/**
 * The event type of one chain result, or `null` when it is not an event.
 *
 * @param {Object} result - From `GuardrailChain.checkText`
 * @returns {string|null}
 */
export function eventTypeOf(result) {
  if (result.failure) return result.failure;
  if (result.findings.length === 0) return result.checkedBy === 'modelCheck' ? 'checked' : null;
  if (result.overridden) return 'overridden';
  if (result.unconfirmed) return 'unconfirmed';
  return 'hit';
}

/**
 * Build the event line of one result. Exported for tests.
 *
 * @param {Object} result
 * @param {Object} context
 * @param {{uid: string|null, cid: string|null}} identity
 * @param {string} mode - The usage tracking mode
 * @returns {Object}
 */
export function buildGuardrailEvent(result, context, identity, mode) {
  const spans = result.findings
    // Offsets inside attachments would locate content the person did not type.
    .filter(finding => finding.part === 'userMessage' || finding.part === 'answer')
    .slice(0, MAX_EVENT_SPANS)
    .map(({ kind, start, end, part }) => ({ kind, part, start, end }));
  const parts = [...new Set(result.findings.map(finding => finding.part))];
  return {
    v: GUARDRAIL_EVENT_VERSION,
    ts: new Date(context.now ?? Date.now()).toISOString(),
    type: eventTypeOf(result) || 'hit',
    rid: context.requestId || null,
    run: context.runId || null,
    cid: identity.cid,
    uid: identity.uid,
    ...(mode !== 'anonymous' && Array.isArray(context.user?.groups)
      ? { grp: context.user.groups.slice(0, 20) }
      : {}),
    surf: context.surface || null,
    app: context.appId || null,
    model: context.modelId || null,
    stage: context.stage,
    // At a tool stage: the tool's rule id (`mcp:crm:get_customer`), never its arguments.
    ...(context.toolId ? { tool: String(context.toolId).slice(0, 200) } : {}),
    parts,
    src: context.source || 'server',
    gid: result.guardrailId,
    det: resultDetectorLabel(result),
    kinds: result.kinds,
    ...modelCheckFields(result),
    ...(spans.length ? { spans } : {}),
    mode: result.configured,
    act: result.action,
    ms: Math.round(result.ms * 100) / 100
  };
}

const AUDIT_SOURCES = new Set(['web', 'mcp', 'api', 'schedule']);

/**
 * An audit entry for a key or password of this installation found in a
 * message or an answer: who, where and what kind, never the text. The audit
 * log also counts it as the security event `guardrail_secret_hit`.
 *
 * @param {Object} result - One chain result whose secrets detector fired
 * @param {Object} context - As for {@link recordGuardrailResults}
 */
function auditSecretHit(result, context) {
  const kinds = {};
  for (const finding of result.findings) kinds[finding.kind] = (kinds[finding.kind] || 0) + 1;
  logAudit({
    action: 'verify',
    resource: 'guardrail',
    resourceId: result.guardrailId,
    result: 'failure',
    summary: 'A content guardrail found a secret of this installation',
    source: AUDIT_SOURCES.has(context.surface) ? context.surface : 'web',
    ...(context.user ? { actor: context.user } : {}),
    details: {
      stage: context.stage,
      action: result.action,
      kinds,
      ...(context.appId ? { appId: context.appId } : {}),
      ...(context.modelId ? { modelId: context.modelId } : {}),
      ...(context.toolId ? { toolId: context.toolId } : {})
    }
  });
}

/**
 * Record what a chain run did: metrics always; events while usage tracking
 * is on; an audit entry (and with it a security event) for each secrets hit.
 *
 * @param {Object} params
 * @param {Array<Object>} params.results - `checkText().results`
 * @param {Object} params.context
 * @param {'input'|'output'|'toolArguments'|'toolResult'} params.context.stage
 * @param {string|null} [params.context.toolId] - The tool's rule id, at a tool stage
 * @param {Object|null} [params.context.user]
 * @param {string|null} [params.context.chatId]
 * @param {string|null} [params.context.appId]
 * @param {string|null} [params.context.modelId]
 * @param {string|null} [params.context.surface]
 * @param {string|null} [params.context.requestId]
 * @param {string|null} [params.context.runId]
 * @param {'server'|'browser'} [params.context.source]
 * @returns {Promise<number>} The number of events written
 */
export async function recordGuardrailResults({ results, context }) {
  for (const result of results || []) {
    recordGuardrailCheck({
      stage: context.stage,
      detector: resultDetectorLabel(result),
      outcome: result.failure || (result.findings.length > 0 ? 'hit' : 'pass'),
      action: result.action,
      seconds: result.ms / 1000
    });
    if (result.detectors.includes('secrets')) auditSecretHit(result, context);
  }
  const eventful = (results || []).filter(result => eventTypeOf(result));
  if (eventful.length === 0 || !isUsageTrackingEnabled()) return 0;
  try {
    const mode = getUsageTrackingMode();
    const identity = await resolveIdentity({
      user: context.user || null,
      conversationId: context.chatId || null,
      mode
    });
    for (const result of eventful) {
      appender.append(buildGuardrailEvent(result, context, identity, mode));
    }
    return eventful.length;
  } catch (error) {
    logger.warn('Could not record guardrail events', {
      component: 'GuardrailEvents',
      error: error?.message
    });
    return 0;
  }
}

/**
 * Append a prepared event line (browser events, overrides). The caller has
 * resolved the identity and checked usage tracking.
 *
 * @param {Object} event
 */
export function appendGuardrailEvent(event) {
  if (event && typeof event === 'object' && typeof event.ts === 'string') appender.append(event);
}

/**
 * Days that have an event file, oldest first.
 *
 * @returns {Promise<string[]>}
 */
export async function listGuardrailEventDays() {
  let files;
  try {
    files = await fs.readdir(getGuardrailEventsDir());
  } catch {
    return [];
  }
  return files
    .map(file => DAY_FILE.exec(file)?.[1])
    .filter(Boolean)
    .sort();
}

/**
 * The events of one day; torn lines and other versions are skipped.
 *
 * @param {string} day - `YYYY-MM-DD`
 * @returns {Promise<Object[]>}
 */
export async function readGuardrailEventDay(day) {
  let content;
  try {
    content = await fs.readFile(fileFor(day), 'utf8');
  } catch {
    return [];
  }
  const events = [];
  for (const line of content.split('\n')) {
    if (!line) continue;
    try {
      const event = JSON.parse(line);
      if (event?.v === GUARDRAIL_EVENT_VERSION && typeof event.ts === 'string') events.push(event);
    } catch {
      /* torn line */
    }
  }
  return events;
}

/**
 * Delete the day files older than the retention period.
 *
 * @param {number} retentionDays
 * @param {number} [now]
 * @returns {Promise<number>} Files deleted
 */
export async function cleanupGuardrailEvents(retentionDays, now = Date.now()) {
  if (!Number.isFinite(retentionDays) || retentionDays < 0) return 0;
  const cutoff = new Date(now - retentionDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  let removed = 0;
  for (const day of await listGuardrailEventDays()) {
    if (day >= cutoff) break;
    try {
      await fs.unlink(fileFor(day));
      removed++;
    } catch (error) {
      logger.warn('Failed to delete guardrail event file', {
        component: 'GuardrailEvents',
        day,
        error: error.message
      });
    }
  }
  return removed;
}
