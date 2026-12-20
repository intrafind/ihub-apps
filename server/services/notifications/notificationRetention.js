// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Retention of the notification center: a daily sweep removes every
 * notification past its 30 days, whoever it is for. Each new notification
 * already trims its owner's list to the cap; this sweep reaches the people
 * who get none any more.
 *
 * Same shape and ownership guard as the other retention sweeps: the
 * cluster-singleton worker runs it.
 *
 * @module services/notifications/notificationRetention
 */
import logger from '../../utils/logger.js';
import { recordRetentionDeleted } from '../../telemetry/metrics.js';
import { isStorageReady } from '../../storage/bootstrap.js';
import { getNotificationStore } from './NotificationStore.js';
import { getAnnouncementStore } from './AnnouncementStore.js';

const COMPONENT = 'NotificationRetention';
const DAY_MS = 24 * 60 * 60 * 1000;

let sweepTimer = null;
let startupTimer = null;
let sweeping = false;

/**
 * Remove every expired notification.
 *
 * @param {Object} [options]
 * @param {import('./NotificationStore.js').NotificationStore} [options.store]
 * @param {import('./AnnouncementStore.js').AnnouncementStore} [options.announcements]
 * @returns {Promise<{scanned: number, deleted: number, announcements?: number, skipped: boolean}>}
 */
export async function sweepNotifications({
  store = getNotificationStore(),
  announcements = getAnnouncementStore()
} = {}) {
  if (!store.isAvailable()) return { scanned: 0, deleted: 0, skipped: true };
  const { scanned, deleted } = await store.sweepExpired();
  // Counted before the announcements: a failure there must not lose them.
  recordRetentionDeleted('notification', 'age', deleted);
  // Announcements that ended 30 days ago go too.
  const ended = await announcements.sweepEnded();
  recordRetentionDeleted('announcement', 'age', ended);
  if (deleted > 0 || ended > 0) {
    logger.info('Notification retention sweep removed expired notifications', {
      component: COMPONENT,
      deleted,
      announcements: ended
    });
  }
  return { scanned, deleted, announcements: ended, skipped: false };
}

/**
 * Start the daily sweep, with a first run shortly after startup.
 *
 * @param {Object} [options]
 * @param {number} [options.intervalMs]
 */
export function startNotificationRetentionSweep({ intervalMs = DAY_MS } = {}) {
  if (sweepTimer) return;
  const tick = async () => {
    if (sweeping || !isStorageReady()) return;
    sweeping = true;
    try {
      await sweepNotifications();
    } catch (error) {
      logger.error('Notification retention sweep failed', {
        component: COMPONENT,
        error: error.message
      });
    } finally {
      sweeping = false;
    }
  };
  sweepTimer = setInterval(tick, intervalMs);
  sweepTimer.unref?.();
  startupTimer = setTimeout(tick, 5000);
  startupTimer.unref?.();
}

/** Stop the sweep (shutdown and tests). */
export function stopNotificationRetentionSweep() {
  if (sweepTimer) clearInterval(sweepTimer);
  if (startupTimer) clearTimeout(startupTimer);
  sweepTimer = null;
  startupTimer = null;
}
