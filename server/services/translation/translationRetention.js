// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Removes translations whose time is over
 * (`platform.documentTranslation.retentionHours` after the last change).
 *
 * The worker that owns the cluster's singletons runs the sweep.
 *
 * @module services/translation/translationRetention
 */
import configCache from '../../configCache.js';
import { isActiveTranslation } from '../../../shared/documentTranslation/translation.js';
import { isStorageReady } from '../../storage/bootstrap.js';
import logger from '../../utils/logger.js';
import { getTranslationRepository } from './TranslationRepository.js';
import { translationSettings } from './translationSettings.js';

const COMPONENT = 'TranslationRetention';
const HOUR_MS = 60 * 60 * 1000;

/**
 * @param {Object} [options] - For tests.
 * @returns {Promise<{ scanned: number, deleted: number }>}
 */
export async function sweepTranslations({
  repository = getTranslationRepository(),
  now = Date.now()
} = {}) {
  if (!repository.isAvailable()) return { scanned: 0, deleted: 0 };
  const { retentionHours, maxJobMinutes } = translationSettings(configCache.getPlatform());
  const { scanned, expired } = await repository.findExpired(({ status, updatedAt }) => {
    const age = now - Date.parse(updatedAt);
    // A job writes after every answer. One that has been silent this long is gone.
    const isWorkedOn = isActiveTranslation(status) && age < maxJobMinutes * 60_000;
    return !isWorkedOn && age > retentionHours * HOUR_MS;
  });
  for (const id of expired) await repository.remove(id);
  if (expired.length) {
    logger.info('Removed expired translations', { component: COMPONENT, deleted: expired.length });
  }
  return { scanned, deleted: expired.length };
}

let timer = null;

/** Look every hour, and once shortly after the start. */
export function startTranslationRetentionSweep() {
  if (timer) return;
  const tick = () => {
    if (!isStorageReady()) return;
    sweepTranslations().catch(error =>
      logger.error('The sweep of old translations failed', {
        component: COMPONENT,
        error: error.message
      })
    );
  };
  timer = setInterval(tick, HOUR_MS);
  timer.unref?.();
  setTimeout(tick, 10_000).unref?.();
}
