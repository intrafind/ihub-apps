// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Models → Routing: `/api/admin/model-routing`
 * (`routes/admin/modelRouting.js`, `services/routing/routingAdmin.js`).
 *
 * Pinned here: GET answers the policy with coverage, warnings and an `ETag`;
 * PUT validates, writes and audits a rollout change on its own; a stale
 * `If-Match` is 412; `_try` names the level, the route and the model, says why
 * each other model was left out, and keeps the sample out of the audit log.
 */
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runHandler } from '../helpers/runHandler.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = fsSync.realpathSync(fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-routing-admin-')));
fsSync.mkdirSync(path.join(ROOT, 'contents', 'config'), { recursive: true });
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';

const { default: registerRoutes } = await import('../../routes/admin/modelRouting.js');
const { default: configStore } = await import('../../services/config/ConfigStore.js');
const { default: configCache } = await import('../../configCache.js');
const { revisionOf } = await import('../../utils/configRevision.js');
const { flushAuditLog, queryAuditLog } = await import('../../services/AuditLogService.js');
const { modelRoutingConfigSchema } = await import('../../validators/modelRoutingConfigSchema.js');
const { routingCoverage, routingWarnings, tryRoute } =
  await import('../../services/routing/routingAdmin.js');

const shipped = JSON.parse(
  fsSync.readFileSync(path.join(here, '../../defaults/config/modelRouting.json'), 'utf8')
);

const MODELS = [
  { id: 'cloud', provider: 'openai', enabled: true, name: { en: 'Cloud' } },
  {
    id: 'onprem',
    provider: 'openai',
    enabled: true,
    name: { en: 'On-prem' },
    supportsTools: 'auto',
    dataHandling: { maxSensitivity: 'confidential' }
  },
  {
    id: 'coder',
    provider: 'openai',
    enabled: true,
    name: { en: 'Coder' },
    dataHandling: { maxSensitivity: 'internal' }
  }
];

const policyWith = extra => ({ ...shipped, mode: 'route', ...extra });

const routes = [];
registerRoutes(
  Object.fromEntries(
    ['get', 'post', 'put', 'delete'].map(method => [
      method,
      (routePath, ...handlers) => routes.push({ method, routePath, handlers })
    ])
  )
);

function handlerOf(method, suffix) {
  const found = routes.find(entry => entry.method === method && entry.routePath.endsWith(suffix));
  assert.ok(found, `${method} ${suffix} must be registered`);
  return found.handlers[found.handlers.length - 1];
}

function makeResponse() {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = code => {
    res.statusCode = code;
    return res;
  };
  res.json = value => {
    res.body = value;
    return res;
  };
  res.type = () => res;
  res.send = value => {
    res.body = value;
    return res;
  };
  res.end = () => res;
  res.setHeader = (name, value) => {
    res.headers[String(name).toLowerCase()] = value;
    return res;
  };
  res.set = res.setHeader;
  return res;
}

async function call(method, suffix, { body, headers = {} } = {}) {
  const lower = Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value])
  );
  const req = {
    method: method.toUpperCase(),
    params: {},
    body,
    query: {},
    headers: lower,
    get: name => lower[String(name).toLowerCase()],
    user: { id: 'admin', username: 'admin', groups: ['admins'] },
    ip: '127.0.0.1',
    originalUrl: `/api/admin${suffix}`
  };
  const res = makeResponse();
  await runHandler(handlerOf(method, suffix), req, res);
  return { req, res };
}

let stored;
let originals;
const BROKEN = Symbol('unparseable');

before(() => {
  originals = {
    updateJson: configStore.updateJson,
    readJsonStrict: configStore.readJsonStrict,
    readJson: configStore.readJson,
    exists: configStore.exists,
    refresh: configCache.refreshCacheEntry,
    getModels: configCache.getModels,
    getModelRouting: configCache.getModelRouting,
    getApps: configCache.getApps
  };
  // `BROKEN` stands for a file that exists but is not JSON.
  const read = () => (stored === null || stored === BROKEN ? null : structuredClone(stored));
  configStore.readJsonStrict = async () => {
    if (stored === BROKEN) throw new Error('exists but could not be read');
    return read();
  };
  configStore.readJson = async () => read();
  configStore.exists = async () => stored !== null;
  configStore.updateJson = async (_file, mutate, options = {}) => {
    if (stored === BROKEN && !options.replaceUnparseable) {
      throw new Error('exists but could not be read');
    }
    const next = await mutate(read(), { unparseable: stored === BROKEN });
    stored = structuredClone(next);
    return { data: next, written: true };
  };
  configCache.refreshCacheEntry = async () => {};
  configCache.getModels = () => ({ data: MODELS });
  configCache.getModelRouting = () =>
    modelRoutingConfigSchema.parse(stored && stored !== BROKEN ? stored : shipped);
  configCache.getApps = () => ({ data: [{ id: 'desk' }] });
});

