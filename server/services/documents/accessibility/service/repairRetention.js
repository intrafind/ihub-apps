// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Removes repairs whose time is over
 * (`platform.pdfAccessibility.retentionHours` after the last change).
 *
 * The worker that owns the cluster's singletons runs the sweep.
 *
 * @module services/documents/accessibility/service/repairRetention
 */
import configCache from '../../../../configCache.js';
import { isActiveRepair } from '../../../../../shared/pdfAccessibility/repair.js';
import { isStorageReady } from '../../../../storage/bootstrap.js';
import logger from '../../../../utils/logger.js';
import { getAccessibilityRepairRepository, isReceiving } from './AccessibilityRepairRepository.js';
import { repairSettings } from './repairSettings.js';

const COMPONENT = 'PdfAccessibility';
const HOUR_MS = 60 * 60 * 1000;
/** A job writes after every file. One that has been silent this long is gone. */
const SILENT_MS = 24 * HOUR_MS;
/** Unpacking the largest archive takes minutes. */
const RECEIVING_MS = 6 * HOUR_MS;

/**
 * @param {Object} [options] - For tests.
 * @returns {Promise<{ scanned: number, deleted: number }>}
 */
export async function sweepRepairs({
  repository = getAccessibilityRepairRepository(),
  now = Date.now()
} = {}) {
  if (!repository.isAvailable()) return { scanned: 0, deleted: 0 };
  const { retentionHours } = repairSettings(configCache.getPlatform());
  const { scanned, expired } = await repository.findExpired(record => {
    const { status, updatedAt } = record;
    const age = now - Date.parse(updatedAt);
    if (isReceiving(record)) return age > RECEIVING_MS;
    return !(isActiveRepair(status) && age < SILENT_MS) && age > retentionHours * HOUR_MS;
  });
  for (const id of expired) await repository.remove(id);
  await repository.removeOrphans();
  if (expired.length) {
    logger.info('Removed expired PDF repairs', { component: COMPONENT, deleted: expired.length });
  }
  return { scanned, deleted: expired.length };
}

let timer = null;

/** Look every hour, and once shortly after the start. */
export function startRepairRetentionSweep() {
  if (timer) return;
  const tick = () => {
    if (!isStorageReady()) return;
    sweepRepairs().catch(error =>
      logger.error('The sweep of old PDF repairs failed', {
        component: COMPONENT,
        errorType: error?.code || error?.name
      })
    );
  };
  timer = setInterval(tick, HOUR_MS);
  timer.unref?.();
  setTimeout(tick, 15_000).unref?.();
}
