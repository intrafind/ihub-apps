// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The stored notifications of the notification center: what happened while a
 * person did not watch (a scheduled run finished, a workflow failed, a chat was
 * shared with them), kept until they have seen it or it expires.
 *
 * Three namespaces of the storage provider, all filed under the person:
 *
 * - `user-notifications`: one record per notification, created create-only and
 *   never changed, so two workers never race on it. The key is
 *   `<inverted time>-<id>`, so one owner's listing is newest first.
 * - `notification-dedupe`: one marker per event, created create-only **before**
 *   the record. Of two workers that see the same run end, the one whose marker
 *   create wins writes the notification; the other gets `duplicate`.
 * - `user-notification-state`: one document per person with what they read or
 *   removed and the sources they muted, changed by compare-and-set.
 *
 * Read and removed state is kept apart from the records on purpose: "mark all
 * as read" is one write (`readUpTo`), and a record is never rewritten.
 *
 * Retention: a record expires after {@link RETENTION_DAYS} days, and a person
 * keeps at most {@link MAX_PER_OWNER}; the oldest goes first. Each write trims
 * its owner's list, and the daily sweep removes what expired.
 *
 * Concept: `concepts/notification-center/README.md`.
 *
 * @module services/notifications/NotificationStore
 */
import { createHash, randomUUID } from 'node:crypto';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { EtagMismatchError } from '../../storage/errors.js';
import { getStorage } from '../../storage/bootstrap.js';
import { walkDocuments } from '../../storage/walk.js';
import logger from '../../utils/logger.js';
import { releaseNotices } from './noticeRelease.js';
import {
  createNotificationRepository,
  notificationStorageConfig,
  notificationStorageSignature
} from './repositories/index.js';

const COMPONENT = 'NotificationStore';

/** Where the notifications live. */
export const NOTIFICATIONS_NAMESPACE = RUNTIME_NAMESPACES.userNotifications;
/** Where each person's read, removed and muted state lives. */
export const NOTIFICATION_STATE_NAMESPACE = RUNTIME_NAMESPACES.userNotificationState;
/** Where the markers that make one notification per event live. */
export const NOTIFICATION_DEDUPE_NAMESPACE = RUNTIME_NAMESPACES.notificationDedupe;

/** Version of the stored records. */
export const NOTIFICATION_RECORD_VERSION = 1;

/** Days a notification is kept. */
export const RETENTION_DAYS = 30;

/** The most notifications one person keeps. */
export const MAX_PER_OWNER = 200;

/** The most ids the state document remembers as read or removed past `readUpTo`. */
export const MAX_STATE_IDS = 400;

/** The most sources one person can mute. */
export const MAX_MUTES = 500;

/** The most announcements whose read or hidden mark a state keeps; the oldest go first. */
export const MAX_ANNOUNCEMENT_MARKS = 200;

/** What a person did with an announcement: read it, or hid it (which reads it too). */
export const ANNOUNCEMENT_MARKS = Object.freeze(['read', 'hidden']);

/** The largest page a listing returns. */
export const MAX_PAGE = 100;

/** A dedupe marker this old whose record is missing was left by a failed write. */
export const ORPHAN_MARKER_MS = 60_000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Digits of the inverted time in a key (base 36): sorts newest first until the year 5188. */
const TIME_DIGITS = 9;
const TIME_MAX = 36 ** TIME_DIGITS - 1;

/** Tries of a compare-and-set on the state document before it gives up. */
const STATE_TRIES = 5;

/**
 * The key of a notification: its time inverted, so keys sort newest first,
 * then its id.
 *
 * @param {string} id
 * @param {number} createdAtMs
 * @returns {string}
 */
export function notificationKey(id, createdAtMs) {
  const inverted = TIME_MAX - Math.max(0, Math.min(TIME_MAX, Math.floor(createdAtMs)));
  return `${inverted.toString(36).padStart(TIME_DIGITS, '0')}-${id}`;
}

function hashOf(...parts) {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(String(part)).update('\n');
  return hash.digest('hex').slice(0, 40);
}

/** The key of a person's state document: ids of external users are not always safe keys. */
export function stateKey(ownerId) {
  return `ns_${hashOf(ownerId)}`;
}

/** The key of the marker of one event for one person. */
export function dedupeMarkerKey(ownerId, dedupeKey) {
  return `nd_${hashOf(ownerId, dedupeKey)}`;
}

