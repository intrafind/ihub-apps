// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The notification center's API: the caller's own notifications, and what
 * they read, removed or muted.
 *
 *   GET    /api/notifications                         the caller's notifications, newest first
 *   GET    /api/notifications/_summary                how many are unread, and the newest id
 *   POST   /api/notifications/_mark-read              mark some read (`ids`), or all up to a time (`upTo`)
 *   POST   /api/notifications/{id}/_mark-unread       mark one unread again
 *   DELETE /api/notifications/{id}                    remove one from the caller's list
 *   GET    /api/notification-mutes                           the caller's mutes
 *   PUT    /api/notification-mutes/{sourceType}/{sourceId}   mute a task, chat or project
 *   DELETE /api/notification-mutes/{sourceType}/{sourceId}   unmute it
 *   GET    /api/announcements                         the announcements shown to the caller now
 *   POST   /api/announcements/{id}/_mark-read         read one
 *   POST   /api/announcements/{id}/_hide              hide one (a banner the caller closed)
 *
 * Nothing in a request names whose notifications these are: every call reads
 * and writes the caller's own. Behind the feature `notifications`, signed-in
 * people only.
 *
 * What is waiting for the person (an approval, a question) is not here: the
 * bell reads it live from `GET /api/runs`, so the two can never disagree.
 *
 * @module routes/notifications
 */
import { requireFeature } from '../featureRegistry.js';
import { authRequired } from '../middleware/authRequired.js';
import { buildServerPath } from '../utils/basePath.js';
import { ServiceError } from '../utils/ServiceError.js';
import { limitFrom } from '../utils/pagination.js';
import { isAnonymousUser } from '../services/loop/runIdentity.js';
import { MUTE_MODES } from '../../shared/notifications/kinds.js';
import {
  markIdsRead,
  NotificationStore,
  getNotificationStore
} from '../services/notifications/NotificationStore.js';
import { NOTIFICATIONS_FEATURE, muteKey } from '../services/notifications/notify.js';
import { getAnnouncementStore } from '../services/notifications/AnnouncementStore.js';
import { releaseNotices } from '../services/notifications/noticeRelease.js';
import { effectiveGroups } from '../services/prompts/userPromptAccess.js';
import {
  IFINDER_ID_PREFIX,
  ifinderAnnouncementsFor,
  markIFinderAnnouncement
} from '../services/notifications/ifinderAnnouncements.js';

const ID = /^[0-9a-f-]{36}$/;
/** A full RFC 3339 time with a zone (`Z` or an offset); a date alone is not one. */
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/i;

/** A full RFC 3339 time with a date that exists (no 30 February). */
function isTimestamp(value) {
  const match = typeof value === 'string' ? RFC3339.exec(value) : null;
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}
const LANGUAGE = /^[a-z]{2}(-[A-Za-z]{2})?$/;

/** The language the caller reads in: `?language=`, else the first of `Accept-Language`, else en. */
export function languageOf(req) {
  const asked = typeof req.query?.language === 'string' ? req.query.language : '';
  if (LANGUAGE.test(asked)) return asked.slice(0, 2);
  const header = String(req.headers?.['accept-language'] || '')
    .split(',')[0]
    .trim();
  return LANGUAGE.test(header) ? header.slice(0, 2) : 'en';
}
const SOURCE_TYPE = /^[a-z][a-z0-9_-]{0,39}$/;
const SOURCE_ID = /^[A-Za-z0-9_.:-]{1,200}$/;

/** The most ids one mark-read call takes. */
const MAX_IDS = 200;

function callerOf(req) {
  if (isAnonymousUser(req.user)) {
    throw new ServiceError('FORBIDDEN', 'Notifications are for signed-in people');
  }
  return String(req.user.id);
}

function assertNotificationId(id) {
  if (typeof id !== 'string' || !ID.test(id)) {
    throw new ServiceError('NOTIFICATION_NOT_FOUND', 'No such notification');
  }
}

