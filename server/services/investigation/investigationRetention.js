// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Removes cases whose time is over (`platform.investigations.retentionDays` after the last
 * change). The worker that owns the cluster's singletons runs the sweep.
 *
 * @module services/investigation/investigationRetention
 */
import configCache from '../../configCache.js';
import { isStorageReady } from '../../storage/bootstrap.js';
import { recordRetentionDeleted } from '../../telemetry/metrics.js';
import { withSpan } from '../../telemetry/spans.js';
import logger from '../../utils/logger.js';
import { getInvestigationRepository } from './InvestigationRepository.js';
import { investigationSettings, isActiveInvestigation } from './investigationSettings.js';

const COMPONENT = 'InvestigationRetention';
const HOUR_MS = 60 * 60 * 1000;

/**
 * @param {Object} [options] - For tests.
 * @returns {Promise<{ scanned: number, deleted: number }>}
 */
export async function sweepInvestigations({
  repository = getInvestigationRepository(),
  now = Date.now()
} = {}) {
  if (!repository.isAvailable()) return { scanned: 0, deleted: 0 };
  const { retentionDays, maxJobMinutes } = investigationSettings(configCache.getPlatform?.());
  const isExpired = ({ status, updatedAt }) => {
    const age = now - Date.parse(updatedAt);
    const isWorkedOn = isActiveInvestigation(status) && age < maxJobMinutes * 60_000;
    return !isWorkedOn && age > retentionDays * 24 * HOUR_MS;
  };
  const { scanned, expired } = await repository.findExpired(isExpired);
  let deleted = 0;
  for (const id of expired) {
    // Asked again: somebody may have opened and changed it since.
    if (!(await repository.remove(id, isExpired))) continue;
    deleted += 1;
    recordRetentionDeleted('investigation', 'age');
  }
  if (deleted) logger.info('Removed expired cases', { component: COMPONENT, deleted });
  return { scanned, deleted };
}

let timer = null;

/** Look every hour, and once shortly after the start. */
export function startInvestigationRetentionSweep() {
  if (timer) return;
  const tick = () => {
    if (!isStorageReady()) return;
    withSpan('investigation.sweep', { root: true }, async span => {
      const { scanned, deleted } = await sweepInvestigations();
      span?.setAttributes?.({
        'ihub.investigation.scanned': scanned,
        'ihub.investigation.deleted': deleted
      });
    }).catch(error =>
      logger.error('The sweep of old cases failed', {
        component: COMPONENT,
        error: error?.code || error?.name
      })
    );
  };
  timer = setInterval(tick, HOUR_MS);
  timer.unref?.();
  setTimeout(tick, 10_000).unref?.();
}
