// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The notification repository that keeps iHub's notifications in iFinder's
 * Notification Center, by writing iFinder's OpenSearch indexes directly. A
 * person then sees them in iHub and in iFinder's bell alike, and a mark in one
 * shows in the other.
 *
 * This is the direct path until iFinder publishes targeted notifications over
 * HTTP (the TCC ticket in `concepts/notification-center/`). Writing another
 * service's indexes means copying the rules iFinder's Java code enforces; each
 * copy is marked "iFinder:" below, and `concepts/notification-center/opensearch-storage.md` lists
 * them:
 *
 * - `activeFrom` is always set (to the creation time), dates are ISO strings,
 *   exact range bounds are epoch millis.
 * - The state document is the person's, its id their user id; it is written
 *   with `if_seq_no`/`if_primary_term`, without refresh, and read in real time.
 * - A state document over {@link PRUNE_THRESHOLD} entries drops those whose
 *   notification is gone or expired on its next write.
 * - A TARGETED notification is deleted once every recipient dismissed it,
 *   conditional on the version read before.
 * - Notification writes wait for the refresh, so the next list shows them.
 *
 * What iFinder has no field for stays in the local store: mutes and the marks
 * on iHub's own announcements. iFinder has no "mark all as read" time either:
 * such a mark becomes one read mark per notification it covers, and "mark
 * unread" removes the read mark.
 *
 * Same interface as `NotificationStore` (the filesystem repository).
 *
 * @module services/notifications/repositories/OpenSearchNotificationRepository
 */
import { randomInt } from 'node:crypto';
import { MAX_PAGE, MAX_PER_OWNER, RETENTION_DAYS, markIdsRead } from '../NotificationStore.js';
import { releaseNotices } from '../noticeRelease.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import { OpenSearchError, segment } from './openSearchClient.js';
import {
  IFINDER_NOTIFICATIONS_INDEX,
  IFINDER_STATES_INDEX,
  IHUB_TYPE_PREFIX,
  PRUNE_THRESHOLD,
  fromIFinderDocument,
  isIHubNotificationId,
  notificationIdOf,
  statesFromDocument,
  statesToDocument,
  toIFinderDocument
} from './ifinderDocuments.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** iFinder: a person's own concurrent requests are all that compete for their state document. */
const STATE_TRIES = 10;
const BACK_OFF_MS = 20;

/** iFinder: a conditional delete is tried again on a newer version this often. */
const DELETE_TRIES = 3;

/** iFinder: the mget of recipients' states starts small and doubles up to this. */
const FIRST_MGET = 50;
const MAX_MGET = 1000;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function encodeCursor(sort) {
  return Buffer.from(JSON.stringify(sort)).toString('base64url');
}

function decodeCursor(cursor) {
  if (!cursor) return undefined;
  try {
    const sort = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    if (Array.isArray(sort) && sort.length === 2) return sort;
  } catch {
    // fall through
  }
  throw new ServiceError('VALIDATION_FAILED', 'The cursor is not valid', {
    details: [{ path: ['cursor'], message: 'not a cursor of this list' }]
  });
}

function sameJson(a, b) {
  return JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
}

/**
 * A person's iFinder marks after a change: read marks for every id in `read`
 * (and none for an id that left it, which is "mark unread"), a dismissal for
 * every id in `removed`. Answers the new marks, the ids whose mark changed and
 * those dismissed just now.
 *
 * @param {Map<string, {readAt: string|null, dismissedAt: string|null}>} current
 * @param {Set<string>} read
 * @param {Set<string>} removed
 * @param {string} at - The time of the new marks
 */
export function applyMarks(current, read, removed, at) {
  const states = new Map([...current].map(([id, mark]) => [id, { ...mark }]));
  const touched = new Set();
  const newlyDismissed = [];
  const markOf = id => states.get(id) || { readAt: null, dismissedAt: null };
  for (const id of read) {
    if (!markOf(id).readAt) {
      states.set(id, { ...markOf(id), readAt: at });
      touched.add(id);
    }
  }
  for (const [id, mark] of states) {
    if (!mark.readAt || read.has(id)) continue;
    // Marked unread again: iFinder's API cannot do this, its document can.
    if (mark.dismissedAt) states.set(id, { ...mark, readAt: null });
    else states.delete(id);
    touched.add(id);
  }
  for (const id of removed) {
    if (!markOf(id).dismissedAt) {
      states.set(id, { ...markOf(id), dismissedAt: at });
      touched.add(id);
      newlyDismissed.push(id);
    }
  }
  return { states, touched, newlyDismissed };
}

