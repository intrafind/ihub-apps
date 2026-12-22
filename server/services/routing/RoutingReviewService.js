// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Approval requests of automatic model routing ("Freigabe anfragen"; concept
 * `concepts/auto-model-routing-2026-12/`, "Review by an admin").
 *
 * A person whose message was blocked because the model they picked is not
 * cleared for the chat may ask an admin to approve that model for this chat.
 * They share a frozen copy of the chat: the messages up to the blocked one and
 * the text of the files attached in it. An admin reads it and approves or
 * rejects; an approval lets this chat use that model up to the chat's level
 * for `review.approvalDays`.
 *
 * **Records.** One document per (user, chat) in the `routing-reviews` runtime
 * namespace, keyed `rrev_<hash>` and owned by the requester, so "one open
 * request per chat" holds across workers (the first write is create-only, a
 * later one replaces a closed request with a compare-and-set) and account
 * deletion removes them.
 *
 * ```
 * { id, chatId, appId, modelId, level, because, kinds, reason, status,
 *   requester: { id, name, groups }, createdAt, updatedAt, decidedAt,
 *   decidedBy: { id, name } | null, note, rejectReason, approvedUntil,
 *   content: { messages: [{ role, content, files: [{ name, text, fileId? }] }] } | null,
 *   contentDeletedAt }
 * ```
 *
 * `status` is `open` → `approved` | `rejected`, or `withdrawn`. The shared
 * content is deleted when the requester withdraws, and `retentionDays` after
 * the decision (on the next read); the content-free record stays, like the
 * audit entries of who read it.
 *
 * @module services/routing/RoutingReviewService
 */
import crypto from 'node:crypto';
import { requireStorage } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { routingGroupsOf } from './routingGroups.js';

export const REVIEWS_NAMESPACE = RUNTIME_NAMESPACES.routingReviews;

export const REVIEW_STATUSES = Object.freeze({
  OPEN: 'open',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  WITHDRAWN: 'withdrawn'
});

/** Why an admin rejects, from a short list. */
export const REJECT_REASONS = Object.freeze([
  'really_sensitive',
  'use_approved_model',
  'needs_more_context',
  'other'
]);

/** Longest reason, note and shared texts. */
export const REVIEW_LIMITS = Object.freeze({
  reason: 500,
  note: 500,
  messages: 50,
  messageChars: 20_000,
  files: 20,
  fileChars: 100_000
});

/** Chat file ids a shared copy may name (`file_` and up to 64 safe characters). */
const FILE_ID_PATTERN = /^file_[A-Za-z0-9_-]{1,64}$/;

/** Review ids: `rrev_` and 32 hex characters. */
export const REVIEW_ID_PATTERN = /^rrev_[a-f0-9]{32}$/;

const DAY_MS = 24 * 60 * 60 * 1000;

/** An error with a stable code and the HTTP status the routes answer with. */
export class RoutingReviewError extends ServiceError {
  constructor(code, message, status) {
    super(code, message, { status });
    this.name = 'RoutingReviewError';
  }
}

/** Whether a value can be a review id. */
export function isReviewId(value) {
  return typeof value === 'string' && REVIEW_ID_PATTERN.test(value);
}

/** The one key of a user's request for a chat. */
export function reviewIdFor(userId, chatId) {
  const hash = crypto.createHash('sha256').update(`${userId}\n${chatId}`).digest('hex');
  return `rrev_${hash.slice(0, 32)}`;
}

