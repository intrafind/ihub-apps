// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin API for the shared OpenSearch connection and what uses it.
 *
 * Admin → System → OpenSearch. The connection (`platform.opensearch`) is one
 * block so that every feature keeping data in OpenSearch uses the same
 * cluster; today the notification center can (`platform.notifications.storage`).
 * A save refreshes the config cache, and the notification center picks the
 * new storage up on its next call: no restart.
 *
 * @module routes/admin/opensearch
 */
import { z } from 'zod';
import { adminAuth } from '../../middleware/adminAuth.js';
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { buildServerPath } from '../../utils/basePath.js';
import { ServiceError } from '../../utils/ServiceError.js';
import configStore from '../../services/config/ConfigStore.js';
import { updatePlatform } from '../../utils/platformConfigStore.js';
import { decryptIfEncrypted } from '../../utils/configSecrets.js';
import { isRedactedValue, redactForRead, restoreRedacted } from '../../utils/redactedSecrets.js';
import { isCertificateError } from '../../services/integrations/integrationDiagnostics.js';
import {
  NOTIFICATIONS_STORAGE_ENV,
  OPENSEARCH_ENV,
  openSearchConnectionConfig
} from '../../services/notifications/repositories/index.js';
import {
  IFINDER_NOTIFICATIONS_INDEX,
  IFINDER_NOTIFICATIONS_VERSION,
  IFINDER_STATES_INDEX,
  IFINDER_STATES_VERSION
} from '../../services/notifications/repositories/ifinderDocuments.js';
import {
  OpenSearchError,
  createOpenSearchClient,
  segment
} from '../../services/notifications/repositories/openSearchClient.js';

const PLATFORM_FILE = 'config/platform.json';

/** The secret fields of the connection, as `restoreRedacted` paths. */
const CONNECTION_SECRET_PATHS = Object.freeze([
  Object.freeze({ path: 'password' }),
  Object.freeze({ path: 'apiKey' })
]);

/** Where notifications can be kept, and whether this release can do it. */
export const NOTIFICATION_STORAGE_OPTIONS = Object.freeze([
  Object.freeze({ id: 'local', available: true }),
  Object.freeze({ id: 'opensearch', available: true }),
  // iFinder's HTTP API cannot publish targeted notifications yet (TCC ticket).
  Object.freeze({ id: 'ifinder', available: false })
]);

/** Connection test bounds, in milliseconds. */
const TEST_TIMEOUT_MS = 10_000;

/**
 * An OpenSearch index name as OpenSearch allows it: lower case, no spaces or
 * `\ / * ? " < > | , #`, not starting with `_ - +`. Shortened to what an
 * admin types; OpenSearch refuses anything else anyway.
 */
const INDEX_NAME = /^[a-z0-9][a-z0-9._-]{0,254}$/;

const optionalText = z
  .string()
  .trim()
  .max(2048)
  .optional()
  .transform(value => value || undefined);

/** A secret: a value, the marker (keep the stored one), or null / '' (clear it). */
const optionalSecret = z
  .string()
  .max(4096)
  .nullable()
  .optional()
  .transform(value => (value === '' ? null : value));

const indexName = z
  .string()
  .trim()
  .optional()
  .transform(value => value || undefined)
  .refine(value => value === undefined || INDEX_NAME.test(value), {
    message: 'must be a lower-case OpenSearch index name'
  });

const connectionSchema = z.object({
  url: optionalText.refine(value => value === undefined || /^https?:\/\/[^\s]+$/i.test(value), {
    message: 'must be an http(s) URL'
  }),
  username: optionalText,
  password: optionalSecret,
  apiKey: optionalSecret
});

const configSchema = connectionSchema.extend({
  notifications: z
    .object({
      storage: z.enum(['local', 'opensearch', 'ifinder']),
      notificationsIndex: indexName,
      statesIndex: indexName
    })
    .optional()
});

const testSchema = connectionSchema.extend({
  notificationsIndex: indexName,
  statesIndex: indexName
});

