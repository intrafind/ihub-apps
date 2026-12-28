// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A call of a workflow's webhook (#4655): checked, taken once, and answered
 * with the run it started. The contract is the one of a scheduled task's
 * webhook (`services/scheduler/tasks/taskWebhooks.js`).
 *
 * A call is signed in one of two ways:
 *
 * - **iHub's headers** (`X-iHub-Timestamp`, `X-iHub-Nonce`,
 *   `X-iHub-Signature`): the time and the delivery id are signed with the body.
 *   A call is refused once it is 5 minutes old.
 * - **The body alone** (`X-Hub-Signature-256`, or `X-Signature`), for senders
 *   that cannot sign anything else, such as GitHub. The headers of such a call
 *   are not signed, so what names it is its body: the same body starts one run
 *   in {@link BODY_CALL_MEMORY_MS}.
 *
 * What was taken is a document in `trigger-nonces`. It names the run before the
 * run starts, so a delivery that finds a call half taken (its server stopped)
 * finds that run instead of starting a second one. A call that starts nothing is
 * given back, and the sender may deliver it again.
 *
 * @module services/workflow/triggers/webhookCalls
 */
import crypto from 'node:crypto';
import { getStorage, readFacet } from '../../../storage/bootstrap.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import { currentUserWorkflowSettings } from '../../userWorkflows/userWorkflowSettings.js';
import {
  WEBHOOK_HEADERS,
  WEBHOOK_MAX_AGE_MS,
  getWebhookNonceStore,
  nonceHashOf,
  readWebhookHeaders,
  verifyWebhookSignature
} from '../../scheduler/tasks/taskWebhooks.js';
import { getTriggerManager } from './TriggerManager.js';

/** How long the body of a call that signs nothing else is remembered. */
export const BODY_CALL_MEMORY_MS = 30 * 24 * 60 * 60 * 1000;

/** How long a delivery waits for another delivery of the same call. */
const CALL_LOCK = Object.freeze({ ttlMs: 30_000, waitMs: 15_000 });

/** A refusal with its label for the metric. */
function refused(reason, code, message, options) {
  const error = new ServiceError(code, message, options);
  error.webhookOutcome = reason;
  return error;
}

const sha256 = text => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

/** The key of a webhook in the store of taken calls: fits a storage key whatever the ids are. */
export function webhookKeyOf(workflowId, triggerId) {
  return `wfh-${sha256(`${workflowId}\u0000${triggerId}`).slice(0, 32)}`;
}

/**
 * The id of the run a call starts. The time is part of it: what names a call
 * (a delivery id, a body) may come again once the call is forgotten, and is a
 * new call then.
 */