/**
 * @param {Object} options
 * @param {{request: Function}} options.client - From `createOpenSearchClient`
 * @param {Object} options.local - The filesystem repository, for mutes and announcement marks
 * @param {string} [options.notificationsIndex]
 * @param {string} [options.statesIndex]
 * @param {number} [options.maxPerOwner]
 * @param {() => number} [options.now]
 */
export class OpenSearchNotificationRepository {
  constructor({
    client,
    local,
    notificationsIndex = IFINDER_NOTIFICATIONS_INDEX,
    statesIndex = IFINDER_STATES_INDEX,
    maxPerOwner = MAX_PER_OWNER,
    now = Date.now,
    noticeDeps = {}
  }) {
    this.client = client;
    this.local = local;
    this.notificationsIndex = notificationsIndex;
    this.statesIndex = statesIndex;
    this.maxPerOwner = maxPerOwner;
    this.now = now;
    this.noticeDeps = noticeDeps;
  }

  isAvailable() {
    return true;
  }

  /** The filter of a person's iHub notifications, before time and dismissals. */
  ownedBy(ownerId) {
    return [
      { term: { scope: 'TARGETED' } },
      { term: { recipientUserIds: ownerId } },
      { prefix: { type: IHUB_TYPE_PREFIX } }
    ];
  }

  /** iFinder: shown from `activeFrom` on, until `expiresAt` if it has one. */
  visibleAt(nowMs) {
    return [
      { range: { activeFrom: { lte: nowMs } } },
      {
        bool: {
          should: [
            { bool: { must_not: { exists: { field: 'expiresAt' } } } },
            { range: { expiresAt: { gt: nowMs } } }
          ],
          minimum_should_match: 1
        }
      }
    ];
  }

  /**
   * Store a notification for one event, once: the id comes from the event, and
   * the write is create-only.
   */
  async create(fields) {
    const createdAtMs = this.now();
    const id = notificationIdOf(fields.ownerId, fields.dedupeKey);
    const record = {
      ...fields,
      v: 1,
      id,
      key: id,
      createdAt: new Date(createdAtMs).toISOString(),
      expiresAt: new Date(createdAtMs + RETENTION_DAYS * DAY_MS).toISOString()
    };
    const { status } = await this.client.request(
      'PUT',
      `/${segment(this.notificationsIndex)}/_create/${segment(id)}`,
      {
        // iFinder: publishers wait for the refresh, so the next list shows it.
        query: { refresh: 'wait_for' },
        body: toIFinderDocument(record),
        accept: [200, 201, 409]
      }
    );
    if (status === 409) return { created: false, reason: 'duplicate' };
    await this.trim(fields.ownerId).catch(() => {});
    return { created: true, record };
  }

  /** One page of a person's notifications, newest first, without expired and dismissed ones. */
  async list(ownerId, { limit = 50, cursor } = {}) {
    const page = Math.max(1, Math.min(MAX_PAGE, Number(limit) || 50));
    const after = decodeCursor(cursor);
    const remote = await this.getRemoteState(ownerId);
    const dismissed = [...remote.states].filter(([, s]) => s.dismissedAt).map(([id]) => id);
    const query = {
      bool: {
        filter: [...this.ownedBy(ownerId), ...this.visibleAt(this.now())],
        ...(dismissed.length ? { must_not: [{ terms: { id: dismissed } }] } : {})
      }
    };
    const { body } = await this.client.request(
      'POST',
      `/${segment(this.notificationsIndex)}/_search`,
      {
        body: {
          query,
          size: page + 1,
          track_total_hits: false,
          sort: [{ activeFrom: 'desc' }, { id: 'desc' }],
          ...(after ? { search_after: after } : {})
        }
      }
    );
    const hits = body?.hits?.hits || [];
    const items = [];
    for (const hit of hits.slice(0, page)) {
      const record = fromIFinderDocument(hit._source, ownerId);
      if (record) items.push(record);
    }
    const nextCursor = hits.length > page ? encodeCursor(hits[page - 1].sort) : null;
    return { items, nextCursor };
  }