/** Text a person typed: trimmed, control characters other than line breaks removed. */
function cleanText(value, max) {
  if (typeof value !== 'string') return null;

  const text = value.replace(/[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  return text ? text.slice(0, max) : null;
}

/** The requester's groups, inherited ones included, as reviewer scopes match them. */
function groupsOf(user) {
  return [...new Set(routingGroupsOf(user).filter(group => typeof group === 'string'))].slice(
    0,
    100
  );
}

function nameOf(user) {
  return String(user?.name || user?.username || user?.id || '');
}

/**
 * Ties each file of a shared copy to the version the person shared: its
 * original's sha256 as the chat stores it now. A download later serves only
 * these bytes; a file without a kept original loses its `fileId`.
 *
 * @param {{messages: Array<Object>}} content - From {@link frozenContentOf}
 * @param {(fileId: string) => Promise<Object|null>} describe - The chat file's descriptor
 * @returns {Promise<{messages: Array<Object>}>} the same copy, changed in place
 */
export async function bindFileVersions(content, describe) {
  for (const message of content?.messages || []) {
    for (const file of message.files || []) {
      if (!file.fileId) continue;
      const descriptor = await Promise.resolve(describe(file.fileId)).catch(() => null);
      if (descriptor?.hasOriginal && typeof descriptor.sha256 === 'string' && descriptor.sha256) {
        file.sha256 = descriptor.sha256;
      } else {
        delete file.fileId;
      }
    }
  }
  return content;
}

/**
 * The shared copy of a conversation: roles, texts and the text of the files,
 * capped.
 *
 * @param {Array<Object>} messages - As `hydrateHistoryForPrompt` returns them
 * @returns {{messages: Array<Object>}}
 */
export function frozenContentOf(messages) {
  const list = (Array.isArray(messages) ? messages : [])
    .filter(message => message?.role === 'user' || message?.role === 'assistant')
    .slice(-REVIEW_LIMITS.messages);
  return {
    messages: list.map(message => {
      // One file comes as an object, several as a list.
      const files = [message.fileData]
        .flat()
        .filter(file => file && typeof file === 'object')
        .slice(0, REVIEW_LIMITS.files)
        .map(file => {
          // The chat file it was read from: an admin may download the original
          // from the chat while the copy is kept.
          const fileId = file?.fileId || (file?.chatFile ? file?.id : null);
          return {
            name: String(file?.name || file?.fileName || '').slice(0, 200),
            text:
              typeof file?.content === 'string'
                ? file.content.slice(0, REVIEW_LIMITS.fileChars)
                : '',
            ...(typeof fileId === 'string' && FILE_ID_PATTERN.test(fileId) ? { fileId } : {})
          };
        });
      return {
        role: message.role,
        content:
          typeof message.content === 'string'
            ? message.content.slice(0, REVIEW_LIMITS.messageChars)
            : '',
        ...(files.length > 0 ? { files } : {})
      };
    })
  };
}

/**
 * What the requester sees of their request: no shared copy, no admin names.
 *
 * @param {Object} review
 * @returns {Object}
 */
export function publicReviewOf(review) {
  return {
    id: review.id,
    status: review.status,
    modelId: review.modelId,
    level: review.level,
    createdAt: review.createdAt,
    decidedAt: review.decidedAt,
    rejectReason: review.rejectReason,
    note: review.note,
    approvedUntil: review.approvedUntil
  };
}

export class RoutingReviewService {
  /**
   * @param {Object} [options]
   * @param {Object} [options.documents] - The document store (the active provider's when omitted)
   * @param {() => number} [options.now]
   */
  constructor(options = {}) {
    this._documents = options.documents || null;
    this.now = options.now || (() => Date.now());
  }

  _docs() {
    return this._documents || requireStorage().documents;
  }

  _iso(offsetMs = 0) {
    return new Date(this.now() + offsetMs).toISOString();
  }

  async _put(key, data, { ownerId, etag } = {}) {
    try {
      await this._docs().put(REVIEWS_NAMESPACE, key, data, {
        ownerId,
        ...(etag !== undefined ? { etag } : {})
      });
      return data;
    } catch (error) {
      if (error?.code === 'ETAG_MISMATCH') {
        throw new RoutingReviewError(
          'REVIEW_CONFLICT',
          'The approval request changed meanwhile; try again',
          409
        );
      }
      throw error;
    }
  }

  async _list({ ownerId } = {}) {
    return (await this._listDocs({ ownerId })).map(doc => doc.data);
  }

  /** Every stored request document (with its etag), optionally of one owner. */
  async _listDocs({ ownerId } = {}) {
    const documents = this._docs();
    const out = [];
    let cursor = null;
    do {
      const page = await documents.list(REVIEWS_NAMESPACE, {
        limit: 1000,
        includeData: true,
        ...(ownerId ? { ownerId } : {}),
        ...(cursor ? { cursor } : {})
      });
      for (const doc of page.items || []) if (doc?.data) out.push(doc);
      cursor = page.nextCursor;
    } while (cursor);
    return out;
  }

  /**
   * A record as it may be read now: content past its retention is dropped
   * (and the drop is written).
   */
  async _current(doc, retentionDays) {
    const record = doc?.data;
    if (!record) return null;
    const decided = record.decidedAt ? Date.parse(record.decidedAt) : NaN;
    if (
      record.content &&
      Number.isFinite(decided) &&
      this.now() - decided > (retentionDays ?? 30) * DAY_MS
    ) {
      const next = { ...record, content: null, contentDeletedAt: this._iso() };
      await this._put(record.id, next, { ownerId: record.requester.id, etag: doc.etag }).catch(
        () => null
      );
      return next;
    }
    return record;
  }

  /** One request, or null. */
  async get(id, { retentionDays } = {}) {
    if (!isReviewId(id)) return null;
    return this._current(await this._docs().get(REVIEWS_NAMESPACE, id), retentionDays);
  }

  /** The request of a user for a chat, or null. */
  async getForChat(userId, chatId, options = {}) {
    if (!userId || !chatId) return null;
    return this.get(reviewIdFor(String(userId), String(chatId)), options);
  }

  /**
   * Every request, open first, then newest first; without content. Reading the
   * list also deletes every shared copy past its retention, so a copy nobody
   * opens again is not kept longer than promised.
   *
   * @param {{retentionDays?: number}} [options]
   */
  async list({ retentionDays } = {}) {
    const all = [];
    for (const doc of await this._listDocs()) {
      const record = await this._current(doc, retentionDays);
      if (record) all.push(record);
    }
    const open = record => (record.status === REVIEW_STATUSES.OPEN ? 0 : 1);
    return all
      .sort((a, b) => open(a) - open(b) || String(b.createdAt).localeCompare(String(a.createdAt)))
      .map(({ content, ...rest }) => ({ ...rest, hasContent: Boolean(content) }));
  }

  /**
   * Record a user's request.
   *
   * @param {Object} params
   * @param {Object} params.user - The requester
   * @param {string} params.chatId
   * @param {string|null} [params.appId]
   * @param {string} params.modelId - The model the user wants
   * @param {string} params.level - The chat's level
   * @param {string|null} [params.because]
   * @param {string[]} [params.kinds]
   * @param {string} params.reason - Required
   * @param {{messages: Array<Object>}} params.content - From {@link frozenContentOf}
   * @returns {Promise<Object>}
   * @throws {RoutingReviewError} REVIEW_EXISTS when one is open
   */
  async create({
    user,
    chatId,
    appId = null,
    modelId,
    level,
    because = null,
    kinds = [],
    reason,
    content
  }) {
    const userId = String(user.id);
    const id = reviewIdFor(userId, chatId);
    const existing = await this._docs().get(REVIEWS_NAMESPACE, id);
    if (existing?.data?.status === REVIEW_STATUSES.OPEN) {
      throw new RoutingReviewError(
        'REVIEW_EXISTS',
        'An approval request for this chat is already open',
        409
      );
    }
    const now = this._iso();
    const record = {
      id,
      chatId: String(chatId),
      appId: appId ? String(appId) : null,
      modelId: String(modelId),
      level: String(level),
      because: because ? String(because) : null,
      kinds: Array.isArray(kinds) ? kinds.filter(kind => typeof kind === 'string') : [],
      reason: cleanText(reason, REVIEW_LIMITS.reason),
      status: REVIEW_STATUSES.OPEN,
      // The requester's groups when they asked: reviewer scopes may match them.
      requester: { id: userId, name: nameOf(user), groups: groupsOf(user) },
      createdAt: now,
      updatedAt: now,
      decidedAt: null,
      decidedBy: null,
      note: null,
      rejectReason: null,
      approvedUntil: null,
      content,
      contentDeletedAt: null
    };
    try {
      await this._put(id, record, { ownerId: userId, etag: existing ? existing.etag : null });
    } catch (error) {
      if (error instanceof RoutingReviewError && error.code === 'REVIEW_CONFLICT') {
        throw new RoutingReviewError(
          'REVIEW_EXISTS',
          'An approval request for this chat is already open',
          409
        );
      }
      throw error;
    }
    return record;
  }

  /**
   * The requester takes the request back; the shared content is deleted at once.
   *
   * @param {string} id
   * @param {Object} user
   * @returns {Promise<Object>}
   */
  async withdraw(id, user) {
    const doc = isReviewId(id) ? await this._docs().get(REVIEWS_NAMESPACE, id) : null;
    const current = doc?.data;
    if (!current || current.requester.id !== String(user?.id)) {
      throw new RoutingReviewError('REVIEW_NOT_FOUND', 'Approval request not found', 404);
    }
    if (current.status !== REVIEW_STATUSES.OPEN) {
      throw new RoutingReviewError('REVIEW_CLOSED', 'This approval request is already closed', 409);
    }
    const now = this._iso();
    const next = {
      ...current,
      status: REVIEW_STATUSES.WITHDRAWN,
      updatedAt: now,
      content: null,
      contentDeletedAt: now
    };
    await this._put(id, next, { ownerId: current.requester.id, etag: doc.etag });
    return next;
  }

  /**
   * An admin approves or rejects. Nobody decides their own request.
   *
   * @param {string} id
   * @param {Object} params
   * @param {'approved'|'rejected'} params.decision
   * @param {Object} params.admin
   * @param {string|null} [params.note]
   * @param {string|null} [params.rejectReason] - One of {@link REJECT_REASONS}
   * @param {number} [params.approvalDays=7]
   * @param {(review: Object) => boolean} [params.authorize] - Checked on the very
   *   record that is written: a request outside the decider's scope (also one
   *   withdrawn and filed again since the caller looked) counts as not found.
   * @returns {Promise<Object>}
   */
  async decide(
    id,
    { decision, admin, note = null, rejectReason = null, approvalDays = 7, authorize = null }
  ) {
    const doc = isReviewId(id) ? await this._docs().get(REVIEWS_NAMESPACE, id) : null;
    const current = doc?.data;
    if (!current || (authorize && !authorize(current))) {
      throw new RoutingReviewError('REVIEW_NOT_FOUND', 'Approval request not found', 404);
    }
    if (current.requester.id === String(admin?.id)) {
      throw new RoutingReviewError(
        'REVIEW_OWN_REQUEST',
        'Someone else must decide your own approval request',
        403
      );
    }
    if (current.status !== REVIEW_STATUSES.OPEN) {
      throw new RoutingReviewError('REVIEW_CLOSED', 'This approval request is already closed', 409);
    }
    const approved = decision === REVIEW_STATUSES.APPROVED;
    const now = this._iso();
    const next = {
      ...current,
      status: approved ? REVIEW_STATUSES.APPROVED : REVIEW_STATUSES.REJECTED,
      updatedAt: now,
      decidedAt: now,
      decidedBy: { id: String(admin?.id || ''), name: nameOf(admin) },
      note: cleanText(note, REVIEW_LIMITS.note),
      rejectReason: approved
        ? null
        : REJECT_REASONS.includes(rejectReason)
          ? rejectReason
          : 'other',
      approvedUntil: approved ? this._iso(approvalDays * DAY_MS) : null
    };
    await this._put(id, next, { ownerId: current.requester.id, etag: doc.etag });
    return next;
  }

  /**
   * The approval a request grants now: the model and the level the admin
   * saw, while `approvedUntil` lies ahead; otherwise null.
   *
   * @param {Object|null} review
   * @returns {{modelId: string, level: string, reviewId: string}|null}
   */
  approvalOf(review) {
    if (review?.status !== REVIEW_STATUSES.APPROVED) return null;
    const until = Date.parse(review.approvedUntil);
    if (!Number.isFinite(until) || until <= this.now()) return null;
    return { modelId: review.modelId, level: review.level, reviewId: review.id };
  }

  /**
   * The chat was deleted: its shared copy goes at once, an open request is
   * withdrawn. The content-free record stays, like the audit entries.
   *
   * @param {string} userId - The chat's owner
   * @param {string} chatId
   * @returns {Promise<boolean>} Whether a request was changed
   */
  async forgetChat(userId, chatId) {
    const id = reviewIdFor(String(userId), String(chatId));
    // The chat's owner id may not be the requester's user id (pseudonymized
    // identity mode), so a miss looks the request up by its chat.
    const doc =
      (await this._docs().get(REVIEWS_NAMESPACE, id)) ||
      (await this._listDocs()).find(entry => entry.data?.chatId === String(chatId)) ||
      null;
    const current = doc?.data;
    if (!current || (!current.content && current.status !== REVIEW_STATUSES.OPEN)) return false;
    const now = this._iso();
    await this._put(
      current.id,
      {
        ...current,
        status:
          current.status === REVIEW_STATUSES.OPEN ? REVIEW_STATUSES.WITHDRAWN : current.status,
        updatedAt: now,
        content: null,
        contentDeletedAt: now
      },
      { ownerId: current.requester.id, etag: doc.etag }
    );
    return true;
  }

  /** Every request of a user, removed (account deletion). */
  async forgetUser(userId) {
    let removed = 0;
    for (const record of await this._list({ ownerId: String(userId) })) {
      if (await this._docs().delete(REVIEWS_NAMESPACE, record.id)) removed += 1;
    }
    return removed;
  }
}

let instance = null;

/** The shared service. */
export function getRoutingReviewService() {
  if (!instance) instance = new RoutingReviewService();
  return instance;
}

/** Replace the shared service (tests); null goes back to the default. */
export function setRoutingReviewServiceForTests(service) {
  instance = service;
}
