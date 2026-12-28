// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The webhook of a scheduled task that runs as an agent with its own identity
 * (#3773 S5, S7): an outside system starts a run of the task with a signed
 * call, and what it sends enters the run as data.
 *
 * Only an administrator adds a webhook, and only to a task of their own that
 * runs as a provided agent with its own identity (`agents/agentIdentity.js`):
 * no person is present at the call, so the run needs an identity whose rights
 * it can use. A task holds at most one webhook:
 *
 * | Field | Meaning |
 * | --- | --- |
 * | `webhook.id` | `wh-<uuid>`, part of the address |
 * | `webhook.secret` | the signing secret, encrypted (`TokenStorageService`); never returned after it was shown once |
 * | `webhook.createdAt`, `webhook.createdBy` | who added it |
 * | `webhook.rotatedAt` | when the secret was last replaced |
 *
 * The call (`POST /api/schedules/{taskId}/webhooks/{webhookId}`) carries
 * three headers:
 *
 * - `X-iHub-Timestamp`: Unix seconds, 1 to 12 decimal digits; at most 5
 *   minutes old and at most 30 seconds ahead of the server clock.
 * - `X-iHub-Nonce`: exactly 32 characters of `[A-Za-z0-9_-]`, new for each call.
 * - `X-iHub-Signature`: `sha256=<hex>`, the HMAC-SHA256 with the secret over
 *   `<timestamp>.<nonce>.<raw body>`.
 *
 * Neither header can hold the separator, so the signed bytes say which part
 * is which: moving the separator changes the signature. A header outside its
 * form is refused before the signature is computed, and stores nothing.
 *
 * Each call is taken once. The nonce is a create-only document in
 * `trigger-nonces` (key `<webhookId>__<sha256 of the nonce, 48 hex characters>`), stored only
 * after the signature was accepted. It names the run the call starts, whose id
 * is derived from the webhook, the timestamp and the nonce, so every delivery
 * of the same call names the same run. The order is fixed: nonce, run, then
 * the nonce's `done` mark. A nonce found with `done` is a replay (409); one
 * found without it is a delivery that stopped half-way or is still under way,
 * and this request completes it. A nonce is kept until its timestamp is 5
 * minutes old, when the timestamp alone refuses the call; the scheduler's
 * sweep deletes it then.
 *
 * @module services/scheduler/tasks/taskWebhooks
 */
import crypto from 'node:crypto';
import { getStorage, readFacet } from '../../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../../storage/namespaces.js';
import { walkDocuments } from '../../../storage/walk.js';
import { EtagMismatchError } from '../../../storage/errors.js';
import logger from '../../../utils/logger.js';
import { createEnvelope } from '../../run/events/envelope.js';
import { messagesOf } from '../../run/assemble/dataFrame.js';

const COMPONENT = 'taskWebhooks';

/** Namespace of the nonces of accepted calls. */
export const TRIGGER_NONCES_NAMESPACE = RUNTIME_NAMESPACES.triggerNonces;

/** The largest body a call may send. */
export const WEBHOOK_MAX_BYTES = 1024 * 1024;

/** How old a call's timestamp may be. */
export const WEBHOOK_MAX_AGE_MS = 5 * 60 * 1000;

/** How far ahead of the server clock a call's timestamp may be. */
export const WEBHOOK_MAX_AHEAD_MS = 30 * 1000;

/** Calls one webhook takes in a minute, across the workers of a server. */
export const WEBHOOK_RATE_LIMIT = Object.freeze({ limit: 60, windowMs: 60 * 1000 });

/** The headers of a call, lower case as Node gives them. */
export const WEBHOOK_HEADERS = Object.freeze({
  timestamp: 'x-ihub-timestamp',
  nonce: 'x-ihub-nonce',
  signature: 'x-ihub-signature'
});

const TIMESTAMP_PATTERN = /^\d{1,12}$/;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{32}$/;
const SIGNATURE_PATTERN = /^sha256=([0-9a-f]{64})$/;
const WEBHOOK_ID_PATTERN = /^wh-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The largest timestamp in ms the run ids can sort (as `newRunId`). */
const MAX_TS = 9_999_999_999_999;

/** A new webhook id. */
export function newWebhookId() {
  return `wh-${crypto.randomUUID()}`;
}

/**
 * Whether `id` has the shape of a webhook id.
 *
 * @param {unknown} id
 * @returns {boolean}
 */
export function isWebhookId(id) {
  return typeof id === 'string' && WEBHOOK_ID_PATTERN.test(id);
}

/** A new signing secret: 32 random bytes, base64url. */
export function newWebhookSecret() {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * The bytes a call signs: `<timestamp>.<nonce>.` and the raw body.
 *
 * @param {string} timestamp
 * @param {string} nonce
 * @param {Buffer} rawBody
 * @returns {Buffer}
 */
function signedBytes(timestamp, nonce, rawBody) {
  return Buffer.concat([Buffer.from(`${timestamp}.${nonce}.`, 'utf8'), rawBody]);
}

/**
 * The signature header of a call, as a sender computes it.
 *
 * @param {string} secret
 * @param {string} timestamp
 * @param {string} nonce
 * @param {Buffer|string} rawBody
 * @returns {string} `sha256=<hex>`
 */
export function signWebhookCall(secret, timestamp, nonce, rawBody) {
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody ?? ''), 'utf8');
  const mac = crypto.createHmac('sha256', secret).update(signedBytes(timestamp, nonce, body));
  return `sha256=${mac.digest('hex')}`;
}

