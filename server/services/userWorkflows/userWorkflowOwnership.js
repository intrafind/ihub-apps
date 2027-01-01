// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What becomes of the personal workflows of a person whose account is deleted.
 *
 * - One nobody else can use goes with its owner.
 * - One shared with others stays for {@link OWNERLESS_DAYS} days without an
 *   owner and without the name of the old one. It starts nothing: a shared
 *   workflow is held to what its owner may use. Everyone it is shared with can
 *   make a copy, which runs with their own rights; an administrator can give it
 *   to a new owner (`PUT /api/user-workflows/{id}/owner`).
 * - **Nobody takes it:** a daily job deletes it ({@link sweepOwnerlessUserWorkflows}).
 *
 * @module services/userWorkflows/userWorkflowOwnership
 */
import logger from '../../utils/logger.js';
import { isStorageReady } from '../../storage/bootstrap.js';
import { recordRetentionDeleted } from '../../telemetry/metrics.js';
import { withSpan } from '../../telemetry/spans.js';
import { logAudit } from '../AuditLogService.js';
import {
  ACCESS_CHANGED,
  NO_OWNER_ID,
  getUserWorkflowRepository
} from './UserWorkflowRepository.js';
import { userWorkflowDeletionTime } from './userWorkflowAccess.js';

const COMPONENT = 'UserWorkflowOwnership';
const DAY_MS = 24 * 60 * 60 * 1000;
const SYSTEM = Object.freeze({
  id: 'system',
  username: 'system',
  groups: [],
  authenticated: false
});

/**
 * The owner's account is deleted: delete what only they could use, and leave
 * what they shared without an owner.
 *
 * @param {string} userId
 * @param {Object} [options]
 * @returns {Promise<{removed: number, leftWithoutOwner: number}>}
 */
export async function leaveUserWorkflows(
  userId,
  { repository = getUserWorkflowRepository() } = {}
) {
  let removed = 0;
  let leftWithoutOwner = 0;
  for (const workflow of await repository.listOwned(userId)) {
    if (!(workflow.shares || []).length) {
      if (await repository.delete(workflow.id)) removed += 1;
      continue;
    }
    const stored = await repository.leaveOwnerless(workflow.id);
    if (!stored) continue;
    leftWithoutOwner += 1;
    logAudit({
      action: 'update',
      resource: 'userWorkflow',
      resourceId: workflow.id,
      actor: SYSTEM,
      source: 'admin',
      summary: `Personal workflow ${workflow.id} has no owner any more: its owner's account was deleted`,
      details: { deletesAt: userWorkflowDeletionTime(stored) }
    });
  }
  return { removed, leftWithoutOwner };
}

/**
 * Delete the workflows that found no new owner in time.
 *
 * @param {Object} [options]
 * @param {number} [options.now]
 * @returns {Promise<{ownerless: number, deleted: number, failed: number}>}
 */
export async function sweepOwnerlessUserWorkflows({
  now = Date.now(),
  repository = getUserWorkflowRepository()
} = {}) {
  const result = { ownerless: 0, deleted: 0, failed: 0 };
  const isDue = workflow => Date.parse(userWorkflowDeletionTime(workflow)) <= now;
  for (const workflow of await repository.listOwned(NO_OWNER_ID)) {
    result.ownerless += 1;
    if (!isDue(workflow)) continue;
    try {
      // Checked again under the lock.
      if (!(await repository.delete(workflow.id, { authorize: isDue }))) continue;
      result.deleted += 1;
      logAudit({
        action: 'delete',
        resource: 'userWorkflow',
        resourceId: workflow.id,
        actor: SYSTEM,
        source: 'admin',
        summary: `Deleted personal workflow ${workflow.id}: it had no owner since ${workflow.ownerLeft.at}`
      });
    } catch (error) {
      // Given to somebody meanwhile: it stays.
      if (error?.code === ACCESS_CHANGED) continue;
      result.failed += 1;
      logger.warn('A personal workflow without an owner was not deleted', {
        component: COMPONENT,
        error: error?.code || error?.message
      });
    }
  }
  recordRetentionDeleted('user_workflow', 'age', result.deleted);
  return result;
}

let sweepTimer = null;
let startupTimer = null;
let sweeping = false;

/**
 * Start the daily job, with a first run shortly after startup. Only the worker
 * that owns the singletons of the installation runs it.
 *
 * @param {Object} [options]
 * @param {number} [options.intervalMs]
 */
export function startOwnerlessUserWorkflowSweep({ intervalMs = DAY_MS } = {}) {
  if (sweepTimer) return;
  const tick = async () => {
    if (sweeping || !isStorageReady()) return;
    sweeping = true;
    try {
      await withSpan('user_workflow_ownerless.sweep', { root: true }, async span => {
        const { ownerless, deleted, failed } = await sweepOwnerlessUserWorkflows();
        span?.setAttribute?.('ihub.user_workflow_ownerless.count', ownerless);
        span?.setAttribute?.('ihub.user_workflow_ownerless.deleted', deleted);
        span?.setAttribute?.('ihub.user_workflow_ownerless.failed', failed);
      });
    } catch (error) {
      logger.error('The personal workflows without an owner could not be looked at', {
        component: COMPONENT,
        error: error?.code || error?.message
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

/** Stop the daily job (shutdown and tests). */
export function stopOwnerlessUserWorkflowSweep() {
  if (sweepTimer) clearInterval(sweepTimer);
  if (startupTimer) clearTimeout(startupTimer);
  sweepTimer = null;
  startupTimer = null;
}
