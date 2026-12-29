// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The audit entry of someone who reads another person's chat or run (#4589).
 *
 * A member of Governance reads through an access they opened with a reason
 * (`services/governance/governanceAccess.js`); an admin reads runs that belong to no person
 * (an agent's own identity, a triggered workflow). Both leave a trace: an entry `read` with
 * the reader, the time, the resource and its id, and the id of the access. Never a title, a
 * text or an owner.
 *
 * What is read through an access is shown only once its entry is on disk.
 *
 * The access checks write it themselves (`chat/chatAccess.js`,
 * `chat/chatShareAccess.js`, `loop/runAccess.js`), so a route that uses them is covered without a line of its own.
 *
 * One entry per reader, resource and clock hour is enough: a page that reads a chat in
 * parts, or a stream that reconnects, is one read. Each worker counts for itself, so a
 * cluster can write one entry per worker.
 *
 * @module services/run/adminReadAudit
 */
import { logAudit, logAuditDurably } from '../AuditLogService.js';
import { getContext } from '../../utils/requestContext.js';
import logger from '../../utils/logger.js';
import { ServiceError } from '../../utils/ServiceError.js';

const HOUR_MS = 60 * 60 * 1000;

/** Reads remembered per hour. Beyond it a read can get a second entry, never none. */
const MAX_REMEMBERED = 50_000;

/** What was read, in the summary of the entry. */
const SUMMARIES = Object.freeze({
  chat: "Read another person's chat",
  run: 'Read a run of someone else',
  interaction: 'Read the open questions and approvals of other people',
  chatEvidence: "Read the evidence of an answer in another person's chat",
  runEvidence: 'Read the evidence of a run of someone else',
  chatLessonCheck: "Read what a lesson check said about another person's chat"
});

/** The reads of the current clock hour, with the writing of their entry. */
const recorded = new Map();
let recordedHour = 0;

/** Forget the reads that have an entry (tests). */
export function resetAdminReadsForTests() {
  recorded.clear();
  recordedHour = 0;
}

/**
 * Record that a governance member or an admin read something that is not theirs, unless this hour has the entry.
 *
 * When `alsoAllowed` cannot answer, the entry is written: a read too many in the log is
 * better than one that is missing.
 *
 * @param {Object} params
 * @param {Object} params.user - the reader (`req.user`)
 * @param {'chat'|'run'|'interaction'|'chatEvidence'|'runEvidence'|'chatLessonCheck'} params.resource
 * @param {string} params.resourceId
 * @param {string} [params.accessId] - the access of the member of Governance it rests on
 * @param {boolean} [params.durable] - write the entry durably and throw when it cannot be,
 *   also without an access: for a read whose content is shown only once it is recorded
 * @param {() => Promise<boolean>} [params.alsoAllowed] - whether the reader could read it
 *   without governance or admin rights, as a member of its project for example: then there is no entry.
 *   Asked only when an entry would be written
 * @param {number} [params.now] - the clock (tests)
 * @returns {Promise<void>}
 * @throws {ServiceError} `SERVICE_UNAVAILABLE` when a read through an access, or a `durable`
 *   read, cannot be recorded
 */
export async function auditAdminRead({
  user,
  resource,
  resourceId,
  accessId,
  alsoAllowed,
  durable = false,
  now = Date.now()
}) {
  const hour = Math.floor(now / HOUR_MS);
  if (hour !== recordedHour || recorded.size >= MAX_REMEMBERED) {
    recorded.clear();
    recordedHour = hour;
  }
  const key = JSON.stringify([
    String(user?.id),
    resource,
    String(resourceId),
    ...(accessId ? [accessId] : [])
  ]);
  // Reads at the same time wait for one entry.
  if (!recorded.has(key)) {
    const writing = record({ user, resource, resourceId, accessId, alsoAllowed, durable }).then(
      written => {
        // Not remembered without an entry: the reader can lose the other right within the hour.
        if (!written && recorded.get(key) === writing) recorded.delete(key);
      },
      error => {
        if (recorded.get(key) === writing) recorded.delete(key);
        throw error;
      }
    );
    recorded.set(key, writing);
  }
  await recorded.get(key);
}

/** Write the entry. @returns {Promise<boolean>} Whether there is one */
async function record({ user, resource, resourceId, accessId, alsoAllowed, durable }) {
  if (alsoAllowed) {
    try {
      if (await alsoAllowed()) return false;
    } catch (error) {
      logger.warn(
        'Whether the reader could read this without governance or admin rights is unknown',
        {
          component: 'AdminReadAudit',
          resource,
          error: error?.code || error?.name
        }
      );
    }
  }
  const context = getContext();
  const entry = {
    req: { user, ip: context?.ip, originalUrl: context?.channelPath },
    action: 'read',
    resource,
    resourceId: String(resourceId),
    summary: SUMMARIES[resource],
    ...(accessId ? { details: { accessId } } : {})
  };
  if (!accessId && !durable) return Boolean(logAudit(entry));
  try {
    await logAuditDurably(entry);
    return true;
  } catch (error) {
    logger.error('Nothing is shown: the read could not be written to the audit log', {
      component: 'AdminReadAudit',
      resource,
      error: error?.code || error?.name
    });
    throw new ServiceError('SERVICE_UNAVAILABLE', 'The read could not be recorded');
  }
}