  /** All notifications a person keeps, newest first. */
  async listAll(ownerId) {
    const all = [];
    let cursor;
    for (let pages = 0; pages < Math.ceil(this.maxPerOwner / MAX_PAGE) + 1; pages += 1) {
      const { items, nextCursor } = await this.list(ownerId, { limit: MAX_PAGE, cursor });
      all.push(...items);
      if (!nextCursor) break;
      cursor = nextCursor;
    }
    return all;
  }

  /** As `NotificationStore#markSourceRead`. */
  async markSourceRead(ownerId, source, { chatId } = {}) {
    const [items, state] = await Promise.all([this.listAll(ownerId), this.getState(ownerId)]);
    const marked = items
      .filter(record => record.source?.type === source.type && record.source?.id === source.id)
      .filter(record => !chatId || record.params?.chatId === chatId)
      .filter(record => !state.read.includes(record.id));
    if (marked.length === 0) return [];
    await this.updateState(ownerId, current =>
      markIdsRead(
        current,
        marked.map(record => record.id)
      )
    );
    return marked;
  }

  /** One notification of a person, or null. */
  async findById(ownerId, id) {
    const doc = await this.getNotification(id);
    if (!doc) return null;
    const record = fromIFinderDocument(doc.source, ownerId);
    if (!record) return null;
    if (record.expiresAt && Date.parse(record.expiresAt) <= this.now()) return null;
    return record;
  }

  /** The stored document with its version, or null. */
  async getNotification(id) {
    const { status, body } = await this.client.request(
      'GET',
      `/${segment(this.notificationsIndex)}/_doc/${segment(id)}`,
      { accept: [200, 404] }
    );
    if (status === 404 || !body?.found) return null;
    return { source: body._source, seqNo: body._seq_no, primaryTerm: body._primary_term };
  }

  /** The person's state document with its version: marks by notification id. */
  async getRemoteState(ownerId) {
    const { status, body } = await this.client.request(
      'GET',
      `/${segment(this.statesIndex)}/_doc/${segment(ownerId)}`,
      // iFinder: state writes do not refresh, so reads are real-time GETs.
      { query: { realtime: true }, accept: [200, 404] }
    );
    if (status === 404 || !body?.found) return { states: new Map(), version: null };
    return {
      states: statesFromDocument(body._source),
      version: { seqNo: body._seq_no, primaryTerm: body._primary_term }
    };
  }

  /** A person's state in the shape of `NotificationStore#getState`. */
  async getState(ownerId) {
    const [remote, local] = await Promise.all([
      this.getRemoteState(ownerId),
      this.local.getState(ownerId)
    ]);
    return this.merge(remote, local);
  }

  merge(remote, local) {
    const read = [];
    const removed = [];
    for (const [id, { readAt, dismissedAt }] of remote.states) {
      if (readAt) read.push(id);
      if (dismissedAt) removed.push(id);
    }
    return {
      v: 1,
      readUpTo: null,
      read,
      unread: [],
      removed,
      mutes: local.mutes || {},
      announcements: local.announcements || {}
    };
  }

  /**
   * Change a person's state. Read and removed marks go to their iFinder state
   * document, by compare-and-set; mutes and announcement marks go to the
   * local store. A "mark all" time becomes one read mark per notification it
   * covers.
   */
  async updateState(ownerId, change) {
    for (let attempt = 0; attempt < STATE_TRIES; attempt += 1) {
      const [remote, local] = await Promise.all([
        this.getRemoteState(ownerId),
        this.local.getState(ownerId)
      ]);
      const current = this.merge(remote, local);
      const next = change(structuredClone(current));
      const read = new Set(next.read || []);
      for (const id of await this.coveredByReadUpTo(ownerId, next)) read.add(id);
      const at = new Date(this.now()).toISOString();
      const { states, touched, newlyDismissed } = applyMarks(
        remote.states,
        read,
        new Set(next.removed || []),
        at
      );
      if (touched.size > 0) {
        if (states.size > PRUNE_THRESHOLD) await this.prune(states, touched);
        const written = await this.writeRemoteState(ownerId, states, remote.version);
        if (!written) {
          await sleep(randomInt(1, BACK_OFF_MS * (attempt + 1) + 1));
          continue;
        }
      }
      if (
        !sameJson(next.mutes, current.mutes) ||
        !sameJson(next.announcements, current.announcements)
      ) {
        // Run the change again on the fresh local state: two requests at once
        // (marking several announcements read) must not drop each other's mark.
        const saved = await this.local.updateState(ownerId, fresh => {
          const redo = change(structuredClone(this.merge(remote, fresh)));
          return {
            ...fresh,
            mutes: { ...redo.mutes },
            announcements: { ...redo.announcements }
          };
        });
        if (saved) {
          next.mutes = saved.mutes;
          next.announcements = saved.announcements;
        }
      }
      for (const id of newlyDismissed) await this.deleteIfAllDismissed(id, ownerId);
      return {
        ...this.merge({ states }, next),
        mutes: next.mutes || {},
        announcements: next.announcements || {}
      };
    }
    throw new Error('The notification state kept being changed concurrently');
  }

