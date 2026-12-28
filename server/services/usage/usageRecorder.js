// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Writes usage records: one `llm_call` per model call (called by `LLMClient`
 * for every surface), one `feedback` per rating, and for an agent one
 * `agent_run` per run that ended and one `agent_rejection` per refused approval. Applies the tracking
 * switch and mode — who `uid` and `cid` name — and never throws.
 *
 * Tracking modes:
 * - `identified`: `uid` is the user id, `cid` the conversation / run id.
 * - `anonymous`: `uid` and `cid` are one-way fingerprints of the same.
 * - `pseudonymous` (default): `uid` is the session — the conversation or run
 *   id — so one person appears as one user per conversation.
 * A call without a user (system work) has no `uid`.
 *
 * The agent and the scheduled task a call was made for (`agt`, `task`) are
 * kept as they are only in `identified` mode. In `pseudonymous` and
 * `anonymous` mode they are one-way fingerprints, with their own prefixes
 * (`agt_…`, `task_…`), never read as a user's `usr_…`: a plain task id would
 * name its owner through the task's admin page, and so tie that person's
 * conversations together (`docs/usage-reporting.md`, tracking mode).
 *
 * @module services/usage/usageRecorder
 */
import configCache from '../../configCache.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import logger from '../../utils/logger.js';
import { recordFeedbackEvent as recordFeedbackMetric } from '../../telemetry/metrics.js';
import { fingerprint, fingerprintConversation, fingerprintRunId } from '../UserFingerprint.js';
import { appendUsageRecord } from '../UsageEventLog.js';
import { noteCallTokens } from '../chat/chatTokenUsage.js';
import { countModelCall } from './workUsage.js';
import { quotaUserKey, recordModelUsage } from '../quota/quotaService.js';
import {
  buildAgentRejectionRecord,
  buildAgentRunRecord,
  buildCallRecord,
  buildFeedbackRecord,
  reportGroupsOf
} from './callRecord.js';

const TRACKING_MODES = ['anonymous', 'pseudonymous', 'identified'];

/** The one-way fingerprint functions identities are resolved with. */
const FINGERPRINTS = Object.freeze({ fingerprint, fingerprintConversation, fingerprintRunId });

/** Whether usage tracking is on (`features.usageTracking`). */
export function isUsageTrackingEnabled() {
  try {
    return isFeatureEnabled('usageTracking', configCache.getFeatures?.() || {}) !== false;
  } catch {
    return true;
  }
}

/** The tracking mode in force (`features.usageTrackingMode`). */
export function getUsageTrackingMode() {
  const mode = configCache.getPlatform?.()?.features?.usageTrackingMode;
  return TRACKING_MODES.includes(mode) ? mode : 'pseudonymous';
}

/**
 * Resolve `uid` and `cid` for the tracking mode.
 *
 * @param {Object} params
 * @param {Object|null} params.user
 * @param {string|null} params.conversationId
 * @param {string} params.mode
 * @param {Object} [deps] - fingerprint functions (tests)
 * @returns {Promise<{uid: string|null, cid: string|null}>}
 */
export async function resolveIdentity({ user, conversationId, mode }, deps = FINGERPRINTS) {
  const key = user ? quotaUserKey(user) : null;
  const conv = conversationId ? String(conversationId) : null;
  if (mode === 'identified') return { uid: key, cid: conv };
  if (mode === 'anonymous') {
    return {
      uid: key ? await deps.fingerprint(key) : null,
      cid: conv ? await deps.fingerprintConversation(conv) : null
    };
  }
  // pseudonymous: the session (conversation) stands in for the user.
  return { uid: key ? conv || (await deps.fingerprint(key)) : null, cid: conv };
}

/**
 * The agent and scheduled task ids of a call for the tracking mode: as they
 * are in `identified` mode, otherwise `agt_…` / `task_…` fingerprints.
 *
 * @param {Object} params
 * @param {string|null} [params.agentId]
 * @param {string|null} [params.taskId]
 * @param {string} params.mode
 * @param {Object} [deps] - fingerprint functions (tests)
 * @returns {Promise<{agentId: string|null, taskId: string|null}>}
 */
export async function resolveRunIds({ agentId, taskId, mode }, deps = FINGERPRINTS) {
  const plain = value => (typeof value === 'string' && value ? value : null);
  const ids = { agentId: plain(agentId), taskId: plain(taskId) };
  if (mode === 'identified') return ids;
  return {
    agentId: ids.agentId ? await deps.fingerprintRunId('agent', ids.agentId) : null,
    taskId: ids.taskId ? await deps.fingerprintRunId('task', ids.taskId) : null
  };
}

