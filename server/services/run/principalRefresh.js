// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Keep the owner snapshots of a user's scheduled tasks current from the
 * user's own requests (#3783).
 *
 * A scheduled run acts with the groups its owner had when the task's owner
 * snapshot was taken. For a user of an identity provider (OIDC, proxy, LDAP,
 * …) nothing refreshes those groups while the user stays away, so the runs of
 * an owner who has not been seen for `platform.runs.principalMaxAgeDays`
 * (default 30, 0 switches the rule off) pause (`taskSource.js`).
 *
 * Every authenticated request of the owner counts as being seen:
 * `middleware/authRequired.js` calls {@link noteAuthenticatedRequest}, which
 * refreshes at most once an hour per user and process. With proxy auth there
 * is no sign-in event at all, so a request is the only signal there is. A
 * refresh rewrites the groups and `capturedAt` of every task the user owns,
 * and resumes a task that was paused for the age of its snapshot.
 *
 * A request made with a personal API key or by an OAuth client does not
 * count: its groups are those of the key or the client, not the account's.
 *
 * The same request keeps the owner snapshot of the admin workflow triggers the
 * user set current: their state gets `ownerSeen` (`triggerStore.js`), which the
 * trigger's run reads in place of the older snapshot (`triggerRunner.js`).
 *
 * @module services/run/principalRefresh
 */
import logger from '../../utils/logger.js';
import configCache from '../../configCache.js';
import runLog from '../loop/RunLog.js';
import { resolvePrincipal } from '../loop/runIdentity.js';
import { getScheduledTaskRepository } from '../scheduler/tasks/ScheduledTaskRepository.js';
import { resumeTask } from '../scheduler/tasks/taskModel.js';
import { announceTaskChanged } from '../scheduler/tasks/taskEvents.js';
import { scheduledTaskSettings } from '../scheduler/tasks/taskPolicy.js';
import { getWorkflowTriggerStore } from '../workflow/triggers/triggerStore.js';

const COMPONENT = 'PrincipalRefresh';

/** At most one refresh per user and process in this time. */
export const REFRESH_INTERVAL_MS = 60 * 60 * 1000;

/** Users remembered for the hourly throttle; the oldest are forgotten first. */
const MAX_REMEMBERED = 10_000;

/** The reason code of a task paused for the age of its owner snapshot. */
export const PRINCIPAL_STALE = 'PRINCIPAL_STALE';

const lastRefresh = new Map();

/** Whether a request's user is one whose groups describe the account. */
export function countsAsSeen(user) {
  if (!user?.id || user.id === 'anonymous' || user.anonymous === true) return false;
  const mode = String(user.authMode || '');
  // A key or a client acts with its own groups.
  return !mode.startsWith('oauth_');
}

/** Code-unit order, the order `sort()` without a comparator gives strings. */
function byCodeUnit(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function sameGroups(a, b) {
  const left = [...(Array.isArray(a) ? a : [])].map(String).sort(byCodeUnit);
  const right = [...(Array.isArray(b) ? b : [])].map(String).sort(byCodeUnit);
  return left.length === right.length && left.every((group, index) => group === right[index]);
}

/**
 * Rewrite the groups and `capturedAt` of every task `user` owns, and resume
 * the ones paused for the age of their owner snapshot.
 *
 * @param {Object} user - `req.user`
 * @param {Object} [options]
 * @param {number} [options.now]
 * @param {boolean} [options.force] - Rewrite even a snapshot taken within the hour
 * @param {Object} [options.repository]
 * @returns {Promise<{refreshed: number, resumed: string[]}>}
 */
export async function refreshTaskOwners(
  user,
  { now = Date.now(), force = false, repository } = {}
) {
  const out = { refreshed: 0, resumed: [] };
  if (!countsAsSeen(user)) return out;
  const store = repository || getScheduledTaskRepository();
  if (!store.isAvailable()) return out;
  const principal = await resolvePrincipal(user, { mode: runLog.identityMode() });
  const tasks = await store.listTasksByOwner(principal.id);
  const userId = String(user.id);
  const at = new Date(now).toISOString();
  const groups = Array.isArray(user.groups) ? user.groups.map(String) : [];
  const { staggerMinutes } = scheduledTaskSettings(configCache.getPlatform?.() || {});
  for (const listed of tasks) {
    if (String(listed.owner?.userId) !== userId) continue;
    let resumed = false;
    const { changed } = await store.mutateTask(listed.id, stored => {
      if (String(stored.owner?.userId) !== userId) return null;
      const captured = Date.parse(stored.owner.capturedAt || '');
      const fresh =
        Number.isFinite(captured) &&
        now - captured < REFRESH_INTERVAL_MS &&
        sameGroups(stored.owner.groups, groups);
      const paused = stored.status === 'paused' && stored.statusReason?.code === PRINCIPAL_STALE;
      if (fresh && !force && !paused) return null;
      stored.owner = { ...stored.owner, groups, capturedAt: at };
      if (paused) {
        resumeTask(stored, { now, staggerMinutes });
        resumed = true;
      }
      return stored;
    });
    if (changed) {
      out.refreshed += 1;
      announceTaskChanged(listed.id);
    }
    if (resumed) out.resumed.push(listed.id);
  }
  if (out.resumed.length > 0) {
    logger.info('Scheduled tasks resumed after their owner was seen again', {
      component: COMPONENT,
      count: out.resumed.length
    });
  }
  return out;
}

/**
 * An authenticated request was made: refresh the user's task owner
 * snapshots, at most once an hour per user in this process. Never throws and
 * never delays the request.
 *
 * @param {Object} user - `req.user`
 * @param {Object} [options]
 * @param {number} [options.now]
 * @returns {Promise<Object|null>} The refresh, or null when none was due
 */
export function noteAuthenticatedRequest(user, { now = Date.now() } = {}) {
  if (!countsAsSeen(user)) return Promise.resolve(null);
  const key = String(user.id);
  const last = lastRefresh.get(key);
  if (last !== undefined && now - last < REFRESH_INTERVAL_MS) return Promise.resolve(null);
  lastRefresh.delete(key);
  lastRefresh.set(key, now);
  if (lastRefresh.size > MAX_REMEMBERED) lastRefresh.delete(lastRefresh.keys().next().value);
  const triggers = Promise.resolve()
    .then(() => getWorkflowTriggerStore().noteOwnerSeen(user, { now }))
    .catch(error => {
      logger.warn('Could not refresh the owner snapshots of workflow triggers', {
        component: COMPONENT,
        error: error.message
      });
    });
  const refresh = refreshTaskOwners(user, { now })
    .catch(error => {
      logger.warn('Could not refresh the owner snapshots of scheduled tasks', {
        component: COMPONENT,
        error: error.message
      });
      return null;
    })
    .then(async result => {
      await triggers;
      return result;
    })
    .finally(() => inFlight.delete(refresh));
  inFlight.add(refresh);
  return refresh;
}

/** Refreshes started and not finished yet. */
const inFlight = new Set();

/** Resolves once every refresh started so far has finished (tests, shutdown). */
export async function pendingRefresh() {
  await Promise.allSettled([...inFlight]);
}

/** Tests: forget the hourly throttle. */
export function resetPrincipalRefreshForTests() {
  lastRefresh.clear();
}

export default noteAuthenticatedRequest;