  /**
   * The person's notifications a "mark all as read" time covers, without those
   * marked unread again since: iFinder has no such time, only read marks.
   */
  async coveredByReadUpTo(ownerId, next) {
    if (!next.readUpTo) return [];
    const upTo = Date.parse(next.readUpTo);
    const unread = new Set(next.unread || []);
    return (await this.listAll(ownerId))
      .filter(record => Date.parse(record.createdAt) <= upTo && !unread.has(record.id))
      .map(record => record.id);
  }

  /**
   * iFinder: keep only the marks of notifications that still exist and have
   * not expired, and those just set.
   */
  async prune(states, keep) {
    const ids = [...states.keys()];
    const alive = new Set();
    for (let from = 0; from < ids.length; from += 1000) {
      const batch = ids.slice(from, from + 1000);
      const { body } = await this.client.request(
        'POST',
        `/${segment(this.notificationsIndex)}/_search`,
        {
          body: {
            query: {
              bool: {
                filter: [
                  { terms: { id: batch } },
                  {
                    bool: {
                      should: [
                        { bool: { must_not: { exists: { field: 'expiresAt' } } } },
                        { range: { expiresAt: { gt: this.now() } } }
                      ],
                      minimum_should_match: 1
                    }
                  }
                ]
              }
            },
            size: batch.length,
            _source: false,
            track_total_hits: false
          }
        }
      );
      for (const hit of body?.hits?.hits || []) alive.add(hit._id);
    }
    for (const id of ids) {
      if (!alive.has(id) && !keep.has(id)) states.delete(id);
    }
  }

  /** Write the state document if it is still at `version`; false when another write came first. */
  async writeRemoteState(ownerId, states, version) {
    const path = `/${segment(this.statesIndex)}/_doc/${segment(ownerId)}`;
    const query = version
      ? { if_seq_no: version.seqNo, if_primary_term: version.primaryTerm, refresh: 'false' }
      : { op_type: 'create', refresh: 'false' };
    const { status } = await this.client.request('PUT', path, {
      query,
      body: statesToDocument(ownerId, states),
      accept: [200, 201, 409]
    });
    return status !== 409;
  }

  /**
   * iFinder: a TARGETED notification goes once its last recipient dismissed
   * it. Checked after the dismissal was written, and deleted only at the
   * version read, so a replace with new recipients is checked again.
   */
  async deleteIfAllDismissed(id, dismissedBy) {
    let doc = await this.getNotification(id);
    for (let attempt = 0; attempt < DELETE_TRIES && doc; attempt += 1) {
      if (doc.source.scope !== 'TARGETED') return false;
      const others = (doc.source.recipientUserIds || []).filter(user => user !== dismissedBy);
      if (!(await this.allDismissed(others, id))) return false;
      const { status } = await this.client.request(
        'DELETE',
        `/${segment(this.notificationsIndex)}/_doc/${segment(id)}`,
        {
          query: { if_seq_no: doc.seqNo, if_primary_term: doc.primaryTerm, refresh: 'wait_for' },
          accept: [200, 404, 409]
        }
      );
      if (status === 200) return true;
      doc = await this.getNotification(id);
    }
    return false;
  }

  /** Whether all these users dismissed the notification, read in real time. */
  async allDismissed(userIds, id) {
    let size = FIRST_MGET;
    for (let from = 0; from < userIds.length; from += size, size = Math.min(size * 2, MAX_MGET)) {
      const batch = userIds.slice(from, from + size);
      const { body } = await this.client.request('POST', `/${segment(this.statesIndex)}/_mget`, {
        query: { realtime: true, _source_includes: 'dismissed' },
        body: { ids: batch }
      });
      for (const doc of body?.docs || []) {
        if (doc.error) throw new OpenSearchError(500, doc.error.type);
        if (!doc.found || !(doc._source?.dismissed || []).includes(id)) return false;
      }
    }
    return true;
  }