after(() => {
  Object.assign(configStore, {
    updateJson: originals.updateJson,
    readJsonStrict: originals.readJsonStrict,
    readJson: originals.readJson,
    exists: originals.exists
  });
  Object.assign(configCache, {
    refreshCacheEntry: originals.refresh,
    getModels: originals.getModels,
    getModelRouting: originals.getModelRouting,
    getApps: originals.getApps
  });
  fsSync.rmSync(ROOT, { recursive: true, force: true });
});

beforeEach(() => {
  stored = structuredClone(shipped);
});

describe('routingAdmin', () => {
  it('lists the models each level can use, and warns about a level without one', () => {
    const policy = modelRoutingConfigSchema.parse(policyWith({}));
    const coverage = routingCoverage(policy, MODELS);
    assert.deepEqual(
      coverage.map(row => [row.level, row.models]),
      [
        ['public', ['cloud', 'onprem', 'coder']],
        ['internal', ['onprem', 'coder']],
        ['confidential', ['onprem']],
        ['strictly-confidential', []]
      ]
    );
    assert.equal(coverage[2].tools, true);
    assert.deepEqual(
      routingWarnings(policy, MODELS).filter(w => w.code === 'LEVEL_WITHOUT_MODEL'),
      [{ code: 'LEVEL_WITHOUT_MODEL', level: 'strictly-confidential' }]
    );
  });

  it('warns about a model a list names that does not exist', () => {
    const policy = modelRoutingConfigSchema.parse(
      policyWith({ router: { candidates: ['cloud', 'gone'] } })
    );
    assert.deepEqual(
      routingWarnings(policy, MODELS).filter(w => w.code === 'UNKNOWN_MODEL'),
      [{ code: 'UNKNOWN_MODEL', where: 'router.candidates', modelId: 'gone' }]
    );
  });

  it('warns about a level without a model when only an app routes', () => {
    const policy = modelRoutingConfigSchema.parse({
      ...shipped,
      mode: 'observe',
      appModes: { desk: 'route' }
    });
    assert.deepEqual(
      routingWarnings(policy, MODELS).filter(w => w.code === 'LEVEL_WITHOUT_MODEL'),
      [{ code: 'LEVEL_WITHOUT_MODEL', level: 'strictly-confidential' }]
    );
    const off = modelRoutingConfigSchema.parse({ ...shipped, mode: 'observe' });
    assert.equal(
      routingWarnings(off, MODELS).some(w => w.code === 'LEVEL_WITHOUT_MODEL'),
      false,
      'nothing routes, nothing is refused'
    );
  });

  it('warns about a judge that is not approved for the highest level', () => {
    const judged = modelId =>
      modelRoutingConfigSchema.parse(
        policyWith({ router: { ...shipped.router, judge: { enabled: true, modelId } } })
      );
    assert.deepEqual(
      routingWarnings(judged('onprem'), MODELS).filter(w => w.code === 'JUDGE_NOT_CLEARED'),
      [{ code: 'JUDGE_NOT_CLEARED', modelId: 'onprem', level: 'strictly-confidential' }]
    );
    const top = [
      ...MODELS,
      { id: 'vault', enabled: true, dataHandling: { maxSensitivity: 'strictly-confidential' } }
    ];
    assert.equal(
      routingWarnings(judged('vault'), top).some(w => w.code === 'JUDGE_NOT_CLEARED'),
      false
    );
  });

  it('shows what a sample would do: level, route, model, and why the others were left out', () => {
    const policy = modelRoutingConfigSchema.parse(
      policyWith({
        router: {
          routes: [
            {
              id: 'code',
              name: { en: 'Programming' },
              description: { en: 'Code' },
              patterns: ['\\bsql\\b'],
              models: ['coder']
            }
          ]
        }
      })
    );
    const plain = tryRoute({ policy, models: MODELS, text: 'Write SQL for the orders table' });
    assert.equal(plain.level, 'public');
    assert.deepEqual(plain.route, { id: 'code', source: 'pattern' });
    assert.equal(plain.modelId, 'coder');

    const iban = tryRoute({
      policy,
      models: MODELS,
      text: 'Pay DE02 1203 0000 0000 2020 51 in SQL'
    });
    assert.equal(iban.level, 'confidential');
    assert.deepEqual(iban.kinds, ['iban']);
    assert.equal(iban.modelId, 'onprem');
    assert.deepEqual(Object.fromEntries(iban.models.map(m => [m.id, m.status])), {
      cloud: 'not_cleared',
      onprem: 'picked',
      coder: 'not_cleared'
    });
  });
});