export function webhookExecutionId(webhookKey, nonceHash, calledAt) {
  const hex = sha256(`${webhookKey}|${nonceHash}|${calledAt}`);
  return `wf-exec-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * The webhook body without its top-level keys that start with `_`. The
 * engine keeps its own fields under such names (`_workflow`,
 * `_workflowDefinition`), so a sender cannot set them. A body that is not an
 * object is passed as it is.
 *
 * @param {unknown} body
 * @returns {unknown}
 */
export function withoutReservedKeys(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  return Object.fromEntries(Object.entries(body).filter(([key]) => !key.startsWith('_')));
}

/**
 * The start data a body gives. Its fields fill the inputs of the same name. A
 * workflow with one structured input (`data`) that the body has no field for
 * gets the whole body there, so a payload whose shape the sender decides (a
 * ticket, a pull request) can be read.
 *
 * @param {unknown} body - The parsed body.
 * @param {Object} workflow
 * @returns {Object}
 */
export function startDataOfBody(body, workflow) {
  const fields = withoutReservedKeys(body);
  const start = (workflow?.steps || []).find(step => step?.kind === 'start');
  const structured = Object.entries(start?.inputs || {}).filter(
    ([, input]) => input?.type === 'data'
  );
  const isObject = Boolean(fields) && typeof fields === 'object' && !Array.isArray(fields);
  const data = isObject ? fields : {};
  if (structured.length !== 1 || Object.hasOwn(data, structured[0][0])) return data;
  return { ...data, [structured[0][0]]: fields };
}

/** What names the call, once its signature is checked. */
function verifiedCallOf(trigger, headers, rawBody, now) {
  const bodySignature = headers['x-hub-signature-256'] || headers['x-signature'];
  const named = Object.values(WEBHOOK_HEADERS).some(name => headers[name] !== undefined);
  if (named || !bodySignature) {
    const call = readWebhookHeaders(headers, now);
    if (!call.ok) {
      throw refused(
        call.outcome,
        'WEBHOOK_SIGNATURE_INVALID',
        call.outcome === 'stale'
          ? 'The call is too old or dated in the future'
          : 'The call needs the headers X-iHub-Timestamp, X-iHub-Nonce and X-iHub-Signature in their form'
      );
    }
    if (!verifyWebhookSignature(trigger.config.secret, call, rawBody)) {
      throw refused('bad_signature', 'WEBHOOK_SIGNATURE_INVALID', 'The signature does not match');
    }
    return {
      nonceHash: nonceHashOf(call.nonce),
      calledAt: call.timestampMs,
      expiresAt: call.timestampMs + WEBHOOK_MAX_AGE_MS
    };
  }
  if (!trigger.verifyRawSignature(rawBody, bodySignature)) {
    throw refused('bad_signature', 'WEBHOOK_SIGNATURE_INVALID', 'The signature does not match');
  }
  // The signed bytes, not the header: a signature can be written in several ways.
  return {
    nonceHash: nonceHashOf(`body:${crypto.createHash('sha256').update(rawBody).digest('hex')}`),
    calledAt: now,
    expiresAt: now + BODY_CALL_MEMORY_MS
  };
}

/** The deliveries of one call run one after another, across the workers. */
async function withCallLock(callId, fn) {
  let locks = null;
  try {
    locks = readFacet(getStorage(), 'locks');
  } catch {
    locks = null;
  }
  if (typeof locks?.withLock !== 'function') return fn();
  try {
    return await locks.withLock(`webhook-run:${callId}`, () => fn(), CALL_LOCK);
  } catch (error) {
    if (error?.code !== 'LOCK_TIMEOUT') throw error;
    throw refused('busy', 'RUN_IN_PROGRESS', 'Another delivery of this call is being taken');
  }
}

/** Start the run, or say why nothing started. */
async function fire(manager, webhook, { initialData, executionId }) {
  // A personal workflow's webhook starts at most the runs per hour an admin
  // allows. A call that starts no run gives its count back, so a sender
  // retrying through a pause does not use up the hour.
  const store = webhook.personal ? manager.triggerStore() : null;
  if (store) {
    const limit = currentUserWorkflowSettings().triggers.webhookRunsPerHour;
    const counted = await store.countWebhookCall(webhook.workflowId, webhook.triggerId, limit);
    if (!counted.allowed) {
      const error = refused(
        'rate_limited',
        'RATE_LIMITED',
        `This webhook may start at most ${limit} runs an hour`
      );
      error.retryAfterSeconds = counted.retryAfterSeconds || 3600;
      throw error;
    }
  }
  // The registered ID, which can differ in case from the URL's.
  const fired = await manager.fireTrigger(webhook.workflowId, {
    id: webhook.triggerId,
    type: 'webhook',
    initialData,
    executionId
  });
  if (fired?.fired) return fired;
  if (store) await store.releaseWebhookCall(webhook.workflowId, webhook.triggerId);
  // An admin paused unattended runs: nothing starts, and nothing is kept. A
  // sender that retries on 503 sends it again later.
  if (fired?.held) {
    throw refused(
      'paused',
      'UNATTENDED_RUNS_PAUSED',
      'Unattended runs are paused by an administrator; send the webhook again later'
    );
  }
  // The trigger itself is paused: by an admin, or because its owner may no
  // longer run the workflow.
  if (fired?.paused) {
    throw refused('paused', 'WORKFLOW_TRIGGER_PAUSED', 'This webhook is paused');
  }
  throw refused('other', 'INTERNAL_ERROR', 'The workflow could not be started');
}

/**
 * Take a call of a workflow's webhook.
 *
 * @param {Object} call
 * @param {string} call.workflowId
 * @param {string} call.triggerId
 * @param {Object} call.headers - `req.headers`
 * @param {Buffer} call.rawBody
 * @param {number} [call.now]
 * @param {Object} [deps] - For tests.
 * @returns {Promise<{run: {executionId: string, workflowId: string, status: string,
 *   startedAt: string|null}, outcome: 'accepted'|'completed'}>} `completed`: an earlier delivery
 *   of the same call started the run and stopped before it could say so
 * @throws {ServiceError} With `webhookOutcome`, the label of the metric.
 */
export async function acceptWorkflowWebhookCall(
  { workflowId, triggerId, headers, rawBody, now = Date.now() },
  { manager = getTriggerManager(), nonces = getWebhookNonceStore() } = {}
) {
  const webhook = await manager.resolveWebhook(workflowId, triggerId);
  if (!webhook) throw refused('not_found', 'NOT_FOUND', 'Webhook trigger not found');
  if (!webhook.trigger.config.secret) {
    throw refused(
      'no_secret',
      'AUTH_REQUIRED',
      'Webhook trigger requires a secret. Create one in the workflow editor to enable it.'
    );
  }
  const call = verifiedCallOf(webhook.trigger, headers || {}, rawBody, now);

  let body = {};
  if (rawBody.length > 0) {
    try {
      body = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw refused('bad_body', 'BAD_REQUEST', 'Invalid JSON body');
    }
  }
  if (!nonces.isAvailable()) {
    // Without it a repeated call would start a second run.
    throw refused('other', 'SERVICE_UNAVAILABLE', 'Webhook calls cannot be taken now');
  }

  const webhookId = webhookKeyOf(webhook.workflowId, webhook.triggerId);
  const { nonceHash } = call;

  return withCallLock(`${webhookId}:${nonceHash}`, async () => {
    const claimedId = webhookExecutionId(webhookId, nonceHash, call.calledAt);
    const claim = await nonces.claim({
      webhookId,
      nonceHash,
      runId: claimedId,
      expiresAt: call.expiresAt,
      now
    });
    // Another delivery of the call has named the run.
    const executionId = claim.nonce?.runId || claimedId;
    const runOf = state => ({
      executionId,
      workflowId: webhook.workflowId,
      status: state?.status || 'running',
      startedAt: state?.createdAt || state?.startedAt || null
    });
    if (!claim.created && claim.nonce?.done === true) {
      throw refused('replayed', 'WEBHOOK_REPLAYED', 'This call was already taken', {
        details: { executionId }
      });
    }
    const nonce = claim.nonce || {
      webhookId,
      runId: executionId,
      expiresAt: new Date(call.expiresAt).toISOString()
    };
    const earlier = await manager.engine?.getState(executionId);
    if (earlier) {
      await nonces.markDone(nonce, nonceHash);
      return { run: runOf(earlier), outcome: 'completed' };
    }
    let fired;
    try {
      fired = await fire(manager, webhook, {
        initialData: startDataOfBody(body, webhook.workflow),
        executionId
      });
    } catch (error) {
      // Nothing started: the sender may deliver the call again. Where the run
      // exists all the same, the call stays taken and the next delivery finds it.
      const exists = await Promise.resolve(manager.engine?.getState(executionId)).catch(() => true);
      if (!exists) await nonces.release(webhookId, nonceHash).catch(() => {});
      throw error;
    }
    await nonces.markDone(nonce, nonceHash);
    return { run: runOf(fired), outcome: 'accepted' };
  });
}
