// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A notice a follow-up sent (`notify_user`) is two things: an event in the
 * follow-up queue, which counts against the person's allowance of unseen
 * notices, and a record in the notification center. Reading or removing the
 * record is seeing the notice, so it claims the queue event too; otherwise
 * notices the person read in the center would still use up the allowance.
 *
 * @module services/notifications/noticeRelease
 */
import logger from '../../utils/logger.js';

const COMPONENT = 'NoticeRelease';

/**
 * Mark the queue events of these notification records seen. Records that are
 * not notices are skipped. Never throws.
 *
 * @param {string} ownerId - the owner of the records and of the queue events
 * @param {Object[]} records - notification records the person read or removed
 * @param {Object} [deps] - `{ markNoticesSeen }` (tests)
 * @returns {Promise<number>} how many events were marked
 */
export async function releaseNotices(ownerId, records, deps = {}) {
  // The queue files an event under the chat's owner, which can be a pseudonym
  // of the person (`params.queueOwnerId`).
  const byOwner = new Map();
  for (const record of records || []) {
    const id = record?.kind === 'notice' ? record.params?.noticeId : null;
    if (typeof id !== 'string' || !id) continue;
    const queueOwner = String(record.params?.queueOwnerId || ownerId || '');
    if (!queueOwner) continue;
    if (!byOwner.has(queueOwner)) byOwner.set(queueOwner, new Set());
    byOwner.get(queueOwner).add(id);
  }
  if (!ownerId || byOwner.size === 0) return 0;
  try {
    // Imported on use: the follow-up module imports the notification producers.
    const markNoticesSeen =
      deps.markNoticesSeen || (await import('../followups/notifyUser.js')).markNoticesSeen;
    let marked = 0;
    for (const [queueOwner, ids] of byOwner) {
      marked += await markNoticesSeen(queueOwner, { ids: [...ids] });
    }
    return marked;
  } catch (error) {
    logger.warn('Read notices could not be marked seen in the queue', {
      component: COMPONENT,
      error: error.code || error.name
    });
    return 0;
  }
}
