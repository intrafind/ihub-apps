// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Announcements: news for everyone or some groups, shown in the
 * notifications (`info`) or as a banner (`maintenance`) from a start to an end
 * time.
 *
 *   GET    /api/admin/announcements        every announcement, with read counts
 *   POST   /api/admin/announcements        create one             → 201 + Location
 *   PATCH  /api/admin/announcements/{id}   change one             → the announcement
 *   DELETE /api/admin/announcements/{id}   delete it for everyone → 204
 *   PUT    /api/admin/announcement-settings  `{ showIFinder }`: show iFinder's announcements
 *
 * Counts say how many people read or hid an announcement, from 5 up (`null`
 * below), never who. Every change is in the audit log. Behind the feature
 * `notifications`.
 *
 * @module routes/admin/announcements
 */
import { adminAuth } from '../../middleware/adminAuth.js';
import { requireFeature } from '../../featureRegistry.js';
import { buildServerPath } from '../../utils/basePath.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { logAudit } from '../../services/AuditLogService.js';
import { languageOf } from '../notifications.js';
import { sendCreated, segment } from '../../utils/created.js';
import {
  announcementInputSchema,
  announcementPatchSchema,
  getAnnouncementStore,
  isActive,
  shownCount
} from '../../services/notifications/AnnouncementStore.js';
import { NOTIFICATIONS_FEATURE } from '../../services/notifications/notify.js';
import configCache from '../../configCache.js';
import { updatePlatform } from '../../utils/platformConfigStore.js';
import { isIFinderConfigured } from '../../services/integrations/ifinderConfig.js';
import {
  ifinderAnnouncementsEnabled,
  ifinderAnnouncementsFor
} from '../../services/notifications/ifinderAnnouncements.js';

function parse(schema, body) {
  const result = schema.safeParse(body ?? {});
  if (!result.success) {
    throw new ServiceError('VALIDATION_FAILED', 'The announcement is not valid', {
      details: { issues: result.error.issues }
    });
  }
  return result.data;
}

function rethrow(error) {
  if (error?.code === 'VALIDATION_FAILED' && !(error instanceof ServiceError)) {
    throw new ServiceError(
      'VALIDATION_FAILED',
      error.message,
      error.issues ? { details: { issues: error.issues } } : undefined
    );
  }
  throw error;
}

/** An announcement as the admin sees it: with its state and counts. */
function adminView(announcement, counts, now) {
  const count = counts?.get(announcement.id) || { read: 0, hidden: 0 };
  let status = 'active';
  if (Date.parse(announcement.startsAt) > now) status = 'scheduled';
  else if (!isActive(announcement, now)) status = 'ended';
  return {
    ...announcement,
    status,
    readCount: shownCount(count.read),
    hiddenCount: shownCount(count.hidden)
  };
}

/**
 * @param {import('express').Express} app
 * @param {Object} [deps]
 * @param {import('../../services/notifications/AnnouncementStore.js').AnnouncementStore} [deps.store]
 */