  /** Remove a person's oldest iHub notifications past the cap, and release their notices. */
  async trim(ownerId) {
    const { body } = await this.client.request(
      'POST',
      `/${segment(this.notificationsIndex)}/_search`,
      {
        body: {
          query: { bool: { filter: this.ownedBy(ownerId) } },
          sort: [{ activeFrom: 'desc' }, { id: 'desc' }],
          from: this.maxPerOwner,
          size: 1000,
          track_total_hits: false
        }
      }
    );
    return this.removeHits(body?.hits?.hits || []);
  }

  /**
   * Remove every expired iHub notification, and release the notices among
   * them. iFinder's cleanup job deletes expired targeted notifications too
   * where the Utilities Service runs, without releasing notices: those stay
   * in the follow-up queue until it ages them out.
   */
  async sweepExpired() {
    let deleted = 0;
    for (;;) {
      const { body } = await this.client.request(
        'POST',
        `/${segment(this.notificationsIndex)}/_search`,
        {
          body: {
            query: {
              bool: {
                filter: [
                  { term: { scope: 'TARGETED' } },
                  { prefix: { type: IHUB_TYPE_PREFIX } },
                  // iFinder: exact bounds as epoch millis.
                  { range: { expiresAt: { lte: this.now() } } }
                ]
              }
            },
            size: 1000,
            track_total_hits: false
          }
        }
      );
      const hits = body?.hits?.hits || [];
      if (hits.length === 0) break;
      const removed = await this.removeHits(hits);
      deleted += removed;
      if (removed === 0) break;
    }
    return { scanned: deleted, deleted };
  }

  /** Delete these search hits, then release the notices among them (as the local store does). */
  async removeHits(hits) {
    if (hits.length === 0) return 0;
    const deleted = await this.deleteByQuery({
      bool: { filter: [{ terms: { id: hits.map(hit => hit._id) } }] }
    });
    const byOwner = new Map();
    for (const hit of hits) {
      for (const ownerId of hit._source?.recipientUserIds || []) {
        const record = fromIFinderDocument(hit._source, ownerId);
        if (!record) continue;
        if (!byOwner.has(ownerId)) byOwner.set(ownerId, []);
        byOwner.get(ownerId).push(record);
      }
    }
    for (const [ownerId, records] of byOwner) {
      await releaseNotices(ownerId, records, this.noticeDeps);
    }
    return deleted;
  }

  /**
   * Remove everything iHub keeps of a person: their iHub notifications, iHub's
   * marks in their state document, their mutes. Their marks on iFinder's own
   * notifications stay; the document goes only when nothing else is left.
   */
  async forgetOwner(ownerId) {
    let removed = await this.deleteByQuery({ bool: { filter: this.ownedBy(ownerId) } });
    if (await this.forgetIHubMarks(ownerId)) removed += 1;
    const local = await this.local.forgetOwner(ownerId);
    return { removed: removed + (local?.removed || 0) };
  }

  /** Drop iHub's marks from a person's state document; true when any were there. */
  async forgetIHubMarks(ownerId) {
    const path = `/${segment(this.statesIndex)}/_doc/${segment(ownerId)}`;
    for (let attempt = 0; attempt < STATE_TRIES; attempt += 1) {
      const { states, version } = await this.getRemoteState(ownerId);
      if (!version) return false;
      const kept = new Map([...states].filter(([id]) => !isIHubNotificationId(id)));
      if (kept.size === states.size) return false;
      const conditional = { if_seq_no: version.seqNo, if_primary_term: version.primaryTerm };
      const { status } =
        kept.size === 0
          ? await this.client.request('DELETE', path, {
              query: conditional,
              accept: [200, 404, 409]
            })
          : await this.client.request('PUT', path, {
              query: { ...conditional, refresh: 'false' },
              body: statesToDocument(ownerId, kept),
              accept: [200, 201, 409]
            });
      if (status !== 409) return true;
      await sleep(randomInt(1, BACK_OFF_MS * (attempt + 1) + 1));
    }
    throw new Error('The notification state kept being changed concurrently');
  }

  async deleteByQuery(query) {
    const { body } = await this.client.request(
      'POST',
      `/${segment(this.notificationsIndex)}/_delete_by_query`,
      { query: { conflicts: 'proceed', refresh: 'true' }, body: { query } }
    );
    return body?.deleted || 0;
  }
}
