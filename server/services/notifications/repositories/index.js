// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where the notification center keeps its notifications, chosen in
 * `platform.json` (read once at start; a change needs a restart):
 *
 * ```json
 * "notifications": {
 *   "storage": {
 *     "type": "local",              // local (default) | opensearch | ifinder
 *     "opensearch": {
 *       "url": "https://opensearch:9200",
 *       "username": "ihub", "password": "${OPENSEARCH_PASSWORD}",   // or "apiKey"
 *       "notificationsIndex": "index-notifications",                 // iFinder's names
 *       "statesIndex": "index-notification-states"
 *     }
 *   }
 * }
 * ```
 *
 * - `local`: iHub's storage provider (the filesystem by default).
 * - `opensearch`: iFinder's Notification Center indexes, written directly
 *   (Preview spike; see `OpenSearchNotificationRepository`).
 * - `ifinder`: iFinder's HTTP API, once it can publish targeted notifications
 *   (TCC ticket). Not there yet: falls back to `local` with an error in the log.
 *
 * The environment can set the same: `NOTIFICATIONS_STORAGE`,
 * `NOTIFICATIONS_OPENSEARCH_URL`, `NOTIFICATIONS_OPENSEARCH_USERNAME`,
 * `NOTIFICATIONS_OPENSEARCH_PASSWORD`, `NOTIFICATIONS_OPENSEARCH_API_KEY`.
 *
 * @module services/notifications/repositories
 */
import configCache from '../../../configCache.js';
import logger from '../../../utils/logger.js';
import { NotificationStore } from '../NotificationStore.js';
import { createOpenSearchClient } from './openSearchClient.js';
import { OpenSearchNotificationRepository } from './OpenSearchNotificationRepository.js';

/** The repository types. */
export const NOTIFICATION_STORAGE_TYPES = Object.freeze(['local', 'opensearch', 'ifinder']);

/**
 * The storage settings: `platform.notifications.storage`, with the
 * environment over it.
 *
 * @param {Object} [platform]
 * @param {Object} [env]
 * @returns {{type: string, opensearch: Object}}
 */
export function notificationStorageConfig(
  platform = configCache.getPlatform?.(),
  env = process.env
) {
  const configured = platform?.notifications?.storage || {};
  const opensearch = { ...(configured.opensearch || {}) };
  if (env.NOTIFICATIONS_OPENSEARCH_URL) opensearch.url = env.NOTIFICATIONS_OPENSEARCH_URL;
  if (env.NOTIFICATIONS_OPENSEARCH_USERNAME) {
    opensearch.username = env.NOTIFICATIONS_OPENSEARCH_USERNAME;
  }
  if (env.NOTIFICATIONS_OPENSEARCH_PASSWORD) {
    opensearch.password = env.NOTIFICATIONS_OPENSEARCH_PASSWORD;
  }
  if (env.NOTIFICATIONS_OPENSEARCH_API_KEY)
    opensearch.apiKey = env.NOTIFICATIONS_OPENSEARCH_API_KEY;
  const type = env.NOTIFICATIONS_STORAGE || configured.type || 'local';
  return { type, opensearch };
}

/**
 * The repository the settings choose.
 *
 * @param {Object} [config] - From {@link notificationStorageConfig}
 * @param {Object} [deps]
 * @param {Object} [deps.local] - The local repository (tests)
 * @param {Function} [deps.fetch] - For the OpenSearch client (tests)
 * @returns {NotificationStore|OpenSearchNotificationRepository}
 */
export function createNotificationRepository(config = notificationStorageConfig(), deps = {}) {
  const local = deps.local || new NotificationStore();
  switch (config.type) {
    case 'local':
      return local;
    case 'opensearch': {
      const { url, username, password, apiKey, notificationsIndex, statesIndex } =
        config.opensearch || {};
      const client = createOpenSearchClient({ url, username, password, apiKey, fetch: deps.fetch });
      logger.info('Notifications are kept in OpenSearch (iFinder Notification Center indexes)', {
        component: 'NotificationRepository'
      });
      return new OpenSearchNotificationRepository({
        client,
        local,
        ...(notificationsIndex ? { notificationsIndex } : {}),
        ...(statesIndex ? { statesIndex } : {})
      });
    }
    case 'ifinder':
      logger.error(
        'Notification storage "ifinder" needs iFinder to publish targeted notifications over HTTP, which it cannot yet; keeping them locally',
        { component: 'NotificationRepository' }
      );
      return local;
    default:
      logger.error('Unknown notification storage type; keeping notifications locally', {
        component: 'NotificationRepository',
        type: NOTIFICATION_STORAGE_TYPES.includes(config.type) ? config.type : 'other'
      });
      return local;
  }
}