/** A header's single value, or null. */
function headerValue(headers, name) {
  const value = headers?.[name];
  if (Array.isArray(value)) return value.length === 1 ? String(value[0]) : null;
  return typeof value === 'string' ? value : null;
}

/**
 * The headers of a call, checked for form and for the time window. Nothing is
 * computed or stored for a call that fails here.
 *
 * @param {Object} headers - `req.headers`
 * @param {number} now - ms
 * @returns {{ok: true, timestamp: string, nonce: string, signature: string, timestampMs: number} |
 *   {ok: false, outcome: 'malformed'|'stale'}}
 */
export function readWebhookHeaders(headers, now) {
  const timestamp = headerValue(headers, WEBHOOK_HEADERS.timestamp);
  const nonce = headerValue(headers, WEBHOOK_HEADERS.nonce);
  const signature = headerValue(headers, WEBHOOK_HEADERS.signature);
  if (
    !timestamp ||
    !TIMESTAMP_PATTERN.test(timestamp) ||
    !nonce ||
    !NONCE_PATTERN.test(nonce) ||
    !signature ||
    !SIGNATURE_PATTERN.test(signature)
  ) {
    return { ok: false, outcome: 'malformed' };
  }
  const timestampMs = Number(timestamp) * 1000;
  if (timestampMs < now - WEBHOOK_MAX_AGE_MS || timestampMs > now + WEBHOOK_MAX_AHEAD_MS) {
    return { ok: false, outcome: 'stale' };
  }
  return { ok: true, timestamp, nonce, signature, timestampMs };
}

/**
 * Whether the signature header matches, compared in constant time.
 *
 * @param {string} secret
 * @param {{timestamp: string, nonce: string, signature: string}} call - From {@link readWebhookHeaders}.
 * @param {Buffer} rawBody
 * @returns {boolean}
 */
