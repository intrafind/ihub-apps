// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tests for the admin OpenSearch API (server/routes/admin/opensearch.js):
 * secrets never leave the server and are stored encrypted, a masked secret
 * survives a save, the notification storage is validated, and the connection
 * test reports the cluster and the iFinder indexes or a closed failure reason.
 *
 * Native ESM: `jest.unstable_mockModule` + dynamic imports. Run with
 * `NODE_OPTIONS=--experimental-vm-modules`.
 */

import { jest } from '@jest/globals';
import http from 'node:http';
import request from 'supertest';
import express from 'express';

const state = { stored: {}, platform: {}, refreshed: [] };

jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getPlatform: () => state.platform,
    refreshCacheEntry: async key => {
      state.refreshed.push(key);
      // The real cache decrypts secrets on load.
      const copy = JSON.parse(JSON.stringify(state.stored));
      for (const field of ['password', 'apiKey']) {
        const value = copy.opensearch?.[field];
        if (typeof value === 'string' && value.startsWith('ENC[')) {
          copy.opensearch[field] = value.slice(4, -1);
        }
      }
      state.platform = copy;
    }
  }
}));

jest.unstable_mockModule('../services/config/ConfigStore.js', () => ({
  default: {
    updateJson: async (_path, mutate) => {
      const next = await mutate(structuredClone(state.stored));
      if (next === undefined) return { data: state.stored, written: false };
      state.stored = JSON.parse(JSON.stringify(next));
      return { data: next, written: true };
    },
    readJson: async () => JSON.parse(JSON.stringify(state.stored)),
    readJsonStrict: async () => JSON.parse(JSON.stringify(state.stored)),
    writeJson: async (_path, data) => {
      state.stored = JSON.parse(JSON.stringify(data));
    }
  }
}));

jest.unstable_mockModule('../middleware/adminAuth.js', () => ({
  adminAuth: (req, res, next) => next()
}));

jest.unstable_mockModule('../services/TokenStorageService.js', () => ({
  default: {
    encryptionKey: 'test',
    isEncrypted: v => typeof v === 'string' && v.startsWith('ENC[') && v.endsWith(']'),
    encryptString: v => `ENC[${v}]`,
    decryptString: v => v.slice(4, -1)
  }
}));

jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
}));

// Outbound requests to the fake cluster below must not go through a proxy of the
// machine running the tests; server/config.js snapshots the environment on load.
const ENV_VARS = [
  'HTTP_PROXY',
  'http_proxy',
  'HTTPS_PROXY',
  'https_proxy',
  'NO_PROXY',
  'no_proxy',
  'IHUB_OPENSEARCH_URL',
  'IHUB_OPENSEARCH_USERNAME',
  'IHUB_OPENSEARCH_PASSWORD',
  'IHUB_OPENSEARCH_API_KEY',
  'NOTIFICATIONS_STORAGE'
];
const savedEnv = {};
for (const name of ENV_VARS) {
  savedEnv[name] = process.env[name];
  delete process.env[name];
}

const {
  default: registerAdminOpenSearchRoutes,
  classifyOpenSearchFailure,
  testOpenSearchConnection
} = await import('../routes/admin/opensearch.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { OpenSearchError } =
  await import('../services/notifications/repositories/openSearchClient.js');

function createTestApp() {
  const app = express();
  app.use(express.json());
  registerAdminOpenSearchRoutes(app);
  app.use(errorHandler);
  return app;
}

/** A fake cluster: answers `/` and the two mapping requests, records the auth header. */
const cluster = { authorization: [], server: null, url: '' };

beforeAll(async () => {
  cluster.server = http.createServer((req, res) => {
    cluster.authorization.push(req.headers.authorization || null);
    if (req.headers.authorization === 'Basic ' + Buffer.from('ihub:wrong').toString('base64')) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { type: 'security_exception' }, status: 401 }));
      return;
    }
    res.writeHead(req.url === '/index-notification-states/_mapping' ? 404 : 200, {
      'Content-Type': 'application/json'
    });
    if (req.url === '/') {
      res.end(
        JSON.stringify({
          cluster_name: 'test-cluster',
          version: { number: '3.10.1', distribution: 'opensearch' }
        })
      );
    } else if (req.url === '/index-notifications/_mapping') {
      res.end(
        JSON.stringify({
          'index-notifications-000001': { mappings: { _meta: { data_model_version: 2 } } }
        })
      );
    } else {
      res.end(JSON.stringify({ error: { type: 'index_not_found_exception' }, status: 404 }));
    }
  });
  await new Promise(resolve => cluster.server.listen(0, '127.0.0.1', resolve));
  cluster.url = `http://127.0.0.1:${cluster.server.address().port}`;
});

