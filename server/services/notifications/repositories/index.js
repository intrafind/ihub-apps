// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where the notification center keeps its notifications. An admin chooses it
 * on **Admin → System → OpenSearch** (`platform.notifications.storage`); the
 * OpenSearch connection itself is the shared `platform.opensearch` block, so
 * other features can use the same cluster later:
 *
 * ```json
 * "opensearch": {
 *   "url": "https://opensearch:9200",
 *   "username": "ihub", "password": "ENC[...]"        // or "apiKey"; encrypted at rest
 * },
 * "notifications": {
 *   "storage": {
 *     "type": "local",              // local (default) | opensearch | ifinder
 *     "opensearch": {
 *       "notificationsIndex": "index-notifications",   // iFinder's names
 *       "statesIndex": "index-notification-states"
 *     }
 *   }
 * }
 * ```
 *
 * - `local`: iHub's storage provider (the filesystem by default).
 * - `opensearch`: iFinder's Notification Center indexes, written directly
 *   (Preview; see `OpenSearchNotificationRepository`).
 * - `ifinder`: iFinder's HTTP API, once it can publish targeted notifications
 *   (TCC ticket). Not there yet: falls back to `local` with an error in the log.
 *
 * A change applies without a restart: {@link notificationStorageSignature}
 * changes and `getNotificationStore()` builds the new repository on its next
 * call. Notifications already stored are not moved.
 *
 * The environment wins over the file: `NOTIFICATIONS_STORAGE` for the type,
 * `IHUB_OPENSEARCH_URL`, `IHUB_OPENSEARCH_USERNAME`, `IHUB_OPENSEARCH_PASSWORD`
 * and `IHUB_OPENSEARCH_API_KEY` for the connection.
 *
 * @module services/notifications/repositories
 */
import { createHash } from 'node:crypto';
import configCache from '../../../configCache.js';
import logger from '../../../utils/logger.js';
import { NotificationStore } from '../NotificationStore.js';
import { createOpenSearchClient } from './openSearchClient.js';
import { OpenSearchNotificationRepository } from './OpenSearchNotificationRepository.js';

/** The repository types. */
export const NOTIFICATION_STORAGE_TYPES = Object.freeze(['local', 'opensearch', 'ifinder']);

/** The environment variables that override the shared OpenSearch connection. */
export const OPENSEARCH_ENV = Object.freeze({
  url: 'IHUB_OPENSEARCH_URL',
  username: 'IHUB_OPENSEARCH_USERNAME',
  password: 'IHUB_OPENSEARCH_PASSWORD',
  apiKey: 'IHUB_OPENSEARCH_API_KEY'
});

/** The environment variable that overrides the notification storage type. */
export const NOTIFICATIONS_STORAGE_ENV = 'NOTIFICATIONS_STORAGE';

/**
 * The shared OpenSearch connection: `platform.opensearch`, with the
 * environment over it.
 *
 * @param {Object} [platform]
 * @param {Object} [env]
 * @returns {{url?: string, username?: string, password?: string, apiKey?: string}}
 */
export function openSearchConnectionConfig(
  platform = configCache.getPlatform?.(),
  env = process.env
) {
  const configured = platform?.opensearch || {};
  const connection = {};
  for (const field of Object.keys(OPENSEARCH_ENV)) {
    const value = env[OPENSEARCH_ENV[field]] || configured[field];
    if (typeof value === 'string' && value !== '') connection[field] = value;
  }
  return connection;
}

/**
 * The storage settings: `platform.notifications.storage` and the shared
 * connection, with the environment over both.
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
  const indexes = configured.opensearch || {};
  const opensearch = { ...openSearchConnectionConfig(platform, env) };
  if (indexes.notificationsIndex) opensearch.notificationsIndex = indexes.notificationsIndex;
  if (indexes.statesIndex) opensearch.statesIndex = indexes.statesIndex;
  const type = env[NOTIFICATIONS_STORAGE_ENV] || configured.type || 'local';
  return { type, opensearch };
}

/**
 * A digest of the settings, so the process-wide repository is rebuilt when
 * they change. A digest rather than the settings themselves: they hold
 * secrets, and the signature is kept in memory next to the store.
 *
 * @param {{type: string, opensearch: Object}} config
 * @returns {string}
 */
export function notificationStorageSignature(config) {
  const { type, opensearch = {} } = config || {};
  if (type !== 'opensearch') return String(type);
  const fields = ['url', 'username', 'password', 'apiKey', 'notificationsIndex', 'statesIndex'];
  return createHash('sha256')
    .update(JSON.stringify([type, ...fields.map(field => opensearch[field] ?? null)]))
    .digest('hex');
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
      let client;
      try {
        client = createOpenSearchClient({ url, username, password, apiKey, fetch: deps.fetch });
      } catch {
        logger.error(
          'Notification storage "opensearch" has no valid OpenSearch URL (Admin → System → OpenSearch); keeping notifications locally',
          { component: 'NotificationRepository' }
        );
        return local;
      }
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