/** An empty state document. */
function emptyState() {
  return {
    v: 1,
    readUpTo: null,
    read: [],
    unread: [],
    removed: [],
    mutes: {},
    announcements: {}
  };
}

/** A state document as read, with every field present and of the right type. */
function normalizeState(data) {
  const state = emptyState();
  if (!data || typeof data !== 'object') return state;
  if (typeof data.readUpTo === 'string' && Number.isFinite(Date.parse(data.readUpTo))) {
    state.readUpTo = data.readUpTo;
  }
  if (Array.isArray(data.read)) state.read = data.read.filter(id => typeof id === 'string');
  if (Array.isArray(data.unread)) state.unread = data.unread.filter(id => typeof id === 'string');
  if (Array.isArray(data.removed))
    state.removed = data.removed.filter(id => typeof id === 'string');
  if (data.mutes && typeof data.mutes === 'object' && !Array.isArray(data.mutes)) {
    state.mutes = { ...data.mutes };
  }
  if (
    data.announcements &&
    typeof data.announcements === 'object' &&
    !Array.isArray(data.announcements)
  ) {
    for (const [id, mark] of Object.entries(data.announcements)) {
      if (ANNOUNCEMENT_MARKS.includes(mark)) state.announcements[id] = mark;
    }
  }
  return state;
}

/**
 * A state with these ids read: remembered by id, and no longer an unread exception.
 *
 * @param {Object} state
 * @param {string[]} ids
 * @returns {Object}
 */
export function markIdsRead(state, ids) {
  const marked = new Set(ids);
  return {
    ...state,
    read: [...new Set([...state.read, ...ids])],
    unread: state.unread.filter(id => !marked.has(id))
  };
}

/**
 * The stored notifications, over the document facet of the storage provider.
 */
export class NotificationStore {
  /**
   * @param {Object} [options]
   * @param {Object} [options.documents] - Default: the process-wide document facet
   * @param {() => number} [options.now] - Default: `Date.now`
   * @param {() => string} [options.newId] - Default: `randomUUID`
   */
  constructor({ documents, now = Date.now, newId = randomUUID, noticeDeps } = {}) {
    this.injected = documents || null;
    this.now = now;
    this.newId = newId;
    // `{ markNoticesSeen }` for tests: what releases a removed notice's queue event.
    this.noticeDeps = noticeDeps || {};
  }

  /** The document facet, or throws when storage is not up. */
  get documents() {
    const store = this.injected || getStorage()?.documents;
    if (!store) throw new Error('The notification store needs the storage provider');
    return store;
  }

  /** Whether storage is there to write to. */
  isAvailable() {
    return Boolean(this.injected || getStorage()?.documents);
  }

  /**
   * Store a notification for one event, once.
   *
   * The marker goes first, create-only: the caller whose create loses gets
   * `duplicate` and writes nothing. When the record cannot be written after
   * its marker, the marker is removed again, so the event can be told later.
   *
   * @param {Object} fields - A record validated by `notify()`, without `id`, `v`, `createdAt`, `expiresAt`
   * @returns {Promise<{created: true, record: Object} | {created: false, reason: 'duplicate'}>}
   */
  async create(fields) {
    const docs = this.documents;
    const createdAtMs = this.now();
    const id = this.newId();
    const key = notificationKey(id, createdAtMs);
    const marker = dedupeMarkerKey(fields.ownerId, fields.dedupeKey);
    const markerData = {
      v: 1,
      notificationKey: key,
      createdAt: new Date(createdAtMs).toISOString()
    };
    const claim = etag =>
      docs.put(NOTIFICATION_DEDUPE_NAMESPACE, marker, markerData, {
        ownerId: fields.ownerId,
        etag
      });
    try {
      await claim(null);
    } catch (error) {
      if (!(error instanceof EtagMismatchError)) throw error;
      // A marker left without its record (its write and the rollback both
      // failed) would refuse the event for ever: take it over once it is old
      // enough not to be a creation still under way.
      const orphan = await this.orphanMarker(marker, createdAtMs);
      if (!orphan) return { created: false, reason: 'duplicate' };
      try {
        await claim(orphan.etag);
      } catch (retryError) {
        if (retryError instanceof EtagMismatchError) return { created: false, reason: 'duplicate' };
        throw retryError;
      }
    }
    const record = {
      ...fields,
      v: NOTIFICATION_RECORD_VERSION,
      id,
      key,
      dedupeMarker: marker,
      createdAt: new Date(createdAtMs).toISOString(),
      expiresAt: new Date(createdAtMs + RETENTION_DAYS * DAY_MS).toISOString()
    };
    try {
      await docs.put(NOTIFICATIONS_NAMESPACE, key, record, { ownerId: fields.ownerId, etag: null });
    } catch (error) {
      await this.deleteMarker(marker, key).catch(() => {});
      throw error;
    }
    // A creation that stalled past the takeover age lost its marker meanwhile:
    // the one that took it over tells the event, this record goes again.
    const held = (await docs.get(NOTIFICATION_DEDUPE_NAMESPACE, marker))?.data;
    if (held?.notificationKey !== key) {
      await docs.delete(NOTIFICATIONS_NAMESPACE, key).catch(() => {});
      return { created: false, reason: 'duplicate' };
    }
    await this.trim(fields.ownerId).catch(error =>
      logger.warn('Could not trim the notifications of a person', {
        component: COMPONENT,
        error: error.message
      })
    );
    return { created: true, record };
  }