/** A refused body; the issues become the problem's `errors[]` pointers. */
function invalid(prefix, error) {
  return new ServiceError(
    'BAD_REQUEST',
    `${prefix}: ${error.issues.map(i => `/${i.path.join('/')} ${i.message}`).join('; ')}`,
    { details: error.issues }
  );
}

/** Which settings the environment decides, so the page can say so. */
function environmentOverrides(env = process.env) {
  return {
    url: Boolean(env[OPENSEARCH_ENV.url]),
    username: Boolean(env[OPENSEARCH_ENV.username]),
    password: Boolean(env[OPENSEARCH_ENV.password]),
    apiKey: Boolean(env[OPENSEARCH_ENV.apiKey]),
    notificationStorage: Boolean(env[NOTIFICATIONS_STORAGE_ENV])
  };
}

/**
 * The response of GET and PUT: the stored settings with secrets masked, what
 * the environment overrides, and the storage options.
 *
 * @param {Object} stored - platform.json as stored
 */
function buildConfigResponse(stored) {
  const connection = redactForRead({ ...(stored?.opensearch || {}) }, CONNECTION_SECRET_PATHS);
  const storage = stored?.notifications?.storage || {};
  const effectiveType = process.env[NOTIFICATIONS_STORAGE_ENV] || storage.type || 'local';
  return {
    url: connection.url || '',
    username: connection.username || '',
    password: connection.password ?? '',
    apiKey: connection.apiKey ?? '',
    notifications: {
      storage: storage.type || 'local',
      effectiveStorage: effectiveType,
      notificationsIndex: storage.opensearch?.notificationsIndex || '',
      statesIndex: storage.opensearch?.statesIndex || '',
      defaultNotificationsIndex: IFINDER_NOTIFICATIONS_INDEX,
      defaultStatesIndex: IFINDER_STATES_INDEX,
      options: NOTIFICATION_STORAGE_OPTIONS
    },
    environment: environmentOverrides()
  };
}

/** How the stored connection signs in, for the log: a closed set, never the credentials. */
function authenticationKind(connection) {
  if (connection?.apiKey) return 'api_key';
  return connection?.username ? 'basic' : 'none';
}

/**
 * Why a request to OpenSearch failed, as a closed set the page translates.
 *
 * @param {unknown} error
 * @returns {{reason: string, status?: number}}
 */
export function classifyOpenSearchFailure(error) {
  if (error instanceof OpenSearchError) {
    if (error.status === 401) return { reason: 'unauthorized', status: 401 };
    if (error.status === 403) return { reason: 'forbidden', status: 403 };
    return { reason: 'error', status: error.status };
  }
  const cause = error?.cause;
  if (error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT') return { reason: 'timeout' };
  if (isCertificateError(error) || isCertificateError(cause)) return { reason: 'certificate' };
  const code = error?.code || cause?.code;
  if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH'].includes(code)) {
    return { reason: 'unreachable' };
  }
  return { reason: 'error' };
}

/**
 * Check one of iFinder's notification indexes: whether it is there and has
 * the data model version iHub writes.
 */
async function checkIndex(client, role, name, expectedVersion) {
  const result = { role, name, exists: false, dataModelVersion: null, expectedVersion };
  try {
    const { status, body } = await client.request('GET', `/${segment(name)}/_mapping`, {
      accept: [200, 404]
    });
    if (status === 404) return { ...result, compatible: false };
    // The answer is keyed by the concrete index, also when `name` is an alias.
    const mapping = Object.values(body || {})[0]?.mappings;
    const version = mapping?._meta?.data_model_version ?? null;
    return {
      ...result,
      exists: true,
      dataModelVersion: version,
      compatible: version === expectedVersion
    };
  } catch (error) {
    return { ...result, exists: null, compatible: false, ...classifyOpenSearchFailure(error) };
  }
}

/**
 * Test a connection: reach the cluster, read its name and version, and check
 * the notification indexes.
 *
 * @param {Object} connection - `{ url, username, password, apiKey }`, plain text
 * @param {Object} indexes - `{ notificationsIndex, statesIndex }`
 * @param {Object} [deps]
 * @param {Function} [deps.fetch] - Tests
 */