afterAll(async () => {
  await new Promise(resolve => cluster.server.close(resolve));
  for (const name of ENV_VARS) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
});

beforeEach(() => {
  state.stored = { notifications: { ifinderAnnouncements: false } };
  state.platform = JSON.parse(JSON.stringify(state.stored));
  state.refreshed = [];
  cluster.authorization = [];
});

describe('GET /api/admin/opensearch/config', () => {
  test('masks the password and API key and lists the storage options', async () => {
    state.stored.opensearch = {
      url: 'https://os:9200',
      username: 'ihub',
      password: 'ENC[s3cr3t]',
      apiKey: 'ENC[k3y]'
    };
    const response = await request(createTestApp()).get('/api/admin/opensearch/config');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      url: 'https://os:9200',
      username: 'ihub',
      password: '***REDACTED***',
      apiKey: '***REDACTED***',
      notifications: {
        storage: 'local',
        effectiveStorage: 'local',
        defaultNotificationsIndex: 'index-notifications',
        defaultStatesIndex: 'index-notification-states'
      }
    });
    expect(response.body.notifications.options).toEqual([
      { id: 'local', available: true },
      { id: 'opensearch', available: true },
      { id: 'ifinder', available: false }
    ]);
    const text = JSON.stringify(response.body);
    expect(text).not.toContain('s3cr3t');
    expect(text).not.toContain('ENC[');
  });

  test('says which settings the environment overrides', async () => {
    process.env.NOTIFICATIONS_STORAGE = 'opensearch';
    try {
      const response = await request(createTestApp()).get('/api/admin/opensearch/config');
      expect(response.body.environment.notificationStorage).toBe(true);
      expect(response.body.environment.url).toBe(false);
      expect(response.body.notifications.effectiveStorage).toBe('opensearch');
    } finally {
      delete process.env.NOTIFICATIONS_STORAGE;
    }
  });
});

describe('PUT /api/admin/opensearch/config', () => {
  test('stores the secret encrypted, keeps other notification settings, and refreshes the cache', async () => {
    const response = await request(createTestApp())
      .put('/api/admin/opensearch/config')
      .send({
        url: 'https://os:9200',
        username: 'ihub',
        password: 's3cr3t',
        notifications: { storage: 'opensearch', notificationsIndex: 'ihub-notifications' }
      });
    expect(response.status).toBe(200);
    expect(state.stored.opensearch).toEqual({
      url: 'https://os:9200',
      username: 'ihub',
      password: 'ENC[s3cr3t]'
    });
    expect(state.stored.notifications).toEqual({
      ifinderAnnouncements: false,
      storage: { type: 'opensearch', opensearch: { notificationsIndex: 'ihub-notifications' } }
    });
    expect(state.refreshed).toEqual(['config/platform.json']);
    expect(response.body.password).toBe('***REDACTED***');
  });

  test('a masked secret keeps the stored one, null removes it', async () => {
    state.stored.opensearch = { url: 'https://os:9200', password: 'ENC[old]', apiKey: 'ENC[k]' };
    const response = await request(createTestApp())
      .put('/api/admin/opensearch/config')
      .send({ url: 'https://os:9200', password: '***REDACTED***', apiKey: null });
    expect(response.status).toBe(200);
    expect(state.stored.opensearch).toEqual({ url: 'https://os:9200', password: 'ENC[old]' });
  });

  test('removes the block when everything is cleared', async () => {
    state.stored.opensearch = { url: 'https://os:9200' };
    const response = await request(createTestApp())
      .put('/api/admin/opensearch/config')
      .send({ url: '', username: '', password: null, apiKey: null });
    expect(response.status).toBe(200);
    expect(state.stored.opensearch).toBeUndefined();
  });

  test('refuses OpenSearch storage without a URL', async () => {
    const response = await request(createTestApp())
      .put('/api/admin/opensearch/config')
      .send({ url: '', notifications: { storage: 'opensearch' } });
    expect(response.status).toBe(400);
    expect(response.body.errors).toEqual([
      { pointer: '/url', code: 'INVALID', message: 'required for notifications in OpenSearch' }
    ]);
    expect(state.stored.notifications.storage).toBeUndefined();
  });

  test('refuses iFinder storage, a bad URL and a bad index name', async () => {
    const app = createTestApp();
    const ifinder = await request(app)
      .put('/api/admin/opensearch/config')
      .send({ url: 'https://os:9200', notifications: { storage: 'ifinder' } });
    expect(ifinder.status).toBe(400);
    expect(ifinder.body.errors[0].pointer).toBe('/notifications/storage');

    const badUrl = await request(app).put('/api/admin/opensearch/config').send({ url: 'os:9200' });
    expect(badUrl.status).toBe(400);
    expect(badUrl.body.errors[0].pointer).toBe('/url');

    const badIndex = await request(app)
      .put('/api/admin/opensearch/config')
      .send({
        url: 'https://os:9200',
        notifications: { storage: 'local', statesIndex: 'Bad Name' }
      });
    expect(badIndex.status).toBe(400);
    expect(badIndex.body.errors[0].pointer).toBe('/notifications/statesIndex');
  });
});