export function verifyWebhookSignature(secret, { timestamp, nonce, signature }, rawBody) {
  if (typeof secret !== 'string' || !secret) return false;
  const expected = Buffer.from(signWebhookCall(secret, timestamp, nonce, rawBody), 'utf8');
  const given = Buffer.from(String(signature), 'utf8');
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

/** The SHA-256 of a nonce, hex: what is stored of it. */
export function nonceHashOf(nonce) {
  return crypto.createHash('sha256').update(String(nonce), 'utf8').digest('hex');
}

/**
 * The id of the run a call starts: sortable like `newRunId` (by the call's
 * timestamp), and the same for every delivery of the same call.
 *
 * @param {string} webhookId
 * @param {number} timestampMs
 * @param {string} nonceHash
 * @returns {string}
 */
export function webhookRunId(webhookId, timestampMs, nonceHash) {
  const inverted = String(MAX_TS - Math.min(MAX_TS, Math.max(0, Math.floor(timestampMs)))).padStart(
    13,
    '0'
  );
  const digest = crypto
    .createHash('sha256')
    .update(`${webhookId}|${Math.floor(timestampMs)}|${nonceHash}`)
    .digest('hex')
    .slice(0, 8);
  return `r${inverted}-${digest}`;
}

/**
 * The storage key of a nonce: the webhook and the first 48 hex characters
 * (192 bits) of the nonce's hash, inside the 100 characters a key may have.
 */
export function nonceKey(webhookId, nonceHash) {
  return `${webhookId}__${String(nonceHash).slice(0, 48)}`;
}

/**
 * The nonces of accepted calls, on a document store. Each is created
 * create-only, so of two workers that take the same call at the same moment
 * one creates it and the other finds it.
 */
export class WebhookNonceStore {
  /**
   * @param {Object} [deps]
   * @param {Object|null} [deps.documents] - A `DocumentStore`.
   */
  constructor({ documents = null } = {}) {
    this.documents = documents;
  }

  isAvailable() {
    return Boolean(this.documents);
  }

  /**
   * Claim a call: create its nonce, naming the run it starts. A nonce that
   * expired and was not swept yet belongs to an earlier call and is replaced.
   *
   * @param {Object} params
   * @param {string} params.webhookId
   * @param {string} params.nonceHash
   * @param {string} [params.taskId] - The scheduled task; none for a workflow's webhook.
   * @param {string} params.runId
   * @param {number} [params.timestampMs] - When the call was made: it is kept until it is too old.
   * @param {number} [params.expiresAt] - Until when it is kept instead, in ms.
   * @param {number} [params.now]
   * @returns {Promise<{created: boolean, nonce: Object|null}>} The stored nonce: this one when it
   *   was created, the one that existed otherwise.
   */
  async claim({ webhookId, nonceHash, taskId, runId, timestampMs, expiresAt, now = Date.now() }) {
    const key = nonceKey(webhookId, nonceHash);
    const record = {
      webhookId,
      ...(taskId ? { taskId } : {}),
      runId,
      expiresAt: new Date(expiresAt ?? timestampMs + WEBHOOK_MAX_AGE_MS).toISOString(),
      done: false
    };
    const create = async etag => {
      try {
        const doc = await this.documents.put(TRIGGER_NONCES_NAMESPACE, key, record, {
          ownerId: 'system',
          etag
        });
        return { created: true, nonce: doc.data };
      } catch (error) {
        if (!(error instanceof EtagMismatchError)) throw error;
        return null;
      }
    };
    const created = await create(null);
    if (created) return created;
    let found = await this.documents.get(TRIGGER_NONCES_NAMESPACE, key);
    if (found?.etag && Date.parse(found.data?.expiresAt || '') < now) {
      const replaced = await create(found.etag);
      if (replaced) return replaced;
      found = await this.documents.get(TRIGGER_NONCES_NAMESPACE, key);
    }
    return { created: false, nonce: found?.data || null };
  }

  /**
   * Mark a call done: its run exists. A plain write that only adds the mark.
   *
   * @param {Object} nonce - The stored nonce.
   * @param {string} nonceHash
   */
  async markDone(nonce, nonceHash) {
    await this.documents.put(
      TRIGGER_NONCES_NAMESPACE,
      nonceKey(nonce.webhookId, nonceHash),
      { ...nonce, done: true },
      { ownerId: 'system' }
    );
  }

  /**
   * Give a claim back: the call started nothing (the task was busy or not
   * active), so the sender may deliver it again.
   *
   * @param {string} webhookId
   * @param {string} nonceHash
   */
  async release(webhookId, nonceHash) {
    await this.documents.delete(TRIGGER_NONCES_NAMESPACE, nonceKey(webhookId, nonceHash));
  }

  /**
   * Delete the nonces whose timestamp is too old for a call to be accepted.
   * A nonce still without `done` is logged: a delivery stopped half-way and
   * nobody delivered the call again.
   *
   * @param {number} now - ms
   * @returns {Promise<number>} Nonces deleted.
   */
  async sweep(now) {
    if (!this.isAvailable()) return 0;
    const expired = [];
    for await (const doc of walkDocuments(this.documents, TRIGGER_NONCES_NAMESPACE, {
      includeData: true
    })) {
      const expiresAt = Date.parse(doc?.data?.expiresAt || '');
      if (Number.isFinite(expiresAt) && expiresAt < now) expired.push(doc);
    }
    let deleted = 0;
    for (const doc of expired) {
      if (doc.data.done !== true) {
        logger.warn('A webhook call stopped before its run was started', {
          component: COMPONENT,
          taskId: doc.data.taskId,
          runId: doc.data.runId
        });
      }
      if (await this.documents.delete(TRIGGER_NONCES_NAMESPACE, doc.key)) deleted += 1;
    }
    return deleted;
  }
}

let cached = null;
let cachedProvider = null;

/**
 * The nonce store on the configured storage.
 *
 * @returns {WebhookNonceStore}
 */
export function getWebhookNonceStore() {
  const provider = getStorage();
  if (!cached || cachedProvider !== provider) {
    cachedProvider = provider;
    cached = new WebhookNonceStore({ documents: readFacet(provider, 'documents') });
  }
  return cached;
}

/**
 * The webhook as the API returns it: never the secret.
 *
 * @param {Object|null|undefined} webhook - `task.webhook`
 * @returns {Object|null}
 */
export function publicWebhook(webhook) {
  if (!webhook || !isWebhookId(webhook.id)) return null;
  return {
    id: webhook.id,
    createdAt: webhook.createdAt || null,
    createdBy: webhook.createdBy ? { name: webhook.createdBy.name || '' } : null,
    rotatedAt: webhook.rotatedAt || null
  };
}

/**
 * The call's body as it enters the run, and the data kept with the run.
 * The body is text: a body that is not valid UTF-8 keeps its replacement
 * characters.
 *
 * @param {Buffer} rawBody
 * @param {Object} params
 * @param {string|null} params.contentType
 * @param {number} params.now
 * @returns {{body: string, contentType: string|null, bytes: number, receivedAt: string}}
 */
export function webhookRunInput(rawBody, { contentType, now }) {
  // Only the raw bytes count; anything else (a parsed body) is no body.
  const bytes = !Array.isArray(rawBody) && Buffer.isBuffer(rawBody) ? rawBody : Buffer.alloc(0);
  const type =
    typeof contentType === 'string' ? contentType.split(';')[0].trim().slice(0, 100) : '';
  return {
    body: bytes.toString('utf8'),
    contentType: type || null,
    bytes: bytes.length,
    receivedAt: new Date(now).toISOString()
  };
}

/**
 * A run as the API returns it: the body of a webhook call stays with the run
 * and its chat, so lists stay small; its size and time are shown.
 *
 * @param {Object|null} run
 * @returns {Object|null}
 */
export function withoutWebhookBody(run) {
  if (!run?.webhook) return run;
  const { body: _body, ...rest } = run.webhook;
  return { ...run, webhook: rest };
}

/**
 * The call the body of a webhook call is the result of in the transcript: no
 * tool of that name is offered, the model only reads its result.
 */
export const WEBHOOK_CALL_TOOL_NAME = 'read_webhook_call';

/**
 * The transcript messages that bring a webhook call's body into its run: a
 * call of {@link WEBHOOK_CALL_TOOL_NAME} and its result, the body inside the
 * run's data frame (`assemble/dataFrame.js`), marked tainted. Never a message
 * of the person.
 *
 * @param {Object} run - The task run, with `webhook` (`webhookRunInput`).
 * @param {Readonly<Object>|null} context - The run context (its frame delimiter), if any.
 * @returns {Array<Object>}
 */
export function webhookCallMessages(run, context) {
  const input = run?.webhook || {};
  const envelope = createEnvelope({
    type: 'trigger',
    origin: 'webhook',
    id: `webhook-${run.id}`,
    createdAt: input.receivedAt || undefined,
    payload: {
      text: typeof input.body === 'string' ? input.body : '',
      fields: {
        contentType: input.contentType || null,
        receivedAt: input.receivedAt || null
      }
    }
  });
  const callId = `webhook_${String(run.id).replace(/[^A-Za-z0-9_]/g, '_')}`;
  return [
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: callId,
          type: 'function',
          function: { name: WEBHOOK_CALL_TOOL_NAME, arguments: '{}' }
        }
      ]
    },
    ...messagesOf(envelope, {
      run: context || undefined,
      toolCallId: callId,
      toolName: WEBHOOK_CALL_TOOL_NAME
    })
  ];
}

/**
 * Put messages right after the first message of the person (the task's
 * instructions), in place.
 *
 * @param {Object[]} llmMessages - Mutated.
 * @param {Object[]} messages
 * @returns {Object[]} `llmMessages`
 */
export function insertAfterInstructions(llmMessages, messages) {
  const at = llmMessages.findIndex(message => message?.role === 'user');
  llmMessages.splice(at === -1 ? llmMessages.length : at + 1, 0, ...messages);
  return llmMessages;
}