export default function registerAdminAnnouncementRoutes(app, deps = {}) {
  const storeOf = () => deps.store || getAnnouncementStore();
  const ifinder = deps.ifinder || {
    configured: () => isIFinderConfigured(),
    enabled: () => ifinderAnnouncementsEnabled(),
    list: (user, options) => ifinderAnnouncementsFor(user, options)
  };
  const featureGuard = [requireFeature(NOTIFICATIONS_FEATURE)];
  const base = buildServerPath('/api/admin/announcements');

  /**
   * @swagger
   * /api/admin/announcements:
   *   get:
   *     summary: Every announcement, with how many read or hid it
   *     description: >-
   *       `{ items, ifinder: { enabled, items } }`, newest start first. Each item has `status`
   *       (`scheduled`, `active`, `ended`), `readCount` and `hiddenCount` (null below 5
   *       people). `ifinder.items` are iFinder's active announcements, read only.
   *     tags: [Admin - Announcements]
   *     responses:
   *       200: { description: '`{ items, ifinder }`' }
   *   post:
   *     summary: Create an announcement
   *     description: >-
   *       Body `{ text: { en, de }, link?: { url, label? }, level: info|maintenance,
   *       audience: { everyone } | { groups }, startsAt?, endsAt }`. The end is required.
   *     tags: [Admin - Announcements]
   *     responses:
   *       201: { description: The announcement, with `Location` }
   *       400: { description: Not valid (VALIDATION_FAILED) }
   */
  app.get(base, adminAuth, ...featureGuard, async (req, res) => {
    const store = storeOf();
    const enabled = ifinder.enabled();
    const [items, counts, fromIFinder] = await Promise.all([
      store.all(),
      store.counts(),
      // The admin's own view of iFinder's announcements, read only: they are
      // edited in iFinder. iFinder returns no counts.
      enabled ? ifinder.list(req.user, { fresh: true, language: languageOf(req) }) : []
    ]);
    const now = store.now();
    res.json({
      items: items.map(item => adminView(item, counts, now)),
      ifinder: {
        // iFinder is connected; `enabled`: and its announcements are shown.
        configured: ifinder.configured ? ifinder.configured() : enabled,
        enabled,
        items: fromIFinder
      }
    });
  });

  app.post(base, adminAuth, ...featureGuard, async (req, res) => {
    const input = parse(announcementInputSchema, req.body);
    const announcement = await storeOf().create(input).catch(rethrow);
    await logAudit({
      req,
      action: 'create',
      resource: 'announcement',
      resourceId: announcement.id,
      summary: `Created a ${announcement.level} announcement until ${announcement.endsAt}`
    });
    sendCreated(
      res,
      `/api/admin/announcements/${segment(announcement.id)}`,
      adminView(announcement, null, storeOf().now())
    );
  });

  /**
   * @swagger
   * /api/admin/announcements/{id}:
   *   patch:
   *     summary: Change an announcement
   *     tags: [Admin - Announcements]
   *     responses:
   *       200: { description: The announcement }
   *       400: { description: Not valid (VALIDATION_FAILED) }
   *       404: { description: No such announcement (ANNOUNCEMENT_NOT_FOUND) }
   *   delete:
   *     summary: Delete an announcement for everyone
   *     tags: [Admin - Announcements]
   *     responses:
   *       204: { description: Deleted }
   *       404: { description: No such announcement (ANNOUNCEMENT_NOT_FOUND) }
   */
  app.patch(`${base}/:id`, adminAuth, ...featureGuard, async (req, res) => {
    const patch = parse(announcementPatchSchema, req.body);
    const announcement = await storeOf().update(req.params.id, patch).catch(rethrow);
    if (!announcement) throw new ServiceError('ANNOUNCEMENT_NOT_FOUND', 'No such announcement');
    await logAudit({
      req,
      action: 'update',
      resource: 'announcement',
      resourceId: announcement.id,
      summary: `Changed announcement fields: ${Object.keys(patch).join(', ') || 'none'}`
    });
    res.json(adminView(announcement, await storeOf().counts(), storeOf().now()));
  });

  app.delete(`${base}/:id`, adminAuth, ...featureGuard, async (req, res) => {
    const removed = await storeOf().remove(req.params.id);
    if (!removed) throw new ServiceError('ANNOUNCEMENT_NOT_FOUND', 'No such announcement');
    await logAudit({
      req,
      action: 'delete',
      resource: 'announcement',
      resourceId: req.params.id,
      summary: 'Deleted an announcement'
    });
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/admin/announcement-settings:
   *   put:
   *     summary: Choose whether iHub shows iFinder's announcements
   *     description: Body `{ showIFinder }`; stored as `platform.notifications.ifinderAnnouncements`.
   *     tags: [Admin - Announcements]
   *     responses:
   *       200: { description: '`{ showIFinder }`' }
   *       400: { description: Not a boolean (VALIDATION_FAILED) }
   */
  app.put(
    buildServerPath('/api/admin/announcement-settings'),
    adminAuth,
    ...featureGuard,
    async (req, res) => {
      const showIFinder = req.body?.showIFinder;
      if (typeof showIFinder !== 'boolean') {
        throw new ServiceError('VALIDATION_FAILED', 'showIFinder must be true or false');
      }
      if (deps.savePlatform) await deps.savePlatform(showIFinder);
      else {
        await updatePlatform(stored => {
          const notifications =
            stored.notifications && typeof stored.notifications === 'object'
              ? { ...stored.notifications }
              : {};
          notifications.ifinderAnnouncements = showIFinder;
          stored.notifications = notifications;
        });
        await configCache.refreshCacheEntry('config/platform.json');
      }
      await logAudit({
        req,
        action: 'update',
        resource: 'platform',
        resourceId: 'notifications',
        summary: `${showIFinder ? 'Showed' : 'Hid'} iFinder announcements in iHub`
      });
      res.json({ showIFinder });
    }
  );
}