export async function testOpenSearchConnection(connection, indexes, deps = {}) {
  const started = Date.now();
  const client = createOpenSearchClient({
    ...connection,
    timeoutMs: TEST_TIMEOUT_MS,
    ...(deps.fetch ? { fetch: deps.fetch } : {})
  });
  let cluster;
  try {
    const { body } = await client.request('GET', '/');
    if (!body?.version?.number) {
      return { ok: false, reason: 'not_opensearch', durationMs: Date.now() - started, indexes: [] };
    }
    cluster = {
      name: typeof body.cluster_name === 'string' ? body.cluster_name : null,
      version: String(body.version.number),
      distribution:
        typeof body.version.distribution === 'string' ? body.version.distribution : 'elasticsearch'
    };
  } catch (error) {
    return {
      ok: false,
      ...classifyOpenSearchFailure(error),
      durationMs: Date.now() - started,
      indexes: []
    };
  }
  const checked = await Promise.all([
    checkIndex(
      client,
      'notifications',
      indexes.notificationsIndex || IFINDER_NOTIFICATIONS_INDEX,
      IFINDER_NOTIFICATIONS_VERSION
    ),
    checkIndex(
      client,
      'states',
      indexes.statesIndex || IFINDER_STATES_INDEX,
      IFINDER_STATES_VERSION
    )
  ]);
  return { ok: true, cluster, durationMs: Date.now() - started, indexes: checked };
}

