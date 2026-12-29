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
  const { scanned, expired } = await repository.findExpired(({ status, updatedAt }) => {
    const age = now - Date.parse(updatedAt);
    const isWorkedOn = isActiveInvestigation(status) && age < maxJobMinutes * 60_000;
    return !isWorkedOn && age > retentionDays * 24 * HOUR_MS;
  });
  for (const id of expired) await repository.remove(id);
  if (expired.length) {
    logger.info('Removed expired cases', { component: COMPONENT, deleted: expired.length });
  }
  return { scanned, deleted: expired.length };
}

let timer = null;

/** Look every hour, and once shortly after the start. */
export function startInvestigationRetentionSweep() {
  if (timer) return;
  const tick = () => {
    if (!isStorageReady()) return;
    sweepInvestigations().catch(error =>
      logger.error('The sweep of old cases failed', {
        component: COMPONENT,
        error: error.message
      })
    );
  };
  timer = setInterval(tick, HOUR_MS);
  timer.unref?.();
  setTimeout(tick, 10_000).unref?.();
}