describe('GET /api/admin/model-routing', () => {
  it('answers the policy with coverage, warnings and the revision as ETag', async () => {
    const { res } = await call('get', '/model-routing');
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.config.mode, 'off');
    assert.equal(res.body.coverage.length, 4);
    assert.ok(Array.isArray(res.body.warnings));
    assert.equal(res.body.stored, true);
    assert.equal(res.body.valid, true);
    assert.equal(res.headers.etag, `"${revisionOf(stored)}"`);
  });

  it('shows a file that is not JSON as invalid, and a save repairs it', async () => {
    stored = BROKEN;
    const { res } = await call('get', '/model-routing');
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.stored, true);
    assert.equal(res.body.valid, false);
    assert.equal(res.headers.etag, `"${revisionOf(null)}"`);
    const saved = await call('put', '/model-routing', {
      body: policyWith({}),
      headers: { 'If-Match': res.headers.etag }
    });
    assert.equal(saved.res.statusCode, 200);
    assert.equal(stored.mode, 'route');
  });

  it('answers routing off when there is no file', async () => {
    stored = null;
    const { res } = await call('get', '/model-routing');
    assert.equal(res.body.stored, false);
    assert.equal(res.body.config.mode, 'off');
  });
});

describe('PUT /api/admin/model-routing', () => {
  it('writes the policy and audits a rollout change on its own', async () => {
    const { res } = await call('put', '/model-routing', {
      body: policyWith({ appModes: { desk: 'observe' } })
    });
    assert.equal(res.statusCode, 200);
    assert.equal(stored.mode, 'route');
    assert.equal(res.body.config.appModes.desk, 'observe');
    await flushAuditLog();
    const { entries: items } = await queryAuditLog({ resource: 'model-routing', limit: 10 });
    const rollout = items.find(entry => entry.summary === 'Changed the rollout of model routing');
    assert.ok(rollout, 'the rollout change is an audit entry of its own');
    assert.deepEqual(rollout.details.changes, [
      { scope: 'global', from: 'off', to: 'route' },
      { scope: 'app', appId: 'desk', from: null, to: 'observe' }
    ]);
  });

  it('refuses a policy that fails the schema with 400 and writes nothing', async () => {
    const before = structuredClone(stored);
    const { res } = await call('put', '/model-routing', { body: { ...shipped, mode: 'maybe' } });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, 'VALIDATION_FAILED');
    assert.deepEqual(stored, before);
  });

  it('refuses a stale If-Match with 412', async () => {
    const { res } = await call('put', '/model-routing', {
      body: policyWith({}),
      headers: { 'If-Match': '"stale"' }
    });
    assert.equal(res.statusCode, 412);
    assert.equal(stored.mode, 'off');
  });
});

describe('POST /api/admin/model-routing/_try', () => {
  it('tries a draft policy and keeps the sample out of the audit log', async () => {
    const { req, res } = await call('post', '/model-routing/_try', {
      body: { text: 'Pay DE02 1203 0000 0000 2020 51', config: policyWith({}) }
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.level, 'confidential');
    assert.equal(res.body.modelId, 'onprem');
    assert.equal(req._auditLogged, true);
  });

  it('refuses an empty text and an unknown app', async () => {
    assert.equal(
      (await call('post', '/model-routing/_try', { body: { text: ' ' } })).res.statusCode,
      400
    );
    const { res } = await call('post', '/model-routing/_try', {
      body: { text: 'hello', appId: 'nope' }
    });
    assert.equal(res.statusCode, 404);
  });
});