describe('POST /api/admin/opensearch/_test', () => {
  test('reports the cluster and the index check for the saved connection', async () => {
    state.platform.opensearch = { url: cluster.url, username: 'ihub', password: 'pw' };
    const response = await request(createTestApp()).post('/api/admin/opensearch/_test').send({});
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      ok: true,
      cluster: { name: 'test-cluster', version: '3.10.1', distribution: 'opensearch' }
    });
    expect(response.body.indexes).toEqual([
      {
        role: 'notifications',
        name: 'index-notifications',
        exists: true,
        dataModelVersion: 2,
        expectedVersion: 2,
        compatible: true
      },
      {
        role: 'states',
        name: 'index-notification-states',
        exists: false,
        dataModelVersion: null,
        expectedVersion: 1,
        compatible: false
      }
    ]);
    expect(cluster.authorization[0]).toBe('Basic ' + Buffer.from('ihub:pw').toString('base64'));
  });

  test('a draft uses the saved secret where it sends the marker', async () => {
    state.platform.opensearch = { url: 'https://elsewhere:9200', username: 'x', password: 'pw' };
    const response = await request(createTestApp())
      .post('/api/admin/opensearch/_test')
      .send({ url: cluster.url, username: 'ihub', password: '***REDACTED***' });
    expect(response.body.ok).toBe(true);
    expect(cluster.authorization[0]).toBe('Basic ' + Buffer.from('ihub:pw').toString('base64'));
  });

  test('wrong credentials answer ok false with reason unauthorized', async () => {
    const response = await request(createTestApp())
      .post('/api/admin/opensearch/_test')
      .send({ url: cluster.url, username: 'ihub', password: 'wrong' });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ ok: false, reason: 'unauthorized', status: 401 });
  });

  test('needs a URL', async () => {
    const response = await request(createTestApp()).post('/api/admin/opensearch/_test').send({});
    expect(response.status).toBe(400);
    expect(response.body.errors).toEqual([
      { pointer: '/url', code: 'INVALID', message: 'required' }
    ]);
  });
});

describe('testOpenSearchConnection', () => {
  test('a server that is not OpenSearch', async () => {
    const fetch = async () => new Response(JSON.stringify({ hello: 'world' }), { status: 200 });
    const result = await testOpenSearchConnection({ url: 'https://x' }, {}, { fetch });
    expect(result).toMatchObject({ ok: false, reason: 'not_opensearch' });
  });

  test('sends the API key instead of basic auth', async () => {
    const seen = [];
    const fetch = async (_url, options) => {
      seen.push(options.headers.Authorization);
      return new Response(JSON.stringify({ version: { number: '2.19.0' } }), { status: 200 });
    };
    await testOpenSearchConnection(
      { url: 'https://x', username: 'u', password: 'p', apiKey: 'k' },
      {},
      { fetch }
    );
    expect(seen[0]).toBe('ApiKey k');
  });
});

describe('classifyOpenSearchFailure', () => {
  test.each([
    [new OpenSearchError(401, 'security_exception'), { reason: 'unauthorized', status: 401 }],
    [new OpenSearchError(403), { reason: 'forbidden', status: 403 }],
    [new OpenSearchError(500), { reason: 'error', status: 500 }],
    [Object.assign(new Error('timed out'), { name: 'TimeoutError' }), { reason: 'timeout' }],
    [
      Object.assign(new Error('x'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }),
      { reason: 'certificate' }
    ],
    [Object.assign(new Error('x'), { code: 'ECONNREFUSED' }), { reason: 'unreachable' }],
    [new Error('other'), { reason: 'error' }]
  ])('%s', (error, expected) => {
    expect(classifyOpenSearchFailure(error)).toEqual(expected);
  });
});