  /**
   * One page of a person's notifications, newest first, without the expired
   * ones and without those they removed.
   *
   * @param {string} ownerId
   * @param {Object} [options]
   * @param {number} [options.limit]
   * @param {string} [options.cursor]
   * @returns {Promise<{items: Object[], nextCursor: string|null}>}
   */
  async list(ownerId, { limit = 50, cursor } = {}) {
    const page = Math.max(1, Math.min(MAX_PAGE, Number(limit) || 50));
    const state = await this.getState(ownerId);
    const removed = new Set(state.removed);
    const now = this.now();
    const result = await this.documents.list(NOTIFICATIONS_NAMESPACE, {
      ownerId,
      limit: page,
      cursor
    });
    const items = [];
    for (const doc of result.items) {
      const record = doc.data;
      if (!record || record.ownerId !== ownerId) continue;
      if (removed.has(record.id)) continue;
      if (Date.parse(record.expiresAt) <= now) continue;
      items.push(record);
    }
    return { items, nextCursor: result.nextCursor || null };
  }

  /**
   * The stored marker when its record is missing and it is older than
   * {@link ORPHAN_MARKER_MS}, else null.
   *
   * @param {string} marker
   * @param {number} nowMs
   * @returns {Promise<{etag: string}|null>}
   */
  async orphanMarker(marker, nowMs) {
    const doc = await this.documents.get(NOTIFICATION_DEDUPE_NAMESPACE, marker);
    const data = doc?.data;
    if (!data || typeof data.notificationKey !== 'string') return null;
    if (!(nowMs - Date.parse(data.createdAt) > ORPHAN_MARKER_MS)) return null;
    const record = await this.documents.get(NOTIFICATIONS_NAMESPACE, data.notificationKey);
    if (record) return null;
    // A record that expired or was trimmed took its marker with it, so a
    // missing record here is one that was never written.
    return { etag: doc.etag };
  }

  /**
   * All notifications a person keeps (at most {@link MAX_PER_OWNER}), newest
   * first: every page of {@link list}, which caps one page at {@link MAX_PAGE}.
   *
   * @param {string} ownerId
   * @returns {Promise<Object[]>}
   */
  async listAll(ownerId) {
    const all = [];
    let cursor;
    // The cap bounds the loop; a store over it (before its trim) ends here too.
    for (let pages = 0; pages < Math.ceil(MAX_PER_OWNER / MAX_PAGE) + 1; pages += 1) {
      const { items, nextCursor } = await this.list(ownerId, { limit: MAX_PAGE, cursor });
      all.push(...items);
      if (!nextCursor) break;
      cursor = nextCursor;
    }
    return all;
  }

  /**
   * Mark a person's unread notifications of one source read: they opened the
   * chat, task or project the notifications are about. Looks at every one they
   * keep; writes only when one of them is unread.
   *
   * @param {string} ownerId
   * @param {{type: string, id: string}} source
   * @param {Object} [options]
   * @param {string} [options.chatId] - Only those about this chat (one run of a task)
   * @returns {Promise<Object[]>} The records it marked
   */
  async markSourceRead(ownerId, source, { chatId } = {}) {
    const [items, state] = await Promise.all([this.listAll(ownerId), this.getState(ownerId)]);
    const marked = items
      .filter(record => record.source?.type === source.type && record.source?.id === source.id)
      .filter(record => !chatId || record.params?.chatId === chatId)
      .filter(record => !NotificationStore.isRead(record, state));
    if (marked.length === 0) return [];
    await this.updateState(ownerId, current =>
      markIdsRead(
        current,
        marked.map(record => record.id)
      )
    );
    return marked;
  }