/** An announcement as a reader sees it: both languages, and what the reader did with it. */
export function announcementView(announcement, state) {
  const mark = state.announcements?.[announcement.id] || null;
  return {
    id: announcement.id,
    source: 'ihub',
    level: announcement.level,
    title: announcement.title || null,
    text: announcement.text,
    link: announcement.link || null,
    startsAt: announcement.startsAt,
    endsAt: announcement.endsAt,
    read: mark !== null,
    hidden: mark === 'hidden'
  };
}

/** A notification as the client sees it: with `read`, without the storage fields. */
export function notificationView(record, state) {
  const view = {
    id: record.id,
    kind: record.kind,
    textKey: record.textKey,
    params: record.params || {},
    text: record.fallback,
    link: record.link || null,
    source: record.source,
    groupKey: record.groupKey || null,
    createdAt: record.createdAt,
    read: NotificationStore.isRead(record, state)
  };
  if (record.modelText) view.modelText = record.modelText;
  return view;
}

/**
 * @param {import('express').Express} app
 * @param {Object} [deps]
 * @param {NotificationStore} [deps.store] - tests
 * @param {() => number} [deps.now] - tests
 */
export default function registerNotificationRoutes(app, deps = {}) {
  const storeOf = () => deps.store || getNotificationStore();
  const announcementsOf = () => deps.announcements || getAnnouncementStore();
  const activeAnnouncements = req => announcementsOf().activeFor(effectiveGroups(req.user));
  const ifinder = deps.ifinder || { list: ifinderAnnouncementsFor, mark: markIFinderAnnouncement };
  // iFinder's announcements, or none when iFinder is off or does not answer.
  const ifinderOf = req => ifinder.list(req.user, { language: languageOf(req) });
  const now = () => (deps.now ? deps.now() : Date.now());
  const guard = [authRequired, requireFeature(NOTIFICATIONS_FEATURE)];
  // Notices the caller read in the list are seen in the follow-up queue too.
  // After the answer's write and never failing it.
  const releaseRead = async (ownerId, pick) => {
    try {
      await releaseNotices(ownerId, pick(await storeOf().listAll(ownerId)), deps);
    } catch {
      // releaseNotices logs; a failed list leaves the events for the next read
    }
  };

  /**
   * @swagger
   * /api/notifications:
   *   get:
   *     summary: List the caller's notifications
   *     description: >-
   *       Newest first, without expired and removed ones. Each item is `{ id, kind, textKey,
   *       params, text, link, source, groupKey, createdAt, read }`, plus `modelText` for a
   *       message a task wrote. `text` is the English fallback of `textKey`. With
   *       `state=unread` only unread ones are returned. Behind the feature `notifications`.
   *     tags: [Notifications]
   *     parameters:
   *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100, default: 50 } }
   *       - { in: query, name: cursor, schema: { type: string } }
   *       - { in: query, name: state, schema: { type: string, enum: [unread] } }
   *     responses:
   *       200: { description: '`{ items, nextCursor }`' }
   *       400: { description: The cursor or a parameter is not valid }
   *       403: { description: An anonymous caller, or the feature is off (FEATURE_DISABLED) }
   */
  app.get(buildServerPath('/api/notifications'), ...guard, async (req, res) => {
    const ownerId = callerOf(req);
    if (req.query.state !== undefined && req.query.state !== 'unread') {
      throw new ServiceError('VALIDATION_FAILED', "state must be 'unread'");
    }
    const store = storeOf();
    const limit = limitFrom(req.query.limit, { fallback: 50, max: 100 });
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const [page, state] = await Promise.all([
      store.list(ownerId, { limit, cursor }),
      store.getState(ownerId)
    ]);
    let items = page.items.map(record => notificationView(record, state));
    if (req.query.state === 'unread') items = items.filter(item => !item.read);
    res.set('Cache-Control', 'private, no-store');
    res.json({ items, nextCursor: page.nextCursor });
  });

  /**
   * @swagger
   * /api/notifications/_summary:
   *   get:
   *     summary: How many of the caller's notifications are unread
   *     description: >-
   *       `{ unread, latestId }`: the unread count of every notification the caller keeps and of the
   *       announcements shown now, and the id of the newest notification, so a client asks for
   *       the list only when it changed.
   *     tags: [Notifications]
   *     parameters:
   *       - { in: query, name: language, schema: { type: string, example: de } }
   *     responses:
   *       200: { description: '`{ unread, latestId }`' }
   */
  app.get(buildServerPath('/api/notifications/_summary'), ...guard, async (req, res) => {
    const ownerId = callerOf(req);
    const store = storeOf();
    const [items, state, announcements, fromIFinder] = await Promise.all([
      store.listAll(ownerId),
      store.getState(ownerId),
      activeAnnouncements(req),
      ifinderOf(req)
    ]);
    const unreadAnnouncements = [
      ...announcements.filter(item => !state.announcements[item.id]),
      ...fromIFinder.filter(item => !item.read)
    ];
    res.set('Cache-Control', 'private, no-store');
    res.json({
      unread:
        items.filter(record => !NotificationStore.isRead(record, state)).length +
        unreadAnnouncements.length,
      latestId: items[0]?.id ?? null
    });
  });

  /**
   * @swagger
   * /api/notifications/_mark-read:
   *   post:
   *     summary: Mark notifications as read
   *     description: >-
   *       `{ ids: [...] }` marks those, `{ upTo: <RFC 3339 time> }` marks every notification
   *       created up to that time ("Mark all as read"). Ids that are not the caller's change
   *       nothing.
   *     tags: [Notifications]
   *     responses:
   *       204: { description: Marked }
   *       400: { description: Neither `ids` nor a valid `upTo` }
   */
  app.post(buildServerPath('/api/notifications/_mark-read'), ...guard, async (req, res) => {
    const ownerId = callerOf(req);
    const { ids, upTo } = req.body || {};
    if (Array.isArray(ids)) {
      if (ids.length > MAX_IDS || ids.some(id => typeof id !== 'string' || !ID.test(id))) {
        throw new ServiceError(
          'VALIDATION_FAILED',
          `ids must be up to ${MAX_IDS} notification ids`
        );
      }
      const store = storeOf();
      // Only ids of notifications the caller keeps go into their state.
      const kept = new Set((await store.listAll(ownerId)).map(record => record.id));
      const owned = ids.filter(id => kept.has(id));
      if (owned.length) await store.updateState(ownerId, state => markIdsRead(state, owned));
      const wanted = new Set(owned);
      void releaseRead(ownerId, records => records.filter(record => wanted.has(record.id)));
    } else if (isTimestamp(upTo) && Number.isFinite(Date.parse(upTo))) {
      const at = new Date(Math.min(Date.parse(upTo), now())).toISOString();
      const store = storeOf();
      const covered = new Set(
        (await store.listAll(ownerId))
          .filter(record => Date.parse(record.createdAt) <= Date.parse(at))
          .map(record => record.id)
      );
      await store.updateState(ownerId, state => {
        // The mark only moves forward. Moved, it covers every one marked unread
        // again before it, so those exceptions go. Not moved, the exceptions
        // created up to the given time still go: the caller read them.
        const moves = !state.readUpTo || Date.parse(state.readUpTo) <= Date.parse(at);
        return {
          ...state,
          readUpTo: moves ? at : state.readUpTo,
          unread: moves ? [] : state.unread.filter(id => !covered.has(id))
        };
      });
      void releaseRead(ownerId, records =>
        records.filter(record => Date.parse(record.createdAt) <= Date.parse(at))
      );
    } else {
      throw new ServiceError('VALIDATION_FAILED', 'Send ids or upTo');
    }
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/notifications/{id}/_mark-unread:
   *   post:
   *     summary: Mark one notification as unread again
   *     tags: [Notifications]
   *     responses:
   *       204: { description: Marked }
   *       404: { description: No notification of the caller has this id (NOTIFICATION_NOT_FOUND) }
   */
  app.post(buildServerPath('/api/notifications/:id/_mark-unread'), ...guard, async (req, res) => {
    const ownerId = callerOf(req);
    assertNotificationId(req.params.id);
    const store = storeOf();
    const record = await store.findById(ownerId, req.params.id);
    if (!record) throw new ServiceError('NOTIFICATION_NOT_FOUND', 'No such notification');
    const at = Date.parse(record.createdAt);
    await store.updateState(ownerId, state => {
      const read = state.read.filter(id => id !== record.id);
      // Under a "mark all" time the record counts as read: it becomes an
      // exception to that time, and every other one stays as it is.
      const underMark = state.readUpTo && at <= Date.parse(state.readUpTo);
      return {
        ...state,
        read,
        unread: underMark ? [...new Set([...state.unread, record.id])] : state.unread
      };
    });
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/notifications/{id}:
   *   delete:
   *     summary: Remove one notification from the caller's list
   *     tags: [Notifications]
   *     responses:
   *       204: { description: Removed }
   *       404: { description: No notification of the caller has this id (NOTIFICATION_NOT_FOUND) }
   */
  app.delete(buildServerPath('/api/notifications/:id'), ...guard, async (req, res) => {
    const ownerId = callerOf(req);
    assertNotificationId(req.params.id);
    const store = storeOf();
    const record = await store.findById(ownerId, req.params.id);
    if (!record) throw new ServiceError('NOTIFICATION_NOT_FOUND', 'No such notification');
    await store.updateState(ownerId, state => ({
      ...state,
      removed: [...new Set([...state.removed, record.id])]
    }));
    void releaseNotices(ownerId, [record], deps);
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/notification-mutes/{sourceType}/{sourceId}:
   *   put:
   *     summary: Choose which notifications of one task, chat or project the caller gets
   *     description: >-
   *       Body `{ mode }`: `all` (every one), `failures` (only failures) or `never`.
   *     tags: [Notifications]
   *     responses:
   *       204: { description: Saved }
   *       400: { description: Not a valid source or mode }
   *   delete:
   *     summary: Get every notification of the source again
   *     tags: [Notifications]
   *     responses:
   *       204: { description: Removed }
   */
  /**
   * @swagger
   * /api/notification-mutes:
   *   get:
   *     summary: The tasks, chats and projects the caller muted
   *     description: '`{ items: [{ sourceType, sourceId, mode }] }`, `mode` `failures` or `never`.'
   *     tags: [Notifications]
   *     responses:
   *       200: { description: '`{ items }`' }
   */
  app.get(buildServerPath('/api/notification-mutes'), ...guard, async (req, res) => {
    const state = await storeOf().getState(callerOf(req));
    const items = Object.entries(state.mutes || {}).map(([key, mode]) => {
      const at = key.indexOf(':');
      return { sourceType: key.slice(0, at), sourceId: key.slice(at + 1), mode };
    });
    res.set('Cache-Control', 'private, no-store');
    res.json({ items });
  });

  const mutePath = buildServerPath('/api/notification-mutes/:sourceType/:sourceId');
  const sourceOf = req => {
    const { sourceType, sourceId } = req.params;
    if (!SOURCE_TYPE.test(sourceType || '') || !SOURCE_ID.test(sourceId || '')) {
      throw new ServiceError('VALIDATION_FAILED', 'Not a valid source');
    }
    return { type: sourceType, id: sourceId };
  };
  app.put(mutePath, ...guard, async (req, res) => {
    const ownerId = callerOf(req);
    const source = sourceOf(req);
    const mode = req.body?.mode;
    if (!MUTE_MODES.includes(mode)) {
      throw new ServiceError('VALIDATION_FAILED', `mode must be one of ${MUTE_MODES.join(', ')}`);
    }
    await storeOf().updateState(ownerId, state => {
      const mutes = { ...state.mutes };
      if (mode === 'all') delete mutes[muteKey(source)];
      else mutes[muteKey(source)] = mode;
      return { ...state, mutes };
    });
    res.status(204).end();
  });
  app.delete(mutePath, ...guard, async (req, res) => {
    const ownerId = callerOf(req);
    const source = sourceOf(req);
    await storeOf().updateState(ownerId, state => {
      const mutes = { ...state.mutes };
      delete mutes[muteKey(source)];
      return { ...state, mutes };
    });
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/announcements:
   *   get:
   *     summary: The announcements shown to the caller now
   *     description: >-
   *       Active announcements for everyone or for one of the caller's groups, newest first.
   *       Each item is `{ id, source, level, text: { en, de }, link, startsAt, endsAt, read,
   *       hidden }`; `level` is `info` (pinned in the list) or `maintenance` (a banner).
   *       With iFinder connected, its admin announcements come too (`source: ifinder`, an
   *       optional `title`, `text` in the language asked for; ids start with `ifinder:`).
   *     parameters:
   *       - { in: query, name: language, schema: { type: string, example: de } }
   *     tags: [Notifications]
   *     responses:
   *       200: { description: '`{ items }`' }
   */
  app.get(buildServerPath('/api/announcements'), ...guard, async (req, res) => {
    const ownerId = callerOf(req);
    const [items, state, fromIFinder] = await Promise.all([
      activeAnnouncements(req),
      storeOf().getState(ownerId),
      ifinderOf(req)
    ]);
    const all = [...items.map(item => announcementView(item, state)), ...fromIFinder];
    all.sort((a, b) => Date.parse(b.startsAt || 0) - Date.parse(a.startsAt || 0));
    res.set('Cache-Control', 'private, no-store');
    res.json({ items: all });
  });

  const markAnnouncement = mark => async (req, res) => {
    const ownerId = callerOf(req);
    const { id } = req.params;
    if (typeof id === 'string' && id.startsWith(IFINDER_ID_PREFIX)) {
      // iFinder keeps who read or hid its announcements, for both products.
      const outcome = await ifinder.mark(req.user, id, mark);
      if (outcome === 'not_found') {
        throw new ServiceError('ANNOUNCEMENT_NOT_FOUND', 'No such announcement');
      }
      if (outcome !== 'done') {
        throw new ServiceError('UPSTREAM_ERROR', 'iFinder did not take the change; try again');
      }
      res.status(204).end();
      return;
    }
    const shown = (await activeAnnouncements(req)).find(item => item.id === id);
    if (!shown) throw new ServiceError('ANNOUNCEMENT_NOT_FOUND', 'No such announcement');
    await storeOf().updateState(ownerId, state => {
      const announcements = { ...state.announcements };
      // Hidden stays hidden when it is read again.
      const next = mark === 'hidden' || announcements[id] === 'hidden' ? 'hidden' : 'read';
      // Put last: past the cap, the oldest marks go first.
      delete announcements[id];
      announcements[id] = next;
      return { ...state, announcements };
    });
    res.status(204).end();
  };

  /**
   * @swagger
   * /api/announcements/{id}/_mark-read:
   *   post:
   *     summary: Mark an announcement read
   *     tags: [Notifications]
   *     responses:
   *       204: { description: Marked }
   *       404: { description: Not shown to the caller now (ANNOUNCEMENT_NOT_FOUND) }
   */
  app.post(
    buildServerPath('/api/announcements/:id/_mark-read'),
    ...guard,
    markAnnouncement('read')
  );

  /**
   * @swagger
   * /api/announcements/{id}/_hide:
   *   post:
   *     summary: Hide an announcement for the caller (a banner they closed); reads it too
   *     tags: [Notifications]
   *     responses:
   *       204: { description: Hidden }
   *       404: { description: Not shown to the caller now (ANNOUNCEMENT_NOT_FOUND) }
   */
  app.post(buildServerPath('/api/announcements/:id/_hide'), ...guard, markAnnouncement('hidden'));
}