/**
 * Record one finished model call. Never throws.
 *
 * The one place a call is captured: the tokens it used are counted against the
 * user's limits (by the real user, whatever the tracking mode, and also when
 * tracking is off — a limit must hold either way), then the call record is
 * stored for the reports. Both come from the same `call.usage`, so the limits
 * and the reports cannot drift apart. The chat's own count
 * (`chat/chatTokenUsage.js`) and the one of a workflow step (`workUsage.js`)
 * read it too, and like the limits are independent of the tracking switch.
 *
 * @param {Object} call - see `buildCallRecord`, with `user` instead of `uid`
 *   and `groups`
 * @param {boolean} [call.countQuota=true] - false: keep it off the user's budget
 * @param {string|null} [call.chatId] - the chat it was made for, as it is stored
 * @param {string|null} [call.runId] - the run it was made in
 * @param {boolean} [call.helper] - made beside the answer: a title, a summary, a check
 * @returns {Promise<Object|null>} the record written, or null
 */
export async function recordLlmCall(call) {
  try {
    if (call?.countQuota !== false) {
      recordModelUsage(call?.user || null, {
        model: { id: call?.modelId },
        usage: call?.usage,
        appId: call?.appId
      });
    }
    noteCallTokens(call || {});
    countModelCall(call?.usage);
    if (!isUsageTrackingEnabled()) return null;
    const mode = getUsageTrackingMode();
    const { uid, cid } = await resolveIdentity({
      user: call.user || null,
      conversationId: call.conversationId || null,
      mode
    });
    const record = buildCallRecord({
      ...call,
      uid,
      conversationId: cid,
      groups: reportGroupsOf(call.user),
      ...(await resolveRunIds({ agentId: call.agentId, taskId: call.taskId, mode }))
    });
    appendUsageRecord(record);
    return record;
  } catch (error) {
    logger.warn('Could not record model call usage', { component: 'UsageRecorder', error });
    return null;
  }
}

/**
 * Record one feedback rating. Never throws.
 *
 * @param {{user: Object|null, appId?: string, modelId?: string,
 *   conversationId?: string, messageId?: string, agentId?: string|null,
 *   rating: number|string}} fb
 * @returns {Promise<Object|null>}
 */
export async function recordFeedback(fb) {
  try {
    // The model id is what the client sent: a label only when it is configured.
    const knownModel = (configCache.getModels?.()?.data || []).some(m => m.id === fb.modelId);
    recordFeedbackMetric(fb.appId, fb.rating, { modelId: knownModel ? fb.modelId : null });
    if (!isUsageTrackingEnabled()) return null;
    // Feedback storage off (`features.feedbackTracking: false`) keeps nothing,
    // the usage statistics included.
    if (configCache.getPlatform?.()?.features?.feedbackTracking === false) return null;
    const mode = getUsageTrackingMode();
    const { uid, cid } = await resolveIdentity({
      user: fb.user || null,
      conversationId: fb.conversationId || null,
      mode
    });
    // The rated message, peppered like a conversation id: a later rating of the
    // same message replaces this one in the reports, without the ids in the log.
    const messageKey = fb.messageId
      ? await fingerprintConversation(`${fb.conversationId || ''}|${fb.messageId}`)
      : null;
    const record = buildFeedbackRecord({
      ...fb,
      uid,
      conversationId: cid,
      messageKey,
      groups: reportGroupsOf(fb.user),
      agentId: (await resolveRunIds({ agentId: fb.agentId, mode })).agentId
    });
    appendUsageRecord(record);
    return record;
  } catch (error) {
    logger.warn('Could not record feedback usage', { component: 'UsageRecorder', error });
    return null;
  }
}

/** Append a record about an agent, its id as the tracking mode keeps it. Never throws. */
async function recordOfAgent(build, fields) {
  try {
    if (!fields.agentId || !isUsageTrackingEnabled()) return null;
    const { agentId } = await resolveRunIds({
      agentId: fields.agentId,
      mode: getUsageTrackingMode()
    });
    const record = build({ ...fields, agentId });
    appendUsageRecord(record);
    return record;
  } catch (error) {
    logger.warn('Could not record the activity of an agent', {
      component: 'UsageRecorder',
      error: error.message
    });
    return null;
  }
}

/**
 * Record a run of an agent that ended. Never throws.
 *
 * @param {{agentId: string, end: string, cause?: string|null, ts?: string}} run - see
 *   `buildAgentRunRecord`
 * @returns {Promise<Object|null>} the record written, or null
 */
export const recordAgentRun = run => recordOfAgent(buildAgentRunRecord, run);

/**
 * Record that a person refused something an agent asked to do. Never throws.
 *
 * @param {{agentId: string, ts?: string}} rejection
 * @returns {Promise<Object|null>} the record written, or null
 */
export const recordAgentRejection = rejection =>
  recordOfAgent(buildAgentRejectionRecord, rejection);