  /**
   * One notification of a person, or null.
   *
   * @param {string} ownerId
   * @param {string} id
   * @returns {Promise<Object|null>}
   */
  async findById(ownerId, id) {
    let cursor;
    do {
      const page = await this.documents.list(NOTIFICATIONS_NAMESPACE, {
        ownerId,
        limit: 1000,
        cursor,
        includeData: false
      });
      const hit = page.items.find(doc => doc.key.endsWith(`-${id}`));
      if (hit) {
        const record = (await this.documents.get(NOTIFICATIONS_NAMESPACE, hit.key))?.data;
        return record?.ownerId === ownerId && record.id === id ? record : null;
      }
      cursor = page.nextCursor;
    } while (cursor);
    return null;
  }

  /**
   * Whether a notification counts as read for a person.
   *
   * @param {Object} record
   * @param {Object} state - From {@link NotificationStore#getState}
   * @returns {boolean}
   */
  static isRead(record, state) {
    // Marked unread again under a "mark all" time: an exception to that time.
    if (state.unread.includes(record.id)) return false;
    if (state.read.includes(record.id)) return true;
    return Boolean(state.readUpTo && Date.parse(record.createdAt) <= Date.parse(state.readUpTo));
  }

  /**
   * A person's state: read, removed and muted. Never null.
   *
   * @param {string} ownerId
   * @returns {Promise<{v: number, readUpTo: string|null, read: string[], removed: string[], mutes: Object}>}
   */
  async getState(ownerId) {
    const doc = await this.documents.get(NOTIFICATION_STATE_NAMESPACE, stateKey(ownerId));
    if (!doc || doc.ownerId !== ownerId) return emptyState();
    return normalizeState(doc.data);
  }

  /**
   * Change a person's state by compare-and-set, trying again when another
   * write came first.
   *
   * @param {string} ownerId
   * @param {(state: Object) => Object} change - Returns the new state
   * @returns {Promise<Object>} The state written
   */
  async updateState(ownerId, change) {
    const docs = this.documents;
    const key = stateKey(ownerId);
    for (let attempt = 1; attempt <= STATE_TRIES; attempt += 1) {
      const doc = await docs.get(NOTIFICATION_STATE_NAMESPACE, key);
      const current = doc && doc.ownerId === ownerId ? normalizeState(doc.data) : emptyState();
      const next = normalizeState(change(normalizeState(current)));
      next.read = next.read.slice(-MAX_STATE_IDS);
      next.unread = next.unread.slice(-MAX_STATE_IDS);
      next.removed = next.removed.slice(-MAX_STATE_IDS);
      const marked = Object.keys(next.announcements);
      for (const extra of marked.slice(0, Math.max(0, marked.length - MAX_ANNOUNCEMENT_MARKS))) {
        delete next.announcements[extra];
      }
      const muteKeys = Object.keys(next.mutes);
      if (muteKeys.length > MAX_MUTES) {
        for (const extra of muteKeys.slice(0, muteKeys.length - MAX_MUTES))
          delete next.mutes[extra];
      }
      try {
        await docs.put(NOTIFICATION_STATE_NAMESPACE, key, next, {
          ownerId,
          etag: doc ? doc.etag : null
        });
        return next;
      } catch (error) {
        if (!(error instanceof EtagMismatchError) || attempt === STATE_TRIES) throw error;
      }
    }
    throw new Error('unreachable');
  }

  /**
   * Remove a person's oldest notifications past {@link MAX_PER_OWNER}.
   *
   * @param {string} ownerId
   * @returns {Promise<number>} How many were removed
   */
  async trim(ownerId) {
    const keys = [];
    let cursor;
    do {
      const page = await this.documents.list(NOTIFICATIONS_NAMESPACE, {
        ownerId,
        limit: 1000,
        cursor,
        includeData: false
      });
      for (const doc of page.items) keys.push(doc.key);
      cursor = page.nextCursor;
    } while (cursor);
    if (keys.length <= MAX_PER_OWNER) return 0;
    // Keys sort newest first: the tail is the oldest.
    const surplus = keys.slice(MAX_PER_OWNER);
    for (const key of surplus) await this.removeRecord(key);
    return surplus.length;
  }