export default function registerAdminOpenSearchRoutes(app) {
  /**
   * @swagger
   * /api/admin/opensearch/config:
   *   get:
   *     summary: Get the OpenSearch connection and what uses it
   *     description: |
   *       Returns the shared OpenSearch connection (`platform.opensearch`) with
   *       the password and API key masked as `***REDACTED***`, where the
   *       notification center keeps its notifications, and which settings an
   *       environment variable overrides.
   *     tags: [Admin - OpenSearch]
   *     security:
   *       - AdminSecret: []
   *     responses:
   *       200:
   *         description: The stored settings
   */
  app.get(buildServerPath('/api/admin/opensearch/config'), adminAuth, async (req, res) => {
    // The file, not the cache: the cache holds `${ENV}` placeholders resolved.
    const stored = (await configStore.readJson(PLATFORM_FILE)) || configCache.getPlatform() || {};
    res.json(buildConfigResponse(stored));
  });

  /**
   * @swagger
   * /api/admin/opensearch/config:
   *   put:
   *     summary: Save the OpenSearch connection and the notification storage
   *     description: |
   *       Stores the connection (password and API key encrypted at rest) and
   *       where notifications are kept. Applies without a restart; notifications
   *       stored before are not moved. A secret sent back as `***REDACTED***`
   *       keeps the stored one; `null` or an empty string removes it.
   *       `notifications.storage: "ifinder"` is refused until iFinder can
   *       publish targeted notifications.
   *     tags: [Admin - OpenSearch]
   *     security:
   *       - AdminSecret: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               url: { type: string }
   *               username: { type: string }
   *               password: { type: string, nullable: true }
   *               apiKey: { type: string, nullable: true }
   *               notifications:
   *                 type: object
   *                 properties:
   *                   storage: { type: string, enum: [local, opensearch, ifinder] }
   *                   notificationsIndex: { type: string }
   *                   statesIndex: { type: string }
   *     responses:
   *       200:
   *         description: The settings now stored
   *       400:
   *         description: Invalid settings
   */
  app.put(buildServerPath('/api/admin/opensearch/config'), adminAuth, async (req, res) => {
    const parsed = configSchema.safeParse(req.body || {});
    if (!parsed.success) throw invalid('Invalid OpenSearch settings', parsed.error);
    const { notifications, ...connection } = parsed.data;

    if (notifications?.storage === 'ifinder') {
      throw new ServiceError(
        'BAD_REQUEST',
        'Notifications cannot be kept in iFinder yet: iFinder cannot publish targeted notifications over its API',
        { details: [{ path: ['notifications', 'storage'], message: 'not available yet' }] }
      );
    }

    const result = await updatePlatform(platform => {
      const next = {
        url: connection.url,
        username: connection.username,
        password: connection.password,
        apiKey: connection.apiKey
      };
      // The marker (or an omitted field) keeps the stored secret; null clears it.
      restoreRedacted(next, platform.opensearch || {}, CONNECTION_SECRET_PATHS);
      const opensearch = { ...platform.opensearch };
      for (const field of ['url', 'username', 'password', 'apiKey']) {
        const value = next[field];
        if (value === undefined || value === null || value === '') delete opensearch[field];
        else opensearch[field] = value;
      }
      if (Object.keys(opensearch).length > 0) platform.opensearch = opensearch;
      else delete platform.opensearch;

      if (notifications) {
        const effectiveUrl = process.env[OPENSEARCH_ENV.url] || opensearch.url;
        if (notifications.storage === 'opensearch' && !effectiveUrl) {
          throw new ServiceError(
            'BAD_REQUEST',
            'Keeping notifications in OpenSearch needs the OpenSearch URL',
            { details: [{ path: ['url'], message: 'required for notifications in OpenSearch' }] }
          );
        }
        const indexes = {};
        if (notifications.notificationsIndex) {
          indexes.notificationsIndex = notifications.notificationsIndex;
        }
        if (notifications.statesIndex) indexes.statesIndex = notifications.statesIndex;
        const storage = { ...platform.notifications?.storage, type: notifications.storage };
        if (Object.keys(indexes).length > 0) storage.opensearch = indexes;
        else delete storage.opensearch;
        platform.notifications = { ...platform.notifications, storage };
      }
    });
    await configCache.refreshCacheEntry(PLATFORM_FILE);

    logger.info('OpenSearch settings updated', {
      component: 'AdminOpenSearch',
      notificationStorage: result.data?.notifications?.storage?.type || 'local',
      authentication: authenticationKind(result.data?.opensearch)
    });
    res.json(buildConfigResponse(result.data));
  });

  /**
   * @swagger
   * /api/admin/opensearch/_test:
   *   post:
   *     summary: Test the OpenSearch connection
   *     description: |
   *       Connects to the cluster, reads its name and version, and checks
   *       iFinder's notification indexes (present, data model version). Send
   *       the draft settings to test them before saving; omitted fields and a
   *       secret sent as `***REDACTED***` use the saved ones. A failed
   *       connection is a 200 with `ok: false` and a `reason`.
   *     tags: [Admin - OpenSearch]
   *     security:
   *       - AdminSecret: []
   *     responses:
   *       200:
   *         description: Test result
   *       400:
   *         description: No URL to test
   */
  app.post(buildServerPath('/api/admin/opensearch/_test'), adminAuth, async (req, res) => {
    const parsed = testSchema.safeParse(req.body || {});
    if (!parsed.success) throw invalid('Invalid OpenSearch test', parsed.error);
    const draft = parsed.data;
    const saved = openSearchConnectionConfig();
    // A body with a `url` key is a draft and stands as sent (an empty user
    // means none); without one the saved connection is tested.
    const isDraft = Object.hasOwn(req.body || {}, 'url');
    const secret = field => {
      const value = draft[field];
      if (value === undefined && isDraft) return undefined;
      if (value === undefined || isRedactedValue(value)) {
        return decryptIfEncrypted(saved[field]);
      }
      return value ?? undefined;
    };
    const connection = isDraft
      ? {
          url: draft.url,
          username: draft.username,
          password: secret('password'),
          apiKey: secret('apiKey')
        }
      : saved;
    if (!connection.url) {
      throw new ServiceError('BAD_REQUEST', 'Invalid OpenSearch test: the URL is required', {
        details: [{ path: ['url'], message: 'required' }]
      });
    }
    const storage = configCache.getPlatform()?.notifications?.storage?.opensearch || {};
    const result = await testOpenSearchConnection(connection, {
      notificationsIndex: draft.notificationsIndex ?? storage.notificationsIndex,
      statesIndex: draft.statesIndex ?? storage.statesIndex
    });
    logger.info('OpenSearch connection tested', {
      component: 'AdminOpenSearch',
      ok: result.ok,
      reason: result.reason || null
    });
    res.json(result);
  });
}