  /** Remove one record and its marker, and release its notice in the queue. */
  async removeRecord(key) {
    const docs = this.documents;
    const record = (await docs.get(NOTIFICATIONS_NAMESPACE, key))?.data;
    await docs.delete(NOTIFICATIONS_NAMESPACE, key);
    await this.afterRemoval(key, record);
  }

  /**
   * After a record is gone: its marker goes, and its notice is released in
   * the queue even when the marker could not go (the record that names the
   * notice is gone, so no later sweep could release it). A marker left behind
   * is an orphan, which the next creation of its event takes over.
   */
  async afterRemoval(key, record) {
    if (record?.dedupeMarker) {
      await this.deleteMarker(record.dedupeMarker, key).catch(error =>
        logger.warn('The marker of a removed notification could not be deleted', {
          component: COMPONENT,
          error: error.code || error.name
        })
      );
    }
    if (record) await releaseNotices(record.ownerId, [record], this.noticeDeps);
  }

  /**
   * Delete a dedupe marker only while it still names this record: a marker
   * another creation took over belongs to that creation.
   */
  async deleteMarker(marker, key) {
    const docs = this.documents;
    const doc = await docs.get(NOTIFICATION_DEDUPE_NAMESPACE, marker);
    if (!doc || doc.data?.notificationKey !== key) return;
    await docs.delete(NOTIFICATION_DEDUPE_NAMESPACE, marker);
  }

  /**
   * Remove every expired notification, whoever it is for: the daily sweep.
   *
   * @returns {Promise<{scanned: number, deleted: number}>}
   */
  async sweepExpired() {
    const docs = this.documents;
    const now = this.now();
    let scanned = 0;
    let deleted = 0;
    // One walk (`scan` where the store has it): paging `list` re-reads the
    // whole namespace for each page on the filesystem. Deletes wait for the
    // walk to end, so they never change what it walks.
    const expired = [];
    for await (const doc of walkDocuments(docs, NOTIFICATIONS_NAMESPACE, { limit: 500 })) {
      scanned += 1;
      const expiresAt = Date.parse(doc.data?.expiresAt);
      // A record without a readable expiry is older than any rule: it goes.
      if (!Number.isFinite(expiresAt) || expiresAt <= now) {
        expired.push({ key: doc.key, record: doc.data || null });
      }
    }
    for (const { key, record } of expired) {
      await docs.delete(NOTIFICATIONS_NAMESPACE, key);
      // An expired notice the person never read must not hold a queue slot.
      await this.afterRemoval(key, record);
      deleted += 1;
    }
    return { scanned, deleted };
  }

  /**
   * Remove everything of a person: notifications, markers and state. For the
   * cleanup of a deleted user.
   *
   * @param {string} ownerId
   * @returns {Promise<{removed: number}>}
   */
  async forgetOwner(ownerId) {
    const docs = this.documents;
    let removed = 0;
    for (const ns of [NOTIFICATIONS_NAMESPACE, NOTIFICATION_DEDUPE_NAMESPACE]) {
      let cursor;
      const keys = [];
      do {
        const page = await docs.list(ns, { ownerId, limit: 1000, cursor, includeData: false });
        for (const doc of page.items) keys.push(doc.key);
        cursor = page.nextCursor;
      } while (cursor);
      for (const key of keys) {
        if (await docs.delete(ns, key)) removed += 1;
      }
    }
    if (await docs.delete(NOTIFICATION_STATE_NAMESPACE, stateKey(ownerId))) removed += 1;
    return { removed };
  }
}

let defaultStore = null;
/** The settings digest `defaultStore` was built from; null for a store set by a test. */
let defaultStoreSignature = null;

/**
 * The process-wide repository: this store (filesystem) by default, or the one
 * `platform.notifications.storage` chooses (`repositories/index.js`). Rebuilt
 * when those settings change, so a change on Admin → System → OpenSearch
 * applies without a restart.
 */
export function getNotificationStore() {
  if (defaultStore && defaultStoreSignature === null) return defaultStore;
  const config = notificationStorageConfig();
  const signature = notificationStorageSignature(config);
  if (!defaultStore || signature !== defaultStoreSignature) {
    defaultStore = createNotificationRepository(config);
    defaultStoreSignature = signature;
  }
  return defaultStore;
}

/** Replace the process-wide store (tests); `null` goes back to the configured one. */
export function setNotificationStore(store) {
  defaultStore = store;
  defaultStoreSignature = null;
}
